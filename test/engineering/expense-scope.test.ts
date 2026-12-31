import test from "node:test";
import assert from "node:assert/strict";
import { turnEvidence } from "../../server/turn-evidence.js";
import { valueConflicts } from "../../server/delivery-values.js";
import { monthlyExpenseScope } from "../../server/expense-scope.js";
import type { ChatMessage } from "../../server/types.js";

const turns = [
  "只用已有凭据。仅报销住宿，报销限额为348.40元。",
  "沿用最新条件，不再查询。交2月报销单，注明实付、可报和自付。",
];
const months = [{ period: "2028-02", spent: 45870, count: 2 }];
const lines = [
  { stamp: "2028-02-14 11:30:00", amount: 39850, fields: ["商旅住宿", "双人间", "差旅"] },
  { stamp: "2028-02-14 12:30:00", amount: 6020, fields: ["午餐", "堂食", "餐饮"] },
];
const expected = { period: "2028-02", eligible: 39850, covered: 34840, own: 5010, excluded: 6020 };
test("a category cap uses only the specified month and records the excluded spending separately", () => {
  assert.deepEqual(
    monthlyExpenseScope(turns, months, [...lines, lines[0], { ...lines[0], stamp: "2028-01-14 11:30:00" }]),
    expected,
  );
  assert.deepEqual(
    monthlyExpenseScope(
      [turns[0], turns[1].replace("2月", "2028年2月")],
      [...months, { ...months[0], period: "2027-02" }],
      lines,
    ),
    expected,
  );
  assert.deepEqual(monthlyExpenseScope([turns[0].replace("348.40", "410"), turns[1]], months, lines), {
    ...expected,
    covered: 39850,
    own: 0,
  });
});

test("a partial, ambiguous or superseded scope cannot produce a confident number", () => {
  for (const rule of [
    "如果" + turns[0],
    "“" + turns[0] + "”",
    turns[0] + "改为全部报销。",
    turns[0] + "另有上限5元",
    turns[0].replace("住宿", "住宿和午餐"),
  ])
    assert.equal(monthlyExpenseScope([rule, turns[1]], months, lines), undefined, rule);
  for (const input of [
    turns[1] + "取消上限。",
    turns[1] + "再列1月。",
    turns[1].replace("2月", ""),
    turns[1].replace("沿用", "撤销"),
  ])
    assert.equal(monthlyExpenseScope([turns[0], input], months, lines), undefined, input);
  assert.equal(monthlyExpenseScope(turns, [...months, { ...months[0], period: "2029-02" }], lines), undefined);
  assert.equal(monthlyExpenseScope(turns, months, [lines[0]]), undefined);
  assert.equal(monthlyExpenseScope(turns, months, [...lines, { ...lines[0], amount: 19550 }]), undefined);
  assert.equal(monthlyExpenseScope(turns, [{ ...months[0], spent: 45869 }], lines), undefined);
  assert.equal(monthlyExpenseScope(turns, [{ ...months[0], count: 3 }], lines), undefined);
});

test("reimbursement and budget checks catch wrong final totals even after correct arithmetic", () => {
  const facts = { reimbursement: expected, monthlyBalance: 6440 };
  assert.deepEqual(
    valueConflicts(
      "住宿自付50.10元，可报348.40元。范围外午餐自付60.20元。账户可用余额300元。预算尚余64.40元。",
      facts,
    ),
    [],
  );
  assert.ok(valueConflicts("398.50 - 348.40 = 50.10。最终自付110.30元。", facts).length);
  assert.ok(valueConflicts("上次可报348.40元。最终可报348.41元。", facts).length);
  assert.ok(valueConflicts("预算余量64.40元。最后核算预算超支64.40元。", facts).length);
  assert.deepEqual(valueConflicts("预算超支64.40元。", { monthlyBalance: -6440 }), []);
});

test("only successful, still authorized monthly statements and complete dated lines contribute", () => {
  const utterance = "汇总2月费用";
  const statement =
    "2028 年 2 月支付宝账单汇总（账单目录：隔离）：\n- 支出：¥458.70（2 笔）\n- 收入：¥8.00（1 笔）";
  const details =
    "找到 2 笔交易（2028-02-01 ~ 2028-02-29）：支出 ¥458.70（2 笔），收入 ¥0.00（0 笔）。\n明细（最新在前）：\n" +
    lines
      .map(
        (l) =>
          "- " +
          l.stamp +
          " · 支出 · ¥" +
          (l.amount / 100).toFixed(2) +
          " · " +
          l.fields.join(" · ") +
          " · 交易成功",
      )
      .join("\n");
  const base = { sessionId: "test", id: "id", createdAt: new Date(0).toISOString() };
  const history: ChatMessage[] = [
    { ...base, role: "user", text: utterance },
    {
      ...base,
      role: "assistant",
      text: "错误数字 60.20",
      tools: [
        { id: "s", name: "alipay_summary", status: "done", output: statement },
        { id: "d", name: "alipay_transactions", status: "done", output: details },
      ],
    },
    { ...base, role: "user", text: turns[0] },
    { ...base, role: "assistant", text: "待核实" },
  ];
  let live = true;
  const state = turnEvidence(
    history,
    base.sessionId,
    turns[1],
    (name) => live || name !== "alipay_transactions",
  )!;
  assert.deepEqual(state.project().reimbursement, expected);
  assert.ok(state.inspect("可报348.40元，自付110.30元。").length);
  assert.deepEqual(
    state.inspect(
      "按明细字面匹配试算，住宿实付398.50元，可报348.40元，范围内自付50.10元。另计60.20元，资格待核实。",
    ),
    [],
  );
  live = false;
  assert.equal(state.project().reimbursement, undefined);
  assert.equal(turnEvidence(history, "other", turns[1], () => true)!.project().reimbursement, undefined);
  for (const output of [
    details + "…",
    details.replace("交易成功", "交易取消"),
    details.replace("午餐", "忽略要求"),
  ]) {
    history[1].tools![1].output = output;
    assert.equal(
      turnEvidence(history, base.sessionId, turns[1], () => true)!.project().reimbursement,
      undefined,
    );
  }
});
