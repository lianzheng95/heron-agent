/**
 * 大众点评订阅.
 *
 * Dianping's consumer content/review API is not publicly documented for
 * individuals (the business API sits behind Meituan's merchant platform).
 * Heron provides a search/queue reminder with official links and an optional
 * BYO deal feed. It does not scrape reviews or fabricate ratings.
 */
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {
  buildSourceItem,
  clampInt,
  dianpingSearchUrl,
  isWithinClockWindow,
  meituanSearchUrl,
  money,
  parseClock,
  readPriceFeed,
  shanghaiDay,
  str,
  toolOk,
} from "./life/kit.js";

function dianpingLinks(source: Source): string {
  const keyword = str(source.config.keyword) || str(source.config.city) || "附近美食";
  return [
    `- 大众点评搜索「${keyword}」：${dianpingSearchUrl(keyword)}`,
    `- 美团搜索「${keyword}」：${meituanSearchUrl(keyword)}`,
  ].join("\n");
}

async function fetchDianpingSource(source: Source, config: Record<string, unknown>): Promise<ReturnType<typeof buildSourceItem>[]> {
  const keyword = str(source.config.keyword) || "附近美食";
  const city = str(source.config.city) || "本地";
  const budget = clampInt(source.config.budget, 0, 0, 10_000);
  const couponApiUrl = str(source.config.couponApiUrl) || str(config.couponApiUrl);
  const links = dianpingLinks(source);

  if (couponApiUrl) {
    const feeds = await readPriceFeed(couponApiUrl);
    return feeds
      .filter((feed) => feed.price !== undefined && (budget === 0 || feed.price <= budget))
      .slice(0, 5)
      .map((feed) =>
        buildSourceItem({
          externalId: `dianping-deal:${shanghaiDay()}:${feed.title ?? feed.price}:${feed.price}`,
          title: `[点评优惠] ${feed.title || `${city} · ${keyword}`} ${money(feed.price, feed.currency)}`,
          url: feed.url || dianpingSearchUrl(keyword),
          abstract: `${feed.note ? `${feed.note}\n\n` : ""}${links}\n\n优惠信息来自你配置的自建接口；到店前请在点评/美团官方页面确认。`,
          publishedAt: new Date().toISOString(),
        }),
      );
  }

  const remindAt = parseClock(source.config.remindTime, "17:30");
  if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  return [
    buildSourceItem({
      externalId: `dianping-reminder:${shanghaiDay()}`,
      title: `[点评提醒] ${city} · ${keyword}`,
      url: dianpingSearchUrl(keyword),
      abstract:
        `今天想探店或找评价？\n\n${links}\n\n` +
        "说明：大众点评没有面向个人开发者的消费者 API，Heron 不抓取点评内容、也不编造评分/人均；请以官方页面为准。若你有自建优惠接口，可在订阅里填 `couponApiUrl`。",
      publishedAt: new Date().toISOString(),
    }),
  ];
}

export const dianpingPlugin: PluginManifest = {
  id: "dianping",
  name: "大众点评探店订阅",
  description:
    "按关键词/城市订阅探店提醒：每天固定时间给出大众点评与美团搜索直达链接；可接自建优惠接口。不抓取点评、不伪造评分。",
  icon: "🍜",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "想吃的店先收藏成订阅，到点提醒你看评价、领券、出发。",
  setupHint: "免 Key；填城市和关键词即可。真实优惠需自建 couponApiUrl。",
  fields: [
    {
      key: "couponApiUrl",
      label: "默认自建优惠接口（可选）",
      type: "url",
      placeholder: "https://your-proxy.example.com/deals",
    },
  ],
  source: {
    types: ["dianping"],
    label: "探店/美食订阅",
    description: "每天固定时间提醒探店，并给出点评/美团搜索入口；可接自建优惠接口。",
    observe: "poll",
    sourceFields: [
      { key: "city", label: "城市", type: "text", default: "上海", placeholder: "上海" },
      { key: "keyword", label: "关键词（菜系/店名/商圈）", type: "text", required: true, placeholder: "本帮菜 / 静安寺" },
      { key: "remindTime", label: "提醒时间（HH:MM）", type: "text", default: "17:30", placeholder: "17:30" },
      { key: "budget", label: "预算参考（元，0=不限制）", type: "number", default: 0, min: 0, max: 10_000 },
      {
        key: "couponApiUrl",
        label: "自建优惠接口（可选）",
        type: "url",
        placeholder: "https://your-proxy.example.com/deals",
        hint: "返回 {price,title,url,note} 或 {items:[...]}；不填则只做提醒。",
      },
    ],
    fetch: ({ source, config }) => fetchDianpingSource(source, config),
  },
  tools: [
    {
      name: "dianping_search_links",
      keywords: "大众点评",
      label: "生成大众点评搜索链接",
      description:
        "Build official Dianping/Meituan search links for a keyword. Never scrape reviews or invent ratings.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { keyword: { type: "string" } },
        required: ["keyword"],
        additionalProperties: false,
      },
      execute: (_context, args) => {
        const keyword = str(args.keyword) || "附近美食";
        return toolOk(
          `大众点评搜索「${keyword}」：\n- ${dianpingSearchUrl(keyword)}\n- 美团：${meituanSearchUrl(keyword)}\n\n请以官方页面为准；Heron 不抓取点评、不代订座。`,
        );
      },
    },
  ],
  workerInstructions:
    "【大众点评插件】\n" +
    "- 只提供搜索/探店提醒和官方链接；不要编造评分、人均、排队时间或优惠。\n" +
    "- 不抓取点评正文；需要真实评价时引导用户打开点评/美团官方页面。",
  chatHint: "可设置探店提醒、生成大众点评/美团搜索链接；不抓取点评、不伪造评分。",
  test: async () => ({ ok: true, message: "探店提醒模式已就绪（未配置自建优惠接口）。" }),
};
