import { accessOnly, probeAccess } from "../access-probe.js";
import crypto from "node:crypto";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import {
  DEFAULT_PLUGIN_MAX_RETRIES,
  PluginHttpError,
  asRecord,
  clampInt,
  defaultSleep,
  finiteNum,
  localDayString,
  normalizeBaseUrl,
  pluginRequestJson,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

export const DEFAULT_AMAP_API_BASE = "https://restapi.amap.com";

export type AmapMode = "driving" | "transit" | "walking";

export interface AmapFetchOptions {
  /** Supplied by the host only for a bounded set of route calls. */
  routeBatch?: {owner:object; token:object};
  apiBaseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface AmapGeocodeResult {
  kind: "geo" | "regeo";
  location: string;
  formattedAddress: string;
  province?: string;
  city?: string;
  district?: string;
  level?: string;
}

export interface AmapRouteResult {
  mode: AmapMode;
  originInput: string;
  destinationInput: string;
  originCoords: string;
  destinationCoords: string;
  durationMinutes: number;
  durationSeconds: number;
  distanceKm: number;
  distanceMeters: number;
  strategy?: string;
  tolls?: number;
  trafficLights?: number;
  walkingMeters?: number;
  transitCost?: number;
  stepsSummary: string[];
}

export interface AmapPoi {
  id: string;
  name: string;
  type: string;
  address: string;
  location?: string;
  tel?: string;
  cityName?: string;
  adName?: string;
}

function resolveApiKey(config: Record<string, unknown>, explicit?: string): string | undefined {
  const key = str(explicit) || str(config.apiKey) || str(process.env.AMAP_API_KEY);
  return key || undefined;
}

export function normalizeAmapMode(raw: unknown): AmapMode {
  const value = str(raw).toLowerCase();
  if (value === "driving" || value === "transit" || value === "walking") return value;
  return "driving";
}

export function formatAmapMode(mode: AmapMode): string {
  if (mode === "transit") return "公共交通";
  if (mode === "walking") return "步行";
  return "驾车";
}

/**
 * Parse and validate an Amap `"lng,lat"` coordinate string.
 * Longitude must be within [-180, 180], latitude within [-90, 90].
 */
export function parseAmapCoords(raw: unknown): string | undefined {
  const text = str(raw);
  const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text);
  if (!m) return undefined;
  const lng = Number(m[1]);
  const lat = Number(m[2]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return undefined;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return undefined;
  return `${lng},${lat}`;
}

function mapAmapErrorMessage(info: string, infocode: string): string {
  if (infocode === "10001") return `高德地图 API Key 无效（${infocode}：${info}），请检查 Web 服务 Key。`;
  if (infocode === "10003") return `高德地图 API 当日调用量已超限（${infocode}：${info}）。`;
  if (infocode === "10004" || infocode === "10021") return `高德地图 API 请求过于频繁（${infocode}：${info}），请稍后重试。`;
  if (infocode === "10009") return `高德地图 Key 类型不匹配（${infocode}：${info}），请使用「Web 服务」类型 Key。`;
  return `高德地图 API 返回错误（${infocode || "unknown"}：${info || "未知错误"}）`;
}

function redactKey(message: string, key: string): string {
  if (!key) return message;
  return message.replaceAll(key, "[REDACTED]").replaceAll(encodeURIComponent(key), "[REDACTED]");
}

/**
 * Resilient HTTP JSON request against Amap REST API with SSRF check, retries,
 * key injection, secret redaction, and `status === "1"` business envelope validation.
 */
export async function amapRequestJson<T extends Record<string, unknown>>(
  endpointPath: string,
  query: Record<string, string | number | undefined>,
  options: AmapFetchOptions = {},
): Promise<T> {
  const apiKey = str(options.apiKey);
  if (!apiKey) {
    throw new PluginHttpError("尚未配置高德地图 Web 服务 API Key：请在「插件 → 高德地图」填入 apiKey。");
  }

  const base = normalizeBaseUrl(options.apiBaseUrl, DEFAULT_AMAP_API_BASE);
  const params = new URLSearchParams();
  params.set("key", apiKey);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    const text = String(v).trim();
    if (text) params.set(k, text);
  }
  const pathPart = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`;
  const url = `${base}${pathPart}?${params.toString()}`;

  // HTTP failures and a 200 with a QPS rejection share a single retry limit.
  // Each transport retry calls sleepImpl exactly once before sending again.
  const sleep = options.sleepImpl ?? defaultSleep;
  let remaining = clampInt(options.maxRetries, DEFAULT_PLUGIN_MAX_RETRIES, 0, 4);
  const backoff = async (ms: number) => {
    remaining -= 1;
    await sleep(ms);
  };
  try {
    for (let throttle = 0; ; throttle++) {
      const raw = await pluginRequestJson<unknown>(url, {
        method: "GET",
        providerLabel: "高德地图",
        timeoutMs: options.timeoutMs,
        maxRetries: remaining,
        fetchImpl: options.fetchImpl,
        sleepImpl: backoff,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });
      const obj = asRecord(raw);
      if (!obj) throw new PluginHttpError("高德地图返回了无效的响应结构。");
      if (String(obj.status ?? "") === "1") return obj as T;
      const info = str(obj.info) || "未知错误";
      const infocode = String(obj.infocode ?? "").trim();
      if (infocode !== "10021" || remaining <= 0) {
        throw new PluginHttpError(mapAmapErrorMessage(info, infocode));
      }
      // Spread simultaneous route polls over subsequent seconds.
      await backoff(1000 * 2 ** throttle + Math.floor(Math.random() * 500));
    }
  } catch (error) {
    if (error instanceof PluginHttpError) {
      throw new PluginHttpError(redactKey(error.message, apiKey), error.status,
        error.bodySnippet && redactKey(error.bodySnippet, apiKey));
    }
    throw new PluginHttpError(redactKey(error instanceof Error ? error.message : String(error), apiKey));
  }

}

function pickAmapString(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  // Amap returns `[]` for empty fields in many endpoints.
  if (Array.isArray(value)) {
    const first = value.find((entry) => typeof entry === "string" && entry.trim());
    return typeof first === "string" ? first.trim() : undefined;
  }
  return undefined;
}

/**
 * Forward geocode an address (`/v3/geocode/geo`) or reverse geocode `"lng,lat"` (`/v3/geocode/regeo`).
 */
export async function geocodeAmap(
  input: string,
  params: { city?: string } = {},
  options: AmapFetchOptions = {},
): Promise<AmapGeocodeResult> {
  const text = str(input);
  if (!text) {
    throw new PluginHttpError("地理编码需要提供非空地址或经纬度坐标（lng,lat）。");
  }
  const coords = parseAmapCoords(text);
  if (coords) {
    const data = await amapRequestJson<Record<string, unknown>>(
      "/v3/geocode/regeo",
      { location: coords, extensions: "base" },
      options,
    );
    const regeocode = asRecord(data.regeocode);
    const comp = asRecord(regeocode?.addressComponent);
    const formattedAddress = str(regeocode?.formatted_address);
    if (!formattedAddress) {
      throw new PluginHttpError(`未找到坐标 ${coords} 对应的地址信息。`);
    }
    return {
      kind: "regeo",
      location: coords,
      formattedAddress,
      province: pickAmapString(comp?.province),
      city: pickAmapString(comp?.city) ?? pickAmapString(comp?.province),
      district: pickAmapString(comp?.district),
    };
  }

  const data = await amapRequestJson<Record<string, unknown>>(
    "/v3/geocode/geo",
    { address: text, city: str(params.city) || undefined },
    options,
  );
  const geocodes = Array.isArray(data.geocodes) ? data.geocodes : [];
  const first = asRecord(geocodes[0]);
  const location = parseAmapCoords(first?.location);
  if (!first || !location) {
    throw new PluginHttpError(`高德地图未能解析地址「${text}」，请补充城市或提供更具体的地点名称。`);
  }
  return {
    kind: "geo",
    location,
    formattedAddress: str(first.formatted_address) || text,
    province: pickAmapString(first.province),
    city: pickAmapString(first.city) ?? pickAmapString(first.province),
    district: pickAmapString(first.district),
    level: pickAmapString(first.level),
  };
}

type Point = {coords:string;city?:string};
type Lookup = {at:number; result:Promise<Point>};
// One user's store -> one scheduler tick, turn or attempt. Nothing is
// written to disk. No address string, API secret or route payload is kept
// as a key or result. No reuse for direct geocode/POI or connection tests.
const routePoints=new WeakMap<object,WeakMap<object,Map<string,Lookup>>>();
const POINT_AGE_MS=60_000;
const POINT_LIMIT=64;

async function resolvePoint(
  input: string,
  city: string | undefined,
  options: AmapFetchOptions,
): Promise<Point> {
  const direct = parseAmapCoords(input);
  if (direct) return { coords: direct, city };
  const load=async()=>{
    const geo = await geocodeAmap(input, { city }, options);
    return { coords: geo.location, city: city || geo.city };
  };
  const scope=options.routeBatch;
  if(!scope||!str(options.apiKey))return load();
  let batches=routePoints.get(scope.owner);
  if(!batches){batches=new WeakMap();routePoints.set(scope.owner,batches);}
  let points=batches.get(scope.token);
  if(!points){points=new Map();batches.set(scope.token,points);}
  const key=crypto.createHash("sha256").update(JSON.stringify([
    normalizeBaseUrl(options.apiBaseUrl,DEFAULT_AMAP_API_BASE),str(options.apiKey),input,city??"",
    options.skipPublicUrlCheck===true,options.maxRetries,options.timeoutMs,
  ])).digest("hex");
  const at=Date.now();
  for(const [id,p] of points)if(p.at>at||at-p.at>=POINT_AGE_MS)points.delete(id);
  const existing=points.get(key);
  if(existing){
    // A waiter has not sent any request yet. If the leader fails, let it
    // use its own normal lookup budget once, without rejoining the queue.
    try{return await existing.result;}
    catch{return load();}
  }
  if(points.size>=POINT_LIMIT)return load();
  // Coalesce identical concurrent lookups. Evict a failed or malformed
  // response immediately so a later call can try again with its own budget.
  const entry={at,result:load()};
  points.set(key,entry);
  try{return await entry.result;}
  catch(error){
    if(points.get(key)===entry)points.delete(key);
    throw error;
  }
}

export function normalizeAmapRoutePayload(
  raw: Record<string, unknown>,
  meta: { mode: AmapMode; originInput: string; destinationInput: string; originCoords: string; destinationCoords: string },
): AmapRouteResult {
  const route = asRecord(raw.route);
  if (!route) {
    throw new PluginHttpError("高德路线规划未返回 route 数据。");
  }

  if (meta.mode === "transit") {
    const transits = Array.isArray(route.transits) ? route.transits : [];
    const first = asRecord(transits[0]);
    if (!first) {
      throw new PluginHttpError("未找到可用的公共交通换乘方案，请确认已填写正确的城市名称。");
    }
    const durationSeconds = Math.max(0, Math.round(finiteNum(first.duration) ?? 0));
    const distanceMeters = Math.max(0, Math.round(finiteNum(first.distance) ?? finiteNum(route.distance) ?? 0));
    const walkingMeters = finiteNum(first.walking_distance);
    const transitCost = finiteNum(first.cost);
    const segments = Array.isArray(first.segments) ? first.segments : [];
    const stepsSummary: string[] = [];
    for (const seg of segments.slice(0, 6)) {
      const segObj = asRecord(seg);
      const bus = asRecord(segObj?.bus);
      const buslines = Array.isArray(bus?.buslines) ? bus.buslines : [];
      const line = asRecord(buslines[0]);
      if (line && str(line.name)) {
        const dep = str(asRecord(line.departure_stop)?.name);
        const arr = str(asRecord(line.arrival_stop)?.name);
        stepsSummary.push(`${str(line.name)}${dep && arr ? `（${dep} → ${arr}）` : ""}`);
      }
    }
    return {
      ...meta,
      durationSeconds,
      durationMinutes: Math.max(1, Math.round(durationSeconds / 60)),
      distanceMeters,
      distanceKm: Math.round((distanceMeters / 1000) * 10) / 10,
      walkingMeters: walkingMeters !== undefined ? Math.round(walkingMeters) : undefined,
      transitCost: transitCost !== undefined ? Math.round(transitCost * 10) / 10 : undefined,
      stepsSummary,
    };
  }

  const paths = Array.isArray(route.paths) ? route.paths : [];
  const first = asRecord(paths[0]);
  if (!first) {
    throw new PluginHttpError(`未找到可用的${formatAmapMode(meta.mode)}路线方案。`);
  }
  const durationSeconds = Math.max(0, Math.round(finiteNum(first.duration) ?? 0));
  const distanceMeters = Math.max(0, Math.round(finiteNum(first.distance) ?? 0));
  const steps = Array.isArray(first.steps) ? first.steps : [];
  const stepsSummary: string[] = [];
  for (const step of steps.slice(0, 5)) {
    const stepObj = asRecord(step);
    const instruction = str(stepObj?.instruction);
    if (instruction) stepsSummary.push(instruction);
  }
  return {
    ...meta,
    durationSeconds,
    durationMinutes: Math.max(1, Math.round(durationSeconds / 60)),
    distanceMeters,
    distanceKm: Math.round((distanceMeters / 1000) * 10) / 10,
    strategy: str(first.strategy) || undefined,
    tolls: finiteNum(first.tolls),
    trafficLights: finiteNum(first.traffic_lights),
    stepsSummary,
  };
}

/**
 * Query Amap driving, transit, or walking route. Auto-geocodes addresses when not `"lng,lat"`.
 */
export async function queryAmapRoute(
  params: { origin: string; destination: string; mode?: AmapMode | string; city?: string },
  options: AmapFetchOptions = {},
): Promise<AmapRouteResult> {
  const originInput = str(params.origin);
  const destinationInput = str(params.destination);
  if (!originInput || !destinationInput) {
    throw new PluginHttpError("路线规划需要同时提供起点（origin）与终点（destination）。");
  }
  const mode = normalizeAmapMode(params.mode);
  const cityHint = str(params.city) || undefined;

  const originResolved = await resolvePoint(originInput, cityHint, options);
  const destResolved = await resolvePoint(destinationInput, originResolved.city ?? cityHint, options);
  const effectiveCity = cityHint || originResolved.city || destResolved.city;

  const endpoint =
    mode === "transit"
      ? "/v3/direction/transit/integrated"
      : mode === "walking"
        ? "/v3/direction/walking"
        : "/v3/direction/driving";

  const query: Record<string, string | number | undefined> = {
    origin: originResolved.coords,
    destination: destResolved.coords,
  };
  if (mode === "transit") {
    if (!effectiveCity) {
      throw new PluginHttpError("公共交通路线查询需要提供城市（city），请在参数或插件默认城市中配置。");
    }
    query.city = effectiveCity;
  } else if (mode === "driving") {
    query.extensions = "base";
    query.strategy = 0;
  }

  const raw = await amapRequestJson<Record<string, unknown>>(endpoint, query, options);
  return normalizeAmapRoutePayload(raw, {
    mode,
    originInput,
    destinationInput,
    originCoords: originResolved.coords,
    destinationCoords: destResolved.coords,
  });
}

export function normalizeAmapPois(raw: Record<string, unknown>, limit = 10): AmapPoi[] {
  const pois = Array.isArray(raw.pois) ? raw.pois : [];
  const cap = clampInt(limit, 10, 1, 25);
  const out: AmapPoi[] = [];
  const seen = new Set<string>();
  for (const entry of pois) {
    const obj = asRecord(entry);
    if (!obj) continue;
    const id = str(obj.id);
    const name = str(obj.name);
    if (!name) continue;
    const key = id || name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: id || key,
      name,
      type: pickAmapString(obj.type) ?? "",
      address: pickAmapString(obj.address) ?? "",
      location: parseAmapCoords(obj.location),
      tel: pickAmapString(obj.tel),
      cityName: pickAmapString(obj.cityname),
      adName: pickAmapString(obj.adname),
    });
    if (out.length >= cap) break;
  }
  return out;
}

export async function searchAmapPoi(
  params: { keywords: string; city?: string; types?: string; limit?: number },
  options: AmapFetchOptions = {},
): Promise<AmapPoi[]> {
  const keywords = str(params.keywords);
  if (!keywords) {
    throw new PluginHttpError("POI 搜索需要提供非空关键词（keywords）。");
  }
  const offset = clampInt(params.limit, 10, 1, 25);
  const raw = await amapRequestJson<Record<string, unknown>>(
    "/v3/place/text",
    {
      keywords,
      city: str(params.city) || undefined,
      types: str(params.types) || undefined,
      offset,
      page: 1,
      extensions: "base",
    },
    options,
  );
  return normalizeAmapPois(raw, offset);
}

export function buildAmapCommuteDedupeKey(
  origin: string,
  destination: string,
  mode: AmapMode,
  day: string,
  isAlert: boolean,
): string {
  const hash = crypto
    .createHash("sha1")
    .update(`${origin.trim()}|${destination.trim()}|${mode}`)
    .digest("hex")
    .slice(0, 12);
  return `amap:commute:${hash}:${day}:${isAlert ? "alert" : "daily"}`;
}

export async function fetchAmapSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<AmapFetchOptions, "apiBaseUrl" | "apiKey"> = {},
): Promise<SourceItem[]> {
  const origin = str(source.config.origin);
  const destination = str(source.config.destination);
  if (!origin || !destination) {
    throw new PluginHttpError("高德通勤监控缺少必填的起点（origin）或终点（destination）。");
  }
  const mode = normalizeAmapMode(source.config.mode);
  const city = str(source.config.city) || str(pluginConfig.defaultCity) || undefined;
  const maxMinutesRaw = finiteNum(source.config.maxMinutes);
  const maxMinutes = maxMinutesRaw !== undefined && maxMinutesRaw > 0 ? Math.floor(maxMinutesRaw) : undefined;
  const alertOnly = Boolean(source.config.alertOnly);
  const now = options.now ?? new Date();

  const route = await queryAmapRoute(
    { origin, destination, mode, city },
    {
      ...options,
      apiBaseUrl: str(pluginConfig.apiBaseUrl) || undefined,
      apiKey: resolveApiKey(pluginConfig),
    },
  );

  const isAlert = maxMinutes !== undefined && route.durationMinutes >= maxMinutes;
  if (alertOnly && !isAlert) return [];

  const day = localDayString(now);
  const externalId = buildAmapCommuteDedupeKey(origin, destination, mode, day, isAlert);
  const prefix = isAlert ? "[通勤预警]" : "[通勤播报]";
  const modeText = formatAmapMode(mode);
  const title = `${prefix} ${origin} → ${destination}（${modeText} 约 ${route.durationMinutes} 分钟 / ${route.distanceKm} km）`;

  const lines = [
    `出行方式：${modeText}`,
    `预计耗时：${route.durationMinutes} 分钟（${route.distanceKm} 公里）`,
    maxMinutes !== undefined ? `预警阈值：${maxMinutes} 分钟（当前${isAlert ? "已超阈值" : "正常"}）` : "",
    route.strategy ? `推荐策略：${route.strategy}` : "",
    route.trafficLights !== undefined ? `红绿灯数：${route.trafficLights}` : "",
    route.tolls !== undefined && route.tolls > 0 ? `过路费：约 ¥${route.tolls}` : "",
    route.transitCost !== undefined && route.transitCost > 0 ? `票价：约 ¥${route.transitCost}` : "",
    route.stepsSummary.length ? `主要路段：${route.stepsSummary.join(" → ")}` : "",
  ].filter(Boolean);

  return [
    {
      externalId,
      title: title.slice(0, 200),
      url: `https://uri.amap.com/navigation?from=${encodeURIComponent(route.originCoords)}&to=${encodeURIComponent(route.destinationCoords)}&mode=${mode === "transit" ? "bus" : mode === "walking" ? "walk" : "car"}`,
      abstract: lines.join("\n").slice(0, 3_500),
      publishedAt: now.toISOString(),
    },
  ];
}

export async function testAmapConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<AmapFetchOptions, "apiBaseUrl" | "apiKey"> = {},
): Promise<PluginTestResult> {
  const apiKey = resolveApiKey(context.config);
  if (!apiKey) {
    return { ok: false, message: "尚未配置高德地图 Web 服务 API Key：请在插件设置中填入后重试。" };
  }
  try {
    const geo = await geocodeAmap(
      "天安门",
      { city: "北京" },
      {
        ...options,
        apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
        apiKey,
      },
    );
    return {
      ok: true,
      message: `高德地图连接正常（天安门坐标：${geo.location}，${geo.formattedAddress}）`,
      detail: { location: geo.location, formattedAddress: geo.formattedAddress },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export const amapPlugin: PluginManifest = {
  id: "amap",
  name: "高德地图",
  description: "通过高德 Web 服务 API 监测日常通勤路况预警，并支持在对话中查询路线规划、POI 地点与地理编码。",
  icon: "🗺️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "出门前自动预警通勤拥堵耗时，并在对话中随时查驾车/公交/步行路线与周边地点。",
  setupHint: "在高德开放平台控制台创建「Web 服务」应用获取 Key，填入下方后点击测试连接即可启用。",
  fields: [
    {
      key: "apiKey",
      label: "高德 Web 服务 API Key",
      type: "password",
      required: true,
      secret: true,
      placeholder: "在高德开放平台「应用管理 → Web服务」获取",
      hint: "支持环境变量 AMAP_API_KEY；仅保存在本地 config.json，不返回前端。",
    },
    {
      key: "defaultCity",
      label: "默认城市（可选）",
      type: "text",
      placeholder: "例如 北京、上海、杭州",
      hint: "地址解析、POI 搜索与公交路线查询时的默认城市。",
    },
    {
      key: "apiBaseUrl",
      label: "API 地址（可选）",
      type: "url",
      default: DEFAULT_AMAP_API_BASE,
      placeholder: DEFAULT_AMAP_API_BASE,
      hint: "默认 https://restapi.amap.com。",
    },
  ],
  source: {
    types: ["amap"],
    label: "高德通勤路况监控",
    description: "定时查询指定起终点的实时通勤耗时，超出阈值时触发通勤预警。",
    observe: "poll",
    sourceFields: [
      {
        key: "origin",
        label: "起点（地址或 经度,纬度）",
        type: "text",
        required: true,
        placeholder: "例如 北京市朝阳区望京SOHO 或 116.480881,39.989410",
      },
      {
        key: "destination",
        label: "终点（地址或 经度,纬度）",
        type: "text",
        required: true,
        placeholder: "例如 北京西站 或 116.321283,39.894910",
      },
      {
        key: "mode",
        label: "出行方式",
        type: "select",
        default: "driving",
        options: [
          { value: "driving", label: "驾车" },
          { value: "transit", label: "公共交通" },
          { value: "walking", label: "步行" },
        ],
      },
      {
        key: "city",
        label: "所在城市（公交模式推荐填写）",
        type: "text",
        placeholder: "留空则使用插件默认城市",
      },
      {
        key: "maxMinutes",
        label: "预警耗时阈值（分钟，可选）",
        type: "number",
        min: 1,
        max: 600,
        placeholder: "例如 45",
      },
      {
        key: "alertOnly",
        label: "仅超阈值时推送预警",
        type: "boolean",
        default: false,
      },
    ],
    fetch: ({ source, config,store,pollBatch }) => fetchAmapSourceItems(source, config,{
      routeBatch:store&&pollBatch?{owner:store,token:pollBatch}:undefined,
    }),
  },
  tools: [
    {
      name: "amap_route",
      label: "高德路线规划",
      description: "Query driving, public transit, or walking route duration and distance via Amap.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          accessOnly,
          origin: { type: "string", description: "Origin address or 'lng,lat' coordinates (required)" },
          destination: { type: "string", description: "Destination address or 'lng,lat' coordinates (required)" },
          mode: { type: "string", enum: ["driving", "transit", "walking"], description: "Travel mode (default driving)" },
          city: { type: "string", description: "City name (recommended for transit or ambiguous addresses)" },
        },
        required: ["origin", "destination"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const probe = probeAccess(args.accessOnly, "高德地图", resolveApiKey(context.config) ? [] : ["Web 服务 API Key"]);
          if (probe) return probe;
          const route = await queryAmapRoute(
            {
              origin: str(args.origin),
              destination: str(args.destination),
              mode: str(args.mode) || "driving",
              city: str(args.city) || str(context.config.defaultCity) || undefined,
            },
            {
              routeBatch:context.routeBatch?{owner:context.store,token:context.routeBatch}:undefined,
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              apiKey: resolveApiKey(context.config),
            },
          );
          const lines = [
            `高德${formatAmapMode(route.mode)}路线：${route.originInput} → ${route.destinationInput}`,
            `- 预计耗时：${route.durationMinutes} 分钟`,
            `- 距离：${route.distanceKm} km`,
            route.strategy ? `- 策略：${route.strategy}` : "",
            route.tolls !== undefined && route.tolls > 0 ? `- 过路费：约 ¥${route.tolls}` : "",
            route.transitCost !== undefined && route.transitCost > 0 ? `- 票价：约 ¥${route.transitCost}` : "",
            route.stepsSummary.length ? `- 关键步骤：${route.stepsSummary.join(" → ")}` : "",
          ].filter(Boolean);
          return toolOk(lines.join("\n"));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "amap_search_poi",
      label: "高德地点搜索",
      description: "Search places/POIs by keywords and optional city using Amap Place Text API.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          accessOnly,
          keywords: { type: "string", description: "POI search keywords (required)" },
          city: { type: "string", description: "Optional city filter" },
          types: { type: "string", description: "Optional Amap POI type code" },
          limit: { type: "number", description: "Max results (1-25, default 10)" },
        },
        required: ["keywords"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const probe = probeAccess(args.accessOnly, "高德地图", resolveApiKey(context.config) ? [] : ["Web 服务 API Key"]);
          if (probe) return probe;
          const pois = await searchAmapPoi(
            {
              keywords: str(args.keywords),
              city: str(args.city) || str(context.config.defaultCity) || undefined,
              types: str(args.types) || undefined,
              limit: clampInt(args.limit, 10, 1, 25),
            },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              apiKey: resolveApiKey(context.config),
            },
          );
          if (!pois.length) return toolOk(`高德地图未找到与「${str(args.keywords)}」相关的地点。`);
          const lines = pois.map((poi, idx) => {
            const addr = [poi.cityName, poi.adName, poi.address].filter(Boolean).join(" ");
            const loc = poi.location ? ` [${poi.location}]` : "";
            return `${idx + 1}. ${poi.name}${poi.type ? `（${poi.type.split(";")[0]}）` : ""}${loc}${addr ? ` — ${addr}` : ""}${poi.tel ? ` · ${poi.tel}` : ""}`;
          });
          return toolOk(`高德 POI 搜索结果（共 ${pois.length} 条）：\n${lines.join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "amap_geocode",
      label: "高德地理编码",
      description: "Geocode an address to 'lng,lat' coordinates, or reverse-geocode 'lng,lat' to a structured address.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          accessOnly,
          input: { type: "string", description: "Address text or 'lng,lat' coordinate string (required)" },
          city: { type: "string", description: "Optional city hint for forward geocoding" },
        },
        required: ["input"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const probe = probeAccess(args.accessOnly, "高德地图", resolveApiKey(context.config) ? [] : ["Web 服务 API Key"]);
          if (probe) return probe;
          const res = await geocodeAmap(
            str(args.input),
            { city: str(args.city) || str(context.config.defaultCity) || undefined },
            {
              apiBaseUrl: str(context.config.apiBaseUrl) || undefined,
              apiKey: resolveApiKey(context.config),
            },
          );
          const area = [res.province, res.city, res.district].filter(Boolean).join(" ");
          return toolOk(
            `${res.kind === "regeo" ? "逆地理编码" : "地理编码"}结果：\n- 地址：${res.formattedAddress}\n- 坐标：${res.location}${area ? `\n- 区域：${area}` : ""}`+
              (res.kind==="regeo"?"":"\n- 匹配级别："+(res.level||"接口未提供")+"（不代表米级定位精度）"),
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【高德地图插件】可用工具：amap_route（驾车/公交/步行路线耗时与距离）、amap_search_poi（搜索地点 POI）、amap_geocode（地址与经纬度互转）。汇报通勤路况时突出预计耗时、距离、是否超阈值及关键路段。",
  chatHint: "查询高德地图路线耗时、搜索周边 POI 地点与地址坐标互转。",
  test: (context) => testAmapConnection(context),
  onConfigChanged: ({store})=>{routePoints.delete(store);},
};
