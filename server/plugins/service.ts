/**
 * Runtime registry of plugins plus the user's per-plugin state.
 *
 * The control plane asks this service three questions: "is this plugin usable
 * right now?", "which tools may this task call?", and "which prompt fragment
 * belongs to this task?". Because state is read from config.json on every call,
 * toggling a plugin takes effect on the next scheduler tick without a restart.
 */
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
  private readonly manifests: PluginManifest[];
  private readonly byId: Map<string, PluginManifest>;

  constructor(store: Store, manifests: PluginManifest[]) {
    this.store = store;
    this.manifests = manifests;
    this.byId = new Map(manifests.map((manifest) => [manifest.id, manifest]));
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
    return { ...defaultsFor(manifest.fields), ...legacy, ...(this.state(id).config ?? {}) };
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
    options: { explicitTools?: boolean } = {},
  ): string[] {
    const ids = new Set<string>();
    const sourcePlugin = pluginForSourceType(sourceType);
    if (sourcePlugin && this.enabled(sourcePlugin.id)) ids.add(sourcePlugin.id);
    if (options.explicitTools) {
      for (const name of toolNames) {
        const owner = this.toolOwner(name);
        if (owner && owner.workerInstructions && this.enabled(owner.id)) ids.add(owner.id);
      }
    }
    return [...ids]
      .map((id) => this.byId.get(id)?.workerInstructions)
      .filter((text): text is string => Boolean(text?.trim()));
  }

  chatHints(): string[] {
    return this.manifests
      .filter((manifest) => this.enabled(manifest.id) && manifest.chatHint?.trim())
      .map((manifest) => `- ${manifest.name}：${manifest.chatHint!.trim()}`);
  }

  sourcePluginFor(type: SourceType): PluginManifest | undefined {
    return pluginForSourceType(type);
  }

  sourceEnabled(type: SourceType): boolean {
    const plugin = pluginForSourceType(type);
    // The synthetic demo source has no plugin by design.
    if (!plugin) return type === "demo";
    return this.enabled(plugin.id);
  }

  /** Poll adapter dispatch; disabled plugins stop being observed immediately. */
  async fetchSource(source: Source): Promise<SourceItem[]> {
    if (source.type === "demo") {
      const { demoItems } = await import("../sources.js");
      return demoItems();
    }
    const plugin = pluginForSourceType(source.type);
    if (!plugin) throw new Error(`没有插件提供 source 类型 ${source.type}`);
    if (!this.enabled(plugin.id)) throw new Error(`插件「${plugin.name}」已停用`);
    if (!plugin.source?.fetch) return [];
    return plugin.source.fetch({ source, config: this.config(plugin.id), store: this.store });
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
      const result = await found.tool.execute(
        { ...context, pluginId: found.manifest.id, config: this.config(found.manifest.id) },
        args,
      );
      return { content: result.content, isError: Boolean(result.isError) };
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
