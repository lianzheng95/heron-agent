import { chatExamples } from "./chat-examples.js";

// Offline illustrations only. Never substitute one for a failed model response.
const previews = [
  "| 负责人 | 事项 | 期限 |\n| --- | --- | --- |\n| 小林 | 交设计稿 | 周三 |\n| 小周 | 完成验收 | 周五 |\n| 待定 | 培训 | 待定 |",
  "总支出 **5830 元**，剩余 **2170 元**。\n\n- 支出合计为 3200 + 1650 + 980 = 5830 元。\n- 剩余预算为 8000 − 5830 = 2170 元。",
  "您好，很抱歉今天无法交付。为确保数据准确，我们还需要两天复核，会在周五前把结果发给您。感谢您的理解。",
  "建议选乙。报价 1150 元，比预算上限低 50 元，周四能交货。甲虽然便宜 170 元，但周五才能交货，晚了一天。",
];
export function demoExample(message: string) {
  const text = previews[chatExamples.findIndex(example => example.message === message)];
  return text ? "**预设示例 · 未调用模型**\n\n" + text + "\n\n连接模型后，可以替换材料再试。" : undefined;
}
