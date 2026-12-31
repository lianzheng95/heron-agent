import { createHash } from "node:crypto";
import { SafeFetchError, assertPublicUrl } from "../../net.js";
import { fetchWithSafeRedirects } from "../http-kit.js";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext, ToolExecutionResult } from "../types.js";
import { USER_AGENT } from "../../version.js";
import {decimalProduct} from "../quote-numbers.js";

export const DEFAULT_FX_API_BASE = "https://api.frankfurter.dev/v1";
export const DEFAULT_CRYPTO_API_BASE = "https://api.coingecko.com/api/v3";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

export type MarketKind = "fx" | "crypto";

export interface FinanceFxFetchOptions {
  fxApiBase?: string;
  cryptoApiBase?: string;
  coingeckoApiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  now?: Date;
  /** Skip DNS/SSRF check only in unit tests mocking fetchImpl. */
  skipPublicUrlCheck?: boolean;
}

export interface FxRatesSnapshot {
  base: string;
  date: string;
  amount: number;
  rates: Record<string, number>;
}

export interface CryptoQuote {
  id: string;
  symbol: string;
  vsCurrency: string;
  price: number;
  change24hPct?: number;
  updatedAt?: string;
}

export interface MarketAlertThresholds {
  aboveThreshold?: number;
  belowThreshold?: number;
  change24hPct?: number;
}

export class FinanceFxApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "FinanceFxApiError";
    this.status = status;
  }
}

const CRYPTO_ALIASES: Record<string, { id: string; symbol: string }> = {
  btc: { id: "bitcoin", symbol: "BTC" },
  bitcoin: { id: "bitcoin", symbol: "BTC" },
  eth: { id: "ethereum", symbol: "ETH" },
  ethereum: { id: "ethereum", symbol: "ETH" },
  sol: { id: "solana", symbol: "SOL" },
  solana: { id: "solana", symbol: "SOL" },
  bnb: { id: "binancecoin", symbol: "BNB" },
  xrp: { id: "ripple", symbol: "XRP" },
  doge: { id: "dogecoin", symbol: "DOGE" },
  ada: { id: "cardano", symbol: "ADA" },
  usdt: { id: "tether", symbol: "USDT" },
  usdc: { id: "usd-coin", symbol: "USDC" },
  ton: { id: "the-open-network", symbol: "TON" },
  sui: { id: "sui", symbol: "SUI" },
  avax: { id: "avalanche-2", symbol: "AVAX" },
  dot: { id: "polkadot", symbol: "DOT" },
  link: { id: "chainlink", symbol: "LINK" },
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function finiteNum(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" ||
      !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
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

function resolveCoinGeckoKey(config: Record<string, unknown>, explicit?: string): string | undefined {
  const candidate = str(explicit) || str(config.coingeckoApiKey) || str(process.env.COINGECKO_API_KEY);
  return candidate || undefined;
}

/** Validate an ISO-4217 3-letter currency code (e.g. USD, CNY, EUR, JPY). */
export function normalizeCurrencyCode(raw: unknown): string | undefined {
  const code = str(raw).toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return undefined;
  return code;
}

/** Parse comma/whitespace separated currency codes into deduplicated ISO codes. */
export function parseCurrencyList(raw: unknown, exclude?: string): string[] {
  const items = Array.isArray(raw)
    ? raw.map((x) => str(x))
    : str(raw)
        .split(/[,，、;\s]+/)
        .map((x) => x.trim());
  const out: string[] = [];
  const seen = new Set<string>();
  const skip = exclude ? exclude.toUpperCase() : "";
  for (const token of items) {
    const code = normalizeCurrencyCode(token);
    if (!code || code === skip || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
    if (out.length >= 15) break;
  }
  return out;
}

/** Map common tickers (`BTC`, `ETH`, `SOL`) or CoinGecko slugs (`bitcoin`) to canonical ID + display symbol. */
export function normalizeCryptoAsset(raw: unknown): { id: string; symbol: string } | undefined {
  const cleaned = str(raw).toLowerCase();
  if (!cleaned) return undefined;
  const alias = CRYPTO_ALIASES[cleaned];
  if (alias) return alias;
  if (!/^[a-z0-9-]{2,64}$/.test(cleaned)) return undefined;
  return { id: cleaned, symbol: cleaned.toUpperCase() };
}

export function parseCryptoList(raw: unknown): Array<{ id: string; symbol: string }> {
  const items = Array.isArray(raw)
    ? raw.map((x) => str(x))
    : str(raw)
        .split(/[,，、;\s]+/)
        .map((x) => x.trim());
  const out: Array<{ id: string; symbol: string }> = [];
  const seen = new Set<string>();
  for (const token of items) {
    const asset = normalizeCryptoAsset(token);
    if (!asset || seen.has(asset.id)) continue;
    seen.add(asset.id);
    out.push(asset);
    if (out.length >= 15) break;
  }
  return out;
}

export function normalizeMarketKind(raw: unknown): MarketKind {
  return str(raw).toLowerCase() === "crypto" ? "crypto" : "fx";
}

/** Strict YYYY-MM-DD validation (rejects calendar rollover like 2026-02-31). */
export function isValidIsoDate(raw: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function localDayString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatNumber(value: number): string {
  if (Math.abs(value) >= 1000) return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (Math.abs(value) >= 1) return value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return value.toPrecision(4);
}

/**
 * Resilient HTTP GET against Frankfurter / CoinGecko APIs with SSRF guard,
 * timeout, bounded retries on 502/503/504/429/network errors, and clear Chinese errors.
 */
export async function marketRequestJson<T>(
  url: string,
  options: {
    providerLabel: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    sleepImpl?: (ms: number) => Promise<void>;
    skipPublicUrlCheck?: boolean;
  },
): Promise<T> {
  if (!options.skipPublicUrlCheck) {
    await assertPublicUrl(url);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const timeoutMs = clampInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, 500, 60_000);
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": `${USER_AGENT} (local personal agent)`,
    ...options.headers,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { response } = await fetchWithSafeRedirects(url, {
        method: "GET",
        headers,
        timeoutMs,
        providerLabel: options.providerLabel,
        fetchImpl: doFetch,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
      });

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new FinanceFxApiError(
            `${options.providerLabel} 返回了无法解析的 JSON（HTTP ${response.status}）`,
            response.status,
          );
        }
      }

      if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw new FinanceFxApiError(
          `${options.providerLabel} 鉴权失败（HTTP ${response.status}）：请检查可选 API Key 配置。`,
          response.status,
        );
      }
      if (response.status === 404) {
        throw new FinanceFxApiError(
          `${options.providerLabel} 找不到请求的货币或日期数据（HTTP 404），请检查币种代码。`,
          404,
        );
      }
      if (response.status === 429) {
        const retryAfter = clampInt(response.headers.get("retry-after"), 1, 1, 5);
        if (attempt < MAX_RETRIES) {
          await sleep(retryAfter * 1000);
          continue;
        }
        throw new FinanceFxApiError(
          `${options.providerLabel} 触发限流（HTTP 429），请稍后重试或配置可选 API Key。`,
          429,
        );
      }

      throw new FinanceFxApiError(`${options.providerLabel} 请求失败（HTTP ${response.status}）`, response.status);
    } catch (error) {
      if (error instanceof FinanceFxApiError || error instanceof SafeFetchError) throw error;
      lastError = error;
      if (attempt < MAX_RETRIES) {
        await sleep(300 * 2 ** attempt);
        continue;
      }
    }
  }

  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? "network error");
  throw new FinanceFxApiError(`连接 ${options.providerLabel} 失败：${msg}`);
}

export async function fetchFxRates(
  params: { base?: string; symbols?: string | string[]; amount?: number; date?: string } = {},
  options: FinanceFxFetchOptions = {},
): Promise<FxRatesSnapshot> {
  const base = normalizeCurrencyCode(params.base ?? "USD");
  if (!base) {
    throw new FinanceFxApiError("无效的基础货币代码：请使用 3 位 ISO 货币码（如 USD、CNY、EUR）。");
  }

  const amount = params.amount===undefined ? 1 : finiteNum(params.amount);
  if (amount===undefined || amount <= 0 || amount > 1e12) {
    throw new FinanceFxApiError("换算金额必须为大于 0 的有限数值。");
  }

  const dateRaw = str(params.date);
  if (dateRaw && !isValidIsoDate(dateRaw)) {
    throw new FinanceFxApiError(`无效的查询日期「${dateRaw}」：请使用 YYYY-MM-DD 格式。`);
  }

  const symbols = parseCurrencyList(params.symbols, base);
  const requested=Array.isArray(params.symbols)?params.symbols:str(params.symbols).split(/[,，、;\s]+/).filter(Boolean);
  const invalid=requested.map(normalizeCurrencyCode).some(code=>!code||code!==base&&!symbols.includes(code));
  if(params.symbols!==undefined && (!symbols.length||invalid)){
    throw new FinanceFxApiError("请指定有效且与基础货币不同的目标货币，最多 15 种。");
  }
  const qs = new URLSearchParams({ base });
  if (symbols.length) qs.set("symbols", symbols.join(","));

  const apiBase = normalizeBase(options.fxApiBase, DEFAULT_FX_API_BASE);
  const pathSegment = dateRaw ? `/${dateRaw}` : "/latest";
  const url = `${apiBase}${pathSegment}?${qs.toString()}`;

  const raw = await marketRequestJson<unknown>(url, {
    providerLabel: "Frankfurter 汇率接口",
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  const obj = asRecord(raw);
  const ratesObj = asRecord(obj?.rates);
  if (!obj || !ratesObj) {
    throw new FinanceFxApiError("Frankfurter 返回的汇率数据结构不完整。");
  }

  if(normalizeCurrencyCode(obj.base)!==base || (obj.amount!==undefined&&finiteNum(obj.amount)!==1)){
    throw new FinanceFxApiError("返回的基础货币或单位金额与请求不符，无法确认换算基准。");
  }
  const referenceDate=str(obj.date);
  if(!isValidIsoDate(referenceDate)){
    throw new FinanceFxApiError("汇率响应没有有效的参考日期，无法确定报价时间。");
  }
  const rates: Record<string, number> = {};
  for (const [k, v] of Object.entries(ratesObj)) {
    const code = normalizeCurrencyCode(k);
    const num = finiteNum(v);
    if (code && code!==base && (!symbols.length||symbols.includes(code)) && num !== undefined && num > 0) {
      rates[code] = num;
    }
  }
  if (!Object.keys(rates).length) {
    throw new FinanceFxApiError(`未获取到 ${base} 的有效目标汇率，请检查目标货币代码。`);
  }

  return {
    base,
    date: referenceDate,
    amount,
    rates,
  };
}

export async function fetchCryptoQuotes(
  params: { coins: string | string[]; vsCurrency?: string },
  options: FinanceFxFetchOptions = {},
): Promise<CryptoQuote[]> {
  const assets = parseCryptoList(params.coins);
  if (!assets.length) {
    throw new FinanceFxApiError("请提供有效的加密资产代码或 CoinGecko ID（如 BTC、ETH、SOL）。");
  }
  const vs = normalizeCurrencyCode(params.vsCurrency ?? "USD");
  if (!vs) {
    throw new FinanceFxApiError("无效的计价货币代码（如 USD、CNY、EUR）。");
  }
  const vsLower = vs.toLowerCase();

  const qs = new URLSearchParams({
    ids: assets.map((a) => a.id).join(","),
    vs_currencies: vsLower,
    include_24hr_change: "true",
    include_last_updated_at: "true",
  });
  const apiBase = normalizeBase(options.cryptoApiBase, DEFAULT_CRYPTO_API_BASE);
  const url = `${apiBase}/simple/price?${qs.toString()}`;
  const headers: Record<string, string> = {};
  if (options.coingeckoApiKey) headers["x-cg-demo-api-key"] = options.coingeckoApiKey;

  const raw = await marketRequestJson<unknown>(url, {
    providerLabel: "CoinGecko 行情接口",
    headers,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    sleepImpl: options.sleepImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
  });

  const root = asRecord(raw);
  if (!root) {
    throw new FinanceFxApiError("CoinGecko 返回的行情数据结构不完整。");
  }

  const quotes: CryptoQuote[] = [];
  for (const asset of assets) {
    const entry = asRecord(root[asset.id]);
    const price = finiteNum(entry?.[vsLower]);
    if (price === undefined || price <= 0) continue;
    const change24hPct = finiteNum(entry?.[`${vsLower}_24h_change`]);
    const updatedSec = finiteNum(entry?.last_updated_at);
    quotes.push({
      id: asset.id,
      symbol: asset.symbol,
      vsCurrency: vs,
      price,
      change24hPct,
      updatedAt: updatedSec && updatedSec > 0 && Number.isSafeInteger(updatedSec) && updatedSec < 253402300800
        ? new Date(updatedSec * 1000).toISOString() : undefined,
    });
  }
  return quotes;
}

/** Evaluate threshold breaches for a rate or crypto price. */
export function evaluateMarketAlerts(
  label: string,
  value: number,
  thresholds: MarketAlertThresholds,
  change24hPct?: number,
): string[] {
  const alerts: string[] = [];
  if (thresholds.aboveThreshold !== undefined && value >= thresholds.aboveThreshold) {
    alerts.push(`${label} 突破上限：当前 ${formatNumber(value)} ≥ ${formatNumber(thresholds.aboveThreshold)}`);
  }
  if (thresholds.belowThreshold !== undefined && value <= thresholds.belowThreshold) {
    alerts.push(`${label} 跌破下限：当前 ${formatNumber(value)} ≤ ${formatNumber(thresholds.belowThreshold)}`);
  }
  if (
    thresholds.change24hPct !== undefined &&
    thresholds.change24hPct > 0 &&
    change24hPct !== undefined &&
    Math.abs(change24hPct) >= thresholds.change24hPct
  ) {
    const dir = change24hPct >= 0 ? "上涨" : "下跌";
    alerts.push(`${label} 24h 波动达到 ${dir} ${Math.abs(change24hPct).toFixed(2)}%（阈值 ${thresholds.change24hPct}%）`);
  }
  return alerts;
}

export async function fetchFinanceFxSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown>,
  options: Omit<FinanceFxFetchOptions, "fxApiBase" | "cryptoApiBase" | "coingeckoApiKey"> = {},
): Promise<SourceItem[]> {
  const market = normalizeMarketKind(source.config.market);
  const thresholds: MarketAlertThresholds = {
    aboveThreshold: finiteNum(source.config.aboveThreshold),
    belowThreshold: finiteNum(source.config.belowThreshold),
    change24hPct: finiteNum(source.config.change24hPct),
  };
  const alertOnly = Boolean(source.config.alertOnly);
  const fetchOpts: FinanceFxFetchOptions = {
    ...options,
    fxApiBase: str(pluginConfig.fxApiBase) || undefined,
    cryptoApiBase: str(pluginConfig.cryptoApiBase) || undefined,
    coingeckoApiKey: resolveCoinGeckoKey(pluginConfig),
  };
  const now = options.now ?? new Date();

  if (market === "crypto") {
    const asset = normalizeCryptoAsset(source.config.base || "BTC");
    if (!asset) throw new FinanceFxApiError("加密行情来源缺少有效的币种代码（如 BTC、ETH）。");
    const quote = normalizeCurrencyCode(source.config.quote || pluginConfig.defaultVsCurrency || "USD");
    if (!quote) throw new FinanceFxApiError("加密行情来源缺少有效的计价货币（如 USD、CNY）。");

    const quotes = await fetchCryptoQuotes({ coins: [asset.id], vsCurrency: quote }, fetchOpts);
    if (!quotes.length) {
      throw new FinanceFxApiError(`未获取到 ${asset.symbol}/${quote} 的实时行情，请检查币种 ID。`);
    }
    const q = quotes[0];
    const pair = `${q.symbol}/${q.vsCurrency}`;
    const alerts = evaluateMarketAlerts(pair, q.price, thresholds, q.change24hPct);
    if (alertOnly && !alerts.length) return [];

    const dayKey = localDayString(now);
    const dedupeSuffix = alerts.length
      ? `alert:${createHash("sha256").update(alerts.join("|")).digest("hex").slice(0, 8)}`
      : "daily";
    const changeStr =
      q.change24hPct !== undefined ? `（24h ${q.change24hPct >= 0 ? "+" : ""}${q.change24hPct.toFixed(2)}%）` : "";
    const title = alerts.length
      ? `[行情预警] ${pair} ${formatNumber(q.price)}${changeStr}`
      : `[行情播报] ${pair} ${formatNumber(q.price)}${changeStr}`;

    return [
      {
        externalId: `fx:crypto:${q.id}:${q.vsCurrency}:${dayKey}:${dedupeSuffix}`,
        title: title.slice(0, 200),
        url: `https://www.coingecko.com/en/coins/${encodeURIComponent(q.id)}`,
        abstract: [
          `标的: ${pair} · 最新价: ${formatNumber(q.price)} ${q.vsCurrency}${changeStr}`,
          alerts.length ? `触发预警:\n${alerts.map((a) => `- ${a}`).join("\n")}` : "当前未触发自定义阈值预警。",
        ].join("\n\n"),
        publishedAt: q.updatedAt ?? now.toISOString(),
      },
    ];
  }

  // Fiat FX mode (Frankfurter)
  const base = normalizeCurrencyCode(source.config.base || pluginConfig.defaultBase || "USD");
  if (!base) throw new FinanceFxApiError("汇率来源缺少有效的基础货币代码（如 USD、EUR）。");
  const quote = normalizeCurrencyCode(source.config.quote || "CNY");
  if (!quote) throw new FinanceFxApiError("汇率来源缺少有效的目标货币代码（如 CNY、JPY）。");
  if (base === quote) throw new FinanceFxApiError("基础货币与目标货币不能相同。");

  const snap = await fetchFxRates({ base, symbols: [quote] }, fetchOpts);
  const rate = snap.rates[quote];
  if (rate === undefined) {
    throw new FinanceFxApiError(`Frankfurter 未返回 ${base}/${quote} 汇率。`);
  }

  const pair = `${snap.base}/${quote}`;
  const alerts = evaluateMarketAlerts(pair, rate, thresholds);
  if (alertOnly && !alerts.length) return [];

  const dedupeSuffix = alerts.length
    ? `alert:${createHash("sha256").update(alerts.join("|")).digest("hex").slice(0, 8)}`
    : "daily";
  const title = alerts.length
    ? `[汇率预警] ${pair} = ${formatNumber(rate)}（${snap.date}）`
    : `[每日汇率] ${pair} = ${formatNumber(rate)}（${snap.date}）`;

  return [
    {
      externalId: `fx:fiat:${snap.base}:${quote}:${snap.date}:${dedupeSuffix}`,
      title: title.slice(0, 200),
      url: `https://frankfurter.dev/`,
      abstract: [
        `汇率对: 1 ${snap.base} = ${formatNumber(rate)} ${quote}（欧洲央行参考日期: ${snap.date}）`,
        alerts.length ? `触发预警:\n${alerts.map((a) => `- ${a}`).join("\n")}` : "当前未触发自定义阈值预警。",
      ].join("\n\n"),
      publishedAt: now.toISOString(),
    },
  ];
}

export async function testFinanceFxConnection(
  context: Pick<PluginToolContext, "config" | "store">,
  options: Omit<FinanceFxFetchOptions, "fxApiBase" | "cryptoApiBase" | "coingeckoApiKey"> = {},
): Promise<PluginTestResult> {
  const base = normalizeCurrencyCode(context.config.defaultBase) ?? "USD";
  const quote = base === "CNY" ? "USD" : "CNY";
  try {
    const snap = await fetchFxRates(
      { base, symbols: [quote] },
      {
        ...options,
        fxApiBase: str(context.config.fxApiBase) || undefined,
      },
    );
    const rate = snap.rates[quote];
    return {
      ok: true,
      message: `汇率接口连接正常：1 ${snap.base} = ${formatNumber(rate)} ${quote}（日期 ${snap.date}）`,
      detail: { base: snap.base, quote, rate, date: snap.date },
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

export const financeFxPlugin: PluginManifest = {
  id: "finance_fx",
  name: "汇率与行情提醒",
  description: "免 Key 接入 Frankfurter 法币汇率与 CoinGecko 加密行情，支持阈值突破告警、每日播报与实时换算。",
  icon: "💱",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "自动紧盯关心的汇率窗口（换汇/海淘/跨境收款）与加密资产波动，并在对话中即时换算报价。",
  setupHint: "免 API Key 开箱即用；如高频查询加密行情可按需填入 CoinGecko Demo API Key。",
  fields: [
    {
      key: "defaultBase",
      label: "默认基础货币（可选）",
      type: "text",
      default: "USD",
      placeholder: "USD、EUR、JPY、HKD",
      hint: "对话中未指定基础货币时默认使用。",
    },
    {
      key: "defaultQuotes",
      label: "默认目标货币列表（可选）",
      type: "text",
      default: "CNY,EUR,JPY,HKD",
      placeholder: "CNY,EUR,JPY,HKD",
      hint: "逗号分隔的 3 位 ISO 货币码。",
    },
    {
      key: "defaultVsCurrency",
      label: "加密行情默认计价货币（可选）",
      type: "text",
      default: "USD",
      placeholder: "USD 或 CNY",
    },
    {
      key: "coingeckoApiKey",
      label: "CoinGecko Demo API Key（可选）",
      type: "password",
      secret: true,
      placeholder: "可选，提升 CoinGecko 请求配额",
      hint: "仅保存在本地 config.json，不返回前端。",
    },
    {
      key: "fxApiBase",
      label: "汇率 API 地址（可选）",
      type: "url",
      default: DEFAULT_FX_API_BASE,
      placeholder: DEFAULT_FX_API_BASE,
    },
    {
      key: "cryptoApiBase",
      label: "加密行情 API 地址（可选）",
      type: "url",
      default: DEFAULT_CRYPTO_API_BASE,
      placeholder: DEFAULT_CRYPTO_API_BASE,
    },
  ],
  source: {
    types: ["finance_fx"],
    label: "汇率 / 行情监控",
    description: "按货币对或加密标的轮询最新报价，支持上限/下限与 24h 涨跌幅阈值提醒。",
    observe: "poll",
    sourceFields: [
      {
        key: "market",
        label: "市场类型",
        type: "select",
        default: "fx",
        options: [
          { value: "fx", label: "法币汇率（Frankfurter / ECB）" },
          { value: "crypto", label: "加密资产行情（CoinGecko）" },
        ],
      },
      {
        key: "base",
        label: "基础货币 / 币种",
        type: "text",
        required: true,
        default: "USD",
        placeholder: "法币如 USD/EUR/JPY，或加密资产如 BTC/ETH/SOL",
      },
      {
        key: "quote",
        label: "目标计价货币",
        type: "text",
        required: true,
        default: "CNY",
        placeholder: "如 CNY、USD、EUR",
      },
      {
        key: "aboveThreshold",
        label: "上限预警阈值（可选）",
        type: "number",
        placeholder: "价格或汇率 ≥ 该值时提醒",
        min: 0,
        max: 1000000000,
      },
      {
        key: "belowThreshold",
        label: "下限预警阈值（可选）",
        type: "number",
        placeholder: "价格或汇率 ≤ 该值时提醒",
        min: 0,
        max: 1000000000,
      },
      {
        key: "change24hPct",
        label: "24h 涨跌幅预警阈值 %（仅加密行情）",
        type: "number",
        placeholder: "例如 5 表示涨跌超 5% 提醒",
        min: 0,
        max: 500,
      },
      {
        key: "alertOnly",
        label: "仅在触发阈值预警时提醒",
        type: "boolean",
        default: false,
      },
    ],
    fetch: ({ source, config }) => fetchFinanceFxSourceItems(source, config),
  },
  tools: [
    {
      name: "fx_rates",
      keywords: "汇率 换汇 币种 换算 折合 折成 人民币 美元 日元 欧元 英镑 澳元 外币 外汇 USD CNY EUR JPY GBP AUD NZD",
      label: "查汇率与换算",
      description: "Fetch live or historical fiat exchange rates (Frankfurter/ECB) and optionally convert an amount.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          base: { type: "string", description: "3-letter base ISO currency code (default from config or USD)" },
          symbols: { type: "string", description: "Comma-separated target currency codes (e.g. 'CNY,EUR,JPY')" },
          amount: { type: "number", description: "Optional amount to convert (default 1)" },
          date: { type: "string", description: "Optional historical date in YYYY-MM-DD format" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const base = str(args.base) || str(context.config.defaultBase) || "USD";
        const symbols = str(args.symbols) || str(context.config.defaultQuotes) || "CNY,EUR,JPY,HKD";
        const amount = args.amount===undefined ? 1 : finiteNum(args.amount);
        if(amount===undefined)return toolFail("请提供有效换算金额。");
        if(["base","symbols","date"].some(k=>args[k]!==undefined&&!str(args[k])))return toolFail("请检查货币代码或日期。");
        try {
          const snap = await fetchFxRates(
            { base, symbols, amount, date: str(args.date) || undefined },
            { fxApiBase: str(context.config.fxApiBase) || undefined },
          );
          if(snap.date&&amount===1&&Object.keys(snap.rates).length===1&&snap.rates[symbols]>0)
            context.onObservation?.({kind:"rate",scope:snap.base+"/"+symbols,items:[{key:symbols,value:snap.rates[symbols],stamp:snap.date}]});
          const lines = Object.entries(snap.rates).map(([code, rate]) => {
            return `- ${amount} ${snap.base} = ${decimalProduct(amount,rate)} ${code}（汇率 ${rate}）`;
          });
          const missing=parseCurrencyList(symbols,snap.base).filter(s=>!(s in snap.rates));
          if(missing.length)lines.push("未返回报价 "+missing.join("、"));
          const label=str(context.config.fxApiBase)&&normalizeBase(context.config.fxApiBase,"")!==DEFAULT_FX_API_BASE
            ?"自定义汇率接口":"Frankfurter";
          return toolOk(`法币汇率（${label}，参考日期 ${snap.date}）\n${lines.join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "crypto_quote",
      label: "查加密资产行情",
      description: "Fetch live cryptocurrency prices and 24-hour percentage changes from CoinGecko.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          coins: { type: "string", description: "Comma-separated tickers or CoinGecko IDs (e.g. 'BTC,ETH,SOL')" },
          vsCurrency: { type: "string", description: "3-letter quote currency (default USD)" },
        },
        required: ["coins"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const vsCurrency = str(args.vsCurrency) || str(context.config.defaultVsCurrency) || "USD";
        try {
          const quotes = await fetchCryptoQuotes(
            { coins: str(args.coins), vsCurrency },
            {
              cryptoApiBase: str(context.config.cryptoApiBase) || undefined,
              coingeckoApiKey: resolveCoinGeckoKey(context.config),
            },
          );
          if (!quotes.length) return toolOk(`未查到「${str(args.coins)}」的有效行情，请确认币种代码或 CoinGecko ID。`);
          if(quotes.length===1&&quotes[0].price>0)context.onObservation?.({kind:"price",scope:quotes[0].id+"/"+quotes[0].vsCurrency,
            items:[{key:quotes[0].symbol,value:quotes[0].price,stamp:quotes[0].updatedAt}]});
          const lines = quotes.map((q) => {
            const chg =
              q.change24hPct !== undefined
                ? ` · 24h ${q.change24hPct >= 0 ? "+" : ""}${q.change24hPct}%`
                : " · 24h 涨跌未提供";
            const stamp=q.updatedAt?"更新时间 "+q.updatedAt:"更新时间未提供";
            return `- ${q.symbol} (${q.id}): ${q.price} ${q.vsCurrency}${chg} · ${stamp}`;
          });
          const missing=parseCryptoList(args.coins).filter(a=>!quotes.some(q=>q.id===a.id));
          if(missing.length)lines.push("未返回报价 "+missing.map(a=>a.id).join("、"));
          const label=str(context.config.cryptoApiBase)&&normalizeBase(context.config.cryptoApiBase,"")!==DEFAULT_CRYPTO_API_BASE
            ?"自定义行情接口":"CoinGecko";
          return toolOk(`加密资产行情（${label}，计价 ${vsCurrency.toUpperCase()}）\n${lines.join("\n")}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【汇率与行情插件】\n" +
    "- 汇报时明确标注参考日期/更新时间、当前汇率或价格、24h 变动及是否突破用户设置的阈值。\n" +
    "- 仅作客观行情播报与换算参考，不编造未获取的历史点位，也不作确定性投资收益承诺。",
  chatHint: "可查询并换算主要法币汇率（Frankfurter）、查询加密资产实时行情与 24h 涨跌，并配置阈值提醒。",
  test: (context) => testFinanceFxConnection(context),
};
