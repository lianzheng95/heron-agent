/**
 * 京东商品搜索、常驻抢购盯货与安全自动加购订阅.
 *
 * Supports three modes:
 * 1. `rush` (Always-On 抢购盯货 + 自动加购/一键加购闸门提醒): continuously monitors
 *    stock & price, adds in-stock items to cart (via browser or JD official
 *    `cart.jd.com/gate.action` one-click cart URL), NEVER submits orders or pays,
 *    and immediately notifies the user to confirm payment.
 * 2. `api` (京东联盟开放平台): signed `jd.union.open.goods.query` price & coupon watch.
 * 3. `handoff` (免凭据每日比价提醒): scheduled daily official search/cart handoff.
 */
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
  buildRushExternalId,
  inspectAndRushAddToCart,
  jdAddToCartGateUrl,
  resolveShoppingBrowserProfileDir,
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

export async function fetchJdSource(
  source: Source,
  config: Record<string, unknown>,
  userDir?: string,
  rushOptions: ShoppingRushOptions = {},
): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword);
  if (!keyword) throw new Error("京东订阅缺少搜索关键词。");
  const mode = str(source.config.mode) || "handoff";
  const credentials = credentialsOf(config);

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
    const productUrl = str(source.config.productUrl) || undefined;
    const skuId = str(source.config.skuId) || undefined;
    const quantity = clampInt(source.config.quantity, 1, 1, 20);
    const maxPrice = parsePrice(source.config.maxPrice);
    const autoAddToCart = source.config.autoAddToCart !== false;

    if (!productUrl && !skuId && credentials) {
      try {
        const fullQuery = [shopName, keyword].filter(Boolean).join(" ");
        const jdHits = await searchJdUnion({ keyword: fullQuery, maxPrice, pageSize: 6 }, credentials);
        const shopFiltered = shopName
          ? jdHits.filter((p) => !p.shop || p.shop.includes(shopName.replace(/官方|旗舰店/g, "")))
          : jdHits;
        if (shopFiltered.length > 0) return productsToItems(shopFiltered, source);
      } catch {
        // fall through to rush inspector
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
        browserProfileDir: rushOptions.browserProfileDir ?? resolveShoppingBrowserProfileDir(userDir),
        ...rushOptions,
      },
    );

    if (rush.cartStatus === "out_of_stock" || rush.cartStatus === "over_budget") {
      return [];
    }

    const titlePrefix =
      rush.cartStatus === "added_to_cart"
        ? "【京东抢购已加购·请确认付款】"
        : rush.cartStatus === "cart_gate_ready" || rush.cartStatus === "needs_login_handoff"
          ? "【京东抢购放货提醒·一键加购】"
          : "【京东常驻抢购已布防】";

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
          "安全边界：Heron 仅执行库存监测与加入购物车，绝不自动提交订单或代客支付。",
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
        "说明：京东联盟 API 需要 appKey/appSecret；未配置时 Heron 只做比价提醒和官方链接，不编造价格。配置后可切换为 API 模式，按预算自动提醒。",
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const jdPlugin: PluginManifest = {
  id: "jd",
  name: "京东商品搜索与常驻抢购盯货",
  description:
    "支持京东旗舰店常驻抢购盯货（放货自动加购 / 京东官方一键加购通道 + 立即提醒本人付款，绝不自动扣款）、京东联盟比价及官方接力。",
  icon: "🛒",
  category: "source",
  version: "1.0.6",
  defaultEnabled: true,
  value: "紧盯限量单品或旗舰店补货，一旦放货自动加入购物车（或触发官方一键加购链接）并立即通知你本人确认付款。",
  setupHint:
    "抢购盯货（rush）与接力模式免 API 凭据开箱即用；支持传入商品 URL 或 SKU ID 实现实时测库存与一键加购；API 模式可选填京东联盟凭据。",
  fields: [
    { key: "appKey", label: "京东联盟 AppKey（可选）", type: "password", secret: true },
    { key: "appSecret", label: "京东联盟 AppSecret（可选）", type: "password", secret: true },
    { key: "unionId", label: "联盟 ID（可选）", type: "text" },
    { key: "apiBase", label: "API 网关（可选）", type: "url", placeholder: "https://api.jd.com/routerjson" },
  ],
  source: {
    types: ["jd"],
    label: "京东商品与抢购盯货",
    description: "支持旗舰店常驻抢购盯货（有货自动加购提醒）、京东联盟 API 预算提醒与每日比价接力。",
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
          { value: "rush", label: "常驻抢购盯货（高频巡检 · 放货自动加购并提醒付款）" },
          { value: "handoff", label: "每日比价提醒（免凭据定时提醒）" },
          { value: "api", label: "京东联盟 API 比价（需联盟凭据）" },
        ],
      },
      { key: "productUrl", label: "具体商品详情页 URL（可选，配置后可精确测库存并自动加购）", type: "url" },
      { key: "skuId", label: "京东商品 SKU ID（可选，自动生成官方一键加购链接）", type: "text", placeholder: "例如 100012345678" },
      { key: "quantity", label: "抢购/加购数量", type: "number", default: 1, min: 1, max: 20 },
      { key: "autoAddToCart", label: "检测到有货时自动加入购物车（绝不自动支付）", type: "boolean", default: true },
      { key: "minPrice", label: "最低价（元，可选）", type: "number", min: 0, max: 1_000_000 },
      { key: "maxPrice", label: "预算上限（元，0=不限）", type: "number", default: 0, min: 0, max: 1_000_000 },
      { key: "pageSize", label: "每次检查商品数", type: "number", default: 10, min: 1, max: 50 },
      { key: "remindTime", label: "接力提醒时间（HH:MM）", type: "text", default: "09:00", placeholder: "09:00" },
    ],
    fetch: ({ source, config, store }) => fetchJdSource(source, config, store?.dir),
  },
  tools: [
    {
      name: "jd_search",
      label: "搜索京东商品",
      description:
        "Search JD products through JD Union when app credentials are configured; otherwise return the official JD search link and explain the handoff.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Product keyword" },
          maxPrice: { type: "number", description: "Optional budget upper bound in CNY" },
          limit: { type: "number", description: "1-20, default 8" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供搜索关键词。");
        const credentials = credentialsOf(context.config);
        if (!credentials) {
          return toolOk(
            `京东搜索「${keyword}」：${jdSearchUrl(keyword)}\n\n未配置京东联盟 appKey/appSecret，当前为官方链接模式（不编造实时价格）。`,
          );
        }
        try {
          const products = await searchJdUnion(
            { keyword, maxPrice: parsePrice(args.maxPrice), pageSize: clampInt(args.limit, 8, 1, 20) },
            credentials,
          );
          if (products.length === 0) return toolOk(`没有搜到「${keyword}」的京东联盟商品。`);
          return toolOk(
            products
              .map(
                (product) =>
                  `- ${product.title} · ${money(product.price)}${product.coupon ? `（券 ¥${product.coupon}）` : ""}${product.shop ? ` · ${product.shop}` : ""}\n  ${product.url}`,
              )
              .join("\n"),
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "jd_rush_cart",
      label: "京东抢购库存检测与安全加入购物车",
      description:
        "Check live availability & price for a JD flagship product and safely add it to the JD shopping cart (or generate JD's official cart.jd.com/gate.action 1-click add-to-cart URL). Strictly stops at Add-to-Cart; NEVER submits orders or pays.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Target product name (e.g. '荔枝冰酒')" },
          shopName: { type: "string", description: "Optional flagship store name (e.g. '悦荔官方旗舰店')" },
          productUrl: { type: "string", description: "Optional direct JD item page URL" },
          skuId: { type: "string", description: "Optional JD numeric SKU ID" },
          quantity: { type: "number", description: "Quantity to add to cart (default 1)" },
          maxPrice: { type: "number", description: "Optional maximum acceptable unit price in CNY" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供目标商品名称（keyword）。");
        try {
          const res = await inspectAndRushAddToCart(
            {
              platform: "jd",
              keyword,
              shopName: str(args.shopName) || undefined,
              productUrl: str(args.productUrl) || undefined,
              skuId: str(args.skuId) || undefined,
              quantity: clampInt(args.quantity, 1, 1, 20),
              maxPrice: parsePrice(args.maxPrice),
              autoAddToCart: true,
            },
            { browserProfileDir: resolveShoppingBrowserProfileDir(context.store?.dir) },
          );
          return toolOk(
            `${res.cartMessage}\n\n` +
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
    "【京东抢购与盯货铁律】\n" +
    "- 严禁代客提交订单或执行任何支付扣款；抢购履约的最高边界是「加入购物车（`jd_rush_cart` / 一键加购链接）+ 立即通知用户本人去购物车确认付款」。\n" +
    "- 有具体商品 URL 或 SKU ID 时优先调用 `jd_rush_cart` 检测库存并安全加购；无单品链接或需登录时提供官方店铺检索与购物车直达链接，绝不虚构已付款或编造价格。",
  chatHint:
    "支持京东旗舰店常驻抢购盯货（`mode: 'rush'` + `jd_rush_cart`，放货时自动加入购物车或生成官方一键加购通道并提醒本人付款，绝不代客支付）、预算比价与购物车接力。",
  test: async (context) => {
    const credentials = credentialsOf(context.config);
    if (!credentials) {
      return { ok: true, message: "常驻抢购盯货（rush）与一键加购接力模式已就绪（无需京东联盟凭据）。" };
    }
    try {
      const products = await searchJdUnion({ keyword: "耳机", pageSize: 3 }, credentials);
      return { ok: true, message: `京东联盟 API 与抢购加购模式均正常，测试返回 ${products.length} 个商品。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
