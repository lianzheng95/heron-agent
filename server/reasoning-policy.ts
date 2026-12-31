// For optional adaptive evaluations. The default chat policy is unchanged.
// Keep the registered model's normal reasoning level for calculations,
// reconciliation and handoffs with explicit changes of scope.
export function reviewNeedsReasoning(request: string) {
  const text = request.slice(0, 1200);
  return /合计|核算|计算|重算|算式|折合|折算|换算|差额|余款|余量|余缺|结余|余额|封顶|打.折|环比|每人|每车|有效值|交接|移交|时限|排期|同一来源|冲突|互证|修订|最新约束|停止条件|变更条件|原计划|最多保留|证据强弱|分母|极差/.test(
    text,
  );
}
