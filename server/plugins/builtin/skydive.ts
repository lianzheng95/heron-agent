import { canShareSkydive, skydiveReport } from "../../skydive.js";
import type { PluginManifest } from "../types.js";

const accessOnly = {
  type: "boolean",
  description: "仅当用户核实能否读取、是否授权时设为 true。只检查对话共享权限，不读活动记录，不能证明有数据。需要具体数值或分析时不要设置。",
};

export const skydivePlugin: PluginManifest = {
  id: "skydive",
  name: "Open Skydive · 桌面活动",
  icon: "🪂",
  category: "always-on",
  version: "1.0.0",
  defaultEnabled: false,
  fields: [],
  description:
    "在 Windows 桌面端按授权统计前台应用、切换和活动时段。默认本地汇总，可单独授权 DeepSeek 云端识别。",
  setupHint: "在「Always-on · 活动画像」工作台勾选应用并确认开始。允许对话使用汇总需另行开启。",
  chatHint: "经授权可查询本人的桌面活动汇总与七日习惯证据。工具无法开始观察。",
  workerInstructions:
    "活动数据仅覆盖用户选中的应用。注明统计日期和缺失，不推断效率、心理状态或人格，不自动写入记忆。",
  tools: [
    {
      name: "skydive_activity",
      label: "回顾桌面活动",
      risk: "read",
      keywords: "我今天做了什么 桌面活动 应用使用时间 电脑 时间分配 切换 昨天 复盘",
      description: "按本地日期查询已授权应用的活动秒数、时段和切换统计。可查最近 30 天，默认今天。",
      parameters: {
        type: "object",
        properties: { accessOnly, day: { type: "string", description: "YYYY-MM-DD，本地日期" } },
        additionalProperties: false,
      },
      execute: ({ store }, args) => readSummary(store, false, args.day, args.accessOnly),
    },
    {
      name: "skydive_patterns",
      label: "查看一周习惯证据",
      risk: "read",
      keywords: "工作节奏 桌面使用习惯 工作风格 活跃时段 活动画像 周回顾",
      description: "读取最近七天的应用类别、活跃时段与待本人确认的习惯建议及依据。",
      parameters: { type: "object", properties: { accessOnly }, additionalProperties: false },
      execute: ({ store }, args) => readSummary(store, true, undefined, args?.accessOnly),
    },
  ],
};

function readSummary(store: import("../../store.js").Store, weekly: boolean, day?: unknown, probe?: unknown) {
  try {
    const allowed = canShareSkydive(store);
    if (probe !== undefined && typeof probe !== "boolean") throw Error("accessOnly 只能为布尔值");
    // This path must not initialize the observation tables or read/prune rows.
    if (probe === true) {
      const scope = weekly ? "七日习惯汇总" : "单日活动汇总";
      const text = "仅检查对话共享权限（" + scope + "）：" + (allowed ? "已授权" : "未授权，不能读取") +
        "。未访问任何活动记录，无法判断是否存在数据或覆盖是否充分。";
      return { content: [{ type: "text" as const, text }] };
    }
    if (!allowed) throw Error("未授权对话读取活动汇总。请本人在活动画像工作台设置。");
    if (day !== undefined && (typeof day !== "string" || !day)) throw Error("日期请用 YYYY-MM-DD");
    const r = skydiveReport(store, day);
    const data = weekly
      ? {
          end: r.today,
          days: 7,
          validDays: r.validDays,
          week: r.week,
          suggestions: r.suggestions,
          temporary: r.temporary,
          pending: r.pending,
        }
      : { day: r.day, ...r.daily };
    return {
      content: [
        {
          type: "text" as const,
          text:
            "只覆盖所选应用。单位秒，hours 从本地 0 时起。有效日 ≥ 20 分钟。视觉样本数不代表时长，归纳仅覆盖采样时段。空白表示未观测，不代表没有活动。temporary 为可能的临时任务，pending 为证据不足的活动，均不可推断为长期习惯。建议待确认。\n" +
            JSON.stringify(data),
        },
      ],
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: error instanceof Error ? error.message : "无法读取活动" }],
    };
  }
}
