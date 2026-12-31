// A cross-version view. Keep first attempts and accepted comparisons separate.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {root} from '../../lib/business-plan.mjs';
import {stamp,writeNew,now} from '../suite.mjs';
import {digest} from '../audit.mjs';
import {collect,archivedSuite} from './report.mjs';
import {totals,cny} from './meter.mjs';
import {progression,observations} from './breakdown.mjs';
const labels=['基础','筛选','追问','论述','常驻'];
const allBatches=['b01','b02','b03','b04','b05','b06'];
const sum=(xs,k)=>xs.reduce((a,r)=>a+r[k],0);
const pct=(a,b)=>b?(100*a/b).toFixed(2)+'%':'—';
const money=n=>cny(n).toFixed(8);
const show=s=>({PASS:'✓',FAIL:'×',BLOCKED:'阻',INTERRUPTED:'断',UNVERIFIED:'?',PENDING:'…',OPEN:'—'}[s]??s);
const done=s=>!['OPEN','PENDING'].includes(s);
const wm=r=>r.attempts.some(x=>x.submitted)?r.first:'OPEN';
const same=(a,b)=>a.attempts.find(x=>x.submitted)?.taskHash===b.attempts.find(x=>x.submitted)?.taskHash;
function stats(items){
 const n=items.filter(done).length,ok=items.filter(x=>x==='PASS').length;
 return {submitted:items.filter(x=>x!=='OPEN').length,ok,n,rate:pct(ok,n),counts:Object.fromEntries([...new Set(items)].map(s=>[s,items.filter(x=>x===s).length]))};
}
const display=x=>x.ok+'/'+x.n+' · '+x.rate;
const data=()=>({batches:allBatches.map(b=>collect(b,true)),at:now(),ledger:totals()});
if(process.argv.includes('--source')){
 process.stdout.write(JSON.stringify(data()));
}else{
 const source=cohort=>JSON.parse(execFileSync(process.execPath,['--no-warnings','--import','tsx',import.meta.filename,'--source'],
   {encoding:'utf8',maxBuffer:4000000,windowsHide:true,env:{...process.env,HERON_ATOMIC_COHORT:cohort}}));
 const cohorts=['baseline','receipt01','history02','context03'];
 const e=path.join(root,'test/.private/atomic/campaigns/atomic-20261228-receipt01-scope04');
 if(fs.existsSync(path.join(e,'claims')))cohorts.push('scope04');
 if(fs.existsSync(path.join(path.dirname(e),'atomic-20261228-receipt01-mail05','claims')))cohorts.push('mail05');
 if(fs.existsSync(path.join(path.dirname(e),'atomic-20261228-receipt01-claims06','claims')))cohorts.push('claims06');
 const all=cohorts.map(source),letters='ABCDEFG';
 const headers=all.map(s=>s.batches[0]),a=headers[0];
 for(const h of headers)for(const k of ['model','suiteHash','units'])assert.equal(a[k],h[k]);
 for(const h of headers.slice(0,4))assert.equal(a.harnessHash,h.harnessHash);
 const accounts=new Map(all.map(s=>[s.batches[0].account,s.ledger]));
 assert.equal(accounts.size,2);
 const dir=path.join(root,'test/reports/atomic/compare',stamp());
 const rows=all[0].batches.flatMap((base,i)=>base.rows.map((x,j)=>{
  const group=all.map(v=>v.batches[i].rows[j]);
  assert(group.every(r=>r.id===x.id));
  const tests=group.map(wm),initial=tests.findIndex(s=>s!=='OPEN');
  const attempts=group.flatMap((r,k)=>r.attempts.map(t=>({...t,version:letters[k]}))).sort((x,y)=>x.runId.localeCompare(y.runId));
  const last=attempts.filter(r=>r.submitted).at(-1);
  return {id:x.id,batch:base.batch,title:x.title,plugin:x.plugin,source:x.source,tools:x.tools,required:x.required,
    tests,first:tests[initial]??'OPEN',firstVersion:letters[initial]??null,
    latest:last?last.verdict??'PENDING':'OPEN',latestVersion:last?.version,
    amount:sum(attempts,'amount'),tariff:sum(attempts,'tariff'),held:sum(attempts,'held'),attempts};
 }));
 assert.equal(rows.length,180);assert.equal(new Set(rows.map(x=>x.id)).size,180);
 const comparisons=[];
 for(let right=1;right<all.length;right++)for(let left=0;left<right;left++){
  const pair=rows.filter(x=>{
   const get=i=>x.attempts.find(t=>t.version===letters[i]&&t.submitted);
   const f=get(left),g=get(right);
   return f?.taskHash&&f.taskHash===g?.taskHash&&f.verdict&&g.verdict;
  });
  if(pair.length)comparisons.push({from:letters[left],to:letters[right],n:pair.length,ids:pair.map(x=>x.id),
   previous:stats(pair.map(x=>x.tests[left])),current:stats(pair.map(x=>x.tests[right])),
   improved:pair.filter(x=>x.tests[left]!=='PASS'&&x.tests[right]==='PASS').map(x=>x.id),
   regressed:pair.filter(x=>x.tests[left]==='PASS'&&x.tests[right]!=='PASS').map(x=>x.id)});
 }
 const first=stats(rows.map(x=>x.first)),latest=stats(rows.map(x=>x.latest));
 const traceCell=x=>x.tests.map((s,i)=>s==='OPEN'?'':letters[i]+show(s)).filter(Boolean).join('→')||'—';
 const plugins=[...new Set(rows.map(r=>r.plugin))].map(k=>{
  const choices=rows.filter(x=>x.plugin===k).sort((a,b)=>a.id.localeCompare(b.id));
  assert.equal(choices.length,5);const {title,source,tools}=choices[0];
  return {id:k,title,source,tools,tasks:choices.map(x=>x.id),first:stats(choices.map(x=>x.first)),latest:stats(choices.map(x=>x.latest)),
   amount:sum(choices,'amount'),tariff:sum(choices,'tariff'),held:sum(choices,'held'),results:choices.map(traceCell)};
 });
 const billed=sum([...accounts.values()],'billed'),inFlight=sum([...accounts.values()],'held');
 const fixed=rows.every(x=>!x.attempts.some(y=>y.status==='running'));
 if(fixed){assert.equal(sum(rows,'amount'),billed);assert.equal(sum(rows,'held'),inFlight)}
 assert([...accounts.values()].every(l=>l.committed<=30*a.units));
 const versions=headers.map(({account,appHash,model,harnessHash,suiteHash,version,units},i)=>({label:letters[i],cohort:cohorts[i],account,appHash,model,harnessHash,suiteHash,version,units,
    ...(i>=4?{maxTokens:32768,hold:240000000}:{hold:530000000})}));
 const suite=archivedSuite(rows.find(r=>r.attempts.length).attempts[0].runId,a.suiteHash);
 const catalog=suite.catalog.filter(r=>r.scope==='atomic');
 const untested=catalog.filter(r=>!plugins.some(p=>p.id===r.id)).map(r=>({id:r.id,title:r.title,source:r.source,tools:r.registryTools,
   ids:suite.tasks.filter(t=>t.plugin===r.id).map(t=>t.id)}));
 const accountsView=Array.from(accounts,([account,l])=>({account,billed:l.billed,committed:l.committed,held:l.held,
   heldCalls:sum(l.summary.filter(s=>s.state==='held'),'n'),limit:30*a.units}));
 const out={at:now(),versions,first,latest,comparisons,plugins,untested,accounts:accountsView,billed,tariff:sum(rows,'tariff'),inFlight,fixed,rows};
 const time=new Date(Date.parse(out.at)+28800000).toISOString().slice(0,19).replace('T',' ');
 const md=['# 36 个原子插件的端到端结果','',
   '北京时间 '+time+'。累计提交 '+first.submitted+'/180 题，已有首次结果 '+first.n+' 题，通过 '+first.ok+' 题。'+(first.n===180?'首测完整成功率 ':'已有结果中的通过率 ')+first.rate+'。最近一次提交已有结论的题目通过 '+display(latest)+'。','',
   '首次口径保留首次提交后的中断、失败和阻塞。最近一次按时间排序，复测可能更差。每题只取一个结果，测试中的最新提交暂不进入最近一次通过率的分母。','',
   '按用量回执与[时段单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)折算 '+money(out.tariff)+' 元。按峰时保护价计 '+money(billed)+' 元。两账本未结预留 '+money(inFlight)+' 元，包括进行中和缺少回执的调用。按发起时间分档，跨时段请求以平台最终账单为准。账户另有用量，不能从余额变化推算本轮实扣。'+(fixed?'账本与逐题合计相符。':'任务仍在运行，各表读数有时间差。'),'',
   '|批次|计划数|首次提交|首次通过|最近通过|回执折算（元）|未结预留（元）|','|---|---:|---:|---:|---:|---:|---:|'];
 const title=['首批校准','其余基础','筛选计算','同会话追问','证据论述','3 小时常驻'];
 const docs={};
 const timeline=progression(rows,versions,money);
 const detail=observations(rows);
 out.progression=timeline.summaries;
 out.observations=detail.all;
 docs['history.md']=timeline.text;
 docs['observations.md']=detail.text;
 const tasks=rows.length+untested.reduce((n,p)=>n+p.ids.length,0);
 const scoped=rows.filter(x=>x.batch!=='b06');
 const coverage=['# 题库覆盖与未测插件','',
   '题库共 '+catalog.length+' 个单源插件、'+tasks+' 题。本轮选中 '+plugins.length+' 个插件、'+rows.length+' 题。其余 '+untested.length+' 个插件未实测，不给成功率。','',
   '全题库尚无完整成功率。按已确认首次通过数除以全部题数计算，已确认通过占比 '+first.ok+'/'+tasks+'（'+pct(first.ok,tasks)+'）。','',
   '|未测插件|来源|配套工具|题号|','|---|---|---|---|'];
 for(const p of untested)coverage.push('|'+[p.title,p.source,p.tools.join(' · '),p.ids.join('、')].join('|')+'|');
 coverage.push('','[本轮实测插件及明细](RESULTS.md)');
 docs['coverage.md']=coverage.join('\n');
 const failed=['# 最近一次未通过的任务','',
   '保留独立评审原判，待判项不作失败处理。编号定位到同一运行目录中的 trace.jsonl、result.json 和 judge.json。','',
   '|题号|插件|版本|结论|未满足项|评审依据|运行编号|','|---|---|---|---|---|---|---|'];
 for(const x of rows.filter(r=>done(r.latest)&&r.latest!=='PASS')){
   const t=x.attempts.findLast(y=>y.submitted);
   failed.push('|'+[x.id,x.title,t.version,t.verdict,t.criteria?.flatMap((s,i)=>s==='pass'?[]:['M'+(i+1)]).join('、')||'—',
     String(t.reason??t.status).replaceAll('|','、').replace(/[\r\n]+/g,' '),t.runId].join('|')+'|');
 }
 docs['failures.md']=failed.join('\n');
 for(const [i,key] of allBatches.entries()){
  const X=rows.filter(x=>x.batch===key),values=k=>stats(X.map(x=>x[k])),f=values('first'),l=values('latest');
  md.push('|'+['['+key+' '+title[i]+']('+key+'.md)',X.length,f.submitted,display(f),display(l),money(sum(X,'tariff')),money(sum(X,'held'))].join('|')+'|');
  const doc=['# 第 '+(i+1)+' 批 · '+title[i],'','截至 '+time+'，初次提交 '+f.submitted+'/'+X.length+'。首次已判 '+display(f)+'，最近已判 '+display(l)+'。回执折算 '+money(sum(X,'tariff'))+' 元，未结预留 '+money(sum(X,'held'))+' 元。','',
   '|题号|插件|各版首次判定|首测通过率|最近通过率|费用（元）|预留（元）|','|---|---|---|---:|---:|---:|---:|'];
  for(const x of X)doc.push('|'+[x.id,x.title,traceCell(x),stats([x.first]).rate,stats([x.latest]).rate,money(x.tariff),money(x.held)].join('|')+'|');
  doc.push('','## 各次记录','','|题号|版本|运行编号|结论|未满足判据|回执折算（元）|','|---|---|---|---|---|---:|');
  for(const x of X)for(const t of x.attempts)doc.push('|'+[x.id,t.version,t.runId,t.verdict??t.status,t.criteria?.flatMap((s,j)=>s==='pass'?[]:['M'+(j+1)]).join('、')||'—',money(t.tariff)].join('|')+'|');
  if(key==='b06'){
   doc.push('','## 常驻执行次数','','每个版本分别列出。调度记录中的完成数还需核对源回执、实际留存、变化判断与通知。','',
     '|插件|版本|开始时间（北京时间）|结束时间（北京时间）|满窗|自主完成|失败|辅助|重试|','|---|---|---|---|---|---:|---:|---:|---:|');
   const local=s=>s?new Date(Date.parse(s)+28800000).toISOString().slice(0,19).replace('T',' '):'—';
   for(const x of X)for(const t of x.attempts.filter(a=>a.window)){
     const w=t.window;
     doc.push('|'+[x.title,t.version,local(w.started),local(w.deadline),w.full?'是':'否',w.autonomous,w.failedExecutions,w.assisted,w.retries].join('|')+'|');
   }
  }
  doc.push('','[返回汇总和符号说明](RESULTS.md) · [证据与费用明细](evidence.json)');
  docs[key+'.md']=doc.join('\n');
 }
 md.push('','一次性题首测 '+display(stats(scoped.map(x=>x.first)))+'，最近 '+display(stats(scoped.map(x=>x.latest)))+'。','',
  '[逐题失败原因](failures.md) · [版本和复测收益](history.md) · [常驻执行明细](observations.md) · [全题库覆盖及未测插件](coverage.md)','',
  '## 费用保护','','|账本|按峰时计价（元）|未结笔数|未结预留（元）|占用上限（元）|授权（元）|','|---|---:|---:|---:|---:|---:|');
 for(const [i,x] of accountsView.entries())md.push('|'+[i?'优化版':'原版',money(x.billed),x.heldCalls,money(x.held),money(x.committed),money(x.limit)].join('|')+'|');
 md.push('','## 版本配对','','只配对题号和任务指纹相同、两边都有独立判定的首次提交。复测偏重原失败题，线上数据会变化，单次差异不能证明长期收益。','',
  '|版本|同题数|前版|后版|新增通过|退化|','|---|---:|---:|---:|---|---|');
 for(const q of comparisons)md.push('|'+[q.from+' → '+q.to,q.n,display(q.previous),display(q.current),q.improved.join('、')||'无',q.regressed.join('、')||'无'].join('|')+'|');
 md.push('','## 插件、来源与配套工具','','✓ 通过，× 失败，阻为阻塞，断为中断，? 为未验证，… 为进行中或待评，— 为未提交。箭头两侧为各版首次判定。费用含复测。','',
   '|插件|来源|工具|'+labels.join('|')+'|首次|最近|费用（元）|','|---|---|---|:-:|:-:|:-:|:-:|:-:|---:|---:|---:|');
 for(const p of plugins)md.push('|'+[p.title,p.source,p.tools.join(' · '),...p.results,display(p.first),display(p.latest),money(p.tariff)].join('|')+'|');
 md.push('','## 版本和核验','','|版本|应用指纹|执行框架|首次已判|回执折算（元）|','|---|---|---|---:|---:|');
 for(const [i,v] of versions.entries())md.push('|'+[v.label+' '+v.cohort,v.appHash.slice(0,12),v.harnessHash.slice(0,12),display(stats(rows.map(r=>r.tests[i]))),money(sum(rows.flatMap(r=>r.attempts.filter(t=>t.version===v.label)),'tariff'))].join('|')+'|');
 if(cohorts.includes('scope04'))md.push('','E 版沿用优化账本，增加可核验的网页工具别名映射。涉及网页别名的配对同时改变了证据识别，不能单独归功于产品。旧判定保留。E 版新请求在发出前[限定输出](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/)不超过 32,768 tokens。按完整 1,048,576 输入和最大输出，以峰时价预留 2.40 元。先前请求保留原 5.30 元预留，未回填用量。');
 if(cohorts.includes('mail05'))md.push('','F 版仅修改了邮件归档里的卡号遮盖，沿用 E 版框架、输出限制和同一优化账本。');
 if(cohorts.includes('claims06'))md.push('','G 版补充指定日历名、网页字段边界和仓库链接，限定各来源可支持的结论，区分最新一个版本与查询返回数量。与 F 版共用执行框架、传输限制及账本。');
 md.push('','A 版使用首测账本。B、C、D 共用优化账本，两个账本各限 30 元。题库 '+a.version+'，题库指纹 '+a.suiteHash.slice(0,12)+'，执行框架 '+a.harnessHash.slice(0,12)+'，模型 '+a.model+'。C 版 OpenReview 论述题中断后，其余新启动的论述题将每轮运行时限调整为 210 秒，详见各批次 launch.json。常驻测试使用每日计划，测试环境按真实 30 分钟触发，满 3 小时检查 5 次不同自主实例及有效源回执。','',
  '[逐次费用、版本、判据和 trace 索引](evidence.json)。原始资料仅本地保存，使用 test/.private/atomic/runs/运行编号/题号/trace.jsonl 定位。');
 docs['RESULTS.md']=md.join('\n');docs['evidence.json']=out;
 for(const [name,v] of Object.entries(docs))writeNew(path.join(dir,name),v);
 writeNew(path.join(dir,'sha256.json'),Object.fromEntries(Object.keys(docs).map(k=>[k,digest(path.join(dir,k))])));
 console.log(JSON.stringify({dir,first,latest,comparisons:comparisons.map(x=>[x.from+x.to,x.previous.ok,x.current.ok,x.n]),billed:cny(billed),held:cny(inFlight)}));
}
