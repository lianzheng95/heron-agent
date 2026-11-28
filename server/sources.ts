import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import type { Source, SourceItem } from "./types.js";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  parseTagValue: false,
});

const FETCH_TIMEOUT_MS = 25_000;

export function stripHtml(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      "user-agent": "AlwaysOn/0.0.1 (+local research assistant)",
      accept: "application/atom+xml, application/rss+xml, application/xml, text/xml, */*",
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.text();
}

function arxivIdFromUrl(url: string): string | undefined {
  const match = url.match(/\/abs\/([^/?#]+)/);
  return match?.[1];
}

async function fetchArxiv(source: Source): Promise<SourceItem[]> {
  const query = source.config.query || "cat:cs.AI OR cat:cs.CL";
  const max = Math.max(1, Math.min(20, source.config.maxItems ?? 5));
  const url =
    "https://export.arxiv.org/api/query?" +
    new URLSearchParams({
      search_query: query,
      start: "0",
      max_results: String(max),
      sortBy: "submittedDate",
      sortOrder: "descending",
    }).toString();

  const xml = await fetchText(url);
  const parsed = parser.parse(xml) as any;
  const entries = asArray(parsed?.feed?.entry);

  return entries
    .map((entry: any): SourceItem | undefined => {
      const rawId = String(entry?.id ?? "");
      const externalId = arxivIdFromUrl(rawId) ?? String(entry?.id ?? "");
      const links = asArray(entry?.link);
      const alternate = links.find((link: any) => link?.["@_rel"] === "alternate");
      const link = alternate?.["@_href"] ?? rawId;
      const title = stripHtml(String(entry?.title ?? "Untitled paper"));
      const abstract = stripHtml(String(entry?.summary ?? ""));
      if (!externalId || !link) return undefined;
      return {
        externalId,
        title,
        url: String(link),
        abstract: abstract || undefined,
        publishedAt: entry?.published ? String(entry.published) : undefined,
      };
    })
    .filter((item): item is SourceItem => Boolean(item));
}

async function fetchRss(source: Source): Promise<SourceItem[]> {
  const url = source.config.url;
  if (!url) throw new Error("RSS source has no url");
  const xml = await fetchText(url);
  const parsed = parser.parse(xml) as any;
  const rawItems = asArray(parsed?.rss?.channel?.item ?? parsed?.feed?.entry);
  const max = Math.max(1, Math.min(20, source.config.maxItems ?? 4));

  return rawItems
    .slice(0, max)
    .map((item: any): SourceItem | undefined => {
      const link = String(item?.link?.["@_href"] ?? item?.link ?? item?.guid?.["#text"] ?? item?.guid ?? "");
      const title = stripHtml(String(item?.title?.["#text"] ?? item?.title ?? "Untitled"));
      const description = stripHtml(
        String(item?.["content:encoded"] ?? item?.description ?? item?.summary ?? item?.content ?? ""),
      );
      if (!link) return undefined;
      return {
        externalId: String(item?.guid?.["#text"] ?? item?.guid ?? link),
        title,
        url: link,
        abstract: description.slice(0, 4000) || undefined,
        publishedAt: item?.pubDate ? String(item.pubDate) : item?.published ? String(item.published) : undefined,
      };
    })
    .filter((item): item is SourceItem => Boolean(item));
}

function unescapeIcs(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function parseIcsDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const compact = value.trim();
  const utc = compact.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (utc) {
    return new Date(
      Date.UTC(Number(utc[1]), Number(utc[2]) - 1, Number(utc[3]), Number(utc[4]), Number(utc[5]), Number(utc[6])),
    ).toISOString();
  }
  const local = compact.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
  if (local) {
    return new Date(
      Number(local[1]),
      Number(local[2]) - 1,
      Number(local[3]),
      Number(local[4]),
      Number(local[5]),
      Number(local[6]),
    ).toISOString();
  }
  const dateOnly = compact.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])).toISOString();
  }
  const parsed = Date.parse(compact);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

/** Parse the subset of ICS used by calendar feeds; folded lines and VEVENT fields. */
export function parseIcs(source: Source, text: string): SourceItem[] {
  const unfolded = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").replace(/\r/g, "");
  const lines = unfolded.split("\n");
  const events: Record<string, string>[] = [];
  let current: Record<string, string> | undefined;

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      current = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (current) events.push(current);
      current = undefined;
      continue;
    }
    if (!current) continue;
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const name = line.slice(0, separator).split(";")[0]?.toUpperCase();
    if (!name) continue;
    current[name] = line.slice(separator + 1);
  }

  const max = Math.max(1, Math.min(50, source.config.maxItems ?? 10));
  return events.slice(0, max).map((event) => {
    const title = stripHtml(unescapeIcs(event.SUMMARY ?? "Calendar event"));
    const description = stripHtml(unescapeIcs(event.DESCRIPTION ?? ""));
    const location = unescapeIcs(event.LOCATION ?? "");
    const start = parseIcsDate(event.DTSTART);
    const externalId =
      event.UID?.trim() ||
      createHash("sha256")
        .update(`${source.id}:${event.DTSTART ?? ""}:${event.SUMMARY ?? ""}`)
        .digest("hex")
        .slice(0, 24);
    return {
      externalId,
      title,
      // Do not fall back to the feed URL: all events would share it and the
      // task dedupe would collapse the whole calendar to one item.
      url: event.URL?.trim() || "",
      abstract: [description, location ? `Location: ${location}` : ""].filter(Boolean).join("\n\n") || undefined,
      publishedAt: start,
    };
  });
}

async function fetchCalendar(source: Source): Promise<SourceItem[]> {
  if (!source.config.url) throw new Error("Calendar source has no url");
  return parseIcs(source, await fetchText(source.config.url));
}

export function demoItems(): SourceItem[] {
  return [
    {
      externalId: "demo-agentic-rag",
      title: "Agentic RAG: Iterative Retrieval with Self-Correction",
      url: "https://arxiv.org/abs/2611.00001",
      abstract:
        "We introduce an iterative retrieval loop with a verification step, allowing a model to decide when its evidence is sufficient. On five multi-hop QA datasets, the method improves average accuracy by 7.4 points with only 1.8 additional retrieval rounds.",
      publishedAt: new Date().toISOString(),
    },
    {
      externalId: "demo-agent-memory",
      title: "A Practical Guide to Agent Memory",
      url: "https://example.com/agent-memory",
      abstract:
        "A short engineering note on three kinds of agent memory: instructions, facts, and task progress. It argues that memory should only contain what cannot be looked up again.",
      publishedAt: new Date().toISOString(),
    },
    {
      externalId: "demo-small-agents",
      title: "Small Agents That Know When to Ask",
      url: "https://arxiv.org/abs/2611.00002",
      abstract:
        "We study when an autonomous agent should defer to a human. A calibrated uncertainty signal reduces unnecessary interruptions by 31% while keeping task success within 1% of a human-supervised baseline.",
      publishedAt: new Date().toISOString(),
    },
  ];
}

export async function fetchSourceItems(source: Source): Promise<SourceItem[]> {
  switch (source.type) {
    case "arxiv":
      return fetchArxiv(source);
    case "rss":
      return fetchRss(source);
    case "webhook":
    case "feishu":
    case "slack":
    case "email":
    case "wecom":
    case "dingtalk":
    case "ruliu":
      return [];
    case "calendar":
      return fetchCalendar(source);
    case "demo":
      return demoItems();
    default:
      throw new Error(`Unsupported source type: ${(source as Source).type}`);
  }
}
