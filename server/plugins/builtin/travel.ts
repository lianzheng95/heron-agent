/**
 * 机票 / 酒店订阅 (flight + hotel).
 *
 * Ctrip/Trip.com do not expose a self-serve consumer price API to individuals.
 * This plugin therefore has two honest modes:
 *
 * 1. Reminder mode (default): once a day at the configured time, hand the user
 *    a ready-to-open search link for the exact route/date.
 * 2. BYO price feed: if the user has their own proxy/price service, point
 *    `priceApiUrl` at it and Heron will raise an alert only when the returned
 *    price is within budget.
 *
 * It never claims a price it did not receive, and never books anything.
 */
import type { Source } from "../../types.js";
import type { PluginManifest, PluginToolContext } from "../types.js";
import {
  addDays,
  buildSourceItem,
  clampInt,
  ctripFlightUrl,
  ctripHotelUrl,
  isWithinClockWindow,
  isValidIsoDate,
  meituanHotelUrl,
  money,
  parseClock,
  readPriceFeed,
  shanghaiDay,
  str,
  toolFail,
  toolOk,
  tripFlightUrl,
  type PriceFeedItem,
} from "./life/kit.js";

function kindOf(source: Source): "flight" | "hotel" {
  return str(source.config.kind) === "hotel" ? "hotel" : "flight";
}

// A requested date is part of the route, even for an archival query.
// Synthesize dates only when omitted. Never slide a fixed booking forward.
function travelDate(raw:unknown,fallback:string){
  if(raw===undefined||raw==="")return fallback;
  if(!isValidIsoDate(raw))throw Error("日期须为有效的 YYYY-MM-DD");
  return str(raw);
}

function dateNote(date:string){
  return date<shanghaiDay()?"所选日期已过去，仅保留原日期生成链接，无法确认历史价格或库存。":"";
}

function stayDates(input:Record<string,unknown>){
  const checkIn=travelDate(input.checkIn,addDays(shanghaiDay(),3));
  const checkOut=travelDate(input.checkOut,addDays(checkIn,2));
  if(checkOut<=checkIn)throw Error("离店日期必须晚于入住日期");
  return {checkIn,checkOut};
}

function flightRoute(source: Source): { from: string; to: string; date: string } {
  return {
    from: str(source.config.from) || "北京",
    to: str(source.config.to) || "上海",
    date: travelDate(source.config.departDate,addDays(shanghaiDay(),3)),
  };
}

function hotelStay(source: Source): { city: string; checkIn: string; checkOut: string } {
  return { city: str(source.config.city) || "上海", ...stayDates(source.config) };
}

export function travelSearchLinks(source: Source): string {
  if (kindOf(source) === "hotel") {
    const { city, checkIn, checkOut } = hotelStay(source);
    return [
      `- 携程酒店：${ctripHotelUrl(city, checkIn, checkOut)}`,
      `- 美团酒店：${meituanHotelUrl(city, checkIn, checkOut)}`,
    ].join("\n");
  }
  const { from, to, date } = flightRoute(source);
  return [
    `- 携程机票：${ctripFlightUrl(from, to, date)}`,
    `- Trip.com：${tripFlightUrl(from, to, date)}`,
  ].join("\n");
}

function feedItemToSourceItem(
  feed: PriceFeedItem,
  source: Source,
  fallbackTitle: string,
  fallbackUrl: string,
  budget: number,
): ReturnType<typeof buildSourceItem> | undefined {
  if (feed.price === undefined || feed.price > budget) return undefined;
  const title = feed.title || fallbackTitle;
  return buildSourceItem({
    externalId: `travel:${kindOf(source)}:${shanghaiDay()}:${feed.price}:${title}`,
    title: `[机酒降价] ${title} ${money(feed.price, feed.currency)}（预算 ¥${budget}）`,
    url: feed.url || fallbackUrl,
    abstract: `${feed.note ? `${feed.note}\n\n` : ""}自建价格接口返回 ${money(feed.price, feed.currency)}，低于预算 ¥${budget}。价格与库存以预订页面为准；Heron 不会自动下单。`,
    publishedAt: new Date().toISOString(),
  });
}

async function fetchTravelSource(source: Source, config: Record<string, unknown>): Promise<ReturnType<typeof buildSourceItem>[]> {
  const kind = kindOf(source);
  const budget = clampInt(source.config.budget, 0, 0, 1_000_000);
  const priceApiUrl = str(source.config.priceApiUrl) || str(config.priceApiUrl);
  let fallbackTitle:string,fallbackUrl:string;
  if(kind==="hotel"){
    const stay=hotelStay(source);
    if(stay.checkIn<shanghaiDay())return [];
    fallbackUrl=ctripHotelUrl(stay.city,stay.checkIn,stay.checkOut);
    fallbackTitle=`酒店 ${stay.city} ${stay.checkIn} 入住`;
  }else{
    const route=flightRoute(source);
    if(route.date<shanghaiDay())return [];
    fallbackUrl=ctripFlightUrl(route.from,route.to,route.date);
    fallbackTitle=`机票 ${route.from} → ${route.to} ${route.date}`;
  }

  if (priceApiUrl) {
    const feeds = await readPriceFeed(priceApiUrl);
    return feeds
      .map((feed) => feedItemToSourceItem(feed, source, fallbackTitle, fallbackUrl, budget || Number.MAX_SAFE_INTEGER))
      .filter((item): item is ReturnType<typeof buildSourceItem> => Boolean(item));
  }

  // Reminder mode: one item per day, only inside the configured reminder window.
  const remindAt = parseClock(source.config.remindTime, "09:00");
  if (!isWithinClockWindow(new Date(), remindAt.text, 45)) return [];
  const links = travelSearchLinks(source);
  return [
    buildSourceItem({
      externalId: `travel-reminder:${kind}:${shanghaiDay()}`,
      title: `[${kind === "hotel" ? "酒店" : "机票"}提醒] ${fallbackTitle}`,
      url: fallbackUrl,
      abstract:
        `今天可以看看 ${fallbackTitle} 的价格了。\n\n${links}\n\n` +
        "说明：携程/Trip.com 未向个人开发者开放实时价格 API，所以这条是「查价提醒」，不是编造的价格。若你有自建价格接口，可在订阅里填 `priceApiUrl` 实现真正的降价提醒。Heron 不会自动下单。",
      publishedAt: new Date().toISOString(),
    }),
  ];
}

function travelLinksTool(context: PluginToolContext, args: Record<string, unknown>) {
  const kind = str(args.kind) === "hotel" ? "hotel" : "flight";
  if (kind === "hotel") {
    const city = str(args.city) || str(context.config.defaultCity) || "上海";
    const {checkIn,checkOut}=stayDates(args);
    return toolOk(
      `酒店查询链接（${city} ${checkIn} → ${checkOut}）：\n- 携程酒店：${ctripHotelUrl(city, checkIn, checkOut)}\n- 美团酒店：${meituanHotelUrl(city, checkIn, checkOut)}\n\n${dateNote(checkIn)}请在官方页面确认实时价格与可订房型；Heron 不会代下单。`,
    );
  }
  const from = str(args.from) || "北京";
  const to = str(args.to) || "上海";
  const date = travelDate(args.date,addDays(shanghaiDay(),3));
  return toolOk(
    `机票查询链接（${from} → ${to}，${date}）：\n- 携程机票：${ctripFlightUrl(from, to, date)}\n- Trip.com：${tripFlightUrl(from, to, date)}\n\n${dateNote(date)}请在官方页面确认实时价格与退改规则；Heron 不会代下单。`,
  );
}

export const travelPlugin: PluginManifest = {
  id: "travel",
  name: "机票与酒店订阅",
  description:
    "订阅机票/酒店行程：每天固定时间提醒查价，或接入你自己的价格接口做真实降价提醒；给出携程/Trip.com/美团的直达搜索链接，不伪造价格、不代下单。",
  icon: "✈️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "把「该查机票/酒店了」变成一条准时、带直达链接的提醒；有自建价格服务时还能自动比价。",
  setupHint: "提醒模式免 Key；真实降价提醒需要在订阅里填自己的 priceApiUrl（返回 {price,title,url} 的 JSON）。",
  fields: [
    {
      key: "defaultCity",
      label: "默认酒店城市（可选）",
      type: "text",
      placeholder: "上海",
      hint: "对话里问酒店链接时使用。",
    },
    {
      key: "priceApiUrl",
      label: "默认自建价格接口（可选）",
      type: "url",
      placeholder: "https://your-proxy.example.com/flight-price",
      hint: "订阅未单独填写 priceApiUrl 时使用。",
    },
  ],
  source: {
    types: ["flight_hotel"],
    label: "机票 / 酒店订阅",
    description: "按行程日期做每日查价提醒，或轮询自建价格接口并在预算内提醒。",
    observe: "poll",
    sourceFields: [
      {
        key: "kind",
        label: "类型",
        type: "select",
        default: "flight",
        options: [
          { value: "flight", label: "机票" },
          { value: "hotel", label: "酒店" },
        ],
      },
      { key: "from", label: "出发城市（机票）", type: "text", placeholder: "北京" },
      { key: "to", label: "到达城市（机票）", type: "text", placeholder: "上海" },
      { key: "departDate", label: "出发日期（YYYY-MM-DD，留空=3 天后）", type: "text", placeholder: "2026-12-20" },
      { key: "city", label: "酒店城市", type: "text", placeholder: "上海" },
      { key: "checkIn", label: "入住日期", type: "text", placeholder: "2026-12-20" },
      { key: "checkOut", label: "离店日期", type: "text", placeholder: "2026-12-22" },
      { key: "budget", label: "预算上限（元，0=只看提醒）", type: "number", default: 0, min: 0, max: 1_000_000 },
      { key: "remindTime", label: "每日提醒时间（HH:MM）", type: "text", default: "09:00", placeholder: "09:00" },
      {
        key: "priceApiUrl",
        label: "自建价格接口（可选）",
        type: "url",
        placeholder: "https://your-proxy.example.com/flight-price?from=PEK&to=SHA",
        hint: "返回 {price, title, url, currency, note} 或 {items:[...]}；不填则只做查价提醒。",
      },
    ],
    fetch: ({ source, config }) => fetchTravelSource(source, config),
  },
  tools: [
    {
      name: "travel_search_links",
      keywords: "酒店 机票 航班 住宿",
      label: "生成机票/酒店查询链接",
      description:
        "Build exact Ctrip/Trip.com/Meituan search links for a flight route or hotel stay. Use this instead of inventing prices when no price API is configured.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["flight", "hotel"] },
          from: { type: "string" },
          to: { type: "string" },
          date: { type: "string", description: "Flight date YYYY-MM-DD" },
          city: { type: "string", description: "Hotel city" },
          checkIn: { type: "string" },
          checkOut: { type: "string" },
        },
        additionalProperties: false,
      },
      execute: (context, args) => {
        try{return travelLinksTool(context,args);}
        catch(e){return toolFail(e instanceof Error?e.message:"无法生成查询链接");}
      },
    },
    {
      name: "travel_price_feed_status",
      label: "检查自建价格接口",
      description: "仅核实是否配置机票/酒店价格源时传 configOnly=true，只读本地设置。检查接口可用性或价格条数时才联网探测。不创建订阅。",
      risk: "read",
      parameters: {
        type: "object",
        properties: { configOnly: { type: "boolean", description: "只查配置，不连接价格源" } },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const url = str(context.config.priceApiUrl);
        if (args?.configOnly === true) {
          return toolOk("自建价格接口" + (url ? "已配置" : "未配置") + "。仅查本地配置，未联网，未验证可用性或价格。");
        }
        if (!url) {
          return toolFail("尚未配置自建价格接口 priceApiUrl；当前只能提供查价提醒和官方搜索链接。");
        }
        try {
          const items = await readPriceFeed(url);
          return toolOk(`自建价格接口可用，返回 ${items.length} 条价格。`);
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【机票/酒店插件】\n" +
    "- 没有实时价格来源时，只能给「查价提醒 + 官方搜索链接」，绝对不能编造票价、房态或库存。\n" +
    "- 任何预订都要用户自己在携程/Trip.com/美团官方页面确认并完成；不要声称已经下单或占座。\n" +
    "- 有自建价格接口时，明确标注价格来自用户自己的接口，并提示以官方页面为准。",
  chatHint: "可生成机票/酒店直达搜索链接、订阅每日查价提醒；不代下单、不伪造实时价格。",
  test: async (context) => {
    const url = str(context.config.priceApiUrl);
    if (!url) {
      return { ok: true, message: "查价提醒模式已就绪（未配置自建价格接口；不提供实时价格）。" };
    }
    try {
      const items = await readPriceFeed(url);
      return { ok: true, message: `自建价格接口可用，返回 ${items.length} 条价格。` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};
