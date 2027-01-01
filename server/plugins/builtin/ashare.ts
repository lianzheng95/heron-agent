import crypto from "node:crypto";
import type { Source, SourceItem } from "../../types.js";
import { fetchWithSafeRedirects, pluginRequestJson } from "../http-kit.js";
import type { PluginManifest, PluginToolContext, ToolExecutionResult } from "../types.js";

const DEFAULT_TENCENT_QUOTE_URL = "https://qt.gtimg.cn/q=";
const DEFAULT_TENCENT_KLINE_URL = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get";
const DEFAULT_TENCENT_SEARCH_URL = "https://smartbox.gtimg.cn/s3/";
const DEFAULT_SINA_KLINE_URL =
  "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData";
const DEFAULT_EASTMONEY_QUOTE_URL = "https://push2.eastmoney.com/api/qt/ulist.np/get";

export const ASHARE_BENCHMARK_SYMBOL = "sh000300";

export const ASHARE_COMPLIANCE_NOTICE =
  "【合规与风控声明】本模块仅提供 A股实时行情数据流与量化技术指标测算参考，绝不连接任何券商交易接口，不代客下单、不执行任何买卖操作，亦不构成投资收益承诺；A股实行 T+1 交易与涨跌幅限制，请独立决策并严守止损纪律。";

export interface AshareStockMeta {
  symbol: string; // e.g. sh600519, sz300750
  code: string; // 6-digit code
  market: "sh" | "sz" | "bj";
  name: string;
  sector?: string;
  isIndex?: boolean;
  isEtf?: boolean;
}

/** Built-in high-liquidity CSI-300 sector leaders & core ETFs for instant offline name resolution & screening. */
export const ASHARE_CORE_POOL: AshareStockMeta[] = [
  { symbol: "sh600519", code: "600519", market: "sh", name: "贵州茅台", sector: "消费龙头" },
  { symbol: "sz300750", code: "300750", market: "sz", name: "宁德时代", sector: "新能源/锂电" },
  { symbol: "sh600036", code: "600036", market: "sh", name: "招商银行", sector: "银行金融" },
  { symbol: "sz002594", code: "002594", market: "sz", name: "比亚迪", sector: "智能电车" },
  { symbol: "sh688981", code: "688981", market: "sh", name: "中芯国际", sector: "半导体晶圆" },
  { symbol: "sz000333", code: "000333", market: "sz", name: "美的集团", sector: "智能家电" },
  { symbol: "sh601899", code: "601899", market: "sh", name: "紫金矿业", sector: "有色资源" },
  { symbol: "sh601318", code: "601318", market: "sh", name: "中国平安", sector: "保险金融" },
  { symbol: "sz000858", code: "000858", market: "sz", name: "五粮液", sector: "白酒消费" },
  { symbol: "sh600900", code: "600900", market: "sh", name: "长江电力", sector: "红利水电" },
  { symbol: "sz300059", code: "300059", market: "sz", name: "东方财富", sector: "券商互金" },
  { symbol: "sz002475", code: "002475", market: "sz", name: "立讯精密", sector: "消费电子" },
  { symbol: "sh600276", code: "600276", market: "sh", name: "恒瑞医药", sector: "创新医药" },
  { symbol: "sz300308", code: "300308", market: "sz", name: "中际旭创", sector: "AI光模块" },
  { symbol: "sh601138", code: "601138", market: "sh", name: "工业富联", sector: "AI算力硬件" },
  { symbol: "sh688041", code: "688041", market: "sh", name: "海光信息", sector: "国产算力芯片" },
  { symbol: "sh603259", code: "603259", market: "sh", name: "药明康德", sector: "CXO医药" },
  { symbol: "sh601088", code: "601088", market: "sh", name: "中国神华", sector: "高股息能源" },
  { symbol: "sh510300", code: "510300", market: "sh", name: "沪深300ETF", sector: "宽基ETF", isEtf: true },
  { symbol: "sz159915", code: "159915", market: "sz", name: "创业板ETF", sector: "宽基ETF", isEtf: true },
];

const ASHARE_INDEX_ALIASES: Record<string, AshareStockMeta> = {
  上证指数: { symbol: "sh000001", code: "000001", market: "sh", name: "上证指数", isIndex: true },
  沪指: { symbol: "sh000001", code: "000001", market: "sh", name: "上证指数", isIndex: true },
  sh000001: { symbol: "sh000001", code: "000001", market: "sh", name: "上证指数", isIndex: true },
  沪深300: { symbol: "sh000300", code: "000300", market: "sh", name: "沪深300", isIndex: true },
  csi300: { symbol: "sh000300", code: "000300", market: "sh", name: "沪深300", isIndex: true },
  sh000300: { symbol: "sh000300", code: "000300", market: "sh", name: "沪深300", isIndex: true },
  深证成指: { symbol: "sz399001", code: "399001", market: "sz", name: "深证成指", isIndex: true },
  sz399001: { symbol: "sz399001", code: "399001", market: "sz", name: "深证成指", isIndex: true },
  创业板指: { symbol: "sz399006", code: "399006", market: "sz", name: "创业板指", isIndex: true },
  sz399006: { symbol: "sz399006", code: "399006", market: "sz", name: "创业板指", isIndex: true },
  科创50: { symbol: "sh000688", code: "000688", market: "sh", name: "科创50", isIndex: true },
  sh000688: { symbol: "sh000688", code: "000688", market: "sh", name: "科创50", isIndex: true },
};

export interface AshareQuote {
  symbol: string;
  code: string;
  market: "sh" | "sz" | "bj";
  name: string;
  price: number;
  prevClose: number;
  open: number;
  high: number;
  low: number;
  change: number;
  changePct: number;
  volumeLots: number; // 手 (100 shares)
  turnoverWan: number; // 成交额（万元）
  turnoverRatePct?: number; // 换手率 %
  peTtm?: number;
  pb?: number;
  totalMarketCapYi?: number;
  circMarketCapYi?: number;
  limitUpPrice?: number;
  limitDownPrice?: number;
  bidVolLotsTotal?: number;
  askVolLotsTotal?: number;
  orderBookImbalancePct?: number; // 5档委比 [-100, +100]
  intradayVwap?: number;
  timestamp: string;
  /** Only supplied when the provider, not the local clock, supplied the time. */
  sourceTimestamp?:string;
  provider: "tencent" | "eastmoney";
}

export interface AshareKlineBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeLots: number;
}

export type AshareSignalRating = "BUY_SIGNAL" | "WATCH_SETUP" | "HOLD_WAIT" | "RISK_AVOID";
export type AshareStrategyStyle = "balanced" | "trend" | "value_reversal";

export interface AshareTradePlan {
  buyPriceLow: number;
  buyPriceHigh: number;
  idealBuyPrice: number;
  stopLossPrice: number;
  stopLossPct: number;
  sellTargetPrice1: number;
  sellTargetPrice2: number;
  gainTarget1Pct: number;
  gainTarget2Pct: number;
  rewardRiskRatio: number;
  positionPctMin: number;
  positionPctMax: number;
  boardRule: string;
  minLotShares: number;
  executionAdvice: string;
}

export interface AshareQuantReport {
  symbol: string;
  code: string;
  name: string;
  boardLabel: string;
  priceDecimals: number;
  quote: AshareQuote;
  score: number; // 0..100
  signal: AshareSignalRating;
  signalLabel: string;
  archetype: string;
  marketRegime: "bullish" | "neutral" | "cautious";
  marketRegimeLabel: string;
  indicators: {
    ma5: number;
    ma10: number;
    ma20: number;
    ma60: number;
    macdDif: number;
    macdDea: number;
    macdHist: number;
    macdState: string;
    rsi14: number;
    kdjK: number;
    kdjD: number;
    kdjJ: number;
    bollUpper: number;
    bollMid: number;
    bollLower: number;
    bollPercentB: number;
    atr14: number;
    atrPct: number;
    support20d: number;
    resistance20d: number;
    support60d: number;
    resistance60d: number;
    volumeRatio5d: number;
    return5dPct: number;
    return20dPct: number;
    relativeStrength20dPct?: number;
  };
  reasons: string[];
  riskFlags: string[];
  tradePlan: AshareTradePlan;
}

export interface AshareHttpOptions {
  tencentOnly?:boolean;
  eastmoneyOnly?:boolean;
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
  timeoutMs?: number;
  now?: Date;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function finiteNum(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function roundPrice(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Decode UTF-8 first; if invalid UTF-8 bytes exist (e.g. GBK from qt.gtimg.cn), decode as GB18030. */
export function decodeSmartChineseBuffer(buf: Buffer): string {
  if (buf.length === 0) return "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  }
}

async function requestSmartText(url: string, options: AshareHttpOptions = {}): Promise<string> {
  const { response: res } = await fetchWithSafeRedirects(url, {
    providerLabel: "腾讯A股实时行情",
    fetchImpl: options.fetchImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
    timeoutMs: options.timeoutMs ?? 12_000,
    headers: {
      accept: "*/*",
      referer: "https://gu.qq.com/",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 HeronQuant/1.0",
    },
  });
  if (!res.ok) {
    throw new Error(`行情数据源响应异常（HTTP ${res.status}）`);
  }
  const ab = await res.arrayBuffer();
  const capped = Buffer.from(ab.byteLength > 2 * 1024 * 1024 ? ab.slice(0, 2 * 1024 * 1024) : ab);
  return decodeSmartChineseBuffer(capped);
}

/** Infer sh / sz / bj prefix from a 6-digit A-share / ETF code. */
export function normalizeAshareCode(raw: string): string | undefined {
  const token = raw.trim();
  if (!token) return undefined;
  const lower = token.toLowerCase();
  if (ASHARE_INDEX_ALIASES[token]) return ASHARE_INDEX_ALIASES[token]!.symbol;
  if (ASHARE_INDEX_ALIASES[lower]) return ASHARE_INDEX_ALIASES[lower]!.symbol;

  const byPool = ASHARE_CORE_POOL.find(
    (item) => item.name === token || item.symbol === lower || item.code === token,
  );
  if (byPool) return byPool.symbol;

  const prefixed = /^(sh|sz|bj)(\d{6})$/i.exec(token);
  if (prefixed) return `${prefixed[1]!.toLowerCase()}${prefixed[2]}`;

  const suffixed = /^(\d{6})\.(sh|sz|bj|ss)$/i.exec(token);
  if (suffixed) {
    const mkt = suffixed[2]!.toLowerCase() === "ss" ? "sh" : suffixed[2]!.toLowerCase();
    return `${mkt}${suffixed[1]}`;
  }

  if (/^\d{6}$/.test(token)) {
    if (
      token.startsWith("6") ||
      token.startsWith("51") ||
      token.startsWith("56") ||
      token.startsWith("58") ||
      token.startsWith("50") ||
      token.startsWith("900")
    ) {
      return `sh${token}`;
    }
    if (
      token.startsWith("0") ||
      token.startsWith("3") ||
      token.startsWith("15") ||
      token.startsWith("16") ||
      token.startsWith("200")
    ) {
      return `sz${token}`;
    }
    if (token.startsWith("8") || token.startsWith("4") || token.startsWith("92")) {
      return `bj${token}`;
    }
  }
  return undefined;
}

/** Query Tencent Smartbox to resolve arbitrary Chinese stock names or pinyin (e.g. "迈瑞医疗", "寒武纪"). */
export async function searchAshareSymbolRemote(
  query: string,
  options: AshareHttpOptions = {},
): Promise<string | undefined> {
  const q = query.trim();
  if (!q) return undefined;
  const url = `${DEFAULT_TENCENT_SEARCH_URL}?v=2&t=gp&q=${encodeURIComponent(q)}`;
  try {
    const raw = await requestSmartText(url, options);
    // Format: v_hint="sh~600519~\u8d35\u5dde\u8305\u53f0~gzmt~GP-A^sz~..."
    const match = /v_hint="([^"]+)"/.exec(raw);
    if (!match || match[1] === "N") return undefined;
    const entries = match[1]!.split("^");
    for (const entry of entries) {
      const parts = entry.split("~");
      const mkt = (parts[0] ?? "").toLowerCase();
      const code = parts[1] ?? "";
      const kind = (parts[4] ?? "").toUpperCase();
      if ((mkt === "sh" || mkt === "sz" || mkt === "bj") && /^\d{6}$/.test(code)) {
        if (!kind || kind.startsWith("GP") || kind.includes("ETF") || kind.includes("ZS")) {
          return `${mkt}${code}`;
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function resolveAshareSymbols(
  rawInput: string | undefined,
  options: AshareHttpOptions & { defaultCount?: number; maxCount?: number } = {},
): Promise<string[]> {
  const maxCount = options.maxCount ?? 20;
  const defaultCount = options.defaultCount ?? 8;
  const cleaned = (rawInput ?? "").trim();
  if (!cleaned || /^(core|default|核心|核心池|默认|推荐|沪深核心)$/i.test(cleaned)) {
    return ASHARE_CORE_POOL.slice(0, Math.min(defaultCount, maxCount)).map((s) => s.symbol);
  }
  const tokens = cleaned
    .split(/[,，;；\s、|]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (out.length >= maxCount) break;
    if (/^(core|核心池)$/i.test(tok)) {
      for (const item of ASHARE_CORE_POOL.slice(0, defaultCount)) {
        if (!seen.has(item.symbol) && out.length < maxCount) {
          seen.add(item.symbol);
          out.push(item.symbol);
        }
      }
      continue;
    }
    let resolved = normalizeAshareCode(tok);
    if (!resolved) {
      const fuzzy = ASHARE_CORE_POOL.find((item) => item.name.includes(tok) || tok.includes(item.name));
      if (fuzzy) resolved = fuzzy.symbol;
    }
    if (!resolved) {
      resolved = await searchAshareSymbolRemote(tok, options);
    }
    if (resolved && !seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

export function detectAshareBoard(symbol: string, name = ""): {
  boardLabel: string;
  limitPct: number;
  minLotShares: number;
  isEtf: boolean;
  isSt: boolean;
  priceDecimals: number;
} {
  const mkt = symbol.slice(0, 2).toLowerCase();
  const code = symbol.slice(2);
  const isSt = /ST/i.test(name);
  const isEtf =
    code.startsWith("51") ||
    code.startsWith("56") ||
    code.startsWith("58") ||
    code.startsWith("159") ||
    /ETF/i.test(name);
  if (isEtf) {
    return {
      boardLabel: "场内ETF",
      limitPct: /创业|科创/.test(name) ? 20 : 10,
      minLotShares: 100,
      isEtf: true,
      isSt: false,
      priceDecimals: 3,
    };
  }
  if (mkt === "sh" && code.startsWith("688")) {
    return {
      boardLabel: "科创板",
      limitPct: 20,
      minLotShares: 200,
      isEtf: false,
      isSt,
      priceDecimals: 2,
    };
  }
  if (mkt === "sz" && (code.startsWith("300") || code.startsWith("301"))) {
    return {
      boardLabel: "创业板",
      limitPct: 20,
      minLotShares: 100,
      isEtf: false,
      isSt,
      priceDecimals: 2,
    };
  }
  if (mkt === "bj") {
    return {
      boardLabel: "北交所",
      limitPct: 30,
      minLotShares: 100,
      isEtf: false,
      isSt,
      priceDecimals: 2,
    };
  }
  return {
    boardLabel: isSt ? "主板(ST)" : "沪深主板",
    limitPct: isSt ? 5 : 10,
    minLotShares: 100,
    isEtf: false,
    isSt,
    priceDecimals: 2,
  };
}

/** Check A-share continuous auction status in Asia/Shanghai timezone. */
export function getAshareSessionStatus(now = new Date()): {
  isTradingDay: boolean;
  inSession: boolean;
  sessionLabel: string;
  elapsedDayFraction: number; // 0.05..1.0 used for intraday volume-ratio normalization
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "15");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const mins = hour * 60 + minute;
  const isWeekend = weekday === "Sat" || weekday === "Sun";
  if (isWeekend) {
    return { isTradingDay: false, inSession: false, sessionLabel: "周末休市", elapsedDayFraction: 1 };
  }
  if (mins < 9 * 60 + 15) {
    return { isTradingDay: true, inSession: false, sessionLabel: "盘前未开盘", elapsedDayFraction: 1 };
  }
  if (mins < 9 * 60 + 30) {
    return { isTradingDay: true, inSession: true, sessionLabel: "集合竞价", elapsedDayFraction: 0.08 };
  }
  if (mins <= 11 * 60 + 30) {
    const elapsed = clamp((mins - (9 * 60 + 30)) / 240, 0.08, 0.5);
    return { isTradingDay: true, inSession: true, sessionLabel: "早盘交易中", elapsedDayFraction: elapsed };
  }
  if (mins < 13 * 60) {
    return { isTradingDay: true, inSession: false, sessionLabel: "午间休市", elapsedDayFraction: 0.5 };
  }
  if (mins <= 15 * 60) {
    const elapsed = clamp((120 + (mins - 13 * 60)) / 240, 0.5, 1);
    return { isTradingDay: true, inSession: true, sessionLabel: "午盘交易中", elapsedDayFraction: elapsed };
  }
  return { isTradingDay: true, inSession: false, sessionLabel: "已收盘", elapsedDayFraction: 1 };
}

/** Parse Tencent `v_sh600519="1~贵州茅台~600519~1539.80~..."` payload. */
export function parseTencentQuotePayload(raw: string): AshareQuote[] {
  const quotes: AshareQuote[] = [];
  const regex = /v_(sh|sz|bj)(\d{6})="([^"]*)"/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const market = match[1]!.toLowerCase() as "sh" | "sz" | "bj";
    const code = match[2]!;
    const symbol = `${market}${code}`;
    const fields = match[3]!.split("~");
    if (fields.length < 35) continue;
    const name = (fields[1] ?? "").trim() || code;
    const price = Number(fields[3]);
    const prevClose = Number(fields[4]);
    const open = Number(fields[5]);
    if (!Number.isFinite(price) || price <= 0) continue;

    const volumeLots = Number(fields[6]) || 0;
    // Bid 1..5 volumes at indices 10,12,14,16,18; Ask 1..5 volumes at indices 20,22,24,26,28
    let bidVol = 0;
    let askVol = 0;
    for (const idx of [10, 12, 14, 16, 18]) bidVol += Number(fields[idx]) || 0;
    for (const idx of [20, 22, 24, 26, 28]) askVol += Number(fields[idx]) || 0;
    const bookTotal = bidVol + askVol;
    const orderBookImbalancePct =
      bookTotal > 0 ? Math.round(((bidVol - askVol) / bookTotal) * 1000) / 10 : undefined;

    const rawTs = (fields[30] ?? "").trim();
    const formattedTs =
      /^\d{14}$/.test(rawTs)
        ? `${rawTs.slice(0, 4)}-${rawTs.slice(4, 6)}-${rawTs.slice(6, 8)} ${rawTs.slice(8, 10)}:${rawTs.slice(10, 12)}:${rawTs.slice(12, 14)}`
        : rawTs || new Date().toISOString();

    const change = Number(fields[31]) || roundPrice(price - prevClose, 3);
    const changePct =
      Number.isFinite(Number(fields[32])) && fields[32] !== ""
        ? Number(fields[32])
        : prevClose > 0
          ? roundPrice(((price - prevClose) / prevClose) * 100, 2)
          : 0;
    const high = Number(fields[33]) || price;
    const low = Number(fields[34]) || price;
    const turnoverWan = Number(fields[37]) || 0;
    const turnoverRatePct = finiteNum(fields[38]);
    const peTtm = finiteNum(fields[39]);
    const circMarketCapYi = finiteNum(fields[44]);
    const totalMarketCapYi = finiteNum(fields[45]);
    const pb = finiteNum(fields[46]);
    const limitUpPrice = finiteNum(fields[47]);
    const limitDownPrice = finiteNum(fields[48]);

    // VWAP = turnover (万元 -> 元 * 10000) / (volumeLots * 100 shares) = turnoverWan * 100 / volumeLots
    const isIndex = Boolean(ASHARE_INDEX_ALIASES[symbol]?.isIndex);
    const rawVwap = !isIndex && volumeLots > 0 && turnoverWan > 0 ? (turnoverWan * 100) / volumeLots : undefined;
    const intradayVwap =
      rawVwap && rawVwap >= low * 0.9 && rawVwap <= high * 1.1 ? roundPrice(rawVwap, 3) : undefined;

    quotes.push({
      symbol,
      code,
      market,
      name,
      price,
      prevClose: prevClose > 0 ? prevClose : price,
      open: open > 0 ? open : price,
      high,
      low,
      change,
      changePct,
      volumeLots,
      turnoverWan,
      turnoverRatePct,
      peTtm,
      pb,
      totalMarketCapYi,
      circMarketCapYi,
      limitUpPrice: limitUpPrice && limitUpPrice > 0 ? limitUpPrice : undefined,
      limitDownPrice: limitDownPrice && limitDownPrice > 0 ? limitDownPrice : undefined,
      bidVolLotsTotal: bidVol,
      askVolLotsTotal: askVol,
      orderBookImbalancePct,
      intradayVwap,
      timestamp: formattedTs,
      ...(/^\d{14}$/.test(rawTs)&&Number.isFinite(Date.parse(formattedTs.replace(" ","T")+"+08:00"))?{sourceTimestamp:formattedTs}:{}),
      provider: "tencent",
    });
  }
  return quotes;
}

async function fetchEastmoneyQuotesFallback(
  symbols: string[],
  options: AshareHttpOptions = {},
): Promise<AshareQuote[]> {
  const secids = symbols.map((sym) => {
    const mkt = sym.slice(0, 2).toLowerCase();
    const code = sym.slice(2);
    return `${mkt === "sh" ? "1" : "0"}.${code}`;
  });
  const url =
    `${DEFAULT_EASTMONEY_QUOTE_URL}?fltt=2&invt=2` +
    `&fields=f2,f3,f4,f5,f6,f8,f9,f12,f13,f14,f15,f16,f17,f18,f20,f21,f23,f124` +
    `&secids=${encodeURIComponent(secids.join(","))}`;
  const payload = await pluginRequestJson<{
    data?: { diff?: Array<Record<string, unknown>> };
  }>(url, {
    providerLabel: "东方财富A股行情",
    fetchImpl: options.fetchImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
    timeoutMs: options.timeoutMs ?? 12_000,
  });
  const rows = Array.isArray(payload?.data?.diff) ? payload.data.diff : [];
  const byCode = new Map(symbols.map((s) => [s.slice(2), s]));
  const out: AshareQuote[] = [];
  for (const row of rows) {
    const code = str(row.f12);
    const symbol = byCode.get(code);
    if(!symbol||row.f13!=null&&Number(row.f13)!==(symbol.startsWith("sh")?1:0))continue;
    const seconds=finiteNum(row.f124);
    const observed=seconds&&Number.isInteger(seconds)&&seconds>946684800&&seconds<4102444800?new Date(seconds*1000):undefined;
    if (options.eastmoneyOnly && [row.f2,row.f3,row.f4,row.f6,row.f15,row.f16,row.f17,row.f18].some(v=>finiteNum(v)===undefined))
      throw Error("东方财富行情字段缺失，无法核实本次快照。");
    const price = finiteNum(row.f2);
    if (!symbol || !price || price <= 0) continue;
    const prevClose = finiteNum(row.f18) ?? price;
    const open = finiteNum(row.f17) ?? price;
    const high = finiteNum(row.f15) ?? price;
    const low = finiteNum(row.f16) ?? price;
    const volumeLots = finiteNum(row.f5) ?? 0;
    const turnoverYuan = finiteNum(row.f6) ?? 0;
    const totalCap = finiteNum(row.f20);
    const circCap = finiteNum(row.f21);
    out.push({
      symbol,
      code,
      market: symbol.slice(0, 2) as "sh" | "sz" | "bj",
      name: str(row.f14) || code,
      price,
      prevClose,
      open,
      high,
      low,
      change: finiteNum(row.f4) ?? roundPrice(price - prevClose, 3),
      changePct: finiteNum(row.f3) ?? (prevClose > 0 ? roundPrice(((price - prevClose) / prevClose) * 100, 2) : 0),
      volumeLots,
      turnoverWan: roundPrice(turnoverYuan / 10_000, 2),
      turnoverRatePct: finiteNum(row.f8),
      peTtm: finiteNum(row.f9),
      pb: finiteNum(row.f23),
      totalMarketCapYi: totalCap ? roundPrice(totalCap / 1e8, 2) : undefined,
      circMarketCapYi: circCap ? roundPrice(circCap / 1e8, 2) : undefined,
      timestamp: (observed??new Date()).toISOString(),
      sourceTimestamp:observed?new Date(observed.getTime()+28800000).toISOString().slice(0,19).replace("T"," "):undefined,
      provider: "eastmoney",
    });
  }
  return out;
}

/** Fetch real-time quotes with automatic Tencent -> Eastmoney dual-source failover. */
export async function fetchAshareQuotes(
  symbols: string[],
  options: AshareHttpOptions = {},
): Promise<AshareQuote[]> {
  const unique = [...new Set(symbols.map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (!unique.length) return [];
  if(options.eastmoneyOnly){
    if(options.tencentOnly)throw Error("指定的行情来源冲突。");
    const found=await fetchEastmoneyQuotesFallback(unique,options);
    if(found.length!==unique.length||!unique.every(s=>found.some(q=>q.symbol===s)))throw Error("东方财富未返回全部指定代码。");
    return found;
  }
  let primaryErr: unknown;
  try {
    const url = `${DEFAULT_TENCENT_QUOTE_URL}${unique.join(",")}`;
    const raw = await requestSmartText(url, options);
    const parsed = parseTencentQuotePayload(raw);
    if (parsed.length > 0) return parsed;
  } catch (err) {
    primaryErr = err;
  }
  if(options.tencentOnly)throw new Error("腾讯行情未返回有效数据，按本次要求不切换其他数据源。");
  try {
    const fallback = await fetchEastmoneyQuotesFallback(unique, options);
    if (fallback.length > 0) return fallback;
  } catch (fallbackErr) {
    throw new Error(
      `A股实时行情双源拉取失败：主源 ${primaryErr instanceof Error ? primaryErr.message : "无数据"}；备源 ${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}`,
    );
  }
  if (primaryErr) {
    throw primaryErr instanceof Error ? primaryErr : new Error(String(primaryErr));
  }
  return [];
}

/** Fetch forward-adjusted (`qfq`) daily K-lines or 60m intraday K-lines with Tencent -> Sina failover. */
export async function fetchAshareKlines(
  symbol: string,
  options: AshareHttpOptions & { count?: number; period?: "day" | "60m"; sinaOnly?:boolean } = {},
): Promise<AshareKlineBar[]> {
  const sym = symbol.trim().toLowerCase();
  const count = clamp(options.count ?? 80, 25, 200);
  const period = options.period ?? "day";

  if (period === "day"&&!options.sinaOnly) {
    try {
      const url = `${DEFAULT_TENCENT_KLINE_URL}?param=${encodeURIComponent(`${sym},day,,,${count},qfq`)}`;
      const payload = await pluginRequestJson<{
        data?: Record<string, { qfqday?: unknown[]; day?: unknown[] }>;
      }>(url, {
        providerLabel: "腾讯A股前复权K线",
        fetchImpl: options.fetchImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
        timeoutMs: options.timeoutMs ?? 12_000,
      });
      const node = payload?.data?.[sym];
      const rawBars = Array.isArray(node?.qfqday)
        ? node.qfqday
        : Array.isArray(node?.day)
          ? node.day
          : [];
      const bars: AshareKlineBar[] = [];
      for (const item of rawBars) {
        if (!Array.isArray(item) || item.length < 6) continue;
        const date = String(item[0] ?? "");
        const open = Number(item[1]);
        const close = Number(item[2]);
        const high = Number(item[3]);
        const low = Number(item[4]);
        const volumeLots = Number(item[5]) || 0;
        if (date && Number.isFinite(close) && close > 0) {
          bars.push({ date, open, high, low, close, volumeLots });
        }
      }
      if (bars.length >= 15) return bars;
    } catch {
      // fall through to Sina K-line source
    }
  }

  // Sina K-line (supports scale=60 intraday or scale=240 daily failover)
  const scale = period === "60m" ? 60 : 240;
  const sinaUrl = `${DEFAULT_SINA_KLINE_URL}?symbol=${encodeURIComponent(sym)}&scale=${scale}&ma=no&datalen=${count}`;
  const rows = await pluginRequestJson<Array<Record<string, unknown>>>(sinaUrl, {
    providerLabel: "新浪A股K线",
    fetchImpl: options.fetchImpl,
    skipPublicUrlCheck: options.skipPublicUrlCheck,
    timeoutMs: options.timeoutMs ?? 12_000,
  });
  if (!Array.isArray(rows)) return [];
  const bars: AshareKlineBar[] = [];
  for (const row of rows) {
    const date = str(row.day);
    const open = Number(row.open);
    const high = Number(row.high);
    const low = Number(row.low);
    const close = Number(row.close);
    if(options.sinaOnly&&(!date||![open,close,high,low].every(v=>Number.isFinite(v)&&v>0)||
        high<Math.max(open,close)||low>Math.min(open,close)||!Number.isSafeInteger(finiteNum(row.volume))||Number(row.volume)<0))
      throw Error("新浪 K 线数据不完整。");
    const volShares = Number(row.volume) || 0;
    if (date && Number.isFinite(close) && close > 0) {
      bars.push({
        date,
        open,
        high,
        low,
        close,
        volumeLots: options.sinaOnly?volShares/100:Math.round(volShares / 100),
      });
    }
  }
  return bars;
}

/* -------------------------------------------------------------------------- */
/* Quantitative Indicators & Position Sizing Math Engine                      */
/* -------------------------------------------------------------------------- */

function calcSma(values: number[], period: number): number {
  if (!values.length) return 0;
  const slice = values.slice(-period);
  return slice.reduce((acc, v) => acc + v, 0) / slice.length;
}

function calcEmaSeries(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]!];
  for (let i = 1; i < values.length; i += 1) {
    out.push(values[i]! * k + out[i - 1]! * (1 - k));
  }
  return out;
}

function calcMacd(closes: number[]): {
  dif: number;
  dea: number;
  hist: number;
  prevDif: number;
  prevDea: number;
  prevHist: number;
} {
  if (closes.length < 5) {
    return { dif: 0, dea: 0, hist: 0, prevDif: 0, prevDea: 0, prevHist: 0 };
  }
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const difSeries = closes.map((_, i) => ema12[i]! - ema26[i]!);
  const deaSeries = calcEmaSeries(difSeries, 9);
  const idx = closes.length - 1;
  const prev = Math.max(0, idx - 1);
  const dif = difSeries[idx]!;
  const dea = deaSeries[idx]!;
  const prevDif = difSeries[prev]!;
  const prevDea = deaSeries[prev]!;
  return {
    dif,
    dea,
    hist: (dif - dea) * 2,
    prevDif,
    prevDea,
    prevHist: (prevDif - prevDea) * 2,
  };
}

function calcRsi(closes: number[], period = 14): number {
  if (closes.length <= 2) return 50;
  let avgGain = 0;
  let avgLoss = 0;
  const start = Math.max(1, closes.length - period * 3);
  let count = 0;
  for (let i = start; i < closes.length; i += 1) {
    const diff = closes[i]! - closes[i - 1]!;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (count < period) {
      avgGain = (avgGain * count + gain) / (count + 1);
      avgLoss = (avgLoss * count + loss) / (count + 1);
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    count += 1;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 95;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcKdj(bars: AshareKlineBar[], period = 9): { k: number; d: number; j: number; prevK: number; prevD: number } {
  let k = 50;
  let d = 50;
  let prevK = 50;
  let prevD = 50;
  const start = Math.max(0, bars.length - 36);
  for (let i = start; i < bars.length; i += 1) {
    const window = bars.slice(Math.max(0, i - period + 1), i + 1);
    const lowN = Math.min(...window.map((b) => b.low));
    const highN = Math.max(...window.map((b) => b.high));
    const rsv = highN > lowN ? ((bars[i]!.close - lowN) / (highN - lowN)) * 100 : 50;
    prevK = k;
    prevD = d;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
  }
  return { k, d, j: 3 * k - 2 * d, prevK, prevD };
}

function calcBollinger(closes: number[], period = 20): {
  upper: number;
  mid: number;
  lower: number;
  percentB: number;
  bandwidthPct: number;
} {
  const slice = closes.slice(-period);
  const mid = calcSma(slice, period);
  const variance = slice.reduce((acc, v) => acc + (v - mid) ** 2, 0) / Math.max(1, slice.length);
  const std = Math.sqrt(variance);
  const upper = mid + 2 * std;
  const lower = Math.max(0.01, mid - 2 * std);
  const last = closes[closes.length - 1] ?? mid;
  const percentB = upper > lower ? (last - lower) / (upper - lower) : 0.5;
  const bandwidthPct = mid > 0 ? ((upper - lower) / mid) * 100 : 0;
  return { upper, mid, lower, percentB, bandwidthPct };
}

function calcAtr(bars: AshareKlineBar[], period = 14): number {
  if (bars.length < 2) return (bars[0]?.close ?? 1) * 0.025;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i += 1) {
    const cur = bars[i]!;
    const prevClose = bars[i - 1]!.close;
    const tr = Math.max(cur.high - cur.low, Math.abs(cur.high - prevClose), Math.abs(cur.low - prevClose));
    trs.push(tr);
  }
  return calcSma(trs, period);
}

function mergeLiveQuoteIntoBars(bars: AshareKlineBar[], quote: AshareQuote): AshareKlineBar[] {
  const quoteDay = /^\d{4}-\d{2}-\d{2}/.exec(quote.timestamp)?.[0] ?? new Date().toISOString().slice(0, 10);
  if (!bars.length) {
    return [
      {
        date: quoteDay,
        open: quote.open,
        high: quote.high,
        low: quote.low,
        close: quote.price,
        volumeLots: quote.volumeLots,
      },
    ];
  }
  const copy = bars.map((b) => ({ ...b }));
  const last = copy[copy.length - 1]!;
  if (last.date.slice(0, 10) === quoteDay) {
    last.close = quote.price;
    last.high = Math.max(last.high, quote.high, quote.price);
    last.low = Math.min(last.low, quote.low > 0 ? quote.low : quote.price, quote.price);
    if (quote.volumeLots > 0) last.volumeLots = quote.volumeLots;
  } else if (quoteDay > last.date.slice(0, 10)) {
    copy.push({
      date: quoteDay,
      open: quote.open,
      high: quote.high,
      low: quote.low,
      close: quote.price,
      volumeLots: quote.volumeLots,
    });
  }
  return copy;
}

/**
 * Deterministic multi-factor A-share quant signal & risk-parity trade plan engine.
 */
export function analyzeStockQuant(
  quote: AshareQuote,
  rawBars: AshareKlineBar[],
  benchmarkBars: AshareKlineBar[] = [],
  options: {
    strategy?: AshareStrategyStyle;
    maxSinglePositionPct?: number;
    now?: Date;
  } = {},
): AshareQuantReport {
  const strategy = options.strategy ?? "balanced";
  const maxPosCap = clamp(options.maxSinglePositionPct ?? 15, 5, 30);
  const session = getAshareSessionStatus(options.now);
  const board = detectAshareBoard(quote.symbol, quote.name);
  const dec = board.priceDecimals;

  const bars = mergeLiveQuoteIntoBars(rawBars, quote);
  const closes = bars.map((b) => b.close);
  const price = quote.price;

  const ma5 = calcSma(closes, 5);
  const ma10 = calcSma(closes, 10);
  const ma20 = calcSma(closes, 20);
  const ma60 = calcSma(closes, Math.min(60, closes.length));
  const macd = calcMacd(closes);
  const rsi14 = calcRsi(closes, 14);
  const kdj = calcKdj(bars, 9);
  const boll = calcBollinger(closes, 20);
  const atr14 = Math.max(price * 0.012, calcAtr(bars, 14));
  const atrPct = (atr14 / price) * 100;

  const recent20 = bars.slice(-20);
  const recent60 = bars.slice(-60);
  // Exclude today's bar when measuring prior 20d breakout resistance
  const prior19 = bars.length > 3 ? bars.slice(-20, -1) : recent20;
  const support20d = Math.min(...recent20.map((b) => b.low));
  const resistance20d = Math.max(...prior19.map((b) => b.high));
  const support60d = Math.min(...recent60.map((b) => b.low));
  const resistance60d = Math.max(...recent60.map((b) => b.high));

  // Intraday elapsed-time adjusted 5-day volume ratio
  const prev5Vols = bars.length >= 2 ? bars.slice(-6, -1).map((b) => b.volumeLots).filter((v) => v > 0) : [];
  const avg5Vol = prev5Vols.length ? calcSma(prev5Vols, prev5Vols.length) : bars[bars.length - 1]!.volumeLots || 1;
  const projectedFullDayVol =
    session.inSession && session.elapsedDayFraction > 0
      ? quote.volumeLots / session.elapsedDayFraction
      : bars[bars.length - 1]!.volumeLots;
  const volumeRatio5d = avg5Vol > 0 ? roundPrice(projectedFullDayVol / avg5Vol, 2) : 1;

  const close5Ago = closes[Math.max(0, closes.length - 6)] ?? price;
  const close20Ago = closes[Math.max(0, closes.length - 21)] ?? price;
  const return5dPct = close5Ago > 0 ? roundPrice(((price - close5Ago) / close5Ago) * 100, 2) : 0;
  const return20dPct = close20Ago > 0 ? roundPrice(((price - close20Ago) / close20Ago) * 100, 2) : 0;

  // Market regime from CSI 300 benchmark
  let marketRegime: "bullish" | "neutral" | "cautious" = "neutral";
  let relativeStrength20dPct: number | undefined;
  if (benchmarkBars.length >= 20) {
    const bmCloses = benchmarkBars.map((b) => b.close);
    const bmLast = bmCloses[bmCloses.length - 1]!;
    const bmMa20 = calcSma(bmCloses, 20);
    const bmMa60 = calcSma(bmCloses, Math.min(60, bmCloses.length));
    const bm20Ago = bmCloses[Math.max(0, bmCloses.length - 21)] ?? bmLast;
    const bmRet20 = bm20Ago > 0 ? ((bmLast - bm20Ago) / bm20Ago) * 100 : 0;
    relativeStrength20dPct = roundPrice(return20dPct - bmRet20, 2);
    if (bmLast >= bmMa20 && bmMa20 >= bmMa60 * 0.995) marketRegime = "bullish";
    else if (bmLast < bmMa20 * 0.985) marketRegime = "cautious";
  }

  const macdGoldenCross = macd.prevDif <= macd.prevDea && macd.dif > macd.dea;
  const macdBullish = macd.dif > macd.dea && macd.hist >= macd.prevHist;
  const macdTurningUp = macd.hist > macd.prevHist && macd.prevHist < 0;
  const kdjGoldenCross = kdj.prevK <= kdj.prevD && kdj.k > kdj.d;

  const macdState = macdGoldenCross
    ? "金叉刚形成"
    : macd.dif > macd.dea
      ? macd.hist >= macd.prevHist
        ? "多头红柱扩张"
        : "多头红柱收敛"
      : macdTurningUp
        ? "绿柱缩短拐头"
        : "空头绿柱";

  // Multi-factor scoring (base 50 -> 0..100)
  let score = 50;
  const reasons: string[] = [];
  const riskFlags: string[] = [];

  // 1. Trend structure
  if (price >= ma20 && ma20 >= ma60) {
    score += 12;
    reasons.push(`中期均线多头排列（现价 ${price.toFixed(dec)} 站稳 MA20 ${ma20.toFixed(dec)} / MA60 ${ma60.toFixed(dec)}）`);
  } else if (price >= ma20 && ma5 >= ma10) {
    score += 7;
    reasons.push(`短中期均线拐头向上（站上 MA20 ${ma20.toFixed(dec)}）`);
  } else if (price < ma20 && price < ma60) {
    score -= strategy === "value_reversal" ? 4 : 12;
    riskFlags.push(`现价位于 MA20/MA60 下方，中期趋势尚未转强`);
  }

  // 2. Setup archetype detection
  let archetype = "震荡观察";
  const distToMa20Pct = ma20 > 0 ? ((price - ma20) / ma20) * 100 : 0;
  const nearPullbackSupport =
    price >= ma20 * 0.985 &&
    price <= ma10 * 1.02 &&
    ma20 >= ma60 * 0.99 &&
    rsi14 >= 40 &&
    rsi14 <= 64;
  const isBreakout =
    price >= resistance20d * 0.995 &&
    volumeRatio5d >= 1.25 &&
    quote.changePct > 0.8 &&
    quote.changePct < board.limitPct * 0.75;
  const isOversoldBounce =
    (rsi14 <= 37 || kdj.j <= 18 || boll.percentB <= 0.16) &&
    (quote.changePct >= 0 || kdjGoldenCross || macdTurningUp) &&
    price >= support60d * 0.98;

  if (isBreakout && (strategy === "balanced" || strategy === "trend")) {
    score += 14;
    archetype = "放量突破共振买点";
    reasons.push(`带量突破近20日箱顶 ${resistance20d.toFixed(dec)}（量比 ${volumeRatio5d}x）`);
  } else if (nearPullbackSupport) {
    score += 13;
    archetype = "上升趋势回踩企稳买点";
    reasons.push(`上升趋势回踩 MA10/MA20 支撑带（偏离 MA20 仅 ${distToMa20Pct >= 0 ? "+" : ""}${distToMa20Pct.toFixed(1)}%）`);
  } else if (isOversoldBounce && (strategy === "balanced" || strategy === "value_reversal")) {
    score += 12;
    archetype = "超跌支撑企稳反弹买点";
    reasons.push(`触及布林下轨/60日支撑区 ${support60d.toFixed(dec)} 出现超跌企稳信号（RSI14=${rsi14.toFixed(1)}）`);
  }

  // 3. Momentum confirmation (MACD + KDJ + RSI)
  if (macdGoldenCross) {
    score += 8;
    reasons.push("MACD 日线触发金叉确认");
  } else if (macdBullish) {
    score += 5;
    reasons.push("MACD 处于多头动能扩张区间");
  } else if (macdTurningUp) {
    score += 3;
    reasons.push("MACD 绿柱连续缩短，下跌动能衰减");
  } else {
    score -= 5;
  }

  if (kdjGoldenCross && kdj.k < 75) {
    score += 5;
    reasons.push(`KDJ 低位金叉向上（K=${kdj.k.toFixed(1)}, J=${kdj.j.toFixed(1)}）`);
  }

  // 4. Volume & intraday VWAP / orderbook confirmation
  if (quote.intradayVwap && price >= quote.intradayVwap) {
    score += 3;
    reasons.push(`日内价格运行于分时均价线 VWAP（${quote.intradayVwap.toFixed(dec)}）上方`);
  }
  if (volumeRatio5d >= 1.2 && volumeRatio5d <= 3.2 && quote.changePct > 0) {
    score += 4;
  } else if (volumeRatio5d > 3.8 && quote.changePct < 0) {
    score -= 9;
    riskFlags.push(`高位放量下跌（量比 ${volumeRatio5d}x），短线抛压较重`);
  }
  if (typeof quote.orderBookImbalancePct === "number" && quote.orderBookImbalancePct >= 18) {
    score += 2;
  }

  // 5. Relative strength vs CSI 300 & fundamental sanity
  if (typeof relativeStrength20dPct === "number") {
    if (relativeStrength20dPct >= 3) {
      score += 4;
      reasons.push(`近20日跑赢沪深300基准 +${relativeStrength20dPct.toFixed(1)}%`);
    } else if (relativeStrength20dPct <= -6) {
      score -= 4;
    }
  }
  if (quote.peTtm !== undefined && quote.peTtm > 0 && quote.peTtm <= 28) {
    score += 3;
    reasons.push(`估值具备安全边际（PE-TTM ${quote.peTtm.toFixed(1)}x）`);
  } else if (quote.peTtm !== undefined && quote.peTtm < 0) {
    score -= 4;
    riskFlags.push("当前 PE-TTM 为负（亏损状态），需严格控制仓位");
  }

  // 6. Anti-chasing & A-share T+1 risk penalties
  if (board.isSt) {
    score -= 25;
    riskFlags.push("ST 风险警示标的，量化策略默认规避");
  }
  if (rsi14 > 78 || boll.percentB > 1.05 || quote.changePct >= board.limitPct * 0.78) {
    score -= 14;
    archetype = "短线过热勿追高";
    riskFlags.push(
      `日内涨幅 ${quote.changePct >= 0 ? "+" : ""}${quote.changePct.toFixed(2)}% / RSI14=${rsi14.toFixed(1)} 偏热，A股 T+1 制度下追高当日无法止损`,
    );
  }
  if (marketRegime === "cautious") {
    score -= 4;
    riskFlags.push("沪深300处于20日均线下方，大盘环境偏谨慎，仓位已自动下调");
  }

  // 7. Compute deterministic entry, stop-loss, take-profit & risk-reward BEFORE final signal gate
  const vwapAnchor = quote.intradayVwap ?? price;
  const pullbackSupport = price >= ma10 ? Math.max(ma10, price - 0.55 * atr14) : price - 0.45 * atr14;
  const buyLowRaw = Math.min(price, Math.max(support20d, (pullbackSupport + vwapAnchor) / 2 - 0.25 * atr14));
  const buyHighRaw = Math.min(price * 1.006, Math.max(buyLowRaw * 1.008, price + 0.15 * atr14));
  const buyPriceLow = roundPrice(clamp(buyLowRaw, price * 0.955, price), dec);
  const buyPriceHigh = roundPrice(clamp(buyHighRaw, buyPriceLow, price * 1.01), dec);
  const idealBuyPrice = roundPrice((buyPriceLow + buyPriceHigh) / 2, dec);

  // ATR + structure stop-loss (clamped between 3.2% and 7.8% below ideal entry)
  const structuralStop = Math.min(support20d * 0.99, idealBuyPrice - 1.75 * atr14);
  const minStopPrice = idealBuyPrice * (board.limitPct >= 20 ? 0.915 : 0.93);
  const maxStopPrice = idealBuyPrice * 0.968;
  const stopLossPrice = roundPrice(clamp(structuralStop, minStopPrice, maxStopPrice), dec);
  const riskPerShare = Math.max(idealBuyPrice * 0.025, idealBuyPrice - stopLossPrice);
  const stopLossPct = roundPrice((riskPerShare / idealBuyPrice) * 100, 2);

  // Target 1 (>= 2.0R or structural resistance) & Target 2 (>= 3.2R)
  const minTarget1 = idealBuyPrice + 2.0 * riskPerShare;
  const structTarget1 = Math.max(resistance20d, boll.upper);
  const sellTargetPrice1 = roundPrice(
    clamp(Math.max(minTarget1, structTarget1), idealBuyPrice * 1.05, idealBuyPrice * 1.22),
    dec,
  );
  const sellTargetPrice2 = roundPrice(
    Math.max(sellTargetPrice1 + 1.2 * riskPerShare, Math.min(resistance60d * 1.02, idealBuyPrice + 3.4 * riskPerShare)),
    dec,
  );
  const gainTarget1Pct = roundPrice(((sellTargetPrice1 - idealBuyPrice) / idealBuyPrice) * 100, 2);
  const gainTarget2Pct = roundPrice(((sellTargetPrice2 - idealBuyPrice) / idealBuyPrice) * 100, 2);
  const rewardRiskRatio = roundPrice((sellTargetPrice1 - idealBuyPrice) / riskPerShare, 2);

  score = Math.round(clamp(score, 5, 96));

  let signal: AshareSignalRating;
  let signalLabel: string;
  if (score >= 68 && !board.isSt && rewardRiskRatio >= 1.8) {
    signal = "BUY_SIGNAL";
    signalLabel = "值得关注买入（高胜率量化买点）";
  } else if (score >= 56 && !board.isSt) {
    signal = "WATCH_SETUP";
    signalLabel = "临界观察（等待回踩或放量确认）";
  } else if (score >= 42) {
    signal = "HOLD_WAIT";
    signalLabel = "观望等待（信号未共振）";
  } else {
    signal = "RISK_AVOID";
    signalLabel = "防守规避（趋势走弱或风险偏高）";
    if (archetype === "震荡观察") archetype = "破位/弱势防守";
  }

  // Volatility-targeted risk-parity position sizing:
  // Single trade equity risk budget: 1.1% on BUY_SIGNAL, 0.75% on WATCH_SETUP, 0% on RISK_AVOID
  const marketMultiplier = marketRegime === "bullish" ? 1.05 : marketRegime === "cautious" ? 0.72 : 0.9;
  const baseRiskBudgetPct =
    signal === "BUY_SIGNAL"
      ? score >= 78
        ? 1.2
        : 1.0
      : signal === "WATCH_SETUP"
        ? 0.65
        : 0;
  let rawMaxPos = stopLossPct > 0 ? (baseRiskBudgetPct / stopLossPct) * 100 * marketMultiplier : 0;
  if (rawMaxPos > 0) {
    rawMaxPos = clamp(rawMaxPos, 5, maxPosCap);
  }
  const positionPctMax = signal === "HOLD_WAIT" || signal === "RISK_AVOID" ? 0 : Math.round(rawMaxPos);
  const positionPctMin =
    positionPctMax > 0 ? Math.max(3, Math.round(positionPctMax * 0.65)) : 0;

  const boardRule = `${board.boardLabel}（单日涨跌幅 ±${board.limitPct}%，最小交易单位 ${board.minLotShares} 股，T+1 交收）`;
  const executionAdvice =
    positionPctMax > 0
      ? `建议总持仓比例 ${positionPctMin}%–${positionPctMax}%（单笔止损对应账户总权益回撤约 ${roundPrice((positionPctMax * stopLossPct) / 100, 2)}%）；建议在 ${buyPriceLow.toFixed(dec)}–${buyPriceHigh.toFixed(dec)} 元区间分 2 笔挂单，跌破 ${stopLossPrice.toFixed(dec)} 元无条件止损，触及 ${sellTargetPrice1.toFixed(dec)} 元可止盈半仓、余仓看 ${sellTargetPrice2.toFixed(dec)} 元。`
      : `当前量化评分为 ${score}/100（${signalLabel}），建议暂不建新仓（建议新增仓位 0%），耐心等待价格回踩 ${buyPriceLow.toFixed(dec)} 元附近或右侧放量站稳后再评估。`;

  const marketRegimeLabel =
    marketRegime === "bullish"
      ? "沪深300多头偏暖"
      : marketRegime === "cautious"
        ? "沪深300弱势谨慎"
        : "沪深300震荡中性";

  return {
    symbol: quote.symbol,
    code: quote.code,
    name: quote.name,
    boardLabel: board.boardLabel,
    priceDecimals: dec,
    quote,
    score,
    signal,
    signalLabel,
    archetype,
    marketRegime,
    marketRegimeLabel,
    indicators: {
      ma5: roundPrice(ma5, dec),
      ma10: roundPrice(ma10, dec),
      ma20: roundPrice(ma20, dec),
      ma60: roundPrice(ma60, dec),
      macdDif: roundPrice(macd.dif, 3),
      macdDea: roundPrice(macd.dea, 3),
      macdHist: roundPrice(macd.hist, 3),
      macdState,
      rsi14: roundPrice(rsi14, 1),
      kdjK: roundPrice(kdj.k, 1),
      kdjD: roundPrice(kdj.d, 1),
      kdjJ: roundPrice(kdj.j, 1),
      bollUpper: roundPrice(boll.upper, dec),
      bollMid: roundPrice(boll.mid, dec),
      bollLower: roundPrice(boll.lower, dec),
      bollPercentB: roundPrice(boll.percentB, 2),
      atr14: roundPrice(atr14, dec),
      atrPct: roundPrice(atrPct, 2),
      support20d: roundPrice(support20d, dec),
      resistance20d: roundPrice(resistance20d, dec),
      support60d: roundPrice(support60d, dec),
      resistance60d: roundPrice(resistance60d, dec),
      volumeRatio5d,
      return5dPct,
      return20dPct,
      relativeStrength20dPct,
    },
    reasons,
    riskFlags,
    tradePlan: {
      buyPriceLow,
      buyPriceHigh,
      idealBuyPrice,
      stopLossPrice,
      stopLossPct,
      sellTargetPrice1,
      sellTargetPrice2,
      gainTarget1Pct,
      gainTarget2Pct,
      rewardRiskRatio,
      positionPctMin,
      positionPctMax,
      boardRule,
      minLotShares: board.minLotShares,
      executionAdvice,
    },
  };
}

export function formatQuantReportMarkdown(report: AshareQuantReport): string {
  const { quote, indicators: ind, tradePlan: plan } = report;
  const dec = report.priceDecimals;
  const sign = quote.changePct >= 0 ? "+" : "";
  const lines = [
    `### ${report.name}（${report.symbol.toUpperCase()} · ${report.boardLabel}） — 量化评分 **${report.score}/100**｜${report.signalLabel}`,
    `- **实时行情（${quote.provider === "tencent" ? "腾讯直连" : "东财直连"} · ${quote.timestamp}）**：现价 **¥${quote.price.toFixed(dec)}**（${sign}${quote.changePct.toFixed(2)}% / ${sign}${quote.change.toFixed(dec)}），今开 ${quote.open.toFixed(dec)}，最高 ${quote.high.toFixed(dec)}，最低 ${quote.low.toFixed(dec)}，成交额 ${(quote.turnoverWan / 10_000).toFixed(2)} 亿元${quote.turnoverRatePct !== undefined ? `，换手率 ${quote.turnoverRatePct.toFixed(2)}%` : ""}${quote.intradayVwap ? `，分时均价 ¥${quote.intradayVwap.toFixed(dec)}` : ""}${quote.peTtm !== undefined ? `，PE-TTM ${quote.peTtm.toFixed(1)}` : ""}`,
    `- **量化形态与大盘环境**：**${report.archetype}**｜大盘基准：${report.marketRegimeLabel}${ind.relativeStrength20dPct !== undefined ? `（20日相对沪深300超额 ${ind.relativeStrength20dPct >= 0 ? "+" : ""}${ind.relativeStrength20dPct.toFixed(2)}%）` : ""}`,
    `- **核心技术指标**：MA5/10/20/60 = ${ind.ma5.toFixed(dec)} / ${ind.ma10.toFixed(dec)} / ${ind.ma20.toFixed(dec)} / ${ind.ma60.toFixed(dec)}｜MACD(${ind.macdState}, DIF=${ind.macdDif}, DEA=${ind.macdDea})｜RSI14=${ind.rsi14}｜KDJ(${ind.kdjK}/${ind.kdjD}/${ind.kdjJ})｜ATR14=${ind.atr14.toFixed(dec)}(${ind.atrPct}%)｜5日量比=${ind.volumeRatio5d}x`,
    `- **交易计划与仓位风控参考（仅提醒，不自动下单）**：`,
    `  - **建议买入价格区间**：**¥${plan.buyPriceLow.toFixed(dec)} – ¥${plan.buyPriceHigh.toFixed(dec)}**（理想挂单参考价 **¥${plan.idealBuyPrice.toFixed(dec)}**）`,
    `  - **目标卖出（止盈）价**：第一目标 **¥${plan.sellTargetPrice1.toFixed(dec)}**（+${plan.gainTarget1Pct}%）｜第二波段目标 **¥${plan.sellTargetPrice2.toFixed(dec)}**（+${plan.gainTarget2Pct}%）`,
    `  - **止损卖出价**：**¥${plan.stopLossPrice.toFixed(dec)}**（-${plan.stopLossPct}%，第一目标盈亏比 **${plan.rewardRiskRatio} : 1**）`,
    `  - **建议持仓比例**：**${plan.positionPctMax > 0 ? `${plan.positionPctMin}% – ${plan.positionPctMax}%` : "0%（暂不建仓/观望）"}**（${plan.boardRule}）`,
    `  - **执行纪律**：${plan.executionAdvice}`,
  ];
  if (report.reasons.length) {
    lines.push(`- **多因子共振依据**：${report.reasons.join("；")}`);
  }
  if (report.riskFlags.length) {
    lines.push(`- **风险提示**：${report.riskFlags.join("；")}`);
  }
  return lines.join("\n");
}

export async function runAshareQuantScan(
  input: {
    symbols?: string;
    strategy?: AshareStrategyStyle;
    maxSinglePositionPct?: number;
    defaultCount?: number;
    maxCount?: number;
  },
  options: AshareHttpOptions = {},
): Promise<{
  session: ReturnType<typeof getAshareSessionStatus>;
  benchmarkQuote?: AshareQuote;
  reports: AshareQuantReport[];
}> {
  const session = getAshareSessionStatus(options.now);
  const resolved = await resolveAshareSymbols(input.symbols, {
    ...options,
    defaultCount: input.defaultCount ?? 8,
    maxCount: input.maxCount ?? 16,
  });
  if (!resolved.length) {
    throw new Error("未解析到有效的 A股代码或股票名称，请输入如 600519、300750、贵州茅台、宁德时代 或 core。");
  }
  const quoteTargets = resolved.includes(ASHARE_BENCHMARK_SYMBOL)
    ? resolved
    : [ASHARE_BENCHMARK_SYMBOL, ...resolved];
  const quotes = await fetchAshareQuotes(quoteTargets, options);
  const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));
  const benchmarkQuote = quoteMap.get(ASHARE_BENCHMARK_SYMBOL);
  const benchmarkBars = await fetchAshareKlines(ASHARE_BENCHMARK_SYMBOL, { ...options, count: 75 }).catch(() => []);

  const targetQuotes = resolved.map((sym) => quoteMap.get(sym)).filter((q): q is AshareQuote => Boolean(q));
  const reports = await Promise.all(
    targetQuotes.map(async (q) => {
      const bars = await fetchAshareKlines(q.symbol, { ...options, count: 75 }).catch(() => []);
      return analyzeStockQuant(q, bars, benchmarkBars, {
        strategy: input.strategy,
        maxSinglePositionPct: input.maxSinglePositionPct,
        now: options.now,
      });
    }),
  );
  reports.sort((a, b) => b.score - a.score);
  return { session, benchmarkQuote, reports };
}

/* -------------------------------------------------------------------------- */
/* Always-On Source Poller                                                    */
/* -------------------------------------------------------------------------- */

export async function fetchAshareSourceItems(
  source: Source,
  pluginConfig: Record<string, unknown>,
  options: AshareHttpOptions = {},
): Promise<SourceItem[]> {
  const cfg = source.config as Record<string, unknown>;
  const symbols =
    str(cfg.symbols) || str(source.config.query) || str(pluginConfig.defaultWatchlist) || "core";
  const strategyRaw = str(cfg.strategy) || str(pluginConfig.defaultStrategy) || "balanced";
  const strategy: AshareStrategyStyle =
    strategyRaw === "trend" || strategyRaw === "value_reversal" ? strategyRaw : "balanced";
  const minBuyScore = clamp(finiteNum(cfg.minBuyScore) ?? 66, 45, 92);
  const maxSinglePositionPct = clamp(
    finiteNum(cfg.maxSinglePositionPct) ?? finiteNum(pluginConfig.maxSinglePositionPct) ?? 15,
    5,
    30,
  );
  const belowBuyPrice = finiteNum(cfg.belowBuyPrice);
  const aboveSellPrice = finiteNum(cfg.aboveSellPrice);
  const signalOnly = cfg.signalOnly === true;

  const scan = await runAshareQuantScan(
    { symbols, strategy, maxSinglePositionPct, defaultCount: 8, maxCount: 14 },
    options,
  );
  if (!scan.reports.length) return [];

  const now = options.now ?? new Date();
  const shanghaiDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const sessionBucket = scan.session.sessionLabel.includes("早盘") || scan.session.sessionLabel.includes("竞价")
    ? "am"
    : scan.session.sessionLabel.includes("午盘")
      ? "pm"
      : "close";

  const items: SourceItem[] = [];
  const triggered = scan.reports.filter((r) => {
    if (r.score >= minBuyScore && r.signal === "BUY_SIGNAL") return true;
    if (belowBuyPrice !== undefined && r.quote.price <= belowBuyPrice) return true;
    if (aboveSellPrice !== undefined && r.quote.price >= aboveSellPrice) return true;
    return false;
  });

  for (const r of triggered.slice(0, 5)) {
    const dec = r.priceDecimals;
    const priceTriggerTag =
      belowBuyPrice !== undefined && r.quote.price <= belowBuyPrice
        ? `跌入设定关注价≤${belowBuyPrice}`
        : aboveSellPrice !== undefined && r.quote.price >= aboveSellPrice
          ? `触及设定止盈线≥${aboveSellPrice}`
          : `量化买点${r.score}分`;
    const sigHash = crypto
      .createHash("sha256")
      .update(`${r.symbol}:${shanghaiDay}:${sessionBucket}:${priceTriggerTag}:${Math.round(r.quote.price / Math.max(0.01, r.indicators.atr14 * 0.5))}`)
      .digest("hex")
      .slice(0, 10);

    items.push({
      externalId: `ashare:signal:${r.symbol}:${shanghaiDay}:${sigHash}`,
      title: `【A股量化买点提醒】${r.name}(${r.code}) 现价¥${r.quote.price.toFixed(dec)}（评分 ${r.score}/100 · ${r.archetype}）`,
      url: `https://gu.qq.com/${r.symbol}`,
      publishedAt: now.toISOString(),
      abstract:
        `${formatQuantReportMarkdown(r)}\n\n` +
        `大盘状态：${scan.benchmarkQuote ? `沪深300 ${scan.benchmarkQuote.price.toFixed(2)}（${scan.benchmarkQuote.changePct >= 0 ? "+" : ""}${scan.benchmarkQuote.changePct.toFixed(2)}%）` : r.marketRegimeLabel} · 盘口时段：${scan.session.sessionLabel}\n` +
        ASHARE_COMPLIANCE_NOTICE,
    });
  }

  // When not strictly signalOnly (default for user watchlists & starter templates), emit 1 consolidated
  // session pulse per trading session window (am / pm / close) so the user always gets a concrete live quant digest
  // even when the market is cautious and zero stocks crossed minBuyScore.
  if (items.length === 0 && !signalOnly) {
    const top = scan.reports.slice(0, 4);
    const bmText = scan.benchmarkQuote
      ? `沪深300 ${scan.benchmarkQuote.price.toFixed(2)}（${scan.benchmarkQuote.changePct >= 0 ? "+" : ""}${scan.benchmarkQuote.changePct.toFixed(2)}%）`
      : top[0]!.marketRegimeLabel;
    items.push({
      externalId: `ashare:pulse:${source.id}:${shanghaiDay}:${sessionBucket}`,
      title: `【A股量化盯盘巡检】${scan.session.sessionLabel} · ${bmText}｜榜首 ${top[0]!.name}(${top[0]!.score}分)`,
      url: `https://gu.qq.com/${top[0]!.symbol}`,
      publishedAt: now.toISOString(),
      abstract:
        `本轮共实时扫描 ${scan.reports.length} 只 A股标的（时段：${scan.session.sessionLabel}，基准：${bmText}，当前未出现 ≥${minBuyScore} 分的强共振买点，建议保持耐心不强行出手）：\n\n` +
        top.map((r) => formatQuantReportMarkdown(r)).join("\n\n") +
        `\n\n${ASHARE_COMPLIANCE_NOTICE}`,
    });
  }

  return items;
}

function toolOk(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }] };
}

function toolFail(text: string): ToolExecutionResult {
  return { content: [{ type: "text", text }], isError: true };
}

// Standalone measurements use the provider's closing labels in Shanghai time.
// Do not fill absent prices or volume from another series or the local clock.
export function completedSinaBars(rows: AshareKlineBar[], period: "day"|"60m", count: number, now=Date.now()) {
  const closed = new Map<string, AshareKlineBar>();
  for(const bar of rows){
    const date = bar.date;
    const stamp = period==="day" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date+" 15:00:00" :
      period==="60m" && /^\d{4}-\d{2}-\d{2} (10:30|11:30|14:00|15:00):00$/.test(date) ? date : "";
    const time=Date.parse(stamp.replace(" ","T")+"+08:00");
    if(!stamp || !Number.isFinite(time)||new Date(time+28800000).toISOString().slice(0,10)!==date.slice(0,10))
      throw Error("新浪 K 线时间格式异常，无法确认收盘。");
    if(time>now)continue;
    if(closed.has(date)&&JSON.stringify(closed.get(date))!==JSON.stringify(bar))throw Error("新浪同一时点有冲突数据。");
    closed.set(date,bar);
  }
  const bars=[...closed.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-count);
  if(bars.length<count)throw Error("新浪返回的已收盘 K 线样本不足。");
  return bars;
}

async function sinaQuote(symbol:string, args:Record<string,unknown>){
  const period=args.period??"day";
  if(period!=="day"&&period!=="60m")throw Error("仅支持 day 或 60m。");
  const count=clamp(Math.trunc(finiteNum(args.count)??10),1,100);
  const bars=completedSinaBars(await fetchAshareKlines(symbol,{period,count:count+1,sinaOnly:true}),period,count);
  const mean=(xs:number[])=>Number((xs.reduce((a,b)=>a+b,0)/xs.length).toFixed(4));
  const first=bars[0]!,last=bars[bars.length-1]!;
  return toolOk([
    `新浪财经 ${symbol} · ${period} · 北京时间 · 仅已收盘，按源端原值。价格单位元，成交量单位股。`,
    "日期或收盘时点 | 开 | 高 | 低 | 收 | 成交量",
    ...bars.map(b=>[b.date,b.open,b.high,b.low,b.close,Math.round(b.volumeLots*100)].join(" | ")),
    `收盘均值 ${mean(bars.map(b=>b.close))}，区间最高 ${Math.max(...bars.map(b=>b.high))}，最低 ${Math.min(...bars.map(b=>b.low))}，末收与首收差 ${roundPrice(last.close-first.close,4)} 元。`,
    ...(count===10?[`前五根平均成交量 ${mean(bars.slice(0,5).map(b=>b.volumeLots*100))} 股，后五根 ${mean(bars.slice(5).map(b=>b.volumeLots*100))} 股。`]:[]),
  ].join("\n"));
}

async function testAshareConnection(_context: PluginToolContext): Promise<{ ok: boolean; message: string }> {
  try {
    const quotes = await fetchAshareQuotes([ASHARE_BENCHMARK_SYMBOL, "sh600519"]);
    if (!quotes.length) {
      return { ok: false, message: "未收到有效 A股实时行情数据。" };
    }
    const summary = quotes
      .map((q) => `${q.name}(${q.code}) ¥${q.price} (${q.changePct >= 0 ? "+" : ""}${q.changePct}%)`)
      .join(" · ");
    return {
      ok: true,
      message: `A股实时行情与前复权 K 线数据源直连正常（${quotes[0]!.provider}）：${summary}`,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export const asharePlugin: PluginManifest = {
  id: "ashare",
  name: "A股行情与量化盯盘",
  access:{aliases:["A股","沪深","盯盘"]},
  description:
    "免 Key 双源直连沪深北 A股实时盘口与前复权 K 线流，内置多因子量化评分（MA/MACD/RSI/KDJ/BOLL/ATR/量比/相对强弱）与波动率仓位风控测算（仅提醒，不代客交易）。",
  icon: "📈",
  category: "source",
  version: "1.0.6",
  defaultEnabled: true,
  value:
    "7×24 常驻紧盯 A股自选股或沪深核心标的池，实时计算技术共振买点、建议买入价区间、止盈卖出价、止损价与持仓比例并第一时间提醒你。",
  setupHint: "免 API Key 开箱即用（腾讯财经 + 东方财富 / 新浪财经双源自动容灾）；严格只读分析，不绑定任何证券交易账户。",
  fields: [
    {key:"quoteProvider",label:"行情查询工具来源",type:"select",default:"auto",options:[
      {value:"auto",label:"自动"},{value:"tencent",label:"仅腾讯盘口"},{value:"eastmoney",label:"仅东方财富盘口"},{value:"sina",label:"仅新浪 K 线"}]},
    {
      key: "defaultWatchlist",
      label: "默认盯盘股票池（可选）",
      type: "text",
      default: "贵州茅台,宁德时代,招商银行,比亚迪,中芯国际,美的集团,紫金矿业,沪深300ETF",
      placeholder: "逗号分隔股票代码或中文名，填 core 使用内置 20 只行业龙头池",
      hint: "对话或监控未指定具体股票时默认扫描该列表。",
    },
    {
      key: "defaultStrategy",
      label: "默认量化策略风格",
      type: "select",
      default: "balanced",
      options: [
        { value: "balanced", label: "均衡多因子（趋势回踩 + 放量突破 + 超跌企稳）" },
        { value: "trend", label: "右侧趋势动量（均线多头 + 突破共振）" },
        { value: "value_reversal", label: "左侧价值超跌（低波支撑 + 超跌反转）" },
      ],
    },
    {
      key: "maxSinglePositionPct",
      label: "单只标的建议持仓上限 %",
      type: "number",
      default: 15,
      min: 5,
      max: 30,
      hint: "量化仓位模型会根据 ATR 波动率与大盘强弱在此上限内动态计算建议仓位。",
    },
  ],
  source: {
    types: ["ashare"],
    label: "A股量化行情盯盘",
    description: "实时轮询 A股盘口与前复权 K 线，识别量化买点并输出建议买入价、卖出止盈/止损价与持仓比例。",
    observe: "poll",
    sourceFields: [
      {
        key: "symbols",
        label: "盯盘股票（代码或中文简称，逗号分隔）",
        type: "text",
        required: true,
        default: "贵州茅台,宁德时代,招商银行,比亚迪,中芯国际,美的集团,紫金矿业,沪深300ETF",
        placeholder: "例如 600519,300750,比亚迪 或填 core 扫描沪深龙头池",
      },
      {
        key: "strategy",
        label: "量化信号风格",
        type: "select",
        default: "balanced",
        options: [
          { value: "balanced", label: "均衡多因子（趋势回踩 + 突破共振）" },
          { value: "trend", label: "右侧趋势突破" },
          { value: "value_reversal", label: "超跌支撑反弹" },
        ],
      },
      {
        key: "minBuyScore",
        label: "买点提醒最低量化评分（50–90）",
        type: "number",
        default: 66,
        min: 50,
        max: 90,
      },
      {
        key: "maxSinglePositionPct",
        label: "单票最高建议仓位 %",
        type: "number",
        default: 15,
        min: 5,
        max: 30,
      },
      {
        key: "belowBuyPrice",
        label: "自定低吸提醒价（可选，元）",
        type: "number",
        placeholder: "单只股票跌至 ≤ 该价时触发提醒",
        min: 0,
      },
      {
        key: "aboveSellPrice",
        label: "自定止盈提醒价（可选，元）",
        type: "number",
        placeholder: "单只股票涨至 ≥ 该价时触发提醒",
        min: 0,
      },
      {
        key: "signalOnly",
        label: "仅在触发高分买点或到价时推送（关闭则每盘段附带一次巡检简报）",
        type: "boolean",
        default: false,
      },
    ],
    fetch: ({ source, config }) => fetchAshareSourceItems(source, config),
  },
  tools: [
    {
      name: "ashare_quote",
      label: "查 A股实时盘口行情",
      description:
        "Fetch A-share stock/ETF/index quotes directly (price, intraday change%, OHLC, turnover, turnover rate, PE-TTM, PB, orderbook imbalance, VWAP). No subscription needed. Pass provider=eastmoney or tencent for a single-source snapshot. For Sina OHLCV pass provider=sina with one code, period and count. Read-only, never trades.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          provider:{type:"string",enum:["tencent","eastmoney","sina"]},
          period:{type:"string",enum:["day","60m"],description:"新浪已收盘 K 线周期"},
          count:{type:"integer",minimum:1,maximum:100,description:"新浪 K 线条数"},
          symbols: {
            type: "string",
            description:
              "Comma-separated A-share codes or Chinese names (e.g. '600519,300750,比亚迪,沪深300' or 'core').",
          },
        },
        required: ["symbols"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const raw = str(args.symbols) || str(context.config.defaultWatchlist) || "core";
          const pin=str(context.config.quoteProvider)||"auto";
          const provider=str(args.provider)||(context.tencentOnly?"tencent":pin);
          if(!["auto","tencent","eastmoney","sina"].includes(provider)||pin!=="auto"&&pin!==provider||context.tencentOnly&&provider!=="tencent")
            return toolFail("行情来源与限定条件冲突。");
          const pinned=provider!=="auto";
          const tokens=raw.split(/[,，;；\s、|]+/).filter(Boolean);
          if(pinned&&(!tokens.length||tokens.length>15||!tokens.every(t=>normalizeAshareCode(t))))
            return toolFail("限定行情来源时请明确股票代码。");
          if(provider==="sina"){
            if(tokens.length!==1)return toolFail("新浪 K 线每次只查一个代码。");
            return await sinaQuote(normalizeAshareCode(tokens[0]!)!,args);
          }
          const resolved = await resolveAshareSymbols(raw, { defaultCount: 8, maxCount: 15 });
          if (!resolved.length) {
            return toolFail(`未识别到有效 A股标的：「${raw}」。请输入 6 位代码（如 600519、300750）或中文股票简称。`);
          }
          const targets = pinned||resolved.includes(ASHARE_BENCHMARK_SYMBOL)
            ? resolved
            : [ASHARE_BENCHMARK_SYMBOL, ...resolved];
          const quotes = await fetchAshareQuotes(targets,{tencentOnly:provider==="tencent",eastmoneyOnly:provider==="eastmoney"});
          if (!quotes.length) return toolFail("暂未获取到实时盘口数据，请稍后重试。");
          const single=quotes.length===1?quotes[0]:undefined;
          if(context.tencentOnly&&single?.sourceTimestamp&&resolved.length===1&&resolved[0]===single.symbol)
            context.onObservation?.({kind:"status",scope:"tencent/"+single.symbol,items:[
              {key:"行情时间",value:single.sourceTimestamp},{key:"现价（元）",value:single.price},
              {key:"涨跌幅（%）",value:single.changePct},{key:"今开",value:single.open},
              {key:"最高",value:single.high},{key:"最低",value:single.low},
              {key:"成交额（亿元）",value:Number((single.turnoverWan/10000).toFixed(2))},
              ...(single.orderBookImbalancePct===undefined?[]:[{key:"五档委比（%）",value:single.orderBookImbalancePct}])
            ]});
          const session = getAshareSessionStatus();
          const lines = quotes.map((q) => {
            const sign = q.changePct >= 0 ? "+" : "";
            const extras = [
              q.sourceTimestamp?`行情时间 ${q.sourceTimestamp}（北京时间）`:"来源未提供可核实的行情时间",
              `昨收 ${q.prevClose}`,
              `今开 ${q.open}`,
              `最高 ${q.high}`,
              `最低 ${q.low}`,
              `成交额 ${(q.turnoverWan / 10_000).toFixed(2)}亿`,
              q.turnoverRatePct !== undefined ? `换手 ${q.turnoverRatePct}%` : "",
              q.intradayVwap !== undefined ? `均价 ${q.intradayVwap}` : "",
              q.peTtm !== undefined ? `PE-TTM ${q.peTtm}` : "",
              q.pb !== undefined ? `PB ${q.pb}` : "",
              q.orderBookImbalancePct !== undefined ? `五档委比 ${q.orderBookImbalancePct >= 0 ? "+" : ""}${q.orderBookImbalancePct}%` : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return `- **${q.name}** (${q.symbol.toUpperCase()}): **¥${q.price}** (${sign}${q.changePct}% / ${sign}${q.change}) ｜ ${extras}`;
          });
          return toolOk(
            `A股实时行情快照（${session.sessionLabel} · 数据源 ${quotes[0]!.provider}）：\n${lines.join("\n")}\n\n${ASHARE_COMPLIANCE_NOTICE}`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "ashare_quant_analyze",
      label: "A股多因子量化分析与买卖价/仓位测算",
      description:
        "Run full quantitative technical & risk-management analysis on A-share stocks using live ticks + forward-adjusted (qfq) K-lines (MA5/10/20/60, MACD, RSI14, KDJ, Bollinger, ATR14, 5d volume ratio, CSI300 relative strength). Outputs quant buy score, suggested buy price zone, target sell (take-profit) prices, stop-loss sell price, reward/risk ratio, and suggested position percentage. Strictly advisory; never executes trades.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          symbols: {
            type: "string",
            description: "Comma-separated A-share stock codes or Chinese names (up to 8 stocks, e.g. '600519,宁德时代,比亚迪').",
          },
          strategy: {
            type: "string",
            enum: ["balanced", "trend", "value_reversal"],
            description: "Quantitative signal style (default 'balanced').",
          },
          maxSinglePositionPct: {
            type: "number",
            description: "Maximum single-stock position cap % of portfolio (default 15).",
          },
        },
        required: ["symbols"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const strategyRaw = str(args.strategy) || str(context.config.defaultStrategy) || "balanced";
          const strategy: AshareStrategyStyle =
            strategyRaw === "trend" || strategyRaw === "value_reversal" ? strategyRaw : "balanced";
          const maxPos =
            finiteNum(args.maxSinglePositionPct) ?? finiteNum(context.config.maxSinglePositionPct) ?? 15;
          const scan = await runAshareQuantScan({
            symbols: str(args.symbols),
            strategy,
            maxSinglePositionPct: maxPos,
            defaultCount: 5,
            maxCount: 8,
          });
          const bmLine = scan.benchmarkQuote
            ? `沪深300基准：${scan.benchmarkQuote.price}（${scan.benchmarkQuote.changePct >= 0 ? "+" : ""}${scan.benchmarkQuote.changePct}%）`
            : "沪深300基准已纳入对比";
          const body = scan.reports.map((r) => formatQuantReportMarkdown(r)).join("\n\n");
          return toolOk(
            `A股多因子量化诊断报告（${scan.session.sessionLabel} · ${bmLine}）：\n\n${body}\n\n${ASHARE_COMPLIANCE_NOTICE}`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "ashare_screen",
      label: "A股量化选股扫描（筛出高胜率买点）",
      description:
        "Screen a candidate pool of A-share stocks (user watchlist or built-in 20-stock CSI-300 sector leader pool 'core') to rank top actionable buy opportunities with concrete buy price range, take-profit sell price, stop-loss price, and suggested position sizing %. Strictly advisory; never executes trades.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          pool: {
            type: "string",
            description: "Optional comma-separated stock codes/names, or 'core' (default) to scan the 20-stock CSI-300 sector leader & ETF pool.",
          },
          strategy: {
            type: "string",
            enum: ["balanced", "trend", "value_reversal"],
            description: "Strategy style (default 'balanced').",
          },
          topN: {
            type: "number",
            description: "Number of top-ranked candidates to return in full detail (default 5, max 10).",
          },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const pool = str(args.pool) || "core";
          const topN = clamp(Math.round(finiteNum(args.topN) ?? 5), 1, 10);
          const strategyRaw = str(args.strategy) || str(context.config.defaultStrategy) || "balanced";
          const strategy: AshareStrategyStyle =
            strategyRaw === "trend" || strategyRaw === "value_reversal" ? strategyRaw : "balanced";
          const maxPos = finiteNum(context.config.maxSinglePositionPct) ?? 15;
          const scan = await runAshareQuantScan({
            symbols: pool,
            strategy,
            maxSinglePositionPct: maxPos,
            defaultCount: 16,
            maxCount: 20,
          });
          const actionable = scan.reports.filter((r) => r.signal === "BUY_SIGNAL");
          const topReports = scan.reports.slice(0, topN);
          const bmLine = scan.benchmarkQuote
            ? `沪深300 ${scan.benchmarkQuote.price}（${scan.benchmarkQuote.changePct >= 0 ? "+" : ""}${scan.benchmarkQuote.changePct}%）`
            : "";
          const header =
            `A股量化扫描完成（时段：${scan.session.sessionLabel}${bmLine ? ` · ${bmLine}` : ""} · 共扫描 ${scan.reports.length} 只标的，其中触发「值得关注买入」信号 **${actionable.length}** 只）：\n\n`;
          const body = topReports.map((r) => formatQuantReportMarkdown(r)).join("\n\n");
          return toolOk(`${header}${body}\n\n${ASHARE_COMPLIANCE_NOTICE}`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【A股行情与量化盯盘铁律】\n" +
    "1. 严禁代客理财或宣称能自动下单买卖：本任务绝对不执行任何证券买入/卖出交易，仅作为用户的实时量化盯盘参谋。\n" +
    "2. 每次研判必须调用 `ashare_quant_analyze` 或 `ashare_screen` 获取真实盘口与前复权 K 线指标，严禁凭记忆编造股价、均线或涨跌幅。\n" +
    "3. 当标的达到值得关注买入条件（或用户询问具体标的）时，汇报必须清晰给出四项核心量化参数：\n" +
    "   ① 触发买点的多因子依据（趋势/均线、MACD/RSI/KDJ、量比/分时均价 VWAP、相对沪深300强弱）；\n" +
    "   ② 建议买入价格区间（元）；\n" +
    "   ③ 目标卖出止盈价（第一目标价 / 波段目标价）与刚性止损卖出价（含盈亏比）；\n" +
    "   ④ 建议持仓比例（占总资金 %，结合 ATR 波动率、大盘强弱与 A股 T+1 分批纪律）。\n" +
    "4. 若当前盘面偏弱、追高风险过大或无高胜率买点，应坦诚建议「观望等待 / 新增仓位 0%」，宁缺毋滥。",
  chatHint:
    "可实时拉取 A股股票/ETF/指数盘口与前复权 K 线，运行多因子量化评分（`ashare_quote` / `ashare_quant_analyze` / `ashare_screen`），输出建议买入价、止盈/止损卖出价与建议持仓比例，并可创建 `ashare` 常驻量化盯盘任务（仅提醒不交易）。",
  test: (context) => testAshareConnection(context),
};
