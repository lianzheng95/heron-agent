/**
 * Steam 游戏与特惠 source plugin.
 *
 * Keyless Store API (price & discount tracking) and ISteamNews API (patch notes
 * & announcements), plus optional Steam Web API for recently played games.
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
  apiKey?: string;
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

export interface SteamRecentGame {
  appId: number;
  name: string;
  playtime2WeeksMinutes: number;
  playtimeForeverMinutes: number;
  url: string;
}

function sanitizeSteamError(message: string, apiKey?: string): string {
  let out = message.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
  if (apiKey && apiKey.trim()) {
    out = out.split(apiKey.trim()).join("[REDACTED]");
  }
  return out;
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

/** Validate a 17-digit SteamID64 string. */
export function parseSteamId64(raw: unknown): string | undefined {
  const text = str(raw);
  return /^\d{17}$/.test(text) ? text : undefined;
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

/** Normalize Steam `IPlayerService/GetRecentlyPlayedGames/v1` response. */
export function normalizeSteamRecentGames(payload: unknown, limit = 10): SteamRecentGame[] {
  const root = asRecord(payload);
  const response = asRecord(root?.response);
  const rawGames = Array.isArray(response?.games) ? response.games : [];
  const cap = clampInt(limit, 10, 1, 30);

  const games: SteamRecentGame[] = [];
  const seen = new Set<number>();

  for (const raw of rawGames) {
    const game = asRecord(raw);
    if (!game) continue;
    const appId = parseSteamAppId(game.appid);
    const name = str(game.name);
    if (!appId || !name || seen.has(appId)) continue;
    seen.add(appId);
    games.push({
      appId,
      name,
      playtime2WeeksMinutes: Math.max(0, Math.floor(finiteNum(game.playtime_2weeks) ?? 0)),
      playtimeForeverMinutes: Math.max(0, Math.floor(finiteNum(game.playtime_forever) ?? 0)),
      url: `https://store.steampowered.com/app/${appId}/`,
    });
    if (games.length >= cap) break;
  }

  return games;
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

export async function fetchSteamRecentGames(
  params: { steamId?: string; limit?: number } = {},
  options: SteamFetchOptions = {},
): Promise<SteamRecentGame[]> {
  const apiKey = str(options.apiKey) || str(process.env.STEAM_API_KEY);
  if (!apiKey) {
    throw new PluginHttpError(
      "查询最近游玩记录需要 Steam Web API Key：请在插件设置中填写 apiKey 或设置环境变量 STEAM_API_KEY。",
    );
  }
  const steamId = parseSteamId64(params.steamId);
  if (!steamId) {
    throw new PluginHttpError("SteamID64 无效：请填写 17 位纯数字 SteamID64（例如 76561198000000000）。");
  }
  const limit = clampInt(params.limit, 10, 1, 30);
  const base = normalizeBaseUrl(options.webApiBase, DEFAULT_STEAM_WEB_BASE);
  const qs = new URLSearchParams({
    key: apiKey,
    steamid: steamId,
    count: String(limit),
    format: "json",
  });

  try {
    const data = await pluginRequestJson<unknown>(
      `${base}/IPlayerService/GetRecentlyPlayedGames/v1/?${qs.toString()}`,
      {
        providerLabel: "Steam Web API",
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      },
    );
    return normalizeSteamRecentGames(data, limit);
  } catch (error) {
    if (error instanceof PluginHttpError) {
      throw new PluginHttpError(
        sanitizeSteamError(error.message, apiKey),
        error.status,
        error.bodySnippet ? sanitizeSteamError(error.bodySnippet, apiKey) : undefined,
      );
    }
    throw new PluginHttpError(
      sanitizeSteamError(error instanceof Error ? error.message : String(error), apiKey),
    );
  }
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
    `- 价格：${priceLine}`,
    details.releaseDate ? `- 发售日期：${details.releaseDate}` : "",
    `- 商店页：${details.url}`,
    details.shortDescription ? `- 简介：${details.shortDescription}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function formatSteamNewsLine(item: SteamNewsItem): string {
  const meta = [
    item.publishedAt ? item.publishedAt.slice(0, 10) : "",
    item.feedLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  const snippet = item.contents ? `  ${item.contents.replace(/\s+/g, " ").slice(0, 200)}` : "";
  return [`- ${item.title}${meta ? ` [${meta}]` : ""}`, `  ${item.url}`, snippet].filter(Boolean).join("\n");
}

function formatRecentGameLine(game: SteamRecentGame): string {
  const twoWeeksHours = (game.playtime2WeeksMinutes / 60).toFixed(1);
  const totalHours = (game.playtimeForeverMinutes / 60).toFixed(1);
  return `- ${game.name}（AppID: ${game.appId}）· 近两周 ${twoWeeksHours} 小时 / 累计 ${totalHours} 小时\n  ${game.url}`;
}

export const steamPlugin: PluginManifest = {
  id: "steam",
  name: "Steam 游戏与特惠",
  description:
    "免 Key 监控 Steam 游戏折扣特惠与官方更新公告，支持按 AppID 或商店链接查询价格详情，并可选绑定 Web API Key 查询近期游玩记录。",
  icon: "🎮",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "盯住心愿单游戏史低/折扣与重磅版本更新公告，无需申请 API Key 即可开箱使用。",
  setupHint: "免 Key 即可追踪折扣与公告；如需查询个人最近游玩记录，再补充可选的 Steam Web API Key 与 17 位 SteamID64。",
  fields: [
    {
      key: "apiKey",
      label: "Steam Web API Key（可选）",
      type: "password",
      secret: true,
      placeholder: "仅 steam_recent_games 需要",
      hint: "可选（也可通过环境变量 STEAM_API_KEY 注入），仅在查询个人最近游玩记录时需要。",
    },
    {
      key: "steamId",
      label: "SteamID64（可选）",
      type: "text",
      placeholder: "76561198000000000",
      hint: "17 位纯数字 SteamID64，供 steam_recent_games 默认查询使用。",
    },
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
          const details = await fetchSteamAppDetails(
            args.appId,
            { countryCode: str(args.countryCode) || normalizeCountryCode(context.config.countryCode) },
            { storeApiBase: normalizeBaseUrl(context.config.storeApiBase, DEFAULT_STEAM_STORE_BASE) },
          );
          return toolOk(formatSteamDetailsText(details));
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
          if (!news.length) return toolOk(`AppID ${args.appId} 暂无最新官方公告。`);
          return toolOk(`Steam 游戏公告（${news.length} 条）：\n${news.map(formatSteamNewsLine).join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "steam_recent_games",
      label: "查 Steam 近期游玩记录",
      description: "List recently played games for a 17-digit SteamID64 (requires optional Steam Web API Key).",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          steamId: { type: "string", description: "Optional 17-digit SteamID64 (defaults to configured steamId)" },
          limit: { type: "number", description: "Max games to return (1-30, default 10)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const apiKey = str(context.config.apiKey) || str(process.env.STEAM_API_KEY);
        const steamId = str(args.steamId) || str(context.config.steamId);
        try {
          const games = await fetchSteamRecentGames(
            { steamId, limit: clampInt(args.limit, 10, 1, 30) },
            {
              apiKey,
              webApiBase: normalizeBaseUrl(context.config.webApiBase, DEFAULT_STEAM_WEB_BASE),
            },
          );
          if (!games.length) return toolOk("近期两周暂无 Steam 游玩记录（或个人资料未公开）。");
          return toolOk(`Steam 近两周游玩记录（${games.length} 款）：\n${games.map(formatRecentGameLine).join("\n")}`);
        } catch (error) {
          return toolFail(sanitizeSteamError(error instanceof Error ? error.message : String(error), apiKey));
        }
      },
    },
  ],
  workerInstructions:
    "【Steam 游戏与特惠插件】\n" +
    "- 处理折扣推送时清晰列出当前价、原价与折扣力度；处理更新公告时提炼核心玩法改动、修复项与新内容。\n" +
    "- 可调用 steam_app_details / steam_news 补充上下文；绝不输出或猜测用户的 API Key。",
  chatHint: "可查询 Steam 游戏实时价格折扣、官方更新公告以及（配置 Key 后的）个人近期游玩记录。",
  test: (context) => testSteamConnection(context),
};
