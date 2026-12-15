/**
 * 京东商品搜索、常驻抢购盯加货、本机扫码连接与安全自动加购订阅 (`jd.ts`).
 *
 * Supports three modes:
 * 1. `rush` (Always-On 抢购盯加货 + 自动加购并提醒付款): polls stock & restocks every 30s,
 *    auto-discovers flagship product URL via logged-in browser session when needed,
 *    silently watches while out-of-stock (`无货 / 预约`), automatically adds to cart on
 *    restock (`加入购物车`), NEVER submits orders or pays, and immediately alerts the user.
 * 2. `api` (京东联盟开放平台): optional signed `jd.union.open.goods.query` price watch.
 * 3. `handoff` (免凭据每日比价提醒): scheduled daily official search/cart handoff.
 */
import type { Store } from "../../store.js";
import { assertPublicUrlSyntax } from "../../net.js";
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  buildSourceItem,
  clampInt,
  isWithinClockWindow,
  jdCartUrl,
  jdItemUrl,
  jdSearchUrl,
  money,
  parseClock,
  parsePrice,
  searchJdUnion,
  shanghaiDay,
  str,
  toolFail,
  toolOk,
  type JdCredentials,
  type LifeProduct,
} from "./life/kit.js";
import {
  assertNotCheckoutOrPaymentUrl,
  buildRushExternalId,
  evaluateProductCandidate,
  extractProductIdFromUrl,
  getShoppingSessionStatus,
  inspectAndRushAddToCart,
  jdAddToCartGateUrl,
  openShoppingPlatformLogin,
  resolveShoppingBrowserProfileDir,
  sanitizeShoppingProductUrl,
  searchShoppingProducts,
  type ShoppingRushOptions,
} from "./life/shopping-rush.js";

function credentialsOf(config: Record<string, unknown>): JdCredentials | undefined {
  const appKey = str(config.appKey);
  const appSecret = str(config.appSecret);
  if (!appKey || !appSecret) return undefined;
  return {
    appKey,
    appSecret,
    unionId: str(config.unionId) || undefined,
    apiBase: str(config.apiBase) || undefined,
  };
}

function productsToItems(products: LifeProduct[], source: Source): ReturnType<typeof buildSourceItem>[] {
  const maxPrice = parsePrice(source.config.maxPrice);
  const minPrice = parsePrice(source.config.minPrice);
  return products
    .filter((product) => {
      if (product.price === undefined) return false;
      if (minPrice !== undefined && product.price < minPrice) return false;
      if (maxPrice !== undefined && maxPrice > 0 && product.price > maxPrice) return false;
      return true;
    })
    .slice(0, 8)
    .map((product) =>
      buildSourceItem({
        externalId: `jd:${product.id}:${product.price}:${product.coupon ?? 0}`,
        title: `[京东降价] ${product.title} ${money(product.price)}${product.coupon ? `（券 ¥${product.coupon}）` : ""}`,
        url: product.url,
        abstract: [
          `价格：${money(product.price)}${product.originalPrice ? `（原价 ${money(product.originalPrice)}）` : ""}`,
          product.coupon ? `优惠券：¥${product.coupon}` : "",
          product.shop ? `店铺：${product.shop}` : "",
          product.id ? `一键加入京东购物车：${jdAddToCartGateUrl(product.id, 1)}` : "",
          `订阅条件：${str(source.config.keyword)}${maxPrice ? ` · 预算 ≤ ¥${maxPrice}` : ""}`,
          "",
          "价格来自京东联盟开放平台，可能随优惠券/会员价变化；下单前请以京东商品页为准。Heron 不会自动下单或扣款。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: new Date().toISOString(),
      }),
    );
}

function keywordsCompatible(sourceKeyword: string, callKeyword: string): boolean {
  const a = sourceKeyword.trim().toLowerCase().replace(/\s+/g, "");
  const b = callKeyword.trim().toLowerCase().replace(/\s+/g, "");
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function autoBindJdRushSource(
  store: Store | undefined,
  params: {
    sourceId?: string;
    isBackgroundSourcePoll?: boolean;
    keyword: string;
    shopName?: string;
    productUrl?: string;
    skuId?: string;
    stockState?: string;
    cartStatus?: string;
    title?: string;
    price?: number;
    detail?: string;
    sessionConnected?: boolean;
  },
): void {
  if (!store) return;
  const sources = store.listSources().filter((s) => s.type === "jd" && str(s.config.mode) === "rush");
  if (!sources.length) return;
  // STRICT ISOLATION: Never fall back to `sources[0]` when testing or buying an unrelated product!
  const target = params.isBackgroundSourcePoll
    ? sources.find((s) => s.id === params.sourceId)
    : params.sourceId
      ? sources.find((s) => s.id === params.sourceId && keywordsCompatible(str(s.config.keyword), params.keyword))
      : sources.find(
          (s) =>
            str(s.config.keyword).trim().toLowerCase() === params.keyword.trim().toLowerCase() &&
            (!params.shopName ||
              !str(s.config.shopName) ||
              str(s.config.shopName).trim().toLowerCase() === params.shopName.trim().toLowerCase()),
        );
  if (!target) return;

  const cleanUrl = params.productUrl ? sanitizeShoppingProductUrl("jd", params.productUrl) : undefined;
  const sku = params.skuId || (cleanUrl ? extractProductIdFromUrl("jd", cleanUrl) : undefined);
  const nextCount = (Number(target.config.rushCheckCount) || 0) + 1;
  const isRateLimited = params.stockState === "rate_limited";
  const consecutiveRateLimits = isRateLimited ? (Number(target.config.consecutiveRateLimits) || 0) + 1 : 0;
  const rateLimitCooldownMs = isRateLimited
    ? Math.min(20 * 60_000, 3 * 60_000 * Math.pow(2, Math.min(consecutiveRateLimits - 1, 4)))
    : 0;

  const patchConfig: Record<string, unknown> = {
    ...(cleanUrl && /^https?:\/\/item\.jd\.com\//i.test(cleanUrl) ? { productUrl: cleanUrl } : {}),
    ...(sku ? { skuId: sku } : {}),
    rushCheckCount: nextCount,
    lastRushCheckAt: new Date().toISOString(),
    ...(params.stockState
      ? {
          lastRushStockState: params.stockState,
          consecutiveRateLimits,
          rateLimitCooldownMs,
        }
      : {}),
    ...(params.cartStatus ? { lastRushCartStatus: params.cartStatus } : {}),
    ...(params.title ? { lastRushTitle: params.title } : {}),
    ...(params.price !== undefined ? { lastRushPrice: params.price } : {}),
    ...(params.detail ? { lastRushDetail: params.detail } : {}),
    ...(params.sessionConnected !== undefined ? { rushSessionConnected: params.sessionConnected } : {}),
    ...(params.sessionConnected ? { rushEverConnected: true } : {}),
  };
  store.updateSource(target.id, { config: patchConfig, resetHealth: false });
}

export async function fetchJdSource(
  source: Source,
  config: Record<string, unknown>,
  userDir?: string,
  rushOptions: ShoppingRushOptions = {},
  store?: Store,
): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword);
  if (!keyword) throw new Error("京东订阅缺少搜索关键词。");
  const mode = str(source.config.mode) || "handoff";
  const credentials = credentialsOf(config);
  const cookieHeader = rushOptions.cookieHeader ?? (str(config.cookieHeader) || undefined);

  if (mode === "api") {
    if (!credentials) throw new Error("京东 API 模式需要先在插件设置里填写 appKey / appSecret。");
    const products = await searchJdUnion(
      {
        keyword,
        minPrice: parsePrice(source.config.minPrice),
        maxPrice: parsePrice(source.config.maxPrice),
        pageSize: clampInt(source.config.pageSize, 10, 1, 50),
      },
      credentials,
    );
    return productsToItems(products, source);
  }

  if (mode === "rush") {
    const shopName = str(source.config.shopName) || undefined;
    const rawUrl = str(source.config.productUrl || source.config.url) || undefined;
    let productUrl = rawUrl ? sanitizeShoppingProductUrl("jd", rawUrl) : undefined;
    let skuId = str(source.config.skuId) || (productUrl ? extractProductIdFromUrl("jd", productUrl) : undefined);
    const quantity = clampInt(source.config.quantity, 1, 1, 20);
    const maxPrice = parsePrice(source.config.maxPrice);
    const autoAddToCart = source.config.autoAddToCart !== false;
    const profileDir = rushOptions.browserProfileDir ?? resolveShoppingBrowserProfileDir(userDir, "jd");

    // Auto-discover flagship single-item URL via logged-in persistent browser when user hasn't pasted a link yet
    if (!productUrl && !skuId) {
      const sess = getShoppingSessionStatus(userDir, "jd", cookieHeader);
      if (sess.connected && !rushOptions.disableBrowser) {
        const searched = await searchShoppingProducts(
          { platform: "jd", keyword, shopName, maxPrice, limit: 6 },
          {
            browserProfileDir: profileDir,
            cookieHeader,
            skipPublicUrlCheck: rushOptions.skipPublicUrlCheck,
            headlessOverride: rushOptions.headlessOverride,
          },
        );
        if (searched.status === "rate_limited") {
          autoBindJdRushSource(store, {
            sourceId: source.id,
            isBackgroundSourcePoll: true,
            keyword,
            shopName,
            stockState: "rate_limited",
            cartStatus: "rate_limited",
            detail: searched.message,
            sessionConnected: true,
          });
          return [];
        }
        if (searched.ok && searched.exactHits.length > 0) {
          const top = searched.exactHits[0]!;
          productUrl = top.productUrl;
          skuId = top.id;
        } else if (searched.ok && searched.exactHits.length === 0) {
          // Product is currently delisted/out-of-stock in official store search — record clean check without binding wrong store!
          autoBindJdRushSource(store, {
            sourceId: source.id,
            isBackgroundSourcePoll: true,
            keyword,
            shopName,
            stockState: "out_of_stock",
            cartStatus: "out_of_stock",
            detail: shopName
              ? `已在京东检索「${shopName} ${keyword}」，官方店铺当前暂未上架该单品（无货未开放搜索），持续蹲守上架中`
              : `已在京东检索「${keyword}」，暂未匹配到完全一致的在架型号，持续蹲守上架中`,
            sessionConnected: true,
          });
          return [];
        }
      } else if (credentials) {
        try {
          const fullQuery = [shopName, keyword].filter(Boolean).join(" ");
          const jdHits = await searchJdUnion({ keyword: fullQuery, maxPrice, pageSize: 6 }, credentials);
          const exactUnionHit = jdHits.find(
            (p) =>
              evaluateProductCandidate({ keyword, shopName }, { title: p.title, shopName: p.shop, price: p.price })
                .exactTargetMatched,
          );
          if (exactUnionHit) {
            productUrl = exactUnionHit.url;
            skuId = exactUnionHit.id;
          }
        } catch {
          // fall through
        }
      }
    }

    const rush = await inspectAndRushAddToCart(
      {
        platform: "jd",
        keyword,
        shopName,
        productUrl,
        skuId,
        quantity,
        maxPrice,
        autoAddToCart,
      },
      {
        browserProfileDir: profileDir,
        cookieHeader,
        ...rushOptions,
      },
    );

    autoBindJdRushSource(store, {
      sourceId: source.id,
      isBackgroundSourcePoll: true,
      keyword,
      shopName,
      productUrl: rush.inspection.productUrl,
      skuId: rush.inspection.skuId,
      stockState: rush.inspection.stockState,
      cartStatus: rush.cartStatus,
      title: rush.inspection.title,
      price: rush.inspection.price,
      detail: rush.inspection.stockDetail,
      sessionConnected: rush.sessionConnected,
    });

    // Flash-sale continuous restock watch: stay completely quiet while out_of_stock / pre_sale / armed / rate_limited!
    // Only emit an inbox event when:
    //   1. Stock actually arrived (`added_to_cart` or `cart_gate_ready`), OR
    //   2. A previously logged-in session expired (`rushEverConnected === true` & `needs_login_handoff`)
    const shouldAlertExpiredLogin =
      rush.cartStatus === "needs_login_handoff" && source.config.rushEverConnected === true;
    if (
      rush.cartStatus !== "added_to_cart" &&
      rush.cartStatus !== "cart_gate_ready" &&
      !shouldAlertExpiredLogin
    ) {
      return [];
    }

    const titlePrefix =
      rush.cartStatus === "added_to_cart"
        ? "【🎉 京东抢购已自动加购·请立即付款】"
        : rush.cartStatus === "cart_gate_ready"
          ? "【🔔 京东抢购放货提醒·一键加购】"
          : "【⚠️ 京东抢购登录态已失效·请重新扫码】";

    const primaryUrl =
      rush.cartStatus === "added_to_cart"
        ? rush.inspection.cartUrl
        : rush.inspection.cartGateUrl || rush.inspection.productUrl;

    return [
      buildSourceItem({
        externalId: buildRushExternalId({
          platform: "jd",
          sourceId: source.id,
          keyword: [shopName, keyword].filter(Boolean).join(" "),
          result: rush,
          now: rushOptions.now,
        }),
        title: `${titlePrefix}${rush.inspection.title}${rush.inspection.price !== undefined ? ` ¥${rush.inspection.price}` : ""}`,
        url: primaryUrl,
        abstract: [
          rush.cartMessage,
          rush.inspection.shopName ? `目标店铺：${rush.inspection.shopName}` : "",
          `抢购数量：${quantity} 件${maxPrice ? ` · 预算上限 ≤ ¥${maxPrice}` : ""}`,
          rush.inspection.cartGateUrl ? `官方一键加购链接：${rush.inspection.cartGateUrl}` : "",
          `商品页：${rush.inspection.productUrl}`,
          `京东购物车结算页：${rush.inspection.cartUrl}`,
          "安全边界：Heron 仅执行加货库存监测与加入购物车，绝不自动提交订单或代客支付。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: (rushOptions.now ?? new Date()).toISOString(),
      }),
    ];
  }

  const remindAt = parseClock(source.config.remindTime, "09:00");
  if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  return [
    buildSourceItem({
      externalId: `jd-handoff:${shanghaiDay()}:${keyword}`,
      title: `[京东比价] ${keyword}`,
      url: jdSearchUrl(keyword),
      abstract:
        `今天可以看看「${keyword}」的价格。\n搜索：${jdSearchUrl(keyword)}\n购物车：${jdCartUrl()}\n\n` +
        "说明：如需常驻抢购盯加货，请使用 rush 模式并通过 jd_browser_login 扫码登录一次本机抢购浏览器。",
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const jdPlugin: PluginManifest = {
  id: "jd",
  name: "京东商品搜索与常驻抢购盯货",
  description:
    "支持本机一键扫码连接京东抢购浏览器、免联盟密钥搜索旗舰店单品、30 秒高频盯无货加货并在放货瞬间自动加入购物车 + 立即弹窗提醒付款（严禁自动提交订单或扣款）。",
  icon: "🛒",
  category: "source",
  version: "1.0.8",
  defaultEnabled: true,
  value: "持续紧盯常年无货/秒空的旗舰店稀缺单品，一旦加货上架立即自动加入你的京东购物车并第一时间提醒你本人确认付款。",
  setupHint:
    "抢购盯加货与搜单品无需申请京东联盟 AppKey/AppSecret！直接点击下方「🔑 扫码登录京东抢购会话」（或在对话中让 Heron 弹出扫码窗口）用手机京东 App 扫一次码即可；联盟凭据仅在 API 比价模式下可选填写。",
  fields: [
    {
      key: "cookieHeader",
      label: "京东登录 Cookie（高级可选，推荐直接用上方「扫码登录」按钮）",
      type: "password",
      secret: true,
      hint: "仅在无桌面图形界面时手动粘贴 pt_key=...; pt_pin=...；常规桌面端直接点击扫码登录即可。",
    },
    { key: "appKey", label: "京东联盟 AppKey（仅联盟 API 比价模式可选，抢购无需填写）", type: "password", secret: true },
    { key: "appSecret", label: "京东联盟 AppSecret（仅联盟 API 比价模式可选，抢购无需填写）", type: "password", secret: true },
    { key: "unionId", label: "联盟 ID（可选）", type: "text" },
    { key: "apiBase", label: "API 网关（可选）", type: "url", placeholder: "https://api.jd.com/routerjson" },
  ],
  source: {
    types: ["jd"],
    label: "京东商品与抢购盯货",
    description: "支持旗舰店常驻抢购高频盯加货（有货自动加购提醒）、京东联盟 API 预算提醒与每日比价接力。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "目标商品关键词", type: "text", required: true, placeholder: "荔枝冰酒" },
      { key: "shopName", label: "指定旗舰店/店铺名（可选）", type: "text", placeholder: "悦荔官方旗舰店" },
      {
        key: "mode",
        label: "盯盘模式",
        type: "select",
        default: "rush",
        options: [
          { value: "rush", label: "常驻抢购盯加货（30秒高频巡检 · 放货自动加购并提醒付款）" },
          { value: "handoff", label: "每日比价提醒（免凭据定时提醒）" },
          { value: "api", label: "京东联盟 API 比价（需联盟凭据）" },
        ],
      },
      { key: "productUrl", label: "具体商品详情页 URL（可选，扫码登录后也可自动检索绑定）", type: "url" },
      { key: "skuId", label: "京东商品 SKU ID（可选）", type: "text", placeholder: "例如 10170210531182" },
      { key: "quantity", label: "抢购/加购数量", type: "number", default: 1, min: 1, max: 20 },
      { key: "pollSeconds", label: "抢购加货巡检间隔（秒）", type: "number", default: 30, min: 15, max: 600 },
      { key: "autoAddToCart", label: "检测到加货时自动加入购物车（绝不自动支付）", type: "boolean", default: true },
      { key: "minPrice", label: "最低价（元，可选）", type: "number", min: 0, max: 1_000_000 },
      { key: "maxPrice", label: "预算上限（元，0=不限）", type: "number", default: 0, min: 0, max: 1_000_000 },
      { key: "pageSize", label: "每次检查商品数", type: "number", default: 10, min: 1, max: 50 },
      { key: "remindTime", label: "接力提醒时间（HH:MM）", type: "text", default: "09:00", placeholder: "09:00" },
    ],
    fetch: ({ source, config, store }) => fetchJdSource(source, config, store?.dir, {}, store),
  },
  tools: [
    {
      name: "jd_browser_login",
      label: "扫码登录京东本机抢购浏览器",
      description:
        "Check JD local shopping browser login status (`checkOnly: true`), or pop open a visible desktop Chrome/Edge window pointing to JD's official QR login page so the user can scan with the JD mobile app (`checkOnly: false`). Saves session cookies strictly on-device so Heron can search products, monitor restocks, and auto-add to cart without any JD Union API keys.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          checkOnly: {
            type: "boolean",
            description: "Set true to only check whether JD shopping session is already logged in without opening a browser window; set false (default) to open the visible QR login window.",
          },
          waitSeconds: {
            type: "number",
            description: "How many seconds to wait for user QR scan before timing out (default 120, range 15-300).",
          },
          targetUrl: {
            type: "string",
            description:
              "Optional JD search or item URL to open directly in the visible desktop browser when the user wants to pass a JD verification gate on that page.",
          },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const cookieHeader = str(context.config.cookieHeader) || undefined;
        const status = getShoppingSessionStatus(context.store?.dir, "jd", cookieHeader);
        if (args.checkOnly === true) {
          return toolOk(
            status.connected
              ? `✓ 本机京东抢购浏览器已连接登录态${status.accountHint ? `（账号：${status.accountHint}）` : ""}${status.verifiedAt ? `，最近验证：${status.verifiedAt}` : ""}。可直接调用 jd_search 检索单品或 jd_rush_cart 盯加货并自动加购。`
              : `⚠️ 本机京东抢购浏览器尚未登录（浏览器可用：${status.browserAvailable ? "是" : "否"}）。请调用 jd_browser_login（不传 checkOnly 或传 checkOnly: false）直接为用户弹出京东官方扫码窗口。`,
          );
        }
        const rawTargetUrl = str(args.targetUrl) || undefined;
        if (rawTargetUrl) {
          try {
            assertPublicUrlSyntax(rawTargetUrl);
            assertNotCheckoutOrPaymentUrl(rawTargetUrl);
          } catch (err) {
            return toolFail(err instanceof Error ? err.message : String(err));
          }
        }
        const waitMs = clampInt(args.waitSeconds, 120, 15, 300) * 1000;
        const loginRes = await openShoppingPlatformLogin({
          platform: "jd",
          userDir: context.store?.dir,
          targetUrl: rawTargetUrl,
          waitForLoginMs: waitMs,
        });
        if (loginRes.connected && context.store) {
          const { pullForwardSourceTimer } = await import("../../timers.js");
          const now = new Date();
          for (const s of context.store.listSources()) {
            if (s.type === "jd") {
              context.store.updateSource(s.id, {
                config: { consecutiveRateLimits: 0, rateLimitCooldownMs: 0 },
                resetHealth: false,
              });
              pullForwardSourceTimer(context.store, s.id, now);
            }
          }
        }
        return loginRes.connected ? toolOk(loginRes.message) : toolOk(`⚠️ ${loginRes.message}`);
      },
    },
    {
      name: "jd_search",
      label: "搜索京东旗舰店与商品链接",
      description:
        "Search JD products by keyword and optional flagship shopName. Automatically uses the local logged-in shopping browser (NO JD Union appKey/appSecret required!) or JD Union API if configured, returning clean https://item.jd.com/<sku>.html product URLs, SKU IDs, prices, and stock hints.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Product keyword, e.g. '荔枝冰酒'" },
          shopName: { type: "string", description: "Optional flagship store name, e.g. '悦荔官方旗舰店'" },
          maxPrice: { type: "number", description: "Optional budget upper bound in CNY" },
          limit: { type: "number", description: "1-15, default 6" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供搜索关键词。");
        const shopName = str(args.shopName) || undefined;
        const maxPrice = parsePrice(args.maxPrice);
        const limit = clampInt(args.limit, 6, 1, 15);
        const credentials = credentialsOf(context.config);

        if (credentials) {
          try {
            const fullQuery = [shopName, keyword].filter(Boolean).join(" ");
            const products = await searchJdUnion({ keyword: fullQuery, maxPrice, pageSize: limit }, credentials);
            if (products.length > 0) {
              return toolOk(
                products
                  .map(
                    (product) =>
                      `- ${product.title} · ${money(product.price)}${product.coupon ? `（券 ¥${product.coupon}）` : ""}${product.shop ? ` · ${product.shop}` : ""} (SKU: ${product.id})\n  ${product.url}`,
                  )
                  .join("\n"),
              );
            }
          } catch {
            // fall through to local browser search
          }
        }

        const profileDir = resolveShoppingBrowserProfileDir(context.store?.dir, "jd");
        const cookieHeader = str(context.config.cookieHeader) || undefined;
        const browserSearch = await searchShoppingProducts(
          { platform: "jd", keyword, shopName, maxPrice, limit },
          { browserProfileDir: profileDir, cookieHeader },
        );

        if (browserSearch.ok && browserSearch.hits.length > 0) {
          return toolOk(
            `${browserSearch.message}\n` +
              browserSearch.hits
                .map(
                  (h, idx) =>
                    `${idx + 1}. ${h.exactTargetMatched ? "[✓ 店铺与型号精准匹配]" : `[⚠️ 差异: ${h.mismatchReason || "需人工核对"}]`} ${h.title}${h.price !== undefined ? ` · ¥${h.price}` : ""}${h.shopName ? ` · 店铺：${h.shopName}` : ""} · ${h.inStockHint === false ? "当前无货" : "在架"} (SKU: ${h.id})\n   商品链接：${h.productUrl}`,
                )
                .join("\n"),
          );
        }

        return toolOk(`${browserSearch.message}\n官方搜索直达：${browserSearch.searchUrl}`);
      },
    },
    {
      name: "jd_rush_cart",
      label: "京东抢购加货检测与安全加入购物车",
      description:
        "Check real-time stock & restock availability for a JD flagship item and safely add it to the user's JD shopping cart when in stock (auto-discovers productUrl via logged-in browser if omitted, and auto-binds productUrl/skuId to the active JD rush source). Strictly stops at Add-to-Cart; NEVER submits orders or pays.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Target product name (e.g. '荔枝冰酒')" },
          shopName: { type: "string", description: "Optional flagship store name (e.g. '悦荔官方旗舰店')" },
          productUrl: { type: "string", description: "Optional direct JD item page URL" },
          skuId: { type: "string", description: "Optional JD numeric SKU ID" },
          sourceId: { type: "string", description: "Optional JD source ID to bind discovered productUrl/skuId onto" },
          quantity: { type: "number", description: "Quantity to add to cart (default 1)" },
          maxPrice: { type: "number", description: "Optional maximum acceptable unit price in CNY" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供目标商品名称（keyword）。");
        const shopName = str(args.shopName) || undefined;
        let productUrl = str(args.productUrl) ? sanitizeShoppingProductUrl("jd", str(args.productUrl)) : undefined;
        let skuId = str(args.skuId) || (productUrl ? extractProductIdFromUrl("jd", productUrl) : undefined);
        const maxPrice = parsePrice(args.maxPrice);
        const profileDir = resolveShoppingBrowserProfileDir(context.store?.dir, "jd");
        const cookieHeader = str(context.config.cookieHeader) || undefined;

        try {
          // If no productUrl/skuId yet and JD browser session is logged in, auto-search flagship store with strict exactTargetMatched guard!
          if (!productUrl && !skuId) {
            const sess = getShoppingSessionStatus(context.store?.dir, "jd", cookieHeader);
            if (sess.connected) {
              const found = await searchShoppingProducts(
                { platform: "jd", keyword, shopName, maxPrice, limit: 6 },
                { browserProfileDir: profileDir, cookieHeader },
              );
              if (found.status === "rate_limited" || found.status === "needs_login") {
                return toolOk(
                  `⚠️ ${found.message}\n` +
                    `- 官方搜索页：${found.searchUrl}\n` +
                    `- 京东购物车：${jdCartUrl()}`,
                );
              }
              if (found.ok && found.exactHits[0]) {
                productUrl = found.exactHits[0].productUrl;
                skuId = found.exactHits[0].id;
              } else if (found.ok) {
                const candidateLines = found.hits
                  .slice(0, 4)
                  .map(
                    (h, i) =>
                      `  ${i + 1}. ${h.title}${h.price !== undefined ? ` · ¥${h.price}` : ""}${h.shopName ? ` · 店铺：${h.shopName}` : ""}（差异：${h.mismatchReason || "店铺或型号不完全一致"}）\n     链接：${h.productUrl}`,
                  )
                  .join("\n");
                return toolOk(
                  `⚠️ 在京东暂未检索到${shopName ? `「${shopName}」` : ""}完全匹配「${keyword}」的在架单品（官方旗舰店该款可能正处于无货下架状态，为防止加错其它店铺或错误型号，Heron 已拒绝盲目自动加购）。\n` +
                    (candidateLines ? `\n当前搜索到的相近候选（仅供参考，尚未加购）：\n${candidateLines}\n` : "") +
                    `\n建议下一步：\n` +
                    `1. 若需蹲守官方正品补货：常驻抢购任务会继续后台监测，你也随时可从手机京东 App 复制该单品分享链接粘贴绑定；\n` +
                    `2. 若你确认需要加购上方某个候选链接，请告知具体序号或链接后再执行加购。`,
                );
              }
            }
          }

          const res = await inspectAndRushAddToCart(
            {
              platform: "jd",
              keyword,
              shopName,
              productUrl,
              skuId,
              quantity: clampInt(args.quantity, 1, 1, 20),
              maxPrice,
              autoAddToCart: true,
            },
            { browserProfileDir: profileDir, cookieHeader },
          );

          autoBindJdRushSource(context.store, {
            sourceId: str(args.sourceId) || undefined,
            keyword,
            shopName,
            productUrl: res.inspection.productUrl,
            skuId: res.inspection.skuId,
            stockState: res.inspection.stockState,
            cartStatus: res.cartStatus,
            title: res.inspection.title,
            price: res.inspection.price,
            detail: res.inspection.stockDetail,
            sessionConnected: res.sessionConnected,
          });

          return toolOk(
            `${res.cartMessage}\n\n` +
              `- 平台登录态：${res.sessionConnected ? "✓ 已连接本机京东会话" : "⚠️ 尚未扫码登录（调用 jd_browser_login 一键弹出扫码窗口）"}\n` +
              `- 库存状态：${res.inspection.stockDetail}${res.inspection.price !== undefined ? ` · 当前价格：¥${res.inspection.price}` : ""}\n` +
              (res.inspection.cartGateUrl ? `- 京东官方一键加购：${res.inspection.cartGateUrl}\n` : "") +
              `- 商品链接：${res.inspection.productUrl}\n` +
              `- 京东购物车：${res.inspection.cartUrl}\n` +
              `【支付安全保障】Heron 已严格阻断结算与收银台页面，仅停留在加入购物车环节，请本人核对规格与价格后完成支付。`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "jd_purchase_handoff",
      label: "生成京东一键加购与购买接力链接",
      description:
        "Build official JD search, product, one-click add-to-cart gate, and shopping cart links for user-confirmed checkout. Never places an order.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          shopName: { type: "string", description: "Optional flagship store name" },
          skuId: { type: "string", description: "Optional JD SKU id" },
          quantity: { type: "number", description: "Optional quantity (default 1)" },
        },
        additionalProperties: false,
      },
      execute: (_context, args) => {
        const shopName = str(args.shopName);
        const keyword = str(args.keyword) || "商品";
        const fullQuery = [shopName, keyword].filter(Boolean).join(" ").trim();
        const sku = str(args.skuId);
        const qty = clampInt(args.quantity, 1, 1, 20);
        const productUrl = sku ? jdItemUrl(sku) : jdSearchUrl(fullQuery);
        const gateLine = sku ? `- 一键加入购物车（${qty} 件）：${jdAddToCartGateUrl(sku, qty)}\n` : "";
        return toolOk(
          `京东加购与付款接力（请本人确认下单）：\n` +
            gateLine +
            `- 商品/店铺检索：${productUrl}\n` +
            `- 京东购物车：${jdCartUrl()}\n\n` +
            `Heron 绝不自动提交订单或代客支付；价格、库存与优惠以京东页面为准。`,
        );
      },
    },
  ],
  workerInstructions:
    "【京东抢购盯加货与安全加购铁律】\n" +
    "- 严禁代客提交订单或执行任何支付扣款；抢购履约的最高边界是「自动加入购物车（`jd_rush_cart`）+ 立即调用 `notify_user` 通知用户本人去购物车确认付款」，完成后必须调用 `finish_task` 交付摘要。\n" +
    "- 若本条事件已注明“已自动加购”，直接清晰汇总商品名称、价格、已加购数量与京东购物车链接（https://cart.jd.com/cart.action）提醒用户立即付款，并调用 `finish_task` 结束，不要重复点击加购以免加多数量。",
  chatHint:
    "支持京东旗舰店常驻抢购盯加货（无需京东联盟密钥！先用 `jd_browser_login` 检查或弹出可见窗口让用户手机扫码登录一次，再用 `jd_search` 自动搜出单品链接、`jd_rush_cart` 实时查库存/无货高频蹲守加货/放货自动加购并提醒付款，绝不代客支付）。",
  test: async (context) => {
    const cookieHeader = str(context.config.cookieHeader) || undefined;
    const sess = getShoppingSessionStatus(context.store?.dir, "jd", cookieHeader);
    const credentials = credentialsOf(context.config);
    if (credentials) {
      try {
        const products = await searchJdUnion({ keyword: "耳机", pageSize: 3 }, credentials);
        return {
          ok: true,
          message: `京东抢购会话：${sess.connected ? `已登录${sess.accountHint ? ` (${sess.accountHint})` : ""}` : "未扫码"}；京东联盟 API 测试返回 ${products.length} 个商品。`,
        };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    }
    return {
      ok: true,
      message: sess.connected
        ? `✓ 本机京东抢购浏览器已连接登录态${sess.accountHint ? `（账号：${sess.accountHint}）` : ""}，免联盟密钥搜单品、30 秒盯加货与自动加购已全部就绪。`
        : "抢购插件已启用，但本机京东抢购浏览器尚未扫码登录；请点击上方「🔑 扫码登录京东抢购会话」完成一次手机扫码即可开启全自动盯加货与加购。",
    };
  },
};
