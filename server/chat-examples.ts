import { textMaterialPrompt } from "./workbench/brief.js";

// The UI shows both fields. Only the existing material boundary is added on send.
export const chatExamples = [
  {
    request: "把会议记录整理成表格，列出负责人、事项和期限，缺项标为待定。",
    material: "小林周三交设计稿，小周周五完成验收。培训还没定时间和负责人。",
  },
  {
    request: "核算活动开支，列出总支出和剩余预算。",
    material: "预算 8000 元。场地 3200 元，物料 1650 元，茶歇 980 元。",
  },
  {
    request: "把原话改成一条礼貌的客户回复，保留原因和期限，不加新承诺。",
    material: "今天交不了。数据还得复核两天，周五前给你结果。",
  },
  {
    request: "比较两个印刷方案，选出满足要求的一家并说明原因。",
    material: "预算上限 1200 元，最迟周四交货。甲报价 980 元，周五交货。乙报价 1150 元，周四交货。",
  },
].map(({ request, material }) => ({ request, material, message: textMaterialPrompt(request, material) }));
