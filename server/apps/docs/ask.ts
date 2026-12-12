/**
 * 与文档对话（Ask AI，Batch 13）。
 *
 * 与「AI 写作助手」（`ai.ts`）不同，本模块回答用户关于**当前文档内容**的问题：
 * 不依赖向量库 / 外部检索服务，而是用一套确定性检索：
 *   1. 按阅读顺序从文档 blocks 提取文本块（正文 / 标题 / 列表 / 表格 / 代码 /
 *      引用 / 高亮块 / 折叠块 / **分栏栏内块** / **脚注** / **日期提醒** / 图片说明等）；
 *   2. 问题分词：中文按连续汉字段切 **2-gram**、英文按单词切分，忽略中英文停用词；
 *   3. 每个文本块按「关键词命中次数 + 位置权重」打分，取 ≤5 个「引用块」
 *      （每块 ≤800 字符），拼进提示词作为**唯一事实来源**；
 *   4. 交给 Heron 已配置模型回答，返回 `{answer, model, citations, usedChars}`。
 *
 * 设计约束（与 ai.ts 一致）：
 *   - 纯函数（`tokenizeAskQuestion` / `extractAskChunks` / `rankAskCitations` /
 *     `buildDocsAskPrompt` / `cleanAskAnswer` / `normalizeAskHistory`）可单测，
 *     模型调用通过可注入的 `runner` 隔离，测试不触网；
 *   - 只读：不写库、不推进 revision（`insert` 字段被接受但忽略，插入由前端走块写入）；
 *   - 问题 1–2000 字；多轮历史最近 6 轮（≤12 条）、每条 ≤4000 字、拼入提示词总预算
 *     12,000 字符；文档文本 ≤20,000 字符（超长 400 `ai_too_long`）；
 *   - 未配置模型 / 空文档 / 超长 / 问题非法都是中文 400，上游失败 / 超时是中文 502。
 */
import type { Store } from "../../store.js";
import type { OfficeDb } from "../db.js";
import { cleanText } from "../util.js";
import {
  DOCS_AI_TEMPERATURE,
  DOCS_AI_TIMEOUT_MS,
  DOCS_AI_UNAVAILABLE_MESSAGE,
  DocsAiTimeoutError,
  cleanAiOutput,
  createDocsAiRunner,
  type DocsAiPrompt,
  type DocsAiRunner,
} from "./ai.js";
import type { DocBlock, DocContent, InlineSpan } from "./model.js";
import { reminderLabel } from "./model.js";
import { getDoc, MAX_TITLE, type ServiceResult } from "./service.js";

// ------------------------------------------------------------------ 上限与文案

/** 问题长度上限（字符）。 */
export const MAX_ASK_QUESTION_CHARS = 2_000;
/** 多轮历史最多保留的「轮数」（1 轮 = 用户 + 助手）。 */
export const MAX_ASK_HISTORY_ROUNDS = 6;
/** 多轮历史最多保留的消息条数（= 6 轮 × 2）。 */
export const MAX_ASK_HISTORY_MESSAGES = MAX_ASK_HISTORY_ROUNDS * 2;
/** 单条历史消息长度上限（字符）。 */
export const MAX_ASK_HISTORY_MESSAGE_CHARS = 4_000;
/** 拼入提示词的历史总预算（字符）：历史太长时只保留最近的若干条。 */
export const MAX_ASK_HISTORY_CHARS = 12_000;
/** 选区内容长度上限（字符）。 */
export const MAX_ASK_SELECTION_CHARS = 4_000;
/** 文档文本上限（字符）：超过时不再提问，返回 400 `ai_too_long`。 */
export const MAX_ASK_CONTEXT_CHARS = 20_000;
/** 引用块数量上限。 */
export const MAX_ASK_CITATIONS = 5;
/** 单个引用块拼入提示词的长度上限（字符）。 */
export const MAX_ASK_CITATION_CHARS = 800;
/** 问题关键词数量上限（避免超长问题把检索拖慢）。 */
export const MAX_ASK_QUESTION_TOKENS = 48;
/** 单次模型调用超时（毫秒）：与 AI 写作助手一致。 */
export const DOCS_ASK_TIMEOUT_MS = DOCS_AI_TIMEOUT_MS;
/** 回答长度上限（清洗后截断）：与 AI 写作助手一致。 */
export const MAX_ASK_ANSWER_CHARS = 20_000;

/** 未配置模型时的中文提示（与 AI 写作助手一致，HTTP 400 `ai_unavailable`）。 */
export const DOCS_ASK_UNAVAILABLE_MESSAGE = DOCS_AI_UNAVAILABLE_MESSAGE;
/** 问题为空 / 超长的中文提示（HTTP 400 `ai_bad_question`）。 */
export const DOCS_ASK_EMPTY_QUESTION_MESSAGE = "请输入问题（1–2000 字）后再发起文档问答。";
export const DOCS_ASK_QUESTION_TOO_LONG_MESSAGE = `问题最多支持 ${MAX_ASK_QUESTION_CHARS} 字，请精简后重试。`;
/** 空文档 / 超长文档的中文提示（HTTP 400 `ai_empty` / `ai_too_long`）。 */
export const DOCS_ASK_EMPTY_MESSAGE = "文档内容为空：请先输入正文，再使用「与文档对话」。";
export const DOCS_ASK_TOO_LONG_MESSAGE = `文档内容超过 20,000 字符，无法整体问答；请缩短文档或使用选区问答。`;
/** 模型返回空内容 / 超时的中文提示（HTTP 502）。 */
export const DOCS_ASK_EMPTY_ANSWER_MESSAGE = "AI 没有返回任何内容，请稍后重试。";
export const DOCS_ASK_TIMEOUT_MESSAGE = "文档问答超时（30 秒），请稍后重试或缩短文档内容。";

// ------------------------------------------------------------------ 问题分词

/**
 * 中文停用词 / 疑问词 / 泛化词：这些 2-gram 不参与检索，避免「文档 / 内容 / 什么」
 * 之类的词把所有块都命中。单字中文只在整段恰好一个字时作为关键词保留。
 */
const ZH_STOPWORDS = new Set([
  "的","了","是","在","和","与","及","或","有","没","无","我","你","您","他","她","它",
  "我们","你们","他们","咱们","这","那","这个","那个","这些","那些","这里","那里",
  "什么","怎么","怎样","如何","为何","为什么","哪些","哪个","哪里","多少","是否",
  "可以","能否","请","帮我","帮忙","告诉","介绍","说明","解释","总结","概括",
  "一下","一些","关于","对于","根据","文档","文章","内容","正文","里面","其中",
  "以及","还是","但是","不过","然后","如果","因为","所以","并且","一个","一种",
  "吗","呢","吧","啊","呀","哦","嗯","中","里","上","下","之","其","该","此","本",
  "把","被","让","给","从","到","向","对","为","以","于","而","也","都","就","才",
  "只","又","还","很","更","最","比较","非常","主要","具体","相关","可能","应该",
  "需要","请问","麻烦","谢谢","它们","自己","大家","现在","目前",
]);

/** 英文停用词：疑问 / 指代 / 泛化词不参与检索。 */
const EN_STOPWORDS = new Set([
  "a","an","the","is","are","was","were","be","been","being","am","do","does","did",
  "of","to","in","on","at","by","for","from","with","about","into","over","after",
  "and","or","not","no","but","if","then","than","so","as","this","that","these",
  "those","it","its","they","them","their","we","us","our","you","your","i","my",
  "me","he","she","his","her","what","how","why","when","where","which","who",
  "whom","whose","tell","please","can","could","should","would","will","shall",
  "may","might","must","document","doc","text","content","article","page","file",
  "summarize","summary","explain","describe","give","show","list","there","here",
  "also","any","all","some","more","most","much","many","one","two",
]);

const ZH_TOKEN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const LATIN_TOKEN_RE = /[A-Za-z0-9]+(?:[._'’-][A-Za-z0-9]+)*/g;

/**
 * 对问题分词（纯函数）：中文连续片段切 2-gram（单字段保留单字）、英文按单词，
 * 统一小写 / NFKC 归一化，过滤停用词与重复项，最多 {@link MAX_ASK_QUESTION_TOKENS} 个。
 * 顺序稳定（先中文后英文），便于测试与确定性排序。
 */
export function tokenizeAskQuestion(question: unknown): string[] {
  if (typeof question !== "string" || !question.trim()) return [];
  const text = question.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (token: string): void => {
    if (!token || seen.has(token)) return;
    seen.add(token);
    tokens.push(token);
  };
  for (const run of text.match(ZH_TOKEN_RE) ?? []) {
    if (run.length === 1) {
      if (!ZH_STOPWORDS.has(run)) push(run);
      continue;
    }
    for (let index = 0; index + 2 <= run.length; index += 1) {
      const gram = run.slice(index, index + 2);
      if (ZH_STOPWORDS.has(gram)) continue;
      push(gram);
    }
  }
  for (const word of text.match(LATIN_TOKEN_RE) ?? []) {
    // 去掉结尾的标点式连接符（如 "q3." 已被正则拆开，这里只处理残留）。
    const token = word.replace(/[._'’-]+$/g, "");
    if (token.length < 2 || EN_STOPWORDS.has(token)) continue;
    push(token);
  }
  return tokens.slice(0, MAX_ASK_QUESTION_TOKENS);
}

// ------------------------------------------------------------------ 文本检索块

/** 从文档 blocks 提取出来的一个可引用文本块。 */
export interface AskChunk {
  /** 块 id（引用回传 / 前端点击定位用）。 */
  blockId: string;
  /** 块的纯文本（脚注 / 提醒 / 表格 / 代码都已拼入）。 */
  text: string;
  /** 阅读顺序（0 起）。 */
  order: number;
  /** 归一化位置（0 = 文首，1 = 文末），用于位置权重。 */
  position: number;
  /** 块类型（heading / paragraph / table / code / columns 内块等）。 */
  kind: string;
}

/** 行内 span → 可检索文本：正文 + 公式 LaTeX + 提及标题 + 脚注正文 + 提醒文案。 */
function spansAskText(spans: InlineSpan[] | undefined): string {
  const parts: string[] = [];
  for (const span of spans ?? []) {
    if (typeof span.equation === "string" && span.equation) parts.push(span.equation);
    else if (span.mention) {
      parts.push(span.mention.kind === "doc" ? span.mention.title : span.mention.name);
    } else if (span.footnote) {
      const footnote = span.footnote.text?.trim();
      if (footnote) parts.push(`[脚注] ${footnote}`);
    } else if (span.reminder) {
      parts.push(reminderLabel(span.reminder));
    } else if (typeof span.text === "string" && span.text) {
      parts.push(span.text);
    }
  }
  return parts.join(" ").replace(/[ \t]+/g, " ").trim();
}

/** 单个块 → 可检索文本；派生块（目录 / 子页面列表 / 分割线）返回空串。 */
function askBlockText(block: DocBlock): string {
  switch (block.type) {
    case "code":
      return (block.text ?? "").trim();
    case "equation":
      return (block.latex ?? "").trim();
    case "table":
      return (block.rows ?? [])
        .map((row) => row.map((cell) => String(cell ?? "").trim()).join(" | "))
        .join("\n")
        .trim();
    case "image": {
      const parts: string[] = [];
      const alt = (block.alt ?? "").trim();
      const caption = (block.caption ?? "").trim();
      if (alt || caption) parts.push(`[图片] ${[alt, caption].filter(Boolean).join(" ")}`);
      else parts.push("[图片]");
      if (block.src) parts.push(block.src);
      return parts.join(" ").trim();
    }
    case "file":
      return `[附件] ${block.name ?? block.url ?? ""}`.trim();
    case "embed":
      return `[内嵌${block.kind === "video" ? "视频" : "网页"}] ${block.title || block.url || ""}`.trim();
    case "bookmark":
      return `[书签] ${block.title ?? block.url ?? ""}`.trim();
    case "divider":
    case "table_of_contents":
    case "subpage_list":
    case "columns":
      return "";
    default:
      return spansAskText(block.spans);
  }
}

/**
 * 提取可引用文本块（纯函数，不修改入参）：
 * - 按阅读顺序遍历；分栏块展开为栏内块（引用落在栏内块自己的 id 上）；
 * - 折叠块自己保留摘要，子块随后单独成块；
 * - 目录 / 子页面列表 / 分割线不产生文本；
 * - 只保留有文字的块，`position` 按文本块数量归一化。
 */
export function extractAskChunks(content: DocContent | null | undefined): AskChunk[] {
  const raw: Array<{ blockId: string; text: string; kind: string }> = [];
  const visit = (blocks: ReadonlyArray<DocBlock>): void => {
    for (const block of blocks) {
      if (block.type === "columns") {
        for (const column of block.columns ?? []) visit(column);
        continue;
      }
      const text = askBlockText(block);
      if (text) raw.push({ blockId: block.id, text, kind: block.type });
      if (block.children?.length) visit(block.children);
    }
  };
  visit(content?.blocks ?? []);
  const total = raw.length;
  return raw.map((chunk, order) => ({
    ...chunk,
    order,
    position: total <= 1 ? 0 : order / (total - 1),
  }));
}

/** 文档全文（引用块文本按阅读顺序拼接；用于空文档 / 超长校验与调试）。 */
export function extractAskDocText(content: DocContent | null | undefined): string {
  return extractAskChunks(content)
    .map((chunk) => chunk.text)
    .join("\n");
}

/** 统计子串出现次数（允许重叠，最多计 100 次，防御重复内容拖慢检索）。 */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0 && count < 100) {
    count += 1;
    index = haystack.indexOf(needle, index + 1);
  }
  return count;
}

/** 引用块（HTTP 响应 / 提示词 / 前端展示共用）。 */
export interface AskCitation {
  blockId: string;
  text: string;
  score: number;
}

/** 检索参数（测试可收紧数量 / 长度）。 */
export interface AskRankOptions {
  maxCitations?: number;
  maxChars?: number;
}

/** 引用块文本清洗 + 截断（单块 ≤800 字符，末尾补省略号；保留原始文字顺序）。 */
export function truncateAskCitation(text: unknown, max = MAX_ASK_CITATION_CHARS): string {
  const value = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * 引用块排序（纯函数、确定性）：
 *   - 每个块得分 = 关键词命中次数（同一关键词最多计 3 次）× 100 + 位置权重（0–20，越靠前越高）；
 *   - 只保留命中的块；问题没有任何关键词命中时退回**开头 ≤5 个文本块**（宽泛问题也能回答）；
 *   - 按得分降序、阅读顺序升序取前 N 个，文本截断到 ≤800 字符。
 */
export function rankAskCitations(
  chunks: ReadonlyArray<AskChunk>,
  tokens: ReadonlyArray<string>,
  options: AskRankOptions = {},
): AskCitation[] {
  if (!chunks.length) return [];
  const maxCitations = Math.max(1, Math.min(MAX_ASK_CITATIONS, options.maxCitations ?? MAX_ASK_CITATIONS));
  const maxChars = Math.max(80, Math.min(MAX_ASK_CITATION_CHARS, options.maxChars ?? MAX_ASK_CITATION_CHARS));
  const keywords = [...new Set(tokens.filter((token) => typeof token === "string" && token.length > 0))];
  const scored = chunks.map((chunk) => {
    const haystack = chunk.text.toLowerCase();
    let hits = 0;
    for (const keyword of keywords) {
      const count = countOccurrences(haystack, keyword.toLowerCase());
      if (count > 0) hits += Math.min(count, 3);
    }
    // 位置权重只用于同命中数的排序，避免影响「关键词命中优先」。
    const positionBonus = Math.round((1 - chunk.position) * 20);
    return { chunk, hits, score: hits * 100 + positionBonus };
  });
  const bestHits = scored.reduce((max, item) => Math.max(max, item.hits), 0);
  const pool = bestHits > 0 ? scored.filter((item) => item.hits > 0) : scored;
  pool.sort((left, right) => right.score - left.score || left.chunk.order - right.chunk.order);
  return pool.slice(0, maxCitations).map(({ chunk, score }) => ({
    blockId: chunk.blockId,
    text: truncateAskCitation(chunk.text, maxChars),
    score,
  }));
}

// ------------------------------------------------------------------ 历史 / 选区

/** 多轮历史的一条消息（与服务端 / 前端一致）。 */
export interface AskHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

/**
 * 规范化多轮历史（纯函数）：丢弃非法条目 / 未知角色 / 空文本；每条 ≤4000 字符；
 * 只保留最近 6 轮（≤12 条）——超出时从最早的消息开始丢弃。
 */
export function normalizeAskHistory(value: unknown): AskHistoryMessage[] {
  if (!Array.isArray(value)) return [];
  const messages: AskHistoryMessage[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const role = record.role === "assistant" ? "assistant" : record.role === "user" ? "user" : "";
    if (!role) continue;
    const text = typeof record.text === "string" ? record.text.replace(/\r\n?/g, "\n").trim() : "";
    if (!text) continue;
    messages.push({ role, text: text.slice(0, MAX_ASK_HISTORY_MESSAGE_CHARS) });
  }
  return messages.slice(-MAX_ASK_HISTORY_MESSAGES);
}

/** 规范化问题（去 BOM / CRLF、trim；不截断，超长在调用方报 400）。 */
export function normalizeAskQuestion(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
}

/** 规范化选区（trim、CRLF；≤4000 字符截断）。 */
export function normalizeAskSelection(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").trim().slice(0, MAX_ASK_SELECTION_CHARS);
}

// ------------------------------------------------------------------ 提示词 / 清洗

/** 构造提示词入参。 */
export interface DocsAskPromptInput {
  title?: unknown;
  question: unknown;
  selection?: unknown;
  history?: ReadonlyArray<AskHistoryMessage>;
  citations?: ReadonlyArray<AskCitation>;
}

/**
 * 构造「与文档对话」提示词（纯函数）。
 *
 * 系统提示要求模型**只依据引用内容**作答、引用时标注 `[n]`、引用不足时明确说
 * 「文档中没有找到相关信息」；用户消息包含文档标题、问题、可选选区、最近对话
 * （受 {@link MAX_ASK_HISTORY_CHARS} 总预算约束，从最近一条往前保留）与引用块列表。
 */
export function buildDocsAskPrompt(input: DocsAskPromptInput): DocsAiPrompt {
  const title = cleanText(input.title, MAX_TITLE) || "未命名文档";
  const question = normalizeAskQuestion(input.question).slice(0, MAX_ASK_QUESTION_CHARS);
  const selection = normalizeAskSelection(input.selection);
  const citations = (input.citations ?? []).slice(0, MAX_ASK_CITATIONS);
  const system = [
    "你是一名严谨的中文文档问答助手，负责回答用户关于一篇在线文档的问题。",
    "要求：",
    "- 只依据下面提供的「引用内容」回答，不要编造文档里没有的信息。",
    "- 引用内容不足以回答时，明确说「文档中没有找到相关信息」，不要猜测；可以指出还缺少什么信息。",
    "- 回答简洁、结构清晰（可用 Markdown 列表），引用引用块时在句末用 [1] / [2] 标注编号。",
    "- 使用与问题相同的语言回答；不要寒暄、不要复述问题、不要解释你的推理过程。",
    "- 如果提供了「选中的内容」，优先围绕选中内容回答，并说明答案基于选中内容。",
  ].join("\n");
  const parts: string[] = [`文档标题：${title}`, "", `问题：${question}`];
  if (selection) parts.push("", "选中的内容（用户当前选中，优先据此回答）：", selection);
  const history = input.history ?? [];
  if (history.length) {
    const lines: string[] = [];
    let used = 0;
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const message = history[index];
      const line = `${message.role === "user" ? "用户" : "助手"}：${message.text}`;
      if (used + line.length > MAX_ASK_HISTORY_CHARS) break;
      lines.unshift(line);
      used += line.length + 1;
    }
    if (lines.length) parts.push("", "最近对话（仅作上下文，回答仍以引用内容为准）：", ...lines);
  }
  parts.push("", "引用内容：");
  if (citations.length) {
    citations.forEach((citation, index) => {
      parts.push(`[${index + 1}] 块 ${citation.blockId}`, citation.text, "");
    });
  } else {
    parts.push("（没有可用的引用块）");
  }
  parts.push("", "请基于以上引用内容回答问题。");
  return { system, user: parts.join("\n") };
}

/**
 * 清洗模型回答（纯函数）：复用 AI 写作助手的清洗规则（去 BOM / CRLF、剥掉整体代码
 * 围栏、去掉「好的，以下是…：」寒暄、折叠空行），并截断到 20k 字符。
 */
export function cleanAskAnswer(raw: unknown): string {
  return cleanAiOutput(raw);
}

// ------------------------------------------------------------------ 执行

/** `runDocsAsk` 入参（HTTP body 共用；`insert` 仅为兼容占位，端点始终只读）。 */
export interface DocsAskInput {
  question?: unknown;
  selection?: unknown;
  history?: unknown;
  insert?: unknown;
}

/** 问答成功载荷（HTTP 响应体）。 */
export interface DocsAskPayload {
  answer: string;
  model: string;
  citations: AskCitation[];
  /** 实际拼入提示词的字符数（system + user）。 */
  usedChars: number;
}

export type DocsAskFailureCode =
  | "bad_request"
  | "ai_bad_question"
  | "ai_unavailable"
  | "ai_empty"
  | "ai_too_long"
  | "ai_failed"
  | "ai_timeout";

/**
 * 测试 / 嵌入用：为某个 Store 注入问答 runner（设置后不解析模型配置、不触网）。
 * 生产路径不会设置；传 `undefined` / `null` 清除。
 */
const injectedRunners = new WeakMap<Store, DocsAiRunner>();

export function setDocsAskRunner(store: Store, runner?: DocsAiRunner | null): void {
  if (runner) injectedRunners.set(store, runner);
  else injectedRunners.delete(store);
}

function askFailure(status: number, code: DocsAskFailureCode, error: string): ServiceResult<DocsAskPayload> {
  return { ok: false, status, code, error };
}

/**
 * 执行一次「与文档对话」。
 *
 * @param store 读取 provider/model 配置与 API Key（也用于 runner 注入查找；不写库）
 * @param db 文档数据库（只读读取当前文档）
 * @param docId 文档 id
 * @param input question / selection / history / insert（insert 被忽略）
 * @param runner 可选执行器；测试注入 fake runner 时不触网
 */
export async function runDocsAsk(
  store: Store,
  db: OfficeDb,
  docId: string,
  input: DocsAskInput = {},
  runner?: DocsAiRunner,
): Promise<ServiceResult<DocsAskPayload>> {
  const id = cleanText(docId, 80);
  if (!id) return askFailure(400, "bad_request", "缺少文档 id");
  const view = getDoc(db, id);
  if (!view.ok) return { ok: false, status: view.status, code: view.code, error: view.error };

  const question = normalizeAskQuestion(input.question);
  if (!question) return askFailure(400, "ai_bad_question", DOCS_ASK_EMPTY_QUESTION_MESSAGE);
  if (question.length > MAX_ASK_QUESTION_CHARS) {
    return askFailure(
      400,
      "ai_bad_question",
      `${DOCS_ASK_QUESTION_TOO_LONG_MESSAGE}（当前 ${question.length} 字）`,
    );
  }

  const chunks = extractAskChunks(view.content);
  const docText = chunks.map((chunk) => chunk.text).join("\n").trim();
  if (!docText) return askFailure(400, "ai_empty", DOCS_ASK_EMPTY_MESSAGE);
  if (docText.length > MAX_ASK_CONTEXT_CHARS) {
    return askFailure(
      400,
      "ai_too_long",
      `${DOCS_ASK_TOO_LONG_MESSAGE}（当前 ${docText.length} 字符）`,
    );
  }

  // 确定性检索：问题分词 → 关键词 / 位置打分 → ≤5 个引用块。
  const tokens = tokenizeAskQuestion(question);
  const citations = rankAskCitations(chunks, tokens);
  const prompt = buildDocsAskPrompt({
    title: view.item.title,
    question,
    selection: input.selection,
    history: normalizeAskHistory(input.history),
    citations,
  });

  let execute = runner ?? injectedRunners.get(store);
  if (!execute) {
    execute = await createDocsAiRunner(store, { timeoutMs: DOCS_ASK_TIMEOUT_MS });
    if (!execute) return askFailure(400, "ai_unavailable", DOCS_ASK_UNAVAILABLE_MESSAGE);
  }
  const model = cleanText(store.getSettings().model, 120) || "configured-model";
  try {
    const raw = await execute({ ...prompt, temperature: DOCS_AI_TEMPERATURE });
    const answer = cleanAskAnswer(raw);
    if (!answer) return askFailure(502, "ai_failed", DOCS_ASK_EMPTY_ANSWER_MESSAGE);
    return {
      ok: true,
      answer,
      model,
      citations,
      usedChars: prompt.system.length + prompt.user.length,
    };
  } catch (error) {
    if (error instanceof DocsAiTimeoutError) {
      return askFailure(502, "ai_timeout", DOCS_ASK_TIMEOUT_MESSAGE);
    }
    const message = error instanceof Error ? error.message : String(error);
    return askFailure(502, "ai_failed", `文档问答失败：${message.slice(0, 160)}，请稍后重试。`);
  }
}
