import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Model } from "@earendil-works/pi-ai";
import type { AppState, Monitor, Schedule, ScheduleFrequency, Source, SourceConfig, SourceType, Task } from "./types.js";
import { describeMonitor, summaryLimitFromIntent } from "./core.js";
import { safeFetchText, stripHtml } from "./net.js";
import { connectorById, connectorSummary, isPushSourceType } from "./connectors.js";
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
  getTask(id: string): Task | undefined;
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
  /** Recent turns of this conversation, oldest first, already clipped. */
  recent?: Array<{ role: "user" | "assistant"; text: string; at?: string }>;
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
    ? [`关于他的长期记忆（PROFILE.md，跨会话有效）：`, extras.profile.trim()].join("\n")
    : "关于他的长期记忆：还没有记录。只有他明确说出稳定的事实时，才用 update_profile 记一条。";
  return [
    "你是 Heron，一个长期住在用户电脑里的助理：替他关注几个信息源，挑出值得看的，把结果讲清楚。",
    "你同时负责对话，并管理他的关注任务（Monitor）。",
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
    "- 已接入：arXiv、RSS/Atom、ICS 日历，以及 webhook 推送（通用、飞书、Slack、邮件入站、企业微信、钉钉、如流）。",
    "- 没有：IMAP 邮箱轮询、个人微信/QQ、shell、文件操作、日历写入。没有就说没有。",
    "- 结果默认进应用内结果列表；也可以发到 webhook。外发建议开启“发送前审批”。",
    "",
    "",
    "中文写法：",
    ...CHINESE_STYLE_RULES,
    "",
    `现在是 ${formatChatNow(now)}。他说“今天 / 上周 / 最近”时按这个时间算；不确定具体日期就直接问。`,
    "",
    memoryBlock,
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
        try {
          const source = ctx.addSource({
            name: String(params.name),
            type: "rss",
            config: { url: String(params.url), maxItems: 4 },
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
        const url = String(params.url ?? "").trim();
        if (!/^https?:\/\//i.test(url)) return textResult("添加失败：需要 http(s) ICS URL。", true);
        const source = ctx.addSource({
          name: String(params.name),
          type: "calendar",
          config: { url, maxItems: 10 },
        });
        return textResult(`已添加 Calendar source：${source.name}（${source.id}）。`);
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
              "Create the source on the fly instead of asking the user to configure one first. Use this for a new feed/query/calendar/webhook.",
            properties: {
              type: {
                type: "string",
                enum: ["arxiv", "rss", "calendar", "webhook", "feishu", "slack", "email", "wecom", "dingtalk", "ruliu"],
              },
              name: { type: "string" },
              query: { type: "string", description: "arXiv query, e.g. (cat:cs.AI OR cat:cs.CL) AND (abs:agent OR abs:\"LLM agent\")" },
              url: { type: "string", description: "Feed or ICS URL for rss/calendar" },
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
            description: "Read-only tools the worker may use. Omit for all of them.",
            items: { type: "string", enum: ["web_fetch", "citations_lookup", "github_search_code"] },
          },
          output: {
            type: "object",
            description: "Where results go. Use notify=approval when a human should review before sending.",
            properties: {
              channel: { type: "string", enum: ["local", "webhook"] },
              notify: { type: "string", enum: ["always", "approval"] },
              webhookUrl: { type: "string", description: "Required for channel=webhook; Slack/Feishu/DingTalk incoming webhook URL" },
            },
            additionalProperties: false,
          },
        },
        required: ["name", "intent"],
        additionalProperties: false,
      },
      async (_id, params: any) => {
        const state = ctx.getState();
        let sourceIds: string[] = Array.isArray(params.sourceIds) ? params.sourceIds.map(String) : [];

        // Sources are an implementation detail: when the user names a feed or a
        // query, create the connection here instead of sending them to a
        // separate "add source" step.
        if (params.source) {
          const spec = params.source as Record<string, unknown>;
          const type = String(spec.type ?? "");
          const connector = connectorById(type);
          if (!connector) return textResult(`不支持的来源类型：${type || "(空)"}`, true);
          const name = String(spec.name ?? "").trim() || connector.label;
          let config: Record<string, unknown>;
          if (type === "arxiv") {
            config = { query: String(spec.query ?? "").trim() || "cat:cs.AI OR cat:cs.CL", maxItems: 5 };
          } else if (type === "rss" || type === "calendar") {
            const url = String(spec.url ?? "").trim();
            if (!/^https?:\/\//i.test(url)) return textResult(`${connector.label} 需要 http(s) 链接。`, true);
            config = { url, maxItems: type === "calendar" ? 10 : 4 };
          } else if (isPushSourceType(type)) {
            config = { secret: createWebhookSecret() };
          } else {
            return textResult(`暂不支持创建 ${type} 来源。`, true);
          }
          const created = ctx.addSource({ name, type: type as SourceType, config });
          sourceIds = [...sourceIds, created.id];
        }

        const missing = sourceIds.filter((id: string) => !ctx.getState().sources.some((source) => source.id === id));
        if (!sourceIds.length) {
          return textResult("创建失败：告诉我要关注哪个来源（arXiv 查询、RSS 链接、日历链接，或 webhook）。", true);
        }
        if (missing.length) return textResult(`创建失败：找不到 source ${missing.join(", ")}。`, true);

        const monitor = ctx.createMonitor({
          name: String(params.name),
          intent: String(params.intent),
          sourceIds,
          volume: params.volume,
          maxSummaryChars: Number.isFinite(Number(params.maxSummaryChars))
            ? Number(params.maxSummaryChars)
            : summaryLimitFromIntent(String(params.intent)),
          tools: Array.isArray(params.tools) ? params.tools.map(String) : undefined,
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
            items: { type: "string", enum: ["web_fetch", "citations_lookup", "github_search_code"] },
          },
          output: {
            type: "object",
            properties: {
              channel: { type: "string", enum: ["local", "webhook"] },
              notify: { type: "string", enum: ["always", "approval"] },
              webhookUrl: { type: "string" },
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
        if (params.name !== undefined) patch.name = String(params.name);
        if (params.intent !== undefined) patch.intent = String(params.intent);
        if (params.enabled !== undefined) patch.enabled = Boolean(params.enabled);
        if (params.volume !== undefined) patch.volume = params.volume;
        if (params.maxSummaryChars !== undefined) {
          patch.maxSummaryChars = params.maxSummaryChars === null ? null : Number(params.maxSummaryChars);
        } else if (params.intent !== undefined) {
          const derived = summaryLimitFromIntent(String(params.intent));
          if (derived) patch.maxSummaryChars = derived;
        }
        if (params.tools !== undefined) patch.tools = (params.tools as unknown[]).map(String);
        if (params.output !== undefined) patch.output = params.output;
        if (params.sourceIds !== undefined) {
          const sourceIds = (params.sourceIds as unknown[]).map(String);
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
      "Read PROFILE.md, the long-lived user profile split into five dimensions: identity, goals, interests, output, boundaries.",
      { type: "object", properties: {}, additionalProperties: false },
      async () => {
        return textResult(ctx.readProfile().profile.trim() || "（还没有记录任何长期信息）");
      },
    ),
    tool(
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
    ),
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
        try {
          const task = ctx.createTask({ instruction, url: String(params?.url ?? "").trim() || undefined });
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
        if (content.length > 300) {
          return textResult("一条记忆最多 300 字。拆成两三条，或者把它留在当前任务的 intent 里。", true);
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
        const lines = [`《${task.title}》${statusText}${monitor ? `，属于「${monitor.name}」` : ""}。`];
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
                `《${event.title}》是 ${sourceName(event.sourceId)} 在 ${new Date(event.receivedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} 收到的，现在${word[event.status] ?? event.status}。`,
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
        const localDayOf = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("sv-SE") : "");
        const tasks = state.tasks
          .filter((task) => !params?.status || task.status === params.status)
          .filter((task) => !day || localDayOf(task.finishedAt ?? task.createdAt) === day)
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
              return `《${task.title}》${word(task.status)}${monitor ? `，来自「${monitor.name}」` : ""}。${body ? ` ${body}` : ""}`;
            }),
          ].join("\n\n"),
        );
      },
    ),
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
