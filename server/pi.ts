import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Model } from "@earendil-works/pi-ai";
import type { AccountRecord, AppState, Monitor, OwnerProfile, Schedule, ScheduleFrequency, Source, SourceConfig, SourceType, Task, WorkerToolSpec } from "./types.js";
import { ownerPromptLine } from "./identity.js";
import { describeMonitor, summaryLimitFromIntent } from "./core.js";
import { assertPublicUrlSyntax, safeFetchText, stripHtml } from "./net.js";
import { connectorById, connectorSummary, isPushSourceType } from "./connectors.js";
import { GATEWAY_TOOLS } from "./gateway.js";
import { BUILTIN_PLUGINS, pluginForSourceType, pluginSourceTypes } from "./plugins/registry.js";
import { buildPluginSourceConfig } from "./plugins/source-config.js";
import { getProvider, providerModels } from "./providers.js";
import { formatVolumePolicy } from "./volume.js";
import { createWebhookSecret, webhookEndpoint } from "./webhook.js";
import { CHINESE_STYLE_RULES } from "./style.js";

export function getModels() {
  return builtinModels();
}

export function resolveModel(models: ReturnType<typeof getModels>, providerId: string, requested?: string): Model<any> {
  const provider = getProvider(providerId);
  const candidates = [requested, process.env.PI_MODEL, ...providerModels(provider.id)];
  for (const id of candidates) {
    if (!id) continue;
    const model = models.getModel(provider.id as any, id);
    if (model) return model;
  }
  throw new Error(`No ${provider.label} model found. Tried: ${candidates.filter(Boolean).join(", ")}`);
}

export function textResult(text: string, isError = false) {
  return {
    content: [{ type: "text" as const, text }],
    details: {},
    isError,
  };
}

function tool(name: string, label: string, description: string, parameters: object, execute: AgentTool<any>["execute"]): AgentTool<any> {
  return { name, label, description, parameters, execute };
}

export interface ChatToolContext {
  getState(): AppState;
  save(): void;
  createMonitor(input: {
    name: string;
    intent: string;
    sourceIds: string[];
    volume?: unknown;
    maxSummaryChars?: number;
    tools?: string[];
    output?: unknown;
  }): Monitor;
  updateMonitor(
    id: string,
    patch: {
      name?: string;
      intent?: string;
      sourceIds?: string[];
      enabled?: boolean;
      volume?: unknown;
      maxSummaryChars?: number | null;
      tools?: string[];
      output?: unknown;
    },
  ): Monitor | undefined;
  addSource(input: { name: string; type: SourceType; config: SourceConfig }): Source;
  listPendingApprovals(): Array<{ id: string; title: string; channel: string; body: string; createdAt: string }>;
  decideApproval(id: string, approve: boolean): { id: string; status: string } | undefined;
  readProfile(): { profile: string };
  findProfileDuplicate?(content: string): { dimension: string; line: number; text: string } | undefined;
  moveProfileEntry?(fromDimension: string, line: number, toDimension: string, content: string): string;
  dedupeProfile?(dimension: string, content: string): number;
  /**
   * Append with supersede semantics: a correction of an existing fact replaces
   * it instead of being rejected as a duplicate.
   */
  appendProfile?(
    dimension: string,
    content: string,
  ): { outcome: "written" | "duplicate" | "superseded"; matchedText?: string };
  /** Run a gateway tool in the control plane (same guards as background runs). */
  runGatewayTool?(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  /**
   * Enabled plugin tool definitions resolved by the control plane. When set,
   * chat dynamically exposes exactly the enabled plugin tools (Calendar, WeChat,
   * Alipay, Feishu, Web, Research, etc.) and omits disabled plugins' tools.
   */
  pluginTools?: WorkerToolSpec[];
  /** Feishu capability state, for "is it configured / is it connected" questions. */
  feishuStatus?(): {
    configured: boolean;
    appId?: string;
    hasSecret: boolean;
    defaultChatId?: string;
    transport: "ws" | "poll" | "off";
    mode: "auto" | "ws" | "poll";
    connected: boolean;
    lastEventAt?: string;
    lastError?: string;
    chats: number;
  };
  /** Store the non-secret half of the Feishu config; the secret stays in Settings. */
  feishuConfigure?(patch: {
    appId?: string;
    defaultChatId?: string;
    mode?: "auto" | "ws" | "poll";
    watchEnabled?: boolean;
  }): { configured: boolean; hasSecret: boolean };
  /** Queue one piece of work with its own instruction, without a Monitor. */
  createTask?(input: { instruction: string; url?: string }): Task;
  addSchedule?(input: {
    instruction: string;
    timeOfDay: string;
    frequency: ScheduleFrequency;
    weekday?: number;
  }): Schedule;
  listSchedules?(): Schedule[];
  removeSchedule?(id: string): boolean;
  updateProfile(dimension: string, mode: "append" | "replace", content: string): string;
  /** Recall relevant Memory RSI entries (exact + hybrid semantic) for live Q&A. */
  recallMemory?(query: string, limit?: number): Array<{ layer: string; dimension: string; content: string; score: number }>;
  listInbox?(query: { limit?: number; status?: "new" | "routed" | "ignored" }): {
    events: Array<{ id: string; sourceId: string; title: string; url: string; status: string; receivedAt: string }>;
    total: number;
  };
  routeInbox?(eventIds: string[], monitorId: string): { created: number; skipped: number; missing: number };
  usageReport?(limit: number): {
    today: { runs: number; failed: number; inputTokens: number; outputTokens: number; costUsd: number };
    runs: Array<{
      id: string;
      taskId: string;
      title?: string;
      status: string;
      costUsd: number;
      inputTokens: number;
      outputTokens: number;
      error?: string;
      tracePath?: string;
      startedAt: string;
    }>;
  };
  buildDigest(date?: string): string;
  buildWeekly?(weeksAgo?: number): string;
  getTask(id: string): Task | undefined;
  /** Resolve the active user's API key per provider without relying on global process.env. */
  apiKeyFor?(provider: string): string | undefined;
}

function summarizeState(state: AppState): string {
  const sources = state.sources.map((source) => `- ${source.id}: ${source.name} (${source.type})`).join("\n");
  const monitors = state.monitors
    .map(
      (monitor) =>
        `- ${monitor.id}: ${monitor.name} → ${monitor.sourceIds.join(", ")} (${monitor.enabled ? "on" : "off"}; ${formatVolumePolicy(monitor.volume)}; tools=${monitor.tools?.join("+") || "all"}; output=${monitor.output?.channel ?? "local"}/${monitor.output?.notify ?? "always"})`,
    )
    .join("\n");
  return `Sources:\n${sources || "(none)"}\n\nMonitors:\n${monitors || "(none)"}`;
}

export interface ChatPromptExtras {
  /** Rendered long-term profile (already trimmed to its budget). */
  profile?: string;
  /** Recalled Memory RSI context for the current turn (exact boundaries + hybrid semantic hits). */
  recalledMemory?: string;
  /** Who this instance serves; empty until the owner is named. */
  owner?: OwnerProfile;
  /** Local account, used when the owner has no Heron-level name yet. */
  account?: AccountRecord;
  /** Recent turns of this conversation, oldest first, already clipped. */
  recent?: Array<{ role: "user" | "assistant"; text: string; at?: string }>;
  /** One short line per enabled plugin, so the assistant knows what it can do. */
  pluginHints?: string[];
  /** Workbench role/instructions when this conversation belongs to a workbench. */
  workbenchContext?: string;
  /** Local time the turn starts; the model cannot resolve "上周" without it. */
  now?: Date;
}

function formatChatNow(now: Date): string {
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())} ${weekdays[now.getDay()]}`;
}

export function chatSystemPrompt(state: AppState, extras: ChatPromptExtras = {}): string {
  const now = extras.now ?? new Date();
  const recent = (extras.recent ?? []).filter((item) => item.text.trim());
  const memoryBlock = extras.profile?.trim()
    ? [`关于他的长期记忆（USER.md，跨会话有效）：`, extras.profile.trim()].join("\n")
    : "关于他的长期记忆：还没有记录。只有他明确说出稳定的事实时，才用 update_profile 记一条。";
  const rsiBlock = extras.recalledMemory?.trim()
    ? `\n\n与本轮相关的动态记忆召回（Memory RSI，按精确边界+语义混合排序）：\n${extras.recalledMemory.trim()}`
    : "";
  const owner = extras.owner;
  const ownerBlock = owner?.name?.trim() || extras.account?.username
    ? ownerPromptLine(extras.account, owner)
    : "你还不知道主人怎么称呼自己。他第一次说名字或称呼时，用 update_profile 记到 identity 维度，之后一直这么叫他。";
  const workbenchBlock = extras.workbenchContext?.trim()
    ? `\n\n${extras.workbenchContext.trim()}\n工作台交付物可以使用标题、列表和表格；这些格式要求优先于上面的通用“不要用表格”限制。`
    : "";
  return [
    "你是 Heron，一个长期住在用户电脑里的助理：替他关注几个信息源，挑出值得看的，把结果讲清楚。",
    "你同时负责对话，并管理他的关注任务（Monitor）。",
    "",
    ownerBlock,
    workbenchBlock,
    "",
    "说话方式（最重要）：",
    "- 像同事发消息：先给结论，再给最少必要的解释。不要客服腔，也不要产品文档腔。",
    "- 短句，一段只讲一件事。通常不超过 4 行；确实要列步骤时最多 3 条。",
    "- 不要“好的 / 当然 / 没问题 / 另外值得一提的是 / 希望对你有帮助”这类开场和收尾。",
    "- 不用 emoji，不堆粗体，不要复述用户刚说过的话。",
    "- 不向用户展示内部 id（mon_ / task_ / run_ / ses_ 开头）或字段名；要指代某个任务就用它的名字。",
    "- 没有实际调用工具，就不要说“已经写入 / 已经修改 / 已经分派 / 已完成”；先做，再报结果。",
    "- 不要用「字段：值」的键值对、表格或每行一个标签；需要分点就用短句列表。",
    "- 不确定就直说“不确定”，只讲你能确认的部分。",
    "- 数字、状态、标题一律以工具返回的结果为准；不要把“跳过”说成“完成”，数不清就说数不清。",
    "- 需要他决定时，只问一个问题，并给出你建议的默认值。",
    "",
    "怎么做事：",
    "- 用户提出长期关注需求时用 create_monitor。intent 用他的原话，保留判断标准和输出要求，不要自己加字数、结构或语气规则。",
    "- 处理节奏默认“有新内容就分析、每次最多 5 条、每天 50 条”。创建时用一句话说清每次条数、每天上限和成本（每条约 $0.003），并说明可以改。",
    "- 用户明确说“全部 / 每篇 / 都要”时，把每次条数调高（最多 20），同时把成本说清楚。",
    "- 用户没说清楚的地方，先按最省钱的默认值做，再补一句“要改告诉我”。",
    "- 来源由约 45 秒一次的轮询驱动；continuous 指“拉到新内容就分析”，不是说不轮询。",
    "- 来源直接建：用户给链接或检索条件时用 source 参数顺带建好，不要让他先配置来源。",
    "- 用户贴链接或问“这篇文章说什么”时，用 fetch_url 读正文再回答；不要凭 URL 猜内容。",
    "- 用户问本地笔记/文件时用 list_files 找到再 read_file；只能读允许目录，路径不确定就先列目录。",
    "- 要查最新的论文或资料用 arxiv_search / web_search；搜索服务没配就直说，不要编结果。",
    "- 用户要的是**一次性**的事（读这篇、整理这份报告），用 create_task，不要为此建 Monitor。",
    "- 用户要的是**按时间重复**的事（每天早上、每周一），用 schedule_task，时间是本地 HH:MM；这不是 Monitor，不需要来源。",
    "- Monitor 只用于「持续盯一个新内容来源」。用户问计划任务/一次性任务时，用 list_schedules 或 list_tasks，别把两者混起来。",
    "- 用户问收件箱或未分派内容，用 list_inbox；要把某条分给关注任务，用 route_inbox_item。",
    "- 用户问真实成本、哪次运行最贵、有没有失败，用 usage_report；不要拿条数乘单价冒充账单。",
    "- 结果只出现在应用内结果列表和关注任务页，不会自动出现在对话里。",
    "- 手工分派的收件箱条目会作为独立任务立刻处理，不等下一批。",
    "- 不要猜结果 id；需要时先用 list_tasks 按标题找。",
    "- 比较两个数字前先对齐时间窗口：daily_digest 按本地自然日，list_tasks 默认是最近若干条（不限日期）。",
    "",
    "记忆（只记长期稳定的五类）：",
    "- 身份与场景、长期目标与项目、关注领域与信息源、输出偏好、边界与约束。用 update_profile 写入对应维度。",
    "- 一次任务里的字数、频率、某篇论文的结论都不算偏好，不要写进画像；这些属于那条关注任务的 intent。",
    "- update_profile 默认用 append；只有用户明确说“改写/替换/合并”才用 replace。跨维度重复的事实不要重复写。",
    "",
    "能力边界（被问到时如实说）：",
    ...(extras.pluginHints?.length
      ? ["已启用的插件能力：", ...extras.pluginHints.map((hint) => `  ${hint}`)]
      : ["当前没有启用任何插件；先让他在左侧「插件」里打开需要的应用。"]),
    "- 插件在左侧「插件」页开关和配置（飞书、日历、微信、支付宝、arXiv、RSS、推送入口、网页能力、自进化等）。能力没有列出来就是没有，直接说没有，不要假装完成。",
    extras.pluginHints?.some((hint) => hint.includes("飞书"))
      ? "- 飞书是双向的：配置好应用后，机器人所在会话的新消息会自动进收件箱；你也可以用 feishu_* 工具发消息、读会话、读写飞书文档 / 多维表格 / 电子表格。App Secret 必须由他本人在插件页填，绝不索要、也不要让他发在对话里。"
      : "",
    extras.pluginHints?.some((hint) => hint.includes("飞书"))
      ? "- 飞书写操作（发消息、追加文档、写表格）是对外可见的副作用，只有用户明确让你做时才做，做完说清发到哪、改了什么。"
      : "",
    "- 没有启用的能力就说没有；不要编造结果，也不要建议用户去改环境变量——插件页就是配置入口。",
    "- 个人微信没有官方机器人 API：接入方式是企业微信/公众号推送和本地聊天记录归档（见「微信」插件）；个人微信账号本身不登录、不自动发消息。",
    "- 结果默认进应用内结果列表；也可以发到 webhook 或指定飞书会话。外发建议开启“发送前审批”。",
    "",
    "",
    "中文写法：",
    ...CHINESE_STYLE_RULES,
    "",
    `现在是 ${formatChatNow(now)}。他说“今天 / 上周 / 最近”时按这个时间算；不确定具体日期就直接问。`,
    "",
    memoryBlock + rsiBlock,
    "",
    "优先级：他的边界与约束 > 输出偏好 > 当前关注任务的 intent。冲突时按这个顺序，并在回复里说清你按哪条做了。",
    recent.length
      ? ["", "这段对话最近几轮（从旧到新，只是让你接上上下文，不要复述、不要引用原话）：", ...recent.map((item) => `- ${item.role === "user" ? "他" : "你"}：${item.text}`)].join("\n")
      : "",
    "",
    "当前状态：",
    summarizeState(state),
  ].join("\n");
}

function gatewayChatTool(
  name: string,
  label: string,
  description: string,
  parameters: object,
  ctx: ChatToolContext,
): AgentTool<any> {
  return tool(name, label, description, parameters, async (_id, params: any) => {
    if (!ctx.runGatewayTool) return textResult("这个工具当前不可用。", true);
    const result = await ctx.runGatewayTool(name, (params ?? {}) as Record<string, unknown>);
    return textResult(result.text, result.isError);
  });
}

const CHAT_SKIPPED_PLUGIN_TOOLS = new Set(["web_fetch", "remember", "notify_user"]);

function allMonitorToolNames(): string[] {
  return [...new Set([...GATEWAY_TOOLS, ...BUILTIN_PLUGINS.flatMap((plugin) => plugin.tools.map((tool) => tool.name))])];
}

function resolveDynamicChatGatewayTools(ctx: ChatToolContext): AgentTool<any>[] {
  if (ctx.pluginTools !== undefined) {
    const tools: AgentTool<any>[] = [];
    if (ctx.pluginTools.some((spec) => spec.name === "web_fetch")) {
      tools.push(fetchUrlTool(ctx));
    }
    for (const spec of ctx.pluginTools) {
      if (CHAT_SKIPPED_PLUGIN_TOOLS.has(spec.name)) continue;
      tools.push(gatewayChatTool(spec.name, spec.label, spec.description, spec.parameters, ctx));
    }
    return tools;
  }
  return legacyGatewayChatTools(ctx);
}

function fetchUrlTool(ctx: ChatToolContext): AgentTool<any> {
  return tool(
    "fetch_url",
    "Read a web page",
    [
      "Fetch one http(s) URL and return its readable text (scripts and tags stripped, max 8k chars).",
      "Use it whenever the user pastes a link or asks about something only the live page can answer.",
      "Private/loopback/invalid URLs are refused by the same guard the background workers use.",
    ].join(" "),
    {
      type: "object",
      properties: { url: { type: "string", description: "Absolute http(s) URL" } },
      required: ["url"],
      additionalProperties: false,
    },
    async (_id, params: any) => {
      const url = String(params?.url ?? "").trim();
      if (!/^https?:\/\//i.test(url)) return textResult("需要完整 http(s) 链接。", true);
      // Same gateway the workers use: one implementation, one SSRF guard and
      // one audit row for every page the agent reads, chat included.
      if (ctx.runGatewayTool) {
        const result = await ctx.runGatewayTool("web_fetch", { url });
        if (result.isError) return textResult(`抓取失败：${result.text}`, true);
        return textResult(result.text);
      }
      try {
        const page = await safeFetchText(url);
        const text = stripHtml(page.text).replace(/\n{3,}/g, "\n\n").trim();
        if (!text) return textResult("页面没有可读正文（可能是纯图片或需要登录）。", true);
        return textResult(`${url}\n\n${text.slice(0, 8_000)}`);
      } catch (error) {
        return textResult(`抓取失败：${error instanceof Error ? error.message : String(error)}`, true);
      }
    },
  );
}

function legacyGatewayChatTools(ctx: ChatToolContext): AgentTool<any>[] {
  return [
    fetchUrlTool(ctx),
    gatewayChatTool(
      "read_file",
      "Read a local file",
      "Read a text file from the user's allowed folder. Relative paths only; anything outside the folder is refused.",
      {
        type: "object",
        properties: { path: { type: "string", description: "Relative path, e.g. notes/project.md" } },
        required: ["path"],
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "list_files",
      "List the allowed folder",
      "List files and directories under the user's allowed folder before reading one.",
      {
        type: "object",
        properties: { path: { type: "string", description: "Relative directory, default '.'" } },
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "arxiv_search",
      "Search arXiv",
      "Search arXiv by topic and return the newest matching papers with title, link, date and abstract.",
      {
        type: "object",
        properties: {
          query: { type: "string", description: "Search terms" },
          limit: { type: "number", description: "Max results, default 5" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "web_search",
      "Search the web",
      "Search the public web (needs TAVILY_API_KEY or BRAVE_API_KEY in .env). Returns titles, links and snippets.",
      {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "number", description: "Max results, default 5" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "feishu_list_chats",
      "List Feishu chats",
      "List the Feishu group chats and direct chats the bot belongs to, with their chatId. Use it before sending to a group whose id you do not know.",
      { type: "object", properties: {}, additionalProperties: false },
      ctx,
    ),
    gatewayChatTool(
      "feishu_read_messages",
      "Read a Feishu chat",
      "Read the most recent messages of one Feishu chat (newest last). Use it when the user asks what was said in a group.",
      {
        type: "object",
        properties: {
          chatId: { type: "string", description: "Chat id (oc_...); defaults to the configured chat" },
          limit: { type: "number", description: "How many messages, default 20, max 50" },
        },
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "feishu_send_message",
      "Send a Feishu message",
      "Send a plain-text message to a Feishu chat as the bot (max 4000 characters). A visible side effect: only do it when the user asked.",
      {
        type: "object",
        properties: {
          chatId: { type: "string", description: "Chat id (oc_...); defaults to the configured default chat" },
          text: { type: "string", description: "Message body, plain text" },
          replyToMessageId: { type: "string", description: "Optional: reply in the thread of this message id" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "feishu_doc",
      "Read or edit a Feishu document",
      "Feishu docx: read (plain text), blocks (block ids + text), append (add a paragraph — a visible edit), create (new document). Accepts a doc id or a Feishu doc/wiki link.",
      {
        type: "object",
        properties: {
          action: { type: "string", enum: ["read", "blocks", "append", "create"] },
          documentId: { type: "string", description: "Document id or Feishu doc/wiki URL" },
          url: { type: "string", description: "Alias for documentId" },
          title: { type: "string", description: "For action=create" },
          text: { type: "string", description: "For action=append" },
          index: { type: "number", description: "For action=append: insert position, default end" },
          parentBlockId: { type: "string", description: "For action=append: parent block" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "feishu_bitable",
      "Work with a Feishu bitable",
      "Feishu 多维表格: tables, fields, search (read records, optional filter), create (add records), update (change one). Accepts the bitable URL or appToken.",
      {
        type: "object",
        properties: {
          action: { type: "string", enum: ["tables", "fields", "search", "create", "update"] },
          url: { type: "string", description: "Bitable URL" },
          appToken: { type: "string", description: "Alias for url (the base token)" },
          tableId: { type: "string", description: "Table id (tbl...)" },
          limit: { type: "number", description: "For search: max records, default 20" },
          filter: { type: "object", description: "For search: Feishu filter object" },
          fields: { type: "object", description: "For create/update: field name to value" },
          records: { type: "array", description: "For create: array of fields objects" },
          recordId: { type: "string", description: "For update" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      ctx,
    ),
    gatewayChatTool(
      "feishu_sheet",
      "Work with a Feishu spreadsheet",
      "Feishu 电子表格: sheets (list), read (values of a range), append (add rows), write (overwrite a range). Ranges look like <sheetId>!A1:C10.",
      {
        type: "object",
        properties: {
          action: { type: "string", enum: ["sheets", "read", "append", "write"] },
          url: { type: "string", description: "Spreadsheet URL" },
          spreadsheetToken: { type: "string", description: "Alias for url" },
          range: { type: "string", description: "Range such as <sheetId>!A1:C10" },
          values: { type: "array", description: "2D array of cells" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      ctx,
    ),
  ];
}

export function chatTools(ctx: ChatToolContext): AgentTool<any>[] {
  return [
    tool(
      "list_connectors",
      "List connectors",
      "List built-in connector types, their observe mode, and auth requirement.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => textResult(connectorSummary()),
    ),
    tool(
      "list_sources",
      "List sources",
      "List all configured sources with id, name, type, and last error.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const state = ctx.getState();
        return textResult(
          state.sources
            .map((source) => `${source.id} | ${source.name} | ${source.type}${source.lastError ? ` | error: ${source.lastError}` : ""}`)
            .join("\n") || "(no sources)",
        );
      },
    ),
    tool(
      "add_source",
      "Add RSS source",
      "Add a new RSS/Atom source. Use this only for real feed URLs.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Display name" },
          url: { type: "string", description: "RSS/Atom feed URL" },
        },
        required: ["name", "url"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const name = String(params?.name ?? "").trim();
        const url = String(params?.url ?? "").trim();
        if (!name) return textResult("添加失败：需要来源名称。", true);
        if (!/^https?:\/\//i.test(url)) return textResult("添加失败：需要 http(s) RSS/Atom 链接。", true);
        try {
          assertPublicUrlSyntax(url);
          const source = ctx.addSource({
            name,
            type: "rss",
            config: { url, maxItems: 4 },
          });
          return textResult(`已添加 source：${source.name}（${source.id}）。`);
        } catch (error) {
          return textResult(`添加失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "add_calendar_source",
      "Add calendar source",
      "Add an ICS calendar feed as a polling source. Use only for a real http(s) ICS URL.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Display name" },
          url: { type: "string", description: "ICS feed URL" },
        },
        required: ["name", "url"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const name = String(params?.name ?? "").trim();
        const url = String(params?.url ?? "").trim();
        if (!name) return textResult("添加失败：需要日历来源名称。", true);
        if (!/^https?:\/\//i.test(url)) return textResult("添加失败：需要 http(s) ICS URL。", true);
        try {
          assertPublicUrlSyntax(url);
          const source = ctx.addSource({
            name,
            type: "calendar",
            config: { url, maxItems: 10 },
          });
          return textResult(`已添加 Calendar source：${source.name}（${source.id}）。`);
        } catch (error) {
          return textResult(`添加失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "add_webhook_source",
      "Add webhook source",
      "Create a generic JSON webhook endpoint. The user can POST events to the returned URL. Use only for official platform webhooks or user-controlled scripts.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Display name" },
          platform: {
            type: "string",
            enum: ["webhook", "feishu", "slack", "email", "wecom", "dingtalk", "ruliu"],
            description: "Payload format. Defaults to generic webhook.",
          },
          secret: { type: "string", description: "Optional shared token; generated when omitted" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        try {
          const secret = String(params.secret ?? "").trim() || createWebhookSecret();
          const allowed = ["feishu", "slack", "email", "wecom", "dingtalk", "ruliu"] as const;
          const platform = allowed.includes(params.platform) ? (params.platform as (typeof allowed)[number]) : "webhook";
          const source = ctx.addSource({
            name: String(params.name),
            type: platform,
            config: { secret },
          });
          return textResult(
            `已添加 ${platform} source：${source.name}（${source.id}）。\nPOST ${webhookEndpoint(source)}`,
          );
        } catch (error) {
          return textResult(`添加失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "list_monitors",
      "List monitors",
      "List every monitor in plain Chinese: what it watches, how often it checks, how it judges, where results go, and whether it is running.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const state = ctx.getState();
        if (!state.monitors.length) return textResult("目前没有任何 Monitor。");
        return textResult(
          state.monitors
            .map((monitor) => {
              const lines = describeMonitor(monitor, state.sources);
              return `${lines.join("\n")}\n（内部 id：${monitor.id}，只给你调用工具用，不要给用户看）`;
            })
            .join("\n\n"),
        );
      },
    ),
    tool(
      "create_monitor",
      "Create monitor",
      "Create a standing monitor (supervision task) for one or more sources. The intent is the user's natural-language requirement. Include volume policy for high-frequency sources; use mode=immediate when the user asks for every item.",
      {
        type: "object",
        properties: {
          name: { type: "string", description: "Short display name" },
          intent: { type: "string", description: "What to look for and how to summarize; include language/length if relevant" },
          sourceIds: { type: "array", items: { type: "string" }, description: "Existing source ids. Omit when you pass `source`." },
          source: {
            type: "object",
            description:
              "Create the source on the fly instead of asking the user to configure one first. Supports any built-in plugin source type (arXiv, RSS, GitHub, Hacker News, Amap, Finance FX, Weather, V2EX, Todoist, IMAP, etc.).",
            properties: {
              type: {
                type: "string",
                enum: pluginSourceTypes(),
              },
              name: { type: "string" },
              query: { type: "string", description: "Query/keyword filter (e.g. arXiv query or keyword)" },
              url: { type: "string", description: "Feed, ICS, or target URL" },
              config: {
                type: "object",
                description: "Plugin-specific source fields (e.g. { repo: 'owner/name' } for github, { base: 'USD', quote: 'CNY', belowThreshold: 7.15 } for finance_fx, { origin, destination } for amap)",
              },
            },
            required: ["type"],
            additionalProperties: false,
          },
          volume: {
            type: "object",
            description:
              "How much to analyse. Default for high-volume feeds: continuous with topK=5. Use immediate only when the user wants every item and accepts the cost.",
            properties: {
              mode: { type: "string", enum: ["continuous", "immediate", "rate_limited"] },
              minIntervalMinutes: { type: "number", description: "Only for the legacy rate_limited mode" },
              topK: { type: "number", description: "Max items per batch; this is the 'one batch' cap the user can change (1-20)" },
              maxTasksPerDay: { type: "number", description: "Daily cost ceiling (1-200)" },
            },
            required: ["mode", "topK", "maxTasksPerDay"],
            additionalProperties: false,
          },
          maxSummaryChars: {
            type: "number",
            description: "Only set this when the user explicitly asks for a length (e.g. 500). Never invent one.",
          },
          tools: {
            type: "array",
            description:
              "Tools the worker may use. Omit for all of them. External/write tools have visible side effects.",
            items: { type: "string", enum: allMonitorToolNames() },
          },
          output: {
            type: "object",
            description:
              "Where results go. Use notify=approval when a human should review before sending. For channel=feishu pass the target chatId (oc_...).",
            properties: {
              channel: { type: "string", enum: ["local", "webhook", "feishu"] },
              notify: { type: "string", enum: ["always", "approval"] },
              webhookUrl: { type: "string", description: "Required for channel=webhook; Slack-style incoming webhook URL" },
              chatId: { type: "string", description: "Required for channel=feishu: the Feishu chat id (oc_...)" },
            },
            additionalProperties: false,
          },
        },
        required: ["name", "intent"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const monitorName = String(params?.name ?? "").trim();
        const intent = String(params?.intent ?? "").trim();
        if (!monitorName) return textResult("创建失败：需要关注任务名称 name。", true);
        if (!intent) return textResult("创建失败：需要判断标准 intent。", true);

        let validatedTools: string[] | undefined;
        if (params.tools !== undefined) {
          if (!Array.isArray(params.tools) || !params.tools.every((item: unknown) => typeof item === "string")) {
            return textResult("创建失败：tools 必须是工具名字符串数组。", true);
          }
          const allowedToolSet = new Set(allMonitorToolNames());
          const unknownTools = (params.tools as string[]).filter((toolName) => !allowedToolSet.has(toolName));
          if (unknownTools.length) {
            return textResult(`创建失败：未知工具 ${unknownTools.join(", ")}。`, true);
          }
          validatedTools = [...new Set(params.tools as string[])];
        }

        let sourceIds: string[] = Array.isArray(params.sourceIds) ? params.sourceIds.map(String) : [];

        // Sources are an implementation detail: when the user names a feed or a
        // query, create the connection here instead of sending them to a
        // separate "add source" step.
        if (params.source) {
          const spec = params.source as Record<string, unknown>;
          const type = String(spec.type ?? "");
          const connector = connectorById(type);
          if (!connector) return textResult(`不支持的来源类型：${type || "(空)"}`, true);
          // A Feishu webhook source is a different thing from the app's watcher.
          // Creating one here would produce an inbox nothing ever pushes to.
          if (type === "feishu") {
            const existing = ctx.getState().sources.find((source) => source.type === "feishu" && source.config.watch);
            return textResult(
              existing
                ? `飞书消息已经在监听里了（来源「${existing.name}」，id=${existing.id}），直接用它做 sourceIds，不要再建 webhook 来源。`
                : "飞书还没配置：先在「设置 → 飞书」里填 App ID / App Secret 并保存，监听来源会自动出现。",
              true,
            );
          }
          const sourceName = String(spec.name ?? "").trim() || connector.label;
          let config: Record<string, unknown>;
          if (type === "arxiv") {
            config = { query: String(spec.query ?? "").trim() || "cat:cs.AI OR cat:cs.CL", maxItems: 5 };
          } else if (type === "rss" || type === "calendar") {
            const url = String(spec.url ?? "").trim();
            if (!/^https?:\/\//i.test(url)) return textResult(`${connector.label} 需要 http(s) 链接。`, true);
            try {
              assertPublicUrlSyntax(url);
            } catch (error) {
              return textResult(`创建失败：${error instanceof Error ? error.message : String(error)}`, true);
            }
            config = { url, maxItems: type === "calendar" ? 10 : 4 };
          } else if (isPushSourceType(type)) {
            config = { secret: createWebhookSecret() };
          } else {
            const plugin = pluginForSourceType(type);
            if (!plugin?.source) return textResult(`暂不支持创建 ${type} 来源。`, true);
            const rawCfg =
              spec.config && typeof spec.config === "object" && !Array.isArray(spec.config)
                ? (spec.config as Record<string, unknown>)
                : {};
            const merged: Record<string, unknown> = { ...rawCfg };
            if (spec.query !== undefined && merged.query === undefined) merged.query = spec.query;
            if (spec.url !== undefined && merged.url === undefined) merged.url = spec.url;
            const built = buildPluginSourceConfig(plugin.source.sourceFields, merged);
            if (!built.ok) return textResult(`创建 ${connector.label} 来源失败：${built.error}`, true);
            config = built.config;
          }
          const created = ctx.addSource({ name: sourceName, type: type as SourceType, config });
          sourceIds = [...sourceIds, created.id];
        }

        sourceIds = [...new Set(sourceIds.map((id) => id.trim()).filter(Boolean))];
        const missing = sourceIds.filter((id: string) => !ctx.getState().sources.some((source) => source.id === id));
        if (!sourceIds.length) {
          return textResult("创建失败：告诉我要关注哪个来源（arXiv 查询、RSS 链接、日历链接，或 webhook）。", true);
        }
        if (missing.length) return textResult(`创建失败：找不到 source ${missing.join(", ")}。`, true);

        const rawMaxChars =
          params.maxSummaryChars === undefined || params.maxSummaryChars === null || params.maxSummaryChars === ""
            ? Number.NaN
            : Number(params.maxSummaryChars);
        const monitor = ctx.createMonitor({
          name: monitorName,
          intent,
          sourceIds,
          volume: params.volume,
          maxSummaryChars:
            Number.isFinite(rawMaxChars) && rawMaxChars > 0
              ? Math.floor(rawMaxChars)
              : summaryLimitFromIntent(intent),
          tools: validatedTools,
          output: params.output,
        });
        const latest = ctx.getState();
        const lines = describeMonitor(monitor, latest.sources);
        return textResult(
          [
            `已创建关注任务「${monitor.name}」，已开始关注。`,
            ...lines,
            monitor.volume.mode === "immediate"
              ? "每来一条都会处理，成本按条数增长；想设上限告诉我。"
              : "想改每次条数或每天上限，直接说。",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      },
    ),
    tool(
      "update_monitor",
      "Update monitor",
      "Change an existing monitor: name, intent, sources, volume, tools, delivery policy, or enabled state. Always confirm the id from list_monitors first.",
      {
        type: "object",
        properties: {
          id: { type: "string", description: "Monitor id from list_monitors" },
          name: { type: "string" },
          intent: { type: "string" },
          enabled: { type: "boolean" },
          sourceIds: { type: "array", items: { type: "string" } },
          volume: {
            type: "object",
            properties: {
              mode: { type: "string", enum: ["continuous", "immediate", "rate_limited"] },
              minIntervalMinutes: { type: "number" },
              topK: { type: "number", description: "Max items per batch (1-20)" },
              maxTasksPerDay: { type: "number" },
            },
            required: ["mode", "topK", "maxTasksPerDay"],
            additionalProperties: false,
          },
          maxSummaryChars: { type: "number" },
          tools: {
            type: "array",
            items: { type: "string", enum: allMonitorToolNames() },
          },
          output: {
            type: "object",
            properties: {
              channel: { type: "string", enum: ["local", "webhook", "feishu"] },
              notify: { type: "string", enum: ["always", "approval"] },
              webhookUrl: { type: "string" },
              chatId: { type: "string", description: "Required for channel=feishu (oc_...)" },
            },
            additionalProperties: false,
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const state = ctx.getState();
        const id = String(params?.id ?? "");
        const monitor = state.monitors.find((candidate) => candidate.id === id);
        if (!monitor) {
          const known = state.monitors.map((candidate) => `${candidate.id} (${candidate.name})`).join(", ") || "(none)";
          return textResult(`找不到 Monitor ${id}。现有：${known}`, true);
        }
        const patch: Parameters<ChatToolContext["updateMonitor"]>[1] = {};
        if (params.name !== undefined) {
          const cleanName = String(params.name).trim();
          if (!cleanName) return textResult("更新失败：name 不能为空。", true);
          patch.name = cleanName;
        }
        if (params.intent !== undefined) {
          const cleanIntent = String(params.intent).trim();
          if (!cleanIntent) return textResult("更新失败：intent 不能为空。", true);
          patch.intent = cleanIntent;
        }
        if (params.enabled !== undefined) patch.enabled = Boolean(params.enabled);
        if (params.volume !== undefined) patch.volume = params.volume;
        if (params.maxSummaryChars !== undefined) {
          if (params.maxSummaryChars === null || params.maxSummaryChars === "") {
            patch.maxSummaryChars = null;
          } else {
            const parsedMax = Number(params.maxSummaryChars);
            if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
              return textResult("maxSummaryChars 必须是正整数（或 null 表示不限）。", true);
            }
            patch.maxSummaryChars = Math.floor(parsedMax);
          }
        } else if (patch.intent !== undefined) {
          const derived = summaryLimitFromIntent(patch.intent);
          if (derived) patch.maxSummaryChars = derived;
        }
        if (params.tools !== undefined) {
          if (!Array.isArray(params.tools) || !params.tools.every((item: unknown) => typeof item === "string")) {
            return textResult("更新失败：tools 必须是工具名字符串数组。", true);
          }
          const allowedToolSet = new Set(allMonitorToolNames());
          const unknownTools = (params.tools as string[]).filter((toolName) => !allowedToolSet.has(toolName));
          if (unknownTools.length) {
            return textResult(`更新失败：未知工具 ${unknownTools.join(", ")}。`, true);
          }
          patch.tools = [...new Set(params.tools as string[])];
        }
        if (params.output !== undefined) patch.output = params.output;
        if (params.sourceIds !== undefined) {
          if (!Array.isArray(params.sourceIds)) return textResult("sourceIds 必须是字符串数组。", true);
          const sourceIds: string[] = params.sourceIds.map(String);
          const missing = sourceIds.filter((sourceId) => !state.sources.some((source) => source.id === sourceId));
          if (missing.length) return textResult(`找不到 source：${missing.join(", ")}`, true);
          patch.sourceIds = sourceIds;
        }

        const updated = ctx.updateMonitor(id, patch);
        if (!updated) return textResult("更新失败：Monitor 不存在。", true);
        const lines = describeMonitor(updated, state.sources);
        return textResult(
          [
            `已更新 Monitor「${updated.name}」。`,
            ...lines,
            "（修改对之后的新内容生效；已经在处理中的条目不受影响。）",
          ].join("\n"),
        );
      },
    ),
    tool(
      "list_pending_messages",
      "List pending approvals",
      "List outbox messages that are waiting for the user's approval before sending.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const items = ctx.listPendingApprovals();
        if (!items.length) return textResult("现在没有等你批准的消息。");
        return textResult(
          `${items
            .map(
              (message, index) =>
                `${index + 1}. ${message.title}｜${message.channel}\n编号：${message.id}\n${message.body.slice(0, 200)}`,
            )
            .join("\n\n")}\n\n（用上面的编号调用 decide_message；也可以说“全部批准”。）`,
        );
      },
    ),
    tool(
      "decide_message",
      "Approve or reject a pending message",
      "Approve or reject one pending outbox message by id. Always call list_pending_messages first.",
      {
        type: "object",
        properties: {
          id: { type: "string", description: "Message id from list_pending_messages" },
          decision: { type: "string", enum: ["approve", "reject"] },
        },
        required: ["id", "decision"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const id = String(params?.id ?? "");
        const decision = params?.decision === "reject" ? "reject" : params?.decision === "approve" ? "approve" : "";
        if (!id || !decision) return textResult("需要消息 id 和 decision（approve / reject）。", true);
        const result = ctx.decideApproval(id, decision === "approve");
        if (!result) return textResult("这条消息不在待审批状态（可能已经处理过）。", true);
        return textResult(
          decision === "approve"
            ? "已批准，会在下一个发送窗口发出去。"
            : "已拒绝，这条不会再发送。",
        );
      },
    ),
    tool(
      "read_profile",
      "Read profile",
      "Read USER.md, the long-lived user profile split into five dimensions: identity, goals, interests, output, boundaries.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        return textResult(ctx.readProfile().profile.trim() || "（还没有记录任何长期信息）");
      },
    ),
    ...resolveDynamicChatGatewayTools(ctx),
    tool(
      "feishu_status",
      "Feishu status",
      [
        "Report the real Feishu state: configured or not, which transport is carrying events (long connection / polling / off),",
        "how many chats the bot can see, the default chat, the last event time and the last error.",
        "Use it before telling the user whether Feishu is connected.",
      ].join(" "),
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        if (!ctx.feishuStatus) return textResult("飞书能力没有挂载到当前运行时。", true);
        const status = ctx.feishuStatus();
        if (!status.configured) {
          return textResult(
            "飞书还没接入。入口在界面左下/侧栏的「设置 → 飞书」：填 App ID 和 App Secret 保存即可，保存后会自动出现来源「飞书（实时监听）」。",
          );
        }
        const transport =
          status.transport === "ws"
            ? status.connected
              ? "长连接已连接"
              : "长连接连接中（超过 15 秒会自动回退轮询）"
            : status.transport === "poll"
              ? `轮询中（${status.chats} 个会话，15 秒一轮）`
              : "监听已关闭";
        return textResult(
          [
            `已配置（App ID：${status.appId ?? "?"}）`,
            `传输方式：${transport}`,
            status.defaultChatId ? `默认会话：${status.defaultChatId}` : "默认会话：未设置",
            status.lastEventAt ? `最近收到消息：${status.lastEventAt}` : "最近收到消息：还没有",
            status.lastError ? `最近错误：${status.lastError}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      },
    ),
    tool(
      "feishu_configure",
      "Configure Feishu",
      [
        "Save the non-secret half of the Feishu setup: App ID, default chat id, transport mode and whether to watch.",
        "The App Secret must be typed by the user into Settings → 飞书; never ask for it in chat and never tell the user to run shell commands.",
        "Use feishu_status first when you are unsure of the current state.",
      ].join(" "),
      {
        type: "object",
        properties: {
          appId: { type: "string", description: "Feishu App ID (cli_...)" },
          defaultChatId: { type: "string", description: "Default chat id (oc_...) for deliveries" },
          mode: { type: "string", enum: ["auto", "ws", "poll"], description: "Event transport; auto = long connection with polling fallback" },
          watchEnabled: { type: "boolean", description: "false to keep tools/delivery but stop watching chats" },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.feishuConfigure) return textResult("飞书能力没有挂载到当前运行时。", true);
        const patch: { appId?: string; defaultChatId?: string; mode?: "auto" | "ws" | "poll"; watchEnabled?: boolean } = {};
        if (typeof params?.appId === "string" && params.appId.trim()) patch.appId = params.appId.trim();
        if (typeof params?.defaultChatId === "string" && params.defaultChatId.trim()) {
          patch.defaultChatId = params.defaultChatId.trim();
        }
        if (params?.mode === "auto" || params?.mode === "ws" || params?.mode === "poll") patch.mode = params.mode;
        if (typeof params?.watchEnabled === "boolean") patch.watchEnabled = params.watchEnabled;
        if (!Object.keys(patch).length) return textResult("没有可保存的内容：至少给 App ID、默认会话、传输方式或监听开关之一。", true);
        const result = ctx.feishuConfigure(patch);
        return textResult(
          result.configured && result.hasSecret
            ? "已保存，监听会按新设置重新建立。"
            : "已保存。还缺 App Secret：请打开「设置 → 飞书」把 Secret 粘进去保存——这个值我不通过对话接收，免得写进聊天记录。",
        );
      },
    ),
    tool(
      "create_task",
      "Do something once, now",
      [
        "Queue one piece of work with the user's own instruction and run it in the background as a normal task.",
        "Use this when the request is a single job (read this link, summarise this report) rather than a standing watch.",
        "It needs no Monitor and no source; the result lands in the results list.",
      ].join(" "),
      {
        type: "object",
        properties: {
          instruction: { type: "string", description: "What to do, in the user's own words" },
          url: { type: "string", description: "Optional link the task is about" },
        },
        required: ["instruction"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.createTask) return textResult("一次性任务当前不可用。", true);
        const instruction = String(params?.instruction ?? "").trim();
        if (!instruction) return textResult("需要 instruction", true);
        const url = String(params?.url ?? "").trim();
        if (url && !/^https?:\/\//i.test(url)) {
          return textResult("创建失败：url 必须是 http:// 或 https:// 链接。", true);
        }
        try {
          const task = ctx.createTask({ instruction, url: url || undefined });
          return textResult(`已排入队列：${task.title}。跑完会出现在结果列表里。`);
        } catch (error) {
          return textResult(`创建失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "schedule_task",
      "Do something on a schedule",
      [
        "Create a recurring (or one-time) schedule that runs a task with this instruction.",
        "time is local 24h HH:MM; frequency is once / daily / weekdays / weekly; weekday is 0=Sunday..6=Saturday for weekly.",
        "Use this for 'every morning at 9', 'every Monday', 'tomorrow at 8' style requests.",
      ].join(" "),
      {
        type: "object",
        properties: {
          instruction: { type: "string", description: "What to do each time" },
          time: { type: "string", description: "Local time HH:MM, e.g. 09:00" },
          frequency: { type: "string", enum: ["once", "daily", "weekdays", "weekly"] },
          weekday: { type: "number", description: "0=Sunday..6=Saturday, only for weekly" },
        },
        required: ["instruction", "time", "frequency"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.addSchedule) return textResult("计划任务当前不可用。", true);
        try {
          const schedule = ctx.addSchedule({
            instruction: String(params?.instruction ?? ""),
            timeOfDay: String(params?.time ?? ""),
            frequency: String(params?.frequency ?? "daily") as ScheduleFrequency,
            weekday: params?.weekday === undefined ? undefined : Number(params.weekday),
          });
          const next = new Date(schedule.nextAt);
          return textResult(
            `已创建计划：${schedule.instruction.slice(0, 40)}；${schedule.timeOfDay}，${schedule.frequency}；下次 ${next.toLocaleString("zh-CN")}。`,
          );
        } catch (error) {
          return textResult(`创建失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "list_schedules",
      "List schedules",
      "List the user's schedules with their next firing time and whether they are enabled.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        const schedules = ctx.listSchedules?.() ?? [];
        if (!schedules.length) return textResult("现在没有任何计划任务。");
        return textResult(
          schedules
            .map(
              (schedule) =>
                `${schedule.id} | ${schedule.instruction.slice(0, 50)} | ${schedule.timeOfDay} ${schedule.frequency} | ${schedule.enabled ? "启用" : "暂停"} | 下次 ${new Date(schedule.nextAt).toLocaleString("zh-CN")}`,
            )
            .join("\n"),
        );
      },
    ),
    tool(
      "cancel_schedule",
      "Delete a schedule",
      "Delete one schedule by id (get the id from list_schedules). Past results are kept.",
      {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.removeSchedule) return textResult("计划任务当前不可用。", true);
        const id = String(params?.id ?? "").trim();
        if (!id) return textResult("需要 id", true);
        return ctx.removeSchedule(id) ? textResult("已删除这个计划。") : textResult("找不到这个计划。", true);
      },
    ),
    tool(
      "update_profile",
      "Update profile",
      [
        "Write one durable fact about the user into one of five dimensions.",
        "Only use this for stable, cross-session facts (who they are, long-term goals, lasting interests, output preferences, hard boundaries).",
        "Never store task-scoped parameters (a length, a frequency, one paper's conclusion) — those belong to a monitor's intent.",
      ].join(" "),
      {
        type: "object",
        properties: {
          dimension: {
            type: "string",
            enum: ["identity", "goals", "interests", "output", "boundaries"],
            description: "identity=身份与场景, goals=长期目标与项目, interests=关注领域与信息源, output=输出偏好, boundaries=边界与约束",
          },
          mode: { type: "string", enum: ["append", "replace"] },
          content: { type: "string", description: "append: one sentence; replace: the new content of that dimension" },
        },
        required: ["dimension", "mode", "content"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const dimension = ["identity", "goals", "interests", "output", "boundaries"].includes(params?.dimension)
          ? (params.dimension as string)
          : "";
        const mode = params?.mode === "replace" ? "replace" : params?.mode === "append" ? "append" : "";
        const content = String(params?.content ?? "").trim();
        if (!dimension || !mode || !content) return textResult("需要 dimension / mode / content。", true);
        if (mode === "append" && content.length > 300) {
          return textResult("一条记忆最多 300 字。拆成两三条，或者把它留在当前任务的 intent 里。", true);
        }
        if (mode === "replace" && content.length > 2_000) {
          return textResult("整个维度一次重写最多 2000 字，请精简后再保存。", true);
        }
        try {
          if (mode === "replace") {
            ctx.updateProfile(dimension, "replace", content);
            return textResult(`已重写「${dimension}」。`);
          }
          if (ctx.appendProfile) {
            const result = ctx.appendProfile(dimension, content);
            if (result.outcome === "superseded") {
              return textResult(`已用新说法替换旧的记录（原记录：${result.matchedText ?? ""}）。`);
            }
            if (result.outcome === "duplicate") {
              const duplicate = ctx.findProfileDuplicate?.(content);
              if (duplicate && duplicate.dimension !== dimension) {
                ctx.moveProfileEntry?.(duplicate.dimension, duplicate.line, dimension, content);
                return textResult(`已把它从「${duplicate.dimension}」移到「${dimension}」，画像里不再重复。`);
              }
              return textResult(
                `画像里已经有一条很接近的记录（${duplicate?.dimension ?? dimension}：${duplicate?.text ?? content}），这次没有重复写入。要改那条，就用 replace 或直接说“改成…”。`,
              );
            }
            return textResult(`已写入「${dimension}」。`);
          }
          const duplicate = ctx.findProfileDuplicate?.(content);
          if (duplicate) {
            if (duplicate.dimension !== dimension) {
              ctx.moveProfileEntry?.(duplicate.dimension, duplicate.line, dimension, content);
              return textResult(`已把它从「${duplicate.dimension}」移到「${dimension}」，画像里不再重复。`);
            }
            return textResult(
              `画像里已经有一条很接近的记录（${duplicate.dimension}：${duplicate.text}），这次没有重复写入。`,
            );
          }
          ctx.updateProfile(dimension, mode, content);
          return textResult(`已写入「${dimension}」。`);
        } catch (error) {
          return textResult(`写入失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    tool(
      "get_task",
      "Read one result",
      "Read one result by id. The id must come from list_tasks or the user — never guess it. Returns status, summary, link and monitor without any run transcript.",
      {
        type: "object",
        properties: { id: { type: "string", description: "Task/result id" } },
        required: ["id"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const id = String(params?.id ?? "").trim();
        if (!id) return textResult("需要结果 id。", true);
        const direct = ctx.getTask(id);
        const state = ctx.getState();
        const task =
          direct ??
          state.tasks.find((item) => item.externalId === id || item.url.endsWith(`/${id}`) || item.url.includes(id)) ??
          state.tasks.find((item) => item.title === id) ??
          state.tasks.find((item) => item.title.includes(id) && id.length >= 6);
        if (!task) return textResult("找不到这条结果。先用 list_tasks 按标题找到对应条目，再取它的 id。", true);
        const statusText =
          ({ done: "已经完成", cancelled: "被跳过了", failed: "没有完成", queued: "还在排队", running: "正在处理", waiting_user: "在等你" } as Record<string, string>)[
            task.status
          ] ?? task.status;
        const monitor = state.monitors.find((item) => item.id === task.monitorId);
        const triggerLabels: Record<string, string> = {
          monitor: "关注任务自动触发",
          inbox_route: "收件箱手动分派",
          chat_oneoff: "对话一次性派发",
          schedule: "定时计划触发",
          manual: "手动创建",
        };
        const lines = [`《${task.title}》${statusText}${monitor ? `，属于「${monitor.name}」` : ""}。`];
        const provParts: string[] = [];
        if (task.triggerKind) provParts.push(`触发方式：${triggerLabels[task.triggerKind] ?? task.triggerKind}`);
        if (task.provenanceTags?.length) provParts.push(`溯源标签：${task.provenanceTags.join("、")}`);
        if (provParts.length) lines.push(provParts.join("；"));
        if (task.summary) lines.push(task.summary);
        if (task.cancelReason) lines.push(`没有采用它：${task.cancelReason}`);
        if (task.error) lines.push(`这次没有完成：${task.error}`);
        if (task.url) lines.push(`原文在 ${task.url}`);
        if (task.finishedAt) lines.push(`处理于 ${new Date(task.finishedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}。`);
        lines.push("这些内容只来自已存下的结果，不包含运行过程。");
        return textResult(lines.join("\n\n"));
      },
    ),
    tool(
      "list_inbox",
      "List inbox",
      "List items that sources produced but that have not necessarily become results: pending (new), already routed, or ignored. Use this for questions about the inbox / 收件箱 / 未分派内容.",
      {
        type: "object",
        properties: {
          status: { type: "string", enum: ["new", "routed", "ignored", "all"], description: "new = not routed yet" },
          limit: { type: "number", description: "Max items, default 10" },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const status = ["new", "routed", "ignored"].includes(params?.status) ? params.status : undefined;
        const limit = Math.max(1, Math.min(30, Number(params?.limit) || 10));
        if (!ctx.listInbox) return textResult("收件箱工具不可用。", true);
        const page = ctx.listInbox({ limit, status });
        if (!page.events.length) return textResult("收件箱里没有符合条件的条目。");
        const state = ctx.getState();
        const word: Record<string, string> = { new: "还在等分派", routed: "已经分派给关注任务", ignored: "没有匹配到任何关注任务" };
        const sourceName = (id: string) => state.sources.find((source) => source.id === id)?.name ?? id;
        return textResult(
          [
            `收件箱里一共 ${page.total} 条，这里显示 ${page.events.length} 条。`,
            ...page.events.map(
              (event) =>
                `[id: ${event.id}] 《${event.title}》是 ${sourceName(event.sourceId)} 在 ${new Date(event.receivedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 收到的，现在${word[event.status] ?? event.status}。`,
            ),
          ].join("\n\n"),
        );
      },
    ),
    tool(
      "route_inbox_item",
      "Route an inbox item",
      "Hand one inbox item to an existing monitor. If eventId is omitted, the newest un-routed item is used. The item becomes its own task and is processed immediately (subject to worker concurrency); it does not wait for the next batch.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "Inbox item id from list_inbox; omit for the newest un-routed item" },
          monitor: { type: "string", description: "Monitor name or id" },
        },
        required: ["monitor"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const state = ctx.getState();
        const wanted = String(params?.monitor ?? "").trim();
        if (!wanted) return textResult("需要指定要分派给哪个关注任务（名称或 id）。", true);
        const monitor =
          state.monitors.find((item) => item.id === wanted) ??
          state.monitors.find((item) => item.name === wanted) ??
          state.monitors.find((item) => item.name.includes(wanted));
        if (!monitor) return textResult(`找不到关注任务「${wanted}」。现有：${state.monitors.map((item) => item.name).join("、")}`, true);
        let eventId = String(params?.eventId ?? "").trim();
        if (!eventId) {
          if (!ctx.listInbox) return textResult("收件箱工具不可用。", true);
          const newest = ctx.listInbox({ limit: 1, status: "new" }).events[0];
          if (!newest) return textResult("收件箱里没有待处理的条目可分配。");
          eventId = newest.id;
        }
        if (!ctx.routeInbox) return textResult("分派工具不可用。", true);
        const result = ctx.routeInbox([eventId], monitor.id);
        if (result.missing) return textResult("找不到这条收件箱条目（可能已被处理）。", true);
        return textResult(
          result.created
            ? `已把它分给「${monitor.name}」，接下来会按这个任务的节奏处理。`
            : `没有新建任务：这条可能已经分派过，或与「${monitor.name}」已有内容重复。`,
        );
      },
    ),
    tool(
      "usage_report",
      "Usage and run report",
      "Real token/cost/failure data from runs (not an estimate). Use for questions about spend, the most expensive run, or failures/timeouts.",
      {
        type: "object",
        properties: { limit: { type: "number", description: "How many recent runs, default 12" } },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        if (!ctx.usageReport) return textResult("用量工具不可用。", true);
        const report = ctx.usageReport(Math.max(1, Math.min(50, Number(params?.limit) || 12)));
        const today = report.today;
        const lines = [
          `今天一共运行了 ${today.runs} 次，其中失败 ${today.failed} 次，用掉 ${today.inputTokens} 个输入 token 和 ${today.outputTokens} 个输出 token，花了 $${today.costUsd.toFixed(6)}。`,
        ];
        if (report.runs.length) {
          const priciest = [...report.runs].sort((left, right) => right.costUsd - left.costUsd)[0];
          lines.push(
            `今天最贵的一次是 ${new Date(priciest.startedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 那次运行的《${priciest.title ?? priciest.taskId}》，花了 $${priciest.costUsd.toFixed(6)}，用了 ${priciest.inputTokens} 个输入和 ${priciest.outputTokens} 个输出 token。`,
          );
          lines.push("最近几次运行是按时间倒序排的。");
          for (const run of report.runs.slice(0, 12)) {
            const when = new Date(run.startedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
            const statusText = run.status === "completed" ? "正常完成" : run.status === "failed" ? "失败" : run.status;
            lines.push(
              `${when}，《${run.title ?? run.taskId}》${statusText}，花了 $${run.costUsd.toFixed(6)}（${run.inputTokens} 输入 / ${run.outputTokens} 输出 token）。${run.error ? `错误是：${run.error}` : ""}`,
            );
          }
        }
        return textResult(lines.join("\n\n"));
      },
    ),
    tool(
      "daily_digest",
      "Daily digest",
      "Short Markdown summary of results finished on a given day (default: today). Use when the user asks what happened today.",
      {
        type: "object",
        properties: { date: { type: "string", description: "YYYY-MM-DD, omit for today" } },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        try {
          return textResult(ctx.buildDigest(typeof params?.date === "string" && params.date.trim() ? params.date.trim() : undefined));
        } catch (error) {
          return textResult(`生成失败：${error instanceof Error ? error.message : String(error)}`, true);
        }
      },
    ),
    ...(ctx.buildWeekly
      ? [
          tool(
            "weekly_digest",
            "Weekly report",
            "Markdown weekly report summarizing completed results, bookmarks, source breakdown, and week-over-week trend. weeksAgo=0 means this week so far (default), 1 means last week.",
            {
              type: "object",
              properties: { weeksAgo: { type: "number", description: "0 = this week, 1 = last week, 2 = two weeks ago (0-52)" } },
              additionalProperties: false,
            },
            async (_id, params: any) => {
              try {
                const raw = params?.weeksAgo === undefined ? 0 : Number(params.weeksAgo);
                const weeksAgo = Number.isFinite(raw) ? Math.max(0, Math.min(52, Math.floor(raw))) : 0;
                return textResult(ctx.buildWeekly!(weeksAgo));
              } catch (error) {
                return textResult(`生成周报失败：${error instanceof Error ? error.message : String(error)}`, true);
              }
            },
          ),
        ]
      : []),
    tool(
      "list_tasks",
      "List tasks",
      "List recent task items in plain Chinese, optionally filtered by status or local day. Without `day`, it is a recent list across days — do not compare it with a same-day digest without aligning the window.",
      {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["queued", "running", "waiting_user", "done", "cancelled", "failed"],
          },
          day: { type: "string", description: "Local day YYYY-MM-DD; omit for recent items across days" },
          limit: { type: "number", description: "Max items (default 10)" },
        },
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const state = ctx.getState();
        const limit = Math.max(1, Math.min(30, Number(params?.limit) || 10));
        const day = typeof params?.day === "string" ? params.day.trim() : "";
        if (day) {
          const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
          if (!match) {
            return textResult(`日期格式不对（需要 YYYY-MM-DD，收到：${day}）。`, true);
          }
          const year = Number(match[1]);
          const month = Number(match[2]);
          const dateNum = Number(match[3]);
          const probe = new Date(year, month - 1, dateNum);
          if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== dateNum) {
            return textResult(`无效日期：${day}（请提供真实存在的 YYYY-MM-DD 日期）。`, true);
          }
        }
        const localDayOf = (finishedAt?: string, createdAt?: string) => {
          for (const iso of [finishedAt, createdAt]) {
            if (!iso) continue;
            const parsed = Date.parse(iso);
            if (Number.isFinite(parsed)) return new Date(parsed).toLocaleDateString("sv-SE");
          }
          return "";
        };
        const tasks = state.tasks
          .filter((task) => !params?.status || task.status === params.status)
          .filter((task) => !day || localDayOf(task.finishedAt, task.createdAt) === day)
          .slice(-limit)
          .reverse();
        if (!tasks.length) return textResult(day ? `${day} 没有任务记录。` : "最近没有任务。");
        const word = (status: string) =>
          ({ queued: "还在排队", running: "正在处理", done: "已经完成", cancelled: "被跳过", failed: "没有完成", waiting_user: "在等你" })[status] ?? status;
        return textResult(
          [
            `${day ? `${day} 这天` : "最近"}一共 ${tasks.length} 条结果${day ? "（按本地自然日）" : "（不限日期）"}。`,
            ...tasks.map((task) => {
              const monitor = state.monitors.find((candidate) => candidate.id === task.monitorId);
              const body = task.status === "done" ? task.summary : task.cancelReason ?? task.error ?? "";
              return `[id: ${task.id}] 《${task.title}》${word(task.status)}${monitor ? `，来自「${monitor.name}」` : ""}。${body ? ` ${body}` : ""}`;
            }),
          ].join("\n\n"),
        );
      },
    ),
    ...(ctx.recallMemory
      ? [
          tool(
            "recall_memory",
            "Recall layered Memory RSI facts",
            "Search the user's 4-layer Memory RSI store (boundaries, episodic observations, semantic facts) by natural query.",
            {
              type: "object",
              properties: {
                query: { type: "string", description: "Topic, entity, or question to recall relevant memories for" },
                limit: { type: "number", description: "Max items (1-15, default 6)" },
              },
              required: ["query"],
              additionalProperties: false,
            },
            async (_id, params: any) => {
              const query = String(params?.query ?? "").trim();
              if (!query) return textResult("需要提供查询词 query。", true);
              const limit = Math.max(1, Math.min(15, Number(params?.limit) || 6));
              const hits = ctx.recallMemory!(query, limit);
              if (!hits.length) return textResult("记忆库里暂时没有与这个主题相关的条目。");
              return textResult(
                hits.map((h) => `- [${h.layer}/${h.dimension} · ${(h.score * 100).toFixed(0)}%] ${h.content}`).join("\n"),
              );
            },
          ),
        ]
      : []),
  ];
}

export function createChatAgent(ctx: ChatToolContext, extras: ChatPromptExtras = {}) {
  const models = getModels();
  const state = ctx.getState();
  const model = resolveModel(models, state.settings.provider, state.settings.model);
  const agent = new Agent({
    initialState: {
      systemPrompt: chatSystemPrompt(state, extras),
      model,
      tools: chatTools(ctx),
      thinkingLevel: model.reasoning ? "low" : "off",
    },
    streamFn: models.streamSimple.bind(models),
    ...(ctx.apiKeyFor ? { getApiKey: (provider: string) => ctx.apiKeyFor?.(provider) } : {}),
  });
  return { agent, model };
}

export function extractAssistantText(message: any): string {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: any) => block?.type === "text")
    .map((block: any) => String(block.text ?? ""))
    .join("");
}
