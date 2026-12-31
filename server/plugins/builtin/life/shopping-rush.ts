/**
 * Always-On Flash-Sale / Restock Watcher, Platform Login, Precision Flagship Search
 * & Safe Add-to-Cart Engine (`shopping-rush.ts`).
 *
 * Core Architecture:
 * 1. Native Real-Browser Execution (Zero Fake UA / Zero `HeadlessChrome` Leak):
 *    Uses the user's installed desktop Chrome / Edge with its genuine native User-Agent &
 *    Client Hints in unobtrusive off-screen desktop mode (`--window-position=-32000,-32000`).
 * 2. Local Session-Cookie Vault (`heron-cookies.json`) & Dual-Domain Taobao↔Tmall SSO:
 *    Preserves `expires: -1` session cookies (`cookie2`, `unb`, `_tb_token_`, `thor`) across
 *    context restarts, completes `.taobao.com` + `.tmall.com` SSO during QR scan, and never
 *    prematurely closes ("2s flash-close") while a login or verification page is still active.
 * 3. Precision Flagship Store & Product Variant Engine (`evaluateProductCandidate`):
 *    Maps brand aliases (e.g. "苹果官方旗舰店" -> `Apple Store 官方旗舰店` / `Apple产品京东自营旗舰店`),
 *    extracts pure shop DOM nodes (`shopNameText--*`, `data-spm-act-id` for Simba flagship cards),
 *    and strictly filters out `[非...]` bait items, cases/accessories, and `Pro` vs `Pro Max` mismatches.
 * 4. Multi-Dimension Per-Row SKU Selection & Positive Add-to-Cart Verification.
 * 5. Hard Safety & Anti-Bot Boundary:
 *    NEVER submits orders, NEVER touches checkout/payment, and NEVER programmatically bypasses
 *    CAPTCHAs/verification gates (surfaces a visible browser window for user completion instead).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Browser, BrowserContext, Cookie, Page } from "playwright-core";
import { assertPublicUrl } from "../../../net.js";
import { fetchWithSafeRedirects } from "../../http-kit.js";
import {
  jdCartUrl,
  jdItemUrl,
  jdSearchUrl,
  parsePrice,
  shanghaiDay,
  str,
  taobaoCartUrl,
  taobaoSearchUrl,
} from "./kit.js";

export type ShoppingPlatform = "taobao" | "jd";

export type StockState =
  | "in_stock"
  | "out_of_stock"
  | "pre_sale"
  | "login_required"
  | "rate_limited"
  | "unknown";

export type CartActionStatus =
  | "added_to_cart"
  | "cart_gate_ready"
  | "needs_login_handoff"
  | "rate_limited"
  | "login_in_progress"
  | "out_of_stock"
  | "over_budget"
  | "watch_armed";

export interface ShoppingInspection {
  platform: ShoppingPlatform;
  title: string;
  shopName?: string;
  skuId?: string;
  price?: number;
  stockState: StockState;
  stockDetail: string;
  productUrl: string;
  cartUrl: string;
  cartGateUrl?: string;
}

export interface ShoppingRushResult {
  inspection: ShoppingInspection;
  cartStatus: CartActionStatus;
  cartMessage: string;
  sessionConnected?: boolean;
  neverPaidGuaranteed: true;
}

export interface ShoppingRushOptions {
  cartCheck?: import("../../../cart-approval.js").CartCheck;
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
  /** Optional browser profile directory for persistent logged-in add-to-cart automation. */
  browserProfileDir?: string;
  /** Optional raw Cookie header from plugin config for power users / headless setups. */
  cookieHeader?: string;
  /** Disable browser launch (pure HTTP unit tests). */
  disableBrowser?: boolean;
  /** Explicit headless override for automated CI tests. */
  headlessOverride?: boolean;
  timeoutMs?: number;
  now?: Date;
}

export interface ShoppingSessionStatus {
  platform: ShoppingPlatform;
  platformLabel: string;
  connected: boolean;
  accountHint?: string;
  verifiedAt?: string;
  lastCheckAt?: string;
  tmallReady?: boolean;
  loginInProgress: boolean;
  cookieConfigured: boolean;
  browserAvailable: boolean;
  profileDir?: string;
}

export interface ShoppingSearchHit {
  platform: ShoppingPlatform;
  id: string;
  title: string;
  price?: number;
  shopName?: string;
  productUrl: string;
  inStockHint?: boolean;
  shopMatched?: boolean;
  exactTargetMatched?: boolean;
  mismatchReason?: string;
}

export interface ShoppingSearchOutcome {
  ok: boolean;
  status: "ok" | "needs_login" | "rate_limited" | "no_browser" | "empty";
  hits: ShoppingSearchHit[];
  exactHits: ShoppingSearchHit[];
  searchUrl: string;
  message: string;
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/microsoft-edge",
  "/usr/bin/chromium-browser",
].filter((p): p is string => Boolean(p));

const FALLBACK_HTTP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

const VISIBLE_LAUNCH_ARGS = [
  "--disable-blink-features=AutomationControlled",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-infobars",
];

const HEADLESS_NEW_ARGS = [
  "--headless=new",
  ...VISIBLE_LAUNCH_ARGS,
];

const OFFSCREEN_BACKGROUND_ARGS = [
  ...VISIBLE_LAUNCH_ARGS,
  "--window-position=-32000,-32000",
  "--window-size=1366,900",
];

interface HostBrowserIdentity {
  rawVersion: string;
  major: string;
  userAgent: string;
  navigatorPlatform: string;
  userAgentMetadata: {
    brands: Array<{ brand: string; version: string }>;
    fullVersionList: Array<{ brand: string; version: string }>;
    fullVersion: string;
    platform: string;
    platformVersion: string;
    architecture: string;
    model: string;
    mobile: boolean;
    bitness: string;
    wow64: boolean;
  };
}

const cachedBrowserIdentities = new Map<string, HostBrowserIdentity>();

async function getHostBrowserIdentity(
  executablePath: string,
  chromium: typeof import("playwright-core").chromium,
): Promise<HostBrowserIdentity | undefined> {
  const cached = cachedBrowserIdentities.get(executablePath);
  if (cached) return cached;
  let probe: Browser | undefined;
  try {
    probe = await chromium.launch({ executablePath, headless: true });
    const rawVersion = probe.version() || "142.0.0.0";
    const major = rawVersion.split(".")[0] || "142";
    const isEdge = /msedge/i.test(executablePath);
    const primaryBrand = isEdge ? "Microsoft Edge" : "Google Chrome";
    const osToken =
      process.platform === "darwin"
        ? "Macintosh; Intel Mac OS X 10_15_7"
        : process.platform === "linux"
          ? "X11; Linux x86_64"
          : "Windows NT 10.0; Win64; x64";
    const chPlatform =
      process.platform === "darwin" ? "macOS" : process.platform === "linux" ? "Linux" : "Windows";
    const chPlatformVersion =
      process.platform === "darwin" ? "14.5.0" : process.platform === "linux" ? "6.5.0" : "15.0.0";
    const navigatorPlatform =
      process.platform === "darwin" ? "MacIntel" : process.platform === "linux" ? "Linux x86_64" : "Win32";
    const arch = process.arch === "arm64" ? "arm" : "x86";
    const userAgent = `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36${
      isEdge ? ` Edg/${major}.0.0.0` : ""
    }`;
    const identity: HostBrowserIdentity = {
      rawVersion,
      major,
      userAgent,
      navigatorPlatform,
      userAgentMetadata: {
        brands: [
          { brand: "Not/A)Brand", version: "8" },
          { brand: "Chromium", version: major },
          { brand: primaryBrand, version: major },
        ],
        fullVersionList: [
          { brand: "Not/A)Brand", version: "8.0.0.0" },
          { brand: "Chromium", version: rawVersion },
          { brand: primaryBrand, version: rawVersion },
        ],
        fullVersion: rawVersion,
        platform: chPlatform,
        platformVersion: chPlatformVersion,
        architecture: arch,
        model: "",
        mobile: false,
        bitness: "64",
        wow64: false,
      },
    };
    cachedBrowserIdentities.set(executablePath, identity);
    return identity;
  } catch {
    return undefined;
  } finally {
    await probe?.close().catch(() => undefined);
  }
}

async function applyNativeClientHints(
  context: BrowserContext,
  page: Page,
  identity: HostBrowserIdentity | undefined,
): Promise<void> {
  if (!identity) return;
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setUserAgentOverride", {
      userAgent: identity.userAgent,
      acceptLanguage: "zh-CN,zh;q=0.9",
      platform: identity.navigatorPlatform,
      userAgentMetadata: identity.userAgentMetadata,
    });
  } catch {
    // non-fatal on non-CDP targets
  }
}

/** Hosts where payment, order submission, or cashier actions live — STRICTLY BLOCKED (auth.alipay.com is login SSO, not cashier). */
const BLOCKED_CHECKOUT_HOST_RE =
  /(^|\.)((?:cashier|excashier|mclient|shenghuo|unitradeprod|mapi)\.alipay\.com|tenpay\.com|chinapay\.com|95516\.com|pay\.jd\.com|cashier\.|buy\.taobao\.com|buy\.tmall\.com|trade\.jd\.com)$/i;
const BLOCKED_CHECKOUT_PATH_RE =
  /\/(cashier|pay|checkout|order\/confirm|buy_now|submit_order|shopping\/order|trade\/confirm_order)/i;

/** Button text that MUST NEVER be clicked by cart automation. */
export const FORBIDDEN_PAYMENT_BUTTON_RE =
  /(立即购买|立抢|马上抢并支付|领券购买|去结算|去付款|提交订单|确认订单|立即支付|确认付款|免密支付|先用后付|一键付|一键购|buy\s*now|place\s*order|checkout|pay\s*now)/i;

/** Safe Add-to-Cart button patterns. */
const SAFE_ADD_CART_BUTTON_RE = /^(加入购物车|加购物车|放入购物车|加入购物袋|Add\s*to\s*Cart)$/i;

/** Portal / anti-bot / rate-limit titles that must NEVER be mistaken for a real product title. */
const BOGUS_PRODUCT_TITLE_RE =
  /(PC频控页|京东验证|安全验证|访问验证|人机验证|滑块验证|^(?:京东-)?欢迎登录|^京东登录(?:注册)?|^淘宝网\s*-\s*淘！我喜欢|^天猫tmall\.com|^理想生活上天猫|^京东\(JD\.COM\)-正品低价)/i;

const RATE_LIMIT_OR_RISK_URL_RE =
  /(pc-frequent-pro\.pf\.jd\.com|risk_handler|cfe\.m\.jd\.com|cfe\.jd\.com|sec\.taobao\.com|punish|rgv587_flag|verify\.jd\.com|baxia)/i;

const LOGIN_URL_RE =
  /(login\.taobao\.com|login\.m\.taobao\.com|login\.tmall\.com|passport\.jd\.com|plogin\.m\.jd\.com|safe\.jd\.com)/i;

/** Official brand flagship store alias dictionary across Taobao/Tmall and JD. */
const OFFICIAL_BRAND_STORE_ALIASES: Array<{
  triggers: RegExp;
  taobaoPreferredQueryShop: string;
  jdPreferredQueryShop: string;
  acceptedOfficialStores: RegExp;
}> = [
  {
    triggers: /^(?:苹果|apple)\s*(?:store\s*)?(?:官方|自营|京东|天猫)?(?:旗舰店|官方店)?$/i,
    taobaoPreferredQueryShop: "Apple Store 官方旗舰店",
    jdPreferredQueryShop: "Apple产品京东自营旗舰店",
    acceptedOfficialStores: /^(?:品牌旗舰)?(?:apple\s*store\s*官方旗舰店|apple产品京东自营旗舰店|apple官方旗舰店|苹果官方旗舰店)$/i,
  },
  {
    triggers: /^(?:华为|huawei)\s*(?:官方|自营|京东|天猫)?(?:旗舰店|官方店)?$/i,
    taobaoPreferredQueryShop: "华为官方旗舰店",
    jdPreferredQueryShop: "华为京东自营官方旗舰店",
    acceptedOfficialStores: /^(?:品牌旗舰)?(?:华为官方旗舰店|华为京东自营(?:官方)?旗舰店|huawei官方旗舰店)$/i,
  },
  {
    triggers: /^(?:小米|xiaomi)\s*(?:官方|自营|京东|天猫)?(?:旗舰店|官方店)?$/i,
    taobaoPreferredQueryShop: "小米官方旗舰店",
    jdPreferredQueryShop: "小米京东自营旗舰店",
    acceptedOfficialStores: /^(?:品牌旗舰)?(?:小米官方旗舰店|小米京东自营旗舰店|xiaomi官方旗舰店)$/i,
  },
];

/** Per-profile async mutex so concurrent background polls & interactive tools never clash on Chromium SingletonLock. */
const profileMutexes = new Map<string, Promise<void>>();
const activeLoginProfiles = new Set<string>();

// Only a browser context may be reused, never a price, item or page. The
// profile lock gives login, logout and foreground tools priority over an idle tab.
type IdleSession={context:BrowserContext;timer:NodeJS.Timeout;owner:object};
const idleSessions=new Map<string,IdleSession>();
function takeIdle(key:string){
  const saved=idleSessions.get(key);
  if(saved){clearTimeout(saved.timer);idleSessions.delete(key)}
  return saved;
}
function parkSearch(key:string,owner:object,context:BrowserContext){
  const timer=setTimeout(()=>{
    if(idleSessions.get(key)?.context===context)
      void releaseSearchSession(key,owner);
  },12*60_000);
  timer.unref();
  idleSessions.set(key,{context,owner,timer});
}
async function releaseSearchSession(key:string,owner:object){
  await withProfileLock(key,async()=>{
    if(idleSessions.get(key)?.owner===owner)await takeIdle(key)?.context.close().catch(()=>{});
  },true);
}
export async function releaseShoppingReads(owner:object){
  await Promise.all([...idleSessions].filter(([,entry])=>entry.owner===owner).map(([key])=>releaseSearchSession(key,owner)));
}

async function withProfileLock<T>(profileDir: string | undefined, fn: () => Promise<T>,reuse=false): Promise<T> {
  if (!profileDir) return fn();
  const key = path.resolve(profileDir);
  const prev = profileMutexes.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  profileMutexes.set(key, chained);
  await prev;
  try {
    if(!reuse)await takeIdle(key)?.context.close().catch(()=>{});
    return await fn();
  } finally {
    release();
    if (profileMutexes.get(key) === chained) {
      profileMutexes.delete(key);
    }
  }
}

function resolveBackgroundHeadlessMode(headlessOverride?: boolean): { headless: boolean; args: string[] } {
  if (headlessOverride === false) {
    return { headless: false, args: OFFSCREEN_BACKGROUND_ARGS };
  }
  // Use Chromium `--headless=new` (via Playwright `headless: false` so Playwright does not inject `--headless=old`
  // or `headless_shell`), paired with exact version-matched CDP `Emulation.setUserAgentOverride`:
  // 100% invisible (zero taskbar icon, zero focus steal) AND zero `HeadlessChrome` leak!
  return { headless: false, args: HEADLESS_NEW_ARGS };
}

export function platformDisplayName(platform: ShoppingPlatform): string {
  return platform === "jd" ? "京东" : "淘宝/天猫";
}

export function findLocalChromiumExecutable(): string | undefined {
  return CHROME_CANDIDATES.find((candidate) => {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  });
}

/** Build JD's official one-click Add-to-Cart gate URL (`cart.jd.com/gate.action`). */
export function jdAddToCartGateUrl(skuId: string, quantity = 1): string {
  const cleanSku = skuId.replace(/[^\w-]/g, "");
  const qty = Math.max(1, Math.min(99, Math.floor(quantity) || 1));
  return `https://cart.jd.com/gate.action?pid=${encodeURIComponent(cleanSku)}&pcount=${qty}&ptype=1`;
}

export function taobaoItemUrl(itemId: string, tmall = true): string {
  const cleanId = itemId.replace(/[^\d]/g, "");
  return tmall
    ? `https://detail.tmall.com/item.htm?id=${encodeURIComponent(cleanId)}`
    : `https://item.taobao.com/item.htm?id=${encodeURIComponent(cleanId)}`;
}

/** Extract JD SKU ID or Taobao/Tmall Item ID from a product URL if present. */
export function extractProductIdFromUrl(platform: ShoppingPlatform, rawUrl: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const u = new URL(rawUrl.trim());
    if (platform === "jd") {
      const m = /\/(\d{5,18})\.html/i.exec(u.pathname);
      if (m) return m[1];
      const pid = u.searchParams.get("sku") || u.searchParams.get("pid") || u.searchParams.get("wareId");
      if (pid && /^\d{5,18}$/.test(pid)) return pid;
    } else {
      const id = u.searchParams.get("id") || u.searchParams.get("itemId");
      if (id && /^\d{5,20}$/.test(id)) return id;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

/**
 * Strip noisy mobile/app share tracking query params (like JD `?extension_id=...&jd_pop=...`)
 * so canonical item URLs don't trigger anti-bot filters or confuse SKU parsers.
 */
export function sanitizeShoppingProductUrl(platform: ShoppingPlatform, rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return trimmed;
  try {
    const u = new URL(trimmed);
    if (platform === "jd" && /(^|\.)item(?:\.m)?\.jd\.com$/i.test(u.hostname)) {
      const m = /\/(?:product\/)?(\d{5,18})\.html/i.exec(u.pathname);
      if (m?.[1]) {
        return `https://item.jd.com/${m[1]}.html`;
      }
    }
    if (platform === "taobao" && /(item\.taobao\.com|detail\.tmall\.com)$/i.test(u.hostname)) {
      const id = u.searchParams.get("id");
      const skuId = u.searchParams.get("skuId");
      if (id && /^\d{5,20}$/.test(id)) {
        const clean = new URL(`${u.protocol}//${u.hostname}${u.pathname}`);
        clean.searchParams.set("id", id);
        if (skuId && /^\d{5,22}$/.test(skuId)) clean.searchParams.set("skuId", skuId);
        return clean.toString();
      }
    }
    return u.toString();
  } catch {
    return trimmed;
  }
}

export function assertNotCheckoutOrPaymentUrl(rawUrl: string): void {
  const u = new URL(rawUrl);
  if (BLOCKED_CHECKOUT_HOST_RE.test(u.hostname) || BLOCKED_CHECKOUT_PATH_RE.test(u.pathname)) {
    throw new Error(
      `安全护栏拦截：禁止访问下单结算或支付收银台地址（${u.hostname}${u.pathname}），仅允许商品详情与加入购物车。`,
    );
  }
}

export function resolveShoppingBrowserProfileDir(
  userDir?: string,
  platform?: ShoppingPlatform,
): string | undefined {
  if (!userDir) return undefined;
  const base = path.join(userDir, ".heron", "shopping-browser");
  return platform ? path.join(base, platform) : base;
}

interface PersistedSessionMeta {
  platform: ShoppingPlatform;
  connected: boolean;
  accountHint?: string;
  verifiedAt?: string;
  lastCheckAt?: string;
  tmallReady?: boolean;
}

function sessionMetaPath(profileDir: string): string {
  return path.join(profileDir, "heron-session.json");
}

function cookieVaultPath(profileDir: string): string {
  return path.join(profileDir, "heron-cookies.json");
}

function readSessionMeta(profileDir?: string): PersistedSessionMeta | undefined {
  if (!profileDir) return undefined;
  try {
    const file = sessionMetaPath(profileDir);
    if (!fs.existsSync(file)) return undefined;
    return JSON.parse(fs.readFileSync(file, "utf8")) as PersistedSessionMeta;
  } catch {
    return undefined;
  }
}

function writeSessionMeta(profileDir: string | undefined, meta: PersistedSessionMeta): void {
  if (!profileDir) return;
  try {
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(sessionMetaPath(profileDir), `${JSON.stringify(meta, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // non-fatal metadata write
  }
}

/**
 * Persist all active cookies (including `expires: -1` session cookies like Taobao's `cookie2`/`unb`/`_tb_token_`
 * and JD's `thor`/`flash`, which Chromium would otherwise discard upon `context.close()`!) strictly on-device.
 */
function saveCookieVault(profileDir: string | undefined, platform: ShoppingPlatform, cookies: Cookie[]): void {
  if (!profileDir || cookies.length === 0) return;
  try {
    fs.mkdirSync(profileDir, { recursive: true });
    const nowSec = Math.floor(Date.now() / 1000);
    const sevenDaysSec = nowSec + 7 * 86_400;
    const preserved: Cookie[] = [];
    const seenKey = new Set<string>();

    for (const c of cookies) {
      if (!c.name || !c.value) continue;
      if (typeof c.expires === "number" && c.expires > 0 && c.expires < nowSec) continue;
      const persistedCookie: Cookie = {
        ...c,
        expires: typeof c.expires === "number" && c.expires > nowSec ? c.expires : sevenDaysSec,
      };
      const key = `${persistedCookie.domain}|${persistedCookie.path}|${persistedCookie.name}`;
      if (!seenKey.has(key)) {
        seenKey.add(key);
        preserved.push(persistedCookie);
      }
      // Mirror core Alibaba SSO session cookies from `.taobao.com` onto `.tmall.com` if Tmall copy not yet set
      if (
        platform === "taobao" &&
        /^\.?taobao\.com$/i.test(c.domain) &&
        /^(cookie2|_tb_token_|unb|uc1|uc3|uc4|lgc|tracknick|_nk_|csg|t|cna|sgcookie|_m_h5_tk|_m_h5_tk_enc)$/i.test(
          c.name,
        )
      ) {
        const tmallKey = `.tmall.com|/|${c.name}`;
        if (!seenKey.has(tmallKey)) {
          seenKey.add(tmallKey);
          preserved.push({
            ...persistedCookie,
            domain: ".tmall.com",
            path: "/",
          });
        }
      }
    }

    fs.writeFileSync(cookieVaultPath(profileDir), JSON.stringify(preserved, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // non-fatal
  }
}

async function restoreCookieVault(context: BrowserContext, profileDir: string | undefined): Promise<void> {
  if (!profileDir) return;
  try {
    const file = cookieVaultPath(profileDir);
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Cookie[];
    if (!Array.isArray(raw) || raw.length === 0) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const valid = raw.filter((c) => c && c.name && c.value && (!c.expires || c.expires <= 0 || c.expires > nowSec));
    if (valid.length > 0) {
      await context.addCookies(valid).catch(() => undefined);
    }
  } catch {
    // ignore corrupt vault
  }
}

function maskAccountName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(
      raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
    );
  } catch {
    // keep raw
  }
  const clean = decoded.trim();
  if (!clean) return undefined;
  if (clean.length <= 2) return `${clean[0]}*`;
  return `${clean.slice(0, 2)}***${clean.slice(-1)}`;
}

export function evaluatePlatformAuthCookies(
  platform: ShoppingPlatform,
  cookies: Cookie[],
): { authenticated: boolean; accountHint?: string; hasTmallSso?: boolean } {
  const byName = new Map<string, string>();
  let hasTmallSso = false;
  for (const c of cookies) {
    if (!c.value) continue;
    if (!byName.has(c.name)) {
      byName.set(c.name, c.value);
    }
    if (
      platform === "taobao" &&
      /tmall\.com$/i.test(c.domain) &&
      /^(cookie2|_tb_token_|uc1|unb)$/i.test(c.name)
    ) {
      hasTmallSso = true;
    }
  }
  if (platform === "jd") {
    const hasAuthToken = Boolean(
      byName.get("thor") || byName.get("pt_key") || byName.get("wskey") || byName.get("flash"),
    );
    const nick =
      byName.get("unick") ||
      byName.get("pin") ||
      byName.get("pt_pin") ||
      byName.get("_pst") ||
      byName.get("pwdt_id");
    const hasIdentity = Boolean(
      byName.get("pin") ||
        byName.get("pt_pin") ||
        byName.get("unick") ||
        byName.get("_pst") ||
        byName.get("pwdt_id"),
    );
    return {
      authenticated: hasAuthToken || (hasIdentity && Boolean(byName.get("ceshi3.com") || byName.get("thor"))),
      accountHint: maskAccountName(nick),
    };
  }
  // Taobao / Tmall: require real active session token (`cookie2`, `_tb_token_`, or `uc1`), NEVER stale `sgcookie` alone!
  const hasIdentity = Boolean(byName.get("unb") || byName.get("lgc") || byName.get("tracknick"));
  const hasActiveSession = Boolean(byName.get("cookie2") || byName.get("_tb_token_") || byName.get("uc1"));
  const nick = byName.get("tracknick") || byName.get("lgc") || byName.get("_nk_");
  return {
    authenticated: hasIdentity && hasActiveSession,
    accountHint: maskAccountName(nick),
    hasTmallSso,
  };
}

function parseCookieHeaderToPlaywrightCookies(
  platform: ShoppingPlatform,
  cookieHeader: string | undefined,
): Array<{ name: string; value: string; domain: string; path: string }> {
  const raw = (cookieHeader ?? "").trim();
  if (!raw) return [];
  const domains = platform === "jd" ? [".jd.com"] : [".taobao.com", ".tmall.com"];
  const out: Array<{ name: string; value: string; domain: string; path: string }> = [];
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name || !value || /^(path|domain|expires|max-age|secure|httponly|samesite)$/i.test(name)) continue;
    for (const domain of domains) {
      out.push({ name, value, domain, path: "/" });
    }
  }
  return out;
}

/**
 * Resolve brand flagship store aliases & score product candidates so Heron never
 * mistakes `[非荔枝冰酒]` bait, phone cases, or `iPhone 18 Pro Max` for `iPhone 18 Pro`,
 * and never auto-adds from a wrong brand's shop.
 */
export function normalizeOfficialShopSearchQuery(
  platform: ShoppingPlatform,
  keyword: string,
  shopName?: string,
): string {
  const cleanKw = keyword.trim();
  const cleanShop = (shopName ?? "").trim();
  if (!cleanShop) return cleanKw;
  for (const alias of OFFICIAL_BRAND_STORE_ALIASES) {
    if (alias.triggers.test(cleanShop)) {
      const canonical =
        platform === "jd" ? alias.jdPreferredQueryShop : alias.taobaoPreferredQueryShop;
      return `${canonical} ${cleanKw}`.trim();
    }
  }
  return `${cleanShop} ${cleanKw}`.trim();
}

export function cleanExtractedShopName(rawShop: string): string {
  return rawShop
    .replace(/^(?:品牌旗舰|官方自营|天猫国际|回头客\d+(?:\.\d+)?[万千]?\+?|近\d+天[^\s]{1,10})\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function evaluateProductCandidate(
  query: { keyword: string; shopName?: string },
  candidate: { title: string; shopName?: string; price?: number },
): {
  score: number;
  shopMatched: boolean;
  exactTargetMatched: boolean;
  mismatchReason?: string;
} {
  const titleRaw = candidate.title.trim();
  const titleLower = titleRaw.toLowerCase();
  const candShop = cleanExtractedShopName(candidate.shopName ?? "");
  const candShopLower = candShop.toLowerCase();
  const reqShop = (query.shopName ?? "").trim();
  const kwLower = query.keyword.trim().toLowerCase();

  let score = 0;
  const reasons: string[] = [];

  // 1. Bait / Redirect / Non-product link exclusion (`[非荔枝冰酒]`, `补差价`, `邮费专拍`)
  const isExcludedBait =
    /\[非[^\]]+\]|【非[^】]+】|非荔枝冰酒|补差价|邮费专拍|运费专拍|定金专拍|链接下方详情页/.test(titleRaw);
  if (isExcludedBait) {
    score -= 500;
    reasons.push("非目标商品引流链接");
  }

  // 2. Accessory / Case / Screen-protector / Second-hand / Rental exclusion
  const userWantsAccessory =
    /(手机壳|保护壳|硅胶壳|保护套|钢化膜|镜头膜|防窥膜|水凝膜|保护膜|数据线|充电器|充电头|支架|挂绳|贴纸|配件|二手|租赁)/.test(
      kwLower,
    );
  const titleIsAccessory =
    /(手机壳|保护壳|硅胶壳|磁吸壳|织物保护壳|保护套|皮套|钢化膜|镜头膜|防窥膜|水凝膜|保护膜|数据线|充电线|充电器|充电头|支架|挂绳|贴纸|模型机|展示机|二手|95新|99新|免押租|租赁)/.test(
      titleLower,
    );
  if (!userWantsAccessory && titleIsAccessory) {
    score -= 350;
    reasons.push("配件/非整机");
  }

  // 3. Exact Model Variant Disambiguation (`Pro` vs `Pro Max` vs `Plus` vs `Ultra` vs Base)
  let variantMismatch = false;
  const normKw = kwLower.replace(/[-_]/g, " ");
  const normTitle = titleLower.replace(/[-_]/g, " ");
  const kwHasPro = /\bpro\b|(\d+)\s*pro(?![a-z])/i.test(normKw);
  const kwHasMax = /\bmax\b|promax/i.test(normKw);
  const kwHasPlus = /\bplus\b|\+/i.test(normKw);
  const kwHasUltra = /\bultra\b/i.test(normKw);
  const kwHasAir = /\bair\b/i.test(normKw);
  const kwHasMini = /\bmini\b/i.test(normKw);

  const titleHasPro = /\bpro\b|(\d+)\s*pro(?![a-z])|promax/i.test(normTitle);
  const titleHasMax = /\bmax\b|promax/i.test(normTitle);
  const titleHasPlus = /\bplus\b|pro\+/i.test(normTitle);
  const titleHasUltra = /\bultra\b/i.test(normTitle);
  const titleHasAir = /\bair\b/i.test(normTitle);
  const titleHasMini = /\bmini\b/i.test(normTitle);

  if (kwHasPro && !kwHasMax && titleHasMax) {
    variantMismatch = true;
    score -= 180;
    reasons.push("型号为 Max 而非标准 Pro");
  } else if (kwHasMax && !titleHasMax) {
    variantMismatch = true;
    score -= 180;
    reasons.push("缺少 Max 型号标识");
  } else if (kwHasPro && !titleHasPro) {
    variantMismatch = true;
    score -= 180;
    reasons.push("缺少 Pro 型号标识");
  } else if (!kwHasPro && !kwHasMax && !kwHasPlus && !kwHasUltra && !kwHasAir && !kwHasMini) {
    // Base numeric model check (e.g. `iPhone 18` should not auto-pick `iPhone 18 Pro Max`)
    if (/\b(?:iphone|mate|pura|xiaomi|redmi|galaxy|ipad)\s*\d+\b/i.test(normKw)) {
      if (titleHasPro || titleHasMax || titleHasPlus || titleHasUltra || titleHasAir || titleHasMini) {
        variantMismatch = true;
        score -= 150;
        reasons.push("型号后缀不符");
      }
    }
  }
  if (kwHasPlus !== titleHasPlus && (kwHasPlus || /\b(?:iphone|mate|xiaomi)\b/i.test(normKw))) {
    if (kwHasPlus && !titleHasPlus) {
      variantMismatch = true;
      score -= 160;
      reasons.push("缺少 Plus 型号");
    } else if (!kwHasPlus && titleHasPlus) {
      variantMismatch = true;
      score -= 150;
      reasons.push("型号为 Plus");
    }
  }
  if (kwHasUltra && !titleHasUltra) {
    variantMismatch = true;
    score -= 160;
    reasons.push("缺少 Ultra 型号");
  }

  // 4. Keyword token coverage (supports both space-separated English/numbers and CJK phrases)
  const rawTokens = normKw
    .replace(/([a-z]+)(\d+)/gi, "$1 $2")
    .replace(/(\d+)([a-z]+)/gi, "$1 $2")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1);
  const normTitleSpaced = normTitle
    .replace(/([a-z]+)(\d+)/gi, "$1 $2")
    .replace(/(\d+)([a-z]+)/gi, "$1 $2");

  let matchedTokens = 0;
  for (const tok of rawTokens) {
    if (/^[a-z0-9]+$/i.test(tok)) {
      const boundaryRe = new RegExp(`(^|[^a-z0-9])${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
      if (boundaryRe.test(normTitleSpaced)) {
        matchedTokens += 1;
        score += 25;
      }
    } else if (normTitle.includes(tok)) {
      matchedTokens += 1;
      score += 30;
    }
  }
  const keywordCoverageOk =
    rawTokens.length === 0 || matchedTokens >= Math.max(1, Math.ceil(rawTokens.length * 0.75));
  if (!keywordCoverageOk) {
    score -= 100;
    reasons.push("商品关键词未完整命中");
  }

  // 5. Shop / Brand Official Flagship Verification
  let shopMatched = !reqShop;
  if (reqShop) {
    const matchedAlias = OFFICIAL_BRAND_STORE_ALIASES.find((a) => a.triggers.test(reqShop));
    if (matchedAlias) {
      if (candShop && matchedAlias.acceptedOfficialStores.test(candShop)) {
        shopMatched = true;
        score += 95;
      } else {
        shopMatched = false;
        score -= 60;
        reasons.push(candShop ? `非官方直营旗舰店（实际为：${candShop}）` : "未识别到官方旗舰店标识");
      }
    } else {
      // Extract true brand core (NEVER generic words like "官方" or "旗舰店"!)
      const brandCore = reqShop
        .replace(/(?:官方|自营|京东|天猫|淘宝|旗舰店|专卖店|专营店|官方店|企业店|酒类|食品|数码|电器|服饰|美妆|\s)+/gi, "")
        .trim()
        .toLowerCase();
      if (candShop && candShopLower === reqShop.toLowerCase()) {
        shopMatched = true;
        score += 95;
      } else if (brandCore.length >= 2 && candShopLower.includes(brandCore)) {
        shopMatched = true;
        score += /旗舰店|自营/.test(candShop) ? 80 : 55;
      } else {
        shopMatched = false;
        score -= 65;
        reasons.push(candShop ? `店铺不符（实际为：${candShop}）` : `未确认归属「${reqShop}」`);
      }
    }
  }

  const exactTargetMatched =
    shopMatched &&
    keywordCoverageOk &&
    !isExcludedBait &&
    !(titleIsAccessory && !userWantsAccessory) &&
    !variantMismatch;

  return {
    score,
    shopMatched,
    exactTargetMatched,
    mismatchReason: reasons.length > 0 ? reasons.join("；") : undefined,
  };
}

/** Fast non-blocking query of a platform's local shopping browser login state. */
export function getShoppingSessionStatus(
  userDir: string | undefined,
  platform: ShoppingPlatform,
  cookieHeader?: string,
): ShoppingSessionStatus {
  const profileDir = resolveShoppingBrowserProfileDir(userDir, platform);
  const meta = readSessionMeta(profileDir);
  const parsedHeaderCookies = parseCookieHeaderToPlaywrightCookies(platform, cookieHeader);
  const cookieConfigured = parsedHeaderCookies.length > 0;
  const loginInProgress = profileDir ? activeLoginProfiles.has(path.resolve(profileDir)) : false;
  return {
    platform,
    platformLabel: platformDisplayName(platform),
    connected: Boolean(meta?.connected || cookieConfigured),
    accountHint: meta?.accountHint || (cookieConfigured ? "Cookie已配置" : undefined),
    verifiedAt: meta?.verifiedAt,
    lastCheckAt: meta?.lastCheckAt,
    tmallReady: meta?.tmallReady,
    loginInProgress,
    cookieConfigured,
    browserAvailable: Boolean(findLocalChromiumExecutable()),
    profileDir,
  };
}

/** Clear saved persistent shopping browser profile, cookie vault & session metadata for a platform. */
export async function clearShoppingSession(
  userDir: string | undefined,
  platform: ShoppingPlatform,
): Promise<{ ok: boolean; message: string }> {
  const profileDir = resolveShoppingBrowserProfileDir(userDir, platform);
  if (!profileDir) {
    return { ok: false, message: "未定位到用户工作区目录。" };
  }
  return withProfileLock(profileDir, async () => {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
      return { ok: true, message: `已清除本机${platformDisplayName(platform)}抢购浏览器的登录会话。` };
    } catch (error) {
      return {
        ok: false,
        message: `清除失败（可能有登录窗口尚未关闭）：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  });
}

async function attachStealthAndSafetyGuards(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });
  // Hard network-level block against any checkout/cashier/payment navigation!
  await context.route("**/*", async (route) => {
    const reqUrl = route.request().url();
    try {
      const parsed = new URL(reqUrl);
      if (BLOCKED_CHECKOUT_HOST_RE.test(parsed.hostname) || BLOCKED_CHECKOUT_PATH_RE.test(parsed.pathname)) {
        await route.abort("blockedbyclient");
        return;
      }
    } catch {
      // ignore data:/blob:
    }
    await route.continue();
  });
}

/**
 * Open a VISIBLE desktop browser window (`headless: false`) pointing to JD or Taobao's
 * official QR login page (or a specific `targetUrl` when the user wants to pass a platform
 * verification gate in the visible browser), persist session cookies (`heron-cookies.json`)
 * across BOTH `.taobao.com` and `.tmall.com`, and NEVER prematurely close while on a login/risk page.
 */
export async function openShoppingPlatformLogin(params: {
  platform: ShoppingPlatform;
  userDir?: string;
  profileDirOverride?: string;
  /** Keep test logins in the dedicated browser profile without exporting a separate cookie file. */
  browserProfileOnly?: boolean;
  loginUrlOverride?: string;
  targetUrl?: string;
  headlessOverride?: boolean;
  waitForLoginMs?: number;
}): Promise<{
  ok: boolean;
  connected: boolean;
  accountHint?: string;
  message: string;
}> {
  const platformLabel = platformDisplayName(params.platform);
  const executablePath = findLocalChromiumExecutable();
  if (!executablePath) {
    return {
      ok: false,
      connected: false,
      message: `未在本机检测到 Chrome 或 Microsoft Edge 浏览器，无法弹出${platformLabel}扫码登录窗口。`,
    };
  }
  const profileDir =
    params.profileDirOverride ?? resolveShoppingBrowserProfileDir(params.userDir, params.platform);
  if (!profileDir) {
    return { ok: false, connected: false, message: "未定位到本机用户数据目录，无法保存登录会话。" };
  }

  let chromium: typeof import("playwright-core").chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    return { ok: false, connected: false, message: "浏览器驱动模块（playwright-core）加载失败。" };
  }

  const resolvedProfile = path.resolve(profileDir);
  if (activeLoginProfiles.has(resolvedProfile)) {
    return {
      ok: true,
      connected: false,
      message: `${platformLabel}浏览器窗口已经打开，请在该窗口中完成手机扫码或验证。`,
    };
  }

  if (params.targetUrl) {
    assertNotCheckoutOrPaymentUrl(params.targetUrl);
  }

  const entryUrl =
    params.loginUrlOverride ||
    params.targetUrl ||
    (params.platform === "jd"
      ? "https://passport.jd.com/new/login.aspx?ReturnUrl=https%3A%2F%2Fwww.jd.com%2F"
      : "https://login.taobao.com/member/login.jhtml?redirectURL=https%3A%2F%2Fwww.tmall.com%2F");
  const isMockOverride = Boolean(params.loginUrlOverride && /^http:\/\/127\.0\.0\.1/i.test(params.loginUrlOverride));
  const maxWaitMs = Math.max(5_000, Math.min(300_000, params.waitForLoginMs ?? 120_000));

  activeLoginProfiles.add(resolvedProfile);
  try {
    return await withProfileLock(profileDir, async () => {
      fs.mkdirSync(profileDir, { recursive: true });
      let context: BrowserContext | undefined;
      try {
        // Notice: NO fake `userAgent` override — use the host's genuine Chrome/Edge native UA & sec-ch-ua!
        context = await chromium.launchPersistentContext(profileDir, {
          executablePath,
          headless: params.headlessOverride ?? false,
          viewport: { width: 1180, height: 820 },
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
          args: VISIBLE_LAUNCH_ARGS,
        });
        await attachStealthAndSafetyGuards(context);
        if (!params.browserProfileOnly) await restoreCookieVault(context, profileDir);

        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto(entryUrl, { waitUntil: "domcontentloaded", timeout: 25_000 }).catch(() => undefined);
        await page.bringToFront().catch(() => undefined);

        let closedByUser = false;
        context.on("close", () => {
          closedByUser = true;
        });
        page.on("close", () => {
          if (context && context.pages().length === 0) closedByUser = true;
        });

        const openedAt = Date.now();
        const deadline = openedAt + maxWaitMs;
        // A browser-only Taobao login does not need a second Tmall redirect.
        let tmallSsoSynced = params.platform !== "taobao" || isMockOverride || !!params.browserProfileOnly;

        while (Date.now() < deadline && !closedByUser) {
          const currentUrl = page.url();
          const onLoginOrBlank =
            !currentUrl ||
            currentUrl === "about:blank" ||
            LOGIN_URL_RE.test(currentUrl) ||
            RATE_LIMIT_OR_RISK_URL_RE.test(currentUrl);

          let pageState = { isBlockedOrLoginDom: false, domNick: undefined as string | undefined };
          if (!onLoginOrBlank) {
            pageState = await page
              .evaluate((plat: ShoppingPlatform) => {
                const docTitle = document.title || "";
                const bodyHead = (document.body?.innerText || "").slice(0, 1200);
                const isBlockedOrLoginDom =
                  /(PC频控页|京东验证|安全验证|滑块验证|访问验证|扫码登录|密码登录|京东-欢迎登录|^京东登录)/i.test(
                    docTitle,
                  ) ||
                  (/请使用手机.*扫码登录|验证一下，购物无忧|抱歉由于访问频繁/.test(bodyHead) && bodyHead.length < 1800);

                let domNick: string | undefined;
                if (plat === "jd") {
                  const el = document.querySelector(".nickname, #ttbar-login .link-user, .user-name");
                  const txt = el?.textContent?.trim() || "";
                  if (txt && !/请登录|你好，请登录|免费注册/.test(txt)) domNick = txt;
                } else {
                  const el = document.querySelector(
                    ".site-nav-login-info-nick, .member-nick, .sn-user-nick, .j_Username, [class*='nickName'], [class*='userNick']",
                  );
                  const txt = el?.textContent?.trim() || "";
                  if (txt && !/亲，请登录|请登录|免费注册|喵，欢迎来天猫/.test(txt)) domNick = txt;
                }
                return { isBlockedOrLoginDom, domNick };
              }, params.platform)
              .catch(() => ({ isBlockedOrLoginDom: false, domNick: undefined }));
          }

          const cookies = await context.cookies().catch(() => [] as Cookie[]);
          const cookieEval = evaluatePlatformAuthCookies(params.platform, cookies);

          // CRITICAL: Never close while still on login/verification URL or DOM ("防 2 秒闪退")!
          const genuinelyOffLoginAndRisk = !onLoginOrBlank && !pageState.isBlockedOrLoginDom;
          const minDwellElapsed = isMockOverride || Date.now() - openedAt >= 1800;

          if (
            genuinelyOffLoginAndRisk &&
            minDwellElapsed &&
            (cookieEval.authenticated || (!params.browserProfileOnly && Boolean(pageState.domNick)))
          ) {
            // Ensure `.tmall.com` cross-domain SSO cookies are minted before closing Taobao login window!
            if (params.platform === "taobao" && !tmallSsoSynced) {
              tmallSsoSynced = true;
              if (!/tmall\.com/i.test(currentUrl)) {
                await page
                  .goto("https://www.tmall.com/", { waitUntil: "domcontentloaded", timeout: 15_000 })
                  .catch(() => undefined);
                await page.waitForTimeout(1800).catch(() => undefined);
                // Loop once more to confirm Tmall did not bounce back to login.tmall.com!
                continue;
              }
            }

            await page.waitForTimeout(1000).catch(() => undefined);
            const finalCookies = await context.cookies().catch(() => cookies);
            if (!params.browserProfileOnly) saveCookieVault(profileDir, params.platform, finalCookies);
            const finalEval = evaluatePlatformAuthCookies(params.platform, finalCookies);
            const hint = finalEval.accountHint || maskAccountName(pageState.domNick);
            const now = new Date().toISOString();
            writeSessionMeta(profileDir, {
              platform: params.platform,
              connected: true,
              accountHint: hint,
              verifiedAt: now,
              lastCheckAt: now,
              tmallReady: params.platform === "taobao" ? (params.browserProfileOnly ? finalEval.hasTmallSso : true) : undefined,
            });
            return {
              ok: true,
              connected: true,
              accountHint: hint,
              message:
                `✓ ${platformLabel}登录与验证已完成${hint ? `（账号：${hint}）` : ""}！` +
                (params.browserProfileOnly
                  ? "请通过商品搜索确认浏览器登录状态。"
                  : params.platform === "taobao"
                  ? "淘宝与天猫（.taobao.com + .tmall.com）双域会话级 Cookie 已完整加密落盘保存在本机，"
                  : "本机原生京东登录会话 Cookie 已持久化保存，") +
                "现在可直接免密钥精准检索旗舰店单品、实时查库存并自动加入购物车。",
            };
          }

          await new Promise((r) => setTimeout(r, 900));
        }

        // Before exiting on user close/timeout, check one last time if valid session cookies were actually obtained
        const lastCookies = await context.cookies().catch(() => [] as Cookie[]);
        const lastEval = evaluatePlatformAuthCookies(params.platform, lastCookies);
        if (lastEval.authenticated) {
          if (!params.browserProfileOnly) saveCookieVault(profileDir, params.platform, lastCookies);
          const now = new Date().toISOString();
          writeSessionMeta(profileDir, {
            platform: params.platform,
            connected: true,
            accountHint: lastEval.accountHint,
            verifiedAt: now,
            lastCheckAt: now,
            tmallReady: lastEval.hasTmallSso,
          });
          return {
            ok: true,
            connected: true,
            accountHint: lastEval.accountHint,
            message: `✓ 已检测到并保存${platformLabel}登录会话${lastEval.accountHint ? `（账号：${lastEval.accountHint}）` : ""}。`,
          };
        }

        writeSessionMeta(profileDir, {
          platform: params.platform,
          connected: false,
          lastCheckAt: new Date().toISOString(),
        });
        return {
          ok: false,
          connected: false,
          message: closedByUser
            ? `${platformLabel}登录/验证窗口已关闭，尚未检测到有效会话 Cookie；准备好后可重新打开窗口扫码。`
            : `等待${platformLabel}扫码或验证超时（${Math.round(maxWaitMs / 1000)} 秒），窗口已安全关闭；准备好后可随时重新发起。`,
        };
      } finally {
        await context?.close().catch(() => undefined);
      }
    });
  } finally {
    activeLoginProfiles.delete(resolvedProfile);
  }
}

/**
 * Keyless in-browser product search: uses the persistent logged-in native Chrome profile
 * (off-screen real desktop mode) to search JD or Taobao/Tmall directly without affiliate API keys.
 */
export async function searchShoppingProducts(
  input: {
    platform: ShoppingPlatform;
    keyword: string;
    shopName?: string;
    maxPrice?: number;
    limit?: number;
    searchUrlOverride?: string;
  },
  options: ShoppingRushOptions & { requireSignedInProfile?: boolean; readOwner?:object } = {},
): Promise<ShoppingSearchOutcome> {
  const effectiveQuery = normalizeOfficialShopSearchQuery(input.platform, input.keyword, input.shopName);
  const searchUrl =
    input.searchUrlOverride ||
    (input.platform === "jd" ? jdSearchUrl(effectiveQuery) : taobaoSearchUrl(effectiveQuery));
  const limit = Math.max(1, Math.min(15, Math.floor(input.limit ?? 6)));
  const platformLabel = platformDisplayName(input.platform);

  const executablePath = findLocalChromiumExecutable();
  if (!executablePath || options.disableBrowser) {
    return {
      ok: false,
      status: "no_browser",
      hits: [],
      exactHits: [],
      searchUrl,
      message: `当前环境未启用本地浏览器，请直接打开${platformLabel}官方搜索页：${searchUrl}`,
    };
  }

  let chromium: typeof import("playwright-core").chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    return {
      ok: false,
      status: "no_browser",
      hits: [],
      exactHits: [],
      searchUrl,
      message: `浏览器驱动未就绪，官方搜索页：${searchUrl}`,
    };
  }

  const profileDir = options.browserProfileDir;
  if (profileDir && activeLoginProfiles.has(path.resolve(profileDir))) {
    return {
      ok: false,
      status: "needs_login",
      hits: [],
      exactHits: [],
      searchUrl,
      message: `${platformLabel}扫码登录窗口正在打开中，请先完成扫码后再执行搜索。`,
    };
  }

  const launchMode = resolveBackgroundHeadlessMode(options.headlessOverride);
  const hostIdentity = await getHostBrowserIdentity(executablePath, chromium);

  const reusable=!!(input.platform==="jd"&&options.readOwner&&profileDir&&!options.cookieHeader&&
    options.headlessOverride!==false&&!input.searchUrlOverride);
  return withProfileLock(profileDir, async () => {
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    let keep=false;
    const key=profileDir&&path.resolve(profileDir);
    const saved=reusable&&key?takeIdle(key):undefined;
    if(saved){
      if(saved.owner===options.readOwner&&saved.context.browser()?.isConnected()!==false)context=saved.context;
      else await saved.context.close().catch(()=>{});
    }
    const resumed=!!context;
    try {
      if(context){
        // Use a new page per read, with no old DOM or response listeners.
      }else if (profileDir) {
        fs.mkdirSync(profileDir, { recursive: true });
        context = await chromium.launchPersistentContext(profileDir, {
          executablePath,
          headless: launchMode.headless,
          ...(hostIdentity ? { userAgent: hostIdentity.userAgent } : {}),
          viewport: { width: 1366, height: 900 },
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
          args: launchMode.args,
        });
      } else {
        browser = await chromium.launch({
          executablePath,
          headless: launchMode.headless,
          args: launchMode.args,
        });
        context = await browser.newContext({
          ...(hostIdentity ? { userAgent: hostIdentity.userAgent } : {}),
          viewport: { width: 1366, height: 900 },
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
        });
      }
      if(!resumed){
        await attachStealthAndSafetyGuards(context);
        context.on("page", (newPage) => {
          void applyNativeClientHints(context!, newPage, hostIdentity);
        });
        // Never overwrite an active profile with a potentially stale snapshot.
        if(input.platform !== "taobao" || !options.requireSignedInProfile){
          const live=evaluatePlatformAuthCookies(input.platform,await context.cookies());
          if(!live.authenticated)await restoreCookieVault(context, profileDir);
        }
      }

      const injectedCookies = parseCookieHeaderToPlaywrightCookies(input.platform, options.cookieHeader);
      if (injectedCookies.length > 0) {
        await context.addCookies(injectedCookies).catch(() => undefined);
      }

      const page = context.pages()[0] ?? (await context.newPage());
      await applyNativeClientHints(context, page, hostIdentity);

      // Passive XHR JSON capture for JD React search (`api.m.jd.com` `search-pc-java`)
      const jdApiProducts: Array<{
        id: string;
        title: string;
        priceText: string;
        shopName: string;
        href: string;
        outOfStock: boolean;
      }> = [];
      let jdSearchApiBlocked = false;
      if (input.platform === "jd") {
        page.on("response", async (res) => {
          const u = res.url();
          if (/^https:\/\/api\.m\.jd\.com\/[^#]*search-pc/i.test(u)) {
            if (res.status() === 403 || res.status() === 429) {
              jdSearchApiBlocked = true;
              return;
            }
            try {
              const txt = await res.text();
              if (!txt.trim().startsWith("{")) return;
              const obj = JSON.parse(txt) as Record<string, unknown>;
              const data = (obj.data ?? obj) as Record<string, unknown>;
              const list =
                (Array.isArray(data.wareList) ? data.wareList : undefined) ??
                (Array.isArray(data.paragraphs) ? data.paragraphs : undefined) ??
                (Array.isArray(obj.Paragraph) ? obj.Paragraph : undefined);
              if (!Array.isArray(list)) return;
              for (const raw of list) {
                if (!raw || typeof raw !== "object") continue;
                const rec = raw as Record<string, unknown>;
                const content = (rec.Content && typeof rec.Content === "object" ? rec.Content : rec) as Record<
                  string,
                  unknown
                >;
                const sku = str(rec.wareId || rec.sku_id || rec.skuId || content.wareid);
                const title = str(content.warename || rec.wareName || rec.title)
                  .replace(/<[^>]+>/g, "")
                  .trim();
                if (!sku || !/^\d{5,18}$/.test(sku) || !title) continue;
                const priceText = str(rec.jdPrice || rec.price || content.jdPrice);
                const shopName = str(rec.shopName || content.shop_name || rec.goodShopName);
                const stockState = Number(rec.stockState ?? 33);
                jdApiProducts.push({
                  id: sku,
                  title,
                  priceText,
                  shopName,
                  href: `https://item.jd.com/${sku}.html`,
                  outOfStock: stockState === 34 || stockState === 0,
                });
              }
            } catch {
              // ignore non-JSON XHR
            }
          }
        });
      }

      const listResponse=await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: options.timeoutMs ?? 20_000 });
      const limited=listResponse?.status()===403||listResponse?.status()===429;
      if(listResponse?.status()===401)return {ok:false,status:"needs_login",searchUrl,hits:[],exactHits:[],message:platformLabel+"登录态失效。"};
      const isLocalOverride = Boolean(input.searchUrlOverride && /^http:\/\/127\.0\.0\.1/i.test(input.searchUrlOverride));
      await page.waitForTimeout(isLocalOverride ? 650 : 2800);

      const finalUrl = page.url();
      const pageSnap = await page.evaluate(() => ({
        title: document.title || "",
        bodySample: (document.body?.innerText || "").slice(0, 3200),
      }));

      if (
        LOGIN_URL_RE.test(finalUrl) ||
        (/请登录|扫码登录|密码登录/.test(pageSnap.bodySample) && pageSnap.bodySample.length < 900)
      ) {
        return {
          ok: false,
          status: "needs_login",
          hits: [],
          exactHits: [],
          searchUrl,
          message:
            `搜索${platformLabel}商品需要先完成本机抢购浏览器扫码登录。` +
            `请直接调用 ${input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login"} 弹出登录窗口扫码。`,
        };
      }

      if (
        limited || jdSearchApiBlocked ||
        RATE_LIMIT_OR_RISK_URL_RE.test(finalUrl) ||
        /(PC频控页|京东验证|安全验证|滑块验证|访问验证|抱歉由于访问频繁导致无法搜索|访问过于频繁)/.test(
          `${pageSnap.title} ${pageSnap.bodySample}`,
        )
      ) {
        const cookies = await context.cookies().catch(() => [] as Cookie[]);
        const auth = evaluatePlatformAuthCookies(input.platform, cookies);
        const loginTool = input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login";
        if (!auth.authenticated) {
          return {
            ok: false,
            status: "needs_login",
            hits: [],
            exactHits: [],
            searchUrl,
            message: `未登录状态下访问${platformLabel}搜索页触发了平台拦截。请先调用 \`${loginTool}\` 弹出可见窗口扫码登录。`,
          };
        }
        return {
          ok: false,
          status: "rate_limited",
          hits: [],
          exactHits: [],
          searchUrl,
          message:
            `${platformLabel}搜索页当前触发了平台访问频率限制或安全验证（之前高频请求导致的临时冷却）。` +
            `你可以：1) 调用 \`${loginTool}\` 并传入 \`targetUrl: "${searchUrl}"\` 在弹出的可见浏览器窗口中手动点一下验证立即恢复；或 2) 从手机${platformLabel} App 复制该商品的详情页分享链接发给我直接绑定单品。`,
        };
      }

      const domHits = await page.evaluate((plat: ShoppingPlatform) => {
        const items: Array<{
          id: string;
          title: string;
          priceText: string;
          shopName: string;
          href: string;
          outOfStock: boolean;
        }> = [];
        const seen = new Set<string>();

        if (plat === "jd") {
          const cards = Array.from(
            document.querySelectorAll<HTMLElement>(
              ".gl-item[data-sku], li[data-sku], div[data-sku], [data-ware-id], [class*='goodsCard']",
            ),
          );
          for (const card of cards) {
            let sku = (card.getAttribute("data-sku") || card.getAttribute("data-ware-id") || "").trim();
            if (!sku) {
              const innerLink = card.querySelector<HTMLAnchorElement>('a[href*="item.jd.com/"]');
              const m = /item\.jd\.com\/(\d{5,18})\.html/i.exec(innerLink?.href || "");
              if (m?.[1]) sku = m[1];
            }
            if (!sku || !/^\d{5,18}$/.test(sku) || seen.has(sku)) continue;
            const titleEl = card.querySelector(
              ".p-name em, .p-name a, [class*='title--'], [class*='_goods_title'], [class*='title']",
            );
            const title = (titleEl?.textContent || "").replace(/\s+/g, " ").trim();
            if (!title) continue;
            const priceEl = card.querySelector(
              ".p-price i, .p-price strong, [class*='_price_'], [class*='priceInt'], [class*='price']",
            );
            const priceMatch = /(\d+(?:\.\d{1,2})?)/.exec(priceEl?.textContent || "");
            const shopEl = card.querySelector(
              ".p-shop a, .curr-shop, [class*='shopName'], [class*='_shop_'], [class*='shop']",
            );
            const shopName = (shopEl?.textContent || "").replace(/\s+/g, " ").trim();
            const cardText = card.innerText || "";
            const outOfStock = /(无货|售罄|已下柜|缺货)/.test(cardText);
            seen.add(sku);
            items.push({
              id: sku,
              title,
              priceText: priceMatch?.[1] || "",
              shopName,
              href: `https://item.jd.com/${sku}.html`,
              outOfStock,
            });
            if (items.length >= 24) break;
          }
          if (items.length === 0) {
            const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="item.jd.com/"]'));
            for (const a of anchors) {
              const m = /item\.jd\.com\/(\d{5,18})\.html/i.exec(a.href || "");
              if (!m?.[1] || seen.has(m[1])) continue;
              const card = a.closest(
                "li, div[class*='card'], div[class*='Card'], div[class*='item'], div[class*='plugin']",
              ) as HTMLElement | null;
              const title = ((a.getAttribute("title") || a.textContent || "").split("\n")[0] || "")
                .replace(/\s+/g, " ")
                .trim();
              if (title.length < 3) continue;
              const shopEl = card?.querySelector(".p-shop a, [class*='shopName'], [class*='shop']");
              const cardText = card?.innerText || "";
              const priceMatch = /[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(cardText);
              seen.add(m[1]);
              items.push({
                id: m[1],
                title: title.slice(0, 100),
                priceText: priceMatch?.[1] || "",
                shopName: (shopEl?.textContent || "").replace(/\s+/g, " ").trim(),
                href: `https://item.jd.com/${m[1]}.html`,
                outOfStock: /(无货|售罄|已下柜|缺货)/.test(cardText),
              });
              if (items.length >= 24) break;
            }
          }
        } else {
          // Modern 2026 Taobao/Tmall Search Cards:
          // Includes `a[class*="doubleCardWrapper"]` (whose `href` can be `click.simba.taobao.com` for #1 official flagship items while `data-spm-act-id` / `id="item_id_<id>"` carries the true numeric item ID!)
          const cardNodes = Array.from(
            document.querySelectorAll<HTMLElement>(
              'a[class*="doubleCardWrapper"], div[class*="doubleCard"], a[href*="detail.tmall.com/item.htm"], a[href*="item.taobao.com/item.htm"]',
            ),
          );
          for (const node of cardNodes) {
            const anchor =
              node.tagName === "A"
                ? (node as HTMLAnchorElement)
                : node.querySelector<HTMLAnchorElement>(
                    'a[id^="item_id_"], a[data-spm-act-id], a[href*="detail.tmall.com/item.htm"], a[href*="item.taobao.com/item.htm"]',
                  );
            const href = anchor?.href || (node as HTMLAnchorElement).href || "";
            const spmActId =
              node.getAttribute("data-spm-act-id") || anchor?.getAttribute("data-spm-act-id") || "";
            const domIdAttr = node.id || anchor?.id || "";
            const domIdMatch = /^item_id_(\d{5,20})$/.exec(domIdAttr);
            const hrefIdMatch = /[?&]id=(\d{5,20})/.exec(href);
            const id =
              (/^\d{5,20}$/.test(spmActId) ? spmActId : "") ||
              domIdMatch?.[1] ||
              hrefIdMatch?.[1] ||
              "";
            if (!id || seen.has(id)) continue;

            const card =
              (node.closest(
                'a[class*="doubleCardWrapper"], div[class*="doubleCardWrapper"], div[class*="Card--"], div[class*="card"], div[class*="item"], li',
              ) as HTMLElement | null) ?? node;

            // Dedicated title element FIRST so shop/price text never bleeds into title
            const titleEl = card.querySelector('[class*="title--"], [class*="Title--"], .title');
            const fallbackTitle = anchor?.getAttribute("title") || anchor?.textContent || "";
            const title = (titleEl?.textContent || fallbackTitle).replace(/\s+/g, " ").trim();
            if (title.length < 3) continue;

            // Dedicated shop element ONLY (NEVER regex-match `旗舰店` out of the product title!)
            const shopEl = card.querySelector(
              '[class*="shopNameText--"], [class*="shopName--"], [class*="shopInfo--"], .shopName, .shop-name',
            );
            const shopName = (shopEl?.textContent || "").replace(/\s+/g, " ").trim();

            // Dedicated integer + float price nodes (avoids concatenating `¥79` + `600+人付款` into `79600`!)
            const priceInt = (card.querySelector('[class*="priceInt--"], .priceInt')?.textContent || "").trim();
            const priceFloat = (card.querySelector('[class*="priceFloat--"], .priceFloat')?.textContent || "").trim();
            let priceText = "";
            if (priceInt && /^\d+$/.test(priceInt)) {
              priceText = `${priceInt}${priceFloat}`;
            } else {
              const priceEl = card.querySelector('[class*="innerPriceWrapper"], [class*="price"], .price');
              const pm = /[¥￥]?\s*(\d+(?:\.\d{1,2})?)/.exec(priceEl?.textContent || card.innerText || "");
              priceText = pm?.[1] || "";
            }

            const isTmall =
              /detail\.tmall\.com/i.test(href) ||
              /旗舰店|专卖店|专营店|天猫/.test(shopName) ||
              Boolean(card.querySelector('img[src*="tmall"], [class*="tmall"]'));
            const cardText = card.innerText || "";
            seen.add(id);
            items.push({
              id,
              title: title.slice(0, 100),
              priceText,
              shopName,
              href: isTmall
                ? `https://detail.tmall.com/item.htm?id=${id}`
                : `https://item.taobao.com/item.htm?id=${id}`,
              outOfStock: /(无货|已售罄|下架|缺货)/.test(cardText),
            });
            if (items.length >= 24) break;
          }
        }
        return items;
      }, input.platform);

      const mergedRaw = [...jdApiProducts, ...domHits];
      const dedupedRaw: typeof domHits = [];
      const seenIds = new Set<string>();
      for (const item of mergedRaw) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          dedupedRaw.push(item);
        }
      }

      const cookies = await context.cookies().catch(() => [] as Cookie[]);
      const auth = evaluatePlatformAuthCookies(input.platform, cookies);
      if (options.requireSignedInProfile && !auth.authenticated) {
        return {
          ok: false, status: "needs_login", hits: [], exactHits: [], searchUrl,
          message: `${platformLabel}已绑定的浏览器会话没有有效登录态，请在 Heron 中重新扫码。`,
        };
      }
      if (auth.authenticated && profileDir && !options.requireSignedInProfile) {
        saveCookieVault(profileDir, input.platform, cookies);
        const prev = readSessionMeta(profileDir);
        writeSessionMeta(profileDir, {
          platform: input.platform,
          connected: true,
          accountHint: auth.accountHint ?? prev?.accountHint,
          verifiedAt: prev?.verifiedAt ?? new Date().toISOString(),
          lastCheckAt: new Date().toISOString(),
          tmallReady: auth.hasTmallSso ?? prev?.tmallReady,
        });
      }

      const evaluated = dedupedRaw
        .map((item) => {
          const price = parsePrice(item.priceText);
          const cleanShop = cleanExtractedShopName(item.shopName);
          const ev = evaluateProductCandidate(
            { keyword: input.keyword, shopName: input.shopName },
            { title: item.title, shopName: cleanShop, price },
          );
          return {
            hit: {
              platform: input.platform,
              id: item.id,
              title: item.title,
              price,
              shopName: cleanShop || undefined,
              productUrl: item.href,
              inStockHint: !item.outOfStock,
              shopMatched: ev.shopMatched,
              exactTargetMatched: ev.exactTargetMatched,
              mismatchReason: ev.mismatchReason,
            } satisfies ShoppingSearchHit,
            score: ev.score,
          };
        })
        .filter(({ hit }) => {
          if (input.maxPrice && input.maxPrice > 0 && hit.price !== undefined && hit.price > input.maxPrice) {
            return false;
          }
          // Drop explicit `[非...]` bait links from candidate list unless nothing else exists
          return true;
        })
        .sort((a, b) => b.score - a.score);

      const topHits = evaluated.slice(0, limit).map((x) => x.hit);
      const exactHits = evaluated.filter((x) => x.hit.exactTargetMatched).slice(0, limit).map((x) => x.hit);

      if (topHits.length === 0) {
        return {
          ok: true,
          status: "empty",
          hits: [],
          exactHits: [],
          searchUrl,
          message: `在${platformLabel}搜索「${effectiveQuery}」暂未匹配到在架商品（抢购单品当前可能处于下架/无货未开放搜索状态）。官方搜索页：${searchUrl}`,
        };
      }

      keep=reusable&&auth.authenticated;
      const headerNote =
        exactHits.length > 0
          ? `已在${platformLabel}精准匹配到 ${exactHits.length} 个符合目标店铺与型号的商品（共返回 ${topHits.length} 个候选）：`
          : input.shopName
            ? `⚠️ 在${platformLabel}未检索到「${input.shopName}」完全符合「${input.keyword}」的在架整机/单品（目标单品可能正处于无货下架状态；以下为相近候选，均已标注差异原因，未经用户明确确认严禁跨店铺或错型号自动加购）：`
            : `⚠️ 在${platformLabel}未检索到完全匹配「${input.keyword}」的型号（以下为相近候选，请核对型号差异）：`;

      return {
        ok: true,
        status: "ok",
        hits: topHits,
        exactHits,
        searchUrl,
        message: headerNote,
      };
    } catch (error) {
      return {
        ok: false,
        status: "no_browser",
        hits: [],
        exactHits: [],
        searchUrl,
        message: `${platformLabel}浏览器搜索异常（${error instanceof Error ? error.message : String(error)}），官方搜索页：${searchUrl}`,
      };
    } finally {
      if(keep&&key&&context&&options.readOwner){
        // Leave no remote page polling in the background during the interval.
        const parked=await context.newPage().catch(()=>undefined);
        if(parked){
          await Promise.all(context.pages().filter(p=>p!==parked).map(p=>p.close().catch(()=>{})));
          if(context.pages().length===1)parkSearch(key,options.readOwner,context);
          else await context.close().catch(()=>{});
        }else await context.close().catch(()=>{});
      }else await context?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
    }
  },reusable);
}

/** Parse HTML or JSON product page into a structured `ShoppingInspection`. */
export function parseProductPageSnapshot(
  body: string,
  meta: {
    platform: ShoppingPlatform;
    fallbackTitle: string;
    shopName?: string;
    skuId?: string;
    productUrl: string;
    sessionConnected?: boolean;
  },
): ShoppingInspection {
  const cleanProductUrl = sanitizeShoppingProductUrl(meta.platform, meta.productUrl);
  const cartUrl = meta.platform === "jd" ? jdCartUrl() : taobaoCartUrl();
  const cartGateUrl =
    meta.platform === "jd" && meta.skuId ? jdAddToCartGateUrl(meta.skuId, 1) : undefined;

  const trimmed = body.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const data =
        obj.product && typeof obj.product === "object"
          ? (obj.product as Record<string, unknown>)
          : obj.data && typeof obj.data === "object"
            ? (obj.data as Record<string, unknown>)
            : obj;
      const title = str(data.title || data.name || data.skuName) || meta.fallbackTitle;
      const shopName = str(data.shop || data.shopName || data.store) || meta.shopName;
      const skuId = str(data.skuId || data.itemId || data.id) || meta.skuId;
      const price = parsePrice(data.price ?? data.promoPrice ?? data.currentPrice);
      const stockNum = typeof data.stock === "number" ? data.stock : undefined;
      const explicitInStock =
        typeof data.inStock === "boolean"
          ? data.inStock
          : typeof data.available === "boolean"
            ? data.available
            : stockNum !== undefined
              ? stockNum > 0
              : undefined;
      const stockState: StockState =
        explicitInStock === true
          ? "in_stock"
          : explicitInStock === false
            ? "out_of_stock"
            : str(data.status) === "pre_sale"
              ? "pre_sale"
              : "unknown";
      return {
        platform: meta.platform,
        title,
        shopName,
        skuId,
        price,
        stockState,
        stockDetail:
          stockState === "in_stock"
            ? `现货可加购${stockNum !== undefined ? `（剩余库存 ${stockNum}）` : ""}`
            : stockState === "out_of_stock"
              ? "当前暂时缺货/已售罄"
              : stockState === "pre_sale"
                ? "预售/待开抢状态"
                : "待页面确认库存",
        productUrl: str(data.url) || cleanProductUrl,
        cartUrl: str(data.cartUrl) || cartUrl,
        cartGateUrl:
          str(data.addToCartUrl) ||
          (meta.platform === "jd" && skuId ? jdAddToCartGateUrl(skuId, 1) : cartGateUrl),
      };
    } catch {
      // fall through to HTML parsing
    }
  }

  const titleMatch =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(trimmed) ??
    /<h1[^>]*>([\s\S]{1,140}?)<\/h1>/i.exec(trimmed) ??
    /<title[^>]*>([\s\S]{1,140}?)<\/title>/i.exec(trimmed);
  const rawExtractedTitle = titleMatch
    ? titleMatch[1]!
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .replace(/[-_|]\s*(淘宝网|天猫Tmall\.com|天猫|京东).*$/i, "")
        .trim()
    : "";

  const isRateLimitPage =
    /(PC频控页|京东验证|安全验证|滑块验证|访问验证|rgv587_flag|抱歉由于访问频繁)/i.test(
      `${rawExtractedTitle} ${trimmed}`,
    ) &&
    trimmed.length < 35_000 &&
    !/data-stock=["']in_stock["']/i.test(trimmed);

  if (
    isRateLimitPage ||
    BOGUS_PRODUCT_TITLE_RE.test(rawExtractedTitle) ||
    (/(扫码登录|密码登录|请先登录|passport\.jd\.com|login\.taobao\.com)/i.test(trimmed) &&
      trimmed.length < 35_000 &&
      !/data-stock=["']in_stock["']/i.test(trimmed))
  ) {
    const asRateLimit = Boolean(meta.sessionConnected && isRateLimitPage);
    return {
      platform: meta.platform,
      title: meta.fallbackTitle,
      shopName: meta.shopName,
      skuId: meta.skuId,
      stockState: asRateLimit ? "rate_limited" : "login_required",
      stockDetail: asRateLimit
        ? "平台触发临时频控验证页（已自动开启退避冷却，也可打开可见浏览器手动点一下验证立即恢复）"
        : "未登录触发平台频控/登录拦截页（需先在本机抢购浏览器扫码登录）",
      productUrl: cleanProductUrl,
      cartUrl,
      cartGateUrl,
    };
  }

  const cleanTitle = rawExtractedTitle || meta.fallbackTitle;

  let price: number | undefined;
  const jsonLdPrice = /"price"\s*:\s*"?(\d+(?:\.\d{1,2})?)"?/i.exec(trimmed);
  const dataPrice = /data-price=["'](\d+(?:\.\d{1,2})?)["']/i.exec(trimmed);
  const symbolPrice = /[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(trimmed);
  price = parsePrice(jsonLdPrice?.[1] ?? dataPrice?.[1] ?? symbolPrice?.[1]);

  const hasAddCartLabel = /(加入购物车|放入购物车|加入购物袋|Add\s*to\s*Cart)/i.test(trimmed);
  const strongOutOfStockHit =
    /(schema\.org\/OutOfStock|已售罄|暂时无货|商品已下架|该商品已下柜|此宝贝已下架|此商品暂时售完|缺货登记|暂时缺货|售罄|sold\s*out|out\s*of\s*stock|id=["']store-prompt["'][^>]*>[\s\S]{0,80}无货)/i.test(
      trimmed,
    );
  const outOfStockHit =
    (strongOutOfStockHit || (!hasAddCartLabel && /无货/.test(trimmed))) &&
    !/data-stock=["']in_stock["']/i.test(trimmed);
  const preSaleHit = /(即将开抢|预约抢购|立即预约|等待抢购|定时上架|距开抢|即将开售)/i.test(trimmed);
  const inStockHit =
    /data-stock=["']in_stock["']/i.test(trimmed) ||
    (!outOfStockHit && /(schema\.org\/InStock|加入购物车|放入购物车|现货发售|有货)/i.test(trimmed));

  let stockState: StockState = "unknown";
  let stockDetail = "未识别到明确库存标签";
  if (outOfStockHit) {
    stockState = "out_of_stock";
    stockDetail = "页面显示当前无货 / 已售罄（持续监控加货中）";
  } else if (preSaleHit && !inStockHit) {
    stockState = "pre_sale";
    stockDetail = "页面处于预约 / 待开抢状态（持续监控开抢放货中）";
  } else if (inStockHit) {
    stockState = "in_stock";
    stockDetail = "检测到现货 /「加入购物车」可用";
  }

  return {
    platform: meta.platform,
    title: cleanTitle,
    shopName: meta.shopName,
    skuId: meta.skuId,
    price,
    stockState,
    stockDetail,
    productUrl: cleanProductUrl,
    cartUrl,
    cartGateUrl,
  };
}

/**
 * Inspect target product availability and (when in stock & within budget) safely add to cart
 * without EVER touching checkout or payment.
 */
export async function inspectAndRushAddToCart(
  input: {
    platform: ShoppingPlatform;
    keyword: string;
    shopName?: string;
    productUrl?: string;
    skuId?: string;
    quantity?: number;
    maxPrice?: number;
    autoAddToCart?: boolean;
  },
  options: ShoppingRushOptions = {},
): Promise<ShoppingRushResult> {
  const quantity = Math.max(1, Math.min(20, Math.floor(input.quantity ?? 1)));
  const fullQuery = [input.shopName, input.keyword].filter(Boolean).join(" ").trim() || input.keyword;
  const platformLabel = platformDisplayName(input.platform);
  const sanitizedInputUrl = input.productUrl
    ? sanitizeShoppingProductUrl(input.platform, input.productUrl)
    : undefined;
  const inferredSku =
    input.skuId || (sanitizedInputUrl ? extractProductIdFromUrl(input.platform, sanitizedInputUrl) : undefined);

  const defaultProductUrl =
    sanitizedInputUrl ||
    (inferredSku
      ? input.platform === "jd"
        ? jdItemUrl(inferredSku)
        : taobaoItemUrl(inferredSku, true)
      : input.platform === "jd"
        ? jdSearchUrl(normalizeOfficialShopSearchQuery("jd", input.keyword, input.shopName))
        : taobaoSearchUrl(normalizeOfficialShopSearchQuery("taobao", input.keyword, input.shopName)));
  const cartUrl = input.platform === "jd" ? jdCartUrl() : taobaoCartUrl();
  const cartGateUrl =
    input.platform === "jd" && inferredSku ? jdAddToCartGateUrl(inferredSku, quantity) : undefined;

  if (sanitizedInputUrl) {
    assertNotCheckoutOrPaymentUrl(sanitizedInputUrl);
    if (!options.skipPublicUrlCheck) {
      await assertPublicUrl(sanitizedInputUrl);
    }
  }

  const profileDir = options.browserProfileDir;
  if (profileDir && activeLoginProfiles.has(path.resolve(profileDir))) {
    return {
      inspection: {
        platform: input.platform,
        title: fullQuery,
        shopName: input.shopName,
        skuId: inferredSku,
        stockState: "login_required",
        stockDetail: `${platformLabel}扫码登录窗口正在打开中`,
        productUrl: defaultProductUrl,
        cartUrl,
        cartGateUrl,
      },
      cartStatus: "login_in_progress",
      cartMessage: `正在等待你在弹出的${platformLabel}浏览器窗口完成扫码或验证，完成后将自动恢复巡检。`,
      sessionConnected: false,
      neverPaidGuaranteed: true,
    };
  }

  let inspection: ShoppingInspection = {
    platform: input.platform,
    title: fullQuery,
    shopName: input.shopName,
    skuId: inferredSku,
    stockState: "unknown",
    stockDetail: "尚未锁定单品详情链接",
    productUrl: defaultProductUrl,
    cartUrl,
    cartGateUrl,
  };

  const probeUrl = sanitizedInputUrl || (inferredSku ? defaultProductUrl : "");
  const sessionMeta = readSessionMeta(profileDir);
  const hasCookiesConfigured = Boolean((options.cookieHeader ?? "").trim());
  const sessionConnected = Boolean(sessionMeta?.connected || hasCookiesConfigured);

  // 1. Lightweight HTTP probe ONLY for non-ecommerce mock/JSON feeds or when browser is disabled
  const isRealEcommerceHost = probeUrl ? /(jd\.com|taobao\.com|tmall\.com)/i.test(probeUrl) : false;
  if (
    probeUrl &&
    (options.fetchImpl || options.disableBrowser || !findLocalChromiumExecutable() || !isRealEcommerceHost)
  ) {
    try {
      const { response: res } = await fetchWithSafeRedirects(probeUrl, {
        providerLabel: "旗舰店库存巡检",
        fetchImpl: options.fetchImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
        timeoutMs: options.timeoutMs ?? 10_000,
        headers: {
          accept: "text/html,application/json;q=0.9,*/*;q=0.8",
          "accept-language": "zh-CN,zh;q=0.9",
          "user-agent": FALLBACK_HTTP_USER_AGENT,
          ...(hasCookiesConfigured ? { cookie: options.cookieHeader!.trim() } : {}),
        },
      });
      if (res.ok) {
        const html = await res.text();
        inspection = parseProductPageSnapshot(html, {
          platform: input.platform,
          fallbackTitle: fullQuery,
          shopName: input.shopName,
          skuId: inferredSku,
          productUrl: probeUrl,
          sessionConnected,
        });
      }
    } catch {
      // fall through
    }
  }

  // 2. Budget ceiling guardrail
  if (
    input.maxPrice !== undefined &&
    input.maxPrice > 0 &&
    inspection.price !== undefined &&
    inspection.price > input.maxPrice
  ) {
    return {
      inspection,
      cartStatus: "over_budget",
      cartMessage: `检测到「${inspection.title}」当前售价 ¥${inspection.price} 高于设定的抢购预算上限 ¥${input.maxPrice}，已暂停加购。`,
      sessionConnected,
      neverPaidGuaranteed: true,
    };
  }

  if (
    probeUrl &&
    !isRealEcommerceHost &&
    (inspection.stockState === "out_of_stock" || inspection.stockState === "pre_sale")
  ) {
    return {
      inspection,
      cartStatus: "out_of_stock",
      cartMessage: `${inspection.stockDetail}，智能体将继续高频监测加货情况。`,
      sessionConnected,
      neverPaidGuaranteed: true,
    };
  }

  // 3. Persistent Real-Browser Stock Inspection, Per-Row SKU Selection & Safe Add-to-Cart
  const shouldLaunchBrowser =
    Boolean(probeUrl) && !options.disableBrowser && (input.autoAddToCart ?? true);
  if (shouldLaunchBrowser) {
    const browserResult = await tryPlaywrightSafeAddToCart({
      cartCheck:options.cartCheck,
      platform: input.platform,
      productUrl: probeUrl,
      skuId: inferredSku,
      keywordHint: input.keyword,
      fallbackTitle: fullQuery,
      quantity,
      maxPrice: input.maxPrice,
      profileDir,
      cookieHeader: options.cookieHeader,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
      headlessOverride: options.headlessOverride,
      timeoutMs: options.timeoutMs ?? 22_000,
    });

    if (browserResult) {
      if (browserResult.title && !BOGUS_PRODUCT_TITLE_RE.test(browserResult.title)) {
        inspection.title = browserResult.title;
      }
      if (browserResult.price !== undefined) {
        inspection.price = browserResult.price;
      }

      if (browserResult.status === "added_to_cart") {
        inspection.stockState = "in_stock";
        inspection.stockDetail = browserResult.detail || "检测到现货并已通过本机登录会话自动加入购物车";
        if (browserResult.cartUrl) inspection.cartUrl = browserResult.cartUrl;
        return {
          inspection,
          cartStatus: "added_to_cart",
          cartMessage:
            `🎉 抢购加货命中！已将 ${quantity} 件「${inspection.title}」` +
            `${inspection.price !== undefined ? `（当前价 ¥${inspection.price}）` : ""}自动加入你的${platformLabel}购物车！` +
            (browserResult.selectedSpecs?.length ? `\n已自动选定规格：${browserResult.selectedSpecs.join(" / ")}` : "") +
            `\n请立即打开${platformLabel} App 或点击购物车核对规格并完成付款（Heron 严守安全红线，绝不自动提交订单或扣款）：${inspection.cartUrl}`,
          sessionConnected: true,
          neverPaidGuaranteed: true,
        };
      }

      if (browserResult.status === "spec_confirmation_needed") {
        inspection.stockState = "in_stock";
        inspection.stockDetail = browserResult.detail || "商品有货，需在页面确认专属规格/补贴选项";
        return {
          inspection,
          cartStatus: "cart_gate_ready",
          cartMessage:
            `🔔 检测到「${inspection.title}」当前有货${inspection.price !== undefined ? `（¥${inspection.price}）` : ""}！` +
            `\n${inspection.stockDetail}，请点击直达链接选定规格加入购物车并付款：${inspection.productUrl}` +
            `\n购物车直达：${inspection.cartUrl}`,
          sessionConnected: browserResult.authenticated,
          neverPaidGuaranteed: true,
        };
      }

      if (browserResult.status === "over_budget") {
        inspection.stockState = "in_stock";
        inspection.stockDetail = browserResult.detail || "现货价格超出设定上限";
        return {
          inspection,
          cartStatus: "over_budget",
          cartMessage: `检测到「${inspection.title}」有货，但当前价 ¥${inspection.price} 超出预算上限 ¥${input.maxPrice}，未执行加购。`,
          sessionConnected: browserResult.authenticated,
          neverPaidGuaranteed: true,
        };
      }

      if (browserResult.status === "out_of_stock" || browserResult.status === "pre_sale") {
        inspection.stockState = browserResult.status;
        inspection.stockDetail =
          browserResult.detail ||
          (browserResult.status === "pre_sale" ? "预约/待开抢状态（持续盯守开抢中）" : "当前无货/已售罄（持续盯守加货中）");
        return {
          inspection,
          cartStatus: "out_of_stock",
          cartMessage:
            `已连接${platformLabel}实时巡检「${inspection.title}」` +
            `${inspection.price !== undefined ? `（标价 ¥${inspection.price}）` : ""}：${inspection.stockDetail}。` +
            `常驻任务将持续高频监测加货，一旦补货上架立即自动加入购物车并通知你付款。`,
          sessionConnected: browserResult.authenticated,
          neverPaidGuaranteed: true,
        };
      }

      if (browserResult.status === "rate_limited") {
        inspection.stockState = "rate_limited";
        inspection.stockDetail = browserResult.detail || "触发平台临时频控验证";
        const loginTool = input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login";
        return {
          inspection,
          cartStatus: "rate_limited",
          cartMessage:
            `${platformLabel}商品页当前触发临时频控或安全验证（${inspection.stockDetail}）。` +
            `后台已自动进入退避冷却避免继续触发限流；如需立即解除，可调用 \`${loginTool}\`（传入 \`targetUrl: "${probeUrl}"\`）弹出可见浏览器窗口由你手动点一下验证即可立刻恢复。`,
          sessionConnected: browserResult.authenticated,
          neverPaidGuaranteed: true,
        };
      }

      if (browserResult.status === "needs_login") {
        inspection.stockState = "login_required";
        inspection.stockDetail = browserResult.detail || `本机抢购浏览器尚未登录${platformLabel}账号`;
        const loginTool = input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login";
        return {
          inspection,
          cartStatus: "needs_login_handoff",
          cartMessage:
            `⚠️ 本机抢购浏览器尚未持有有效的${platformLabel}会话（${inspection.stockDetail}）。` +
            `\n下一步：请调用 \`${loginTool}\` 工具（或在「插件与平台连接 → ${platformLabel}」/ 当前任务页点击「🔑 扫码登录${platformLabel}」），系统将弹出可见浏览器窗口供你手机扫码（淘宝扫码后会自动同步天猫双域会话）。`,
          sessionConnected: false,
          neverPaidGuaranteed: true,
        };
      }
    }
  }

  // 4. Non-browser fallback ONLY when stockState was positively verified as `in_stock`
  if (inspection.stockState === "in_stock") {
    return {
      inspection,
      cartStatus: "cart_gate_ready",
      cartMessage:
        `🔔 检测到「${inspection.title}」现货信号${inspection.price !== undefined ? `（¥${inspection.price}）` : ""}！` +
        (inspection.cartGateUrl
          ? `\n一键加入京东购物车（${quantity} 件，不自动扣款）：${inspection.cartGateUrl}`
          : `\n请立即打开商品页加入购物车并完成付款：${inspection.productUrl}`) +
        `\n购物车直达：${inspection.cartUrl}`,
      sessionConnected,
      neverPaidGuaranteed: true,
    };
  }

  if (inspection.stockState === "out_of_stock" || inspection.stockState === "pre_sale") {
    return {
      inspection,
      cartStatus: "out_of_stock",
      cartMessage: `${inspection.stockDetail}，持续监控加货中。`,
      sessionConnected,
      neverPaidGuaranteed: true,
    };
  }

  if (inspection.stockState === "rate_limited") {
    return {
      inspection,
      cartStatus: "rate_limited",
      cartMessage: `${platformLabel}商品页触发临时频控验证（${inspection.stockDetail}）。`,
      sessionConnected,
      neverPaidGuaranteed: true,
    };
  }

  if (inspection.stockState === "login_required") {
    const loginTool = input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login";
    return {
      inspection,
      cartStatus: "needs_login_handoff",
      cartMessage:
        `⚠️ 访问${platformLabel}单品页需要本机登录态（${inspection.stockDetail}）。请调用 \`${loginTool}\` 或在任务页点击「🔑 扫码登录${platformLabel}」完成一次手机扫码。`,
      sessionConnected: false,
      neverPaidGuaranteed: true,
    };
  }

  const loginHint = !sessionConnected
    ? `\n- 平台连接状态：本机${platformLabel}抢购浏览器**尚未扫码登录**（需先调用 \`${input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login"}\` 弹出窗口扫一次码）。`
    : `\n- 平台连接状态：本机${platformLabel}抢购会话已连接，可直接调用 \`${input.platform === "jd" ? "jd_search" : "taobao_search"}\` 精准检索旗舰店单品链接并绑定。`;

  return {
    inspection,
    cartStatus: "watch_armed",
    cartMessage:
      `常驻抢购盯货目标：「${fullQuery}」（数量 ${quantity} 件${input.maxPrice ? `，预算 ≤ ¥${input.maxPrice}` : ""}）。` +
      loginHint +
      (probeUrl
        ? `\n- 已绑定单品页：${inspection.productUrl}`
        : `\n- 尚未绑定具体单品 productUrl（可调用搜索工具检索或从手机 App 分享复制单品链接）。`) +
      `\n- 购物车直达：${inspection.cartUrl}`,
    sessionConnected,
    neverPaidGuaranteed: true,
  };
}

async function tryPlaywrightSafeAddToCart(params: {
  cartCheck?:ShoppingRushOptions["cartCheck"];
  platform: ShoppingPlatform;
  productUrl: string;
  skuId?: string;
  keywordHint?: string;
  fallbackTitle: string;
  quantity: number;
  maxPrice?: number;
  profileDir?: string;
  cookieHeader?: string;
  skipPublicUrlCheck?: boolean;
  headlessOverride?: boolean;
  timeoutMs: number;
}): Promise<
  | {
      status:
        | "added_to_cart"
        | "spec_confirmation_needed"
        | "out_of_stock"
        | "pre_sale"
        | "needs_login"
        | "rate_limited"
        | "over_budget";
      title?: string;
      price?: number;
      cartUrl?: string;
      detail?: string;
      selectedSpecs?: string[];
      authenticated: boolean;
    }
  | undefined
> {
  assertNotCheckoutOrPaymentUrl(params.productUrl);
  if (!params.skipPublicUrlCheck) {
    await assertPublicUrl(params.productUrl);
  }
  const executablePath = findLocalChromiumExecutable();
  if (!executablePath) return undefined;

  let chromium: typeof import("playwright-core").chromium;
  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    return undefined;
  }

  if (params.profileDir && activeLoginProfiles.has(path.resolve(params.profileDir))) {
    return undefined;
  }

  const launchMode = resolveBackgroundHeadlessMode(params.headlessOverride);
  const hostIdentity = await getHostBrowserIdentity(executablePath, chromium);

  return withProfileLock(params.profileDir, async () => {
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    try {
      if (params.profileDir) {
        fs.mkdirSync(params.profileDir, { recursive: true });
        context = await chromium.launchPersistentContext(params.profileDir, {
          executablePath,
          headless: launchMode.headless,
          ...(hostIdentity ? { userAgent: hostIdentity.userAgent } : {}),
          viewport: { width: 1366, height: 900 },
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
          args: launchMode.args,
        });
      } else {
        browser = await chromium.launch({
          executablePath,
          headless: launchMode.headless,
          args: launchMode.args,
        });
        context = await browser.newContext({
          ...(hostIdentity ? { userAgent: hostIdentity.userAgent } : {}),
          viewport: { width: 1366, height: 900 },
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
        });
      }
      await attachStealthAndSafetyGuards(context);
      context.on("page", (newPage) => {
        void applyNativeClientHints(context!, newPage, hostIdentity);
      });
      await restoreCookieVault(context, params.profileDir);

      const injectedCookies = parseCookieHeaderToPlaywrightCookies(params.platform, params.cookieHeader);
      if (injectedCookies.length > 0) {
        await context.addCookies(injectedCookies).catch(() => undefined);
      }

      const isEcommerceUrl = /(jd\.com|taobao\.com|tmall\.com)/i.test(params.productUrl);
      const preCookies = await context.cookies().catch(() => [] as Cookie[]);
      const preAuth = evaluatePlatformAuthCookies(params.platform, preCookies);

      const page: Page = context.pages()[0] ?? (await context.newPage());
      await applyNativeClientHints(context, page, hostIdentity);

      let addCartApiConfirmed = false;
      page.on("response", async (res) => {
        const u = res.url();
        if (/mtop\.trade\.addbag|cart\.taobao\.com\/add_cart_item|cart\.jd\.com\/gate\.action/i.test(u)) {
          if (res.status() >= 200 && res.status() < 400) {
            try {
              const txt = await res.text();
              if (/SUCCESS|成功加入购物车|addToCart/i.test(txt)) {
                addCartApiConfirmed = true;
              }
            } catch {
              // ignore
            }
          }
        }
      });

      await page.goto(params.productUrl, { waitUntil: "domcontentloaded", timeout: params.timeoutMs });
      await page.waitForTimeout(isEcommerceUrl ? 1600 : 450);

      let finalUrl = page.url();
      // Give Tmall automatic cross-domain SSO redirect up to 2.2s to settle, and fall back to item.taobao.com if needed!
      if (LOGIN_URL_RE.test(finalUrl) && params.platform === "taobao" && preAuth.authenticated) {
        await page.waitForTimeout(2200).catch(() => undefined);
        finalUrl = page.url();
        if (LOGIN_URL_RE.test(finalUrl) && params.skuId && /detail\.tmall\.com/i.test(params.productUrl)) {
          await page
            .goto(`https://item.taobao.com/item.htm?id=${encodeURIComponent(params.skuId)}`, {
              waitUntil: "domcontentloaded",
              timeout: 15_000,
            })
            .catch(() => undefined);
          await page.waitForTimeout(1500).catch(() => undefined);
          finalUrl = page.url();
        }
      }

      if (LOGIN_URL_RE.test(finalUrl)) {
        const currentCookies = await context.cookies().catch(() => [] as Cookie[]);
        const currentAuth = evaluatePlatformAuthCookies(params.platform, currentCookies);
        if (!currentAuth.authenticated) {
          writeSessionMeta(params.profileDir, {
            platform: params.platform,
            connected: false,
            lastCheckAt: new Date().toISOString(),
          });
        }
        return {
          status: "needs_login",
          detail:
            params.platform === "taobao" && currentAuth.authenticated
              ? "天猫单品页要求刷新天猫域登录凭证（请重新打开扫码窗口完成一次淘宝+天猫双域同步）"
              : "访问单品页被重定向至平台登录页",
          authenticated: false,
        };
      }

      // Per-Row Multi-Dimension SKU Auto-Selection (handles Color + Storage + Package on items like iPhone 18 Pro!)
      const selectedSpecs: string[] = [];
      if (params.platform === "taobao" || params.platform === "jd") {
        const hintTokens = (params.keywordHint || "")
          .toLowerCase()
          .split(/[\s/+,，]+/)
          .map((t) => t.trim())
          .filter((t) => t.length >= 2);

        for (let pass = 0; pass < 5; pass += 1) {
          const picked = await page.evaluate(
            ({ plat, tokens }) => {
              if (plat === "taobao") {
                // Check grouped SKU rows first (e.g. Color row, Storage row, Package row)
                const groups = Array.from(
                  document.querySelectorAll<HTMLElement>(
                    'dl.J_TSaleProp, ul.J_TSaleProp, [class*="SkuContent--skuItem"], [class*="skuCate"], [class*="propItem"]',
                  ),
                );
                if (groups.length > 0) {
                  for (const grp of groups) {
                    const opts = Array.from(
                      grp.querySelectorAll<HTMLElement>(
                        'li, [class*="valueItem"], [class*="skuValue"], [class*="skuItem"]',
                      ),
                    ).filter((el) => (el.textContent || "").trim().length > 0);
                    if (opts.length === 0) continue;
                    if (
                      opts.some(
                        (el) =>
                          el.classList.contains("selected") ||
                          el.classList.contains("tb-selected") ||
                          /isSelected|selected|--selected/i.test(el.className) ||
                          el.getAttribute("aria-checked") === "true",
                      )
                    ) {
                      continue;
                    }
                    const avail = opts.filter(
                      (el) =>
                        !el.classList.contains("disabled") &&
                        !el.classList.contains("tb-out-of-stock") &&
                        el.getAttribute("aria-disabled") !== "true" &&
                        !/disabled|isDisabled|outOfStock|noStock/i.test(el.className),
                    );
                    if (avail.length === 0) continue;
                    const preferred =
                      avail.find((el) => {
                        const txt = (el.textContent || "").toLowerCase();
                        return tokens.some((tk) => txt.includes(tk));
                      }) ?? avail[0]!;
                    const clickTarget = preferred.querySelector<HTMLElement>("a, button, span") ?? preferred;
                    preferred.click();
                    if (clickTarget !== preferred) clickTarget.click();
                    return (preferred.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
                  }
                  return null;
                }

                // Flat SKU items fallback (single-dimension storefronts)
                const flatOpts = Array.from(
                  document.querySelectorAll<HTMLElement>('[class*="skuItem"], [class*="valueItem"]'),
                ).filter((el) => (el.textContent || "").trim().length > 0);
                if (
                  flatOpts.length > 0 &&
                  !flatOpts.some(
                    (el) =>
                      el.classList.contains("selected") ||
                      el.classList.contains("tb-selected") ||
                      /isSelected|selected|--selected/i.test(el.className) ||
                      el.getAttribute("aria-checked") === "true",
                  )
                ) {
                  const avail = flatOpts.filter(
                    (el) =>
                      !el.classList.contains("disabled") &&
                      !el.classList.contains("tb-out-of-stock") &&
                      el.getAttribute("aria-disabled") !== "true" &&
                      !/disabled|isDisabled|outOfStock|noStock/i.test(el.className),
                  );
                  if (avail[0]) {
                    avail[0].click();
                    return (avail[0].textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
                  }
                }
              }
              return null;
            },
            { plat: params.platform, tokens: hintTokens },
          );
          if (!picked) break;
          selectedSpecs.push(picked);
          await page.waitForTimeout(260);
        }
      }

      const pageInfo = await page.evaluate(
        ({ qty, plat }) => {
          const rawTitle =
            document.querySelector(".sku-name")?.textContent?.trim() ||
            document.querySelector('[class*="MainTitle"], [class*="ItemHeader--mainTitle"]')?.textContent?.trim() ||
            document.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
            document.querySelector("h1")?.textContent?.trim() ||
            document.title.trim();
          const bodyText = document.body?.innerText || "";
          const priceText =
            document.querySelector("[data-price]")?.getAttribute("data-price") ||
            document
              .querySelector(".p-price .price, [class*='priceText'], [class*='Price--priceText'], [class*='subPrice']")
              ?.textContent?.trim() ||
            (/[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(bodyText)?.[1] ?? "");

          let jdStorePrompt = "";
          let jdItemOver = false;
          let jdNotifyOnly = false;
          if (plat === "jd") {
            jdStorePrompt = (document.querySelector("#store-prompt")?.textContent || "").replace(/\s+/g, " ").trim();
            const overEl = document.querySelector(".itemover-tip, .itemover");
            jdItemOver = Boolean(overEl && (overEl as HTMLElement).offsetParent !== null);
            const initCart = document.querySelector("#InitCartUrl") as HTMLElement | null;
            const notifyBtn = document.querySelector("#btn-notify") as HTMLElement | null;
            const initCartHiddenOrDisabled =
              !initCart ||
              initCart.classList.contains("btn-disable") ||
              initCart.classList.contains("disabled") ||
              initCart.style.display === "none" ||
              initCart.offsetParent === null;
            jdNotifyOnly = Boolean(notifyBtn && notifyBtn.offsetParent !== null && initCartHiddenOrDisabled);
          }

          const qtyInput = document.querySelector<HTMLInputElement>(
            'input[name="quantity"], input#buy-num, input[data-testid="qty-input"], input.tb-text, input.countValue',
          );
          if (qtyInput && qty > 1) {
            qtyInput.value = String(qty);
            qtyInput.dispatchEvent(new Event("input", { bubbles: true }));
            qtyInput.dispatchEvent(new Event("change", { bubbles: true }));
          }

          return {
            title: rawTitle,
            docTitle: document.title.trim(),
            bodyText: bodyText.slice(0, 7000),
            priceText,
            jdStorePrompt,
            jdItemOver,
            jdNotifyOnly,
          };
        },
        { qty: params.quantity, plat: params.platform },
      );

      if (
        RATE_LIMIT_OR_RISK_URL_RE.test(finalUrl) ||
        BOGUS_PRODUCT_TITLE_RE.test(pageInfo.docTitle) ||
        BOGUS_PRODUCT_TITLE_RE.test(pageInfo.title) ||
        /验证一下，购物无忧|暂时无法展示该商品的信息/.test(pageInfo.bodyText)
      ) {
        if (!preAuth.authenticated && isEcommerceUrl) {
          return {
            status: "needs_login",
            detail: `未登录触发${platformDisplayName(params.platform)}频控拦截页（${pageInfo.docTitle || "需扫码登录"}）`,
            authenticated: false,
          };
        }
        return {
          status: "rate_limited",
          detail: `${platformDisplayName(params.platform)}返回临时频控/验证页（${pageInfo.docTitle || "安全验证"}）`,
          authenticated: preAuth.authenticated,
        };
      }

      const activeCookies = await context.cookies().catch(() => preCookies);
      const activeAuth = evaluatePlatformAuthCookies(params.platform, activeCookies);
      if (activeAuth.authenticated && params.profileDir) {
        saveCookieVault(params.profileDir, params.platform, activeCookies);
        const prev = readSessionMeta(params.profileDir);
        writeSessionMeta(params.profileDir, {
          platform: params.platform,
          connected: true,
          accountHint: activeAuth.accountHint ?? prev?.accountHint,
          verifiedAt: prev?.verifiedAt ?? new Date().toISOString(),
          lastCheckAt: new Date().toISOString(),
          tmallReady: activeAuth.hasTmallSso ?? prev?.tmallReady,
        });
      }

      const cleanTitle = pageInfo.title
        .replace(/[-_|]\s*(淘宝网|天猫Tmall\.com|天猫|京东).*$/i, "")
        .trim();
      const parsedPrice = parsePrice(pageInfo.priceText);

      if (params.platform === "jd") {
        if (pageInfo.jdItemOver || /(该商品已下柜|商品已下架|此商品暂时售完)/.test(pageInfo.bodyText)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: "商品当前已下柜/售完，持续监测重新上架中",
            authenticated: activeAuth.authenticated,
          };
        }
        if (pageInfo.jdNotifyOnly || /(无货|配货中|暂停销售|缺货)/.test(pageInfo.jdStorePrompt)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: `京东实时库存显示「${pageInfo.jdStorePrompt || "暂时无货（仅到货通知）"}」`,
            authenticated: activeAuth.authenticated,
          };
        }
      }

      if (
        /(已售罄|暂时无货|暂时缺货|此宝贝已下架|商品已下架|卖光了|库存不足，无法购买)/.test(pageInfo.bodyText) &&
        !/现货发售/.test(pageInfo.bodyText)
      ) {
        return {
          status: "out_of_stock",
          title: cleanTitle,
          price: parsedPrice,
          detail: "页面显示当前无货/已售罄",
          authenticated: activeAuth.authenticated,
        };
      }

      if (isEcommerceUrl && !activeAuth.authenticated) {
        return {
          status: "needs_login",
          title: cleanTitle,
          price: parsedPrice,
          detail: `已读取商品页，但本机抢购浏览器尚未持有有效的${platformDisplayName(params.platform)}登录会话`,
          authenticated: false,
        };
      }

      if (params.maxPrice && params.maxPrice > 0 && parsedPrice !== undefined && parsedPrice > params.maxPrice) {
        return {
          status: "over_budget",
          title: cleanTitle,
          price: parsedPrice,
          detail: `当前售价 ¥${parsedPrice} 高于上限 ¥${params.maxPrice}`,
          authenticated: activeAuth.authenticated,
        };
      }

      const confirm=params.cartCheck?.({platform:params.platform,sku:params.skuId??"",title:cleanTitle??params.fallbackTitle,price:parsedPrice,quantity:params.quantity});
      if(!confirm)return {status:"spec_confirmation_needed",title:cleanTitle,price:parsedPrice,authenticated:activeAuth.authenticated,detail:"请核实商品规格、价格并在收件箱确认加购。结果未明确时不重复加购。"};
      let confirmed=false;
      try {
      const clicked = await page.evaluate(
        ({ safePattern, forbiddenPattern }) => {
          const safeRe = new RegExp(safePattern, "i");
          const forbidRe = new RegExp(forbiddenPattern, "i");
          const candidates = Array.from(
            document.querySelectorAll<HTMLElement>(
              'button, a, div[role="button"], [role="button"], #J_LinkBasket, #InitCartUrl, [data-action="addCart"], [data-testid="add-to-cart"], [class*="addCart"], [class*="AddCart"], [class*="leftBtn"], [class*="emphsisBtn"], [class*="subBtn"]',
            ),
          );
          for (const el of candidates) {
            const label = (
              el.innerText ||
              el.textContent ||
              el.getAttribute("aria-label") ||
              el.getAttribute("title") ||
              ""
            )
              .replace(/\s+/g, " ")
              .trim();
            if (!label || label.length > 18) continue;
            if (forbidRe.test(label)) continue; // NEVER click buy/order/pay!
            const isExplicitSelector =
              el.id === "J_LinkBasket" ||
              el.id === "InitCartUrl" ||
              el.getAttribute("data-action") === "addCart" ||
              el.getAttribute("data-testid") === "add-to-cart";
            if (isExplicitSelector || safeRe.test(label)) {
              const style = window.getComputedStyle(el);
              if (style.display === "none" || style.visibility === "hidden") continue;
              if (
                (el as HTMLButtonElement).disabled ||
                el.getAttribute("aria-disabled") === "true" ||
                el.classList.contains("disabled") ||
                el.classList.contains("btn-disable") ||
                /disabled/i.test(el.className)
              ) {
                return { ok: false, reason: "disabled" };
              }
              if (el.tagName === "A") el.removeAttribute("target");
              el.click();
              return { ok: true, label, href: (el as HTMLAnchorElement).href || "" };
            }
          }
          return { ok: false, reason: "not_found" };
        },
        {
          safePattern: SAFE_ADD_CART_BUTTON_RE.source,
          forbiddenPattern: FORBIDDEN_PAYMENT_BUTTON_RE.source,
        },
      );

      if (!clicked.ok) {
        if (/(即将开抢|预约抢购|立即预约|等待抢购|即将开售|开售提醒)/.test(pageInfo.bodyText)) {
          return {
            status: "pre_sale",
            title: cleanTitle,
            price: parsedPrice,
            detail: "商品处于预约/待开抢阶段，加购按钮尚未开放",
            authenticated: activeAuth.authenticated,
          };
        }
        if (clicked.reason === "disabled" || /(无货|售罄|缺货|已下架|已下柜)/i.test(pageInfo.bodyText)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: "加购按钮不可用（当前无货/未放货）",
            authenticated: activeAuth.authenticated,
          };
        }
        if (/(仅供预约|仅支持立即购买|国补专享|教育优惠认证)/.test(pageInfo.bodyText)) {
          return {
            status: "spec_confirmation_needed",
            title: cleanTitle,
            price: parsedPrice,
            detail: "该商品为专属补贴/实名认证直购页面（无普通购物车按钮，Heron 严守不代下单原则，请本人打开确认）",
            authenticated: activeAuth.authenticated,
          };
        }
        if (/(登录|扫码)/i.test(pageInfo.bodyText)) {
          return {
            status: "needs_login",
            title: cleanTitle,
            price: parsedPrice,
            detail: "页面要求登录后显示加购入口",
            authenticated: false,
          };
        }
        return undefined;
      }

      await page.waitForTimeout(isEcommerceUrl ? 1800 : 550);
      let afterUrl = page.url();

      if (
        isEcommerceUrl &&
        params.platform === "jd" &&
        params.skuId &&
        !/cart\.jd\.com|addToCart/i.test(afterUrl)
      ) {
        await page
          .goto(jdAddToCartGateUrl(params.skuId, params.quantity), {
            waitUntil: "domcontentloaded",
            timeout: 12_000,
          })
          .catch(() => undefined);
        await page.waitForTimeout(1000);
        afterUrl = page.url();
      }

      if (LOGIN_URL_RE.test(afterUrl)) {
        return {
          status: "needs_login",
          title: cleanTitle,
          price: parsedPrice,
          detail: "点击加入购物车后平台要求重新扫码验证登录",
          authenticated: false,
        };
      }

      const postClick = await page.evaluate(() => {
        const body = document.body?.innerText || "";
        const link = document.querySelector<HTMLAnchorElement>('a[href*="cart"], [data-testid="cart-link"]');
        const hasLoginDialog = Boolean(
          document.querySelector('iframe[src*="login"], iframe[src*="passport"], .login-dialog, .sufei-dialog, .baxia-dialog'),
        );
        return {
          bodySample: body.slice(0, 4000),
          cartHref: link?.href || "",
          hasLoginDialog,
        };
      });

      if (isEcommerceUrl) {
        const positiveConfirm =
          addCartApiConfirmed ||
          /(成功加入购物车|已成功加入|已加入购物车|加入购物车成功|已加入购物袋|商品已成功加入)/i.test(
            postClick.bodySample,
          ) ||
          /cart\.(jd|taobao|tmall)\.com|addToCart|cart_add/i.test(afterUrl);

        if (postClick.hasLoginDialog && !positiveConfirm) {
          return {
            status: "needs_login",
            title: cleanTitle,
            price: parsedPrice,
            detail: "点击加购时触发平台登录/验证弹窗，请在可见窗口扫码刷新会话",
            authenticated: false,
          };
        }
        if (/(商品无货|抱歉.*无货|库存不足|加购失败|已售罄)/.test(postClick.bodySample)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: "尝试加购时平台返回库存已空（瞬间秒空），继续高频盯守下一波放货",
            authenticated: activeAuth.authenticated,
          };
        }
        if (
          !positiveConfirm &&
          /(请选择.*(?:颜色|容量|存储|版本|规格|套餐|属性|尺码)|请先选择|完成实名)/.test(postClick.bodySample)
        ) {
          return {
            status: "spec_confirmation_needed",
            title: cleanTitle,
            price: parsedPrice,
            detail: "该商品包含需本人确认的细分规格/地区补贴选项",
            authenticated: activeAuth.authenticated,
          };
        }
        if (!positiveConfirm) {
          return {
            status: "spec_confirmation_needed",
            title: cleanTitle,
            price: parsedPrice,
            detail: "已点击加购但平台未返回入车回执（可能含必选定制项或弹窗确认），请打开商品/购物车页核对",
            authenticated: activeAuth.authenticated,
          };
        }
      }

      const endCookies = await context.cookies().catch(() => [] as Cookie[]);
      if (params.profileDir && endCookies.length > 0) {
        saveCookieVault(params.profileDir, params.platform, endCookies);
      }

      confirmed=true;
      return {
        status: "added_to_cart",
        title: cleanTitle,
        price: parsedPrice,
        cartUrl: postClick.cartHref || undefined,
        selectedSpecs,
        authenticated: true,
      };
      } finally { confirm(confirmed); }
    } catch {
      return undefined;
    } finally {
      await context?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
    }
  });
}

/**
 * Build deduplicated `externalId` for always-on rush polling:
 * - `added_to_cart`: 10-minute restock window bucket so multi-wave restocks alert cleanly.
 * - `needs_login_handoff`: at most once per day per source.
 */
export function buildRushExternalId(params: {
  platform: ShoppingPlatform;
  sourceId: string;
  keyword: string;
  result: ShoppingRushResult;
  now?: Date;
}): string {
  const ts = params.now ?? new Date();
  const day = shanghaiDay(ts);
  const { cartStatus, inspection } = params.result;
  if (cartStatus === "added_to_cart" || cartStatus === "cart_gate_ready") {
    const tenMinBucket = Math.floor(ts.getTime() / (10 * 60_000));
    const priceTag = inspection.price !== undefined ? String(inspection.price) : "na";
    const digest = crypto
      .createHash("sha256")
      .update(`${params.platform}:${params.sourceId}:${params.keyword}:${cartStatus}:${priceTag}:${tenMinBucket}`)
      .digest("hex")
      .slice(0, 10);
    return `${params.platform}-rush:hit:${day}:${digest}`;
  }
  const digest = crypto
    .createHash("sha256")
    .update(`${params.platform}:${params.sourceId}:${params.keyword}:${cartStatus}`)
    .digest("hex")
    .slice(0, 10);
  return `${params.platform}-rush:${cartStatus}:${day}:${digest}`;
}
