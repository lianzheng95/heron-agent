/**
 * Always-On Flash-Sale / Restock Watcher & Safe Add-to-Cart Engine (`shopping-rush.ts`).
 *
 * Security & User-Consent Invariant:
 * - Heron NEVER submits orders, NEVER triggers checkout, and NEVER executes payment.
 * - Fulfillment stops strictly at **Add-to-Cart (`加入购物车`)** (or 1-click official
 *   Add-to-Cart gate URL when browser login is absent) followed by an immediate
 *   notification prompting the user to review and complete payment themselves.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Browser, BrowserContext } from "playwright-core";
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

export type StockState = "in_stock" | "out_of_stock" | "pre_sale" | "login_required" | "unknown";

export type CartActionStatus =
  | "added_to_cart"
  | "cart_gate_ready"
  | "needs_login_handoff"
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
  neverPaidGuaranteed: true;
}

export interface ShoppingRushOptions {
  fetchImpl?: typeof fetch;
  skipPublicUrlCheck?: boolean;
  /** Optional browser profile directory for persistent logged-in add-to-cart automation. */
  browserProfileDir?: string;
  /** Disable headless browser launch (e.g. pure HTTP unit tests) while still allowing HTTP/Gate check. */
  disableBrowser?: boolean;
  timeoutMs?: number;
  now?: Date;
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
].filter((p): p is string => Boolean(p));

/** Hosts where payment, order submission, or cashier actions live — STRICTLY BLOCKED. */
const BLOCKED_CHECKOUT_HOST_RE =
  /(^|\.)(alipay\.com|tenpay\.com|chinapay\.com|95516\.com|pay\.jd\.com|cashier\.|buy\.taobao\.com|buy\.tmall\.com)$/i;
const BLOCKED_CHECKOUT_PATH_RE =
  /\/(cashier|pay|checkout|order\/confirm|buy_now|submit_order|shopping\/order)/i;

/** Button text that MUST NEVER be clicked by cart automation. */
export const FORBIDDEN_PAYMENT_BUTTON_RE =
  /(立即购买|立抢|马上抢并支付|提交订单|确认订单|立即支付|确认付款|免密支付|先用后付|一键付|buy\s*now|place\s*order|checkout|pay\s*now)/i;

/** Safe Add-to-Cart button patterns. */
const SAFE_ADD_CART_BUTTON_RE = /^(加入购物车|加购物车|放入购物车|加入购物袋|Add\s*to\s*Cart)$/i;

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
    const u = new URL(rawUrl);
    if (platform === "jd") {
      const m = /\/(\d{5,16})\.html/i.exec(u.pathname);
      if (m) return m[1];
      const pid = u.searchParams.get("sku") || u.searchParams.get("pid") || u.searchParams.get("wareId");
      if (pid && /^\d{5,16}$/.test(pid)) return pid;
    } else {
      const id = u.searchParams.get("id") || u.searchParams.get("itemId");
      if (id && /^\d{5,18}$/.test(id)) return id;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

export function assertNotCheckoutOrPaymentUrl(rawUrl: string): void {
  const u = new URL(rawUrl);
  if (BLOCKED_CHECKOUT_HOST_RE.test(u.hostname) || BLOCKED_CHECKOUT_PATH_RE.test(u.pathname)) {
    throw new Error(`安全护栏拦截：禁止访问下单结算或支付收银台地址（${u.hostname}${u.pathname}），仅允许商品详情与加入购物车。`);
  }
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
  },
): ShoppingInspection {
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
        productUrl: str(data.url) || meta.productUrl,
        cartUrl: str(data.cartUrl) || cartUrl,
        cartGateUrl:
          str(data.addToCartUrl) ||
          (meta.platform === "jd" && skuId ? jdAddToCartGateUrl(skuId, 1) : cartGateUrl),
      };
    } catch {
      // fall through to HTML parsing
    }
  }

  // 2. HTML storefront parsing
  if (/(扫码登录|密码登录|请先登录|安全验证|滑块验证|rgv587_flag|passport\.jd\.com|login\.taobao\.com)/i.test(trimmed) && trimmed.length < 25_000 && !/加入购物车/.test(trimmed)) {
    return {
      platform: meta.platform,
      title: meta.fallbackTitle,
      shopName: meta.shopName,
      skuId: meta.skuId,
      stockState: "login_required",
      stockDetail: "电商平台要求登录态校验后查看实时库存",
      productUrl: meta.productUrl,
      cartUrl,
      cartGateUrl,
    };
  }

  const titleMatch =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(trimmed) ??
    /<h1[^>]*>([\s\S]{1,140}?)<\/h1>/i.exec(trimmed) ??
    /<title[^>]*>([\s\S]{1,140}?)<\/title>/i.exec(trimmed);
  const cleanTitle = titleMatch
    ? titleMatch[1]!.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").replace(/[-_|]\s*(淘宝网|天猫Tmall|京东).*$/i, "").trim()
    : meta.fallbackTitle;

  let price: number | undefined;
  const jsonLdPrice = /"price"\s*:\s*"?(\d+(?:\.\d{1,2})?)"?/i.exec(trimmed);
  const dataPrice = /data-price=["'](\d+(?:\.\d{1,2})?)["']/i.exec(trimmed);
  const symbolPrice = /[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(trimmed);
  price = parsePrice(jsonLdPrice?.[1] ?? dataPrice?.[1] ?? symbolPrice?.[1]);

  const outOfStockHit =
    /(schema\.org\/OutOfStock|已售罄|暂时无货|商品已下架|无货|缺货登记|售罄|sold\s*out|out\s*of\s*stock)/i.test(trimmed) &&
    !/data-stock=["']in_stock["']/i.test(trimmed);
  const preSaleHit = /(即将开抢|预约抢购|定时上架|距开抢)/i.test(trimmed);
  const inStockHit =
    /data-stock=["']in_stock["']/i.test(trimmed) ||
    /(schema\.org\/InStock|加入购物车|放入购物车|现货|有货)/i.test(trimmed);

  let stockState: StockState = "unknown";
  let stockDetail = "未识别到明确库存标签";
  if (outOfStockHit && !/data-stock=["']in_stock["']/i.test(trimmed)) {
    stockState = "out_of_stock";
    stockDetail = "页面显示无货 / 已售罄";
  } else if (preSaleHit && !inStockHit) {
    stockState = "pre_sale";
    stockDetail = "页面处于预约 / 待开抢状态";
  } else if (inStockHit) {
    stockState = "in_stock";
    stockDetail = "检测到现货 /「加入购物车」可用";
  }

  return {
    platform: meta.platform,
    title: cleanTitle || meta.fallbackTitle,
    shopName: meta.shopName,
    skuId: meta.skuId,
    price,
    stockState,
    stockDetail,
    productUrl: meta.productUrl,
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
  const inferredSku = input.skuId || (input.productUrl ? extractProductIdFromUrl(input.platform, input.productUrl) : undefined);

  const defaultProductUrl =
    input.productUrl ||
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

  // Validate URL safety when a direct productUrl is configured
  if (input.productUrl) {
    assertNotCheckoutOrPaymentUrl(input.productUrl);
    if (!options.skipPublicUrlCheck) {
      await assertPublicUrl(input.productUrl);
    }
  }

  let inspection: ShoppingInspection = {
    platform: input.platform,
    title: fullQuery,
    shopName: input.shopName,
    skuId: inferredSku,
    stockState: "unknown",
    stockDetail: "已绑定官方旗舰店检索入口",
    productUrl: defaultProductUrl,
    cartUrl,
    cartGateUrl,
  };

  // 1. Live HTTP product page / stock feed probe when productUrl or skuId item page is known
  const probeUrl = input.productUrl || (inferredSku ? defaultProductUrl : "");
  if (probeUrl) {
    try {
      const { response: res } = await fetchWithSafeRedirects(probeUrl, {
        providerLabel: "旗舰店库存巡检",
        fetchImpl: options.fetchImpl,
        skipPublicUrlCheck: options.skipPublicUrlCheck,
        timeoutMs: options.timeoutMs ?? 12_000,
        headers: {
          accept: "text/html,application/json;q=0.9,*/*;q=0.8",
          "accept-language": "zh-CN,zh;q=0.9",
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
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
      // Fall back gracefully to browser or cart-gate handoff
    }
  }

  // 2. Budget ceiling guardrail
  if (
    input.maxPrice &&
    input.maxPrice > 0 &&
    inspection.price !== undefined &&
    inspection.price > input.maxPrice
  ) {
    return {
      inspection,
      cartStatus: "over_budget",
      cartMessage: `检测到商品当前价格 ¥${inspection.price} 高于设定的预算上限 ¥${input.maxPrice}，已暂停加购并继续盯价。`,
      neverPaidGuaranteed: true,
    };
  }

  if (inspection.stockState === "out_of_stock" || inspection.stockState === "pre_sale") {
    return {
      inspection,
      cartStatus: "out_of_stock",
      cartMessage: `${inspection.stockDetail}，Heron 将继续高频轮询蹲守，一旦放货立即自动加购并提醒你付款。`,
      neverPaidGuaranteed: true,
    };
  }

  // 3. Browser-driven safe Add-to-Cart when productUrl is provided and autoAddToCart is enabled
  if (
    input.autoAddToCart !== false &&
    input.productUrl &&
    !options.disableBrowser
  ) {
    const browserResult = await tryPlaywrightSafeAddToCart({
      platform: input.platform,
      productUrl: input.productUrl,
      quantity,
      maxPrice: input.maxPrice,
      profileDir: options.browserProfileDir,
      skipPublicUrlCheck: options.skipPublicUrlCheck,
      timeoutMs: options.timeoutMs ?? 14_000,
    });
    if (browserResult) {
      if (browserResult.price !== undefined) inspection.price = browserResult.price;
      if (browserResult.title) inspection.title = browserResult.title;
      if (browserResult.cartUrl) inspection.cartUrl = browserResult.cartUrl;
      if (browserResult.status === "added_to_cart") {
        inspection.stockState = "in_stock";
        inspection.stockDetail = "已放货并成功加入购物车";
        return {
          inspection,
          cartStatus: "added_to_cart",
          cartMessage:
            `✅ 已为你将「${inspection.title}」（数量：${quantity}${inspection.price !== undefined ? `，单价 ¥${inspection.price}` : ""}）加入购物车！` +
            `Heron 严格遵守安全边界未提交订单、未执行任何支付，请立即打开购物车确认规格并完成付款：${inspection.cartUrl}`,
          neverPaidGuaranteed: true,
        };
      }
      if (browserResult.status === "out_of_stock") {
        inspection.stockState = "out_of_stock";
        inspection.stockDetail = browserResult.detail || "页面实时检测仍处于无货状态";
        return {
          inspection,
          cartStatus: "out_of_stock",
          cartMessage: `${inspection.stockDetail}，继续常驻蹲守中。`,
          neverPaidGuaranteed: true,
        };
      }
      if (browserResult.status === "needs_login") {
        inspection.stockState = inspection.stockState === "in_stock" ? "in_stock" : "login_required";
        return {
          inspection,
          cartStatus: "needs_login_handoff",
          cartMessage:
            `检测到「${inspection.title}」可访问，但本地抢购浏览器会话尚未登录${input.platform === "jd" ? "京东" : "淘宝/天猫"}账号。` +
            (inspection.cartGateUrl
              ? `\n已生成官方一键加购直达链接（点击即自动加购 ${quantity} 件，本人确认付款）：${inspection.cartGateUrl}`
              : `\n请点击官方商品页一键加购并确认付款：${inspection.productUrl}\n购物车直达：${inspection.cartUrl}`),
          neverPaidGuaranteed: true,
        };
      }
    }
  }

  // 4. JD Official 1-click Cart Gate or Flagship Handoff when in stock / SKU known
  if (inspection.cartGateUrl && (inspection.stockState === "in_stock" || Boolean(inferredSku))) {
    return {
      inspection,
      cartStatus: "cart_gate_ready",
      cartMessage:
        `🔔 检测到「${inspection.title}」${inspection.price !== undefined ? `（当前价 ¥${inspection.price}）` : ""}加购通道就绪！` +
        `\n一键加入京东购物车（${quantity} 件，不自动扣款）：${inspection.cartGateUrl}` +
        `\n京东购物车结算页：${inspection.cartUrl}`,
      neverPaidGuaranteed: true,
    };
  }

  if (inspection.stockState === "in_stock") {
    return {
      inspection,
      cartStatus: "cart_gate_ready",
      cartMessage:
        `🔔 检测到「${inspection.title}」现货信号${inspection.price !== undefined ? `（¥${inspection.price}）` : ""}！` +
        `\n请立即打开商品页加入购物车并完成付款（Heron 绝不代客支付）：${inspection.productUrl}` +
        `\n购物车直达：${inspection.cartUrl}`,
      neverPaidGuaranteed: true,
    };
  }

  return {
    inspection,
    cartStatus: "watch_armed",
    cartMessage:
      `常驻抢购盯货已就绪：「${fullQuery}」（目标数量 ${quantity} 件${input.maxPrice ? `，预算上限 ¥${input.maxPrice}` : ""}）。` +
      `\n- 官方店铺/商品直达：${inspection.productUrl}` +
      `\n- 购物车直达：${inspection.cartUrl}` +
      (input.productUrl
        ? `\n当前页面未返回明确放货信号，系统将持续自动巡检，一旦上架立即加购并提醒你付款。`
        : `\n提示：若补充具体商品详情页链接（productUrl）或京东 SKU ID，Heron 可精确监测该单品实时库存并在放货瞬间自动执行「加入购物车 + 桌面弹窗提醒付款」。`),
    neverPaidGuaranteed: true,
  };
}

async function tryPlaywrightSafeAddToCart(params: {
  platform: ShoppingPlatform;
  productUrl: string;
  quantity: number;
  maxPrice?: number;
  profileDir?: string;
  skipPublicUrlCheck?: boolean;
  timeoutMs: number;
}): Promise<
  | {
      status: "added_to_cart" | "out_of_stock" | "needs_login" | "skipped";
      title?: string;
      price?: number;
      cartUrl?: string;
      detail?: string;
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

  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  try {
    if (params.profileDir) {
      fs.mkdirSync(params.profileDir, { recursive: true });
      context = await chromium.launchPersistentContext(params.profileDir, {
        executablePath,
        headless: true,
        viewport: { width: 1280, height: 840 },
      });
    } else {
      browser = await chromium.launch({ executablePath, headless: true });
      context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    }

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

    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(params.productUrl, { waitUntil: "domcontentloaded", timeout: params.timeoutMs });
    await page.waitForTimeout(450);

    const finalUrl = page.url();
    if (/(login\.taobao\.com|login\.tmall\.com|passport\.jd\.com|plogin\.m\.jd\.com)/i.test(finalUrl)) {
      return { status: "needs_login", detail: "重定向至平台登录页" };
    }

    const pageInfo = await page.evaluate((qty: number) => {
      const title =
        document.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() ||
        document.querySelector("h1")?.textContent?.trim() ||
        document.title.trim();
      const bodyText = document.body?.innerText || "";
      const priceText =
        document.querySelector("[data-price]")?.getAttribute("data-price") ||
        (/[¥￥]\s*(\d+(?:\.\d{1,2})?)/.exec(bodyText)?.[1] ?? "");

      // Set quantity input if present
      const qtyInput = document.querySelector<HTMLInputElement>(
        'input[name="quantity"], input#buy-num, input[data-testid="qty-input"], input.tb-text',
      );
      if (qtyInput && qty > 1) {
        qtyInput.value = String(qty);
        qtyInput.dispatchEvent(new Event("input", { bubbles: true }));
        qtyInput.dispatchEvent(new Event("change", { bubbles: true }));
      }

      return { title, bodyText: bodyText.slice(0, 6000), priceText };
    }, params.quantity);

    const parsedPrice = parsePrice(pageInfo.priceText);
    if (params.maxPrice && params.maxPrice > 0 && parsedPrice !== undefined && parsedPrice > params.maxPrice) {
      return { status: "skipped", title: pageInfo.title, price: parsedPrice, detail: "超出预算上限" };
    }

    // Locate safe Add-to-Cart button while strictly rejecting any Buy-Now / Pay button!
    const clicked = await page.evaluate(
      ({ safePattern, forbiddenPattern }) => {
        const safeRe = new RegExp(safePattern, "i");
        const forbidRe = new RegExp(forbiddenPattern, "i");
        const candidates = Array.from(
          document.querySelectorAll<HTMLElement>(
            'button, a, [role="button"], #J_LinkBasket, #InitCartUrl, [data-action="addCart"], [data-testid="add-to-cart"]',
          ),
        );
        for (const el of candidates) {
          const label = (el.innerText || el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "")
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
            if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true" || el.classList.contains("disabled")) {
              return { ok: false, reason: "disabled" };
            }
            el.click();
            return { ok: true, label };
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
      if (clicked.reason === "disabled" || /(已售罄|暂时无货|无货|售罄|缺货)/i.test(pageInfo.bodyText)) {
        return { status: "out_of_stock", title: pageInfo.title, price: parsedPrice, detail: "加购按钮不可用（当前无货/未开抢）" };
      }
      if (/(登录|扫码)/i.test(pageInfo.bodyText)) {
        return { status: "needs_login", title: pageInfo.title, price: parsedPrice };
      }
      return undefined;
    }

    await page.waitForTimeout(550);
    const afterUrl = page.url();
    if (/(login\.taobao\.com|login\.tmall\.com|passport\.jd\.com)/i.test(afterUrl)) {
      return { status: "needs_login", title: pageInfo.title, price: parsedPrice };
    }

    const cartLinkFromDom = await page.evaluate(() => {
      const link = document.querySelector<HTMLAnchorElement>('a[href*="cart"], [data-testid="cart-link"]');
      return link?.href || "";
    });

    return {
      status: "added_to_cart",
      title: pageInfo.title,
      price: parsedPrice,
      cartUrl: cartLinkFromDom || undefined,
    };
  } catch {
    return undefined;
  } finally {
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }
}

/** Build deduplicated `externalId` for always-on rush polling so only real stock transitions or active flash windows fire. */
export function buildRushExternalId(params: {
  platform: ShoppingPlatform;
  sourceId: string;
  keyword: string;
  result: ShoppingRushResult;
  now?: Date;
}): string {
  const day = shanghaiDay(params.now);
  const { cartStatus, inspection } = params.result;
  if (cartStatus === "added_to_cart" || cartStatus === "cart_gate_ready" || cartStatus === "needs_login_handoff") {
    const priceTag = inspection.price !== undefined ? String(inspection.price) : "na";
    const digest = crypto
      .createHash("sha256")
      .update(`${params.platform}:${params.sourceId}:${params.keyword}:${cartStatus}:${priceTag}`)
      .digest("hex")
      .slice(0, 10);
    return `${params.platform}-rush:hit:${day}:${digest}`;
  }
  // Initial arming notification once per source so user sees immediate confirmation when task starts
  return `${params.platform}-rush:armed:${params.sourceId}:${day}`;
}

export function resolveShoppingBrowserProfileDir(userDir?: string): string | undefined {
  if (!userDir) return undefined;
  return path.join(userDir, ".heron", "shopping-browser");
}
