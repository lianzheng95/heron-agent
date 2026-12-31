/**
 * Shared building blocks for Heron's consumer-life plugins (travel, food,
 * shopping, jobs).
 *
 * Why this file exists: the Chinese consumer platforms split into two very
 * different worlds.
 *
 * - A few, such as 12306, provide public query endpoints.
 *   Shopping on JD and Taobao uses the local browser session.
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
import type { PluginToolContext } from "../../types.js";
import {
  asRecord,
  clampInt,
  finiteNum,
  PluginHttpError,
  pluginRequestText,
  str,
  toolFail,
  toolOk,
} from "../../http-kit.js";

export { asRecord, clampInt, finiteNum, pluginRequestText, str, toolFail, toolOk };

export const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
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
    北京: "101010100",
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

export function bossJobUrl(encryptJobId: string, fallback?: string): string {
  return /^[A-Za-z0-9_-]+$/.test(encryptJobId)
    ? `https://www.zhipin.com/job_detail/${encryptJobId}.html`
    : fallback ?? bossSearchUrl(encryptJobId);
}

export function maimaiSearchUrl(keyword: string): string {
  return `https://maimai.cn/web/search_center?type=feed&highlight=true&query=${encodeURIComponent(keyword.trim())}`;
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
  routeBatch?: object;
  exactStations?: boolean;
  sleepImpl?: (ms:number)=>Promise<void>;
  from: string;
  to: string;
  date: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
}

// Read the public page as data only. Never execute a script or follow an
// arbitrary target from HTML. Anonymous cookies live for one same-site lookup.
async function railSession(base:string,query:RailQuery){
  if(base!==DEFAULT_RAIL_API_BASE)return;
  const init=await pluginRequestText(base+"/otn/leftTicket/init",{
    providerLabel:"铁路12306",fetchImpl:query.fetchImpl,skipPublicUrlCheck:query.skipPublicUrlCheck,
    timeoutMs:6500,maxRetries:0,maxRedirects:0,
  });
  const match=/\bCLeftTicketUrl\s*=\s*["']leftTicket\/(query[A-Z]?)["']/.exec(init.text);
  if(!match){
    if(/验证码|访问受限|请求过于频繁|访问频繁|captcha/i.test(init.text))
      throw new PluginHttpError("12306 暂时限制访问，等待下一次调度。",403);
    return;
  }
  const cookie=init.headers.getSetCookie().map(v=>v.split(";")[0].trim())
    .filter(pair=>/^[\w.-]+=[^;\r\n\s]+$/.test(pair)).join("; ");
  return {endpoint:match[1],cookie};
}

// Only remember exhausted failures, scoped to this route/date and this
// worker or foreground turn. Every new observation gets a fresh read.
const failedRailQueries=new WeakMap<object,Set<string>>();
export async function queryRailTickets(query: RailQuery): Promise<{ tickets: RailTicket[]; stations: RailStation[] }> {
  const apiBase = (str(query.apiBase) || DEFAULT_RAIL_API_BASE).replace(/\/+$/, "");
  const fingerprint=JSON.stringify([apiBase,str(query.from),str(query.to),query.date]);
  if(query.routeBatch&&failedRailQueries.get(query.routeBatch)?.has(fingerprint))
    throw new Error("本次同线路同日期的 12306 查询已连续失败，无法确认余票。停止重复请求，勿将失败记作无票或无变化。");
  if (!isValidIsoDate(query.date)) throw new Error("乘车日期必须是 YYYY-MM-DD。");
  const referer=apiBase+"/otn/leftTicket/init";
  let stations:RailStation[]=Object.entries(STATION_ALIASES).map(([name,code])=>({name,code,pinyin:""}));
  if(![query.from,query.to].every(n=>stations.some(s=>s.name===n||s.code===n))){
    const stationText=await pluginRequestText(`${apiBase}/otn/resources/js/framework/station_name.js?station_version=1.0`,{
      providerLabel:"铁路12306",headers:{referer},fetchImpl:query.fetchImpl,skipPublicUrlCheck:query.skipPublicUrlCheck,
      timeoutMs:6000,maxRetries:0,
    });
    stations=parseStationList(stationText.text);
  }
  const stationNames = new Map(stations.map((station) => [station.code, station.name]));
  const resolve=(raw:string)=>query.exactStations?
    stations.find(s=>s.code===raw||s.name===raw)?.code:resolveRailStation(raw,stations);
  const fromCode = resolve(query.from);
  const toCode = resolve(query.to);
  if (!fromCode) throw new Error(`无法识别出发站「${query.from}」，请填写 12306 站名（如 北京南）或三字码。`);
  if (!toCode) throw new Error(`无法识别到达站「${query.to}」，请填写 12306 站名（如 上海虹桥）或三字码。`);

  const params = new URLSearchParams({
    "leftTicketDTO.train_date": query.date,
    "leftTicketDTO.from_station": fromCode,
    "leftTicketDTO.to_station": toCode,
    purpose_codes: "ADULT",
  });
  let lastError: unknown;
  const pause=query.sleepImpl??((ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
  const legacy=["query","queryZ","queryA","queryB"];
  let session:Awaited<ReturnType<typeof railSession>>;
  for(let attempt=0;attempt<(apiBase===DEFAULT_RAIL_API_BASE?3:legacy.length);attempt++){
    if(attempt)await pause(800*2**(attempt-1));
    try {
      if(!attempt||session)session=await railSession(apiBase,query);
      const endpoint=session?.endpoint??legacy[attempt];
      const { text } = await pluginRequestText(`${apiBase}/otn/leftTicket/${endpoint}?${params.toString()}`, {
        providerLabel: "铁路12306",
        timeoutMs:7500,maxRetries:0,maxRedirects:0,
        headers: {
          accept: "application/json, text/javascript, */*; q=0.01",
          referer,...(session?.cookie?{cookie:session.cookie}:{}),
        },
        fetchImpl: query.fetchImpl,
        skipPublicUrlCheck: query.skipPublicUrlCheck,
      });
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        if(/验证码|访问受限|请求过于频繁|访问频繁|captcha/i.test(text))
          throw new PluginHttpError("12306 暂时限制访问，等待下一次调度。",403);
        throw new Error("12306 返回了非 JSON 响应，请稍后重试。");
      }
      const data = asRecord(parsed?.data);
      if(parsed?.status===false||!Array.isArray(data?.result))
        throw new Error("12306 返回的余票数据格式异常，无法确认余票。");
      const rows = data.result;
      if(query.exactStations&&rows.some(row=>typeof row!=="string"||!["Y","N"].includes(row.split("|")[11])))
        throw new Error("12306 购票标志格式异常，无法确认可买状态。");
      const tickets = rows
        .map((row) => parseRailRow(String(row), stationNames))
        .filter((ticket): ticket is RailTicket => Boolean(ticket));
      if(tickets.length!==rows.length)throw new Error("12306 车次记录格式异常，无法确认完整余票。");
      const route=query.exactStations?tickets.filter(t=>
        (t.fromStation===stationNames.get(fromCode)||t.fromStation===fromCode)&&
        (t.toStation===stationNames.get(toCode)||t.toStation===toCode)):tickets;
      if(query.exactStations&&!route.length)throw new Error("未取得精确匹配两站的车次，无法判断余票。");
      return { tickets:route, stations };
    } catch (error) {
      lastError = error;
      if(error instanceof PluginHttpError&&[400,401,403,429].includes(error.status??0))break;
    }
  }
  if(query.routeBatch){
    const failed=failedRailQueries.get(query.routeBatch)??new Set<string>();
    failed.add(fingerprint);
    failedRailQueries.set(query.routeBatch,failed);
  }
  const reason=lastError instanceof PluginHttpError?"12306 请求未成功"+(lastError.status?"（HTTP "+lastError.status+"）":"")+"。":
    lastError instanceof Error?lastError.message:"12306 余票查询失败。";
  throw new Error(reason+" 无法确认余票。请停止本次重复查询，等待下次调度或通过 12306 官方渠道核实。");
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
  remote?: boolean;
}

// A handoff URL lets the user search. It does not identify a vacancy.
export function jobSourceUrl(value: unknown, fallback: string): string {
  const url = safeHttpsUrl(value);
  if (!url || /[\s<>\\]/.test(url)) return fallback;
  try {
    const parsed = new URL(url);
    return parsed.username || parsed.password ? fallback : url;
  } catch {
    return fallback;
  }
}

export function jobLinkLabel(url: string): string {
  if (!jobSourceUrl(url, "")) return "职位链接未提供";
  const link = new URL(url);
  if ((link.hostname === "www.zhipin.com" && /^\/web\/geek\/job\/?$/.test(link.pathname)) ||
      (link.hostname === "maimai.cn" && /^\/web\/search(?:_center)?\/?$/.test(link.pathname))) {
    return "检索入口（非岗位详情）";
  }
  return (link.origin === "https://maimai.cn" && /^\/n\/job\/geo\/[\w-]+$/.test(link.pathname)) ||
    (link.origin === "https://www.zhipin.com" && /^\/job_detail\/[\w-]+\.html$/.test(link.pathname))
    ? "岗位详情" : "来源链接";
}

export function handoffRoles(requested: string, targetRoles: string[]): string[] {
  if (requested) return [requested];
  return targetRoles.length ? targetRoles.slice(0, 3) : ["目标岗位"];
}

// Only infer a missing keyword for a local handoff created by this plugin.
// A monitor may have several sources on the same platform. Never take the
// first source or extract a query from the title, abstract or URL.
export function monitorHandoff(ctx: PluginToolContext, platform: "boss" | "maimai", city: string,
  resume: { targetRoles: string[]; preferredCities: string[] }) {
  if (!ctx.taskId || !ctx.monitorId || !ctx.runId) return;
  const stale = { error: "无法核对本次检索提醒对应的来源与方向，未生成检索入口。" } as const;
  const task = ctx.store.getTask(ctx.taskId);
  if (!task) return stale;
  if (task.triggerKind !== "monitor" || task.instruction || task.scheduleId ||
      !task.externalId.startsWith(platform + "-handoff:")) return;
  const monitor = ctx.store.getMonitor(ctx.monitorId);
  const source = ctx.store.getSource(task.sourceId);
  if (ctx.pluginId !== platform || task.runId !== ctx.runId || task.status !== "running" ||
      !task.eventId || task.monitorId !== ctx.monitorId || !monitor?.enabled ||
      !source || source.type !== platform || !monitor.sourceIds.includes(source.id) ||
      task.url !== ctx.taskUrl) return stale;
  const keyword = str(source.config.keyword) || resume.targetRoles[0];
  const target = str(source.config.city) || resume.preferredCities[0] || "北京";
  const identity = /^(?:boss|maimai)-handoff:\d{4}-\d{2}-\d{2}:(.+)$/.exec(task.externalId);
  if (!keyword || (city && city !== target) || identity?.[1] !== keyword + ":" + target) return stale;
  const expected = platform === "boss" ? bossSearchUrl(keyword, target) : maimaiSearchUrl(keyword + " " + target);
  return expected === task.url ? { keyword, city: target } : stale;
}

export function checkedPostings(rows: unknown[], jobs: JobPosting[]): JobPosting[] {
  if (rows.length && !jobs.length) throw new Error("职位列表中没有可识别的岗位名称。");
  return jobs;
}

// Explicit failure markers take precedence over a placeholder empty list.
// Never put an upstream error message or authentication payload in a draft.
export function jobResponse(value: unknown): Record<string, unknown> {
  const data = asRecord(value);
  if (!data || data.ok === false || data.success === false || data.error === true ||
      str(data.error) || asRecord(data.error)) {
    throw new Error("职位源未返回有效的查询结果。");
  }
  return data;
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
  jobResponse(root);
  const data = jobResponse(root.zpData ?? root.data);
  const list = Array.isArray(data.jobList) ? data.jobList : Array.isArray(data.list) ? data.list : undefined;
  if (!list) throw new Error("BOSS 直聘未返回可识别的职位列表。");
  const jobs: JobPosting[] = [];
  for (const raw of list) {
    const item = asRecord(raw);
    if (!item) continue;
    const title = str(item.jobName) || str(item.title);
    if (!title) continue;
    const encrypted = str(item.encryptJobId) || str(item.encryptJobID);
    const jobId = encrypted || str(item.jobId);
    jobs.push({
      id: jobId || shortHash(`${title}:${str(item.brandName)}`),
      title,
      company: str(item.brandName ?? item.companyName) || "未知公司",
      location: str(item.cityName) || str(item.locationName) || str(item.location) || "地点未提供",
      salary: str(item.salaryDesc) || undefined,
      url: bossJobUrl(encrypted, jobSourceUrl(item.url, bossSearchUrl(options.keyword, city))),
      source: "boss",
      tags: Array.isArray(item.skills) ? item.skills.map((tag) => str(tag)).filter(Boolean) : [],
      publishedAt: new Date().toISOString(),
    });
  }
  return checkedPostings(list, jobs);
}

export interface PublicJobSearchOptions {
  provider?: "remotive" | "arbeitnow";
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

export type JobPool={jobs:JobPosting[];sources:{name:"remotive"|"arbeitnow";ok:boolean;matches:number}[]};

// Keep provider response order separate from network completion order.
// Score/filter the whole fetched sample before applying an output limit.
export async function collectPublicJobs(options: PublicJobSearchOptions): Promise<JobPool> {
  const keyword = str(options.keyword);
  const limit = clampInt(options.limit, 20, 1, 50);
  const location = str(options.location).toLowerCase();
  const remotive:JobPosting[]=[],arbeitnow:JobPosting[]=[];
  if (options.provider && !["remotive","arbeitnow"].includes(options.provider)) throw Error("未知职位源");
  const requests: Array<Promise<void>> = [];
  const batches: {name:"remotive"|"arbeitnow";rows:JobPosting[]}[]=[];
  if(options.provider!=="arbeitnow"){
    // Preserve the single-provider request even when it returns no matches.
    batches.push({name:"remotive",rows:remotive});
    requests.push((async () => {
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
      if(!Array.isArray(parsed.jobs))throw Error("Remotive 返回缺少职位列表");
      const rows = parsed.jobs;
      for (const raw of rows) {
        const item = asRecord(raw);
        if (!item) continue;
        const title = str(item.title);
        const description = plainText(item.description);
        if (!matchKeywords(`${title} ${description} ${str(item.category)} ${Array.isArray(item.tags)?item.tags.join(" "):""}`, splitKeywords(keyword), "all")) continue;
        if (location && !str(item.candidate_required_location).toLowerCase().includes(location)) continue;
        if(!title)continue;
        const originalId=typeof item.id==="number"&&Number.isSafeInteger(item.id)?String(item.id):str(item.id);
        remotive.push({
          id: `remotive:${originalId || shortHash(JSON.stringify([title,item.company_name,item.candidate_required_location,item.url]))}`,
          title,
          company: str(item.company_name) || "未知公司",
          location: str(item.candidate_required_location) || "地点未提供",
          remote:true,
          salary: str(item.salary) || undefined,
          url: safeHttpsUrl(item.url),
          source: "remotive",
          tags: Array.isArray(item.tags) ? item.tags.map((tag) => str(tag)).filter(Boolean).slice(0, 8) : [],
          publishedAt: str(item.publication_date) || undefined,
        });
      }
    })());
  }
  if (options.provider==="arbeitnow"||(!options.provider&&!options.remoteOnly)) {
    batches.push({name:"arbeitnow",rows:arbeitnow});
    requests.push(
      (async () => {
        const base = (str(options.arbeitnowApiBase) || DEFAULT_ARBEITNOW_API_BASE).replace(/\/+$/, "");
        const { text } = await pluginRequestText(`${base}/api/job-board-api`, {
          providerLabel: "Arbeitnow",
          fetchImpl: options.fetchImpl,
          skipPublicUrlCheck: options.skipPublicUrlCheck,
        });
        const parsed = JSON.parse(text) as Record<string, unknown>;
        if(!Array.isArray(parsed.data))throw Error("Arbeitnow 返回缺少职位列表");
        const rows = parsed.data;
        for (const raw of rows) {
          const item = asRecord(raw);
          if (!item) continue;
          const title = str(item.title);
          const description = plainText(item.description);
          if (!matchKeywords(`${title} ${description}`, splitKeywords(keyword), "all")) continue;
          if(options.remoteOnly && item.remote!==true)continue;
          const jobLocation = str(item.location);
          if (location && !jobLocation.toLowerCase().includes(location)) continue;
          if(!title)continue;
          const published=typeof item.created_at==="number"?new Date(item.created_at*1000):undefined;
          arbeitnow.push({
            id: `arbeitnow:${str(item.slug) || shortHash(JSON.stringify([title,item.company_name,jobLocation,item.url]))}`,
            title,
            company: str(item.company_name) || "未知公司",
            location: jobLocation || (item.remote===true?"Remote":"地点未提供"),
            remote:typeof item.remote==="boolean"?item.remote:undefined,
            url: safeHttpsUrl(item.url),
            source: "arbeitnow",
            tags: Array.isArray(item.tags) ? item.tags.map((tag) => str(tag)).filter(Boolean).slice(0, 8) : [],
            publishedAt: published&&Number.isFinite(published.getTime())?published.toISOString():str(item.created_at)||undefined,
          });
        }
      })(),
    );
  }

  const settled = await Promise.allSettled(requests);
  const failures = settled.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failures.length === settled.length) {
    const first = failures[0];
    throw first?.reason instanceof Error ? first.reason : new Error("公共职位源暂时不可用。");
  }
  const sources:JobPool["sources"]=settled.map((result,i)=>({
    name:batches[i].name,ok:result.status==="fulfilled",
    matches:result.status==="fulfilled"?batches[i].rows.length:0,
  }));
  const ids=new Set<string>(),urls=new Set<string>();
  const jobs=sources.flatMap((s,i)=>s.ok?batches[i].rows:[]).filter(job=>{
    // A shared title and company alone do not establish identical vacancies.
    if(ids.has(job.id)||job.url&&urls.has(job.url))return false;
    ids.add(job.id);
    if(job.url)urls.add(job.url);
    return true;
  });
  return {jobs,sources};
}

export async function searchPublicJobs(options: PublicJobSearchOptions): Promise<JobPosting[]> {
  return (await collectPublicJobs(options)).jobs.slice(0,clampInt(options.limit,20,1,50));
}

export function formatJobPostings(jobs: JobPosting[], limit = 12): string {
  if (jobs.length === 0) return "没有匹配到职位。可以放宽关键词、城市或远程条件后再试。";
  return jobs
    .slice(0, limit)
    .map((job) => `- [${job.source}] ${job.title} · ${job.company} · ${job.location}${job.salary ? ` · ${job.salary}` : ""} · 远程标志 ${job.remote===undefined?"未注明":job.remote?"是":"否"} · ID ${job.id}${job.tags.length?" · 标签 "+job.tags.join("、"):""}${job.publishedAt ? ` · 发布 ${job.publishedAt}` : ""}\n  ${job.url}`)
    .join("\n");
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
