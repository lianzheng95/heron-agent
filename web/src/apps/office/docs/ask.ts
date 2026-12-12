/**
 * 「与文档对话」（Ask AI）前端纯逻辑（Batch 13）。
 *
 * 与 UI 解耦，便于 node --test 直接导入：
 *   - 常量与服务端 `server/apps/docs/ask.ts` 对齐（问题 1–2000 字、历史最近 6 轮 /
 *     每条 ≤4000 字、引用 ≤5 个 / 每块 ≤800 字）；
 *   - `normalizeAskQuestion` / `validateAskQuestion`：发送前的中文校验；
 *   - `normalizeAskHistory` / `historyFromAskMessages`：多轮上下文只带最近 6 轮；
 *   - `buildDocsAskRequest`：把输入收敛成请求体（空选区 / 空历史不发送）；
 *   - `citationSnippet` / `citationIndexLabel`：引用块序号的展示文案。
 */
import type { DocAskCitation, DocAskHistoryMessage, DocAskRequest } from "./types";

/** 与服务端一致的上限（避免两端文案 / 行为漂移）。 */
export const MAX_ASK_QUESTION_CHARS = 2_000;
export const MAX_ASK_HISTORY_ROUNDS = 6;
export const MAX_ASK_HISTORY_MESSAGES = MAX_ASK_HISTORY_ROUNDS * 2;
export const MAX_ASK_HISTORY_MESSAGE_CHARS = 4_000;
export const MAX_ASK_SELECTION_CHARS = 4_000;
export const MAX_ASK_CITATIONS = 5;
export const MAX_ASK_CITATION_CHARS = 800;
/** 引用片段在面板里最多显示多少字（完整内容在正文 / 提示词里）。 */
export const ASK_CITATION_PREVIEW_CHARS = 160;

/** 中文校验文案（与服务端 400 的 error 语义一致）。 */
export const ASK_EMPTY_QUESTION_MESSAGE = "请输入问题后再发送。";
export const ASK_QUESTION_TOO_LONG_MESSAGE = `问题最多支持 ${MAX_ASK_QUESTION_CHARS} 字，请精简后重试。`;

/** 面板里的聊天消息（只存在于当前编辑器会话）。 */
export interface AskChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  citations?: DocAskCitation[];
  model?: string;
  /** true = 失败 / 错误气泡（不参与多轮历史）。 */
  error?: boolean;
}

/** 去 BOM / CRLF 并 trim；非字符串返回空串。 */
export function normalizeAskQuestion(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
}

/** 发送前校验：返回中文错误文案，undefined 表示可以发送。 */
export function validateAskQuestion(value: unknown): string | undefined {
  const question = normalizeAskQuestion(value);
  if (!question) return ASK_EMPTY_QUESTION_MESSAGE;
  if (question.length > MAX_ASK_QUESTION_CHARS) return ASK_QUESTION_TOO_LONG_MESSAGE;
  return undefined;
}

/**
 * 规范化多轮历史：丢弃非法条目 / 未知角色 / 空文本；每条 ≤4000 字；
 * 只保留最近 6 轮（≤12 条），超出时从最早的开始丢弃。
 */
export function normalizeAskHistory(value: unknown): DocAskHistoryMessage[] {
  if (!Array.isArray(value)) return [];
  const messages: DocAskHistoryMessage[] = [];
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

/** 把面板消息转成请求用的历史（错误气泡 / 空文本不发送）。 */
export function historyFromAskMessages(
  messages: ReadonlyArray<{ role: "user" | "assistant"; text: string; error?: boolean }>,
): DocAskHistoryMessage[] {
  return normalizeAskHistory(
    messages
      .filter((message) => !message.error && typeof message.text === "string" && message.text.trim())
      .map((message) => ({ role: message.role, text: message.text })),
  );
}

/**
 * 构造「与文档对话」请求体：问题 trim；空选区 / 空历史不发送；
 * `insert: false` 明确表达「只读问答」（插入由前端单独走块写入）。
 */
export function buildDocsAskRequest(input: {
  question: unknown;
  selection?: unknown;
  history?: unknown;
}): DocAskRequest | undefined {
  const question = normalizeAskQuestion(input.question);
  if (!question) return undefined;
  const request: DocAskRequest = { question: question.slice(0, MAX_ASK_QUESTION_CHARS), insert: false };
  const selection = typeof input.selection === "string" ? input.selection.replace(/\r\n?/g, "\n").trim() : "";
  if (selection) request.selection = selection.slice(0, MAX_ASK_SELECTION_CHARS);
  const history = normalizeAskHistory(input.history);
  if (history.length) request.history = history;
  return request;
}

/** 引用块片段：压缩连续空白并截断（默认 160 字），保证面板不被超长块撑坏。 */
export function citationSnippet(text: unknown, max = ASK_CITATION_PREVIEW_CHARS): string {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const limit = Math.max(8, Math.min(MAX_ASK_CITATION_CHARS, max));
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

/** 引用块序号文案：「引用 1」。 */
export function citationIndexLabel(index: number): string {
  const value = Number.isFinite(index) ? Math.max(0, Math.trunc(index)) + 1 : 1;
  return `引用 ${value}`;
}
