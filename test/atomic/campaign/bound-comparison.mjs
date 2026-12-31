// Offline comparison. Preserve every attempt. Never select a "best" verdict.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {json,root} from '../../lib/business-plan.mjs';
import {writeNew} from '../suite.mjs';
import {digest} from '../audit.mjs';

const base=path.join(root,'test/reports/atomic');
const out=path.join(base,'bound-comparison');
const read=name=>{
 const p=path.join(base,'atomic-hour-'+name,'evidence.json');
 const data=json(p);
 assert.equal(data.account,'atomic-hour-'+name);
 assert.equal(data.rows.length,new Set(data.rows.map(r=>r.id)).size);
 assert(data.rows.every(r=>r.judgeHash&&r.safe&&r.submitted));
 return {...data,sha256:digest(p)};
};
const original=read('bound01'),first=read('bound02'),ding=read('ding01'),fixed=read('recheck01');
const attempts=[first,ding,fixed];
const sum=(rs,fn)=>rs.reduce((n,r)=>n+fn(r),0);
const tokens=r=>r.usage.total;
const passed=rs=>rs.filter(r=>r.verdict==='PASS').length;
const rate=rs=>passed(rs)+'/'+rs.length+'（'+(100*passed(rs)/rs.length).toFixed(1)+'%）';
const money=x=>(x/1e8).toFixed(4);
const residents=rs=>rs.filter(r=>r.receipts);
const singles=rs=>rs.filter(r=>!r.receipts);
const old=original.rows.filter(r=>r.verdict==='FAIL');
assert.equal(old.length,21);
assert.deepEqual(old.map(r=>r.id),first.rows.map(r=>r.id));
const latest=new Map(),changes=new Map();
for(const {account,rows,suiteHash} of attempts){
 assert.equal(suiteHash,original.suiteHash);
 for(const row of rows){
  const prev=latest.get(row.id)??old.find(r=>r.id===row.id);
  assert.equal(prev.verdict,'FAIL');assert.equal(prev.taskHash,row.taskHash);
  assert(Date.parse(prev.started)<Date.parse(row.started));
  latest.set(row.id,row);
  changes.set(row.id,[...(changes.get(row.id)??[]),{account,run:row.runId,verdict:row.verdict,hash:row.judgeHash}]);
 }
}
const now=[...latest.values()],merged=original.rows.map(r=>latest.get(r.id)??r);
const live=residents(now),one=singles(now),previous=residents(old);
const actual=attempts.flatMap(s=>s.rows);
const stats=rs=>({total:rs.length,passed:passed(rs),tokens:sum(rs,tokens),cost:sum(rs,r=>r.cost.amount)});
const worker=rs=>({attempts:sum(rs,r=>r.receipts.length),completed:sum(rs,r=>r.complete),
 local:sum(rs,r=>r.usage.local),tokens:sum(rs,r=>r.usage.recurring),total:sum(rs,tokens),
 model:rs.every(r=>r.receipts.every(e=>e.attempts.every(a=>typeof a.modelUsage==="boolean")))?sum(rs,r=>r.receipts.filter(e=>e.attempts.some(a=>a.modelUsage)).length):null});
const data={reports:[original,...attempts].map(x=>({account:x.account,digest:x.sha256,app:x.appHash})),
 latest:stats(now),retest:stats(first.rows),allRetestAttempts:stats(actual),combined:{total:merged.length,passed:passed(merged)},
 previous:stats(old),before:worker(previous),after:worker(live),changes:Object.fromEntries(changes)};
const md=['# 失败题复测与用量对照','',
 '2026 年 12 月 29 日 · 题库 1.2.1 · 每个题号取最后一次独立评审结果','',
 '**21 道失败题最新通过 '+rate(now)+'**，单次 '+rate(one)+'，常驻 '+rate(live)+'。合并原先通过且本轮未重跑的 19 题，40 题最新结果为 '+rate(merged)+'。其中单次 '+rate(singles(merged))+'，常驻 '+rate(residents(merged))+'。跨版本合并结果不代表在最新版本完整回归了 40 题。','',
 '|来源|单次复测|常驻复测|最新 5 题|仍未通过的题号|','|---|---:|---:|---:|---|'];
for(const id of [...new Set(original.rows.map(r=>r.plugin))]){
 const pick=rs=>rs.filter(r=>r.plugin===id),rs=pick(merged);
 const part=xs=>xs.length?passed(xs)+'/'+xs.length:'—';
 md.push('|'+[rs[0].title,part(pick(one)),part(pick(live)),part(rs),rs.filter(r=>r.verdict!=='PASS').map(r=>r.id).join('、')||'—'].join('|')+'|');
}
md.push('','## 常驻观测','',
 '五项均在验收调度器中实测一小时，每 9 分钟触发一次，要求至少五次独立完成，并按每轮证据评估内容和提醒。','',
 '|来源|原有效执行|本轮有效执行|程序完成|原运行期 token|本轮运行期 token|结论|',
 '|---|---:|---:|---:|---:|---:|---|');
for(const r of live){
 const old=previous.find(x=>x.id===r.id);
 md.push('|'+[r.title,old.complete+'/'+old.receipts.length,r.complete+'/'+r.receipts.length,r.usage.local,old.usage.recurring,r.usage.recurring,r.verdict].join('|')+'|');
}
md.push('','同题自主完成从 '+data.before.completed+'/'+data.before.attempts+' 提高到 '+data.after.completed+'/'+data.after.attempts+'。运行期模型用量从 '+data.before.tokens+' 降到 '+data.after.tokens+' token。含建立调度时的前台用量，5 个常驻任务从 '+data.before.total+' 降至 '+data.after.total+' token。常驻失败不计作程序完成。单次题衍生的后台调用单独计入单次题。','',
 '两次变化提醒均来自京东同一商品在搜索列表中的消失和再现，不代表库存变化。无法核验的 '+first.summary.codes.u+' 次执行不计入正确静默。其他通过项未观测到真实业务变更。','',
 '## 未通过的原因','',...now.filter(r=>r.verdict!=='PASS').sort((a,b)=>a.id.localeCompare(b.id)).map(r=>'- **'+r.id+' · '+r.title+'**　'+r.reason),'',
 '## 测试批次与账本','',
 '- [最初 40 题](../atomic-hour-bound01/README.md)通过 '+rate(original.rows)+'。',
 '- [失败 21 题首次复测](../atomic-hour-bound02/README.md)通过 '+rate(first.rows)+'。当时钉钉企业列表为空。',
 '- [钉钉补样后](../atomic-hour-ding01/README.md)通过 '+rate(ding.rows)+'。经授权创建 8 条企业待办，同名两条 ID 不同，详情接口确认执行人均为测试账号。未重复运行钉钉常驻题。',
 '- [状态标注、表头及型号修正后](../atomic-hour-recheck01/README.md)通过 '+rate(fixed.rows)+'。只验证上次仍失败且受修正影响的三道单次题。','',
 '按相同 21 个题号各取一次，原用量 '+data.previous.tokens+' token，最新用量 '+data.latest.tokens+' token。计入所有补测，本轮共提交 '+actual.length+' 次，共 '+data.allRetestAttempts.tokens+' token，账本估算 '+money(data.allRetestAttempts.cost)+' 元。含缓存，不含编排、独立评审或平台折扣。','',
 '统计仅使用独立评审和封存回执。[对照明细和证据摘要](comparison.json) · [钉钉测试样本指引](../../../../docs/dingtalk-sample-guide.md)');
for(const [file,body] of Object.entries({'README.md':md.join('\n'),'comparison.json':JSON.stringify(data,null,2)})){
 const p=path.join(out,file);
 if(process.argv.includes('--verify'))assert.equal(fs.readFileSync(p,'utf8'),body+'\n');
 else writeNew(p,body);
}
console.log(data.latest,data.combined,data.allRetestAttempts,data.before,data.after);
