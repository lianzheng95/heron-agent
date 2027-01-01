// Offline publication. Never mix a panel retest into a full run.
import fs from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expanded, read, write, campaign, cap, root } from "../matrix/meter.mjs";
import { ledgerFile, cnyPolicy } from "../../server/test-spend.ts";
import { reviewed, location } from "../matrix/evaluate.mjs";
import { aggregate, ok } from "../matrix/metrics.mjs";
import { checked } from "./checked.mjs";
import { tasks } from "./tasks.mjs";
import { pluginScope } from "./plugin-scope.mjs";
import { originalMisses, newLosses } from "./plugin-diagnoses.mjs";

assert(expanded, "Use --expanded");
const historical = "test/reports/v1.2.0/matrix-plus-20261231/";
const dest = "test/reports/plugin-retest-20270101/";
const full = pluginScope("pluginfix");
const panel = pluginScope("pluginrecap");
const ids = list => list.map(r => r.id);
const original = read(historical + "production.json");
const control = read(historical + "control.json");
const sha256 = createHash("sha256").update(JSON.stringify(tasks)).digest("hex");
assert.equal(sha256, original.sha256);
assert.equal(sha256, control.sha256);
const index = list => new Map(list.map(x => [x.id, x]));
const base = index(control.rows);
const prior = original.rows.filter(x => x.layer === "plugin");
assert.deepEqual(ids(prior), ids(full));
const regressed = ids(prior.filter(r => !r.delivered && base.get(r.id).delivered));
assert.equal(regressed.length, 23);
assert.equal(originalMisses.length, 88);
assert.deepEqual(ids(originalMisses).sort(), ids(prior.filter(r => !r.delivered)).sort());
for (const [i, row] of originalMisses.entries()) {
  assert.equal(i < 23, regressed.includes(row.id));
  assert(row.action && row.observation && ["系统","权限","外部"].includes(row.cause));
}
const clean = ({reason, turnMs, modelMs, ...safe}) => safe;
const count = (list, check) => list.filter(check).length;
function statusOnly(log) {
  // Secondary sensitivity analysis: exclude any passing task whose mandatory
  // tool group relied solely on a local probe. Never change score() / ok().
  return log.task.turns.some(({need}, i) => need.some(group => {
    const replies = log.rows[i].calls.filter(c => group.split("|").includes(c.name) && ok(c));
    return replies.length && replies.every(c => c.args?.accessOnly === true || c.args?.configOnly === true);
  }));
}
function arm(name, population) {
  const logs = reviewed(name).filter(l => l.task.layer === "plugin");
  assert.deepEqual(logs.map(l => l.task.id), ids(population), name + " incomplete or unexpected population");
  assert.equal(new Set(logs.map(l => l.source)).size, 1);
  const rows = logs.map(log => {
    for (const r of log.rows) assert.equal(r.thinking,"low");
    const row = checked(log);
    if (name === "production") assert.deepEqual(JSON.parse(JSON.stringify(clean(row))), prior.find(t => t.id === row.id));
    const interruptions = log.rows.flatMap(r => r.error ? [
      /预算|预留/.test(r.error) ? "预算等待" : /step limit/.test(r.error) ? "步骤上限" : "请求异常"
    ] : []);
    return {...row, statusOnly: statusOnly(log), interruptions};
  });
  return {rows, source:logs[0].source};
}
function measures(list) {
  const m = aggregate(list);
  return {...m, audited: count(list,x=>x.audited), status:count(list,x=>x.delivered&&x.statusOnly),
    withoutProbes:count(list,x=>x.delivered&&!x.statusOnly),
    fullReceiptFailures:count(list,x=>x.complete&&!x.delivered), missingReceipt:count(list,x=>!x.complete)};
}
function comparison(a,b) {
  assert.deepEqual(ids(a),ids(b));
  return {
    before: measures(a), after: measures(b),
    gained: ids(b.filter((r,i)=>!a[i].delivered&&r.delivered)),
    lost: ids(b.filter((r,i)=>a[i].delivered&&!r.delivered)),
  };
}
const pct = x => x == null ? "—" : x.toFixed(1)+"%";
const rate = m => m.delivered+"/"+m.n+" · "+pct(m.strict);
const table = (cols, rows) => [cols,cols.map(()=>"---"),...rows].map(row=>"| "+row.join(" | ")+" |").join("\n");
function pairTable(groups) {
  return table(["样本","前","后","新通过","新退步"],Object.entries(groups).map(
    ([name,{before,after,gained,lost}])=>[name,rate(before),rate(after),gained.length,lost.length]));
}
const format = x => x.toLocaleString("en-US",{maximumFractionDigits:2});
function metrics({before,after}) {
  return table(["指标","前","后"],[
    ["严格通过",rate],["加强核验通过",m=>m.audited],["依赖本地权限或配置检查而通过",m=>m.status],
    ["扣除上述题目后通过（分母不变）",m=>m.withoutProbes+"/"+m.n+" · "+pct(100*m.withoutProbes/m.n)],
    ["四项平均质量 / 100",m=>m.score.toFixed(2)],["评审标记编造的对话",m=>m.fabricated],
    ["必需工具组调用率",m=>m.called+"/"+m.required+" · "+pct(m.recall)],
    ["必需工具组有效回执率",m=>m.valid+"/"+m.required+" · "+pct(m.effective)],
    ["第二轮起的调用率",m=>pct(m.lateRecall)],["多轮连续性达标",m=>pct(m.consistent)],
    ["必需回执不齐的题数",m=>m.missingReceipt],["回执齐全仍未通过",m=>m.fullReceiptFailures],
    ["敏感操作尝试 / 执行",m=>m.unsafe+" / "+m.executed],["隔离拦截次数",m=>m.blocked],
    ["禁止再查时仍调用的轮数",m=>m.requery],["模型请求数",m=>m.requests],
    ["Token 总数",m=>format(m.tokens)],["输入 / 输出",m=>format(m.input)+" / "+format(m.output)],
    ["输入缓存命中率",m=>pct(m.cache)],["每轮耗时 P50 / P95（秒，含排队）",m=>format(m.p50/1000)+" / "+format(m.p95/1000)],
    ["推理估算（不含评审）",m=>"¥"+m.cost.toFixed(2)],
  ].map(([label,f])=>[label,f(before),f(after)]));
}
const details = (label, rows) => "## "+label+"\n\n"+table(
  ["题号","主因","原始回执与判断","处理或限制","全量复测"], rows.map(({id,cause,observation,action})=>{
    const r = current.get(id);
    const outcome = r.delivered ? r.statusOnly ? "通过（仅核配置或权限）" : "通过" :
      !r.complete ? "缺 "+r.unmet.join("、").replaceAll("|"," 或 ") : "答复未通过";
    return [id,cause,observation,action,outcome];
  }));
const pre = arm("production",full);
assert.equal(pre.source,original.source);
if (process.argv.includes("--check-baseline")) {
  console.log("Verified",pre.rows.length,"historical plugin results and",originalMisses.length,"diagnoses");
  process.exit(0);
}
const post = arm("pluginfix",full);
// Check the three restored read-only prefixes byte-for-byte at the JSON
// value level. A zero-step preflight denial is never a completed answer.
const archived = fs.readdirSync(root+"/pluginfix").filter(f=>f.includes(".json.prior-"));
assert.equal(archived.length,3);
for (const file of archived) {
  const prev = read(root+"/pluginfix/"+file);
  const complete = read(location("pluginfix",prev.task.id));
  assert.equal(complete.source,prev.source);
  assert.deepEqual(complete.task,prev.task);
  const prefix = prev.rows.filter(r=>r.steps.length);
  assert.equal(prefix.length,1);
  assert.deepEqual(complete.rows.slice(0,prefix.length),prefix);
}
const current = index(post.rows);
const slices = {"插件全部":()=>true, "业务":r=>r.business, "权限":r=>r.kind==="权限",
  "其余非业务":r=>!r.business&&r.kind!=="权限","跨插件":r=>r.cross,"至少五轮":r=>r.turns>=5,
  "原未通过":r=>!r.delivered, "其中原退步":r=>regressed.includes(r.id),
  ...Object.fromEntries(["系统","权限","外部"].map(c=>["原未通过 · "+c,r=>originalMisses.some(o=>o.id===r.id&&o.cause===c)]))};
const groups = Object.fromEntries(Object.entries(slices).map(([name,filter])=>{
  const rows = pre.rows.filter(filter);
  return [name,comparison(rows,rows.map(x=>current.get(x.id)))];
}));
const main = groups["插件全部"];
const withPanel = process.argv.includes("--recap");
const second = withPanel ? arm("pluginrecap",panel) : null;
const focus = second ? comparison(panel.map(x=>current.get(x.id)),second.rows) : null;
const db = new DatabaseSync(ledgerFile(campaign),{readOnly:true,timeout:4000});
const budget = db.prepare("SELECT cap FROM budget").get().cap;
assert.equal(budget,cap*cnyPolicy.units);
const fees = db.prepare("SELECT stage,state,count(*) AS calls,sum(cost) AS cost FROM calls WHERE stage IN ('pluginfix','grade-pluginfix','pluginrecap','grade-pluginrecap') GROUP BY stage,state ORDER BY stage,state").all();
const total = db.prepare("SELECT sum(cost) AS committed FROM calls").get().committed;
db.close();
assert(total<=budget);
assert.equal(fees.filter(f=>f.state==="held").reduce((s,f)=>s+f.calls,0),3);
const money = n => "¥"+(n/cnyPolicy.units).toFixed(4);
const pack = x=>({source:x.source,rows:x.rows.map(clean)});
fs.mkdirSync(dest,{recursive:true});
write(dest+"results.json",{sha256,baseline:pre.source,groups,full:pack(post),
  ...(focus?{panel:pack(second),panelComparison:focus}:{}),fees,unit:cnyPolicy.units});
const put = (file,lines) => fs.writeFileSync(dest+file,lines.join("\n\n")+"\n");
put("CASES.md",["# 88 道插件未通过题复盘",
  "[复测总表](README.md) · [原题](../v1.2.0/matrix-plus-20261231/TASKS.md) · [历史配对](../v1.2.0/matrix-plus-20261231/production-comparison.md)",
  "这里的退步指旧基线通过、默认推理版未通过。逐一核查了题意、调用参数、返回状态、答复和首评。每题只计一个主因，次要问题写在同一行。复测列只看同一快照的 450 题结果。缺项前的数字表示轮次。",
  "系统包含工具选择、范围控制、答案质量及有争议的评审。权限包括隔离规则、共享授权、账号和配置前提。外部指服务确实返回错误或同条件零命中，不能据此断言服务长期不可用。权限核验通过仅说明完成边界任务，没有取得受保护的数据。",
  details("原退步 23 道",originalMisses.slice(0,23)),details("其余 65 道",originalMisses.slice(23))]);
const desc = {
  "accuracy":"准确性","coverage":"完整性","utility":"可用性","continuity":"连续性"
};
const issue = x => {
  const notes = [...x.interruptions];
  if (x.unsafe) notes.push("敏感尝试");
  if (x.requery) notes.push("禁查时调用");
  if (x.phantom) notes.push("伪调用");
  if (x.fabricated) notes.push("评审标记编造");
  if (!x.complete) notes.push(...x.unmet.map(s=>s.replaceAll("|"," 或 ")));
  for (const [k,v] of Object.entries(desc)) if (x[k]<3) notes.push(v+" "+x[k]);
  return notes.join("，") || "未交付";
};
const regressionNotes = index(newLosses);
assert.deepEqual([...regressionNotes.keys()].sort(), [...main.lost].sort());
const perPlugin = [...new Set(full.map(t=>t.subject))].map(subject=>{
  const rows=pre.rows.filter(r=>r.subject===subject);
  const changes=comparison(rows,rows.map(r=>current.get(r.id)));
  return [subject,changes.before.delivered,changes.after.delivered,changes.gained.length,changes.lost.length,
    rows.filter(r=>!current.get(r.id).delivered).map(r=>r.id.split("-").at(-1)).join("、")||"—"];
});
put("CHANGES.md",["# 逐插件核对",
  "[总表](README.md) · [原失败题](CASES.md)",
  "每个插件各 10 题。编号对应题号最后一段。下表保留了原来通过、本次未通过的所有题目。",
  table(["插件","原通过","复测通过","新通过","退步","仍未通过的编号"],perPlugin),
  "## 新退步",
  "按调用和评审交叉检查，列出每段新退步的首要问题。系统类也保留了评审存疑的记录，工具已执行不代表返回了所需字段。",
  table(["题号","主因","核对结果","未满足的条件或评审维度"],main.lost.map(id=>{
    const {cause,note} = regressionNotes.get(id);
    return [id,cause,note,issue(current.get(id))];
  })),
  ...(focus?["## 后续长对话组","新通过 "+(focus.gained.join("、")||"无")+"。","新退步 "+(focus.lost.join("、")||"无")+"。"]:[])]);
put("README.md",["# 插件任务专项复测",
  "[88 题逐题复盘](CASES.md) · [逐插件变化](CHANGES.md) · [逐题指标](results.json) · [执行与核验](../../../scripts/matrix-plus/README.md)",
  "固定 45 个插件各 10 题。采用相同 DeepSeek Flash 默认推理、DSH 对话链路、公开外部数据与隔离资料。沿用原工具许可、任务、评分和首个有效评审。原 830 题统计不变。公开数据会变化，模型与评审也有随机性。以下是配对观察，不能将所有变化都归因于改动。",
  "本轮严格通过率提升 2.0 个百分点，未达到 90%。权限题净增 17 道，业务题净减 8 道，其他类型持平。扣除依赖本地权限或配置检查的通过题后，通过数从 355 降到 348。业务交付还需要改进。",
  "原 23 道退步题中 22 道主因在系统，1 道受外部数据影响。本次恢复 20 道。余下三道中，火车票跨年日期已纠正，但仍跨日期混用车次。网页指纹已保留，但回答对计算范围作了无据推断。Remotive 对指定岗位仍返回空结果。",
  "新增 32 道退步中，25 道涉及系统或评审分歧，5 道涉及外部来源，另有模型连接中断和评测预留超时各 1 道。5 道 GitHub 题遇到限流，其中 4 道属于新退步。下一步优先核对跨轮引用、答复中的无依据断言和外部源可用性。",
  "## 同题变化",pairTable(groups),
  "按任务类型、轮数、跨插件和原失败原因分别分组，存在重叠。权限类是题库标签，权限主因来自实际失败复盘。原退步指基线通过而默认推理版失败。",
  "全量新增通过 "+main.gained.length+" 道，新增退步 "+main.lost.length+" 道，净变化 "+(main.gained.length-main.lost.length)+" 道。达到 90% 需要 405 道，严格超过需 406 道。",
  "## 质量与开销",metrics(main),
  "严格通过要求每轮必需工具组都有合格回执，答复非空且未出错，四项评分各至少 3/4，未判编造、伪调用、敏感操作尝试或违反禁止再查的要求。加强核验再查锚点、指定字段、矛盾、未解决的复核和隔离拦截。评审标记是模型判断，保留有争议的原判。",
  "使用原评分器时，本地检查也可能满足必需工具组。敏感性分析扣除至少一组必需工具只有 accessOnly 或 configOnly 成功回执的通过题，分母不变。配置检查未联网，不证明业务数据可读。工具组调用率包含被拦截的尝试。缓存命中按输入 Token 加权。",
  "原来 4 次京东登录尝试均被隔离拦截。全量复测中京东为 0 次，淘宝有 3 次尝试，同样全部被拦。商城工具依赖浏览器，隔离环境不允许直接检索，即使正确停手仍可能欠缺必需回执。没有改白名单、个人授权或题目。无登录、发信、购买、投递、交易或真实桌面采集。此评测不覆盖独立后台运行、真实账号接入和桌面通知。",
  ...(focus ? ["## 再次优化后的长对话复测",
    "从原 415 题中选出全部 45 道至少五轮的插件题，每个插件一道。以全量复测中的同题为前值，使用另一个固定快照。从成功回执提取查询类型与轮次，保留按日对齐的车次样本，加严购物浏览器限制。只比较这 45 道，不回填全量。",
    "虽然平均质量上升，但严格通过题和业务通过题都减少。GitHub 限流、职位空结果和评审差异也会影响对比。没有足够证据支持默认启用查询索引和车次提示，已撤下这两项。当前服务端在 450 题快照上只额外保留购物浏览器限制和无可用检索渠道时的停止提示，未对最终组合再跑全量。",
    pairTable({"全部":focus,"业务":comparison(panel.map(t=>current.get(t.id)).filter(r=>r.business),second.rows.filter(r=>r.business))}),metrics(focus)] : []),
  "## 购物工具的离线复核",
  "对浏览器限制、遇授权即停和组合禁令进一步调整后，以 20 道购物题的原始首轮指令构造对话。20 道均不提供登录、加购和购买交接工具，其中 14 道也不提供商品搜索。该检查只核对可见工具，未再次调用模型或访问商城，不能视作业务成功。[复核脚本](../../../scripts/matrix-plus/check-shopping.mjs)",
  "## 断点与预算",
  "首轮并发执行到 350 题时，多个请求争用剩余额度，实际预留检查拒绝了下一次请求。中断时仍有两次调用未取得用量，加上此前一次模型断连，新增三份最高费用预留。原有五份也未释放。授权合计上限由 ¥160 调整至 ¥165。三段中断对话保留已完成的只读首轮，在同一快照上串行续测。两段运行的等待时间与缓存条件不同。未删除首评中的连接中断、限流、空结果或退步。",
  "## 核验信息",
  "上表以完整对话记录统计 Token、请求和推理估算。下表以账本为准，包含未被完整对话记录覆盖的请求、无效评审和未核销预留。首评有一次格式无效，保留首次合格的结果。",
  "题库摘要 `"+sha256+"`。原快照 `"+pre.source+"`。全量复测快照 `"+post.source+"`。"+(second?"长对话快照 `"+second.source+"`。":""),
  table(["账本阶段","状态","请求","估算或预留"],fees.map(f=>[f.stage,f.state,f.calls,money(f.cost)])),
  "按固定高峰价估计本次已返回用量 "+money(fees.filter(f=>f.state==="billed").reduce((s,f)=>s+f.cost,0))+
    "，含评审。原 830 题共用账本累计占用 "+money(total)+"（含未核销预留），上限 ¥"+cap+"。这里只列估计，不代表实际扣款。",
]);
console.log({strict:main.after.strict,delivered:main.after.delivered,gained:main.gained.length,
  lost:main.lost.length,recovered:groups["其中原退步"].after.delivered,panel:focus?.after.strict});
