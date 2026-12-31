import { XMLParser } from "fast-xml-parser";
import { runArxivSearch } from "./arxiv-search.js";
import { safeFetchText, stripHtml } from "../../net.js";
import type { SourceItem } from "../../types.js";
import type { PluginManifest } from "../types.js";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
});

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function xmlText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(xmlText).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof record["#text"] === "string") parts.push(record["#text"]);
    if (typeof record["#cdata"] === "string") parts.push(record["#cdata"]);
    for (const [key, nested] of Object.entries(record)) {
      if (key === "#text" || key === "#cdata" || key.startsWith("@_")) continue;
      const piece = xmlText(nested);
      if (piece) parts.push(piece);
    }
    return parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }
  return "";
}

function arxivIdFromUrl(url: string): string | undefined {
  return url.match(/\/abs\/([^/?#]+)/)?.[1];
}

function safeArxivUrl(raw: string): string {
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : "";
}

export function parseArxivFeed(xml: string): SourceItem[] {
  const parsed = parser.parse(xml) as any;
  return asArray(parsed?.feed?.entry)
    .map((entry: any): SourceItem | undefined => {
      const rawId = xmlText(entry?.id).trim();
      const externalId = arxivIdFromUrl(rawId) ?? rawId;
      const links = asArray(entry?.link);
      const alternate = links.find((link: any) => link?.["@_rel"] === "alternate");
      const link = safeArxivUrl(xmlText(alternate?.["@_href"])) || safeArxivUrl(rawId);
      if (!externalId || !link) return undefined;
      const title = stripHtml(xmlText(entry?.title)) || "Untitled paper";
      const summary = stripHtml(xmlText(entry?.summary));
      const published = xmlText(entry?.published).trim();
      return {
        externalId,
        title,
        url: link,
        abstract: summary || undefined,
        publishedAt: published || undefined,
      };
    })
    .filter((item): item is SourceItem => Boolean(item));
}

export async function fetchArxivItems(
  config: { query?: string; maxItems?: number },
  fetchText: (url: string) => Promise<{ text: string }> = safeFetchText,
): Promise<SourceItem[]> {
  const query = config.query?.trim() || "cat:cs.AI OR cat:cs.CL";
  const rawMax = Number(config.maxItems);
  const max = Number.isFinite(rawMax) && rawMax > 0 ? Math.max(1, Math.min(20, Math.floor(rawMax))) : 5;
  const url =
    "https://export.arxiv.org/api/query?" +
    new URLSearchParams({
      search_query: query,
      start: "0",
      max_results: String(max),
      sortBy: "submittedDate",
      sortOrder: "descending",
    }).toString();
  const { text } = await fetchText(url);
  return parseArxivFeed(text);
}

export async function testArxivConnection(
  fetchText: (url: string) => Promise<{ text: string }> = safeFetchText,
): Promise<{ ok: boolean; message: string; detail?: Record<string, unknown> }> {
  try {
    const items = await fetchArxivItems({ query: "cat:cs.AI", maxItems: 1 }, fetchText);
    return {
      ok: true,
      message: items.length
        ? `arXiv API 连接正常（示例论文：${items[0].title.slice(0, 60)}）`
        : "arXiv API 连接正常，当前查询返回 0 条结果。",
      detail: { sampleCount: items.length },
    };
  } catch (error) {
    return {
      ok: false,
      message: `arXiv API 连接失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * arXiv is a source plugin: it watches queries, and it owns the narrow prompt
 * fragment that only arXiv workers see. GitHub code search belongs to the
 * research plugin and has its own permissions.
 */
export const arxivPlugin: PluginManifest = {
  id: "arxiv",
  name: "arXiv",
  description: "按分类、关键词或作者监控 arXiv 新论文，支持代码检索等配套工具。",
  icon: "📄",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "盯住 AI 领域的新论文，不必每天自己刷。",
  fields: [],
  source: {
    types: ["arxiv"],
    label: "arXiv 查询",
    description: "一个 arXiv 查询就是一个来源实例：每个关注方向单独配置。",
    observe: "poll",
    sourceFields: [
      {
        key: "query",
        label: "查询表达式",
        type: "text",
        placeholder: "cat:cs.AI OR cat:cs.CL",
        hint: "使用 arXiv API 语法，例如 cat:cs.CL 或 all:agent memory。",
        default: "cat:cs.AI OR cat:cs.CL",
        required: true,
      },
      {
        key: "maxItems",
        label: "每轮最多条数",
        type: "number",
        default: 5,
        min: 1,
        max: 20,
      },
    ],
    fetch: ({ source }) => fetchArxivItems(source.config),
  },
  tools: [
    {
      name: "arxiv_search",
      keywords: "论文 文献 预印本 papers",
      execute: runArxivSearch,
      label: "搜索 arXiv",
      description:
        "多词主题请用英文短语限定标题或摘要，如 ti:\"machine learning\" OR abs:\"machine learning\"。逐项核对主题，禁止凑数。Search up to 20 papers. Combine fields with AND, e.g. all:agent AND submittedDate:[YYYYMMDD0000 TO YYYYMMDD2359]. Check published dates. Query one returned ID for its cached abstract. After 429 stop new searches.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search terms, e.g. 'agent memory'" },
          limit: { type: "number", description: "Max results, default 5" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  ],
  workerInstructions: [
    "这个任务处理的是 arXiv 来源的一条论文：先判断它是否真的符合用户的关注标准。",
    "需要确认有没有开源实现时用 github_search_code 或以 web_fetch 打开论文页；需要了解同一主题的其它工作时用 arxiv_search。",
  ].join("\n"),
  chatHint: "可以按分类/关键词检索 arXiv 论文。",
  test: () => testArxivConnection(),
};
