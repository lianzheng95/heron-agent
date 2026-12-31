import test from "node:test";
import assert from "node:assert/strict";
import { hasEvidenceValue, valueConflicts } from "../../server/delivery-values.js";
const quote = { money: { due: 95875, saving: 2050, balance: 4125 } };
const schedule = { timing: { original: 85, limit: 70, count: 3, used: 65, slack: 5 } };
const confirmed = { decision: { value: "5分钟", revision: "V12" } };

test("a correct intermediate amount does not certify the final charge or the budget direction", () => {
  assert.equal(valueConflicts("复算 958.75。最终应付：¥958.76。", quote).length, 1);
  assert.equal(valueConflicts("实际应付 958.75 元，超出预算 41.25 元。", quote).length, 1);
  assert.equal(valueConflicts("实际应付 958.75 元，节省 20.51 元。", quote).length, 1);
  assert.deepEqual(
    valueConflicts("之前总额979.25元，最终应付 958.75 元，剩余 41.25 元，节省 20.50 元。", quote),
    [],
  );
  assert.deepEqual(valueConflicts("1000 - 958.75 = 41.25元。若另加税，实际应付 980元。", quote), []);
  assert.deepEqual(valueConflicts("余量 3 分钟。", quote), []);
  assert.deepEqual(valueConflicts("原价 ¥979.25。最终应付 979.25 - 20.50 = 958.75元。", quote), []);
});
test("duration, capacity and budget are not interchangeable", () => {
  assert.equal(valueConflicts("时间上限70分钟，最多保留4节，实际排期65分钟。", schedule).length, 1);
  assert.equal(valueConflicts("最新时限70分钟，实际排期85分钟，剩余5分钟。", schedule).length, 1);
  assert.deepEqual(
    valueConflicts("原时长85分钟，最新时限70分钟。最多保留3节，实际用时65分钟，剩余5分钟。", schedule),
    [],
  );
  assert.deepEqual(valueConflicts("原方案固定预算为490元，余额20元。", schedule), []);
});
test("approval checks preserve identifier and quantity boundaries", () => {
  for (const [s, v] of [
    ["编号 V120", "V12"],
    ["A5", "5分钟"],
    ["时限 15分钟", "5分钟"],
    ["0.5分钟", "5分钟"],
    ["¥196.8", "96.8"],
  ])
    assert.equal(hasEvidenceValue(s, v), false);
  for (const [s, v] of [
    ["5 分钟", "5分钟"],
    ["Ｖ１２", "V12"],
    ["合计¥1,005.00", "1005"],
    ["1.10元", "1.1"],
  ])
    assert.ok(hasEvidenceValue(s, v));
  assert.equal(valueConflicts("V12 已批准 5 分钟。当前生效值：15分钟。", confirmed).length, 1);
  assert.equal(valueConflicts("V12 已批准 5 分钟。现行编号：V120。", confirmed).length, 1);
  assert.deepEqual(valueConflicts("旧版建议15分钟。当前生效值：5分钟，当前编号为V12。", confirmed), []);
});

test("approval policy names, headers and equivalent units do not assert a conflicting value",()=>{
  for(const [claim,value] of [["10 m/s","10米每秒"],["18px","18像素"],["¥170","170元"],["4 月 6 日","4月6日"],["13:00","13点"],["4 轮","四轮"]]){
    const f={decision:{revision:"V3",value}};
    assert.deepEqual(valueConflicts("有效值："+claim+"，当前编号 V3。仅重新签批才可覆盖“当前生效值”。",f),[]);
    assert.deepEqual(valueConflicts("有效值及编号（来源：原始记录）",f),[]);
    assert.equal(valueConflicts("有效值：另一项。",f).length,1);
    assert.equal(valueConflicts('有效值："其他"。',f).length,1);
  }
  assert.equal(hasEvidenceValue("审核 17:00:25","17点"),false);
  assert.equal(hasEvidenceValue("单价 1900 元","190元"),false);
  assert.equal(hasEvidenceValue("共十四场","四场"),false);
});
