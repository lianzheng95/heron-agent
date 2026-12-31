/**
 * 在线文档 AI 写作助手（Batch 5）。
 *
 * 复用 Heron 已配置的模型（`getModels` / `resolveModel` / `store.hasApiKey` /
 * `hasProviderEnv`，与 `server/onboarding-llm.ts` 同一套解析方式）完成文档写作任务：
 * 整篇总结（summarize）、按上下文续写（continue）、润色选中文本（polish）、
 * 中英互译（translate）、生成章节大纲（outline，Batch 8）、按指令改写选中文本
 * （rewrite，Batch 8，选区 ≤2000 字）。
 *
 * 设计约束：
 *   - 纯函数 `buildDocsAiPrompt` / `cleanAiOutput` 可单测，模型调用通过可注入的
 *     `runner` 隔离，测试不触网；
 *   - 输入内容硬上限 20,000 字符，temperature 低（0.2）追求稳定输出；
 *   - 未配置模型 / 参数非法 / 上游失败都返回中文错误（不抛异常），HTTP 层
 *     据此返回 400 / 502；
 *   - 本模块只读 store 与入参，不写数据库。
 */
import { HeronAgent } from "../../harness.js";
import type { Store } from "../../store.js";
import { cleanText } from "../util.js";

/**
 * `pi.ts` / `providers.ts` are loaded lazily: they pull in the connector and
 * plugin registries, which already import the office app manifests. A static
 * import from this module would close that cycle and break unrelated entry
 * points (gateway/plugin tests) with "BUILTIN_PLUGINS before initialization".
 */
type PiModule = typeof import("../../pi.js");
type ProvidersModule = typeof import("../../providers.js");

/** 支持的 AI 动作（与前端动作按钮一一对应；Batch 8 新增 outline / rewrite）。 */
export const DOCS_AI_ACTIONS = ["summarize", "continue", "polish", "translate", "outline", "rewrite"] as const;
export type DocsAiAction = (typeof DOCS_AI_ACTIONS)[number];

/** 动作的中文名（错误提示 / 文档共用）。 */
export const DOCS_AI_ACTION_LABELS: Record<DocsAiAction, string> = {
  summarize: "总结要点",
  continue: "继续写作",
  polish: "润色",
  translate: "翻译",
  outline: "生成大纲",
  rewrite: "改写",
};

/** 输入给模型的内容字符上限（标题 + 正文 / 选中文本合计）。 */
export const MAX_AI_INPUT_CHARS = 20_000;
/** 返回结果字符上限（与输入同量级，避免异常模型输出撑爆文档）。 */
export const MAX_AI_OUTPUT_CHARS = 20_000;
/** 单次调用超时（毫秒）。 */
export const DOCS_AI_TIMEOUT_MS = 30_000;
/** 低 temperature：文档改写类任务追求稳定、少发散。 */
export const DOCS_AI_TEMPERATURE = 0.2;
/** 自定义指令字符上限。 */
export const MAX_AI_INSTRUCTION = 500;
/**
 * 改写（rewrite）允许的选中文本上限（Batch 8）：选区比整篇总结更容易控制在
 * 一段话量级，2000 字足够覆盖「改写这段」，同时让模型输出更稳定。
 */
export const MAX_AI_REWRITE_CHARS = 2_000;
/** 改写缺少选区时的中文提示（HTTP 400 `ai_bad_selection`）。 */
export const DOCS_AI_REWRITE_EMPTY_MESSAGE = "改写需要先选中文字：请在正文选中要改写的文字后再试。";
/** 改写选区超长时的中文提示（HTTP 400 `ai_bad_selection`）。 */
export const DOCS_AI_REWRITE_TOO_LONG_MESSAGE = `改写最多支持 ${MAX_AI_REWRITE_CHARS} 字的选中文本，请缩短选区后重试。`;

/** 未配置模型时的统一中文提示（HTTP 400 `ai_unavailable`）。 */
export const DOCS_AI_UNAVAILABLE_MESSAGE =
  "未配置可用的模型：请先在「设置 → 模型」里选择服务商并填写 API Key，然后再使用 AI 写作助手。";

export type DocsAiTarget = "zh" | "en";

/** `runDocsAi` 入参：action 必填，其余按动作取用。 */
export interface DocsAiInput {
  action?: unknown;
  title?: unknown;
  markdown?: unknown;
  selection?: unknown;
  instruction?: unknown;
  target?: unknown;
}

/** 构造好的提示词（系统 + 用户），同时暴露给单测。 */
export interface DocsAiPrompt {
  system: string;
  user: string;
}

/** 可注入的模型执行器：测试用 fake runner 覆盖成功 / 失败路径，避免真实网络调用。 */
export type DocsAiRunner = (prompt: { system: string; user: string; temperature: number }) => Promise<string>;

export type DocsAiFailureCode =
  | "ai_unavailable"
  | "ai_bad_action"
  | "ai_bad_selection"
  | "ai_empty"
  | "ai_failed"
  | "ai_timeout";

export type DocsAiResult =
  | { ok: true; action: DocsAiAction; text: string; model: string }
  | { ok: false; code: DocsAiFailureCode; error: string };

/** 超时哨兵：与其它失败区分，返回「超时」中文错误。 */
export class DocsAiTimeoutError extends Error {
  constructor() {
    super("docs ai timeout");
    this.name = "DocsAiTimeoutError";
  }
}

/** 把任意输入收敛成合法动作；未知值返回 undefined（HTTP 层转 400）。 */
export function normalizeDocsAiAction(value: unknown): DocsAiAction | undefined {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (DOCS_AI_ACTIONS as readonly string[]).includes(text) ? (text as DocsAiAction) : undefined;
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 翻译目标语言：显式 `en/zh`（及常见中英文写法）优先，否则按源文本是否含中文推断。 */
export function normalizeDocsAiTarget(value: unknown, source: string): DocsAiTarget {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (text === "en" || text === "english" || text === "英文" || text === "英语") return "en";
  if (text === "zh" || text === "chinese" || text === "中文" || text === "汉语" || text === "简体中文") return "zh";
  return CJK_RE.test(source) ? "en" : "zh";
}

/** 去掉 BOM / CRLF，折叠 3+ 空行与行尾空格；超过 20k 截断。 */
function normalizeContent(value: unknown, max = MAX_AI_INPUT_CHARS): string {
  if (typeof value !== "string") return "";
  return value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").slice(0, max);
}

const SYSTEM_BASE = [
  "你是一名专业的中文文档写作助手，服务于一款块级在线文档编辑器。",
  "要求：",
  "- 只输出最终结果（可以是 Markdown），不要解释你的过程，不要重复用户的要求。",
  "- 保留原文的事实、数字与专有名词，不要编造未出现的信息。",
  "- 使用与原文相同的语言（翻译任务除外）。",
].join("\n");

const ACTION_SYSTEM: Record<DocsAiAction, string> = {
  summarize: "任务：把整篇文档总结成要点。输出简洁的 Markdown 无序列表（3–8 条），每条一句话。",
  continue: "任务：基于给出的文档内容自然续写。保持原有语气、人称与 Markdown 结构，只输出续写的正文（不要复述前文）。",
  polish: "任务：润色给出的文字。修正语法与措辞、让表达更清晰流畅，保持原意与 Markdown 结构；只输出润色后的文字。",
  translate: "任务：翻译给出的文字。只输出译文，保留 Markdown 结构与专有名词；不要附加解释。",
  outline:
    "任务：根据整篇文档生成 Markdown 章节大纲。只输出标题行（# / ## / ###，保持原文的层级与顺序，最多到 ####），不要输出正文段落、列表项、页码或解释。",
  rewrite:
    "任务：按额外要求改写选中的文字。保持原意、事实、数字与 Markdown 结构；只输出改写后的文字，不要解释或复述要求。",
};

function targetLabel(target: DocsAiTarget): string {
  return target === "en" ? "英文" : "简体中文";
}

/**
 * 构造提示词（纯函数）。
 *
 * - 内容（正文 / 选区）合计硬限制 20k 字符；
 * - summarize / continue / outline 使用整篇正文（continue 取尾部 20k，保证衔接最近的上下文）；
 * - polish / translate 优先使用选中文本，没有选区时退回整篇正文；
 * - rewrite（Batch 8）**只**使用选中文本（≤{@link MAX_AI_REWRITE_CHARS} 字），没有选区返回
 *   undefined（调用方返回 400 `ai_bad_selection`，不会退回整篇正文）；
 * - 内容为空时返回 undefined（调用方转 400 `ai_empty`）。
 */
export function buildDocsAiPrompt(input: DocsAiInput): DocsAiPrompt | undefined {
  const action = normalizeDocsAiAction(input.action) ?? "summarize";
  const title = cleanText(input.title, 200) || "未命名文档";
  // 续写需要「最近的上下文」，因此先保留更长的原文，再在下面按动作取尾部 / 头部，
  // 保证真正送给模型的内容不超过 MAX_AI_INPUT_CHARS。
  const markdown = normalizeContent(input.markdown, MAX_AI_INPUT_CHARS * 8);
  const selection = normalizeContent(input.selection, MAX_AI_REWRITE_CHARS).trim();
  const instruction = cleanText(input.instruction, MAX_AI_INSTRUCTION);
  let content = "";
  if (action === "summarize" || action === "continue" || action === "outline") content = markdown.trim();
  else if (action === "rewrite") content = selection;
  else content = selection || markdown.trim();
  if (!content) return undefined;
  // 逐动作收敛内容长度：续写保留尾部（最近上下文），其余保留头部。
  content = content.length > MAX_AI_INPUT_CHARS ? content.slice(action === "continue" ? -MAX_AI_INPUT_CHARS : 0, action === "continue" ? undefined : MAX_AI_INPUT_CHARS) : content;
  const parts: string[] = [`文档标题：${title}`];
  if (action === "translate") {
    const target = normalizeDocsAiTarget(input.target, content);
    parts.push(`目标语言：${targetLabel(target)}`);
    parts.push("", "待翻译文本：", content);
  } else if (action === "summarize" || action === "outline") {
    parts.push("", "文档正文：", content);
  } else if (action === "continue") {
    parts.push("", "已有正文（续写起点在末尾）：", content);
  } else if (action === "rewrite") {
    parts.push("", "选中的文字（按额外要求改写）：", content);
  } else {
    parts.push("", selection ? "选中的文字：" : "文档正文：", content);
  }
  if (instruction) parts.push("", `额外要求：${instruction}`);
  return { system: `${SYSTEM_BASE}\n${ACTION_SYSTEM[action]}`, user: parts.join("\n") };
}

/**
 * 清洗模型输出（纯函数）：去 BOM / CRLF、去掉整体代码围栏、去掉「好的，以下是…：」
 * 之类的寒暄引导句、折叠多余空行，最后截断到 20k 字符。
 */
export function cleanAiOutput(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  // 模型常用 ```markdown … ``` 包住整段答案：剥掉围栏，保留内容。
  const fenced = /^```[A-Za-z0-9_+.-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  // 去掉一句式引导（「好的，以下是摘要：」），避免污染插入到文档的内容。
  const leadIn = /^(好的|当然|没问题|以下是|这是|如下|可以)[^\n]{0,40}[:：]\s*\n/.exec(text);
  if (leadIn) text = text.slice(leadIn[0].length).trim();
  text = text.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  return text.slice(0, MAX_AI_OUTPUT_CHARS);
}

/**
 * 清洗「生成大纲」输出（纯函数，Batch 8）：先走 {@link cleanAiOutput}，再把结果收敛成
 * 纯标题 Markdown：
 *   - 已经含 `#` 标题行时只保留标题行（丢弃模型附带的解释段落 / 列表 / 空行）；
 *   - 不含 `#` 标题时把**列表项**（`- 背景` / `1. 背景`）转成 `## 标题`，忽略其它正文；
 *   - 两种方式都清洗不出内容时退回通用清洗结果（至少不丢模型输出）。
 */
export function cleanOutlineOutput(raw: unknown): string {
  const cleaned = cleanAiOutput(raw);
  if (!cleaned) return "";
  const lines = cleaned.split("\n");
  const headingLines = lines
    .map((line) => line.trim())
    .filter((line) => /^#{1,6}\s+\S/.test(line) || /^#{1,6}\s*$/.test(line))
    .map((line) => line.replace(/^(#{1,6})\s*$/, "$1"));
  if (headingLines.length) {
    return headingLines
      .map((line) => line.replace(/\s+$/, ""))
      .filter(Boolean)
      .join("\n")
      .slice(0, MAX_AI_OUTPUT_CHARS);
  }
  const converted: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const bullet = /^(?:[-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    if (!bullet) continue;
    const title = bullet[1].replace(/^\*\*|\*\*$/g, "").trim();
    if (title) converted.push(`## ${title}`);
  }
  const outline = converted.join("\n").slice(0, MAX_AI_OUTPUT_CHARS);
  return outline || cleaned;
}

interface ResolvedDocsAiModel {
  models: ReturnType<PiModule["getModels"]>;
  model: ReturnType<PiModule["resolveModel"]>;
  pi: PiModule;
  label: string;
}


/**
 * 解析 store 里配置的模型；未配置 Key / 无可用模型返回 undefined。
 * 与 onboarding-llm 一样优先看 `hasApiKey`，再兜底 `hasProviderEnv` / `apiKeyFor`。
 */
async function resolveDocsAiModel(store: Store): Promise<ResolvedDocsAiModel | undefined> {
  try {
    const settings = store.getSettings();
    if (!store.hasApiKey(settings.provider)) return undefined;
    const [providers, pi] = await Promise.all([
      import("../../providers.js"),
      import("../../pi.js"),
    ]);
    const hasEnv = (providers as ProvidersModule).hasProviderEnv(settings.provider);
    if (!hasEnv && !store.apiKeyFor(settings.provider)) return undefined;
    const models = pi.getModels();
    const model = pi.resolveModel(models, settings.provider, settings.model);
    return {
      models,
      model,
      pi,
      label: String(settings.model || (model as { id?: unknown }).id || "model"),
    };
  } catch {
    return undefined;
  }
}

/**
 * 默认执行器：一次 Agent 调用（无工具），收集 assistant 文本。
 *
 * temperature 通过 `onPayload` 注入请求体：OpenAI 兼容 / Anthropic 等直接接受
 * `temperature`；Gemini 的 temperature 在 `generationConfig` 里，检测到就跳过，
 * 避免破坏请求结构（低温度是「尽量」，不是功能正确性前提）。
 *
 * Batch 11：超时时间可配置（整篇翻译需要更长的 60s），默认仍是
 * {@link DOCS_AI_TIMEOUT_MS}（30s）。
 */
function createAgentRunner(
  store: Store,
  resolved: ResolvedDocsAiModel,
  timeoutMs = DOCS_AI_TIMEOUT_MS,
): DocsAiRunner {
  return async ({ system, user, temperature }) => {
    const agent = new HeronAgent({
      initialState: {
        systemPrompt: system,
        model: resolved.model,
        tools: [],
        thinkingLevel: "off",
      },
      streamFn: resolved.models.streamSimple.bind(resolved.models),
      getApiKey: (provider: string) => store.apiKeyFor(provider),
      onPayload: (payload: unknown) => {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
        const record = payload as Record<string, unknown>;
        if ("generationConfig" in record || "temperature" in record) return undefined;
        return { ...record, temperature };
      },
    });
    let text = "";
    agent.subscribe((event: { type?: string; message?: { role?: string } }) => {
      if (event?.type === "message_end" && event.message?.role === "assistant") {
        text = resolved.pi.extractAssistantText(event.message);
      }
    });
    // 超时计时器必须在成功路径上清理，否则 30s 后迟到的 reject 会变成
    // unhandledRejection（Node 15+ 默认终止进程）。
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        agent.prompt(user),
        new Promise((_, reject) => {
          timer = setTimeout(() => { agent.abort(); reject(new DocsAiTimeoutError()); }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return text;
  };
}

/**
 * 构造「使用 Heron 已配置模型」的 runner（Batch 11：整篇翻译复用同一套模型解析）。
 *
 * 未配置模型 / 没有可用 Key 时返回 undefined，调用方据此返回 400 `ai_unavailable`；
 * 测试可注入 fake runner，不走这里（不触网）。`timeoutMs` 允许整篇翻译用 60s。
 */
export async function createDocsAiRunner(
  store: Store,
  options: { timeoutMs?: number } = {},
): Promise<DocsAiRunner | undefined> {
  const resolved = await resolveDocsAiModel(store);
  if (!resolved) return undefined;
  return createAgentRunner(store, resolved, options.timeoutMs ?? DOCS_AI_TIMEOUT_MS);
}


function failure(code: DocsAiFailureCode, error: string): DocsAiResult {
  return { ok: false, code, error };
}

/**
 * 执行一次文档 AI 任务。
 *
 * @param store 用来读取 provider/model 配置与 API Key（不写库）
 * @param input action + title/markdown/selection/instruction/target
 * @param runner 可选执行器；测试注入 fake runner 时不做配置检查、不触网
 */
export async function runDocsAi(
  store: Store,
  input: DocsAiInput,
  runner?: DocsAiRunner,
): Promise<DocsAiResult> {
  const action = normalizeDocsAiAction(input.action);
  if (!action) {
    return failure(
      "ai_bad_action",
      `未知的 AI 动作「${cleanText(input.action, 40) || "空"}」，支持：总结要点 / 继续写作 / 润色 / 翻译 / 生成大纲 / 改写。`,
    );
  }
  // Batch 8：改写只处理选中文本（≤2000 字），不退回整篇正文。
  if (action === "rewrite") {
    const selection = normalizeContent(input.selection, MAX_AI_REWRITE_CHARS * 2).trim();
    if (!selection) return failure("ai_bad_selection", DOCS_AI_REWRITE_EMPTY_MESSAGE);
    if (selection.length > MAX_AI_REWRITE_CHARS) {
      return failure("ai_bad_selection", DOCS_AI_REWRITE_TOO_LONG_MESSAGE);
    }
  }
  const prompt = buildDocsAiPrompt({ ...input, action });
  if (!prompt) return failure("ai_empty", "没有可处理的文本：请先输入正文或选中要处理的文字。");
  let execute = runner;
  if (!execute) {
    const resolved = await resolveDocsAiModel(store);
    if (!resolved) return failure("ai_unavailable", DOCS_AI_UNAVAILABLE_MESSAGE);
    execute = createAgentRunner(store, resolved);
  }
  const model = cleanText(store.getSettings().model, 120) || "configured-model";
  try {
    const raw = await execute({ ...prompt, temperature: DOCS_AI_TEMPERATURE });
    // 生成大纲额外收敛成纯标题 Markdown（丢弃解释段落 / 把列表项转成标题）。
    const text = action === "outline" ? cleanOutlineOutput(raw) : cleanAiOutput(raw);
    if (!text) return failure("ai_failed", "AI 没有返回任何内容，请稍后重试。");
    return { ok: true, action, text, model };
  } catch (error) {
    if (error instanceof DocsAiTimeoutError) {
      return failure("ai_timeout", "AI 生成超时（30 秒），请稍后重试或缩短文档内容。");
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure("ai_failed", `AI 生成失败：${message.slice(0, 160)}，请稍后重试。`);
  }
}
