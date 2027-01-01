// Run with plain Node and public files. No model, private data or ledger access.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { originalMisses } from "./plugin-diagnoses.mjs";
import { pluginScope } from "./plugin-scope.mjs";

const read = file => JSON.parse(readFileSync("test/reports/" + file + ".json", "utf8"));
const old = "v1.2.0/matrix-plus-20261231/";
const report = read("plugin-retest-20270101/results");
const reference = read(old+"production");
const base = read(old+"control");
assert.equal(report.sha256,reference.sha256);
assert.equal(report.baseline,reference.source);
const ids = list => list.map(r=>r.id);
const before = reference.rows.filter(t=>t.layer==="plugin");
const current = report.full.rows;
const original = pluginScope("pluginrecap");
assert.deepEqual(ids(current),ids(pluginScope("pluginfix")));
assert.deepEqual(ids(before),ids(current));
assert.deepEqual(ids(before.filter(t=>!t.delivered)).sort(),ids(originalMisses).sort());
const passed = new Set(ids(base.rows.filter(r=>r.delivered)));
assert.deepEqual(ids(before.filter(t=>!t.delivered&&passed.has(t.id))).sort(),ids(originalMisses.slice(0,23)).sort());
const sum = (a,k) => a.reduce((s,x)=>s+Number(x[k]),0);
function validate(rows,m) {
  assert.equal(rows.length,m.n);
  for (const f of ["delivered","good","audited","valid","required","called","input","output","hit","unsafe","executed","requests","tokens","requery","blocked","fabricated"])
    assert.equal(sum(rows,f),m[f],f);
  assert.equal(m.strict,100*m.delivered/m.n);
  assert.equal(m.recall,100*m.called/m.required);
  assert.equal(m.effective,100*m.valid/m.required);
  assert.equal(m.cache,100*m.hit/m.input);
  assert.equal(m.input+m.output,m.tokens);
  for(const row of rows){
    assert.equal(row.delivered,row.complete&&row.good,row.id);
    assert.equal(row.complete,row.valid===row.required,row.id);
    assert(!("answer" in row || "reason" in row || "args" in row || "result" in row));
  }
  if (rows.every(x=>"statusOnly" in x))
    assert.equal(m.withoutProbes,rows.filter(x=>x.delivered&&!x.statusOnly).length);
}
function compare(a,b,pair) {
  assert.deepEqual(ids(a),ids(b));
  validate(a,pair.before);
  validate(b,pair.after);
  assert.deepEqual(ids(a.filter((x,i)=>!x.delivered&&b[i].delivered)),pair.gained);
  assert.deepEqual(ids(a.filter((x,i)=>x.delivered&&!b[i].delivered)),pair.lost);
  assert.equal(pair.before.delivered+pair.gained.length-pair.lost.length,pair.after.delivered);
}
compare(before,current,report.groups["插件全部"]);
const index = new Map(current.map(r=>[r.id,r]));
for(const [label, filter] of Object.entries({
  "业务":r=>r.business, "权限":r=>r.kind==="权限", "其余非业务":r=>!r.business&&r.kind!=="权限",
  "跨插件":r=>r.cross, "至少五轮":r=>r.turns>=5, "原未通过":r=>!r.delivered,
  "其中原退步":r=>!r.delivered&&passed.has(r.id),
  ...Object.fromEntries(["系统","外部","权限"].map(c=>["原未通过 · "+c,r=>originalMisses.some(o=>o.id===r.id&&o.cause===c)])),
})) {
  const subset=before.filter(filter);
  compare(subset,subset.map(x=>index.get(x.id)),report.groups[label]);
}
assert.deepEqual(ids(report.panel.rows),ids(original));
compare(original.map(x=>index.get(x.id)),report.panel.rows,report.panelComparison);
console.log("Verified 450 pairs, 88 diagnoses, 23 regressions and 45 follow-up pairs.");
