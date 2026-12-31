import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,json,sha} from '../../lib/business-plan.mjs';
import {writeNew,main,hash,now,stamp} from '../suite.mjs';
import {auditEvidence,digest} from '../audit.mjs';
import {base,account,runs,cny,label} from './meter.mjs';
import {plan,candidates,idsFor,initialInterruptions} from './launch.mjs';
import {bill} from './review.mjs';

export const dest=path.join(root,'test/reports/atomic',label);
const titles=['','首批校准','其余基础查询','筛选与计算','两轮追问','证据与论述','常驻观察'];
const pct=(ok,n)=>!n?'—':(ok/n*100).toFixed(2)+'%';
const yuan=n=>cny(n).toFixed(8);
const safeText=t=>String(t||'').replaceAll('|','、').replaceAll('\n',' ').slice(0,200);
const sum=(arr,k)=>arr.reduce((a,v)=>a+v[k],0);
export function readAttempts(batch){
 const ids=idsFor(batch);
 const entries=[];
 for(const x of candidates().filter(x=>x.stage.startsWith(batch))){
  assert(ids.includes(x.id));
  const costs=bill(x);
  const index={id:x.id,runId:x.key,stage:x.stage,...costs};
  if(initialInterruptions.get(x.id)===x.key){
   const row=json(path.join(base,'interruptions',x.id+'.json'));
   assert(row.runId===x.key);
   if(row.submitted)assert.equal(digest(path.join(x.folder,'trace.jsonl')),row.traceHash);
   entries.push({...index,status:row.status,submitted:row.submitted,traceHash:row.traceHash,verdict:row.submitted?'INTERRUPTED':'NOT_SUBMITTED'});
   continue;
  }
  if(!x.r){
   const trace=path.join(x.folder,'trace.jsonl');
   let submitted=false;
   if(fs.existsSync(trace)){
    const fd=fs.openSync(trace,'r');
    try {
     const b=Buffer.alloc(262144);
     const n=fs.readSync(fd,b,0,b.length,0);
     submitted=b.subarray(0,n).toString().includes('"kind":"submit"');
    }finally{fs.closeSync(fd)}
   }
   entries.push({...index,status:'running',submitted});continue
  }
  const m=json(path.join(runs,x.key,'manifest.json'));
  const t=json(path.join(x.folder,'task.json'));
  const a=auditEvidence(x.folder,t,m);
  const j=a.verdict?json(path.join(x.folder,'judge.json')):null;
  entries.push({...index,...a,taskHash:t.taskHash,criteria:j?.criteria.map(c=>c.status),reason:j?.reason,issues:j?.issues?.map(i=>i.type),turns:x.r.turns,
    window:t.observation&&fs.existsSync(path.join(x.folder,'window-evidence.json'))?
      (({started,deadline,full,autonomous,assisted,retries,failedExecutions})=>({started,deadline,full,autonomous,assisted,retries,failedExecutions}))(json(path.join(x.folder,'window-evidence.json'))):undefined});
 }
 return entries;
}
export function archivedSuite(runId,expected){
 assert(/^\d{8}T\d{9}Z-[0-9a-f]{8}$/.test(runId));
 const {files,suiteHash,...suite}=json(path.join(runs,runId,'suite.json'));
 assert.equal(suiteHash,expected);
 assert.equal(hash(suite),expected);
 return {...suite,suiteHash};
}
export function collect(batch,partial=false){
 const ids=idsFor(batch),entries=readAttempts(batch);
 const suite=archivedSuite(candidates()[0].key,plan.suiteHash);
 const rows=ids.map(id=>{
  const attempts=entries.filter(e=>e.id===id).sort((a,b)=>a.runId.localeCompare(b.runId));
  const first=attempts.find(a=>a.submitted);
  const last=attempts.filter(a=>a.submitted).at(-1);
  const r=suite.catalog.find(r=>r.id===id.split('-')[1]);
  return {id,plugin:r.id,title:r.title,source:r.source,tools:r.registryTools,first:first?.verdict??'PENDING',latest:last?.verdict??'PENDING',
   required:suite.tasks.find(t=>t.id===id).required,
   calls:sum(attempts,'calls'),amount:sum(attempts,'amount'),held:sum(attempts,'held'),attempts};
 });
 const closed=rows.every(x=>x.latest!=='PENDING'&&x.latest!=='INTERRUPTED');
 if(!partial)assert(closed,'awaiting '+rows.filter(r=>['PENDING','INTERRUPTED'].includes(r.latest)).map(r=>r.id).join(' '));
 const pass=rows.filter(r=>r.first==='PASS').length,finalPass=rows.filter(r=>r.latest==='PASS').length;
 const counted=rows.filter(r=>r.first!=='PENDING').length;
 const stats={n:rows.length,pass,finalPass,counted,observedRate:pct(pass,counted),rate:closed?pct(pass,rows.length):null,amount:sum(rows,'amount'),held:sum(rows,'held'),calls:sum(rows,'calls')};
 const result={account,version:plan.version,model:plan.model,appHash:plan.appHash,harnessHash:plan.harnessHash,suiteHash:plan.suiteHash,units:plan.units,at:now(),batch,closed,stats,rows};
 return result;
}
export function generate(batch,partial=false){
 const result=collect(batch,partial),{closed,stats,rows}=result;
 const {pass,counted}=stats;
 const dir=path.join(dest,closed?batch:batch+'-'+stamp());
 const num=Number(batch.slice(-1));
 const md=['# 第 '+num+' 批 · '+titles[num],'',
  '**'+(closed?'首次端到端成功率 '+stats.rate+'，通过 '+pass+'/'+rows.length:'已定首次结果 '+counted+'/'+rows.length+'，其中通过 '+pass+'，占 '+stats.observedRate+'，整批成功率待定')+'。** 已有用量回执折合 '+yuan(stats.amount)+' 元，未核预留 '+yuan(stats.held)+' 元。','',
  '每个插件在本批各有一道题。首次提交按独立评审结果统计。请求中断计入分母，重跑费用合计，重跑结果单列。','',
  '|题号|插件|首次通过|最近判定|费用（元）|待核预留（元）|','|---|---|---:|---|---:|---:|'];
 for(const x of rows)md.push('|'+[x.id,x.title,x.first==='PASS'?'1/1 · 100%':x.first==='PENDING'?'—':'0/1 · 0%',x.latest,yuan(x.amount),yuan(x.held)].join('|')+'|');
 md.push('','## 来源、工具与证据','','|题号|来源|必需工具|判据未满足项|','|---|---|---|---|');
 for(const x of rows){
  const last=x.attempts.at(-1);
  const failed=last?.criteria?.flatMap((v,i)=>v==='pass'?[]:['M'+(i+1)])??[];
  md.push('|'+[x.id,safeText(x.source),x.required.join(' · '),failed.join('、')||'—'].join('|')+'|');
 }
 md.push('','## 费用与版本','',
  '使用 DeepSeek Flash。金额按官方 API usage 和[峰时单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)逐次计算。仅计模型 API，账户余额为独立对账项，存在延迟，未核预留没有计入已知费用。外部评审使用 ChatGPT 会话，不计入 DeepSeek。','',
  '题库 '+plan.version+'，应用 '+plan.appHash.slice(0,12)+'，框架 '+plan.harnessHash.slice(0,12)+'。每次调用按批次及题号归属，第一批以同一账本内互不重叠的题目起止时间划分。','',
  '[逐题结果及 trace 摘要](data.json)。受限原始记录在本机 test/.private/atomic/runs 下，按 runId 和题号定位。');
 writeNew(path.join(dir,'data.json'),result);writeNew(path.join(dir,'RESULTS.md'),md.join('\n'));
 writeNew(path.join(dir,'checksums.json'),Object.fromEntries(['data.json','RESULTS.md'].map(f=>[f,digest(path.join(dir,f))])));
 console.log(batch,JSON.stringify(stats),rows.filter(r=>r.first==='PASS').map(r=>r.title).join('、'));
 return result;
}
if(main(import.meta.url))generate(process.argv[2],process.argv.includes('--partial'));
