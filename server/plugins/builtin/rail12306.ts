/**
 * 铁路 12306 — train-ticket subscription.
 *
 * 12306 has no documented public developer API, but its public left-ticket
 * query endpoint is read-only and requires no login. Heron treats it as a
 * best-effort public endpoint (not an official SLA): queries may be rate
 * limited, and booking is always handed to the official 12306 site/app.
 */
import type { Source } from "../../types.js";
import type { PluginManifest } from "../types.js";
import {railSample,seatAvailable} from "../../rail-observation.js";
import {
  buildSourceItem,
  clampInt,
  formatRailTickets,
  isValidIsoDate,
  queryRailTickets,
  rail12306Url,
  resolveFutureDate,
  str,
  toolFail,
  toolOk,
  type RailTicket,
} from "./life/kit.js";

function filterTickets(tickets: RailTicket[], seatType: string, minimum: number): RailTicket[] {
  return tickets.filter((ticket) => {
    const value = ticket.seats[seatType];
    return ticket.canBuy && value !== undefined && seatAvailable(value, minimum);
  });
}

function routeSummary(source: Source): string {
  return `${str(source.config.from) || "出发站"} → ${str(source.config.to) || "到达站"}`;
}

async function fetchRailSource(source: Source): Promise<ReturnType<typeof buildSourceItem>[]> {
  const from = str(source.config.from);
  const to = str(source.config.to);
  if (!from || !to) throw new Error("12306 订阅缺少出发站或到达站。");
  const date = resolveFutureDate(source.config.travelDate, 1);
  const seatType = str(source.config.seatType) || "二等座";
  const minimum = clampInt(source.config.minRemaining, 1, 1, 99);
  const result = await queryRailTickets({ from, to, date });
  const matching = filterTickets(result.tickets, seatType, minimum);
  if (matching.length === 0) return [];
  const summary = matching
    .slice(0, 6)
    .map(
      (ticket) =>
        `${ticket.trainCode} ${ticket.departTime}-${ticket.arriveTime} ${seatType}:${ticket.seats[seatType] ?? "?"}`,
    )
    .join("；");
  return [
    buildSourceItem({
      externalId: `rail:${date}:${from}:${to}:${seatType}:${matching.map((ticket) => `${ticket.trainCode}:${ticket.seats[seatType]}`).join(",")}`,
      title: `[火车票] ${from} → ${to} ${date} ${seatType} 有票（${matching.length} 班）`,
      url: rail12306Url(),
      abstract: `${summary}\n\n这是 12306 公开余票查询结果，价格与最终余票以 12306 官方页面为准。购票请前往 12306 或官方 App。`,
      publishedAt: new Date().toISOString(),
    }),
  ];
}

function railToolDate(value: unknown): string {
  const date = str(value);
  return isValidIsoDate(date) ? date : resolveFutureDate(date, 1);
}

export const rail12306Plugin: PluginManifest = {
  id: "rail12306",
  name: "铁路 12306 余票与车票订阅",
  description:
    "用 12306 公开余票查询接口订阅车次：指定出发站、到达站、日期和席别，有票时进入任务中心并提醒。购票仍跳转官方 12306。",
  icon: "🚄",
  category: "source",
  version: "1.0.0",
  defaultEnabled: true,
  value: "节假日前不用反复刷 12306：设好路线和席别，有票自动提醒并给出车次与时刻。",
  setupHint: "免 Key；在「订阅」里填出发站/到达站/日期/席别即可。车站支持中文站名（北京南）或三字码（VNP）。",
  fields: [
    {
      key: "apiBase",
      label: "12306 接口地址（可选）",
      type: "url",
      placeholder: "https://kyfw.12306.cn",
      hint: "默认使用官方公开查询域名；企业代理可改。",
    },
  ],
  source: {
    types: ["rail12306"],
    label: "火车票余票订阅",
    description: "定时查询某条线路的余票，指定席别有票时生成提醒。",
    observe: "poll",
    sourceFields: [
      { key: "from", label: "出发站", type: "text", required: true, placeholder: "北京南 / VNP" },
      { key: "to", label: "到达站", type: "text", required: true, placeholder: "上海虹桥 / AOH" },
      {
        key: "travelDate",
        label: "乘车日期（YYYY-MM-DD，留空=明天）",
        type: "text",
        placeholder: "2026-12-20",
        hint: "只查询未来日期；留空时每次轮询查询明天。",
      },
      {
        key: "seatType",
        label: "席别",
        type: "select",
        default: "二等座",
        options: ["二等座", "一等座", "商务座", "硬卧", "软卧", "硬座", "无座", "动卧"].map((value) => ({
          value,
          label: value,
        })),
      },
      { key: "minRemaining", label: "最少余票数", type: "number", default: 1, min: 1, max: 99 },
    ],
    fetch: ({ source }) => fetchRailSource(source),
  },
  tools: [
    {
      name: "rail_train_search",
      keywords: "12306 高铁 铁路 二等座 一等座 动车 车次 余票",
      label: "查火车票余票",
      description:
        "Query 12306 public left-ticket data for a route/date and return train numbers, times, duration and seat availability. Read-only; never books a ticket.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Departure station name or 12306 telecode, e.g. 北京南 / VNP" },
          to: { type: "string", description: "Arrival station name or 12306 telecode, e.g. 上海虹桥 / AOH" },
          date: { type: "string", description: "Travel date YYYY-MM-DD; defaults to tomorrow" },
          seatType: { type: "string", description: "Optional seat filter, e.g. 二等座" },
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        try {
          const date = railToolDate(args.date);
          const result = await queryRailTickets({
            from: str(args.from),
            to: str(args.to),
            date,
            routeBatch:context.routeBatch,
            exactStations:context.railObservation,
            apiBase: str(context.config.apiBase) || undefined,
          });
          const seatType = str(args.seatType);
          if(context.railObservation&&context.onObservation){
            const route={date,from:str(args.from),to:str(args.to),seatType};
            const observation=railSample(route,result.tickets);
            if(!observation)return toolFail("12306 未返回可核实的完整站对和席别状态。无法确认余票，保留上次成功观测。");
            context.onObservation(observation.sample);
            return toolOk(`12306 ${date} ${route.from} → ${route.to} · ${seatType} · 读取时间 ${observation.sample.items[0].stamp}\n`+
              observation.sample.items.map(x=>x.key+" "+x.value).join(" · ")+"\n"+observation.detail);
          }
          const tickets = seatType ? filterTickets(result.tickets, seatType, 1) : result.tickets;
          // A city query may return other terminals. Present exact station pairs first.
          const station=(s:string)=>result.stations.find(x=>x.code===s)?.name??s.replace(/站$/,"");
          const from=station(str(args.from)),to=station(str(args.to));
          const exact=tickets.filter(x=>x.fromStation===from&&x.toStation===to);
          const selected=exact.length?exact:tickets;
          const coverage=exact.length===tickets.length?"":exact.length?"以下仅列与指定两站完全匹配的车次。\n":"下列车次站名与所选站对并非完全一致，请逐行核实，不能视为指定两站直达。\n";
          return toolOk(
            `${date} ${str(args.from)} → ${str(args.to)}${seatType ? ` · ${seatType}` : ""}\n${coverage}${formatRailTickets(selected)}\n\n数据源：12306 公开余票接口；购票请使用官方渠道。${rail12306Url()}`,
          );
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【铁路 12306 插件】\n" +
    "- 只使用 `rail_train_search` 查询公开余票；不要声称已经锁票、占座或完成支付。\n" +
    "- 余票是动态数据，必须说明查询时间，并提醒用户以 12306 官方页面为准。\n" +
    "- 购票链接固定为 https://www.12306.cn/index/ 。",
  chatHint: "可查询火车票余票、按席别订阅有票提醒；购票需在 12306 官方渠道完成。",
  test: async (context) => {
    try {
      const date = resolveFutureDate("", 1);
      const result = await queryRailTickets({
        from: "北京南",
        to: "上海虹桥",
        date,
        apiBase: str(context.config.apiBase) || undefined,
      });
      return {
        ok: true,
        message: `12306 查询正常（${date} 北京南→上海虹桥，查到 ${result.tickets.length} 班）`,
        detail: { date, trains: result.tickets.length },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  },
};

export type { RailTicket };
