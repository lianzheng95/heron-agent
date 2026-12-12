/**
 * 淘宝/天猫商品搜索与降价订阅（淘宝客 TOP API）.
 *
 * The consumer order API is closed to individuals; the practical read-only
 * route is the Taobao Affiliate (淘宝客) TOP API, which returns products,
 * coupon amounts and promotion links. Heron signs TOP requests locally.
 * Without credentials it only offers official search/cart handoff links and
 * never invents prices.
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
          "价格来自淘宝客 API 的券后价估算，可能随优惠券/会员价变化；下单前请以淘宝商品页为准。Heron 不会自动下单。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: new Date().toISOString(),
      }),
    );
}

async function fetchTaobaoSource(source: Source, config: Record<string, unknown>): Promise<ReturnType<typeof buildSourceItem>[]> {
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
  name: "淘宝商品搜索与降价订阅",
  description:
    "用淘宝客 TOP API 搜索商品、领券比价、按预算订阅；未配置凭据时提供淘宝官方搜索/购物车接力，不伪造价格，不自动下单。",
  icon: "🧾",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "把想买的东西变成预算订阅：券后价合适再提醒，点开就是淘宝官方页面。",
  setupHint:
    "API 模式需要淘宝开放平台 appKey/appSecret + 淘宝客推广位 adzoneId；免凭据也可用「接力提醒」。",
  fields: [
    { key: "appKey", label: "淘宝开放平台 AppKey", type: "password", secret: true },
    { key: "appSecret", label: "淘宝开放平台 AppSecret", type: "password", secret: true },
    { key: "adzoneId", label: "淘宝客推广位 ID（adzone_id）", type: "text" },
    { key: "apiBase", label: "API 网关（可选）", type: "url", placeholder: "https://eco.taobao.com/router/rest" },
  ],
  source: {
    types: ["taobao"],
    label: "淘宝商品订阅",
    description: "按关键词/预算搜索淘宝商品；API 模式在预算内提醒，接力模式每天提醒查价。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "搜索关键词", type: "text", required: true, placeholder: "降噪耳机" },
      {
        key: "mode",
        label: "模式",
        type: "select",
        default: "handoff",
        options: [
          { value: "handoff", label: "接力提醒（免凭据）" },
          { value: "api", label: "淘宝客 API（需凭据）" },
        ],
      },
      { key: "minPrice", label: "最低价（元，可选）", type: "number", min: 0, max: 1_000_000 },
      { key: "maxPrice", label: "预算上限（元，0=不限）", type: "number", default: 0, min: 0, max: 1_000_000 },
      { key: "pageSize", label: "每次检查商品数", type: "number", default: 10, min: 1, max: 50 },
      { key: "remindTime", label: "接力提醒时间（HH:MM）", type: "text", default: "09:00", placeholder: "09:00" },
    ],
    fetch: ({ source, config }) => fetchTaobaoSource(source, config),
  },
  tools: [
    {
      name: "taobao_search",
      label: "搜索淘宝商品",
      description:
        "Search Taobao products through the TBK/TOP API when credentials are configured; otherwise return the official Taobao search link.",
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
            `淘宝搜索「${keyword}」：${taobaoSearchUrl(keyword)}\n\n未配置淘宝客 appKey/appSecret/adzoneId，当前为接力模式：只提供官方链接，不提供实时价格。`,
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
      name: "taobao_purchase_handoff",
      label: "生成淘宝购买接力链接",
      description:
        "Build official Taobao search/cart links for a purchase the user confirms in the Taobao app. Never places an order.",
      risk: "external",
      parameters: {
        type: "object",
        properties: { keyword: { type: "string" } },
        additionalProperties: false,
      },
      execute: (_context, args) => {
        const keyword = str(args.keyword) || "商品";
        return toolOk(
          `淘宝购买接力（请本人确认下单）：\n- 搜索：${taobaoSearchUrl(keyword)}\n- 购物车：${taobaoCartUrl()}\n\nHeron 不会自动下单或支付；价格、库存、优惠以淘宝页面为准。`,
        );
      },
    },
  ],
  workerInstructions:
    "【淘宝插件】\n" +
    "- 有淘宝客凭据时可用 `taobao_search`；没有凭据时只能给官方链接，不编造价格/库存。\n" +
    "- `taobao_purchase_handoff` 只生成链接，绝不声称已下单、已支付或已锁库存。\n" +
    "- 券后价是估算，必须提示以下单页为准。",
  chatHint: "可搜索淘宝商品、按预算订阅券后价、生成购买接力链接；不自动下单。",
  test: async (context) => {
    const credentials = credentialsOf(context.config);
    if (!credentials || !credentials.adzoneId) {
      return { ok: true, message: "接力模式已就绪（未配置淘宝客凭据；不提供实时价格）。" };
    }
    try {
      const products = await searchTaobaoTbk({ keyword: "耳机", pageSize: 3 }, credentials);
      return { ok: true, message: `淘宝客 API 连接正常，返回 ${products.length} 个商品。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
