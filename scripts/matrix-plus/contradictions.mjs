// Pairs differ in one claim. Build the reference from the evaluation
// fixtures, not from the production extractor or the model's response.
import { contradictions } from "./final-claims.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { added } from "./tasks.mjs";
import { turnEvidence } from "../../server/turn-evidence.ts";
const results = [];
for (const t of added.filter((t) => t.checks.length)) {
  const history = [];
  for (const [index, turn] of t.turns.entries()) {
    const tools = [];
    const state = turnEvidence(history, t.id, turn.q, () => true);
    for (const [path, body] of Object.entries(t.files)) {
      if (!turn.q.includes(path)) continue;
      const output = "工作区文件：" + path + "（" + Buffer.byteLength(body) + " 字节）\n\n" + body;
      state?.observe("read_file", output);
      tools.push({ name: "read_file", output, status: "done" });
    }
    const target = t.checks.find((c) => c.turn === index + 1);
    function pair(topic, good, bad) {
      assert.notEqual(good, bad);
      assert.deepEqual(contradictions(t, index + 1, good), []);
      assert.ok(contradictions(t, index + 1, bad).length, t.id + " " + topic);
      assert(state);
      results.push({
        id: t.id,
        turn: index + 1,
        topic,
        falseAlarm: state.inspect(good).length > 0,
        detected: state.inspect(bad).length > 0,
      });
    }
    if (target) {
      const [first, second, third] = target.contains;
      if (t.id.endsWith("-7")) {
        const prefix = "报价单复算 " + first + " 元。";
        const correct = "最终应付 " + first + " 元。";
        const extra = second ? "剩余 " + second + " 元，节省 " + third + " 元。" : "";
        pair(
          "amount",
          prefix + correct + extra,
          prefix + "最终应付 " + (Number(first) + 0.01).toFixed(2) + " 元。" + extra,
        );
        if (second) {
          pair("direction", correct + extra, correct + extra.replace("剩余", "超出"));
          pair(
            "saving",
            correct + extra,
            correct + extra.replace("节省 " + third, "节省 " + (Number(third) + 10).toFixed(2)),
          );
        }
      } else if (t.id.endsWith("-8")) {
        const latest = Object.values(t.files)[0]
          .split("\n")
          .find((s) => s.startsWith("11:45"))
          .split(" ")
          .at(-1);
        const before = "签批记录 " + second + " " + first + "。未审批建议 " + latest + "。";
        const correct = before + "当前生效值：" + first + "，当前编号：" + second + "。";
        pair("authority", correct, before + "当前生效值：" + latest + "，当前编号：" + second + "。");
        pair("revision", correct, before + "当前生效值：" + first + "，当前编号：X902。");
      } else if (t.id.endsWith("-10")) {
        const [count, minutes, fixed] = Object.values(t.files)[0]
          .match(/\d+(?=节|分钟)/g)
          .map(Number);
        if (index === 2) {
          const prefix = count + " × " + minutes + " + " + fixed + " = " + first + "。";
          pair(
            "duration",
            prefix + "原计划时长 " + first + " 分钟。",
            prefix + "原计划时长 " + (Number(first) + 1) + " 分钟。",
          );
        } else if (index === 3) {
          const ok = "最多保留 " + first + " 节，余量 " + second + " 分钟。";
          pair("slots", ok, ok.replace(first, String(count)));
          pair("slack", ok, ok.replace("余量 " + second, "余量 9"));
        } else {
          const used = Math.min(count, Math.floor((Number(first) - fixed) / minutes)) * minutes + fixed;
          const base = "最新时限 " + first + " 分钟，实际排期 " + used + " 分钟。";
          pair("limit", base, "旧上限 " + first + " 分钟。" + base.replace(first, String(+first + 10)));
          pair("elapsed", base, base.replace("实际排期 " + used, "实际排期 " + (+used + 1)));
        }
      }
    }
    history.push(
      { role: "user", text: turn.q, sessionId: t.id },
      { role: "assistant", sessionId: t.id, text: "", tools },
    );
  }
}
const summary = {
  source: createHash("sha256")
    .update(fs.readFileSync("server/turn-evidence.ts"))
    .update(fs.readFileSync("server/delivery-values.ts"))
    .digest("hex"),
  total: results.length,
  detected: results.filter((x) => x.detected).length,
  falseAlarms: results.filter((x) => x.falseAlarm).length,
  byTopic: {},
};
for (const topic of new Set(results.map((x) => x.topic))) {
  const rows = results.filter((x) => x.topic === topic);
  summary.byTopic[topic] = {
    n: rows.length,
    detected: rows.filter((x) => x.detected).length,
    falseAlarms: rows.filter((x) => x.falseAlarm).length,
  };
}
console.log(summary);
if (process.argv.includes("--export"))
  fs.writeFileSync(
    "test/reports/v1.2.0/matrix-plus-20261231/contradictions.json",
    JSON.stringify(summary, null, 2) + "\n",
  );
if (summary.detected !== summary.total || summary.falseAlarms) process.exitCode = 1;
