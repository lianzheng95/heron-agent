/**
 * Steam 游戏与特惠 source plugin.
 *
 * Keyless Store API (price & discount tracking) and ISteamNews API (patch notes
 * & announcements).
 */
import type { SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  PluginHttpError,
  asRecord,
  clampInt,
  finiteNum,
  normalizeBaseUrl,
  pluginRequestJson,
  safeHttpUrl,
  safeIsoFromSec,
  str,
  stripHtmlTags,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_STEAM_STORE_BASE = "https://store.steampowered.com";
export const DEFAULT_STEAM_WEB_BASE = "https://api.steampowered.com";
export const DEFAULT_STEAM_COUNTRY = "cn";
const PROBE_APP_ID = 730; // Counter-Strike 2

export interface SteamFetchOptions {
  storeApiBase?: string;
  webApiBase?: string;
  countryCode?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface SteamAppDetails {
  appId: number;
  name: string;
  isFree: boolean;
  currency: string;
  /** Initial price in smallest currency unit (e.g. cents/fen). */
  initialPrice: number;
  /** Current final price in smallest currency unit. */
  finalPrice: number;
  discountPercent: number;
  initialFormatted: string;
  finalFormatted: string;
  developers?: string[];
  publishers?: string[];
  genres?: string[];
  shortDescription: string;
  releaseDate: string;
  url: string;
}

export interface SteamNewsItem {
  gid: string;
  appId: number;
  title: string;
  url: string;
  author: string;
  feedLabel: string;
  contents: string;
  publishedAt?: string;
}

function normalizeCountryCode(raw: unknown): string {
  const code = str(raw).toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : DEFAULT_STEAM_COUNTRY;
}

/**
 * Parse a Steam App ID from a numeric value (`1245620`) or Store URL
 * (`https://store.steampowered.com/app/1245620/ELDEN_RING/`).
 */
export function parseSteamAppId(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    if (Number.isInteger(raw) && raw > 0 && raw <= 999_999_999) return raw;
    return undefined;
  }
  const text = str(raw);
  if (!text) return undefined;
  if (/^\d{1,9}$/.test(text)) {
    const id = Number(text);
    return id > 0 ? id : undefined;
  }
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const match = /^\/app\/(\d{1,9})(?:\/|$)/.exec(url.pathname);
      if (match) {
        const id = Number(match[1]);
        return id > 0 ? id : undefined;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Strip Steam BBCode and HTML tags from news contents. */
export function cleanSteamContents(raw: string): string {
  const noBb = String(raw ?? "")
    .replace(/\[img\][\s\S]*?\[\/img\]/gi, " ")
    .replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, "$2 ($1)")
    .replace(/\[\/?(?:b|i|u|h[1-6]|list|\*|quote|code|spoiler|strike|table|tr|td|th|url|noparse|previewyoutube|dynamiclink)[^\]]*\]/gi, " ")
    .replace(/\{STEAM_CLAN_IMAGE\}[^\s]*/gi, "");
  return stripHtmlTags(noBb);
}

/** Normalize Steam Store `/api/appdetails` JSON response for a given appId. */
export function normalizeSteamAppDetails(payload: unknown, appId: number): SteamAppDetails {
  const root = asRecord(payload);
  const entry = asRecord(root?.[String(appId)]);
  if (!entry || entry.success !== true) {
    throw new PluginHttpError(`Steam 商店未找到 AppID ${appId}（或该游戏在当前区域不可见）。`, 404);
  }
  const data = asRecord(entry.data);
  if (!data) {
    throw new PluginHttpError(`Steam 商店返回的 AppID ${appId} 数据不完整。`);
  }

  const name = str(data.name) || `App ${appId}`;
  const isFree = Boolean(data.is_free);
  const price = asRecord(data.price_overview);
  const currency = str(price?.currency) || (isFree ? "FREE" : "");
  const initialPrice = Math.max(0, Math.floor(finiteNum(price?.initial) ?? 0));
  const finalPrice = Math.max(0, Math.floor(finiteNum(price?.final) ?? 0));
  const discountPercent = clampInt(price?.discount_percent, 0, 0, 100);
  const initialFormatted = str(price?.initial_formatted) || (isFree ? "免费" : "");
  const finalFormatted = str(price?.final_formatted) || (isFree ? "免费游玩" : "暂无报价");
  const release = asRecord(data.release_date);
  const labels = (raw: unknown, objects=false) => Array.isArray(raw)
    ? [...new Set(raw.slice(0,12).map(v=>objects?asRecord(v)?.description:v).filter((v):v is string=>typeof v==='string').map(v=>stripHtmlTags(v).replace(/\s+/g,' ').trim().slice(0,96)).filter(Boolean))] : [];
  const developers=labels(data.developers),publishers=labels(data.publishers),genres=labels(data.genres,true);

  return {
    appId,
    name,
    isFree,
    currency,
    initialPrice,
    finalPrice,
    discountPercent,
    initialFormatted,
    finalFormatted,
    ...(developers.length?{developers}:{}),
    ...(publishers.length?{publishers}:{}),
    ...(genres.length?{genres}:{}),
    shortDescription: stripHtmlTags(str(data.short_description)).slice(0, 600),
    releaseDate: str(release?.date),
    url: `https://store.steampowered.com/app/${appId}/`,
  };
}

/** Normalize Steam `ISteamNews/GetNewsForApp/v2` response. */
export function normalizeSteamNews(payload: unknown, appId: number, limit = 10): SteamNewsItem[] {
  const root = asRecord(payload);
  const appnews = asRecord(root?.appnews);
  const rawItems = Array.isArray(appnews?.newsitems) ? appnews.newsitems : [];
  const cap = clampInt(limit, 10, 1, 30);

  const items: SteamNewsItem[] = [];
  const seen = new Set<string>();
  const fallbackUrl = `https://store.steampowered.com/news/app/${appId}`;

  for (const raw of rawItems) {
    const item = asRecord(raw);
    if (!item) continue;
    const gid = str(item.gid);
    const title = str(item.title);
    if (!gid || !title || seen.has(gid)) continue;

    const unixSec = finiteNum(item.date);
    const publishedAt = safeIsoFromSec(unixSec);

    seen.add(gid);
    items.push({
      gid,
      appId,
      title,
      url: safeHttpUrl(item.url, fallbackUrl),
      author: str(item.author),
      feedLabel: str(item.feedlabel),
      contents: cleanSteamContents(str(item.contents)).slice(0, 2_500),
      publishedAt,
    });
    if (items.length >= cap) break;
  }

  return items;
}

export async function fetchSteamAppDetails(
  rawAppId: unknown,
  params: { countryCode?: string } = {},
  options: SteamFetchOptions = {},
): Promise<SteamAppDetails> {
  const appId = parseSteamAppId(rawAppId);
  if (!appId) {
    throw new PluginHttpError("Steam AppID 无效：请填写数字 AppID（如 1245620）或 Steam 商店链接。");
  }
  const cc = normalizeCountryCode(params.countryCode ?? options.countryCode);
  const base = normalizeBaseUrl(options.storeApiBase, DEFAULT_STEAM_STORE_BASE);
  const url = `${base}/api/appdetails?appids=${appId}&cc=${encodeURIComponent(cc)}&l=schinese`;

  const data = await pluginRequestJson<unknown>(url, {
    providerLabel: "Steam Store",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  return normalizeSteamAppDetails(data, appId);
}

export async function fetchSteamNews(
  rawAppId: unknown,
  params: { limit?: number } = {},
  options: SteamFetchOptions = {},
): Promise<SteamNewsItem[]> {
  const appId = parseSteamAppId(rawAppId);
  if (!appId) {
    throw new PluginHttpError("Steam AppID 无效：请填写数字 AppID（如 1245620）或 Steam 商店链接。");
  }
  const limit = clampInt(params.limit, 10, 1, 30);
  const base = normalizeBaseUrl(options.webApiBase, DEFAULT_STEAM_WEB_BASE);
  const qs = new URLSearchParams({
    appid: String(appId),
    count: String(limit),
    maxlength: "800",
    format: "json",
  });

  const data = await pluginRequestJson<unknown>(`${base}/ISteamNews/GetNewsForApp/v2/?${qs.toString()}`, {
    providerLabel: "Steam News",
    timeoutMs: options.timeoutMs,
    maxRetries: options.maxRetries,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  return normalizeSteamNews(data, appId, limit);
}

export async function fetchSteamSourceItems(
  source: { config: Record<string, unknown> },
  pluginConfig: Record<string, unknown> = {},
  options: SteamFetchOptions = {},
): Promise<SourceItem[]> {
  const rawAppId = source.config.appId;
  const appId = parseSteamAppId(rawAppId);
  if (!appId) {
    throw new PluginHttpError("Steam 来源缺少有效的 appId（数字 ID 或商店链接）。");
  }

  const watch = str(source.config.watch).toLowerCase() === "news" ? "news" : "discount";
  const storeApiBase = options.storeApiBase ?? normalizeBaseUrl(pluginConfig.storeApiBase, DEFAULT_STEAM_STORE_BASE);
  const webApiBase = options.webApiBase ?? normalizeBaseUrl(pluginConfig.webApiBase, DEFAULT_STEAM_WEB_BASE);
  const countryCode = normalizeCountryCode(options.countryCode ?? pluginConfig.countryCode);

  if (watch === "news") {
    const maxItems = clampInt(source.config.maxItems, 10, 1, 30);
    const items = await fetchSteamNews(
      appId,
      { limit: maxItems },
      { ...options, webApiBase },
    );
    return items.map((item) => {
      const meta = [
        item.feedLabel ? `来源: ${item.feedLabel}` : "",
        item.author ? `作者: ${item.author}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        externalId: `steam:news:${appId}:${item.gid}`,
        title: `[Steam 公告] ${item.title}`.slice(0, 200),
        url: item.url,
        abstract: [meta, item.contents].filter(Boolean).join("\n\n").slice(0, 3_500) || undefined,
        publishedAt: item.publishedAt,
      };
    });
  }

  // Discount watch mode
  const minDiscountPct = clampInt(source.config.minDiscountPct, 20, 0, 100);
  const alertOnly = source.config.alertOnly === undefined ? true : Boolean(source.config.alertOnly);
  const details = await fetchSteamAppDetails(
    appId,
    { countryCode },
    { ...options, storeApiBase },
  );

  if (alertOnly && details.discountPercent < minDiscountPct) {
    return [];
  }

  const priceKey = details.isFree ? 0 : details.finalPrice;
  const discountLabel = details.discountPercent > 0 ? `-${details.discountPercent}%` : "原价";
  const priceLine = details.isFree
    ? "免费游玩"
    : details.discountPercent > 0 && details.initialFormatted
      ? `${details.finalFormatted}（原价 ${details.initialFormatted}，${discountLabel}）`
      : details.finalFormatted;

  const lines = [
    `游戏：${details.name} (AppID: ${details.appId})`,
    `价格：${priceLine}`,
    details.releaseDate ? `发售日期：${details.releaseDate}` : "",
    details.shortDescription ? `简介：${details.shortDescription}` : "",
  ].filter(Boolean);

  return [
    {
      externalId: `steam:deal:${details.appId}:${details.discountPercent}:${priceKey}`,
      title:
        details.discountPercent > 0
          ? `[Steam 特惠 ${discountLabel}] ${details.name} · ${details.finalFormatted}`.slice(0, 200)
          : `[Steam 价格] ${details.name} · ${details.finalFormatted}`.slice(0, 200),
      url: details.url,
      abstract: lines.join("\n"),
      publishedAt: new Date().toISOString(),
    },
  ];
}

function firstSteamSourceAppId(context: Pick<PluginToolContext, "store">): number | undefined {
  for (const source of context.store.listSources()) {
    if (source.type !== "steam") continue;
    const parsed = parseSteamAppId(source.config.appId);
    if (parsed) return parsed;
  }
  return undefined;
}

export async function testSteamConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: SteamFetchOptions = {},
): Promise<PluginTestResult> {
  const probeAppId = firstSteamSourceAppId(context) ?? PROBE_APP_ID;
  const storeApiBase = normalizeBaseUrl(context.config.storeApiBase, DEFAULT_STEAM_STORE_BASE);
  const countryCode = normalizeCountryCode(context.config.countryCode);

  try {
    const details = await fetchSteamAppDetails(
      probeAppId,
      { countryCode },
      { ...options, storeApiBase },
    );
    return {
      ok: true,
      message: `Steam Store API 连接正常：${details.name}（${details.finalFormatted}${details.discountPercent > 0 ? `，-${details.discountPercent}%` : ""}）。`,
      detail: {
        appId: details.appId,
        name: details.name,
        discountPercent: details.discountPercent,
        countryCode,
      },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function formatSteamDetailsText(details: SteamAppDetails): string {
  const priceLine = details.isFree
    ? "免费游玩"
    : details.discountPercent > 0 && details.initialFormatted
      ? `${details.finalFormatted}（原价 ${details.initialFormatted}，-${details.discountPercent}%）`
      : details.finalFormatted;
  return [
    `${details.name}（AppID: ${details.appId}）`,
    `- 价格：${priceLine}` + (/^[A-Z]{3}$/.test(details.currency)?' · '+details.currency:'') + '（商店展示，非结算承诺）',
    details.developers?.length ? '- 开发商：'+details.developers.join('、') : '',
    details.publishers?.length ? '- 发行商：'+details.publishers.join('、') : '',
    details.genres?.length ? '- 类型：'+details.genres.join('、') : '',
    details.releaseDate ? `- 发售日期：${details.releaseDate}` : "",
    `- 商店页：${details.url}`,
    details.shortDescription ? `- 简介：${details.shortDescription}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function formatSteamNewsLine(item: SteamNewsItem): string {
  const meta = [
    item.publishedAt ? "发布 "+item.publishedAt.slice(0, 10)+" UTC" : "",
    item.feedLabel&&"栏目 "+item.feedLabel.replace(/\s+/g," ").slice(0,120),
    item.author&&"署名 "+item.author.replace(/\s+/g," ").slice(0,100),
  ]
    .filter(Boolean)
    .join(" · ");
  const body=item.contents?.replace(/\s+/g," ").trim();
  const snippet = body ? "  "+body.slice(0,400)+(body.length>400?"… [正文截断]":"") : "";
  return [`- ${item.title}${meta ? ` [${meta}]` : ""}`, `  ${item.url}`, snippet].filter(Boolean).join("\n");
}

export const steamPlugin: PluginManifest = {
  id: "steam",
  name: "Steam 游戏与特惠",
  description:
    "按 AppID 或商店链接查询 Steam 游戏价格、折扣和官方更新公告。",
  icon: "🎮",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "盯住心愿单游戏史低/折扣与重磅版本更新公告，无需申请 API Key 即可开箱使用。",
  setupHint: "填写 AppID 或 Steam 商店链接即可追踪折扣与公告。",
  fields: [
    {
      key: "countryCode",
      label: "商店区服代码",
      type: "text",
      default: DEFAULT_STEAM_COUNTRY,
      placeholder: "cn",
      hint: "两位国家/地区代码（如 cn、us、jp），决定商店计价币种。",
    },
    {
      key: "storeApiBase",
      label: "Steam Store API 地址（可选）",
      type: "url",
      default: DEFAULT_STEAM_STORE_BASE,
      placeholder: DEFAULT_STEAM_STORE_BASE,
    },
    {
      key: "webApiBase",
      label: "Steam Web API 地址（可选）",
      type: "url",
      default: DEFAULT_STEAM_WEB_BASE,
      placeholder: DEFAULT_STEAM_WEB_BASE,
    },
  ],
  source: {
    types: ["steam"],
    label: "Steam 游戏特惠 / 公告",
    description: "按 AppID 轮询游戏折扣降价或官方更新日志。",
    observe: "poll",
    sourceFields: [
      {
        key: "appId",
        label: "游戏 AppID 或商店链接",
        type: "text",
        required: true,
        placeholder: "1245620 或 https://store.steampowered.com/app/1245620/ELDEN_RING/",
      },
      {
        key: "watch",
        label: "监控模式",
        type: "select",
        default: "discount",
        options: [
          { value: "discount", label: "折扣特惠" },
          { value: "news", label: "官方更新公告" },
        ],
      },
      {
        key: "minDiscountPct",
        label: "最低提醒折扣（%）",
        type: "number",
        default: 20,
        min: 0,
        max: 100,
      },
      {
        key: "alertOnly",
        label: "仅在达到折扣阈值时推送",
        type: "boolean",
        default: true,
      },
      {
        key: "maxItems",
        label: "单次最多抓取公告数",
        type: "number",
        default: 10,
        min: 1,
        max: 30,
      },
    ],
    fetch: ({ source, config }) => fetchSteamSourceItems(source, config),
  },
  tools: [
    {
      name: "steam_app_details",
      label: "查 Steam 游戏详情与价格",
      description: "Fetch Steam store details, current price, and discount percentage for a game by AppID or Store URL.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          appId: { type: "string", description: "Steam numeric AppID or store.steampowered.com/app/<id> URL" },
          countryCode: { type: "string", description: "Optional 2-letter store region code (e.g. cn, us)" },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const countryCode=normalizeCountryCode(str(args.countryCode)||context.config.countryCode);
          const details = await fetchSteamAppDetails(
            args.appId,
            { countryCode },
            { storeApiBase: normalizeBaseUrl(context.config.storeApiBase, DEFAULT_STEAM_STORE_BASE) },
          );
          if(details.currency&&details.finalFormatted)context.onObservation?.({kind:"price",scope:[details.appId,countryCode,details.currency].join("/"),
            items:[{key:String(details.appId),value:details.finalPrice,stamp:details.finalFormatted+"（折扣 "+details.discountPercent+"%）"}]});
          return toolOk("Steam 商店请求地区 cc="+countryCode+"\n"+formatSteamDetailsText(details));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "steam_news",
      label: "查 Steam 游戏更新公告",
      description: "Fetch recent official news and patch notes for a Steam game by AppID or Store URL.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          appId: { type: "string", description: "Steam numeric AppID or Store URL" },
          limit: { type: "number", description: "Max news items to return (1-30, default 10)" },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const news = await fetchSteamNews(
            args.appId,
            { limit: clampInt(args.limit, 10, 1, 30) },
            { webApiBase: normalizeBaseUrl(context.config.webApiBase, DEFAULT_STEAM_WEB_BASE) },
          );
          if(news.length)context.onObservation?.({kind:"membership",scope:"Steam/"+String(args.appId),
            items:news.map(n=>({key:n.url,value:n.title,stamp:n.publishedAt}))});
          if (!news.length) return toolOk(`AppID ${args.appId} 暂无最新官方公告。`);
          return toolOk(`Steam 游戏公告（${news.length} 条）。日期为公告发布日。栏目、署名和内容生效时间需分别核对，不能由相近标题推断转载关系。\n${news.map(formatSteamNewsLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Steam 游戏与特惠插件】\n" +
    "- 处理折扣推送时清晰列出当前价、原价与折扣力度；处理更新公告时提炼核心玩法改动、修复项与新内容。\n" +
    "- 可调用 steam_app_details / steam_news 补充上下文。",
  chatHint: "已知 AppID 或商店链接时，公告与更新日志用 steam_news，价格折扣用 steam_app_details。",
  test: (context) => testSteamConnection(context),
};
