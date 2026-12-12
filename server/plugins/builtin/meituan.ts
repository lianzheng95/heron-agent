/**
 * 美团外卖订阅.
 *
 * Meituan's consumer order/delivery API is not open to individuals: the public
 * open platform is for merchants/ISVs and requires business authorization.
 * Heron therefore ships a *meal reminder* subscription plus official deep
 * links, and an optional BYO coupon/price feed. It never places an order.
 */
import type { Source } from "../../types.js";
import type { PluginManifest, PluginToolContext } from "../types.js";
import {
  buildSourceItem,
  clampInt,
  isWithinClockWindow,
  meituanSearchUrl,
  meituanWaimaiUrl,
  money,
  parseClock,
  readPriceFeed,
  shanghaiDay,
  str,
  toolOk,
} from "./life/kit.js";

function mealLabel(value: string): string {
  switch (value) {
    case "breakfast":
      return "早餐";
    case "dinner":
      return "晚餐";
    case "night":
      return "夜宵";
    default:
      return "午餐";
  }
}

function defaultMealTime(meal: string): string {
  if (meal === "breakfast") return "08:00";
  if (meal === "dinner") return "17:45";
  if (meal === "night") return "21:30";
  return "11:20";
}

function foodLinks(source: Source): string {
  const cuisines = str(source.config.cuisines);
  const keyword = cuisines || "附近美食";
  return [
    `- 美团外卖：${meituanWaimaiUrl()}`,
    `- 美团搜索「${keyword}」：${meituanSearchUrl(keyword)}`,
  ].join("\n");
}

async function fetchMeituanSource(source: Source, config: Record<string, unknown>): Promise<ReturnType<typeof buildSourceItem>[]> {
  const city = str(source.config.city) || "本地";
  const meal = str(source.config.meal) || "lunch";
  const budget = clampInt(source.config.budget, 0, 0, 10_000);
  const couponApiUrl = str(source.config.couponApiUrl) || str(config.couponApiUrl);
  const links = foodLinks(source);

  if (couponApiUrl) {
    const feeds = await readPriceFeed(couponApiUrl);
    return feeds
      .filter((feed) => feed.price !== undefined && (budget === 0 || feed.price <= budget))
      .slice(0, 5)
      .map((feed) =>
        buildSourceItem({
          externalId: `meituan-deal:${shanghaiDay()}:${feed.title ?? feed.price}:${feed.price}`,
          title: `[外卖优惠] ${feed.title || `${city} ${mealLabel(meal)}`} ${money(feed.price, feed.currency)}`,
          url: feed.url || meituanWaimaiUrl(),
          abstract: `${feed.note ? `${feed.note}\n\n` : ""}${links}\n\n优惠信息来自你配置的自建接口；下单前请在美团官方页面确认。Heron 不会自动下单。`,
          publishedAt: new Date().toISOString(),
        }),
      );
  }

  const remindAt = parseClock(source.config.remindTime, defaultMealTime(meal));
  if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  const cuisines = str(source.config.cuisines) || "你常点的店";
  return [
    buildSourceItem({
      externalId: `meituan-reminder:${shanghaiDay()}:${meal}`,
      title: `[${mealLabel(meal)}提醒] ${city} · ${cuisines}`,
      url: meituanWaimaiUrl(),
      abstract:
        `到 ${mealLabel(meal)} 时间了，今天想吃什么？\n\n${links}\n\n` +
        `说明：美团外卖未向个人开放点餐 API，所以 Heron 只能提醒并给出官方入口，不会替你下单或虚构配送费/满减。` +
        (budget > 0 ? `\n你的预算参考：¥${budget}。` : ""),
      publishedAt: new Date().toISOString(),
    }),
  ];
}

function meituanSearchTool(args: Record<string, unknown>, config: Record<string, unknown>) {
  const keyword = str(args.keyword) || str(config.cuisines) || "附近美食";
  return toolOk(
    `美团搜索「${keyword}」：\n- 外卖：${meituanWaimaiUrl()}\n- 到店：${meituanSearchUrl(keyword)}\n\n请在美团官方页面确认配送范围、满减和价格；Heron 不会代下单。`,
  );
}

export const meituanPlugin: PluginManifest = {
  id: "meituan",
  name: "美团外卖与到店",
  description:
    "按用餐时间订阅外卖提醒：每天午餐/晚餐/夜宵到点提醒，带上美团外卖与搜索直达链接；可选接自建优惠接口。不代下单、不伪造配送费。",
  icon: "🥡",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "到饭点不再纠结：一条提醒带直达外卖入口，按你的口味和预算给链接。",
  setupHint: "免 Key；在订阅里填城市、口味和提醒时间即可。真实优惠需自建 couponApiUrl。",
  fields: [
    {
      key: "cuisines",
      label: "默认口味/常点关键词（可选）",
      type: "text",
      placeholder: "轻食 / 川菜 / 咖啡",
    },
    {
      key: "couponApiUrl",
      label: "默认自建优惠接口（可选）",
      type: "url",
      placeholder: "https://your-proxy.example.com/coupons",
    },
  ],
  source: {
    types: ["meituan"],
    label: "外卖用餐订阅",
    description: "每天固定用餐时间提醒，并给出美团外卖/搜索入口；可接自建优惠接口。",
    observe: "poll",
    sourceFields: [
      { key: "city", label: "城市", type: "text", default: "上海", placeholder: "上海" },
      { key: "address", label: "送餐地址/商圈（可选）", type: "text", placeholder: "静安寺" },
      {
        key: "meal",
        label: "餐次",
        type: "select",
        default: "lunch",
        options: [
          { value: "breakfast", label: "早餐" },
          { value: "lunch", label: "午餐" },
          { value: "dinner", label: "晚餐" },
          { value: "night", label: "夜宵" },
        ],
      },
      { key: "remindTime", label: "提醒时间（HH:MM，留空按餐次）", type: "text", placeholder: "11:20" },
      { key: "cuisines", label: "口味/常点关键词", type: "text", placeholder: "轻食,咖啡" },
      { key: "budget", label: "预算参考（元，0=不限制）", type: "number", default: 0, min: 0, max: 10_000 },
      {
        key: "couponApiUrl",
        label: "自建优惠接口（可选）",
        type: "url",
        placeholder: "https://your-proxy.example.com/coupons",
        hint: "返回 {price,title,url,note} 或 {items:[...]}；不填则只做到点提醒。",
      },
    ],
    fetch: ({ source, config }) => fetchMeituanSource(source, config),
  },
  tools: [
    {
      name: "meituan_search_links",
      label: "生成美团外卖/到店链接",
      description:
        "Build official Meituan delivery/search links for a keyword. Use this rather than claiming to place an order or inventing delivery fees.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { keyword: { type: "string", description: "Food, cuisine or restaurant keyword" } },
        additionalProperties: false,
      },
      execute: (context, args) => meituanSearchTool(args, context.config),
    },
  ],
  workerInstructions:
    "【美团插件】\n" +
    "- 只提供到点提醒和美团官方入口；不要声称已下单、已支付、已配送。\n" +
    "- 不要虚构满减、配送费或商家库存；需要实时信息时引导用户打开美团 App 确认。\n" +
    "- 用户明确要求「帮我点」时，说明当前没有消费者点餐 API，并给出可复制的点餐清单与链接。",
  chatHint: "可设置外卖用餐提醒、生成美团外卖/到店直达链接；不代下单、不伪造价格。",
  test: async (context: PluginToolContext) => {
    const url = str(context.config.couponApiUrl);
    if (!url) return { ok: true, message: "外卖提醒模式已就绪（未配置自建优惠接口）。" };
    try {
      const items = await readPriceFeed(url);
      return { ok: true, message: `自建优惠接口可用，返回 ${items.length} 条。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
