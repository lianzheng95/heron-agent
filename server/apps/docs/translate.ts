/**
 * 整篇 AI 翻译生成副本（Batch 11）。
 *
 * 与「AI 写作助手」的 translate 动作（只翻译选中文本 / 返回纯文本、不写库）不同，
 * 本模块处理**整篇文档**：
 *   1. 用 `contentToMarkdown` 把原文导出为 Markdown，连同文档标题交给已配置模型；
 *   2. 模型只输出译文 Markdown（首行 `# 译文标题`，随后是正文）；
 *   3. 清洗输出并提取译文标题，再按 Markdown 解析为块，**创建一篇新文档**：
 *      标题 = 显式 `title` > AI 翻译标题 > 「原标题 +（英文/中文）」；
 *      `parentId` / 图标 / 封面 / 页面设置 / 文件夹继承原文；新文档 revision = 1；
 *      原文只读、不写库、评论与版本不复制；
 *   4. 新文档的 `content.meta.translatedFrom` 记录 `{sourceDocId, target, translatedAt}`，
 *      文档列表据此显示「译文」徽标。
 *
 * 设计约束（与 ai.ts 一致）：
 *   - 纯函数（`buildDocsTranslatePrompt` / `cleanTranslatedMarkdown` /
 *     `translationWarnings` 等）可单测，模型调用通过可注入的 `runner` 隔离；
 *   - 输入正文 ≤ 20,000 字符（超过 400 `ai_too_long`），超时 60 秒（整篇长文）；
 *   - 翻译失败 502 `ai_failed` / `ai_timeout`，未配置模型 400 `ai_unavailable`，
 *     空文档 400 `ai_empty`；所有错误为中文且可操作；
 *   - 代码块 / 表格 / 公式 / 脚注 / 提醒 / 提及等 token 通过提示词要求模型原样保留，
 *     并在清洗后按数量对比给出中文 `warnings`（结构丢失时提示人工校对）。
 */
import { nowIso } from "../../clock.js";
import type { Store } from "../../store.js";
import { cleanText } from "../util.js";
import {
  DOCS_AI_TEMPERATURE,
  DOCS_AI_UNAVAILABLE_MESSAGE,
  type DocsAiPrompt,
  type DocsAiRunner,
  DocsAiTimeoutError,
  createDocsAiRunner,
  normalizeDocsAiTarget,
} from "./ai.js";
import { type DocContent, type DocTranslationTarget, blockCount, countWords, extractText, walkBlocks } from "./model.js";
import { contentToMarkdown, markdownToBlocks, splitMarkdownTitle } from "./markdown.js";
import { assertExpectedRevision, parseExpectedRevision } from "../revision.js";
import type { OfficeDb } from "../db.js";
import {
  type CreateDocInput,
  type DocsItem,
  type ServiceResult,
  MAX_TITLE,
  createDoc,
  getDoc,
} from "./service.js";

/** 整篇翻译输入正文上限（字符）。 */
export const MAX_TRANSLATE_CHARS = 20_000;
/** 整篇翻译输出上限（字符）：中↔英转换后长度会变化，留出 3 倍余量。 */
export const MAX_TRANSLATE_OUTPUT_CHARS = 60_000;
/** 整篇翻译单次模型调用超时（毫秒）：整篇长文比选区操作慢，给 60 秒。 */
export const DOCS_TRANSLATE_TIMEOUT_MS = 60_000;
/** 目标语言标签（与 ai.ts 的 translate 动作共用一套语言推断）。 */
export const DOCS_TRANSLATE_TARGET_LABELS: Record<DocTranslationTarget, string> = {
  zh: "简体中文",
  en: "英文",
};
/** 未配置模型时的中文提示（与 AI 写作助手一致）。 */
export const DOCS_TRANSLATE_UNAVAILABLE_MESSAGE = DOCS_AI_UNAVAILABLE_MESSAGE;
/** 空文档 / 超长文档 / 翻译结果为空的中文提示。 */
export const DOCS_TRANSLATE_EMPTY_MESSAGE = "文档内容为空：请先输入正文，再使用整篇翻译。";
export const DOCS_TRANSLATE_TOO_LONG_MESSAGE = `整篇翻译最多支持 ${MAX_TRANSLATE_CHARS} 字符的正文，请缩短文档内容后重试。`;
export const DOCS_TRANSLATE_EMPTY_RESULT_MESSAGE = "AI 没有返回可用的译文，请稍后重试或缩短文档内容。";
export const DOCS_TRANSLATE_TIMEOUT_MESSAGE = "整篇翻译超时（60 秒），请稍后重试或缩短文档内容。";
/** 译文副本不复制评论 / 版本（始终提示一次）。 */
export const DOCS_TRANSLATE_COPY_LIMITATION = "译文是独立新文档：不复制评论与版本历史，原文档保持不变。";

/** 译文标题后缀（模型没有给出翻译标题时使用）。 */
export function translateTitleSuffix(target: DocTranslationTarget): string {
  return target === "en" ? "（英文）" : "（中文）";
}

/** 目标语言推断：显式 zh/en（含中英文写法）优先，否则按正文是否含中文反向推断。 */
export function resolveTranslateTarget(value: unknown, source: string): DocTranslationTarget {
  return normalizeDocsAiTarget(value, source);
}

/** 纯函数：构造整篇翻译提示词（系统 + 用户）。 */
export function buildDocsTranslatePrompt(input: {
  title?: unknown;
  markdown: unknown;
  target?: unknown;
}): DocsAiPrompt {
  const markdown = typeof input.markdown === "string" ? input.markdown : String(input.markdown ?? "");
  const source = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  const target = resolveTranslateTarget(input.target, source);
  const title = cleanText(input.title, MAX_TITLE) || "未命名文档";
  const system = [
    "你是一名专业的中英互译译者，负责整篇块级在线文档的 Markdown 翻译。",
    "要求：",
    "- 只输出译文 Markdown，不要解释过程、不要重复要求、不要加寒暄或总结。",
    "- 第一行输出 `# 译文标题`（翻译后的文档标题），空一行后输出译文正文。",
    "- 保留原文的结构：标题层级、列表 / 待办、引用、表格、代码块、链接、图片、折叠块。",
    "- 必须原样保留、不得翻译或改写的 token：代码块围栏与代码内容、表格分隔行与竖线、`$...$` / `$$...$$` 公式 LaTeX、脚注标记 `[^n]` 与文末 `[^n]:` 定义编号、`@reminder(时间|文本)` 的括号与时间、`[@标题](mention:doc:id)` 提及链接、图片 / 附件 URL、HTML 注释与 `<details>` / `<summary>` 标签。",
    "- 表格只翻译单元格文字并保持行列数；代码块只允许翻译注释，代码本身不改。",
    "- 专有名词、数字、单位、日期保持一致；不要编造原文没有的信息。",
  ].join("\n");
  const user = [
    `文档标题：${title}`,
    `目标语言：${DOCS_TRANSLATE_TARGET_LABELS[target]}`,
    "",
    "待翻译的整篇 Markdown（首行标题请翻译为一级标题）：",
    source,
  ].join("\n");
  return { system, user };
}

/**
 * 纯函数：清洗模型返回的译文 Markdown。
 *
 * 与 `cleanAiOutput` 的差别：整篇翻译不把输出截断到 20k（译文可能比原文长），
 * 而是用 {@link MAX_TRANSLATE_OUTPUT_CHARS}；并额外修复模型没闭合的代码围栏 /
 * `$$` 公式块，避免把文档后半段吞进代码块或公式块。
 * 代码块、表格、公式、脚注、提醒等 token 内容不做任何改写（只做外围清洗）。
 */
export function cleanTranslatedMarkdown(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  // 整段被 ```markdown … ``` 包裹时剥掉围栏，保留内容。
  const fenced = /^```[A-Za-z0-9_+.-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  // 去掉「好的，以下是译文：」式引导句。
  const leadIn = /^(好的|当然|没问题|以下是|这是|如下|可以)[^\n]{0,40}[:：]\s*\n/.exec(text);
  if (leadIn) text = text.slice(leadIn[0].length).trim();
  text = text.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();
  text = text.slice(0, MAX_TRANSLATE_OUTPUT_CHARS).trim();
  // 截断可能落在代理对中间：去掉末尾孤立的高位代理，避免写出非法 UTF-16。
  text = text.replace(/[\uD800-\uDBFF]$/, "").trim();
  // 修复未闭合的代码围栏 / 公式块（成对计数，奇数说明缺一个闭合标记）。
  const fenceLines = text.split("\n").filter((line) => /^\s*```/.test(line)).length;
  if (fenceLines % 2 === 1) text = `${text}\n\`\`\``;
  const equationLines = text.split("\n").filter((line) => /^\s*\$\$\s*$/.test(line)).length;
  if (equationLines % 2 === 1) text = `${text}\n$$`;
  return text.trim();
}

/** 纯函数：从清洗后的译文 Markdown 中拆出首行 H1 译文标题（没有时 title 为 undefined）。 */
export function splitTranslatedTitle(markdown: unknown): { title?: string; body: string } {
  return splitMarkdownTitle(cleanTranslatedMarkdown(markdown));
}

/**
 * 纯函数：解析新文档标题。
 *
 * 优先级：显式 `title` > AI 翻译标题 > 「原标题 + 目标语言后缀」；
 * 结果统一按文档标题上限（200）截断。
 */
export function resolveTranslatedTitle(input: {
  explicitTitle?: unknown;
  aiTitle?: unknown;
  sourceTitle?: unknown;
  target: DocTranslationTarget;
}): string {
  const explicit = cleanText(input.explicitTitle, MAX_TITLE);
  if (explicit) return explicit;
  const ai = cleanText(input.aiTitle, MAX_TITLE);
  if (ai) return ai;
  const source = cleanText(input.sourceTitle, MAX_TITLE) || "未命名文档";
  return `${source}${translateTitleSuffix(input.target)}`.slice(0, MAX_TITLE);
}

/** 译文结构统计（用于「结构是否被破坏」的 warnings 对比）。 */
export interface TranslationStructure {
  /** 代码块数量（围栏对数，向下取整）。 */
  codeBlocks: number;
  /** 表格数量（按 Markdown 表格分隔行统计）。 */
  tables: number;
  /** 块级公式数量（独占一行的 `$$` 对数）。 */
  equations: number;
  /** 行内公式数量（`$...$`）。 */
  inlineEquations: number;
  /** 脚注标记数量（`[^n]`，不含 `[^n]:` 定义）。 */
  footnotes: number;
  /** 日期提醒数量（`@reminder(`）。 */
  reminders: number;
  /** @文档 提及链接数量（`](mention:doc:`）。 */
  mentions: number;
  /** 标题行数量。 */
  headings: number;
}

/** 统计译文里的结构 token 数量（纯函数，warnings 用；不修改输入）。 */
export function collectTranslationStructure(markdown: unknown): TranslationStructure {
  const source = typeof markdown === "string" ? markdown : "";
  const lines = source.split("\n");
  const fenceLines = lines.filter((line) => /^\s*```/.test(line)).length;
  const tableSeparators = lines.filter((line) =>
    /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line),
  ).length;
  const dollarLines = lines.filter((line) => /^\s*\$\$\s*$/.test(line)).length;
  const inlineEquations = (source.match(/(^|[^$])\$(?!\$)[^$\n]+\$(?!\$)/g) ?? []).length;
  // `[^n]` 标记（负向前瞻排除 `[^n]:` 定义行）。
  const footnoteMarkers = (source.match(/\[\^[^\]\s]{1,40}\](?!:)/g) ?? []).length;
  const reminders = (source.match(/@reminder\(/g) ?? []).length;
  const mentions = (source.match(/\]\(mention:doc:/g) ?? []).length;
  const headings = (source.match(/^\s{0,3}#{1,6}\s+\S/gm) ?? []).length;
  return {
    codeBlocks: Math.floor(fenceLines / 2),
    tables: tableSeparators,
    equations: Math.floor(dollarLines / 2),
    inlineEquations,
    footnotes: Math.max(0, footnoteMarkers),
    reminders,
    mentions,
    headings,
  };
}

const STRUCTURE_LABELS: Array<{ key: keyof TranslationStructure; label: string }> = [
  { key: "codeBlocks", label: "代码块" },
  { key: "tables", label: "表格" },
  { key: "equations", label: "公式块" },
  { key: "inlineEquations", label: "行内公式" },
  { key: "footnotes", label: "脚注标记" },
  { key: "reminders", label: "日期提醒" },
  { key: "mentions", label: "文档提及" },
  { key: "headings", label: "标题" },
];

/**
 * 纯函数：对比原文与译文的 Markdown 结构 token，返回中文 warnings。
 *
 * 只报告「原文有、译文没有 / 数量不一致」的结构 token（代码块 / 表格 / 公式 /
 * 脚注 / 提醒 / 提及 / 标题），用于让用户知道模型是否破坏了结构；译文多出来的
 * token 不报警（例如模型把强调转成了标题属于可接受的重排）。
 */
export function translationWarnings(sourceMarkdown: unknown, translatedMarkdown: unknown): string[] {
  const before = collectTranslationStructure(sourceMarkdown);
  const after = collectTranslationStructure(translatedMarkdown);
  const warnings: string[] = [];
  for (const { key, label } of STRUCTURE_LABELS) {
    const expected = before[key];
    const actual = after[key];
    if (expected <= 0) continue;
    if (actual === 0) {
      warnings.push(`译文缺少${label}（原文 ${expected} 处），结构可能已被模型改写为普通文本。`);
    } else if (actual < expected) {
      warnings.push(`译文${label}数量少于原文（原文 ${expected}，译文 ${actual}），请核对结构。`);
    }
  }
  return warnings.slice(0, 8);
}

/**
 * 纯函数：Markdown 表达不了 / 会降级的块给出中文 warnings（副本是 Markdown 派生的）。
 * 这些不是错误：在线编辑时结构仍在原文档里，译文副本按 Markdown 能表达的部分生成。
 */
export function collectTranslateDowngradeWarnings(content: DocContent | null | undefined): string[] {
  const warnings = new Set<string>();
  walkBlocks(content?.blocks ?? [], (block) => {
    switch (block.type) {
      case "columns":
        warnings.add("分栏在 Markdown 中按栏分段，译文副本不再并排。");
        break;
      case "table": {
        const enhanced =
          (block.merges?.length ?? 0) > 0 ||
          (block.colWidths?.length ?? 0) > 0 ||
          Object.keys(block.cellStyles ?? {}).length > 0 ||
          block.headerColumn === true;
        if (enhanced) warnings.add("表格的合并单元格 / 列宽 / 底色在 Markdown 中降级为普通表格。");
        break;
      }
      case "file":
        warnings.add("附件块在 Markdown 中降级为链接。");
        break;
      case "embed":
        warnings.add("视频 / 网页内嵌在 Markdown 中降级为链接。");
        break;
      case "image":
        if (block.crop || block.mask || block.width !== undefined || block.align) {
          warnings.add("图片的裁剪 / 蒙版 / 宽度 / 对齐不会写入译文（Markdown 只保留图片地址与说明）。");
        }
        break;
      case "quote_container":
        warnings.add("引用容器在 Markdown 中降级为普通引用块（每行 `> ` 前缀），译文副本不再保留容器样式与多段落容器结构。");
        break;
      case "table_of_contents":
        warnings.add("目录块在译文中按译文标题重新生成，原目录显示设置不保留。");
        break;
      case "subpage_list":
        warnings.add("子页面列表块不会写入译文（Markdown 无此语义）。");
        break;
      default:
        break;
    }
  });
  return [...warnings];
}

/** 可注入的模型执行器（测试注入 fake runner，不触网）。 */
export type DocsTranslateRunner = DocsAiRunner;

/**
 * 测试 / 嵌入用：为某个 Store 注入翻译 runner。设置后 `runDocsTranslate` 不再解析
 * 模型配置、也不触网；生产路径不会设置它。传 `undefined` 清除。
 */
const injectedRunners = new WeakMap<Store, DocsTranslateRunner>();

export function setDocsTranslateRunner(store: Store, runner?: DocsTranslateRunner | null): void {
  if (runner) injectedRunners.set(store, runner);
  else injectedRunners.delete(store);
}

/** `runDocsTranslate` 入参（HTTP body / Agent 工具参数共用）。 */
export interface DocsTranslateInput {
  /** 目标语言 zh / en；缺省按正文是否含中文自动推断。 */
  target?: unknown;
  /** 可选译文标题；缺省用 AI 翻译标题或「原标题 + 语言后缀」。 */
  title?: unknown;
  /** 乐观并发：期望的原文 revision（过期返回 409，不创建副本）。 */
  expectedRevision?: unknown;
}

/** 译文副本的体量统计（Agent 工具 / 响应体用）。 */
export interface DocsTranslateStats {
  blocks: number;
  chars: number;
  words: number;
  /** 新文档 content JSON 的 UTF-8 字节数。 */
  bytes: number;
}

/** 整篇翻译成功载荷。 */
export interface DocsTranslatePayload {
  item: DocsItem;
  content: DocContent;
  warnings: string[];
  sourceDocId: string;
  translatedTitle: string;
  stats: DocsTranslateStats;
  model: string;
}

function failure(status: number, code: string, error: string): ServiceResult<DocsTranslatePayload> {
  return { ok: false, status, code, error };
}

/**
 * 执行整篇翻译并创建副本。
 *
 * @param store 读取 provider/model 配置与 API Key（也用于 runner 注入查找）
 * @param db 文档数据库
 * @param docId 原文文档 id
 * @param input target / title / expectedRevision
 * @param runner 可选执行器；不传时使用注入 runner 或已配置模型（真实网络）
 */
export async function runDocsTranslate(
  store: Store,
  db: OfficeDb,
  docId: string,
  input: DocsTranslateInput = {},
  runner?: DocsTranslateRunner,
): Promise<ServiceResult<DocsTranslatePayload>> {
  const id = cleanText(docId, 80);
  if (!id) return failure(400, "bad_request", "缺少文档 id");
  const view = getDoc(db, id);
  if (!view.ok) return { ok: false, status: view.status, code: view.code, error: view.error };

  const markdown = contentToMarkdown(view.content);
  // 空文档：只有空段落 / 空白时 contentToMarkdown 为空串。
  if (!markdown.trim()) return failure(400, "ai_empty", DOCS_TRANSLATE_EMPTY_MESSAGE);
  if (markdown.length > MAX_TRANSLATE_CHARS) {
    return failure(400, "ai_too_long", `${DOCS_TRANSLATE_TOO_LONG_MESSAGE}（当前 ${markdown.length} 字符）`);
  }

  const target = resolveTranslateTarget(input.target, markdown);
  const prompt = buildDocsTranslatePrompt({ title: view.item.title, markdown, target });
  let execute = runner ?? injectedRunners.get(store);
  if (!execute) {
    execute = await createDocsAiRunner(store, { timeoutMs: DOCS_TRANSLATE_TIMEOUT_MS });
    if (!execute) return failure(400, "ai_unavailable", DOCS_TRANSLATE_UNAVAILABLE_MESSAGE);
  }
  const model = cleanText(store.getSettings().model, 120) || "configured-model";
  let raw: string;
  try {
    raw = await execute({ ...prompt, temperature: DOCS_AI_TEMPERATURE });
  } catch (error) {
    if (error instanceof DocsAiTimeoutError) {
      return failure(502, "ai_timeout", DOCS_TRANSLATE_TIMEOUT_MESSAGE);
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure(502, "ai_failed", `AI 翻译失败：${message.slice(0, 160)}，请稍后重试。`);
  }

  const cleaned = cleanTranslatedMarkdown(raw);
  const split = splitMarkdownTitle(cleaned);
  const body = split.body.trim();
  if (!body) return failure(502, "ai_failed", DOCS_TRANSLATE_EMPTY_RESULT_MESSAGE);
  const blocks = markdownToBlocks(body);
  if (!blocks.length) return failure(502, "ai_failed", DOCS_TRANSLATE_EMPTY_RESULT_MESSAGE);

  const translatedTitle = resolveTranslatedTitle({
    explicitTitle: input.title,
    aiTitle: split.title,
    sourceTitle: view.item.title,
    target,
  });
  const warnings = [
    ...new Set([
      ...translationWarnings(markdown, cleaned),
      ...collectTranslateDowngradeWarnings(view.content),
      DOCS_TRANSLATE_COPY_LIMITATION,
    ]),
  ];
  const translatedAt = nowIso();
  const createInput: CreateDocInput = {
    title: translatedTitle,
    folderId: view.item.folderId,
    icon: view.item.icon,
    cover: view.item.cover,
    parentId: view.content.parentId,
    content: {
      schema: 1,
      blocks,
      ...(view.content.page ? { page: view.content.page } : {}),
      ...(view.content.pageSetup ? { pageSetup: view.content.pageSetup } : {}),
      meta: {
        translatedFrom: {
          sourceDocId: id,
          target,
          translatedAt,
        },
      },
    },
  };

  // 原文不写库：只在创建副本的事务里校验一次 expectedRevision（过期 409）。
  let created: ServiceResult<{ item: DocsItem; content: DocContent; warnings: string[]; revision: number }> | undefined;
  db.transaction(() => {
    assertExpectedRevision(db, "office_docs", id, parseExpectedRevision(input.expectedRevision));
    created = createDoc(db, createInput);
  });
  const result = created;
  if (!result) return failure(500, "internal_error", "创建译文副本失败，请稍后重试。");
  if (!result.ok) return result;

  const text = extractText(result.content);
  return {
    ok: true,
    item: result.item,
    content: result.content,
    warnings,
    sourceDocId: id,
    translatedTitle: result.item.title,
    stats: {
      blocks: blockCount(result.content),
      chars: text.length,
      words: countWords(text),
      bytes: Buffer.byteLength(JSON.stringify(result.content), "utf8"),
    },
    model,
  };
}
