/**
 * 淘宝/天猫商品搜索、常驻抢购盯货与安全自动加购订阅.
 *
 * Supports three modes:
 * 1. `rush` (Always-On 抢购盯货 + 自动加购提醒): polls product/shop stock & budget
 *    continuously, safely adds in-stock items to the shopping cart (NEVER submits
 *    orders or executes payment), and immediately notifies the user to pay.
 * 2. `api` (淘宝客 TOP API): signed read-only affiliate search & coupon alerts.
 * 3. `handoff` (免凭据每日比价提醒): scheduled daily official search/cart handoff.
 */
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  buildSourceItem,
  clampInt,
  isWithinClockWindow,
  money,
  parseClock,
  parsePrice,
  searchTaobaoTbk,
  shanghaiDay,
  str,
  taobaoCartUrl,
  taobaoSearchUrl,
  toolFail,
  toolOk,
  type LifeProduct,
  type TaobaoCredentials,
} from "./life/kit.js";
import {
  buildRushExternalId,
  inspectAndRushAddToCart,
  resolveShoppingBrowserProfileDir,
  taobaoItemUrl,
  type ShoppingRushOptions,
} from "./life/shopping-rush.js";

function credentialsOf(config: Record<string, unknown>): TaobaoCredentials | undefined {
  const appKey = str(config.appKey);
  const appSecret = str(config.appSecret);
  if (!appKey || !appSecret) return undefined;
  return {
    appKey,
    appSecret,
    adzoneId: str(config.adzoneId) || undefined,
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
        externalId: `taobao:${product.id}:${product.price}:${product.coupon ?? 0}`,
        title: `[淘宝好价] ${product.title} ${money(product.price)}${product.coupon ? `（券 ¥${product.coupon}）` : ""}`,
        url: product.url,
        abstract: [
          `到手价：${money(product.price)}${product.originalPrice ? `（原价 ${money(product.originalPrice)}）` : ""}`,
          product.coupon ? `优惠券：¥${product.coupon}` : "",
          product.shop ? `店铺：${product.shop}` : "",
          product.sales ? `近 30 天销量：${product.sales}` : "",
          `订阅条件：${str(source.config.keyword)}${maxPrice ? ` · 预算 ≤ ¥${maxPrice}` : ""}`,
          "",
          "价格来自淘宝客 API 的券后价估算，可能随优惠券/会员价变化；下单前请以淘宝商品页为准。Heron 不会自动下单或扣款。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: new Date().toISOString(),
      }),
    );
}

export async function fetchTaobaoSource(
  source: Source,
  config: Record<string, unknown>,
  userDir?: string,
  rushOptions: ShoppingRushOptions = {},
): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword);
  if (!keyword) throw new Error("淘宝订阅缺少搜索关键词。");
  const mode = str(source.config.mode) || "handoff";
  const credentials = credentialsOf(config);

  if (mode === "api") {
    if (!credentials) throw new Error("淘宝 API 模式需要先在插件设置里填写 appKey / appSecret。");
    if (!credentials.adzoneId) throw new Error("淘宝客 API 需要 adzoneId（推广位 ID），请在插件设置里填写。");
    const products = await searchTaobaoTbk(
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
    const itemId = str(source.config.itemId) || undefined;
    const quantity = clampInt(source.config.quantity, 1, 1, 20);
    const maxPrice = parsePrice(source.config.maxPrice);
    const autoAddToCart = source.config.autoAddToCart !== false;

    // If TBK credentials happen to be configured and no explicit productUrl is bound, also check TBK feed first
    if (!productUrl && !itemId && credentials?.adzoneId) {
      try {
        const fullQuery = [shopName, keyword].filter(Boolean).join(" ");
        const tbkHits = await searchTaobaoTbk({ keyword: fullQuery, maxPrice, pageSize: 6 }, credentials);
        const shopFiltered = shopName
          ? tbkHits.filter((p) => !p.shop || p.shop.includes(shopName.replace(/官方|旗舰店/g, "")))
          : tbkHits;
        if (shopFiltered.length > 0) return productsToItems(shopFiltered, source);
      } catch {
        // fall through to rush inspector
      }
    }

    const rush = await inspectAndRushAddToCart(
      {
        platform: "taobao",
        keyword,
        shopName,
        productUrl,
        skuId: itemId,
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
        ? "【淘宝抢购已加购·请确认付款】"
        : rush.cartStatus === "cart_gate_ready" || rush.cartStatus === "needs_login_handoff"
          ? "【淘宝抢购放货提醒·立即加购】"
          : "【淘宝常驻抢购已布防】";

    return [
      buildSourceItem({
        externalId: buildRushExternalId({
          platform: "taobao",
          sourceId: source.id,
          keyword: [shopName, keyword].filter(Boolean).join(" "),
          result: rush,
          now: rushOptions.now,
        }),
        title: `${titlePrefix}${rush.inspection.title}${rush.inspection.price !== undefined ? ` ¥${rush.inspection.price}` : ""}`,
        url: rush.cartStatus === "added_to_cart" ? rush.inspection.cartUrl : rush.inspection.productUrl,
        abstract: [
          rush.cartMessage,
          rush.inspection.shopName ? `目标店铺：${rush.inspection.shopName}` : "",
          `抢购数量：${quantity} 件${maxPrice ? ` · 预算上限 ≤ ¥${maxPrice}` : ""}`,
          `商品页：${rush.inspection.productUrl}`,
          `购物车结算页：${rush.inspection.cartUrl}`,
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
      externalId: `taobao-handoff:${shanghaiDay()}:${keyword}`,
      title: `[淘宝比价] ${keyword}`,
      url: taobaoSearchUrl(keyword),
      abstract:
        `今天可以看看「${keyword}」的价格。\n搜索：${taobaoSearchUrl(keyword)}\n购物车：${taobaoCartUrl()}\n\n` +
        "说明：淘宝消费者订单 API 不向个人开放；未配置淘宝客凭据时 Heron 只做比价提醒和官方链接，不编造价格。",
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const taobaoPlugin: PluginManifest = {
  id: "taobao",
  name: "淘宝/天猫商品搜索与常驻抢购盯货",
  description:
    "支持淘宝/天猫旗舰店常驻抢购盯货（放货自动加入购物车并提醒付款，绝不自动扣款）、淘宝客 TOP API 比价及官方接力。",
  icon: "🧾",
  category: "source",
  version: "1.0.6",
  defaultEnabled: true,
  value: "紧盯限量新品或旗舰店补货（如悦荔官方旗舰店荔枝冰酒），一旦放货优先加购并弹窗提醒你本人确认付款。",
  setupHint:
    "抢购盯货（rush）与接力模式免 API 凭据开箱即用；传入商品详情链接可开启实时库存检测与自动加购；API 比价模式可选填淘宝客凭据。",
  fields: [
    { key: "appKey", label: "淘宝开放平台 AppKey（可选）", type: "password", secret: true },
    { key: "appSecret", label: "淘宝开放平台 AppSecret（可选）", type: "password", secret: true },
    { key: "adzoneId", label: "淘宝客推广位 ID（adzone_id，可选）", type: "text" },
    { key: "apiBase", label: "API 网关（可选）", type: "url", placeholder: "https://eco.taobao.com/router/rest" },
  ],
  source: {
    types: ["taobao"],
    label: "淘宝/天猫商品与抢购盯货",
    description: "支持旗舰店常驻抢购盯货（有货自动加购提醒）、淘宝客 API 预算提醒与每日比价接力。",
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
          { value: "api", label: "淘宝客 API 比价（需开放平台凭据）" },
        ],
      },
      { key: "productUrl", label: "具体商品详情页 URL（可选，配置后可精确测库存并自动加购）", type: "url" },
      { key: "itemId", label: "淘宝/天猫商品 ID（可选）", type: "text", placeholder: "例如 789012345678" },
      { key: "quantity", label: "抢购/加购数量", type: "number", default: 1, min: 1, max: 20 },
      { key: "autoAddToCart", label: "检测到有货时自动加入购物车（绝不自动支付）", type: "boolean", default: true },
      { key: "minPrice", label: "最低价（元，可选）", type: "number", min: 0, max: 1_000_000 },
      { key: "maxPrice", label: "预算上限（元，0=不限）", type: "number", default: 0, min: 0, max: 1_000_000 },
      { key: "pageSize", label: "每次检查商品数", type: "number", default: 10, min: 1, max: 50 },
      { key: "remindTime", label: "接力提醒时间（HH:MM）", type: "text", default: "09:00", placeholder: "09:00" },
    ],
    fetch: ({ source, config, store }) => fetchTaobaoSource(source, config, store?.dir),
  },
  tools: [
    {
      name: "taobao_search",
      label: "搜索淘宝/天猫商品",
      description:
        "Search Taobao/Tmall products through the TBK/TOP API when credentials are configured; otherwise return the official Taobao search link.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          maxPrice: { type: "number", description: "Optional budget in CNY" },
          limit: { type: "number", description: "1-20, default 8" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const keyword = str(args.keyword);
        if (!keyword) return toolFail("需要提供搜索关键词。");
        const credentials = credentialsOf(context.config);
        if (!credentials || !credentials.adzoneId) {
          return toolOk(
            `淘宝搜索「${keyword}」：${taobaoSearchUrl(keyword)}\n\n未配置淘宝客 appKey/appSecret/adzoneId，当前为官方链接模式（不编造实时价格）。`,
          );
        }
        try {
          const products = await searchTaobaoTbk(
            { keyword, maxPrice: parsePrice(args.maxPrice), pageSize: clampInt(args.limit, 8, 1, 20) },
            credentials,
          );
          if (products.length === 0) return toolOk(`没有搜到「${keyword}」的淘宝客商品。`);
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
      name: "taobao_rush_cart",
      label: "淘宝/天猫抢购库存检测与安全加入购物车",
      description:
        "Check live availability & price for a Taobao/Tmall flagship product and safely add it to the shopping cart when in stock (strictly stops at Add-to-Cart; NEVER submits orders or pays), returning a cart checkout link for user payment confirmation.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Target product name (e.g. '荔枝冰酒')" },
          shopName: { type: "string", description: "Optional flagship store name (e.g. '悦荔官方旗舰店')" },
          productUrl: { type: "string", description: "Optional direct product page URL for live stock check & browser add-to-cart" },
          itemId: { type: "string", description: "Optional Taobao/Tmall numeric item ID" },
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
              platform: "taobao",
              keyword,
              shopName: str(args.shopName) || undefined,
              productUrl: str(args.productUrl) || undefined,
              skuId: str(args.itemId) || undefined,
              quantity: clampInt(args.quantity, 1, 1, 20),
              maxPrice: parsePrice(args.maxPrice),
              autoAddToCart: true,
            },
            { browserProfileDir: resolveShoppingBrowserProfileDir(context.store?.dir) },
          );
          return toolOk(
            `${res.cartMessage}\n\n` +
              `- 库存状态：${res.inspection.stockDetail}${res.inspection.price !== undefined ? ` · 当前价格：¥${res.inspection.price}` : ""}\n` +
              `- 商品链接：${res.inspection.productUrl}\n` +
              `- 淘宝购物车：${res.inspection.cartUrl}\n` +
              `【支付安全保障】Heron 已严格阻断结算与收银台页面，仅停留在加入购物车环节，请本人核对规格与价格后完成支付。`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "taobao_purchase_handoff",
      label: "生成淘宝购买/购物车接力链接",
      description:
        "Build official Taobao/Tmall item, flagship store search, and shopping cart links for user-confirmed checkout. Never places an order.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          shopName: { type: "string", description: "Optional flagship store name" },
          itemId: { type: "string", description: "Optional Taobao/Tmall numeric item ID" },
        },
        additionalProperties: false,
      },
      execute: (_context, args) => {
        const shopName = str(args.shopName);
        const keyword = str(args.keyword) || "商品";
        const fullQuery = [shopName, keyword].filter(Boolean).join(" ").trim();
        const itemId = str(args.itemId);
        const targetUrl = itemId ? taobaoItemUrl(itemId, true) : taobaoSearchUrl(fullQuery);
        return toolOk(
          `淘宝/天猫加购与付款接力（请本人确认付款）：\n` +
            `- ${itemId ? "商品直达" : "旗舰店/商品搜索"}：${targetUrl}\n` +
            `- 购物车结算页：${taobaoCartUrl()}\n\n` +
            `Heron 绝不自动提交订单或代客支付；请将商品加入购物车（或核对已加购商品）后由本人完成付款。`,
        );
      },
    },
  ],
  workerInstructions:
    "【淘宝/天猫抢购与盯货铁律】\n" +
    "- 严禁代客提交订单或执行任何支付扣款操作；抢购履约的最高边界是「加入购物车（`taobao_rush_cart`）+ 立即通知用户本人去购物车确认付款」。\n" +
    "- 有具体商品 URL / Item ID 时优先调用 `taobao_rush_cart` 核验库存与执行安全加购；尚未登录或无单品链接时如实提供官方旗舰店/购物车直达接力链接，绝不虚构「已付款」或编造不存在的价格。",
  chatHint:
    "支持淘宝/天猫旗舰店常驻抢购盯货（`mode: 'rush'` + `taobao_rush_cart`，放货时自动加入购物车并提醒用户本人付款，绝不代客支付）、预算比价与购物车接力。",
  test: async (context) => {
    const credentials = credentialsOf(context.config);
    if (!credentials || !credentials.adzoneId) {
      return { ok: true, message: "常驻抢购盯货（rush）与购物车接力模式已就绪（无需淘宝客凭据）。" };
    }
    try {
      const products = await searchTaobaoTbk({ keyword: "耳机", pageSize: 3 }, credentials);
      return { ok: true, message: `淘宝客 API 与抢购加购模式均正常，测试返回 ${products.length} 个商品。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
