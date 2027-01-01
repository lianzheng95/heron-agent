/**
 * Runtime registry of plugins plus the user's per-plugin state.
 *
 * The control plane asks this service three questions: "is this plugin usable
 * right now?", "which tools may this task call?", and "which prompt fragment
 * belongs to this task?". Because state is read from config.json on every call,
 * toggling a plugin takes effect on the next scheduler tick without a restart.
 */
import { revokeSkydive } from "../skydive.js";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Source, SourceItem, SourceType } from "../types.js";
import type { Store } from "../store.js";
import type {
  PluginField,
  PluginManifest,
  PluginState,
  PluginTickContext,
  PluginToolDef,
  PluginToolContext,
  PluginView,
  ToolExecutionResult,
} from "./types.js";
import { pluginForSourceType } from "./registry.js";

function defaultsFor(fields: PluginField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.default !== undefined) out[field.key] = field.default;
  }
  return out;
}

function present(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export class PluginService {
  readonly store: Store;
  private readonly builtinManifests: PluginManifest[];
  private manifests: PluginManifest[];
  private byId: Map<string, PluginManifest>;

  constructor(store: Store, manifests: PluginManifest[]) {
    this.store = store;
    this.builtinManifests = manifests;
    this.manifests = [...manifests];
    this.byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));
  }

  /** Hot-load user-space dynamic plugins from `<store.dir>/custom-plugins/*.mjs`. */
  async reloadDynamicPlugins(): Promise<{ loaded: string[]; errors: Array<{ file: string; error: string }> }> {
    const dir = path.join(this.store.systemDir, "custom-plugins");
    const loaded: string[] = [];
    const errors: Array<{ file: string; error: string }> = [];
    const dynamicManifests: PluginManifest[] = [];
    const builtinIds = new Set(this.builtinManifests.map((m) => m.id));

    if (fs.existsSync(dir)) {
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".mjs") || f.endsWith(".js"))
        .sort();
      for (const file of files) {
        const fullPath = path.join(dir, file);
        try {
          const stat = fs.statSync(fullPath);
          const url = `${pathToFileURL(fullPath).href}?v=${Math.trunc(stat.mtimeMs)}`;
          const mod = (await import(url)) as { default?: PluginManifest; plugin?: PluginManifest };
          const manifest = mod.default ?? mod.plugin;
          if (!manifest || typeof manifest.id !== "string" || typeof manifest.name !== "string" || !Array.isArray(manifest.tools)) {
            errors.push({ file, error: "缺少合法的 PluginManifest 导出（需包含 id、name、tools）" });
            continue;
          }
          if (manifest.tools.some(tool => tool.name === "tool_search")) {
            errors.push({file,error:"tool_search 是系统保留的发现工具名称"});
            continue;
          }
          if (builtinIds.has(manifest.id)) {
            errors.push({ file, error: `插件 ID "${manifest.id}" 与内置插件冲突` });
            continue;
          }
          dynamicManifests.push({
            ...manifest,
            dynamic: true,
            fields: Array.isArray(manifest.fields) ? manifest.fields : [],
            tools: manifest.tools.map((tool) => ({
              ...tool,
              label: tool.label || tool.name,
              description: tool.description || tool.name,
              risk: tool.risk || "read",
              parameters:
                tool.parameters && typeof tool.parameters === "object"
                  ? tool.parameters
                  : { type: "object", properties: {} },
            })),
          });
          loaded.push(manifest.id);
        } catch (error) {
          errors.push({ file, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }

    this.manifests = [...this.builtinManifests, ...dynamicManifests];
    this.byId = new Map(this.manifests.map((m) => [m.id, m]));
    return { loaded, errors };
  }

  all(): PluginManifest[] {
    return [...this.manifests];
  }

  get(id: string): PluginManifest | undefined {
    return this.byId.get(id);
  }

  /** Raw persisted state, without defaults. */
  private state(id: string): PluginState {
    return this.store.config.plugins?.[id] ?? {};
  }

  private persist(id: string, patch: Partial<PluginState>): void {
    const plugins = (this.store.config.plugins ??= {});
    plugins[id] = { ...plugins[id], ...patch };
    this.store.saveConfig();
  }

  enabled(id: string): boolean {
    const manifest = this.byId.get(id);
    if (!manifest) return false;
    if (manifest.locked) return true;
    const stored = this.state(id).enabled;
    return stored === undefined ? manifest.defaultEnabled : stored;
  }

  /** Only switches and field presence. Never export config values or infer login. */
  availability(id:string) {
    const plugin=this.get(id);
    if(!plugin||!this.enabled(id))return "disabled" as const;
    const required=plugin.fields.filter(f=>f.required);
    const alternatives=plugin.access?.anyOf;
    if(required.length||alternatives?.length){
      const config=this.config(id);
      if(required.some(f=>!present(config[f.key])))return "needs_setup" as const;
      if(alternatives?.length&&!alternatives.some(k=>present(config[k])))return "limited" as const;
    }
    return "enabled" as const;
  }

  // This is explanatory evidence, never a grant. No dynamic plugin text,
  // disabled executors or credential values enter the model context.
  accessFor(message:string,previousUserText=""){
    const lookup=(query:string)=>{
      const text=query.toLowerCase().replace(/\s+/g,"");
      return this.manifests.filter(p=>{
        if(p.dynamic||p.locked)return false;
        const terms=[p.id,p.name,...(p.access?.aliases??[])];
        return terms.some(t=>t.length>=2&&(/^[a-z0-9_-]+$/i.test(t)
          ?new RegExp("(?:^|[^a-z0-9])"+t+"(?:$|[^a-z0-9])","i").test(query)
          :text.includes(t.toLowerCase().replace(/\s+/g,""))));
      });
    };
    // Use history only to resolve a reference, never to replay a login, tool
    // grant or old status. Re-read the switches on every such turn.
    const stateRequest=/接入|启用|停用|可用|配置|登录|连接/.test(message);
    let matched=lookup(message);
    if(!matched.length&&previousUserText&&stateRequest&&
       /(?:两家|两个|上述|这[些两几]|刚才|前述|之前|该|它们|那[些两几]).{0,8}(?:平台|插件|服务|来源|数据源)/u.test(message)){
      const prior=lookup(previousUserText);
      if(prior.length>0&&prior.length<=4&&(!/两家|两个/.test(message)||prior.length===2))matched=prior;
    }
    return matched.flatMap(p=>{
      const status=this.availability(p.id);
      return status==="enabled"&&!stateRequest?[]:[{id:p.id,name:p.name,status}];
    }).slice(0,8);
  }

  enabledIds(): string[] {
    return this.manifests.filter((manifest) => this.enabled(manifest.id)).map((manifest) => manifest.id);
  }

  /** Plugin config with field defaults filled in. */
  config(id: string): Record<string, unknown> {
    const manifest = this.byId.get(id);
    if (!manifest) return {};
    let legacy: Record<string, unknown> = {};
    try {
      legacy = manifest.configFrom?.(this.store) ?? {};
    } catch {
      legacy = {};
    }
    // Stored keys from previous releases must not enter a new plugin context.
    const stored = this.state(id).config ?? {};
    const config = { ...defaultsFor(manifest.fields), ...legacy };
    for (const { key } of manifest.fields) {
      if (Object.hasOwn(stored, key)) config[key] = stored[key];
    }
    return config;
  }

  toolEnabled(pluginId: string, toolName: string): boolean {
    const manifest = this.byId.get(pluginId);
    const tool = manifest?.tools.find((item) => item.name === toolName);
    if (!tool) return false;
    const stored = this.state(pluginId).tools?.[toolName];
    return stored === undefined ? tool.enabledByDefault !== false : stored;
  }

  /** A tool is callable only when its plugin and the tool switch are both on. */
  isToolAvailable(toolName: string): boolean {
    for (const manifest of this.manifests) {
      if (!manifest.tools.some((tool) => tool.name === toolName)) continue;
      return this.enabled(manifest.id) && this.toolEnabled(manifest.id, toolName);
    }
    return false;
  }

  toolOwner(toolName: string): PluginManifest | undefined {
    return this.manifests.find((manifest) => manifest.tools.some((tool) => tool.name === toolName));
  }

  findTool(toolName: string): { manifest: PluginManifest; tool: PluginToolDef } | undefined {
    for (const manifest of this.manifests) {
      const tool = manifest.tools.find((item) => item.name === toolName);
      if (tool) return { manifest, tool };
    }
    return undefined;
  }

  /** Every tool name exposed by an enabled plugin whose tool switch is on. */
  availableToolNames(): string[] {
    const names: string[] = [];
    for (const manifest of this.manifests) {
      if (!this.enabled(manifest.id)) continue;
      for (const tool of manifest.tools) {
        if (this.toolEnabled(manifest.id, tool.name)) names.push(tool.name);
      }
    }
    return names;
  }

  /**
   * The effective bundle for one task. A Monitor that narrowed its tools keeps
   * that narrowing, but the result can only contain tools from enabled plugins.
   * With no explicit list the task gets every enabled tool (existing product
   * behaviour), still filtered by the plugin switches.
   */
  allowedToolNames(monitorTools?: string[]): string[] {
    const available = new Set(this.availableToolNames());
    if (monitorTools?.length) return monitorTools.filter((name) => available.has(name));
    return [...available];
  }

  /**
   * The prompt fragments a worker is allowed to see. A source-driven worker
   * receives only its own source plugin's fragment by default so enabling
   * WeChat + Alipay + Feishu never leaks unrelated instructions into an arXiv
   * or WeChat worker. Only when a Monitor explicitly narrowed its tool list
   * (`explicitTools: true`) are fragments from those chosen tool-owning plugins
   * included alongside the source plugin.
   */
  workerInstructionsFor(
    sourceType: SourceType,
    toolNames: string[],
    options: { explicitTools?: boolean; limitedOffice?:boolean } = {},
  ): string[] {
    const ids = new Set<string>(["core"]);
    const sourcePlugin = this.sourcePluginFor(sourceType);
    if (sourcePlugin && this.enabled(sourcePlugin.id)) ids.add(sourcePlugin.id);
    if (options.explicitTools) {
      for (const name of toolNames) {
        const owner = this.toolOwner(name);
        if (owner && this.enabled(owner.id)) ids.add(owner.id);
      }
    }
    const fragments: string[] = [];
    for (const id of ids) {
      const manifest = this.byId.get(id);
      if(options.limitedOffice&&id.startsWith("office_")&&manifest?.tools.some(t=>!toolNames.includes(t.name)))continue;
      if (manifest?.workerInstructions?.trim()) {
        fragments.push(manifest.workerInstructions.trim());
      }
      const playbooks = this.store.listPlaybooks(id).filter((p) => p.enabled);
      if (playbooks.length) {
        fragments.push(
          `【自进化工具避坑手册 · ${manifest?.name ?? id}】\n` +
            playbooks.map((p) => `- 症状：${p.symptom} → 应对：${p.guidance}`).join("\n"),
        );
      }
    }
    return fragments;
  }

  // Match the path actually queried by the built-in bill tools, including
  // their first-source fallback. Never expose the configured absolute path.
  billDirectories(turn:{message:string,root:string},allowPartial=false){
    const matches:{id:string;directory:string;prefix:string}[]=[];
    for(const [id,field,prefix] of [["personal_finance","dataPath","finance"],["alipay","billsDir","alipay"]]){
      const manifest=this.get(id);
      if(!manifest||!this.enabled(id))continue;
      const active=manifest.tools.filter(t=>this.toolEnabled(id,t.name));
      if(!active.length||!allowPartial&&active.length!==manifest.tools.length)continue;
      const value=this.config(id)[field];
      const configured=typeof value==="string"&&value.trim()?value.trim():
        this.store.listSources().find(s=>s.type===id&&typeof s.config.path==="string"&&s.config.path.trim())?.config.path;
      if(typeof configured!=="string")continue;
      if(!path.isAbsolute(configured.trim()))continue;
      const relative=path.relative(turn.root,configured.trim()).split(path.sep).join("/");
      if(!relative||relative.startsWith("..")||path.isAbsolute(relative))continue;
      const normalized=turn.message.replaceAll("\\","/");
      const pos=normalized.indexOf(relative);
      if(pos<0||/[\p{L}\d_.\-/:]$/u.test(normalized.slice(0,pos))||
        !/^\/?(?:$|[\s`"'。，、；？:：,;」』）)])/.test(normalized.slice(pos+relative.length)))continue;
      matches.push({id,directory:relative,prefix});
    }
    return matches;
  }

  matchBillDirectory(turn:{message:string,root:string},allowPartial=false){
    const matches=this.billDirectories(turn,allowPartial);
    if(matches.length===1)return matches[0];
  }

  chatHints(allowedTools?: string[], turn?:{message:string,root:string}): string[] {
    // A plugin-level hint can advertise more than one tool. For a partial
    // grant rely on the actual schemas instead of promising disabled actions.
    const visible = (manifest: PluginManifest) => this.enabled(manifest.id) &&
      (!allowedTools || (manifest.tools.length > 0 && manifest.tools.every(t => allowedTools.includes(t.name))));
    const hints = this.manifests
      .filter((manifest) => visible(manifest) && manifest.chatHint?.trim())
      .map((manifest) => `- ${manifest.name}：${manifest.chatHint!.trim()}`);
    // Prefer the domain parser only for an exact directory requested in
    // this turn. Never interpolate a private directory or grant a new tool.
    if(turn){
      for(const {id,prefix} of this.billDirectories(turn)){
        const manifest=this.get(id);
        if(!manifest||!visible(manifest))continue;
        hints.push(`- ${manifest.name}已配置到本轮提及的目录。分析该目录账单时优先用 ${prefix}_summary 汇总月份、${prefix}_transactions 查明细。必要时再按用户授权核对原表。`);
      }
    }
    const activePlaybooks = this.store.listPlaybooks().filter(p => {
      const owner = this.get(p.pluginId);
      return p.enabled && owner && visible(owner);
    }).slice(0, 6);
    for (const pb of activePlaybooks) {
      hints.push(`- [经验手册/${pb.pluginId}] ${pb.title}：${pb.guidance}`);
    }
    return hints;
  }

  sourcePluginFor(type: SourceType): PluginManifest | undefined {
    return (
      this.manifests.find((manifest) => manifest.source?.types.includes(type)) ??
      pluginForSourceType(type)
    );
  }

  sourceEnabled(type: SourceType): boolean {
    const plugin = this.sourcePluginFor(type);
    // The synthetic demo source has no plugin by design.
    if (!plugin) return type === "demo";
    return this.enabled(plugin.id);
  }

  /** Poll adapter dispatch; disabled plugins stop being observed immediately. */
  async fetchSource(source: Source, pollBatch?:object): Promise<SourceItem[]> {
    if (source.type === "demo") {
      const { demoItems } = await import("../sources.js");
      return demoItems();
    }
    const plugin = this.sourcePluginFor(source.type);
    if (!plugin) throw new Error(`没有插件提供 source 类型 ${source.type}`);
    if (!this.enabled(plugin.id)) throw new Error(`插件「${plugin.name}」已停用`);
    if (!plugin.source?.fetch) return [];
    return plugin.source.fetch({ source, config: this.config(plugin.id), store: this.store,
      ...(pollBatch&&plugin.id==="amap"?{pollBatch}:{}) });
  }

  /** Deliver an outbound notification or automation result through an enabled channel plugin. */
  async deliverChannel(
    channel: string,
    message: { target?: string; title: string; body: string; replyTo?: string },
  ): Promise<void> {
    const manifest = this.byId.get(channel);
    if (!manifest) throw new Error(`未知投递通道插件：${channel}`);
    if (!this.enabled(channel)) throw new Error(`投递插件「${manifest.name}」已停用`);
    const ctx = this.toolContext(channel);
    if (manifest.deliver) {
      await manifest.deliver(ctx, message);
      return;
    }
    const fullText = `${message.title}\n${message.body}`.trim();
    if (channel === "dingtalk_app") {
      const res = await this.executeTool("dingtalk_send", ctx, {
        title: message.title,
        text: fullText,
        ...(message.target && /^https?:\/\//i.test(message.target) ? { webhookUrl: message.target } : {}),
      });
      if (res.isError) throw new Error(res.content.map((c) => c.text).join("\n"));
      return;
    }
    if (channel === "wecom_app") {
      const cfg = this.config("wecom_app");
      const hasAppCreds = Boolean(cfg.corpId && (cfg.corpSecret || process.env.WECOM_CORP_SECRET) && cfg.agentId);
      const res = hasAppCreds
        ? await this.executeTool("wecom_send_message", ctx, {
            ...(message.target ? { toUser: message.target } : {}),
            content: fullText,
          })
        : await this.executeTool("wecom_robot_send", ctx, {
            ...(message.target && /^https?:\/\//i.test(message.target) ? { webhookUrl: message.target } : {}),
            content: fullText,
          });
      if (res.isError) throw new Error(res.content.map((c) => c.text).join("\n"));
      return;
    }
    throw new Error(`插件「${manifest.name}」未实现主动消息投递`);
  }

  async executeTool(name: string, context: PluginToolContext, args: Record<string, unknown>): Promise<ToolExecutionResult> {
    const found = this.findTool(name);
    if (!found) return { content: [{ type: "text", text: `未知工具：${name}` }], isError: true };
    if (!this.enabled(found.manifest.id)) {
      return {
        content: [{ type: "text", text: `插件「${found.manifest.name}」已停用，工具 ${name} 不可用。` }],
        isError: true,
      };
    }
    if (!this.toolEnabled(found.manifest.id, name)) {
      return {
        content: [{ type: "text", text: `工具 ${name} 已在「${found.manifest.name}」插件权限里关闭。` }],
        isError: true,
      };
    }
    if (!found.tool.execute) return { content: [{ type: "text", text: `工具 ${name} 未实现` }], isError: true };
    try {
      const rawResult: unknown = await found.tool.execute(
        { ...context, pluginId: found.manifest.id, config: this.config(found.manifest.id) },
        args,
      );
      if (typeof rawResult === "string") {
        return { content: [{ type: "text", text: rawResult }], isError: false };
      }
      if (rawResult && typeof rawResult === "object") {
        const obj = rawResult as { content?: unknown; output?: unknown; text?: unknown; isError?: unknown };
        if (Array.isArray(obj.content)) {
          return {
            content: obj.content.map((item: any) => ({
              type: "text" as const,
              text: typeof item?.text === "string" ? item.text : JSON.stringify(item ?? ""),
            })),
            isError: Boolean(obj.isError),
          };
        }
        if (obj.output !== undefined) {
          return {
            content: [{ type: "text", text: typeof obj.output === "string" ? obj.output : JSON.stringify(obj.output, null, 2) }],
            isError: Boolean(obj.isError),
          };
        }
        if (typeof obj.text === "string") {
          return { content: [{ type: "text", text: obj.text }], isError: Boolean(obj.isError) };
        }
        return { content: [{ type: "text", text: JSON.stringify(rawResult, null, 2) }], isError: Boolean(obj.isError) };
      }
      return { content: [{ type: "text", text: String(rawResult ?? "") }], isError: false };
    } catch (error) {
      return {
        content: [{ type: "text", text: `工具执行失败：${error instanceof Error ? error.message : String(error)}` }],
        isError: true,
      };
    }
  }

  /** UI-facing snapshot of every plugin. */
  listViews(runtimeByPlugin: Record<string, Record<string, unknown>> = {}): PluginView[] {
    const sources = this.store.listSources();
    return this.manifests.map((manifest) => {
      const config = this.config(manifest.id);
      const missingFields = manifest.fields
        .filter((field) => field.required && !present(config[field.key]))
        .map((field) => field.label);
      const enabled = this.enabled(manifest.id);
      const configured = missingFields.length === 0;
      const categories = manifest.source?.types ?? [];
      return {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        icon: manifest.icon,
        category: manifest.category,
        version: manifest.version,
        value: manifest.value,
        setupHint: manifest.setupHint,
        defaultEnabled: manifest.defaultEnabled,
        locked: Boolean(manifest.locked),
        dynamic: Boolean(manifest.dynamic),
        enabled,
        configured,
        canTest: Boolean(manifest.test) || manifest.id === "feishu",
        missingFields,
        status: enabled ? (configured ? "ready" : "needs_setup") : "disabled",
        fields: manifest.fields.map((field) => {
          const value = config[field.key];
          const common = { ...field, hasValue: present(value) };
          if (field.secret || field.type === "password") return { ...common, value: undefined };
          return { ...common, value: value as string | number | boolean | string[] | undefined };
        }),
        source: manifest.source
          ? {
              types: manifest.source.types,
              label: manifest.source.label,
              description: manifest.source.description,
              observe: manifest.source.observe,
              sourceFields: manifest.source.sourceFields,
              sourceCount: sources.filter((source) => categories.includes(source.type)).length,
            }
          : undefined,
        tools: manifest.tools.map((tool) => ({
          name: tool.name,
          label: tool.label,
          description: tool.description,
          risk: tool.risk,
          enabled: enabled && this.toolEnabled(manifest.id, tool.name),
        })),
        runtime: runtimeByPlugin[manifest.id],
      };
    });
  }

  view(id: string, runtime?: Record<string, unknown>): PluginView | undefined {
    return this.listViews(runtime ? { [id]: runtime } : {}).find((item) => item.id === id);
  }

  /** Apply an enabled toggle, config patch, secret clear list, and/or per-tool permissions. */
  update(
    id: string,
    patch: {
      enabled?: boolean;
      config?: Record<string, unknown>;
      clearSecrets?: string[];
      tools?: Record<string, boolean>;
    },
  ): PluginView | undefined {
    const manifest = this.byId.get(id);
    if (!manifest) return undefined;
    const next: Partial<PluginState> = {};
    // Core plugins cannot be switched off; ignore an enabled patch rather than
    // letting a stale UI hide the agent's basic tools.
    if (typeof patch.enabled === "boolean" && !manifest.locked) next.enabled = patch.enabled;
    const hasConfigPatch = Boolean(patch.config && typeof patch.config === "object");
    const clearSecretKeys = Array.isArray(patch.clearSecrets)
      ? patch.clearSecrets.filter((key): key is string => typeof key === "string")
      : [];
    if (hasConfigPatch || clearSecretKeys.length > 0) {
      const merged: Record<string, unknown> = { ...(this.state(id).config ?? {}) };
      for (const key of clearSecretKeys) {
        const field = manifest.fields.find((item) => item.key === key && (item.secret || item.type === "password"));
        if (field) delete merged[key];
      }
      if (hasConfigPatch) {
        for (const [key, value] of Object.entries(patch.config!)) {
          const field = manifest.fields.find((item) => item.key === key);
          if (!field) continue;
          // Secrets and password fields are never returned to the browser; an empty/null patch means "keep existing".
          if (
            (field.secret || field.type === "password") &&
            (value === undefined || value === null || (typeof value === "string" && !value.trim()))
          ) {
            continue;
          }
          merged[key] = this.normalizeField(field, value);
        }
      }
      next.config = merged;
    }
    if (patch.tools && typeof patch.tools === "object") {
      const tools: Record<string, boolean> = { ...(this.state(id).tools ?? {}) };
      for (const [name, value] of Object.entries(patch.tools)) {
        if (manifest.tools.some((tool) => tool.name === name) && typeof value === "boolean") tools[name] = value;
      }
      next.tools = tools;
    }
    if (id === "skydive" && next.enabled === false) revokeSkydive(this.store);
    this.persist(id, next);
    return this.view(id);
  }

  private normalizeField(field: PluginField, value: unknown): unknown {
    switch (field.type) {
      case "number": {
        if (value === "" || value === null || value === undefined || (typeof value === "string" && !value.trim())) {
          return field.default ?? undefined;
        }
        const number = Number(value);
        if (!Number.isFinite(number)) return field.default ?? undefined;
        return Math.min(field.max ?? Number.MAX_SAFE_INTEGER, Math.max(field.min ?? Number.MIN_SAFE_INTEGER, number));
      }
      case "boolean": {
        if (typeof value === "boolean") return value;
        if (typeof value === "string") {
          const normalized = value.trim().toLowerCase();
          if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "") return false;
          if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
        }
        return Boolean(value);
      }
      case "select": {
        const text = typeof value === "string" ? value.trim() : value === null ? "" : String(value ?? "");
        const allowed = field.options?.map((option) => option.value) ?? [];
        if (!allowed.length || allowed.includes(text)) return text;
        return typeof field.default === "string" ? field.default : allowed[0];
      }
      case "string-list":
        return Array.isArray(value)
          ? value
              .filter((item): item is string => typeof item === "string")
              .map((item) => item.trim())
              .filter(Boolean)
              .slice(0, 50)
          : typeof value === "string"
            ? value
                .split(/\r?\n|,/)
                .map((item) => item.trim())
                .filter(Boolean)
                .slice(0, 50)
            : [];
      default:
        return typeof value === "string" ? value.trim() : value === null ? "" : String(value ?? "");
    }
  }

  async test(id: string): Promise<{ ok: boolean; message: string; detail?: Record<string, unknown> } | undefined> {
    const manifest = this.byId.get(id);
    if (!manifest?.test) return undefined;
    try {
      return await manifest.test(this.toolContext(id));
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Fire the plugin's always-on hook (called from the runtime tick). */
  async tick(now: Date): Promise<void> {
    for (const manifest of this.manifests) {
      if (!manifest.onTick || !this.enabled(manifest.id)) continue;
      const context: PluginTickContext = { store: this.store, pluginId: manifest.id, config: this.config(manifest.id), now };
      try {
        await manifest.onTick(context);
      } catch (error) {
        console.error(`[plugin:${manifest.id}] tick failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** Notify one plugin that its state changed (used by Feishu to restart its watcher). */
  async notifyChanged(id: string): Promise<void> {
    const manifest = this.byId.get(id);
    if (!manifest?.onConfigChanged) return;
    try {
      await manifest.onConfigChanged(this.toolContext(id));
    } catch (error) {
      console.error(`[plugin:${id}] onConfigChanged failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  toolContext(pluginId: string, extra: Partial<PluginToolContext> = {}): PluginToolContext {
    return {
      store: this.store,
      pluginId,
      config: this.config(pluginId),
      ...extra,
    };
  }
}
