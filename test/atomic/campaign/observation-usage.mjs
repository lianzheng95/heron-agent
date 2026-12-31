// Read-only cross-check. Source reads and an actual acceptance in the same
// contract are required. An empty token counter alone cannot prove local work.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {file} from './meter.mjs';

export function localReceipt(trace,events,complete) {
  if(!complete||trace.usage?.inputTokens!==0||trace.usage?.outputTokens!==0||
      trace.messages.some(m=>m.role==='assistant'))return false;
  const checks=events.filter(e=>e.kind==='control'&&e.data.contract_id===trace.runId&&e.data.kind==='verification');
  return checks.length===1&&checks[0].data.payload.method==='structured_observation'&&checks[0].data.payload.decision==='PASS';
}

export function observationUsage(stage,receipts,cost){
  const db=new DatabaseSync(file,{readOnly:true});
  let calls;
  try{
    calls=db.prepare('SELECT at,stage,state,miss,hit,output FROM calls WHERE stage IN (?,?)').all(stage,stage+'-worker');
  }finally{db.close()}
  assert.equal(calls.length,cost.calls);
  const paid=calls.filter(c=>c.state==='billed');
  const tokens=rows=>rows.reduce((n,c)=>n+c.miss+c.hit+c.output,0);
  assert.equal(tokens(paid),cost.tokens.input+cost.tokens.cacheRead+cost.tokens.output);
  const started=receipts.flatMap(r=>r.attempts.map(a=>Date.parse(a.startedAt)));
  const first=Math.min(...started);
  const recurring=paid.filter(c=>c.at>=first||c.stage===stage+'-worker');
  const local=receipts.filter(r=>r.attempts.length===1&&r.attempts[0].local&&
    !calls.some(c=>c.at>=Date.parse(r.attempts[0].startedAt)&&c.at<=Date.parse(r.attempts[0].endedAt)));
  return {local:local.length,localChanges:local.filter(r=>r.code==='c').length,paid:paid.length,
    pending:calls.length-paid.length,total:tokens(paid),recurring:tokens(recurring),recurringCalls:recurring.length};
}

export function usageTable(rows){
  const metrics=rows.map(r=>[r.id,r.usage.local,r.receipts.length,r.usage.localChanges,
    r.usage.total-r.usage.recurring,r.usage.recurring,r.usage.total,r.usage.paid,r.usage.pending]);
  const sum=metrics.reduce((acc,row)=>acc.map((n,i)=>i===0?'合计':n+row[i]),['',0,0,0,0,0,0,0,0]);
  return ['## 模型用量与程序核验','',
    '只有全部必需工具成功、后台用量为零、同一实例有程序核验回执且执行期间账本无模型请求，才计入程序完成。重试实例单列在上方，不计入程序完成。变化提醒只计独立评审确认正确的部分。',
    '用量包括缓存命中、未命中和输出。按每题首次后台执行的开始时间分隔建计划和运行期，后台模型调用一律归入运行期。未结算请求不估填 token。','',
    '|题号|程序完成|自主实例|其中程序正确提醒|建计划 token|运行期 token|总 token|已计费请求|未结算请求|',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...[...metrics,sum].map(a=>'|'+a.join('|')+'|'),''];
}
