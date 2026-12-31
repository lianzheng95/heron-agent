import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {json} from '../../lib/business-plan.mjs';
import {stamp,main,writeNew,now} from '../suite.mjs';
import {digest} from '../audit.mjs';
import {plan,candidates,idsFor,initialInterruptions} from './launch.mjs';
import {dest,archivedSuite} from './report.mjs';
import {base,cny,totals} from './meter.mjs';

const ratio=(a,b)=>b?(100*a/b).toFixed(2)+'%':'—';
const amount=x=>cny(x).toFixed(6);
const sum=(a,f)=>a.reduce((n,x)=>n+f(x),0);
const series=['b01','b02','b03','b04','b05','b06'];
export function progress(){
 const suite=archivedSuite(candidates()[0].key,plan.suiteHash),time=now(),at=stamp();
 const balances=fs.readdirSync(path.join(base,'balances')).sort().map(f=>json(path.join(base,'balances',f)));
 const last=balances.at(-1);
 const batches=series.filter(b=>fs.existsSync(path.join(dest,b,'checksums.json'))).map(b=>{
  const dir=path.join(dest,b);
  const checks=json(path.join(dir,'checksums.json'));
  for(const [f,sha] of Object.entries(checks))assert.equal(digest(path.join(dir,f)),sha);
  const r=json(path.join(dir,'data.json'));
  assert(r.closed&&r.suiteHash===plan.suiteHash&&r.appHash===plan.appHash&&r.harnessHash===plan.harnessHash);
  assert.deepEqual(r.rows.map(x=>x.id),idsFor(b));
  return r;
 });
 const byId=new Map(batches.flatMap(b=>b.rows.map(x=>[x.id,x])));
 const counted=byId.size,pass=[...byId.values()].filter(x=>x.first==='PASS').length;
 const attempts=candidates(),bill=totals();
 const ids=new Set(attempts.filter(x=>x.r?.submitted||initialInterruptions.get(x.id)===x.key&&fs.existsSync(path.join(x.folder,'trace.jsonl'))||
    !x.r&&fs.existsSync(path.join(x.folder,'trace.jsonl'))&&fs.readFileSync(path.join(x.folder,'trace.jsonl'),'utf8').includes('"kind":"submit"')).map(x=>x.id));
 const closedCost=sum(batches,b=>b.stats.amount),accountDelta=plan.start.units-last.units;
 const current=plan.plugins.map(p=>{
  const r=suite.catalog.find(x=>x.id===p),answers=plan.ids.filter(id=>id.split('-')[1]===p).map(id=>byId.get(id));
  const closed=answers.filter(Boolean),success=closed.filter(x=>x.first==='PASS').length;
  return {plugin:p,title:r.title,source:r.source,tools:r.registryTools,answers:answers.map(x=>x?.first??null),
   pass:success,n:closed.length,amount:sum(closed,x=>x.amount),held:sum(closed,x=>x.held)};
 });
 assert.equal(closedCost,sum(current,x=>x.amount));assert.equal(pass,sum(current,x=>x.pass));
 const table=['# 36 个原子插件 · 180 道题','',
  '时间为 '+new Date(Date.parse(time)+8*3600000).toISOString().slice(0,19).replace('T',' ')+'（北京时间）。本轮上限 30 元。','',
  '**已结批首次通过 '+pass+'/'+counted+'，成功率 '+ratio(pass,counted)+'。** 累计提交 '+ids.size+'/180 道不同题目。'+(counted===180?'全部批次已判完。':'未完成批次单列，全量成功率待定。'),'',
  '|批次|计划|首测通过|成功率|按回执计费（元）|','|---|---:|---:|---:|---:|'];
 for(const b of batches)table.push('|[第 '+Number(b.batch.slice(-1))+' 批](../../'+b.batch+'/RESULTS.md)|'+[b.stats.n,b.stats.pass,b.stats.rate,amount(b.stats.amount)].join('|')+'|');
 table.push('','已结批用量折合 '+amount(closedCost)+' 元。含未结批的累计用量折合 '+amount(bill.billed)+' 元。'+
   '截至 '+new Date(Date.parse(last.at)+28800000).toISOString().slice(11,19)+'，整账户余额较起点净减少 '+amount(accountDelta)+' 元。余额有更新延迟，不能直接归到单题。','',
   '账本当时预留 '+amount(bill.held)+' 元，含正在执行或用量不明的请求。预留仅用于限制支出，未作为已扣费用。','',
   '## 按插件汇总','','下表只统计独立评审完成的整批。✓ 为首测通过，× 为未通过或阻塞，— 为尚未结批。每个插件的五列分别对应基础、筛选、追问、论述、常驻。','',
   '|插件|来源|基础|筛选|追问|论述|常驻|通过|成功率|费用（元）|','|---|---|:-:|:-:|:-:|:-:|:-:|---:|---:|---:|');
 for(const x of current)table.push('|'+[x.title,x.source,...x.answers.map(a=>a===null?'—':a==='PASS'?'✓':'×'),x.pass+'/'+x.n,ratio(x.pass,x.n),amount(x.amount)].join('|')+'|');
 table.push('','[插件、工具及批次明细](summary.json) · [冻结题库](../../../20261228T043901055Z-4e8f50/TASKS.md)','',
  '批次目录保留逐题调用量、独立判据、计费金额、版本指纹和 trace 索引。本表仅使用第一次提交，因测试环境中断而补测的结果另外列入该批次报告。');
 const dir=path.join(dest,'snapshots',at);
 const rollup={time,version:plan.version,runBudget:plan.budget,units:plan.units,submitted:ids.size,counted,pass,closedCost,
  measured:bill.billed,held:bill.held,balanceAt:last.at,accountDelta,current,completeBatches:batches.map(b=>b.batch)};
 writeNew(path.join(dir,'summary.json'),rollup);writeNew(path.join(dir,'SUMMARY.md'),table.join('\n'));
 console.log(JSON.stringify({at,submitted:ids.size,counted,pass,measured:cny(bill.billed),held:cny(bill.held),delta:cny(accountDelta)}));
}
if(main(import.meta.url))progress();
