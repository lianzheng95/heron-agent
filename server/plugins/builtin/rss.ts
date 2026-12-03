import { XMLParser } from "fast-xml-parser";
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

function extractXmlText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map(extractXmlText).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const parts: string[] = [];
    if (obj["#text"] !== undefined) parts.push(extractXmlText(obj["#text"]));
    if (obj["#cdata"] !== undefined) parts.push(extractXmlText(obj["#cdata"]));
    for (const [key, nested] of Object.entries(obj)) {
      if (key === "#text" || key === "#cdata" || key.startsWith("@_")) continue;
      const piece = extractXmlText(nested);
      if (piece) parts.push(piece);
    }
    return parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }
  return "";
}

function extractRssLink(item: any): string {
  const links = asArray(item?.link);
  const preferred =
    links.find((entry: any) => typeof entry === "object" && entry !== null && (!entry["@_rel"] || entry["@_rel"] === "alternate") && typeof entry["@_href"] === "string") ??
    links.find((entry: any) => typeof entry === "object" && entry !== null && typeof entry["@_href"] === "string") ??
    links.find((entry: any) => typeof entry === "string" && entry.trim());
  if (typeof preferred === "string") return preferred.trim();
  if (preferred && typeof preferred === "object" && typeof preferred["@_href"] === "string") {
    return preferred["@_href"].trim();
  }
  return extractXmlText(item?.guid).trim();
}

export function parseRssItems(text: string, maxItems = 4): SourceItem[] {
  const parsed = parser.parse(text) as any;
  const rawItems = asArray(parsed?.rss?.channel?.item ?? parsed?.feed?.entry ?? parsed?.["rdf:RDF"]?.item);
  const max = Number.isFinite(maxItems) ? Math.max(1, Math.min(20, Math.floor(maxItems))) : 4;
  return rawItems
    .slice(0, max)
    .map((item: any): SourceItem | undefined => {
      const link = extractRssLink(item);
      const safeUrl = /^https?:\/\//i.test(link) ? link : "";
      const title = stripHtml(extractXmlText(item?.title) || "Untitled");
      const description = stripHtml(
        extractXmlText(item?.["content:encoded"]) ||
          extractXmlText(item?.description) ||
          extractXmlText(item?.summary) ||
          extractXmlText(item?.content),
      );
      const guid = extractXmlText(item?.guid).trim() || extractXmlText(item?.id).trim();
      if (!safeUrl && !guid) return undefined;
      const published = extractXmlText(item?.pubDate) || extractXmlText(item?.published) || extractXmlText(item?.updated);
      return {
        externalId: guid || safeUrl,
        title,
        url: safeUrl,
        abstract: description.slice(0, 4000) || undefined,
        publishedAt: published || undefined,
      };
    })
    .filter((item): item is SourceItem => Boolean(item));
}

export async function fetchRssItems(config: { url?: string; maxItems?: number }): Promise<SourceItem[]> {
  if (!config.url) throw new Error("RSS source has no url");
  const { text } = await safeFetchText(config.url);
  return parseRssItems(text, config.maxItems ?? 4);
}

export const rssPlugin: PluginManifest = {
  id: "rss",
  name: "RSS / Atom",
  description: "订阅任意公开 RSS/Atom 信息源：博客、新闻、播客、更新日志。",
  icon: "📡",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "把你常看的站点变成一条统一的信息流。",
  fields: [],
  source: {
    types: ["rss"],
    label: "RSS / Atom",
    description: "每个博客或站点通常就是一个 RSS 来源实例。",
    observe: "poll",
    sourceFields: [
      {
        key: "url",
        label: "Feed URL",
        type: "url",
        placeholder: "https://example.com/feed.xml",
        required: true,
      },
      { key: "maxItems", label: "每轮最多条数", type: "number", default: 4, min: 1, max: 20 },
    ],
    fetch: ({ source }) => fetchRssItems(source.config),
  },
  tools: [],
  workerInstructions:
    "这个任务处理的是 RSS/Atom 订阅里的一条内容：按用户的判断标准决定取舍，需要原文细节时用 web_fetch 打开链接，不要复述摘要。",
  chatHint: "可以按 RSS 地址订阅任何站点。",
};
