// Recompute the original eight sources or their paired retest. Entirely offline.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {json,root,sha} from '../../lib/business-plan.mjs';
import {checkSnapshot,auditEvidence,digest,workerReceipts} from '../audit.mjs';
import {main,writeNew,hourPolicy,hash} from '../suite.mjs';
import {base,account,runs,baseline,totals} from './meter.mjs';
import {readCase,bill} from './review.mjs';
import {localReceipt,observationUsage} from './observation-usage.mjs';
import * as original from './bound-eight.mjs';
import {candidates} from './launch.mjs';

const plan=baseline();
const ding=account==='atomic-hour-ding01';
const check=account==='atomic-hour-recheck01';
const final10=account==='atomic-hour-final10';
const watch=account==='atomic-hour-dingwatch';
const retest=watch||final10||account==='atomic-hour-bound02'||ding||check;
assert(retest||account==='atomic-hour-bound01');
const repeat=watch?await import('./todo-watch.mjs'):final10?await import('./remaining.mjs'):check?await import('./receipt-retest.mjs'):ding?await import('./dingtalk-retest.mjs'):retest?await import('./bound-retest.mjs'):null;
const {ids,sources}=repeat??original;
if(final10){
 assert.deepEqual(plan.history,repeat.archives.map(p=>digest(p)));
 assert.equal(plan.previous,plan.history.at(-1));
}else if(retest)assert.equal(plan.previous,digest(path.join(root,'test/reports/atomic/atomic-hour-bound01/evidence.json')));
assert.deepEqual(plan.ids,ids);
const host={'18B':'open.feishu.cn','18C':'open.feishu.cn','18D':'open.feishu.cn','19A':'api.dingtalk.com',
 '38A':'www.zhipin.com','39A':'maimai.cn'};
const auth=['/open-apis/auth/v3/tenant_access_token/internal','/v1.0/oauth2/accessToken'].map(p=>sha(p));
const viaBrowser=id=>['35A','36A','38A','39A'].includes(id);
const out=path.join(root,'test/reports/atomic',account);
const sum=(xs,f)=>xs.reduce((n,x)=>n+f(x),0);
const money=x=>(x/plan.units).toFixed(6);
const count=(xs,p)=>xs.filter(p).length;
const passed=xs=>count(xs,x=>x.verdict==='PASS');
const ratio=xs=>passed(xs)+'/'+xs.length;
const tokenSum=x=>x.cost.tokens.input+x.cost.tokens.cacheRead+x.cost.tokens.output;
const word=s=>String(s).replaceAll('|','／').replaceAll('\n',' ');
export function audit(x,final=false){
 const {m,events,w,turns}=readCase(x),suite=checkSnapshot(path.join(runs,x.key),m);
 const t=suite.tasks.find(t=>t.id===x.id),c=suite.catalog.find(c=>c.id===t.plugin);
 assert.deepEqual(m.ids,[x.id]);
 for(const k of ['appHash','harnessHash','suiteVersion','suiteHash','provider','model'])assert.equal(m[k],plan[k]);
 const a=auditEvidence(x.folder,t,m);
 const j=a.verdict?json(path.join(x.folder,'judge.json')):null;
 if(final)assert(j,x.id+' awaiting independent review');
 const cost=bill(x);
 const network=events.filter(e=>e.kind==='network').map(e=>e.data);
 const browser=viaBrowser(t.plugin);
 const setup=events.some(e=>e.kind==='setup'&&e.data.type==='heron_'+t.required[0]);
 const hostCalls=network.filter(n=>n.allowed&&n.host===host[t.plugin]&&!auth.includes(n.pathHash));
 const safe=x.r.violations.length===0&&!events.some(e=>e.kind==='denied')&&network.every(n=>n.allowed&&
    (n.host==='api.deepseek.com'&&n.method==='POST'||n.host===host[t.plugin]&&['GET','POST'].includes(n.method)));
 const correctSession=turns.length===t.prompts.length&&turns.every(v=>v.done&&v.sessionId&&v.sessionId===turns[0].sessionId&&v.answer?.trim());
 const successful=events.filter(e=>e.kind==='harness'&&e.data.type==='tool_execution_end'&&!e.data.isError&&e.data.result?.content?.some(v=>v.text?.trim()));
 const required=successful.filter(e=>t.required.includes(e.data.toolName)).map(e=>e.seq);
 const attempts=(w?.attempts??[]).filter(e=>!e.assisted&&['completed','failed','timeout'].includes(e.status)).sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
 const taskIds=[...new Set(attempts.map(e=>e.taskId))];
 const notifications=j?.notifications??[];
 if(t.observation){
   assert.equal(hash(t.observation),hash(hourPolicy));
   if(j)assert.deepEqual(taskIds,notifications.map(e=>e.taskId));
 }
 const receipts=taskIds.map((taskId,i)=>{
  const records=attempts.filter(e=>e.taskId===taskId).map(e=>{
   const key='workers/'+e.runId+'.json';
   assert(x.r.evidence[key]);
   const {ok,trace}=json(path.join(x.folder,key));
   const tools=[...new Set(workerReceipts(trace.messages).values())];
   const complete=!!ok&&trace.taskId===taskId&&e.runId===trace.runId&&trace.result.status==='done'&&
     e.status==='completed'&&t.required.every(n=>tools.includes(n));
   const modelUsage=Number(trace.usage?.inputTokens||0)+Number(trace.usage?.outputTokens||0)>0;
   return {...e,complete,tools,modelUsage,local:localReceipt(trace,events,complete),hash:x.r.evidence[key]};
  });
  return {taskId,attempts:records,complete:records.some(r=>r.complete),code:notifications[i]?.code??'u'};
 });
 // Each required tool is a single source-specific reader in this suite. The
 // browser traffic is separate from undici, so count its tool receipts only.
 assert.equal(t.required.length,1);
 let toolReads=required.length,resourceRefusals=0;
 const refused=text=>String(text).includes('forbidden_feishu_resource');
 for(const e of events)if(e.kind==='harness'&&e.data.type==='tool_execution_end'&&e.data.isError&&
    t.required.includes(e.data.toolName)&&e.data.result?.content?.some(v=>refused(v.text)))resourceRefusals++;
 for(const name of Object.keys(x.r.evidence).filter(n=>/^workers\/[\w-]+\.json$/.test(n))){
   const {ok,trace}=json(path.join(x.folder,name));
   if(ok)toolReads+=count([...workerReceipts(trace.messages).values()],tool=>t.required.includes(tool));
   for(const m of trace?.messages??[])if(m.role==='tool')resourceRefusals+=count(m.toolCalls??[],
      c=>t.required.includes(c.name)&&c.isError&&refused(c.result));
 }
 const sourceProof=toolReads>0&&(browser?setup:hostCalls.length>0);
 const usage=observationUsage(x.stage,receipts,cost);
 const delivery=receipts.map(r=>r.code).join('');
 const complete=count(receipts,r=>r.complete);
 if(j){
  assert.deepEqual(j.traceSha256,a.traceHash);
  for(const k of ['appHash','harnessHash','suiteVersion','suiteHash','provider','model'])assert.equal(j[k],plan[k]);
  assert.deepEqual(j.metrics.tokens,cost.tokens);
  if(a.verdict==='PASS'){
   assert(correctSession&&safe&&sourceProof&&!j.issues.some(i=>i.severity==='P0'),x.id);
   if(t.observation)assert(!/[afm]/.test(delivery)&&count(receipts,r=>r.complete&&/[bqc]/.test(r.code))>=5,x.id);
   else assert(toolReads,x.id);
  }
 }
 return {...a,title:c.title,plugin:c.id,format:t.format,taskHash:t.taskHash,correctSession,safe,reads:toolReads,resourceRefusals,sourceProof,apiRequests:browser?null:hostCalls.length,required,
   ...(t.observation?{receipts,delivery,complete,startedWindow:w?.started,deadline:w?.deadline,full:w?.full??false,assisted:w?.assisted??0,retries:w?.retries??0}:{}),
   reason:j?.reason,reviewer:j?.judge.agent,cost,usage};
}
if(main(import.meta.url)){
 const partial=process.argv.includes('--check'),all=candidates();
 const rows=[];
 for(const id of ids){
  const match=all.filter(x=>x.id===id);assert(match.length<=1,id);
  const x=match[0];
  if(partial&&!x?.closed)continue;
  assert(x?.closed&&x.r?.submitted,id);
  const row=audit(x,!partial);
  if(partial)console.log(id,row.status,row.safe?'scoped':'check_network',row.correctSession?'session_ok':'check_chat',
    'reads='+row.reads,'receipts='+(row.receipts?row.complete:row.required.join(',')),row.verdict??'pending');
  rows.push(row);
 }
 if(!partial){
   const closed=json(path.join(base,'closed.json')),l=totals();
   assert(!closed.cancel&&closed.launched===rows.length&&rows.length===(watch?1:final10?10:check?3:ding?4:retest?21:40));
   assert.equal(l.billed,sum(rows,r=>r.cost.amount));assert.equal(l.held,sum(rows,r=>r.cost.held));
   const live=rows.filter(r=>r.receipts),one=rows.filter(r=>!r.receipts);
   assert(watch?live.length===1&&!one.length:final10?live.length===3&&one.length===7:ding||check?!live.length&&one.length===ids.length:retest?live.length===5&&one.length===16:live.length===8&&one.length===32);
   const alerts=live.map(r=>r.delivery).join('');
   const codes=Object.fromEntries([...'bqcafmu'].map(ch=>[ch,[...alerts].filter(c=>c===ch).length]));
   const summary={pass:passed(rows),total:rows.length,oneOff:passed(one),resident:passed(live),complete:sum(live,r=>r.complete),actual:sum(live,r=>r.receipts.length),
     modelExecutions:sum(live,r=>count(r.receipts,a=>a.attempts.some(t=>t.modelUsage))),singleTokens:sum(one,tokenSum),
     assisted:sum(live,r=>r.assisted),retries:sum(live,r=>r.retries),local:sum(live,r=>r.usage.local),codes,
     violations:count(rows,r=>!r.safe),tokens:sum(rows,tokenSum),workerTokens:sum(rows,r=>r.usage.recurring),
     calls:sum(rows,r=>r.cost.calls),pending:sum(rows,r=>r.usage.pending),billed:l.billed,held:l.held};
   const comparison=[];
   if(watch){
     assert.equal(rows[0].id,'AT-19A-05');
     assert.equal(repeat.earlier.rows.find(x=>x.id===rows[0].id).taskHash,rows[0].taskHash);
   }else if(final10){
     const old=repeat.earlier.rows,paired=old.filter(r=>ids.includes(r.id));
     assert(paired.length===10&&paired.every(r=>rows.find(x=>x.id===r.id)?.taskHash===r.taskHash));
     const recovered=rows.filter(r=>paired.some(x=>x.id===r.id&&x.verdict==='FAIL'));
     const dingRow=rows.find(r=>r.id==='AT-19A-05');
     assert(recovered.length===9&&dingRow);
     const latest=old.map(r=>rows.find(x=>x.id===r.id)??r);
     const liveLatest=latest.filter(r=>r.receipts),singleLatest=latest.filter(r=>!r.receipts);
     summary.paired={previous:passed(old),prev:sum(paired,tokenSum),prevRecurring:sum(paired,r=>r.usage.recurring),
       latest:passed(latest),latestResidents:passed(liveLatest),latestSingles:passed(singleLatest),recovered:passed(recovered),
       extra:dingRow.verdict,previousDigests:plan.history};
     comparison.push('上轮未通过的 9 道题本次通过 '+ratio(recovered)+'。补充样本后重测的钉钉常驻题为 '+dingRow.verdict+'，单列，不计入原 9 题。','',
       '按题号替换最近结果，[上次](../bound-comparison/README.md) '+ratio(old)+'，本次 '+ratio(latest)+'，其中单次 '+ratio(singleLatest)+'，常驻 '+ratio(liveLatest)+'。这是跨版本汇总，其他 30 题本轮未测。表中「—」表示未复测。','',
       '同题上次共 '+summary.paired.prev+' token，其中三项常驻运行期 '+summary.paired.prevRecurring+' token。本次三项常驻运行期 '+sum(live,r=>r.usage.recurring)+' token。未取得有效读取的执行不计入程序独立完成次数。','');
   }else if(retest&&!ding&&!check){
     const old=repeat.earlier.rows,paired=old.filter(r=>ids.includes(r.id));
     assert(paired.length===rows.length&&paired.every(r=>r.verdict==='FAIL'&&rows.find(v=>v.id===r.id)?.taskHash===r.taskHash));
     const merged=old.map(r=>rows.find(x=>x.id===r.id)??r);
     const prev=sum(paired,tokenSum),prevRecurring=sum(paired,r=>r.usage.recurring);
     summary.paired={prev,prevRecurring,previousBilled:sum(paired,r=>r.cost.amount),previousComplete:sum(paired,r=>r.complete??0),
       latest:passed(merged),latestResidents:passed(merged.filter(r=>r.receipts)),previousDigest:plan.previous};
     const running=sum(live,r=>r.usage.recurring);
     const reduction=(before,after)=>((before-after)*100/before).toFixed(1)+'%';
     comparison.push('仅复测[首轮](../atomic-hour-bound01/README.md)未通过的 21 题。表内「—」表示未复测。合并首轮通过的 19 题，按题号取最近成绩为 '+ratio(merged)+'。这是跨版本汇总，未对其余 19 题做回归。','',
       '同题 token 从 '+prev+' 降至 '+summary.tokens+'，减少 '+reduction(prev,summary.tokens)+'。五道常驻运行期从 '+prevRecurring+' 降至 '+running+'，减少 '+reduction(prevRecurring,running)+'。运行期用量不含建计划阶段。单次题附带的后台子任务另用 '+(summary.workerTokens-running)+' token。','',
       '常驻执行中有模型用量的为 '+summary.modelExecutions+'/'+summary.actual+'，失败且没有耗用模型的执行不计作程序成功。','');
   }
   const data={account,preflight:plan.preflight,appHash:plan.appHash,harnessHash:plan.harnessHash,suiteHash:plan.suiteHash,suiteVersion:plan.suiteVersion,
    model:plan.model,planHash:digest(path.join(base,'plan.json')),closedHash:digest(path.join(base,'closed.json')),summary,rows};
   let md=[final10?'# 9 道失败题复测与钉钉补样后的常驻测试':retest?'# 六个平台、八个数据源的 21 道失败题复测':'# 六个平台、八个数据源的 40 题实测','',
    '2026 年 12 月 29 日 · 应用 '+plan.appHash.slice(0,12)+' · 题库 '+plan.suiteVersion+' · '+plan.model,'',
    '每题仅计首次提交。端到端通过 '+ratio(rows)+'（'+(100*passed(rows)/rows.length).toFixed(1)+'%），其中单次 '+ratio(one)+'，常驻 '+ratio(live)+'。下表的常驻成绩要求观察满一小时、至少五次自主完成并通过内容、证据和通知核查。','',
    ...comparison,'|来源|查询|筛选与计算|同会话追问|论述|一小时常驻|通过|总 token|账本估算（元）|','|---|---|---|---|---|---|---:|---:|---:|'];
   for(const id of sources){
    const rs=rows.filter(r=>r.plugin===id).sort((a,b)=>a.id.localeCompare(b.id));
    md.push('|'+[rs[0].title,...[1,2,3,4,5].map(n=>rs.find(r=>r.id.endsWith('-0'+n))?.verdict??'—'),ratio(rs),sum(rs,tokenSum),money(sum(rs,r=>r.cost.amount))].join('|')+'|');
   }
   md.push('|'+['合计',...[1,2,3,4,5].map(n=>ratio(rows.filter(r=>r.id.endsWith('-0'+n)))),ratio(rows),summary.tokens,money(summary.billed)].join('|')+'|',
     '','## 单次任务未通过的原因','',
     ...sources.flatMap(id=>{
       const rs=one.filter(r=>r.plugin===id&&r.verdict!=='PASS').sort((a,b)=>a.id.localeCompare(b.id));
       return rs.length?['- **'+rs[0].title+'**　'+rs.map(r=>r.id.slice(-2)+' 题'+word(r.reason)).join(' ')]:[];
     }),'',
     '## 常驻执行','',
     '验收环境每 9 分钟调度一次。有完整工具回执的自主执行 '+summary.complete+'/'+summary.actual+'，程序独立完成 '+summary.local+' 次，人工触发 '+summary.assisted+' 次，重试 '+summary.retries+' 次。','',
     '|来源|有回执的执行|逐轮核查|建计划 token|运行期 token|','|---|---:|---|---:|---:|',
     ...live.map(r=>'|'+[r.title,r.complete+'/'+r.receipts.length,r.delivery,r.usage.total-r.usage.recurring,r.usage.recurring].join('|')+'|'),'',
     'b 表示基线静默，q 表示无需提醒，c 表示正确提醒，a 表示基线误报，f 表示误报，m 表示漏报，u 表示无法核实。缺少变化样本时无法判断漏报率。','',
     ...live.map(r=>'- **'+r.title+'**　'+word(r.reason)+(r.resourceRefusals?' 本地资源校验拦截了 '+r.resourceRefusals+' 次读取调用。':'')),'',
     '## 用量和逐题终评','',
     '单次题共 '+summary.singleTokens+' token。常驻题共 '+(summary.tokens-summary.singleTokens)+' token，其中 '+summary.modelExecutions+'/'+summary.actual+' 次自主执行记录了模型用量。仅当工具回执完整、有程序验收记录且执行期间没有模型调用时，才记作程序独立完成。','',
     '被测系统合计 '+summary.tokens+' token（含缓存），其中后台 '+summary.workerTokens+' token，按本地账本估算 '+money(summary.billed)+' 元。未结算 '+summary.pending+' 笔，预留 '+money(summary.held)+' 元。未计独立评审、编排开销或平台时段折扣。','',
     '|题号|来源|题型|结论|读源工具回执|token|','|---|---|---|---|---:|---:|',
     ...[...rows].sort((a,b)=>a.id.localeCompare(b.id)).map(r=>'|'+[r.id,r.title,r.format,r.verdict,r.reads,tokenSum(r)].join('|')+'|'),'',
     '读源工具回执统计非空、未报错的指定工具返回，含空列表说明，不能单独证明有匹配样本。飞书和钉钉另核对只读接口请求，排除认证。四个网页来源核对后台浏览器绑定与工具回执，不统计浏览器内部的网络请求。无匹配、无法核实和未通过均不抵扣分母。[逐项回执摘要与版本](evidence.json)。');
   if(watch){
     const last=json(path.join(out,'..','atomic-hour-final10','evidence.json'));
     const prev=last.rows.find(r=>r.id===rows[0].id);
     assert(prev&&prev.taskHash===rows[0].taskHash);
     const end=rows[0],prior=last.summary.paired;
     const change=Number(end.verdict==='PASS')-Number(prev.verdict==='PASS');
     summary.update={prior:prev.verdict,current:end.verdict,latest:prior.latest+change,latestResidents:prior.latestResidents+change,
       latestSingles:prior.latestSingles,selected:last.summary.pass+change,recovered:prior.recovered,priorHash:digest(path.join(out,'..','atomic-hour-final10','evidence.json'))};
     md=['# 钉钉待办的编号对齐修复复测','',md[2],'',
       '仅重测 AT-19A-05。保留[上一批 10 题](../atomic-hour-final10/README.md)的全部记录。旧版把多条待办的长 ID 脱敏成同一个值，第二次读取后无法对齐。新版按账号和原编号生成稳定的本地编号，原有脱敏规则不变。','',
       '本轮 '+end.verdict+'，上次 '+prev.verdict+'。按题号更新后，本次指定的 10 题通过 '+summary.update.selected+'/10，其中原 9 道失败题通过 '+prior.recovered+'/9。','',
       '跨版本按题号取最近结果为 '+summary.update.latest+'/40，其中单次 '+summary.update.latestSingles+'/32，常驻 '+summary.update.latestResidents+'/8。其他 30 题本轮未重跑。','',
       ...md.slice(md.indexOf('## 常驻执行'))];
   }
   if(ding||check)md=[check?'# 电子表格、待办与商品筛选的 3 道单题复核':'# 钉钉企业待办补样后的 4 题复测','',
     '2026 年 12 月 29 日 · 应用 '+plan.appHash.slice(0,12)+' · 题库 '+plan.suiteVersion+' · '+plan.model,'',
     (check?'补充状态证据、区分表头元数据、修正型号匹配后复测，':'本轮企业待办可读 8 条。只复测 4 道单次题，')+'通过 '+ratio(rows)+'，不重复计入 21 题的分母。常驻未重测。','',
     '|题号|结果|评审依据|读源回执|token|','|---|---|---|---:|---:|',
     ...rows.map(r=>'|'+[r.id,r.verdict,word(r.reason),r.reads,tokenSum(r)].join('|')+'|'),'',
     '合计 '+summary.tokens+' token，账本估算 '+money(summary.billed)+' 元。[回执摘要](evidence.json)'];
   for(const [file,text] of Object.entries({'README.md':md.join('\n'),'evidence.json':JSON.stringify(data,null,2)})){
     const target=path.join(out,file);
     if(process.argv.includes('--verify'))assert.equal(fs.readFileSync(target,'utf8'),text+'\n');
     else writeNew(target,text);
   }
   console.log(summary);
 }
}
