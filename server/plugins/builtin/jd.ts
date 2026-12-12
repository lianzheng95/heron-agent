/**
 * 京东商品搜索与降价订阅（京东联盟开放平台）.
 *
 * JD Union exposes `jd.union.open.goods.query` to approved affiliates. Heron
 * signs requests locally with the user's app key/secret; credentials never
 * leave the machine. In handoff mode (no credentials) it only builds official
 * search/product/cart links and never invents prices.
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
          `订阅条件：${str(source.config.keyword)}${maxPrice ? ` · 预算 ≤ ¥${maxPrice}` : ""}`,
          "",
          "价格来自京东联盟开放平台，可能随优惠券/会员价变化；下单前请以京东商品页为准。Heron 不会自动下单。",
        ]
          .filter(Boolean)
          .join("\n"),
        publishedAt: new Date().toISOString(),
      }),
    );
}

async function fetchJdSource(source: Source, config: Record<string, unknown>): Promise<ReturnType<typeof buildSourceItem>[]> {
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
  name: "京东商品搜索与降价订阅",
  description:
    "用京东联盟开放平台搜索商品、按预算订阅降价；未配置联盟凭据时提供官方搜索/购物车接力，不伪造价格，不自动下单。",
  icon: "🛒",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "想买的商品设好预算，降价时再提醒；搜索、比价、加购都有官方直达链接。",
  setupHint:
    "API 模式需要京东联盟 appKey/appSecret（联盟后台创建应用后获得）；免凭据也可用「接力提醒」模式。",
  fields: [
    { key: "appKey", label: "京东联盟 AppKey", type: "password", secret: true },
    { key: "appSecret", label: "京东联盟 AppSecret", type: "password", secret: true },
    { key: "unionId", label: "联盟 ID（可选）", type: "text" },
    { key: "apiBase", label: "API 网关（可选）", type: "url", placeholder: "https://api.jd.com/routerjson" },
  ],
  source: {
    types: ["jd"],
    label: "京东商品订阅",
    description: "按关键词/预算搜索京东商品；API 模式在预算内提醒，接力模式每天提醒查价。",
    observe: "poll",
    sourceFields: [
      { key: "keyword", label: "搜索关键词", type: "text", required: true, placeholder: "机械键盘" },
      {
        key: "mode",
        label: "模式",
        type: "select",
        default: "handoff",
        options: [
          { value: "handoff", label: "接力提醒（免凭据）" },
          { value: "api", label: "京东联盟 API（需凭据）" },
        ],
      },
      { key: "minPrice", label: "最低价（元，可选）", type: "number", min: 0, max: 1_000_000 },
      { key: "maxPrice", label: "预算上限（元，0=不限）", type: "number", default: 0, min: 0, max: 1_000_000 },
      { key: "pageSize", label: "每次检查商品数", type: "number", default: 10, min: 1, max: 50 },
      { key: "remindTime", label: "接力提醒时间（HH:MM）", type: "text", default: "09:00", placeholder: "09:00" },
    ],
    fetch: ({ source, config }) => fetchJdSource(source, config),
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
            `京东搜索「${keyword}」：${jdSearchUrl(keyword)}\n\n未配置京东联盟 appKey/appSecret，当前为接力模式：只提供官方链接，不提供实时价格。`,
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
      name: "jd_purchase_handoff",
      label: "生成京东购买接力链接",
      description:
        "Build official JD search/product/cart links for a purchase the user will confirm themselves. Never places an order.",
      risk: "external",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string" },
          skuId: { type: "string", description: "Optional JD SKU id" },
        },
        additionalProperties: false,
      },
      execute: (_context, args) => {
        const keyword = str(args.keyword) || "商品";
        const sku = str(args.skuId);
        const productUrl = sku ? jdItemUrl(sku) : jdSearchUrl(keyword);
        return toolOk(
          `京东购买接力（请本人确认下单）：\n- 商品/搜索：${productUrl}\n- 购物车：${jdCartUrl()}\n\nHeron 不会自动下单或支付；价格、库存、优惠以京东页面为准。`,
        );
      },
    },
  ],
  workerInstructions:
    "【京东插件】\n" +
    "- 有联盟凭据时可用 `jd_search` 查实时商品；没有凭据时只能给官方链接，不编造价格/库存。\n" +
    "- `jd_purchase_handoff` 只生成链接，绝不声称已下单、已支付或已锁库存。\n" +
    "- 推荐商品时说明价格可能随优惠券/会员变化，以下单页为准。",
  chatHint: "可搜索京东商品、按预算订阅降价、生成购买接力链接；不自动下单。",
  test: async (context) => {
    const credentials = credentialsOf(context.config);
    if (!credentials) {
      return { ok: true, message: "接力模式已就绪（未配置京东联盟凭据；不提供实时价格）。" };
    }
    try {
      const products = await searchJdUnion({ keyword: "耳机", pageSize: 3 }, credentials);
      return { ok: true, message: `京东联盟 API 连接正常，返回 ${products.length} 个商品。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
