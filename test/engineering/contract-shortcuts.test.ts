import test from "node:test";
import assert from "node:assert/strict";
import {parseContract} from "../../server/quality.js";
import {matchingOutputHashes} from "../../server/delivery.js";

test("a referenced history file must have a unique declared path",()=>{
  assert.deepEqual(parseContract("记录 log/state.csv。读取历史 state.csv 判断重复。").inputs,["log/state.csv"]);
  for(const text of ["记录 a/state.csv 和 b/state.csv。读取历史 state.csv 判断重复。",
    "记录 a/state.csv。写入 state.csv。读取历史 state.csv 判断重复。",
    "记录 ../state.csv。读取历史 state.csv 判断重复。","记录 a/state.csv。读取 state.csv。"]){
    assert.deepEqual(parseContract(text).inputs,["state.csv"]);
  }
});

test("run-date bindings require an explicit declaration and never yield orphaned suffixes",()=>{
  const day="2026-12-21";
  const prompt="取本次执行日期 D（YYYY-MM-DD）。3) 写 weekly/<D>-report.md。4) 写 weekly/<D>-items.csv";
  assert.deepEqual(parseContract(prompt,day).outputs,["weekly/"+day+"-report.md","weekly/"+day+"-items.csv"]);
  assert.deepEqual(parseContract("3) 写 daily/<运行当天日期YYYY-MM-DD>-brief.md",day).outputs,["daily/"+day+"-brief.md"]);
  for(const text of ["写入 weekly/<D>-summary.md","以交付日期 D（YYYY-MM-DD）为准。写入 weekly/<D>-summary.md",
    "写入 daily/{region}-brief.md","写入 daily/【id】-brief.md","读取 logs/<month>-list.csv"]){
    const c=parseContract(text,day);
    assert.deepEqual([...c.inputs,...c.outputs],[],text);
  }
  assert.deepEqual(parseContract(prompt,day,true).outputs,[]);
});

test("a shorthand sync after a read preserves the prior input path and excludes it from automatic repair",()=>{
  const goal="先读 log/events.csv 和 log/state.json 做去重；写入台账并同步 state.json。";
  const c=parseContract(goal,"2026-12-21");
  assert.deepEqual(c.outputs,["log/state.json"]);
  assert.deepEqual(parseContract(goal+"只追加/更新记录、state.json、错误日志。").outputs,["log/state.json"]);
  assert.ok(c.inputs.includes("log/state.json"));
  assert.deepEqual(matchingOutputHashes(c,[{tool:"write_file",path:"log/state.json",hash:"abc",status:"ok",call:"w",outputHash:"abc"}],
    new Map([["log/state.json","abc"]]),{decision:"REPAIR_REQUIRED",issues:[{code:"INVALID",target:"log/state.json",detail:"data"}]}),[]);
  for(const text of ["先读 a/state.json 和 b/state.json。写入台账并同步 state.json。","先读 a/state.json。写入 state.json。",
    "先读 log/state.json 和 state.json。写入台账并同步 state.json。","先读 ../log/state.json。写入台账并同步 state.json。",
    "参考 log/state.json。写入台账并同步 state.json。","写入台账并同步 state.json。先读 log/state.json。"]){
    assert.deepEqual(parseContract(text).outputs,["state.json"],text);
  }
});

test("read-before-write instructions, runtime placeholders and a weekly condition are independent",()=>{
  const text="写入前先检查 a/notes.md 是否存在。\n6. 输出 d/brief-<运行日>.md：经营日报。\n若当天是周六，额外生成 d/weekly-<执行日>.md";
  assert.deepEqual(parseContract(text,"2026-12-21").outputs,["d/brief-2026-12-21.md"]);
  assert.deepEqual(parseContract(text,"2026-12-19").outputs,["d/brief-2026-12-19.md","d/weekly-2026-12-19.md"]);
  assert.deepEqual(parseContract("写入之前需读取 log/index.md，然后写入 out.md").inputs,["log/index.md"]);
  assert.deepEqual(parseContract("写入之前需读取 log/index.md，然后写入 out.md").outputs,["out.md"]);
  assert.deepEqual(parseContract("1. 输出 x.md","2026-12-21",true).outputs,[]);
  assert.deepEqual(parseContract("6. 请勿输出 d/brief-<运行日>.md","2026-12-21").outputs,[]);
});
