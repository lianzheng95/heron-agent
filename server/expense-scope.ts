/** Reconcile the recorded month with the union of the visible line items.
 * This produces a conditional estimate, never an approval or a claim that a
 * merchant name is an official expense category. Nothing here persists. */
export type ExpenseLine = {
  stamp: string;
  amount: number;
  fields: string[];
};
export type MonthlySpending = { period: string; spent: number; count: number };
export type ExpenseScope = { period: string; eligible: number; covered: number; own: number; excluded: number };

export function monthlyExpenseScope(
  turns: readonly string[],
  months: readonly MonthlySpending[],
  lines: readonly ExpenseLine[],
): ExpenseScope | undefined {
  const input = turns.at(-1) ?? "";
  if (
    !/报销/.test(input) ||
    !/自付|自费|自担/.test(input) ||
    /跨月|合并|累计|账户|按笔|每笔|每次|比例|假设|若|如果|不算|报销率|部分报销/.test(input)
  )
    return;
  const dates = [...input.matchAll(/(?<!\d)(?:(\d{4})年)?(1[0-2]|0?[1-9])月(?!\d)/g)];
  if (dates.length !== 1) return;
  const [, year, month] = dates[0];
  const matching = months.filter(
    (m) => m.period.endsWith("-" + month.padStart(2, "0")) && (!year || m.period.startsWith(year + "-")),
  );
  if (matching.length !== 1) return;
  const bill = matching[0];
  const limit =
    /[。！？；，,\n]\s*(?:只|仅)报销([\p{Script=Han}]{2,10})[，,]\s*报销(?:上限|限额|封顶)(?:为|是)?\s*(\d{1,8})(?:\.(\d{1,2}))?\s*元(?=[。，,\n；]|$)/gu;
  // Only accept a self-contained instruction now or immediately before an
  // explicit carry-over. Quoting someone else's rule cannot authorize it.
  const current = [...("。" + input).matchAll(limit)];
  const previous = turns.at(-2) ?? "";
  const carry = !current.length && /沿用|仍按|维持|继续按/.test(input);
  const rule = carry ? previous : input;
  const hits = carry ? [...("。" + previous).matchAll(limit)] : current;
  if (
    hits.length !== 1 ||
    /[“”「」"‘’]|假设|如果|取消|撤销|不再(?!查询|检索|查账)|每笔|每次|按笔|按比例|另外|不要|改成|改为|更改|示例|举例|(?:上限|限额|封顶).*?(?:上限|限额|封顶)/s.test(
      rule,
    ) ||
    (carry && /上限|限额|封顶|改成|改为|取消|撤销|不再(?!查询|检索|查账)|仅报|只报|另加|\d\s*元/.test(input))
  )
    return;
  const [, scope, whole, frac = ""] = hits[0];
  if (/和|或|及|除|非|不|全部|所有|以外/.test(scope)) return;
  const cap = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  const unique = new Map<string, ExpenseLine>();
  for (const row of lines) {
    if (!row.stamp.startsWith(bill.period + "-")) continue;
    const key = JSON.stringify([row.stamp, ...row.fields]);
    const old = unique.get(key);
    if (old && old.amount !== row.amount) return;
    unique.set(key, row);
  }
  const entries = [...unique.values()];
  // Incomplete, overlapping, truncated or conflicting details must not
  // silently replace the total. Two identical payments can be ambiguous.
  const sum = (xs: ExpenseLine[]) => xs.reduce((n, v) => n + v.amount, 0);
  if (entries.length !== bill.count || sum(entries) !== bill.spent) return;
  const selected = entries.filter((e) =>
    e.fields.some((f) => f.includes(scope) && !/非|不含|取消|退款/.test(f)),
  );
  if (!selected.length) return;
  const eligible = sum(selected),
    covered = Math.min(cap, eligible);
  return { period: bill.period, eligible, covered, own: eligible - covered, excluded: bill.spent - eligible };
}
