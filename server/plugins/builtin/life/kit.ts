/**
 * Shared building blocks for Heron's consumer-life plugins (travel, food,
 * shopping, jobs).
 *
 * Why this file exists: the Chinese consumer platforms split into two very
 * different worlds.
 *
 * - A few expose a real, documented partner API that an individual can use
 *   (12306's public query endpoints, JD Union, Taobao's TBK/TOP APIs).
 * - The rest only expose merchant/ISV APIs or no consumer API at all
 *   (Meituan/Dianping, BOSS直聘, 脉脉). For those the honest integration is a
 *   "handoff": build the exact search/order link, deep-link the user into the
 *   official app, and never pretend an order was placed.
 *
 * Everything here is deterministic and dependency-free so it can be unit
 * tested without the network.
 */
import { createHash } from "node:crypto";
import type { SourceItem } from "../../../types.js";
import {
  asRecord,
  clampInt,
  finiteNum,
  pluginRequestText,
  str,
  toolFail,
  toolOk,
} from "../../http-kit.js";

export { asRecord, clampInt, finiteNum, pluginRequestText, str, toolFail, toolOk };

export const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
export const DEFAULT_JD_API_BASE = "https://api.jd.com/routerjson";
export const DEFAULT_TAOBAO_API_BASE = "https://eco.taobao.com/router/rest";
export const DEFAULT_RAIL_API_BASE = "https://kyfw.12306.cn";
export const DEFAULT_BOSS_API_BASE = "https://www.zhipin.com";
export const DEFAULT_REMOTIVE_API_BASE = "https://remotive.com";
export const DEFAULT_ARBEITNOW_API_BASE = "https://www.arbeitnow.com";

const MAX_TITLE = 200;
const MAX_ABSTRACT = 3_500;

/* -------------------------------------------------------------------------- */
/* Time / date helpers (China Standard Time is the product's primary locale)  */
/* -------------------------------------------------------------------------- */

function shanghaiDate(date: Date): Date {
  return new Date(date.getTime() + SHANGHAI_OFFSET_MS);
}

export function shanghaiDay(date = new Date()): string {
  const shifted = shanghaiDate(date);
 	return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(
    shifted.getUTCDate(),
  ).padStart(2, "0")}`;
}

/** `HH:mm` in Asia/Shanghai (24h). */
export function shanghaiClock(date = new Date()): string {
  const shifted = shanghaiDate(date);
  return `${String(shifted.getUTCHours()).padStart(2, "0")}:${String(shifted.getUTCMinutes()).padStart(2, "0")}`;
}

export function shanghaiMinutes(date = new Date()): number {
  const shifted = shanghaiDate(date);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

/** Taobao TOP / JD Union expect `yyyy-MM-dd HH:mm:ss` in GMT+8. */
export function shanghaiTimestamp(date = new Date()): string {
  const shifted = shanghaiDate(date);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(
    shifted.getUTCHours(),
  )}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
}

export function isValidIsoDate(raw: unknown): boolean {
  const value = str(raw);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return isoDate;
  date.setUTCDate(date.getUTCDate() + Math.trunc(days));
  return date.toISOString().slice(0, 10);
}

/** Resolve an optional date: empty/past dates fall back to `fallbackDays` from today. */
export function resolveFutureDate(raw: unknown, fallbackDays = 1): string {
  const value = str(raw);
  const today = shanghaiDay();
  if (isValidIsoDate(value) && value >= today) return value;
  return addDays(today, Math.max(0, fallbackDays));
}

export function parseClock(raw: unknown, fallback = "09:00"): { hour: number; minute: number; text: string } {
  const value = str(raw) || fallback;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return parseClock(fallback, "09:00");
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return { hour, minute, text: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
}

/** True when `now` is inside the [target, target+window) local-time window. */
export function isWithinClockWindow(now: Date, clock: string, windowMinutes = 45): boolean {
  const target = parseClock(clock);
  const minutes = shanghaiMinutes(now);
  const delta = (minutes - (target.hour * 60 + target.minute) + 1440) % 1440;
  return delta < Math.max(1, windowMinutes);
}

/* -------------------------------------------------------------------------- */
/* Stable ids / text helpers                                                  */
/* -------------------------------------------------------------------------- */

export function shortHash(value: string, length = 12): string {
  return createHash("sha256").update(value).digest("hex").slice(0, Math.max(4, length));
}

export function slugForId(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function money(value: number | undefined, currency = "CNY"): string {
  if (value === undefined || !Number.isFinite(value)) return "价格待确认";
  const symbol = currency === "CNY" || currency === "RMB" ? "¥" : currency === "USD" ? "$" : `${currency} `;
  return `${symbol}${value.toFixed(2)}`;
}

export function parsePrice(raw: unknown): number | undefined {
  const value = finiteNum(raw);
  if (value !== undefined) return Math.round(value * 100) / 100;
  const text = str(raw).replace(/[¥￥,，\s]/g, "");
  if (!text) return undefined;
  const match = /(\d+(?:\.\d+)?)/.exec(text);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : undefined;
}

export function splitKeywords(raw: unknown): string[] {
  const value = Array.isArray(raw) ? raw.map((v) => str(v)).join(",") : str(raw);
  return [...new Set(value.split(/[,，、;；\s]+/).map((v) => v.trim()).filter(Boolean))].slice(0, 20);
}

/** `all` means every keyword must appear; `any` means at least one. */
export function matchKeywords(text: string, keywords: string[], mode: "all" | "any" = "any"): boolean {
  if (keywords.length === 0) return true;
  const haystack = text.toLowerCase();
  const hits = keywords.map((keyword) => haystack.includes(keyword.toLowerCase()));
  return mode === "all" ? hits.every(Boolean) : hits.some(Boolean);
}

export function truncateText(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function safeHttpsUrl(raw: unknown, fallback = ""): string {
  const value = str(raw);
  if (/^https:\/\//i.test(value)) return value;
  if (/^http:\/\//i.test(value)) return value;
  return fallback;
}

export function buildSourceItem(input: {
  externalId: string;
  title: string;
  url: string;
  abstract?: string;
  publishedAt?: string;
}): SourceItem {
  return {
    externalId: input.externalId.slice(0, 240),
    title: truncateText(input.title, MAX_TITLE),
    url: safeHttpsUrl(input.url),
    abstract: input.abstract ? truncateText(input.abstract, MAX_ABSTRACT) : undefined,
    publishedAt: input.publishedAt ?? new Date().toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* Deep links — the honest fallback when no consumer API exists               */
/* -------------------------------------------------------------------------- */

export type LifePlatform =
  | "taobao"
  | "jd"
  | "meituan"
  | "dianping"
  | "rail12306"
  | "boss"
  | "maimai"
  | "ctrip"
  | "trip"
  | "meituan_hotel";

export const PLATFORM_LABELS: Record<LifePlatform, string> = {
  taobao: "淘宝",
  jd: "京东",
  meituan: "美团",
  dianping: "大众点评",
  rail12306: "铁路12306",
  boss: "BOSS直聘",
  maimai: "脉脉",
  ctrip: "携程",
  trip: "Trip.com",
  meituan_hotel: "美团酒店",
};

export function taobaoSearchUrl(keyword: string): string {
  return `https://s.taobao.com/search?q=${encodeURIComponent(keyword.trim())}`;
}

export function jdSearchUrl(keyword: string): string {
  return `https://search.jd.com/Search?keyword=${encodeURIComponent(keyword.trim())}&enc=utf-8`;
}

export function jdItemUrl(skuId: string): string {
  return /^\d+$/.test(skuId) ? `https://item.jd.com/${skuId}.html` : jdSearchUrl(skuId);
}

export function taobaoCartUrl(): string {
  return "https://cart.taobao.com/cart.htm";
}

export function jdCartUrl(): string {
  return "https://cart.jd.com/cart.action";
}

export function meituanSearchUrl(keyword = ""): string {
  return keyword.trim()
    ? `https://www.meituan.com/s/${encodeURIComponent(keyword.trim())}/`
    : "https://www.meituan.com/";
}

export function meituanWaimaiUrl(): string {
  return "https://www.meituan.com/waimai/";
}

export function dianpingSearchUrl(keyword: string): string {
  return `https://www.dianping.com/search/keyword/0/0_${encodeURIComponent(keyword.trim())}`;
}

export function rail12306Url(): string {
  return "https://www.12306.cn/index/";
}

export function bossCityCode(city: string): string {
  const map: Record<string, string> = {
    北京: "100010000",
    上海: "101020100",
    广州: "101280100",
    深圳: "101280600",
    杭州: "101210100",
    南京: "101190100",
    成都: "101270100",
    武汉: "101200100",
    西安: "101110100",
    苏州: "101190400",
    天津: "101030100",
    重庆: "101040100",
    长沙: "101250100",
    郑州: "101180100",
    青岛: "101120200",
    厦门: "101230200",
    合肥: "101220100",
  };
  return map[city.trim()] ?? "100010000";
}

export function bossSearchUrl(keyword: string, city = "北京"): string {
  return `https://www.zhipin.com/web/geek/job?query=${encodeURIComponent(keyword.trim())}&city=${bossCityCode(city)}`;
}

export function bossJobUrl(encryptJobId: string): string {
  return /^[A-Za-z0-9_-]+$/.test(encryptJobId)
    ? `https://www.zhipin.com/job_detail/${encryptJobId}.html`
    : bossSearchUrl(encryptJobId);
}

export function maimaiSearchUrl(keyword: string): string {
  return `https://maimai.cn/web/search?query=${encodeURIComponent(keyword.trim())}`;
}

export function ctripFlightUrl(from: string, to: string, date: string): string {
  return `https://flights.ctrip.com/online/list/oneway-${encodeURIComponent(from)}-${encodeURIComponent(
    to,
  )}?depdate=${encodeURIComponent(date)}`;
}

export function tripFlightUrl(from: string, to: string, date: string): string {
  return `https://www.trip.com/flights/showfarefirst?dcity=${encodeURIComponent(from)}&acity=${encodeURIComponent(
    to,
  )}&ddate=${encodeURIComponent(date)}`;
}

export function ctripHotelUrl(city: string, checkIn: string, checkOut: string): string {
  return `https://hotels.ctrip.com/hotels/list?city=${encodeURIComponent(city)}&checkin=${encodeURIComponent(
    checkIn,
  )}&checkout=${encodeURIComponent(checkOut)}`;
}

export function meituanHotelUrl(city: string, checkIn: string, checkOut: string): string {
  return `https://hotel.meituan.com/${encodeURIComponent(city)}/?checkin=${encodeURIComponent(
    checkIn,
  )}&checkout=${encodeURIComponent(checkOut)}`;
}

export function platformSearchUrl(platform: LifePlatform, keyword: string): string {
  switch (platform) {
    case "taobao":
      return taobaoSearchUrl(keyword);
    case "jd":
      return jdSearchUrl(keyword);
    case "meituan":
    case "meituan_hotel":
      return meituanSearchUrl(keyword);
    case "dianping":
      return dianpingSearchUrl(keyword);
    case "rail12306":
      return rail12306Url();
    case "boss":
      return bossSearchUrl(keyword);
    case "maimai":
      return maimaiSearchUrl(keyword);
    case "ctrip":
      return ctripFlightUrl(keyword, keyword, shanghaiDay());
    case "trip":
      return tripFlightUrl(keyword, keyword, shanghaiDay());
  }
}

/* -------------------------------------------------------------------------- */
/* JD Union (京东联盟)                                                        */
/* -------------------------------------------------------------------------- */

export interface JdCredentials {
  appKey: string;
  appSecret: string;
  unionId?: string;
  apiBase?: string;
}

export interface LifeProduct {
  id: string;
  title: string;
  price?: number;
  originalPrice?: number;
  coupon?: number;
  shop?: string;
  url: string;
  imageUrl?: string;
  sales?: number;
}

/**
 * JD Union signature: strip empty values and `sign`, sort keys ASCII, prefix
 * and suffix the app secret, then MD5 uppercase.
 * `sign = MD5(secret + k1v1k2v2... + secret).toUpperCase()`
 */
export function jdSign(params: Record<string, string>, appSecret: string): string {
  const keys = Object.keys(params)
    .filter((key) => key !== "sign" && params[key] !== "")
    .sort();
  const raw = `${appSecret}${keys.map((key) => `${key}${params[key]}`).join("")}${appSecret}`;
  return createHash("md5").update(raw, "utf8").digest("hex").toUpperCase();
}

function firstRecord(...values: unknown[]): Record<string, unknown> | undefined {
  for (const value of values) {
    const record = asRecord(value);
    if (record) return record;
  }
  return undefined;
}

function parseJsonRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return undefined;
    }
  }
  return asRecord(value);
}

export interface JdSearchOptions {
  keyword: string;
  minPrice?: number;
  maxPrice?: number;
  pageSize?: number;
  sort?: "price_asc" | "price_desc" | "sales";
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
}

export async function searchJdUnion(
  options: JdSearchOptions,
  credentials: JdCredentials,
): Promise<LifeProduct[]> {
  const apiBase = str(credentials.apiBase) || DEFAULT_JD_API_BASE;
  const business: Record<string, unknown> = {
    keyword: options.keyword,
    pageIndex: 1,
    pageSize: clampInt(options.pageSize, 10, 1, 50),
    sortName: options.sort === "price_asc" ? "price_asc" : options.sort === "price_desc" ? "price_desc" : "inOrderSales",
    sort: options.sort === "sales" ? "desc" : "asc",
    owner: "g",
  };
  if (options.minPrice !== undefined) business.priceFrom = options.minPrice;
  if (options.maxPrice !== undefined) business.priceTo = options.maxPrice;

  const params: Record<string, string> = {
    method: "jd.union.open.goods.query",
    app_key: credentials.appKey,
    timestamp: shanghaiTimestamp(),
    format: "json",
    v: "1.0",
    sign_method: "md5",
    "360buy_param_json": JSON.stringify({ goodsReqDTO: business }),
  };
  params.sign = jdSign(params, credentials.appSecret);
  const body = new URLSearchParams(params).toString();

  const { text } = await pluginRequestText(apiBase, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body,
    providerLabel: "京东联盟",
    fetchImpl: options.fetchImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  let root: Record<string, unknown>;
  try {
    root = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("京东联盟返回了无法解析的 JSON，请检查网关地址或网络。");
  }
  const response = firstRecord(
    root["jd_union_open_goods_query_responce"],
    root["jd_union_open_goods_query_response"],
    root,
  );
  if (!response) throw new Error("京东联盟响应缺少 goods.query 结果。");
  const code = str(response.code);
  if (code && code !== "0" && code !== "200") {
    throw new Error(`京东联盟返回错误 ${code}：${str(response.message) || "未知错误"}`);
  }
  const result = parseJsonRecord(response.queryResult ?? response.result ?? response.getResult);
  const data = Array.isArray(result?.data) ? result.data : Array.isArray(result?.result) ? result.result : [];
  const products: LifeProduct[] = [];
  for (const raw of data) {
    const item = asRecord(raw);
    if (!item) continue;
    const skuId = str(item.skuId ?? item.sku_id ?? item.id);
    const priceInfo = asRecord(item.priceInfo) ?? {};
    const couponInfo = asRecord(item.couponInfo) ?? {};
    const couponList = Array.isArray(couponInfo.couponList) ? couponInfo.couponList : [];
    const firstCoupon = asRecord(couponList[0]);
    const price = parsePrice(priceInfo.price ?? priceInfo.lowestPrice ?? item.price);
    const coupon = parsePrice(firstCoupon?.discount ?? firstCoupon?.quota ?? item.couponAmount);
    const url = safeHttpsUrl(item.materialUrl ?? item.link ?? item.url, jdItemUrl(skuId));
    products.push({
      id: skuId || shortHash(str(item.skuName)),
      title: str(item.skuName ?? item.name) || "京东商品",
      price,
      originalPrice: parsePrice(item.originalPrice ?? priceInfo.originPrice),
      coupon,
      shop: str(item.shopName ?? asRecord(item.shop)?.name) || undefined,
      url,
      imageUrl: safeHttpsUrl(item.imageUrl ?? item.imgUrl) || undefined,
      sales: finiteNum(item.inOrderCount30Days ?? item.comments),
    });
  }
  return products;
}

/* -------------------------------------------------------------------------- */
/* Taobao TOP / TBK (淘宝客)                                                  */
/* -------------------------------------------------------------------------- */

export interface TaobaoCredentials {
  appKey: string;
  appSecret: string;
  adzoneId?: string;
  apiBase?: string;
}

/** Taobao TOP signature: sort keys, concatenate key+value, wrap with secret, MD5 uppercase. */
export function taobaoSign(params: Record<string, string>, appSecret: string): string {
  const keys = Object.keys(params)
    .filter((key) => key !== "sign" && params[key] !== "")
    .sort();
  const raw = `${appSecret}${keys.map((key) => `${key}${params[key]}`).join("")}${appSecret}`;
  return createHash("md5").update(raw, "utf8").digest("hex").toUpperCase();
}

export interface TaobaoSearchOptions {
  keyword: string;
  minPrice?: number;
  maxPrice?: number;
  pageSize?: number;
  sort?: "price_asc" | "price_desc" | "sales";
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
}

export async function searchTaobaoTbk(
  options: TaobaoSearchOptions,
  credentials: TaobaoCredentials,
): Promise<LifeProduct[]> {
  const apiBase = str(credentials.apiBase) || DEFAULT_TAOBAO_API_BASE;
  const params: Record<string, string> = {
    method: "taobao.tbk.dg.material.optional",
    app_key: credentials.appKey,
    timestamp: shanghaiTimestamp(),
    format: "json",
    v: "2.0",
    sign_method: "md5",
    adzone_id: str(credentials.adzoneId),
    q: options.keyword,
    page_no: "1",
    page_size: String(clampInt(options.pageSize, 10, 1, 100)),
    sort: options.sort === "price_asc" ? "price_asc" : options.sort === "price_desc" ? "price_desc" : "total_sales_des",
  };
  if (options.minPrice !== undefined) params.start_price = String(options.minPrice);
  if (options.maxPrice !== undefined) params.end_price = String(options.maxPrice);
  params.sign = taobaoSign(params, credentials.appSecret);

  const { text } = await pluginRequestText(apiBase, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: new URLSearchParams(params).toString(),
    providerLabel: "淘宝开放平台",
    fetchImpl: options.fetchImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  let root: Record<string, unknown>;
  try {
    root = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("淘宝开放平台返回了无法解析的 JSON，请检查网关地址或网络。");
  }
  if (root.error_response) {
    const error = asRecord(root.error_response) ?? {};
    throw new Error(`淘宝开放平台返回错误：${str(error.msg ?? error.sub_msg) || "未知错误"}`);
  }
  const response = firstRecord(
    root["taobao_tbk_dg_material_optional_response"],
    root["taobao_tbk_item_get_response"],
    root,
  );
  const resultList = firstRecord(response?.result_list, response?.results, response);
  const rows = Array.isArray(resultList?.map_data)
    ? resultList.map_data
    : Array.isArray(resultList?.n_tbk_item)
      ? resultList.n_tbk_item
      : [];
  const products: LifeProduct[] = [];
  for (const raw of rows) {
    const item = asRecord(raw);
    if (!item) continue;
    const id = str(item.item_id ?? item.num_iid ?? item.id);
    const coupon = parsePrice(item.coupon_amount);
    const price = parsePrice(item.zk_final_price ?? item.reserve_price);
    products.push({
      id: id || shortHash(str(item.title)),
      title: str(item.title ?? item.short_title) || "淘宝商品",
      price: price !== undefined && coupon ? Math.max(0, Math.round((price - coupon) * 100) / 100) : price,
      originalPrice: parsePrice(item.reserve_price),
      coupon,
      shop: str(item.shop_title ?? item.nick) || undefined,
      url: safeHttpsUrl(
        item.coupon_share_url ?? item.click_url ?? item.url,
        id ? `https://item.taobao.com/item.htm?id=${encodeURIComponent(id)}` : taobaoSearchUrl(options.keyword),
      ),
      imageUrl: safeHttpsUrl(item.pict_url) || undefined,
      sales: finiteNum(item.volume ?? item.total_sales),
    });
  }
  return products;
}

/* -------------------------------------------------------------------------- */
/* 12306                                                                      */
/* -------------------------------------------------------------------------- */

export interface RailStation {
  name: string;
  code: string;
  pinyin: string;
}

export interface RailTicket {
  trainCode: string;
  fromStation: string;
  toStation: string;
  departTime: string;
  arriveTime: string;
  duration: string;
  canBuy: boolean;
  seats: Record<string, string>;
}

const STATION_ALIASES: Record<string, string> = {
  北京: "BJP",
  北京南: "VNP",
  北京西: "BXP",
  上海: "SHH",
  上海虹桥: "AOH",
  上海南: "SNH",
  广州: "GZQ",
  广州南: "IZQ",
  深圳: "SZQ",
  深圳北: "IOQ",
  杭州: "HZH",
  杭州东: "HGH",
  南京: "NJH",
  南京南: "NKH",
  成都: "CDW",
  成都东: "ICW",
  重庆: "CQW",
  重庆北: "CUW",
  武汉: "WHN",
  汉口: "HKN",
  西安: "XAY",
  西安北: "EAY",
  长沙: "CSQ",
  长沙南: "CWQ",
  郑州: "ZZF",
  郑州东: "ZAF",
  天津: "TJP",
  天津西: "TXP",
  苏州: "SZH",
  苏州北: "OHH",
  青岛: "QDK",
  厦门: "XMS",
  合肥: "HFH",
  昆明: "KMM",
  南宁: "NNZ",
  福州: "FZS",
  济南: "JNK",
  太原: "TYV",
  石家庄: "SJP",
  沈阳: "SYT",
  长春: "CCT",
  哈尔滨: "HBB",
  大连: "DLT",
  兰州: "LZJ",
  贵阳: "GIW",
  南昌: "NCG",
  宁波: "NGH",
  无锡: "WXH",
  常州: "CZH",
  徐州: "XCH",
};

/** Seat field index in the 12306 `result` pipe row. */
export const RAIL_SEAT_INDEX: Record<string, number> = {
  商务座: 32,
  一等座: 31,
  二等座: 30,
  高级软卧: 21,
  软卧: 23,
  硬卧: 28,
  硬座: 29,
  无座: 26,
  动卧: 33,
};

export function parseStationList(script: string): RailStation[] {
  const stations: RailStation[] = [];
  const pattern = /@[a-z]+\|([^|]+)\|([A-Z]{3})\|([^|]*)\|/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(script)) !== null) {
    const name = (match[1] ?? "").trim();
    const code = (match[2] ?? "").trim();
    if (name && code) stations.push({ name, code, pinyin: (match[3] ?? "").trim() });
  }
  return stations;
}

export function resolveRailStation(raw: string, stations: RailStation[]): string | undefined {
  const value = str(raw);
  if (!value) return undefined;
  if (/^[A-Z]{3}$/.test(value)) return value;
  const alias = STATION_ALIASES[value];
  if (alias) return alias;
  const exact = stations.find((station) => station.name === value);
  if (exact) return exact.code;
  const fuzzy = stations.find((station) => station.name.includes(value) || value.includes(station.name));
  return fuzzy?.code;
}

export function parseRailRow(row: string, stationNames: Map<string, string> = new Map()): RailTicket | undefined {
  const fields = row.split("|");
  if (fields.length < 20) return undefined;
  const trainCode = str(fields[3]);
  if (!trainCode) return undefined;
  const fromCode = str(fields[6]);
  const toCode = str(fields[7]);
  const seats: Record<string, string> = {};
  for (const [seatName, index] of Object.entries(RAIL_SEAT_INDEX)) {
    const value = str(fields[index]);
    if (value) seats[seatName] = value;
  }
  return {
    trainCode,
    fromStation: str(fields[6]).length === 3 ? stationNames.get(fromCode) ?? str(fields[6]) : str(fields[6]),
    toStation: str(fields[7]).length === 3 ? stationNames.get(toCode) ?? str(fields[7]) : str(fields[7]),
    departTime: str(fields[8]),
    arriveTime: str(fields[9]),
    duration: str(fields[10]),
    canBuy: str(fields[11]) === "Y",
    seats,
  };
}

export interface RailQuery {
  from: string;
  to: string;
  date: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
}

export async function queryRailTickets(query: RailQuery): Promise<{ tickets: RailTicket[]; stations: RailStation[] }> {
  const apiBase = (str(query.apiBase) || DEFAULT_RAIL_API_BASE).replace(/\/+$/, "");
  const stationText = await pluginRequestText(`${apiBase}/otn/resources/js/framework/station_name.js?station_version=1.0`, {
    providerLabel: "铁路12306",
    headers: { referer: "https://kyfw.12306.cn/otn/leftTicket/init" },
    fetchImpl: query.fetchImpl,
    skipPublicUrlCheck: query.skipPublicUrlCheck,
  });
  const stations = parseStationList(stationText.text);
  const stationNames = new Map(stations.map((station) => [station.code, station.name]));
  const fromCode = resolveRailStation(query.from, stations);
  const toCode = resolveRailStation(query.to, stations);
  if (!fromCode) throw new Error(`无法识别出发站「${query.from}」，请填写 12306 站名（如 北京南）或三字码。`);
  if (!toCode) throw new Error(`无法识别到达站「${query.to}」，请填写 12306 站名（如 上海虹桥）或三字码。`);
  if (!isValidIsoDate(query.date)) throw new Error("乘车日期必须是 YYYY-MM-DD。");

  const params = new URLSearchParams({
    "leftTicketDTO.train_date": query.date,
    "leftTicketDTO.from_station": fromCode,
    "leftTicketDTO.to_station": toCode,
    purpose_codes: "ADULT",
  });
  let lastError: unknown;
  for (const endpoint of ["queryZ", "queryA", "queryB", "query"]) {
    try {
      const { text } = await pluginRequestText(`${apiBase}/otn/leftTicket/${endpoint}?${params.toString()}`, {
        providerLabel: "铁路12306",
        headers: {
          accept: "application/json, text/javascript, */*; q=0.01",
          referer: "https://kyfw.12306.cn/otn/leftTicket/init",
        },
        fetchImpl: query.fetchImpl,
        skipPublicUrlCheck: query.skipPublicUrlCheck,
      });
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Error("12306 返回了非 JSON 响应（可能触发了风控），请稍后重试。");
      }
      const data = asRecord(parsed.data);
      const rows = Array.isArray(data?.result) ? data.result : [];
      const tickets = rows
        .map((row) => parseRailRow(String(row), stationNames))
        .filter((ticket): ticket is RailTicket => Boolean(ticket));
      return { tickets, stations };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("12306 余票查询失败。");
}

export function formatRailTickets(tickets: RailTicket[], limit = 12): string {
  if (tickets.length === 0) return "没有查到余票。可能是车次已售罄、日期不对，或 12306 暂时限流。";
  return tickets
    .slice(0, limit)
    .map((ticket) => {
      const seats = Object.entries(ticket.seats)
        .slice(0, 4)
        .map(([name, value]) => `${name}:${value}`)
        .join(" ");
      return `${ticket.trainCode} ${ticket.fromStation} ${ticket.departTime} → ${ticket.toStation} ${ticket.arriveTime}（${ticket.duration}）${seats ? ` ${seats}` : ""}`;
    })
    .join("\n");
}

/* -------------------------------------------------------------------------- */
/* Jobs                                                                       */
/* -------------------------------------------------------------------------- */

export interface JobPosting {
  id: string;
  title: string;
  company: string;
  location: string;
  salary?: string;
  url: string;
  source: "boss" | "maimai" | "remotive" | "arbeitnow";
  tags: string[];
  description?: string;
  publishedAt?: string;
}

export interface BossSearchOptions {
  keyword: string;
  city?: string;
  cookie: string;
  apiBase?: string;
  pageSize?: number;
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
}

/**
 * BOSS直聘's `/wapi/` endpoint is an internal browser API, not an open
 * platform. It only works with a logged-in browser session cookie and may
 * change at any time; Heron treats it as an explicitly opt-in adapter and
 * falls back to a search handoff when no cookie is configured.
 */
export async function searchBossJobs(options: BossSearchOptions): Promise<JobPosting[]> {
  const apiBase = (str(options.apiBase) || DEFAULT_BOSS_API_BASE).replace(/\/+$/, "");
  const city = str(options.city) || "北京";
  const params = new URLSearchParams({
    scene: "1",
    query: options.keyword,
    city: bossCityCode(city),
    page: "1",
    pageSize: String(clampInt(options.pageSize, 20, 1, 50)),
  });
  const { text } = await pluginRequestText(`${apiBase}/wapi/zpgeek/search/joblist.json?${params.toString()}`, {
    providerLabel: "BOSS直聘",
    headers: {
      accept: "application/json, text/plain, */*",
      cookie: options.cookie,
      referer: `${apiBase}/web/geek/job?query=${encodeURIComponent(options.keyword)}&city=${bossCityCode(city)}`,
      "x-requested-with": "XMLHttpRequest",
    },
    fetchImpl: options.fetchImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  let root: Record<string, unknown>;
  try {
    root = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("BOSS直聘返回了非 JSON 响应，通常是登录态或风控失效；请在插件里更新 Cookie，或改用搜索接力。");
  }
  const data = asRecord(root.zpData) ?? asRecord(root.data) ?? {};
  const list = Array.isArray(data.jobList) ? data.jobList : Array.isArray(data.list) ? data.list : [];
  const jobs: JobPosting[] = [];
  for (const raw of list) {
    const item = asRecord(raw);
    if (!item) continue;
    const jobId = str(item.encryptJobId ?? item.encryptJobID ?? item.jobId);
    jobs.push({
      id: jobId || shortHash(`${str(item.jobName)}:${str(item.brandName)}`),
      title: str(item.jobName) || "职位",
      company: str(item.brandName ?? item.companyName) || "未知公司",
      location: str(item.cityName ?? item.locationName) || city,
      salary: str(item.salaryDesc) || undefined,
      url: bossJobUrl(jobId),
      source: "boss",
      tags: Array.isArray(item.skills) ? item.skills.map((tag) => str(tag)).filter(Boolean) : [],
      publishedAt: new Date().toISOString(),
    });
  }
  return jobs;
}

export interface PublicJobSearchOptions {
  keyword: string;
  location?: string;
  remoteOnly?: boolean;
  limit?: number;
  remotiveApiBase?: string;
  arbeitnowApiBase?: string;
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
}

function plainText(value: unknown): string {
  return str(value)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function searchPublicJobs(options: PublicJobSearchOptions): Promise<JobPosting[]> {
  const keyword = str(options.keyword);
  const limit = clampInt(options.limit, 20, 1, 50);
  const location = str(options.location).toLowerCase();
  const jobs: JobPosting[] = [];

  const requests: Array<Promise<void>> = [];
  requests.push(
    (async () => {
      const base = (str(options.remotiveApiBase) || DEFAULT_REMOTIVE_API_BASE).replace(/\/+$/, "");
      const { text } = await pluginRequestText(
        `${base}/api/remote-jobs?search=${encodeURIComponent(keyword)}&limit=${limit}`,
        {
          providerLabel: "Remotive",
          fetchImpl: options.fetchImpl,
          skipPublicUrlCheck: options.skipPublicUrlCheck,
        },
      );
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const rows = Array.isArray(parsed.jobs) ? parsed.jobs : [];
      for (const raw of rows) {
        const item = asRecord(raw);
        if (!item) continue;
        const title = str(item.title);
        const description = plainText(item.description);
        if (!matchKeywords(`${title} ${description}`, splitKeywords(keyword), "all")) continue;
        if (location && !str(item.candidate_required_location).toLowerCase().includes(location)) continue;
        jobs.push({
          id: `remotive:${str(item.id) || shortHash(title)}`,
          title,
          company: str(item.company_name) || "未知公司",
          location: str(item.candidate_required_location) || "Remote",
          salary: str(item.salary) || undefined,
          url: safeHttpsUrl(item.url),
          source: "remotive",
          tags: Array.isArray(item.tags) ? item.tags.map((tag) => str(tag)).filter(Boolean).slice(0, 8) : [],
          publishedAt: str(item.publication_date) || undefined,
        });
      }
    })(),
  );

  if (!options.remoteOnly) {
    requests.push(
      (async () => {
        const base = (str(options.arbeitnowApiBase) || DEFAULT_ARBEITNOW_API_BASE).replace(/\/+$/, "");
        const { text } = await pluginRequestText(`${base}/api/job-board-api`, {
          providerLabel: "Arbeitnow",
          fetchImpl: options.fetchImpl,
          skipPublicUrlCheck: options.skipPublicUrlCheck,
        });
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const rows = Array.isArray(parsed.data) ? parsed.data : [];
        for (const raw of rows) {
          const item = asRecord(raw);
          if (!item) continue;
          const title = str(item.title);
          const description = plainText(item.description);
          if (!matchKeywords(`${title} ${description}`, splitKeywords(keyword), "all")) continue;
          const jobLocation = str(item.location);
          if (location && !jobLocation.toLowerCase().includes(location)) continue;
          jobs.push({
            id: `arbeitnow:${str(item.slug) || shortHash(title)}`,
            title,
            company: str(item.company_name) || "未知公司",
            location: jobLocation || "Remote",
            url: safeHttpsUrl(item.url),
            source: "arbeitnow",
            tags: Array.isArray(item.tags) ? item.tags.map((tag) => str(tag)).filter(Boolean).slice(0, 8) : [],
            publishedAt: str(item.created_at) || undefined,
          });
        }
      })(),
    );
  }

  const settled = await Promise.allSettled(requests);
  const failures = settled.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  if (jobs.length === 0 && failures.length === settled.length) {
    const first = failures[0];
    throw first?.reason instanceof Error ? first.reason : new Error("公共职位源暂时不可用。");
  }
  const seen = new Set<string>();
  return jobs
    .filter((job) => {
      const key = `${job.title}:${job.company}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

export function formatJobPostings(jobs: JobPosting[], limit = 12): string {
  if (jobs.length === 0) return "没有匹配到职位。可以放宽关键词、城市或远程条件后再试。";
  return jobs
    .slice(0, limit)
    .map((job) => `- [${job.source}] ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""}\n  ${job.url}`)
    .join("\n");
}

export function jobSearchLinks(keyword: string, city = "北京"): string {
  return [
    `- BOSS直聘：${bossSearchUrl(keyword, city)}`,
    `- 脉脉：${maimaiSearchUrl(keyword)}`,
  ].join("\n");
}

/* -------------------------------------------------------------------------- */
/* Generic optional JSON price/coupon feed                                    */
/* -------------------------------------------------------------------------- */

export interface PriceFeedItem {
  title?: string;
  price?: number;
  currency?: string;
  url?: string;
  note?: string;
}

/**
 * Optional "bring your own API" adapter used by flight/hotel, coupon and
 * Maimai subscriptions. The contract is deliberately tiny so a user can point
 * it at their own proxy or corporate price service without Heroku knowing it.
 *
 * Accepted shapes:
 *   { price: 399, title: "..." , url: "..." }
 *   { items: [{ price, title, url }, ...] }
 */
export async function readPriceFeed(
  url: string,
  options: { fetchImpl?: typeof fetch; skipPublicUrlCheck?: boolean } = {},
): Promise<PriceFeedItem[]> {
  const { text } = await pluginRequestText(url, {
    providerLabel: "自建价格接口",
    headers: { accept: "application/json" },
    fetchImpl: options.fetchImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("自建价格接口返回了无法解析的 JSON。");
  }
  const root = asRecord(parsed);
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(root?.items) ? root.items : [parsed];
  const items: PriceFeedItem[] = [];
  for (const raw of rows) {
    const item = asRecord(raw);
    if (!item) continue;
    const price = parsePrice(item.price ?? item.amount ?? item.lowestPrice);
    items.push({
      title: str(item.title ?? item.name) || undefined,
      price,
      currency: str(item.currency) || "CNY",
      url: safeHttpsUrl(item.url ?? item.link) || undefined,
      note: str(item.note ?? item.description) || undefined,
    });
  }
  return items;
}
