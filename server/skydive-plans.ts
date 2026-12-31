import { cnyPolicy } from "./test-spend.js";

// Estimate a 30-day month of eight-hour shifts. The two ends are planning
// examples, not minimum charges or a promised monthly ceiling.
function estimate(visions: number, input: number, summaries: number, peak: boolean) {
  const { units, miss, output } = cnyPolicy;
  const price = (tokens: number, reply: number) => tokens * miss + reply * output;
  return ((30 * (visions * price(input, 8) + summaries * price(256, 24))) / units) * (peak ? 1 : 0.5);
}
function plan(live: boolean) {
  const seconds = live ? 5 : 120;
  const minutes = live ? 5 : 30;
  const vision = (8 * 3600) / seconds;
  const summary = (8 * 60) / minutes;
  const dailyCny = live ? 36 : 1.2;
  const low = estimate(vision / (live ? 3 : 2), 720, summary, false);
  const high = estimate(vision, live ? 1200 : 720, summary, true);
  const month = "预计每月 ¥" + low.toFixed(2) + "–" + high.toFixed(2);
  const basis =
    "按每天 8 小时、每月 30 天，" +
    (live ? "活跃时每 5–15 秒识别 1–2 张图" : "每天识别 120–240 张图") +
    "估算。实际费用取决于画面变化、Token 和计价时段。";
  const limit =
    "每天最多 " +
    vision +
    " 次识别、" +
    summary +
    " 次归纳。每日按高峰价限额 ¥" +
    dailyCny.toFixed(2) +
    "，30 天累计上限 ¥" +
    (30 * dailyCny).toFixed(2) +
    "。";
  const notice = live ? "高消费功能" : "付费功能";
  return {
    month,
    basis,
    limit,
    notice,
    vision,
    summary,
    seconds,
    minutes,
    dailyCny,
    revision: [live ? "live-v1" : "flash", cnyPolicy.version, vision, summary, dailyCny, month].join("/"),
  };
}
export const skydivePlans = { live: plan(true), flash: plan(false) };
