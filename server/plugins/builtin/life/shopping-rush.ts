/**
 * Always-On Flash-Sale / Restock Watcher, Platform Login & Safe Add-to-Cart Engine (`shopping-rush.ts`).
 *
 * Core Capabilities:
 * 1. Dedicated per-platform persistent browser profile (`<user>/.heron/shopping-browser/jd` & `taobao`)
 *    with async mutex locking so background restock polls and interactive tools never collide.
 * 2. One-click visible browser QR login (`openShoppingPlatformLogin`) so the user scans once with
 *    their JD / Taobao mobile app; cookies stay strictly on-device and power headless restock checks.
 * 3. Keyless in-browser product & flagship store search (`searchShoppingProducts`) — no JD Union or
 *    Taobao TBK affiliate developer credentials required.
 * 4. High-precision flash-sale stock state machine (`out_of_stock` / `pre_sale` / `in_stock` /
 *    `login_required` / `rate_limited`) that eliminates false positives from JD `PC频控页` or home redirects.
 * 5. Security & User-Consent Invariant:
 *    Heron NEVER submits orders, NEVER triggers checkout, and NEVER executes payment. Fulfillment
 *    stops strictly at **Add-to-Cart (`加入购物车`)** followed by an immediate user notification.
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
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
  /** Optional browser profile directory for persistent logged-in add-to-cart automation. */
  browserProfileDir?: string;
  /** Optional raw Cookie header from plugin config for power users / headless setups. */
  cookieHeader?: string;
  /** Disable headless browser launch (e.g. pure HTTP unit tests) while still allowing HTTP/Gate check. */
  disableBrowser?: boolean;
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
}

export interface ShoppingSearchOutcome {
  ok: boolean;
  status: "ok" | "needs_login" | "rate_limited" | "no_browser" | "empty";
  hits: ShoppingSearchHit[];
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

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const STEALTH_LAUNCH_ARGS = [
  "--disable-blink-features=AutomationControlled",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-infobars",
];

/** Hosts where payment, order submission, or cashier actions live — STRICTLY BLOCKED (note: auth.alipay.com is login SSO, not cashier). */
const BLOCKED_CHECKOUT_HOST_RE =
  /(^|\.)((?:cashier|excashier|mclient|shenghuo|unitradeprod|mapi)\.alipay\.com|tenpay\.com|chinapay\.com|95516\.com|pay\.jd\.com|cashier\.|buy\.taobao\.com|buy\.tmall\.com|trade\.jd\.com)$/i;
const BLOCKED_CHECKOUT_PATH_RE =
  /\/(cashier|pay|checkout|order\/confirm|buy_now|submit_order|shopping\/order|trade\/confirm_order)/i;

/** Button text that MUST NEVER be clicked by cart automation. */
export const FORBIDDEN_PAYMENT_BUTTON_RE =
  /(立即购买|立抢|马上抢并支付|领券购买|去结算|去付款|提交订单|确认订单|立即支付|确认付款|免密支付|先用后付|一键付|buy\s*now|place\s*order|checkout|pay\s*now)/i;

/** Safe Add-to-Cart button patterns. */
const SAFE_ADD_CART_BUTTON_RE = /^(加入购物车|加购物车|放入购物车|加入购物袋|Add\s*to\s*Cart)$/i;

/** Portal / anti-bot / rate-limit titles that must NEVER be mistaken for a real product title. */
const BOGUS_PRODUCT_TITLE_RE =
  /(PC频控页|京东验证|安全验证|访问验证|人机验证|滑块验证|^(?:京东-)?欢迎登录|^京东登录|^淘宝网\s*-\s*淘！我喜欢|^天猫tmall\.com|^理想生活上天猫|^京东\(JD\.COM\)-正品低价)/i;

const RATE_LIMIT_OR_RISK_URL_RE =
  /(risk_handler|cfe\.m\.jd\.com|cfe\.jd\.com|sec\.taobao\.com|punish|rgv587_flag|verify\.jd\.com)/i;

const LOGIN_URL_RE =
  /(login\.taobao\.com|login\.tmall\.com|passport\.jd\.com|plogin\.m\.jd\.com|safe\.jd\.com)/i;

/** Per-profile async mutex so concurrent background polls & interactive tools never clash on Chromium SingletonLock. */
const profileMutexes = new Map<string, Promise<void>>();
const activeLoginProfiles = new Set<string>();

async function withProfileLock<T>(profileDir: string | undefined, fn: () => Promise<T>): Promise<T> {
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
    return await fn();
  } finally {
    release();
    if (profileMutexes.get(key) === chained) {
      profileMutexes.delete(key);
    }
  }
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
    if (platform === "jd" && /(^|\.)item\.jd\.com$/i.test(u.hostname)) {
      const m = /\/(\d{5,18})\.html/i.exec(u.pathname);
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
    throw new Error(`安全护栏拦截：禁止访问下单结算或支付收银台地址（${u.hostname}${u.pathname}），仅允许商品详情与加入购物车。`);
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
}

function sessionMetaPath(profileDir: string): string {
  return path.join(profileDir, "heron-session.json");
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
    fs.writeFileSync(sessionMetaPath(profileDir), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  } catch {
    // non-fatal metadata write
  }
}

function maskAccountName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
  } catch {
    // keep raw
  }
  const clean = decoded.trim();
  if (!clean) return undefined;
  if (clean.length <= 2) return `${clean[0]}*`;
  return `${clean.slice(0, 2)}***${clean.slice(-1)}`;
}

function evaluatePlatformAuthCookies(
  platform: ShoppingPlatform,
  cookies: Cookie[],
): { authenticated: boolean; accountHint?: string } {
  const byName = new Map<string, string>();
  for (const c of cookies) {
    if (c.value && !byName.has(c.name)) {
      byName.set(c.name, c.value);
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
      byName.get("pin") || byName.get("pt_pin") || byName.get("unick") || byName.get("_pst") || byName.get("pwdt_id"),
    );
    return {
      authenticated: hasAuthToken || (hasIdentity && Boolean(byName.get("ceshi3.com") || byName.get("thor"))),
      accountHint: maskAccountName(nick),
    };
  }
  // Taobao / Tmall
  const hasIdentity = Boolean(byName.get("unb") || byName.get("lgc") || byName.get("tracknick"));
  const hasSession = Boolean(byName.get("cookie2") || byName.get("_tb_token_") || byName.get("sgcookie"));
  const nick = byName.get("tracknick") || byName.get("lgc") || byName.get("_nk_");
  return {
    authenticated: hasIdentity && hasSession,
    accountHint: maskAccountName(nick),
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
    loginInProgress,
    cookieConfigured,
    browserAvailable: Boolean(findLocalChromiumExecutable()),
    profileDir,
  };
}

/** Clear saved persistent shopping browser profile & session metadata for a platform. */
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
 * official QR login page, wait for the user to scan with their mobile App, persist the
 * session cookies locally, and auto-close once authenticated.
 */
export async function openShoppingPlatformLogin(params: {
  platform: ShoppingPlatform;
  userDir?: string;
  profileDirOverride?: string;
  loginUrlOverride?: string;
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
      message: `${platformLabel}扫码登录窗口已经打开，请在弹出的浏览器窗口中用手机${platformLabel} App 扫码登录。`,
    };
  }

  const loginUrl =
    params.loginUrlOverride ||
    (params.platform === "jd"
      ? "https://passport.jd.com/new/login.aspx?ReturnUrl=https%3A%2F%2Fwww.jd.com%2F"
      : "https://login.taobao.com/member/login.jhtml?redirectURL=https%3A%2F%2Fwww.taobao.com%2F");
  const maxWaitMs = Math.max(5_000, Math.min(300_000, params.waitForLoginMs ?? 120_000));

  activeLoginProfiles.add(resolvedProfile);
  try {
    return await withProfileLock(profileDir, async () => {
      fs.mkdirSync(profileDir, { recursive: true });
      let context: BrowserContext | undefined;
      try {
        context = await chromium.launchPersistentContext(profileDir, {
          executablePath,
          headless: params.headlessOverride ?? false,
          viewport: { width: 1100, height: 780 },
          userAgent: DESKTOP_USER_AGENT,
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
          args: STEALTH_LAUNCH_ARGS,
        });
        await attachStealthAndSafetyGuards(context);

        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 25_000 }).catch(() => undefined);
        await page.bringToFront().catch(() => undefined);

        let closedByUser = false;
        context.on("close", () => {
          closedByUser = true;
        });
        page.on("close", () => {
          if (context && context.pages().length === 0) closedByUser = true;
        });

        const deadline = Date.now() + maxWaitMs;
        while (Date.now() < deadline && !closedByUser) {
          const cookies = await context.cookies().catch(() => [] as Cookie[]);
          const cookieEval = evaluatePlatformAuthCookies(params.platform, cookies);
          const currentUrl = page.url();
          const leftLoginPage = Boolean(currentUrl && !LOGIN_URL_RE.test(currentUrl) && currentUrl !== "about:blank");

          let domNick: string | undefined;
          if (leftLoginPage) {
            domNick = await page
              .evaluate((plat: ShoppingPlatform) => {
                if (plat === "jd") {
                  const el = document.querySelector(".nickname, #ttbar-login .link-user, .user-name");
                  const txt = el?.textContent?.trim() || "";
                  if (txt && !/请登录|你好，请登录|免费注册/.test(txt)) return txt;
                } else {
                  const el = document.querySelector(
                    ".site-nav-login-info-nick, .member-nick, [class*='nickName'], [class*='userNick']",
                  );
                  const txt = el?.textContent?.trim() || "";
                  if (txt && !/亲，请登录|请登录|免费注册/.test(txt)) return txt;
                }
                return undefined;
              }, params.platform)
              .catch(() => undefined);
          }

          if (cookieEval.authenticated || (leftLoginPage && Boolean(domNick))) {
            // Give the browser 1.2s to flush cross-domain cookies to the persistent profile on disk
            await page.waitForTimeout(1200).catch(() => undefined);
            const finalCookies = await context.cookies().catch(() => cookies);
            const finalEval = evaluatePlatformAuthCookies(params.platform, finalCookies);
            const hint = finalEval.accountHint || maskAccountName(domNick);
            const now = new Date().toISOString();
            writeSessionMeta(profileDir, {
              platform: params.platform,
              connected: true,
              accountHint: hint,
              verifiedAt: now,
              lastCheckAt: now,
            });
            return {
              ok: true,
              connected: true,
              accountHint: hint,
              message: `✓ ${platformLabel}扫码登录成功${hint ? `（账号：${hint}）` : ""}！登录态已持久化保存在本机抢购浏览器中，现在可以直接自动搜单品、实时盯加货并自动加入购物车。`,
            };
          }

          await new Promise((r) => setTimeout(r, 900));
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
            ? `${platformLabel}登录窗口已关闭，尚未检测到登录完成Cookie；准备好后可随时重新打开窗口扫码。`
            : `等待${platformLabel}扫码超时（${Math.round(maxWaitMs / 1000)} 秒），窗口已安全关闭；准备好手机 App 后可随时重新发起扫码。`,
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
 * Keyless in-browser product search: uses the persistent logged-in browser profile
 * to search JD or Taobao/Tmall directly without requiring JD Union / Taobao TBK API keys.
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
  options: ShoppingRushOptions = {},
): Promise<ShoppingSearchOutcome> {
  const fullQuery = [input.shopName, input.keyword].filter(Boolean).join(" ").trim() || input.keyword.trim();
  const searchUrl =
    input.searchUrlOverride ||
    (input.platform === "jd" ? jdSearchUrl(fullQuery) : taobaoSearchUrl(fullQuery));
  const limit = Math.max(1, Math.min(15, Math.floor(input.limit ?? 6)));
  const platformLabel = platformDisplayName(input.platform);

  const executablePath = findLocalChromiumExecutable();
  if (!executablePath || options.disableBrowser) {
    return {
      ok: false,
      status: "no_browser",
      hits: [],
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
      searchUrl,
      message: `${platformLabel}扫码登录窗口正在使用中，请先完成扫码后再执行搜索。`,
    };
  }

  return withProfileLock(profileDir, async () => {
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    try {
      if (profileDir) {
        fs.mkdirSync(profileDir, { recursive: true });
        context = await chromium.launchPersistentContext(profileDir, {
          executablePath,
          headless: true,
          viewport: { width: 1366, height: 900 },
          userAgent: DESKTOP_USER_AGENT,
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
          args: STEALTH_LAUNCH_ARGS,
        });
      } else {
        browser = await chromium.launch({ executablePath, headless: true, args: STEALTH_LAUNCH_ARGS });
        context = await browser.newContext({
          viewport: { width: 1366, height: 900 },
          userAgent: DESKTOP_USER_AGENT,
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
        });
      }
      await attachStealthAndSafetyGuards(context);

      const injectedCookies = parseCookieHeaderToPlaywrightCookies(input.platform, options.cookieHeader);
      if (injectedCookies.length > 0) {
        await context.addCookies(injectedCookies).catch(() => undefined);
      }

      const page = context.pages()[0] ?? (await context.newPage());
      await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: options.timeoutMs ?? 18_000 });
      await page.waitForTimeout(1200);

      const finalUrl = page.url();
      const pageSnap = await page.evaluate(() => ({
        title: document.title || "",
        bodySample: (document.body?.innerText || "").slice(0, 2500),
      }));

      if (
        LOGIN_URL_RE.test(finalUrl) ||
        (/请登录|扫码登录|密码登录/.test(pageSnap.bodySample) && pageSnap.bodySample.length < 900)
      ) {
        writeSessionMeta(profileDir, {
          platform: input.platform,
          connected: false,
          lastCheckAt: new Date().toISOString(),
        });
        return {
          ok: false,
          status: "needs_login",
          hits: [],
          searchUrl,
          message:
            `搜索${platformLabel}商品需要先完成一次本机抢购浏览器扫码登录（无需申请任何联盟 API Key）。` +
            `请直接调用 ${input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login"} 弹出登录窗口扫码，或在「插件 → ${platformLabel}」点击「扫码登录」。`,
        };
      }

      if (RATE_LIMIT_OR_RISK_URL_RE.test(finalUrl) || /(PC频控页|京东验证|安全验证|滑块验证|访问验证)/.test(`${pageSnap.title} ${pageSnap.bodySample}`)) {
        const cookies = await context.cookies().catch(() => [] as Cookie[]);
        const auth = evaluatePlatformAuthCookies(input.platform, cookies);
        if (!auth.authenticated) {
          writeSessionMeta(profileDir, {
            platform: input.platform,
            connected: false,
            lastCheckAt: new Date().toISOString(),
          });
          return {
            ok: false,
            status: "needs_login",
            hits: [],
            searchUrl,
            message:
              `未登录状态下访问${platformLabel}搜索页触发了平台频控拦截（${pageSnap.title || "需登录验证"}）。` +
              `请先调用 ${input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login"} 弹出窗口扫码登录你的${platformLabel}账号，登录后即可直接搜出单品链接与实时库存。`,
          };
        }
        return {
          ok: false,
          status: "rate_limited",
          hits: [],
          searchUrl,
          message: `${platformLabel}搜索页触发了临时安全验证，请稍后重试或直接从手机 App 复制商品详情链接发给我。`,
        };
      }

      const rawHits = await page.evaluate((plat: ShoppingPlatform) => {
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
          const cards = Array.from(document.querySelectorAll<HTMLElement>(".gl-item[data-sku], li[data-sku], div[data-sku]"));
          for (const card of cards) {
            const sku = (card.getAttribute("data-sku") || "").trim();
            if (!sku || !/^\d{5,18}$/.test(sku) || seen.has(sku)) continue;
            const titleEl = card.querySelector(".p-name em, .p-name a, [class*='title']");
            const title = (titleEl?.textContent || "").replace(/\s+/g, " ").trim();
            if (!title) continue;
            const priceEl = card.querySelector(".p-price i, .p-price strong, [class*='price']");
            const priceText = (priceEl?.textContent || "").replace(/[^\d.]/g, "").trim();
            const shopEl = card.querySelector(".p-shop a, .curr-shop, [class*='shop']");
            const shopName = (shopEl?.textContent || "").replace(/\s+/g, " ").trim();
            const cardText = card.innerText || "";
            const outOfStock = /(无货|售罄|已下柜|缺货)/.test(cardText);
            seen.add(sku);
            items.push({
              id: sku,
              title,
              priceText,
              shopName,
              href: `https://item.jd.com/${sku}.html`,
              outOfStock,
            });
            if (items.length >= 20) break;
          }
          // Fallback: scan direct item.jd.com anchors if JD used newer React card layout
          if (items.length === 0) {
            const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="item.jd.com/"]'));
            for (const a of anchors) {
              const m = /item\.jd\.com\/(\d{5,18})\.html/i.exec(a.href || "");
              if (!m?.[1] || seen.has(m[1])) continue;
              const card = a.closest("li, div[class*='card'], div[class*='item'], div[class*='plugin']") as HTMLElement | null;
              const title = ((a.getAttribute("title") || a.textContent || card?.innerText || "").split("\n")[0] || "")
                .replace(/\s+/g, " ")
                .trim();
              if (title.length < 3) continue;
              const cardText = card?.innerText || "";
              const priceMatch = /[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(cardText);
              const shopMatch = /([\u4e00-\u9fa5A-Za-z0-9]{2,20}(?:旗舰店|专营店|自营[\u4e00-\u9fa5]{0,8}))/.exec(cardText);
              seen.add(m[1]);
              items.push({
                id: m[1],
                title: title.slice(0, 90),
                priceText: priceMatch?.[1] || "",
                shopName: shopMatch?.[1] || "",
                href: `https://item.jd.com/${m[1]}.html`,
                outOfStock: /(无货|售罄|已下柜|缺货)/.test(cardText),
              });
              if (items.length >= 20) break;
            }
          }
        } else {
          const anchors = Array.from(
            document.querySelectorAll<HTMLAnchorElement>(
              'a[href*="detail.tmall.com/item.htm"], a[href*="item.taobao.com/item.htm"]',
            ),
          );
          for (const a of anchors) {
            const href = a.href || "";
            const idMatch = /[?&]id=(\d{5,20})/.exec(href);
            if (!idMatch?.[1] || seen.has(idMatch[1])) continue;
            const id = idMatch[1];
            const isTmall = /detail\.tmall\.com/i.test(href);
            const card = a.closest(
              "div[class*='Card'], div[class*='card'], div[class*='item'], li",
            ) as HTMLElement | null;
            const cardText = ((card ?? a).innerText || a.innerText || "").trim();
            const lines = cardText
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l.length >= 2 && !/^[¥￥]?\d+(\.\d+)?$/.test(l) && !/人付款|看过/.test(l));
            const title = (a.getAttribute("title") || lines[0] || "").replace(/\s+/g, " ").trim();
            if (title.length < 3) continue;
            const priceMatch = /[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(cardText);
            const shopMatch = /([\u4e00-\u9fa5A-Za-z0-9]{2,22}(?:旗舰店|专卖店|专营店|官方店))/.exec(cardText);
            seen.add(id);
            items.push({
              id,
              title: title.slice(0, 90),
              priceText: priceMatch?.[1] || "",
              shopName: shopMatch?.[1] || "",
              href: isTmall
                ? `https://detail.tmall.com/item.htm?id=${id}`
                : `https://item.taobao.com/item.htm?id=${id}`,
              outOfStock: /(无货|已售罄|下架|缺货)/.test(cardText),
            });
            if (items.length >= 20) break;
          }
        }
        return items;
      }, input.platform);

      const cookies = await context.cookies().catch(() => [] as Cookie[]);
      const auth = evaluatePlatformAuthCookies(input.platform, cookies);
      if (auth.authenticated && profileDir) {
        const prev = readSessionMeta(profileDir);
        writeSessionMeta(profileDir, {
          platform: input.platform,
          connected: true,
          accountHint: auth.accountHint ?? prev?.accountHint,
          verifiedAt: prev?.verifiedAt ?? new Date().toISOString(),
          lastCheckAt: new Date().toISOString(),
        });
      }

      const shopCore = (input.shopName ?? "").replace(/(?:官方|旗舰店|专营店|自营|\s)+/g, "").toLowerCase();
      const kwTokens = input.keyword
        .split(/\s+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);

      const scored = rawHits
        .map((item) => {
          const price = parsePrice(item.priceText);
          let score = 0;
          const hay = `${item.title} ${item.shopName}`.toLowerCase();
          if (input.shopName && item.shopName.includes(input.shopName)) score += 50;
          else if (shopCore && hay.includes(shopCore)) score += 35;
          for (const tok of kwTokens) {
            if (item.title.toLowerCase().includes(tok)) score += 20;
          }
          return {
            hit: {
              platform: input.platform,
              id: item.id,
              title: item.title,
              price,
              shopName: item.shopName || undefined,
              productUrl: item.href,
              inStockHint: !item.outOfStock,
            } satisfies ShoppingSearchHit,
            score,
          };
        })
        .filter(({ hit }) => {
          if (input.maxPrice && input.maxPrice > 0 && hit.price !== undefined && hit.price > input.maxPrice) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((x) => x.hit);

      if (scored.length === 0) {
        return {
          ok: true,
          status: "empty",
          hits: [],
          searchUrl,
          message: `在${platformLabel}搜索「${fullQuery}」暂未匹配到在架商品（抢购品可能尚未上架公开搜索或店铺名称不同）。官方搜索页：${searchUrl}`,
        };
      }

      return {
        ok: true,
        status: "ok",
        hits: scored,
        searchUrl,
        message: `已在${platformLabel}检索到 ${scored.length} 个候选单品：`,
      };
    } catch (error) {
      return {
        ok: false,
        status: "no_browser",
        hits: [],
        searchUrl,
        message: `${platformLabel}浏览器搜索异常（${error instanceof Error ? error.message : String(error)}），官方搜索页：${searchUrl}`,
      };
    } finally {
      await context?.close().catch(() => undefined);
      await browser?.close().catch(() => undefined);
    }
  });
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
  // 1. JSON stock/product payload support (BYO feed, storefront JSON API, or E2E storefront server)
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

  // 2. HTML storefront parsing — detect anti-bot / PC频控页 / portal home redirects FIRST!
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
    /(PC频控页|京东验证|安全验证|滑块验证|访问验证|rgv587_flag)/i.test(`${rawExtractedTitle} ${trimmed}`) &&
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
        ? "平台触发临时频控验证页（下一轮自动重试或重新扫码刷新会话）"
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
        ? jdSearchUrl(fullQuery)
        : taobaoSearchUrl(fullQuery));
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
      cartMessage: `正在等待你在弹出的${platformLabel}浏览器窗口完成扫码登录，登录完成后将自动恢复巡检。`,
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

  // 1. Lightweight HTTP probe (ideal for JSON stock endpoints, custom `fetchImpl` tests, or fast static pre-check)
  if (probeUrl && (options.fetchImpl || options.disableBrowser || !findLocalChromiumExecutable())) {
    try {
      const { response: res } = await fetchWithSafeRedirects(probeUrl, {
        providerLabel: "旗舰店库存巡检",
        fetchImpl: options.fetchImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
        timeoutMs: options.timeoutMs ?? 12_000,
        headers: {
          accept: "text/html,application/json;q=0.9,*/*;q=0.8",
          "accept-language": "zh-CN,zh;q=0.9",
          "user-agent": DESKTOP_USER_AGENT,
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
  } else if (probeUrl) {
    // Even when browser is enabled, do a fast JSON/local check if localhost/custom endpoint, or let Playwright inspect real JD/Taobao DOM!
    const isRealEcommerceHost = /(jd\.com|taobao\.com|tmall\.com)/i.test(probeUrl);
    if (!isRealEcommerceHost) {
      try {
        const { response: res } = await fetchWithSafeRedirects(probeUrl, {
          providerLabel: "旗舰店库存巡检",
          fetchImpl: options.fetchImpl,
          skipPublicUrlCheck: options.skipPublicUrlCheck,
          timeoutMs: options.timeoutMs ?? 10_000,
          headers: {
            accept: "text/html,application/json;q=0.9,*/*;q=0.8",
            "user-agent": DESKTOP_USER_AGENT,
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
          });
        }
      } catch {
        // fall through to browser
      }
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

  // If pure local/HTTP probe already confirmed out_of_stock or pre_sale on non-ecommerce mock/JSON feed, return immediately without launching Chromium!
  if (
    probeUrl &&
    !/(jd\.com|taobao\.com|tmall\.com)/i.test(probeUrl) &&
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

  // 3. Persistent Browser Real-DOM Stock Inspection & Safe Add-to-Cart Execution
  const shouldLaunchBrowser =
    Boolean(probeUrl) && !options.disableBrowser && (input.autoAddToCart ?? true);
  if (shouldLaunchBrowser) {
    const browserResult = await tryPlaywrightSafeAddToCart({
      platform: input.platform,
      productUrl: probeUrl,
      skuId: inferredSku,
      fallbackTitle: fullQuery,
      quantity,
      maxPrice: input.maxPrice,
      profileDir,
      cookieHeader: options.cookieHeader,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
      timeoutMs: options.timeoutMs ?? 20_000,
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
        inspection.stockDetail = "检测到放货并已通过本机登录会话自动加入购物车";
        if (browserResult.cartUrl) inspection.cartUrl = browserResult.cartUrl;
        return {
          inspection,
          cartStatus: "added_to_cart",
          cartMessage:
            `🎉 抢购加货命中！已将 ${quantity} 件「${inspection.title}」` +
            `${inspection.price !== undefined ? `（当前价 ¥${inspection.price}）` : ""}自动加入你的${platformLabel}购物车！` +
            `\n请立即打开${platformLabel} App 或点击购物车确认规格并完成付款（Heron 严守安全红线，绝不自动提交订单或扣款）：${inspection.cartUrl}`,
          sessionConnected: true,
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
        return {
          inspection,
          cartStatus: "rate_limited",
          cartMessage:
            `${platformLabel}商品页触发临时频控验证（${inspection.stockDetail}）。若已较久未扫码，可调用 ${input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login"} 在可见窗口刷新一次会话。`,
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
            `⚠️ 本机抢购浏览器尚未登录你的${platformLabel}账号（${inspection.stockDetail}），未登录状态下无法读取实时加货库存或自动加入你的购物车。` +
            `\n下一步：请立即调用 \`${loginTool}\` 工具（或在「插件 → ${platformLabel}」/ 当前任务页点击「🔑 扫码登录${platformLabel}」），系统将弹出可见浏览器窗口供你用手机 App 扫码一次；登录态保存在本机后即可全自动盯加货并秒加购物车。`,
          sessionConnected: false,
          neverPaidGuaranteed: true,
        };
      }
    }
  }

  // 4. Non-browser fallback ONLY when stockState was positively verified as `in_stock` (NEVER fire on `unknown` / `login_required`!)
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
        `⚠️ 访问${platformLabel}单品页需要本机登录态（${inspection.stockDetail}）。请调用 \`${loginTool}\` 或在插件/任务页点击「🔑 扫码登录${platformLabel}」完成一次手机扫码。`,
      sessionConnected: false,
      neverPaidGuaranteed: true,
    };
  }

  const loginHint = !sessionConnected
    ? `\n- 平台连接状态：本机${platformLabel}抢购浏览器**尚未扫码登录**（需先调用 \`${input.platform === "jd" ? "jd_browser_login" : "taobao_browser_login"}\` 弹出窗口扫一次码，才能自动搜出店铺单品链接并在放货瞬间自动加购）。`
    : `\n- 平台连接状态：本机${platformLabel}抢购会话已连接，可直接调用 \`${input.platform === "jd" ? "jd_search" : "taobao_search"}\` 自动检索单品链接并绑定。`;

  return {
    inspection,
    cartStatus: "watch_armed",
    cartMessage:
      `常驻抢购盯货目标：「${fullQuery}」（数量 ${quantity} 件${input.maxPrice ? `，预算 ≤ ¥${input.maxPrice}` : ""}）。` +
      loginHint +
      (probeUrl
        ? `\n- 已绑定单品页：${inspection.productUrl}`
        : `\n- 尚未绑定具体单品 productUrl（扫码登录后可自动在${platformLabel}搜出单品链接，或直接粘贴 App 分享的商品链接）。`) +
      `\n- 购物车直达：${inspection.cartUrl}`,
    sessionConnected,
    neverPaidGuaranteed: true,
  };
}

async function tryPlaywrightSafeAddToCart(params: {
  platform: ShoppingPlatform;
  productUrl: string;
  skuId?: string;
  fallbackTitle: string;
  quantity: number;
  maxPrice?: number;
  profileDir?: string;
  cookieHeader?: string;
  skipPublicUrlCheck?: boolean;
  timeoutMs: number;
}): Promise<
  | {
      status: "added_to_cart" | "out_of_stock" | "pre_sale" | "needs_login" | "rate_limited" | "over_budget";
      title?: string;
      price?: number;
      cartUrl?: string;
      detail?: string;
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

  return withProfileLock(params.profileDir, async () => {
    let browser: Browser | undefined;
    let context: BrowserContext | undefined;
    try {
      if (params.profileDir) {
        fs.mkdirSync(params.profileDir, { recursive: true });
        context = await chromium.launchPersistentContext(params.profileDir, {
          executablePath,
          headless: true,
          viewport: { width: 1366, height: 900 },
          userAgent: DESKTOP_USER_AGENT,
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
          args: STEALTH_LAUNCH_ARGS,
        });
      } else {
        browser = await chromium.launch({ executablePath, headless: true, args: STEALTH_LAUNCH_ARGS });
        context = await browser.newContext({
          viewport: { width: 1366, height: 900 },
          userAgent: DESKTOP_USER_AGENT,
          locale: "zh-CN",
          timezoneId: "Asia/Shanghai",
        });
      }
      await attachStealthAndSafetyGuards(context);

      const injectedCookies = parseCookieHeaderToPlaywrightCookies(params.platform, params.cookieHeader);
      if (injectedCookies.length > 0) {
        await context.addCookies(injectedCookies).catch(() => undefined);
      }

      const isEcommerceUrl = /(jd\.com|taobao\.com|tmall\.com)/i.test(params.productUrl);
      const preCookies = await context.cookies().catch(() => [] as Cookie[]);
      const preAuth = evaluatePlatformAuthCookies(params.platform, preCookies);

      const page: Page = context.pages()[0] ?? (await context.newPage());
      await page.goto(params.productUrl, { waitUntil: "domcontentloaded", timeout: params.timeoutMs });
      await page.waitForTimeout(isEcommerceUrl ? 1100 : 450);

      const finalUrl = page.url();
      if (LOGIN_URL_RE.test(finalUrl)) {
        writeSessionMeta(params.profileDir, {
          platform: params.platform,
          connected: false,
          lastCheckAt: new Date().toISOString(),
        });
        return { status: "needs_login", detail: "访问单品页被重定向至平台登录页", authenticated: false };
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
            document.querySelector(".p-price .price, [class*='priceText'], [class*='Price--priceText']")?.textContent?.trim() ||
            (/[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(bodyText)?.[1] ?? "");

          // JD specific stock area (#store-prompt, .itemover-tip, #InitCartUrl, #btn-notify)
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

          // Auto-select first available SKU spec on Taobao/Tmall if unselected
          if (plat === "taobao") {
            const specGroups = Array.from(
              document.querySelectorAll(
                '.J_TSaleProp, [class*="skuItemWrapper"], [class*="skuItem"], [class*="valueItem"]',
              ),
            );
            if (specGroups.length > 0) {
              const hasSelected = document.querySelector(
                '.J_TSaleProp li.tb-selected, [class*="skuItem"][class*="isSelected"], [class*="valueItem"][class*="isSelected"]',
              );
              if (!hasSelected) {
                const firstAvail = document.querySelector<HTMLElement>(
                  '.J_TSaleProp li:not(.tb-out-of-stock) a, [class*="skuItem"]:not([class*="disabled"]):not([class*="isDisabled"]):not([aria-disabled="true"]), [class*="valueItem"]:not([class*="disabled"]):not([class*="isDisabled"]):not([aria-disabled="true"])',
                );
                firstAvail?.click();
              }
            }
          }

          // Set quantity input if present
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

      // Detect PC频控页 / anti-bot / portal redirect!
      if (
        RATE_LIMIT_OR_RISK_URL_RE.test(finalUrl) ||
        BOGUS_PRODUCT_TITLE_RE.test(pageInfo.docTitle) ||
        BOGUS_PRODUCT_TITLE_RE.test(pageInfo.title)
      ) {
        if (!preAuth.authenticated && isEcommerceUrl) {
          writeSessionMeta(params.profileDir, {
            platform: params.platform,
            connected: false,
            lastCheckAt: new Date().toISOString(),
          });
          return {
            status: "needs_login",
            detail: `未登录触发${platformDisplayName(params.platform)}频控拦截页（${pageInfo.docTitle || "需扫码登录"}）`,
            authenticated: false,
          };
        }
        return {
          status: "rate_limited",
          detail: `${platformDisplayName(params.platform)}返回临时频控页（${pageInfo.docTitle || "安全验证"}）`,
          authenticated: preAuth.authenticated,
        };
      }

      if (preAuth.authenticated && params.profileDir) {
        const prev = readSessionMeta(params.profileDir);
        writeSessionMeta(params.profileDir, {
          platform: params.platform,
          connected: true,
          accountHint: preAuth.accountHint ?? prev?.accountHint,
          verifiedAt: prev?.verifiedAt ?? new Date().toISOString(),
          lastCheckAt: new Date().toISOString(),
        });
      }

      const cleanTitle = pageInfo.title
        .replace(/[-_|]\s*(淘宝网|天猫Tmall\.com|天猫|京东).*$/i, "")
        .trim();
      const parsedPrice = parsePrice(pageInfo.priceText);

      // Check explicit JD / Taobao out-of-stock signals BEFORE trying to click!
      if (params.platform === "jd") {
        if (pageInfo.jdItemOver || /(该商品已下柜|商品已下架|此商品暂时售完)/.test(pageInfo.bodyText)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: "商品当前已下柜/下架，持续监测重新上架中",
            authenticated: preAuth.authenticated,
          };
        }
        if (pageInfo.jdNotifyOnly || /(无货|配货中|暂停销售|缺货)/.test(pageInfo.jdStorePrompt)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: `京东实时库存显示「${pageInfo.jdStorePrompt || "暂时无货（仅到货通知）"}」`,
            authenticated: preAuth.authenticated,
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
          authenticated: preAuth.authenticated,
        };
      }

      // On real JD/Taobao ecommerce hosts, actually adding to the user's cart REQUIRES an authenticated session!
      if (isEcommerceUrl && !preAuth.authenticated) {
        return {
          status: "needs_login",
          title: cleanTitle,
          price: parsedPrice,
          detail: `已读取商品页，但本机抢购浏览器尚未扫码登录${platformDisplayName(params.platform)}账号，无法把商品加入你的购物车`,
          authenticated: false,
        };
      }

      if (params.maxPrice && params.maxPrice > 0 && parsedPrice !== undefined && parsedPrice > params.maxPrice) {
        return {
          status: "over_budget",
          title: cleanTitle,
          price: parsedPrice,
          detail: `当前售价 ¥${parsedPrice} 高于上限 ¥${params.maxPrice}`,
          authenticated: preAuth.authenticated,
        };
      }

      // Locate safe Add-to-Cart button while strictly rejecting any Buy-Now / Pay button!
      const clicked = await page.evaluate(
        ({ safePattern, forbiddenPattern }) => {
          const safeRe = new RegExp(safePattern, "i");
          const forbidRe = new RegExp(forbiddenPattern, "i");
          const candidates = Array.from(
            document.querySelectorAll<HTMLElement>(
              'button, a, [role="button"], #J_LinkBasket, #InitCartUrl, [data-action="addCart"], [data-testid="add-to-cart"], [class*="addCart"], [class*="leftBtn"]',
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
            if (!label) continue;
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
              // Remove target="_blank" so JD gate.action navigates in the same tab for reliable verification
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
            authenticated: preAuth.authenticated,
          };
        }
        if (clicked.reason === "disabled" || /(无货|售罄|缺货|已下架|已下柜)/i.test(pageInfo.bodyText)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: "加购按钮不可用（当前无货/未放货）",
            authenticated: preAuth.authenticated,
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

      // Wait for post-click navigation or toast confirmation
      await page.waitForTimeout(isEcommerceUrl ? 1500 : 550);
      let afterUrl = page.url();

      // On real JD, if clicking #InitCartUrl didn't yet navigate to addToCart/cart.jd.com and we have skuId, follow gate.action in the logged-in session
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
        await page.waitForTimeout(900);
        afterUrl = page.url();
      }

      if (LOGIN_URL_RE.test(afterUrl)) {
        writeSessionMeta(params.profileDir, {
          platform: params.platform,
          connected: false,
          lastCheckAt: new Date().toISOString(),
        });
        return {
          status: "needs_login",
          title: cleanTitle,
          price: parsedPrice,
          detail: "点击加入购物车后平台要求重新扫码登录",
          authenticated: false,
        };
      }

      const postClick = await page.evaluate(() => {
        const body = document.body?.innerText || "";
        const link = document.querySelector<HTMLAnchorElement>('a[href*="cart"], [data-testid="cart-link"]');
        const hasLoginDialog = Boolean(
          document.querySelector('iframe[src*="login"], iframe[src*="passport"], .login-dialog, .sufei-dialog'),
        );
        return {
          bodySample: body.slice(0, 4000),
          cartHref: link?.href || "",
          hasLoginDialog,
        };
      });

      if (isEcommerceUrl) {
        if (postClick.hasLoginDialog && !/(成功加入购物车|已加入购物车|addToCart)/i.test(`${afterUrl} ${postClick.bodySample}`)) {
          writeSessionMeta(params.profileDir, {
            platform: params.platform,
            connected: false,
            lastCheckAt: new Date().toISOString(),
          });
          return {
            status: "needs_login",
            title: cleanTitle,
            price: parsedPrice,
            detail: "触发平台加购登录弹窗，需先完成扫码登录",
            authenticated: false,
          };
        }
        if (/(商品无货|抱歉.*无货|库存不足|加购失败|已售罄)/.test(postClick.bodySample)) {
          return {
            status: "out_of_stock",
            title: cleanTitle,
            price: parsedPrice,
            detail: "尝试加购时平台返回库存已空（瞬间秒空），继续高频盯守下一波放货",
            authenticated: preAuth.authenticated,
          };
        }
      }

      return {
        status: "added_to_cart",
        title: cleanTitle,
        price: parsedPrice,
        cartUrl: postClick.cartHref || undefined,
        authenticated: true,
      };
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
 * - `added_to_cart`: uses a 10-minute restock window bucket so if the product sells out and restocks
 *   again later the same day, Heron catches and alerts on subsequent restock waves too!
 * - `needs_login_handoff`: at most once per day per source so expired cookies alert the user without spamming.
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
  if (cartStatus === "needs_login_handoff") {
    return `${params.platform}-rush:login:${params.sourceId}:${day}`;
  }
  return `${params.platform}-rush:armed:${params.sourceId}:${day}`;
}
