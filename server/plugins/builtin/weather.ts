import { createHash } from "node:crypto";
import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";

export const DEFAULT_FORECAST_API_BASE = "https://api.open-meteo.com";
export const DEFAULT_GEOCODING_API_BASE = "https://geocoding-api.open-meteo.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export interface WeatherFetchOptions {
  forecastApiBase?: string;
  geocodingApiBase?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface ResolvedLocation {
  name: string;
  latitude: number;
  longitude: number;
  timezone?: string;
}

export interface WeatherCurrent {
  temperatureC?: number;
  apparentTemperatureC?: number;
  humidityPct?: number;
  precipitationMm?: number;
  windKmh?: number;
  weatherCode?: number;
  condition: string;
  time?: string;
}

export interface WeatherDayForecast {
  date: string;
  weatherCode?: number;
  condition: string;
  tempMaxC?: number;
  tempMinC?: number;
  precipitationSumMm?: number;
  precipitationProbPct?: number;
  windMaxKmh?: number;
}

export interface WeatherReport {
  location: ResolvedLocation;
  current: WeatherCurrent;
  daily: WeatherDayForecast[];
}

export interface WeatherAlertThresholds {
  highTempC?: number;
  lowTempC?: number;
  rainMm?: number;
  windKmh?: number;
}

export class WeatherApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "WeatherApiError";
    this.status = status;
  }
}

const geocodeCache = new Map<string, ResolvedLocation>();

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function finiteNum(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

// Preserve a measured zero. Never interpret a blank, out-of-range reading
// or an explicitly incompatible unit as one of the requested measurements.
function measurement(raw:unknown,units:Record<string,unknown>|undefined,key:string,unit:string,min:number,max=Infinity){
  const value=finiteNum(raw);
  if(value===undefined||value<min||value>max)return;
  if(units&&key in units&&units[key]!==unit)return;
  return value;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = finiteNum(value);
  if (parsed === undefined) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBase(raw: unknown, fallback: string): string {
  return (str(raw) || fallback).replace(/\/+$/, "");
}

/** Map Open-Meteo WMO weather interpretation codes to Chinese descriptions. */
export function describeWmoCode(code: number | undefined): string {
  if (code === undefined || !Number.isFinite(code)) return "未知";
  const c = Math.trunc(code);
  if (c === 0) return "晴";
  if (c === 1) return "大部晴朗";
  if (c === 2) return "局部多云";
  if (c === 3) return "阴";
  if (c === 45 || c === 48) return "雾";
  if (c === 51 || c === 53 || c === 55) return "毛毛雨";
  if (c === 56 || c === 57) return "冻毛毛雨";
  if (c === 61) return "小雨";
  if (c === 63) return "中雨";
  if (c === 65) return "大雨";
  if (c === 66 || c === 67) return "冻雨";
  if (c === 71) return "小雪";
  if (c === 73) return "中雪";
  if (c === 75) return "大雪";
  if (c === 77) return "雪粒";
  if (c === 80) return "小阵雨";
  if (c === 81) return "中阵雨";
  if (c === 82) return "强阵雨";
  if (c === 85 || c === 86) return "阵雪";
  if (c === 95) return "雷暴";
  if (c === 96 || c === 99) return "强雷暴伴冰雹";
  return `气象码 ${c}`;
}

export function isSevereWmoCode(code: number | undefined): boolean {
  if (code === undefined || !Number.isFinite(code)) return false;
  const c = Math.trunc(code);
  return c === 65 || c === 66 || c === 67 || c === 75 || c === 82 || c === 86 || c >= 95;
}

/** Parse `"lat,lon"` coordinate pair if present and within valid WGS84 bounds. */
export function parseCoordinates(raw: string): { latitude: number; longitude: number } | undefined {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(raw);
  if (!match) return undefined;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new WeatherApiError("经纬度超出有效范围（纬度 -90~90，经度 -180~180）。");
  }
  return { latitude, longitude };
}

export function resolveLocationFromContext(
  context: Pick<PluginToolContext, "config" | "store">,
  explicit?: unknown,
): string {
  const direct = str(explicit);
  if (direct) return direct;
  const fromConfig = str(context.config.defaultLocation);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "weather") continue;
    const fromSource = str(source.config.location);
    if (fromSource) return fromSource;
  }
  return "";
}

/**
 * Resilient HTTP GET against Open-Meteo endpoints with SSRF guard, timeout,
 * bounded retry on transient 5xx/429/network failures, and clear Chinese errors.
 */
export async function weatherRequestJson<T>(url: string, options: WeatherFetchOptions = {}): Promise<T> {
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: "GET",
        headers: { accept: "application/json", "user-agent": USER_AGENT },
        timeoutMs,
        providerLabel: "气象接口",
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new WeatherApiError(`气象接口返回了无法解析的 JSON（HTTP ${response.status}）`, response.status);
        }
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new WeatherApiError("Open-Meteo 请求过于频繁（HTTP 429），请稍后重试。", 429);
      }

      throw new WeatherApiError(`气象接口请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof WeatherApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new WeatherApiError(`连接气象接口失败：${msg}`);
}

export async function geocodeLocation(
  rawLocation: string,
  options: WeatherFetchOptions = {},
): Promise<ResolvedLocation> {
  const clean = str(rawLocation);
  if (!clean) throw new WeatherApiError("需要提供城市名或经纬度（例如 北京 / Shanghai / 39.90,116.40）。");

  const coords = parseCoordinates(clean);
  if (coords) {
    return {
      name: `${coords.latitude.toFixed(2)},${coords.longitude.toFixed(2)}`,
      latitude: coords.latitude,
      longitude: coords.longitude,
    };
  }

  const base = normalizeBase(options.geocodingApiBase, DEFAULT_GEOCODING_API_BASE);
  const cacheKey = `${base}:${clean.toLowerCase()}`;
  if (!options.fetchImpl) {
    const cached = geocodeCache.get(cacheKey);
    if (cached) return cached;
  }

  const params = new URLSearchParams({ name: clean, count: "1", language: "zh", format: "json" });
  const data = await weatherRequestJson<{ results?: Array<Record<string, unknown>> }>(
    `${base}/v1/search?${params.toString()}`,
    options,
  );
  const first = Array.isArray(data?.results) ? asRecord(data.results[0]) : undefined;
  const lat = finiteNum(first?.latitude);
  const lon = finiteNum(first?.longitude);
  if (!first || lat === undefined || lon === undefined) {
    throw new WeatherApiError(`找不到城市「${clean}」的地理坐标，请尝试英文名或经纬度（如 39.90,116.40）。`);
  }
  const labelParts = [str(first.name), str(first.admin1), str(first.country)].filter(Boolean);
  const resolved: ResolvedLocation = {
    name: [...new Set(labelParts)].join(" · ") || clean,
    latitude: lat,
    longitude: lon,
    timezone: str(first.timezone) || undefined,
  };
  if (!options.fetchImpl) geocodeCache.set(cacheKey, resolved);
  return resolved;
}

export function normalizeWeatherReport(location: ResolvedLocation, raw: unknown): WeatherReport {
  const root = asRecord(raw);
  if (!root) throw new WeatherApiError("气象接口返回数据格式异常。");

  const curr = asRecord(root.current) ?? {};
  const currentUnits=asRecord(root.current_units);
  const dailyUnits=asRecord(root.daily_units);
  const currCode = finiteNum(curr.weather_code);
  const current: WeatherCurrent = {
    temperatureC: measurement(curr.temperature_2m,currentUnits,"temperature_2m","°C",-273.15),
    apparentTemperatureC: measurement(curr.apparent_temperature,currentUnits,"apparent_temperature","°C",-273.15),
    humidityPct: measurement(curr.relative_humidity_2m,currentUnits,"relative_humidity_2m","%",0,100),
    precipitationMm: measurement(curr.precipitation,currentUnits,"precipitation","mm",0),
    windKmh: measurement(curr.wind_speed_10m,currentUnits,"wind_speed_10m","km/h",0),
    weatherCode: currCode,
    condition: describeWmoCode(currCode),
    time: str(curr.time) || undefined,
  };

  const dailyRaw = asRecord(root.daily) ?? {};
  const dates = Array.isArray(dailyRaw.time) ? dailyRaw.time : [];
  const codes = Array.isArray(dailyRaw.weather_code) ? dailyRaw.weather_code : [];
  const maxTemps = Array.isArray(dailyRaw.temperature_2m_max) ? dailyRaw.temperature_2m_max : [];
  const minTemps = Array.isArray(dailyRaw.temperature_2m_min) ? dailyRaw.temperature_2m_min : [];
  const precipSums = Array.isArray(dailyRaw.precipitation_sum) ? dailyRaw.precipitation_sum : [];
  const precipProbs = Array.isArray(dailyRaw.precipitation_probability_max) ? dailyRaw.precipitation_probability_max : [];
  const windMaxs = Array.isArray(dailyRaw.wind_speed_10m_max) ? dailyRaw.wind_speed_10m_max : [];

  const daily: WeatherDayForecast[] = [];
  for (let i = 0; i < dates.length; i += 1) {
    const date = str(dates[i]);
    if (!date) continue;
    const code = finiteNum(codes[i]);
    daily.push({
      date,
      weatherCode: code,
      condition: describeWmoCode(code),
      tempMaxC: measurement(maxTemps[i],dailyUnits,"temperature_2m_max","°C",-273.15),
      tempMinC: measurement(minTemps[i],dailyUnits,"temperature_2m_min","°C",-273.15),
      precipitationSumMm: measurement(precipSums[i],dailyUnits,"precipitation_sum","mm",0),
      precipitationProbPct: measurement(precipProbs[i],dailyUnits,"precipitation_probability_max","%",0,100),
      windMaxKmh: measurement(windMaxs[i],dailyUnits,"wind_speed_10m_max","km/h",0),
    });
  }

  return {
    location: { ...location, timezone: str(root.timezone) || location.timezone },
    current,
    daily,
  };
}

/** Evaluate weather alerts for today & tomorrow against configurable thresholds. */
export function evaluateWeatherAlerts(
  report: WeatherReport,
  thresholds: WeatherAlertThresholds = {},
): string[] {
  const highTempC = finiteNum(thresholds.highTempC) ?? 35;
  const lowTempC = finiteNum(thresholds.lowTempC) ?? 0;
  const rainMm = finiteNum(thresholds.rainMm) ?? 10;
  const windKmh = finiteNum(thresholds.windKmh) ?? 45;

  const alerts: string[] = [];
  for (const day of report.daily.slice(0, 2)) {
    const label = day.date;
    if (isSevereWmoCode(day.weatherCode)) {
      alerts.push(`${label} 恶劣天气预警：${day.condition}`);
    }
    if (day.tempMaxC !== undefined && day.tempMaxC >= highTempC) {
      alerts.push(`${label} 高温提醒：最高 ${day.tempMaxC.toFixed(1)}°C（≥${highTempC}°C）`);
    }
    if (day.tempMinC !== undefined && day.tempMinC <= lowTempC) {
      alerts.push(`${label} 低温提醒：最低 ${day.tempMinC.toFixed(1)}°C（≤${lowTempC}°C）`);
    }
    if (
      (day.precipitationSumMm !== undefined && day.precipitationSumMm >= rainMm) ||
      (day.precipitationProbPct !== undefined && day.precipitationProbPct >= 70 && (day.precipitationSumMm ?? 0) >= 2)
    ) {
      const mmText = day.precipitationSumMm !== undefined ? `${day.precipitationSumMm.toFixed(1)}mm` : "";
      const probText = day.precipitationProbPct !== undefined ? `概率 ${Math.round(day.precipitationProbPct)}%` : "";
      alerts.push(`${label} 降水提醒：${[mmText, probText].filter(Boolean).join(" / ")}，记得带伞`);
    }
    if (day.windMaxKmh !== undefined && day.windMaxKmh >= windKmh) {
      alerts.push(`${label} 大风提醒：最大风速 ${day.windMaxKmh.toFixed(1)} km/h`);
    }
  }
  return alerts;
}

export async function fetchWeatherReport(
  rawLocation: string,
  days = 3,
  options: WeatherFetchOptions = {},
): Promise<WeatherReport> {
  const loc = await geocodeLocation(rawLocation, options);
  const forecastBase = normalizeBase(options.forecastApiBase, DEFAULT_FORECAST_API_BASE);
  const clampedDays = clampInt(days, 3, 1, 7);
  const params = new URLSearchParams({
    latitude: String(loc.latitude),
    longitude: String(loc.longitude),
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max",
    timezone: "auto",
    forecast_days: String(clampedDays),
  });
  const payload = await weatherRequestJson<unknown>(`${forecastBase}/v1/forecast?${params.toString()}`, options);
  return normalizeWeatherReport(loc, payload);
}

export function formatWeatherReport(report: WeatherReport, alerts: string[] = [],forTool=false): string {
  const currParts = [
    report.current.condition,
    report.current.temperatureC !== undefined ? `${report.current.temperatureC.toFixed(1)}°C` : "",
    report.current.apparentTemperatureC !== undefined ? `体感 ${report.current.apparentTemperatureC.toFixed(1)}°C` : "",
    report.current.humidityPct !== undefined ? `湿度 ${Math.round(report.current.humidityPct)}%` : "",
    report.current.windKmh !== undefined ? `风速 ${report.current.windKmh.toFixed(1)} km/h` : "",
  ].filter(Boolean);

  const lines: string[] = [`${report.location.name} 当前：${currParts.join(" · ")}`];
  if (alerts.length) {
    lines.push("", "气象提醒：", ...alerts.map((a) => `- ⚠️ ${a}`));
  }
  if (report.daily.length) {
    if(forTool){
      const counts=[
        ["降水概率",report.daily.filter(d=>d.precipitationProbPct!==undefined).length],
        ["降水量",report.daily.filter(d=>d.precipitationSumMm!==undefined).length],
        ["最大风速",report.daily.filter(d=>d.windMaxKmh!==undefined).length],
      ] as const;
      const gaps=counts.filter(([,count])=>count<report.daily.length);
      if(gaps.length)lines.push("逐日有效天数："+gaps.map(([name,count])=>name+count+"/"+report.daily.length).join("，")+
        "。缺值不能当作零或低风险，排名仅限有值日期，实况不能代替逐日预报。");
    }
    lines.push("", "未来预报：");
    for (const day of report.daily) {
      const range =
        day.tempMinC !== undefined && day.tempMaxC !== undefined
          ? `${day.tempMinC.toFixed(0)}~${day.tempMaxC.toFixed(0)}°C`
          : "";
      const rain = day.precipitationSumMm === undefined ? "降水量未返回" : `降水 ${day.precipitationSumMm.toFixed(1)}mm`;
      const probability = day.precipitationProbPct === undefined ? "降水概率未返回" : `降水概率 ${Math.round(day.precipitationProbPct)}%`;
      const wind = day.windMaxKmh === undefined ? "最大风速未返回" : `最大风速 ${day.windMaxKmh.toFixed(1)} km/h`;
      lines.push(`- ${day.date}：${[day.condition, range, rain, probability, wind].filter(Boolean).join(" · ")}`);
    }
  }
  return lines.join("\n");
}

export async function fetchWeatherSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<WeatherFetchOptions, "forecastApiBase" | "geocodingApiBase"> = {},
): Promise<SourceItem[]> {
  const location = str(source.config.location) || str(pluginConfig.defaultLocation);
  if (!location) throw new WeatherApiError("天气来源缺少城市或经纬度 location。");

  const days = clampInt(source.config.days, 3, 1, 7);
  const report = await fetchWeatherReport(location, days, {
    ...options,
    forecastApiBase: normalizeBase(pluginConfig.forecastApiBase, DEFAULT_FORECAST_API_BASE),
    geocodingApiBase: normalizeBase(pluginConfig.geocodingApiBase, DEFAULT_GEOCODING_API_BASE),
  });

  const alerts = evaluateWeatherAlerts(report, {
    highTempC: finiteNum(source.config.highTempC),
    lowTempC: finiteNum(source.config.lowTempC),
    rainMm: finiteNum(source.config.rainMm),
  });
  const alertOnly = Boolean(source.config.alertOnly);
  if (alertOnly && alerts.length === 0) return [];

  const today = report.daily[0]?.date ?? new Date().toISOString().slice(0, 10);
  const locHash = createHash("sha256")
    .update(`${report.location.latitude.toFixed(2)},${report.location.longitude.toFixed(2)}`)
    .digest("hex")
    .slice(0, 10);
  const alertSig = alerts.length
    ? `:alert:${createHash("sha256").update(alerts.join("|")).digest("hex").slice(0, 8)}`
    : "";
  const badge = alerts.length ? "气象提醒" : "天气预报";
  const todaySummary = report.daily[0]
    ? `${report.daily[0].condition} ${report.daily[0].tempMinC ?? "?"}~${report.daily[0].tempMaxC ?? "?"}°C`
    : report.current.condition;

  return [
    {
      externalId: `weather:${locHash}:${today}${alertSig}`,
      title: `[${badge}] ${report.location.name} ${today}：${todaySummary}`.slice(0, 200),
      url: "",
      abstract: formatWeatherReport(report, alerts).slice(0, 3_500),
      publishedAt: new Date().toISOString(),
    },
  ];
}

export async function testWeatherConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<WeatherFetchOptions, "forecastApiBase" | "geocodingApiBase"> = {},
): Promise<PluginTestResult> {
  const loc = resolveLocationFromContext(context) || "Beijing";
  try {
    const report = await fetchWeatherReport(loc, 1, {
      ...options,
      forecastApiBase: normalizeBase(context.config.forecastApiBase, DEFAULT_FORECAST_API_BASE),
      geocodingApiBase: normalizeBase(context.config.geocodingApiBase, DEFAULT_GEOCODING_API_BASE),
    });
    const temp = report.current.temperatureC !== undefined ? `${report.current.temperatureC.toFixed(1)}°C` : "";
    return {
      ok: true,
      message: `Open-Meteo 连接正常（${report.location.name}：${report.current.condition}${temp ? ` ${temp}` : ""}）`,
      detail: { location: report.location.name, temperatureC: report.current.temperatureC },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: false };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

export const weatherPlugin: PluginManifest = {
  id: "weather",
  name: "本地天气与气象提醒",
  access:{aliases:["天气","气象"]},
  description: "接入免 Key 的 Open-Meteo 气象接口，支持任意城市/经纬度的每日天气预报与高温、低温、强降水、雷暴预警。",
  icon: "🌤️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "无需 API Key 即可每日播报通勤天气，并在暴雨、剧烈降温或高温时提前提醒。",
  setupHint: "免 Key 使用；在来源或插件中填写常用城市名（如 北京 / Shanghai）或经纬度即可。",
  fields: [
    {
      key: "defaultLocation",
      label: "默认城市或经纬度（可选）",
      type: "text",
      placeholder: "北京 或 Shanghai 或 39.90,116.40",
      hint: "在对话里直接问「今天要不要带伞」时使用；留空则回落到已添加的第一个天气来源。",
    },
    {
      key: "forecastApiBase",
      label: "预报 API 地址（可选）",
      type: "url",
      default: DEFAULT_FORECAST_API_BASE,
      placeholder: DEFAULT_FORECAST_API_BASE,
    },
    {
      key: "geocodingApiBase",
      label: "地理编码 API 地址（可选）",
      type: "url",
      default: DEFAULT_GEOCODING_API_BASE,
      placeholder: DEFAULT_GEOCODING_API_BASE,
    },
  ],
  source: {
    types: ["weather"],
    label: "城市天气预报",
    description: "每日轮询指定城市天气，并在超过高低温/降水阈值时发出提醒。",
    observe: "poll",
    sourceFields: [
      {
        key: "location",
        label: "城市名或经纬度",
        type: "text",
        required: true,
        placeholder: "北京 / Shanghai / 39.90,116.40",
      },
      {
        key: "alertOnly",
        label: "仅异常天气/降水时提醒",
        type: "boolean",
        default: false,
      },
      {
        key: "highTempC",
        label: "高温提醒阈值（°C）",
        type: "number",
        default: 35,
        min: 15,
        max: 55,
      },
      {
        key: "lowTempC",
        label: "低温提醒阈值（°C）",
        type: "number",
        default: 0,
        min: -40,
        max: 25,
      },
      {
        key: "rainMm",
        label: "降水提醒阈值（mm）",
        type: "number",
        default: 10,
        min: 1,
        max: 200,
      },
      {
        key: "days",
        label: "预报天数",
        type: "number",
        default: 3,
        min: 1,
        max: 7,
      },
    ],
    fetch: ({ source, config }) => fetchWeatherSourceItems(source, config),
  },
  tools: [
    {
      name: "weather_forecast",
      keywords: "天气 气温 降水 降雨 预报 下雨 带伞 风力 晴天",
      label: "查城市天气预报",
      description: "Fetch current weather, multi-day forecast, and severe weather alerts for a city name or lat,lon via Open-Meteo.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          location: { type: "string", description: "City name or lat,lon (optional if defaultLocation or a weather source is configured)" },
          days: { type: "number", description: "Forecast days (1-7, default 3)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const location = resolveLocationFromContext(context, args.location);
        if (!location) {
          return toolFail("需要提供城市名或经纬度 location，或在插件中设置默认城市 / 添加天气来源。");
        }
        try {
          const report = await fetchWeatherReport(location, clampInt(args.days, 3, 1, 7), {
            forecastApiBase: normalizeBase(context.config.forecastApiBase, DEFAULT_FORECAST_API_BASE),
            geocodingApiBase: normalizeBase(context.config.geocodingApiBase, DEFAULT_GEOCODING_API_BASE),
          });
          const alerts = evaluateWeatherAlerts(report);
          return toolOk(formatWeatherReport(report, alerts, true));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【天气与气象提醒插件】\n" +
    "- 用简洁实用的通勤/出行语言给出结论（穿衣建议、是否带伞、极端天气提醒），不要堆砌原始气象参数。\n" +
    "- 需要查看其他城市或多日趋势时可调用 weather_forecast。",
  chatHint: "可查询任意城市当前天气、未来 1-7 天预报与高温/低温/强降水提醒（免 API Key）。",
  test: (context) => testWeatherConnection(context),
};
