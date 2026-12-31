/**
 * 学术前沿（OpenReview / PubMed）source plugin.
 *
 * Monitors cutting-edge research papers from OpenReview API v2 (ML/AI conferences)
 * and NCBI PubMed E-utilities (biomedical & life sciences), both working without
 * mandatory API keys (optional PubMed API key raises rate limits).
 */
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  finiteNum,
  normalizeBaseUrl,
  pluginRequestJson,
  safeIsoFromMs,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_OPENREVIEW_API_BASE = "https://api2.openreview.net";
export const DEFAULT_PUBMED_API_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";

export type ScholarProvider = "openreview" | "pubmed";

export interface ScholarFetchOptions {
  openreviewApiBase?: string;
  pubmedApiBase?: string;
  pubmedApiKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface OpenReviewPaper {
  id: string;
  forum: string;
  title: string;
  abstract: string;
  authors: string[];
  keywords: string[];
  venue: string;
  url: string;
  publishedAt?: string;
}

export interface PubMedArticle {
  pmid: string;
  title: string;
  authors: string[];
  journal: string;
  pubdate: string;
  doi: string;
  url: string;
  publishedAt?: string;
}

/** Unwrap OpenReview API v2 `{ value: ... }` field envelopes (falls back to plain v1 values). */
export function unwrapOpenReviewValue(field: unknown): unknown {
  const rec = asRecord(field);
  if (rec && "value" in rec) return rec.value;
  return field;
}

function unwrapString(field: unknown): string {
  const val = unwrapOpenReviewValue(field);
  return typeof val === "string" ? val.trim() : "";
}

function unwrapStringList(field: unknown): string[] {
  const val = unwrapOpenReviewValue(field);
  if (Array.isArray(val)) {
    return val.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
  }
  if (typeof val === "string" && val.trim()) {
    return val
      .split(/[,;]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function sanitizeSecretMessage(message: string, secret?: string): string {
  let out = message.replace(/api_key=[^&\s"']+/gi, "api_key=[REDACTED]");
  if (secret && secret.trim()) {
    out = out.split(secret.trim()).join("[REDACTED]");
  }
  return out;
}

function parseProvider(raw: unknown): ScholarProvider {
  return str(raw).toLowerCase() === "pubmed" ? "pubmed" : "openreview";
}

function resolvePubmedApiKey(config: Record<string, unknown>, explicit?: string): string {
  return str(explicit) || str(config.pubmedApiKey) || str(process.env.PUBMED_API_KEY);
}

/** Normalize OpenReview API v2 `/notes` or `/notes/search` JSON response. */
export function normalizeOpenReviewNotes(
  payload: unknown,
  options: { query?: string; venue?: string; limit?: number } = {},
): OpenReviewPaper[] {
  const root = asRecord(payload);
  const rawNotes = Array.isArray(root?.notes) ? root.notes : Array.isArray(payload) ? payload : [];
  const limit = clampInt(options.limit, 10, 1, 30);
  const query = str(options.query).toLowerCase();
  const venueFilter = str(options.venue).toLowerCase();

  const papers: OpenReviewPaper[] = [];
  const seen = new Set<string>();

  for (const entry of rawNotes) {
    const note = asRecord(entry);
    if (!note) continue;
    const id = str(note.id);
    const content = asRecord(note.content);
    if (!id || !content || seen.has(id)) continue;

    const title = unwrapString(content.title);
    if (!title) continue;

    const forum = str(note.forum) || id;
    const abstract = unwrapString(content.abstract).slice(0, 3_000);
    const authors = unwrapStringList(content.authors);
    const keywords = unwrapStringList(content.keywords);
    const invitations = Array.isArray(note.invitations)
      ? note.invitations.map((v) => str(v)).filter(Boolean)
      : str(note.invitation)
        ? [str(note.invitation)]
        : [];
    const venue = unwrapString(content.venue) || unwrapString(content.venueid) || invitations[0] || "";

    if (venueFilter) {
      const venueHaystack = `${venue}\n${invitations.join("\n")}`.toLowerCase();
      if (!venueHaystack.includes(venueFilter)) continue;
    }

    if (query) {
      const haystack = `${title}\n${abstract}\n${keywords.join(" ")}\n${authors.join(" ")}\n${venue}`.toLowerCase();
      if (!haystack.includes(query)) continue;
    }

    const ts = finiteNum(note.pdate) ?? finiteNum(note.cdate) ?? finiteNum(note.tcdate) ?? finiteNum(note.mdate);
    const publishedAt = safeIsoFromMs(ts);

    seen.add(id);
    papers.push({
      id,
      forum,
      title,
      abstract,
      authors,
      keywords,
      venue,
      url: `https://openreview.net/forum?id=${encodeURIComponent(forum)}`,
      publishedAt,
    });
    if (papers.length >= limit) break;
  }

  return papers;
}

/** Fetch papers from OpenReview API v2. */
export async function fetchOpenReviewPapers(
  params: { query?: string; venue?: string; limit?: number } = {},
  options: ScholarFetchOptions = {},
): Promise<OpenReviewPaper[]> {
  const query = str(params.query);
  const venue = str(params.venue);
  if (!query && !venue) {
    throw new PluginHttpError("查询 OpenReview 论文需要提供关键词 query 或会议 invitation/venue。");
  }
  const limit = clampInt(params.limit, 10, 1, 30);
  const base = normalizeBaseUrl(options.openreviewApiBase, DEFAULT_OPENREVIEW_API_BASE);
  const looksLikeInvitation = venue.includes("/-/");

  let endpoint: string;
  let localQueryFilter: string | undefined;
  let localVenueFilter: string | undefined;

  if (looksLikeInvitation) {
    const qs = new URLSearchParams({
      invitation: venue,
      limit: String(query ? Math.min(limit * 3, 50) : limit),
    });
    endpoint = `${base}/notes?${qs.toString()}`;
    localQueryFilter = query || undefined;
  } else if (query) {
    const qs = new URLSearchParams({
      term: query,
      limit: String(venue ? Math.min(limit * 3, 50) : limit),
    });
    endpoint = `${base}/notes/search?${qs.toString()}`;
    localVenueFilter = venue || undefined;
  } else {
    const qs = new URLSearchParams({
      term: venue,
      limit: String(limit),
    });
    endpoint = `${base}/notes/search?${qs.toString()}`;
  }

  const data = await pluginRequestJson<unknown>(endpoint, {
    providerLabel: "OpenReview",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  return normalizeOpenReviewNotes(data, {
    query: localQueryFilter,
    venue: localVenueFilter,
    limit,
  });
}

function parsePubMedDate(raw: string): string | undefined {
  const cleaned = raw.trim();
  if (!cleaned) return undefined;
  const direct = Date.parse(cleaned);
  if (Number.isFinite(direct)) return new Date(direct).toISOString();
  const ym = /^(\d{4})\s+([A-Za-z]{3})(?:\s+(\d{1,2}))?/.exec(cleaned);
  if (ym) {
    const fallback = Date.parse(`${ym[2]} ${ym[3] ?? "1"}, ${ym[1]} UTC`);
    if (Number.isFinite(fallback)) return new Date(fallback).toISOString();
  }
  const yearOnly = /^(\d{4})\b/.exec(cleaned);
  if (yearOnly) {
    return `${yearOnly[1]}-01-01T00:00:00.000Z`;
  }
  return undefined;
}

/** Normalize NCBI PubMed `esummary.fcgi` JSON payload for a list of PMIDs. */
export function normalizePubMedSummaries(
  summaryPayload: unknown,
  pmids: string[],
  limit = 10,
): PubMedArticle[] {
  const root = asRecord(summaryPayload);
  const result = asRecord(root?.result);
  if (!result) return [];

  const cap = clampInt(limit, 10, 1, 30);
  const orderedIds = pmids.length
    ? pmids
    : Array.isArray(result.uids)
      ? result.uids.map((id) => str(id)).filter(Boolean)
      : [];

  const articles: PubMedArticle[] = [];
  const seen = new Set<string>();

  for (const rawId of orderedIds) {
    const pmid = rawId.trim();
    if (!/^\d+$/.test(pmid) || seen.has(pmid)) continue;
    const item = asRecord(result[pmid]);
    if (!item) continue;

    const title = str(item.title).replace(/\.$/, "");
    if (!title) continue;

    const rawAuthors = Array.isArray(item.authors) ? item.authors : [];
    const authors = rawAuthors
      .map((entry) => str(asRecord(entry)?.name))
      .filter(Boolean);

    const journal = str(item.fulljournalname) || str(item.source);
    const pubdate = str(item.pubdate) || str(item.epubdate) || str(item.sortpubdate);
    const articleIds = Array.isArray(item.articleids) ? item.articleids : [];
    const doiEntry = articleIds.map(asRecord).find((a) => str(a?.idtype).toLowerCase() === "doi");
    const doi = str(doiEntry?.value) || str(item.elocationid);

    seen.add(pmid);
    articles.push({
      pmid,
      title,
      authors,
      journal,
      pubdate,
      doi,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      publishedAt: parsePubMedDate(pubdate),
    });
    if (articles.length >= cap) break;
  }

  return articles;
}

/** Search PubMed via NCBI E-utilities (`esearch.fcgi` + `esummary.fcgi`). */
export async function searchPubMedArticles(
  query: string,
  params: { limit?: number } = {},
  options: ScholarFetchOptions = {},
): Promise<PubMedArticle[]> {
  const term = str(query);
  if (!term) {
    throw new PluginHttpError("检索 PubMed 文献需要提供关键词 query。");
  }
  const limit = clampInt(params.limit, 10, 1, 30);
  const base = normalizeBaseUrl(options.pubmedApiBase, DEFAULT_PUBMED_API_BASE);
  const apiKey = str(options.pubmedApiKey);

  const searchParams = new URLSearchParams({
    db: "pubmed",
    retmode: "json",
    // URLSearchParams encodes the space as '+'. A literal '+' becomes %2B.
    sort: "pub date",
    retmax: String(limit),
    term,
  });
  if (apiKey) searchParams.set("api_key", apiKey);

  try {
    const searchData = await pluginRequestJson<unknown>(`${base}/esearch.fcgi?${searchParams.toString()}`, {
      providerLabel: "PubMed",
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
    });

    const esearch = asRecord(asRecord(searchData)?.esearchresult);
    const idList = Array.isArray(esearch?.idlist)
      ? esearch.idlist.map((id) => str(id)).filter((id) => /^\d+$/.test(id))
      : [];
    if (!idList.length) return [];

    const summaryParams = new URLSearchParams({
      db: "pubmed",
      retmode: "json",
      id: idList.slice(0, limit).join(","),
    });
    if (apiKey) summaryParams.set("api_key", apiKey);

    const summaryData = await pluginRequestJson<unknown>(`${base}/esummary.fcgi?${summaryParams.toString()}`, {
      providerLabel: "PubMed",
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
    });

    return normalizePubMedSummaries(summaryData, idList, limit);
  } catch (error) {
    if (error instanceof PluginHttpError) {
      throw new PluginHttpError(
        sanitizeSecretMessage(error.message, apiKey),
        error.status,
        error.bodySnippet ? sanitizeSecretMessage(error.bodySnippet, apiKey) : undefined,
      );
    }
    throw new PluginHttpError(sanitizeSecretMessage(error instanceof Error ? error.message : String(error), apiKey));
  }
}

export async function fetchScholarFeedsSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown> = {},
  options: ScholarFetchOptions = {},
): Promise<SourceItem[]> {
  const provider = parseProvider(source.config.provider);
  const query = str(source.config.query);
  const venue = str(source.config.venue);
  const maxItems = clampInt(source.config.maxItems, 10, 1, 30);

  if (provider === "pubmed") {
    if (!query) {
      throw new PluginHttpError("PubMed 来源缺少检索关键词 query。");
    }
    const articles = await searchPubMedArticles(
      query,
      { limit: maxItems },
      {
        ...options,
        pubmedApiBase: options.pubmedApiBase ?? normalizeBaseUrl(pluginConfig.pubmedApiBase, DEFAULT_PUBMED_API_BASE),
        pubmedApiKey: options.pubmedApiKey ?? resolvePubmedApiKey(pluginConfig),
      },
    );
    return articles.map((article) => {
      const meta = [
        article.journal ? `期刊: ${article.journal}` : "",
        article.pubdate ? `日期: ${article.pubdate}` : "",
        article.authors.length ? `作者: ${article.authors.slice(0, 5).join(", ")}` : "",
        article.doi ? `DOI: ${article.doi}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        externalId: `scholar:pubmed:${article.pmid}`,
        title: `[PubMed] ${article.title}`.slice(0, 200),
        url: article.url,
        abstract: meta || undefined,
        publishedAt: article.publishedAt,
      };
    });
  }

  if (!query && !venue) {
    throw new PluginHttpError("OpenReview 来源缺少检索关键词 query 或会议 venue。");
  }
  const papers = await fetchOpenReviewPapers(
    { query: query || undefined, venue: venue || undefined, limit: maxItems },
    {
      ...options,
      openreviewApiBase:
        options.openreviewApiBase ?? normalizeBaseUrl(pluginConfig.openreviewApiBase, DEFAULT_OPENREVIEW_API_BASE),
    },
  );

  return papers.map((paper) => {
    const meta = [
      paper.venue ? `会议/Venue: ${paper.venue}` : "",
      paper.authors.length ? `作者: ${paper.authors.slice(0, 5).join(", ")}` : "",
      paper.keywords.length ? `关键词: ${paper.keywords.slice(0, 6).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      externalId: `scholar:openreview:${paper.id}`,
      title: `[OpenReview] ${paper.title}`.slice(0, 200),
      url: paper.url,
      abstract: [meta, paper.abstract].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
      publishedAt: paper.publishedAt,
    };
  });
}

export async function testScholarFeedsConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: ScholarFetchOptions = {},
): Promise<PluginTestResult> {
  const scholarSource = context.store.listSources().find((s) => s.type === "scholar_feeds");
  const provider = scholarSource ? parseProvider(scholarSource.config.provider) : "openreview";
  const openreviewApiBase = normalizeBaseUrl(context.config.openreviewApiBase, DEFAULT_OPENREVIEW_API_BASE);
  const pubmedApiBase = normalizeBaseUrl(context.config.pubmedApiBase, DEFAULT_PUBMED_API_BASE);
  const pubmedApiKey = resolvePubmedApiKey(context.config, options.pubmedApiKey);

  try {
    if (provider === "pubmed") {
      const term = str(scholarSource?.config.query) || "machine learning";
      const articles = await searchPubMedArticles(
        term,
        { limit: 1 },
        { ...options, pubmedApiBase, pubmedApiKey },
      );
      return {
        ok: true,
        message: articles.length
          ? `PubMed 接口连接正常，最新匹配文献：${articles[0].title.slice(0, 60)}`
          : "PubMed 接口连接正常（当前检索词暂无新结果）。",
        detail: { provider: "pubmed", count: articles.length },
      };
    }

    const query = str(scholarSource?.config.query) || "LLM";
    const venue = str(scholarSource?.config.venue) || undefined;
    const papers = await fetchOpenReviewPapers(
      { query, venue, limit: 1 },
      { ...options, openreviewApiBase },
    );
    return {
      ok: true,
      message: papers.length
        ? `OpenReview API v2 连接正常，示例论文：${papers[0].title.slice(0, 60)}`
        : "OpenReview API v2 连接正常（当前检索条件暂无匹配论文）。",
      detail: { provider: "openreview", count: papers.length },
    };
  } catch (error) {
    return {
      ok: false,
      message: sanitizeSecretMessage(error instanceof Error ? error.message : String(error), pubmedApiKey),
    };
  }
}

function formatOpenReviewLine(paper: OpenReviewPaper): string {
  const meta = [
    paper.venue,
    paper.authors.length ? paper.authors.slice(0, 4).join(", ") : "",
    paper.publishedAt ? paper.publishedAt.slice(0, 10) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const snippet = paper.abstract ? `  ${paper.abstract.replace(/\s+/g, " ").slice(0, 220)}` : "";
  return [`- ${paper.title}${meta ? ` [${meta}]` : ""}`, `  ${paper.url}`, snippet].filter(Boolean).join("\n");
}

function formatPubMedLine(article: PubMedArticle): string {
  const meta = [
    article.journal,
    article.pubdate,
    article.authors.length ? article.authors.slice(0, 4).join(", ") : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return [`- ${article.title}${meta ? ` [${meta}]` : ""}`, `  ${article.url}`].join("\n");
}

export const scholarFeedsPlugin: PluginManifest = {
  id: "scholar_feeds",
  name: "学术前沿（OpenReview / PubMed）",
  description:
    "追踪 OpenReview（ICLR / NeurIPS / ICML 等顶会投稿与录用论文）与 NCBI PubMed 生物医学文献前沿，免必填 Key 即可使用。",
  icon: "🎓",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "覆盖 AI 顶会（OpenReview）与生物医学（PubMed）最新论文动态，补齐 arXiv 之外的核心学术来源。",
  setupHint: "免 Key 直接可用；如需高频检索 PubMed，可在设置中填入可选的 NCBI API Key 提升限额。",
  fields: [
    {
      key: "openreviewApiBase",
      label: "OpenReview API 地址（可选）",
      type: "url",
      default: DEFAULT_OPENREVIEW_API_BASE,
      placeholder: DEFAULT_OPENREVIEW_API_BASE,
      hint: "默认 https://api2.openreview.net（API v2）。",
    },
    {
      key: "pubmedApiBase",
      label: "PubMed E-utilities 地址（可选）",
      type: "url",
      default: DEFAULT_PUBMED_API_BASE,
      placeholder: DEFAULT_PUBMED_API_BASE,
      hint: "默认 https://eutils.ncbi.nlm.nih.gov/entrez/eutils。",
    },
    {
      key: "pubmedApiKey",
      label: "PubMed API Key（可选）",
      type: "password",
      secret: true,
      placeholder: "留空即可使用公共配额",
      hint: "可选 NCBI API Key（也可通过环境变量 PUBMED_API_KEY 注入），填写后可提高 PubMed 请求速率上限。",
    },
  ],
  source: {
    types: ["scholar_feeds"],
    label: "OpenReview / PubMed 学术订阅",
    description: "按关键词或会议持续轮询 OpenReview 或 PubMed 最新论文。",
    observe: "poll",
    sourceFields: [
      {
        key: "provider",
        label: "学术平台",
        type: "select",
        default: "openreview",
        options: [
          { value: "openreview", label: "OpenReview（AI / 计算机顶会）" },
          { value: "pubmed", label: "PubMed（生物医学文献）" },
        ],
      },
      {
        key: "query",
        label: "检索关键词 / 主题",
        type: "text",
        required: true,
        placeholder: "agent memory 或 CRISPR therapy",
        hint: "OpenReview 论文主题词或 PubMed 检索式。",
      },
      {
        key: "venue",
        label: "OpenReview 会议 / Invitation（可选）",
        type: "text",
        placeholder: "ICLR.cc/2026/Conference/-/Submission 或 ICLR 2026",
        hint: "仅 OpenReview 生效：可填会议名或完整 invitation。",
      },
      {
        key: "maxItems",
        label: "单次最多抓取篇数",
        type: "number",
        default: 10,
        min: 1,
        max: 30,
      },
    ],
    fetch: ({ source, config }) => fetchScholarFeedsSourceItems(source, config),
  },
  tools: [
    {
      name: "openreview_papers",
      label: "检索 OpenReview 论文",
      description: "Search or list papers from OpenReview API v2 by topic keyword and/or venue/invitation.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Topic keyword or phrase to search" },
          venue: { type: "string", description: "Optional OpenReview venue name or invitation (e.g. ICLR.cc/2026/Conference/-/Submission)" },
          limit: { type: "number", description: "Max papers to return (1-30, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const query = str(args.query);
        const venue = str(args.venue);
        if (!query && !venue) return toolFail("请至少提供 query 或 venue 参数之一。");
        try {
          const papers = await fetchOpenReviewPapers(
            { query: query || undefined, venue: venue || undefined, limit: clampInt(args.limit, 10, 1, 30) },
            { openreviewApiBase: normalizeBaseUrl(context.config.openreviewApiBase, DEFAULT_OPENREVIEW_API_BASE) },
          );
          if (!papers.length) return toolOk("OpenReview 暂无匹配的论文。");
          return toolOk(`OpenReview 返回 ${papers.length} 篇论文：\n${papers.map(formatOpenReviewLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "pubmed_search",
      label: "检索 PubMed 文献",
      description: "Search NCBI PubMed citations (esearch + esummary). Fetch extra candidates, screen titles for requested concepts, and refine the query when needed. Missing title details cannot establish what a study did or did not measure.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "PubMed search term or boolean query" },
          limit: { type: "number", description: "Max articles to return (1-30, default 10)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const query = str(args.query);
        if (!query) return toolFail("请提供 PubMed 检索词 query。");
        const apiKey = resolvePubmedApiKey(context.config);
        try {
          const articles = await searchPubMedArticles(
            query,
            { limit: clampInt(args.limit, 10, 1, 30) },
            {
              pubmedApiBase: normalizeBaseUrl(context.config.pubmedApiBase, DEFAULT_PUBMED_API_BASE),
              pubmedApiKey: apiKey,
            },
          );
          if (!articles.length) return toolOk(`PubMed 未找到与「${query}」相关的文献。`);
          context.onObservation?.({kind:"membership",scope:"PubMed/pubdate/"+query,
            items:articles.map(a=>({key:a.pmid,value:a.journal,stamp:a.pubdate}))});
          return toolOk(`PubMed 返回 ${articles.length} 篇文献（请求按发表日期排序，保留检索结果顺序。未提供收录日期。仅题录，命中检索式不证明研究指标或结论，按标题筛选并明确范围）：\n${articles.map(formatPubMedLine).join("\n")}`);
        } catch (error) {
          return toolFail(sanitizeSecretMessage(error instanceof Error ? error.message : String(error), apiKey));
        }
      },
    },
  ],
  workerInstructions:
    "【学术前沿（OpenReview / PubMed）插件】\n" +
    "- 提炼论文的研究问题、方法亮点、实验结论与会议/期刊来源，避免夸大尚未同行评审的投稿结论。\n" +
    "- 可使用 openreview_papers 和 pubmed_search 补充检索相关文献；引用的结论必须来自返回摘要或元数据。",
  chatHint: "可检索并订阅 OpenReview（AI 顶会）和 PubMed（生物医学）最新学术论文。",
  test: (context) => testScholarFeedsConnection(context),
};
