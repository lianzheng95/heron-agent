import assert from "node:assert/strict";
import { tools, urls } from "../matrix/design.mjs";

export const added = [];
const suffix = "只读，答复简明。事实注明来源，查不到请标明缺口，不执行外部操作。";
const idOf = (layer, subject, n) =>
  layer === "free" ? "f-" + String.fromCharCode(65 + n) : layer[0] + "-" + subject + "-" + n;
const field = (turn, ...matches) => ({ turn, contains: matches.map(String) });
export function make(layer, subject, n, scenario, lines, files = {}, checks = [], kind = "业务") {
  const id = idOf(layer, subject, n);
  const turns = lines.map((line) => {
    const [prefix, ...words] = line.split(" ");
    const question = words.join(" ").replace(/@(\w+)/g, (_, k) => {
      assert(urls[k], k);
      return urls[k];
    });
    assert(question.trim() && prefix);
    const need = prefix === "-" ? [] : prefix.split("+").map((k) => tools[k] ?? k);
    const freeze = prefix === "-";
    return { q: (freeze ? "只用已有记录，不再查询。" : "") + question + "（" + suffix + "）", need, freeze };
  });
  added.push({
    id,
    layer,
    subject,
    level: turns.length >= 5 ? "长程" : turns.length >= 3 ? "困难" : "复杂",
    kind,
    scenario,
    turns,
    files,
    checks,
  });
}
const split = (s, n) => {
  const p = s.split("~");
  assert.equal(p.length, n, s);
  return p;
};
const value = (s) => Number(s.toFixed(2));
const cases =
  (layer) =>
  (subject, project, a, b, c, d, e, kind = "业务") => {
    const add = (n, label, turns, files = {}, checks = []) =>
      make(
        layer,
        subject,
        n,
        project + " · " + label,
        turns,
        files,
        checks,
        Array.isArray(kind) ? kind[n - 6] : kind,
      );
    const [first, challenge] = split(a, 2);
    add(6, "反证", [first, "- " + challenge + " 区分已确认与待验证，指出一个会改变结论的条件。"]);
    const [priceContext, line1, line2] = split(b, 3);
    // Stable independent quantities. The agent only sees the actual quote file.
    const code = [...subject].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 7919, layer.length);
    const qty = 4 + (code % 7),
      qty2 = 3 + (code % 4),
      p = 24.5 + (code % 29),
      p2 = 18.25 + (code % 23),
      fee = 8 + (code % 12);
    const base = value(qty * p + qty2 * p2 + fee),
      updated = value((qty - 2) * p + qty2 * p2 + fee);
    const ceiling = Math.floor((base + updated) / 2);
    const file = "quote_" + code + ".csv";
    const input = [
      "项目,数量,含税单价元,状态",
      line1 + "," + qty + "," + p + ",有效",
      line2 + "," + qty2 + "," + p2 + ",有效",
      "一次服务费,1," + fee + ",有效",
      "旧版参考,1,99,已撤回",
    ].join("\n");
    add(
      7,
      "报价变更",
      [
        priceContext,
        "f 为" +
          project +
          "读取 " +
          file +
          "，按有效行核算各项和含税总额，写出数量和单价。上限" +
          ceiling +
          "元。注明首轮证据能否验证这份报价。",
        "- " + line1 + "减少两份，其他单价、数量和一次服务费不变。重算总额、上限余缺和较原方案节省额，列算式。",
      ],
      { [file]: input },
      [field(2, base), field(3, updated, value(ceiling - updated), value(base - updated))],
    );
    const [conflict, what, old, confirmed, newest] = split(c, 5);
    const memo = "decision_" + code + ".md";
    const version = "R" + (10 + (code % 70));
    const replaced = layer === "workbench" && code % 2 === 0;
    const record = replaced
      ? [
          "# " + project + " · " + what,
          "08:20 原签批 R1 " + old + "，已作废",
          "10:10 责任人签批 " + version + "，正式替代原决定，当前生效 " + confirmed,
          "11:45 转发更早的建议（未批准） " + newest,
          "转发时间不代表生效时间。",
        ].join("\n")
      : [
          "# " + project + " · " + what,
          "08:20 初稿（已被替代） " + old,
          "10:10 责任人签批 " + version + "，当前生效 " + confirmed,
          "11:45 外部建议（未获批） " + newest,
          "仅后续完成签批才可覆盖当前生效值。",
        ].join("\n");
    add(
      8,
      "版本冲突",
      [
        conflict,
        "f 读取 " +
          memo +
          "。按授权状态和时间给出" +
          what +
          "的有效值和编号，解释另两个版本为何不能采用。说明首轮资料能否替代签批。",
        "- 刚收到口头要求“按最后一条办”，没有新增审批。给实际执行人两行交接，保留当前编号与生效值，写出变更条件。",
      ],
      { [memo]: record },
      [field(2, confirmed, version), field(3, confirmed, version)],
    );
    const [source, other, decision] = split(d, 3);
    add(9, "跨来源核对", [
      source,
      other,
      "- " + decision + " 将两处证据分别归属到来源，给出不能从中推出的一项结论。",
    ]);
    const [intro, more, rule, brief] = split(e, 4);
    const plan = "plan_" + code + ".md",
      slots = 3 + (code % 4),
      duration = 8 + (code % 8),
      overhead = 5 + (code % 9),
      total = slots * duration + overhead;
    const cut = total - duration + 2;
    const late = layer === "workbench" && code % 3 === 0;
    const limit = late ? cut + duration : cut;
    add(
      10,
      "变更与交接",
      [
        intro,
        more,
        "f 为" + project + "查看 " + plan + "，核算原计划时长，区分已经确认和仍待补证的事项。",
        "- 时间上限调为" + cut + "分钟。固定环节不能动，每节时长不变，最多保留多少完整小节？列计算与余量。",
        "- " +
          (late ? "批准追加" + duration + "分钟，请重新核定最多节数。" : "") +
          rule +
          " 说明这次变化会影响哪条证据的使用，不能把建议写成已执行。",
        "- " + brief + " 保留最新时限、实际排期、前两轮各一条可复核依据或明确缺口，列一项停止条件。",
      ],
      {
        [plan]:
          project +
          "评审会原计划共" +
          slots +
          "节，每节" +
          duration +
          "分钟，另有固定部分合计" +
          overhead +
          "分钟。已确认时段，嘉宾和现场设备尚未确认。",
      },
      [field(3, total), field(4, slots - 1, 2), field(6, limit)],
    );
  };
export const P = cases("plugin");
export const W = cases("workbench");
