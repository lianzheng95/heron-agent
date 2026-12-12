/**
 * 在线文档「整篇翻译」前端纯逻辑（Batch 11）。
 *
 * 与 UI 解耦，便于 node --test 直接导入：
 *   - `TRANSLATE_TARGET_OPTIONS`：目标语言选择项（自动判断 / 中文 / 英文）；
 *   - `detectTranslateTarget`：按正文是否含中文推断「中→英 / 英→中」；
 *   - `buildTranslateRequest`：把选择项 / 可选标题收敛成请求体（自动 → 不传 target）；
 *   - `translatedFromOf` / `translatedDocBadge`：解析 `meta.translatedFrom`，供文档列表
 *     「译文」徽标与来源提示使用（服务端也做同一套校验，坏数据按未翻译处理）。
 */
import type { DocTranslationMeta, DocTranslationTarget } from "./types";

/** 目标语言下拉值：auto = 按正文自动判断（缺省）。 */
export type TranslateTargetChoice = "auto" | DocTranslationTarget;

/** 目标语言下拉选项（默认「自动判断」）。 */
export const TRANSLATE_TARGET_OPTIONS: Array<{ value: TranslateTargetChoice; label: string }> = [
  { value: "auto", label: "自动判断（中→英 / 英→中）" },
  { value: "en", label: "翻译成英文" },
  { value: "zh", label: "翻译成中文" },
];

/** 译文标题输入上限（与服务端文档标题上限一致）。 */
export const MAX_TRANSLATE_TITLE = 200;
/** 文档列表「译文」徽标文案 / 提示。 */
export const TRANSLATED_BADGE_LABEL = "译文";
export const TRANSLATED_BADGE_TITLE = "AI 整篇翻译生成的副本（原文保持不变）";

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 按正文是否含中文推断翻译方向：含中文 → 英文，否则 → 中文。 */
export function detectTranslateTarget(text: string): DocTranslationTarget {
  return CJK_RE.test(String(text ?? "")) ? "en" : "zh";
}

/** 目标语言中文名（toast / 徽标提示用）。 */
export function translateTargetLabel(target: DocTranslationTarget): string {
  return target === "en" ? "英文" : "中文";
}

/** 整篇翻译请求体（与 DocTranslateRequest 一致）。 */
export interface TranslateRequestBody {
  target?: DocTranslationTarget;
  title?: string;
}

/**
 * 把下拉选择 / 可选标题收敛成请求体：
 *   - `auto`（或缺省）不传 `target`，由服务端按正文自动判断；
 *   - 标题 trim 后为空则不传；超长按 200 截断。
 */
export function buildTranslateRequest(input: {
  target?: unknown;
  title?: unknown;
}): TranslateRequestBody {
  const request: TranslateRequestBody = {};
  if (input.target === "zh" || input.target === "en") request.target = input.target;
  const title = typeof input.title === "string" ? input.title.trim().slice(0, MAX_TRANSLATE_TITLE) : "";
  if (title) request.title = title;
  return request;
}

interface TranslationMetaLike {
  sourceDocId?: unknown;
  target?: unknown;
  translatedAt?: unknown;
}

/**
 * 读取文档 item 的译文来源（`item.meta.translatedFrom`，服务端 `toDocsItem` 下发）。
 * 旧文档 / 坏数据返回 undefined（按普通文档处理，不显示徽标）。
 * 入参只要求 `meta`（DocsItem 与 DocContent 都可直接传入）。
 */
export function translatedFromOf(
  item: { meta?: unknown } | null | undefined,
): DocTranslationMeta | undefined {
  const raw = item?.meta;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = (raw as Record<string, unknown>).translatedFrom;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const meta = value as TranslationMetaLike;
  const sourceDocId = typeof meta.sourceDocId === "string" ? meta.sourceDocId.trim() : "";
  if (!sourceDocId || sourceDocId.length > 80) return undefined;
  const target = meta.target === "en" || meta.target === "zh" ? meta.target : undefined;
  if (!target) return undefined;
  const translatedAt = typeof meta.translatedAt === "string" ? meta.translatedAt.trim() : "";
  if (!translatedAt || !Number.isFinite(Date.parse(translatedAt))) return undefined;
  return { sourceDocId, target, translatedAt };
}

/** 文档列表徽标文案：翻译副本返回「译文」，普通文档返回 undefined。 */
export function translatedDocBadge(item: { meta?: unknown } | null | undefined): string | undefined {
  return translatedFromOf(item) ? TRANSLATED_BADGE_LABEL : undefined;
}

/** 译文来源描述（tooltip / toast：「译自 doc_xxx（英文）」）。 */
export function translatedFromDescription(
  item: { meta?: unknown } | null | undefined,
): string | undefined {
  const meta = translatedFromOf(item);
  if (!meta) return undefined;
  return `译自 ${meta.sourceDocId}（${translateTargetLabel(meta.target)}）`;
}

/** 字节数格式化（KB / MB，整篇翻译完成提示用）。 */
export function formatTranslateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
