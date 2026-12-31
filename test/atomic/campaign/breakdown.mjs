// All data in this file describes previously submitted runs. A trace symptom
// never changes a verdict and does not establish the sole cause of a failure.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {root,json} from '../../lib/business-plan.mjs';
import {lines,workerReceipts,digest} from '../audit.mjs';

const isPass=t=>t.verdict==='PASS';
const rate=(a,n)=>n?a+'/'+n+'（'+(a*100/n).toFixed(2)+'%）':'—';
export function progression(rows,versions,money){
  const summaries=[],changes=[];
  const once=rows.filter(x=>x.batch!=='b06');
  for(const group of [once,rows.filter(x=>x.batch==='b06')]){
    for(const {label} of versions){
      const step={group:group===once?'一次性':'常驻',label,initial:0,improved:[],regressed:[],repeat:0,pending:0,total:0,passed:0,tariff:0};
      for(const x of group){
        const at=x.attempts.filter(a=>a.version===label);
        step.tariff+=at.reduce((s,t)=>s+t.tariff,0);
        const prior=x.attempts.findLast(a=>a.version<label&&a.submitted);
        const update=at.findLast(t=>t.submitted);
        const last=update??prior;
        if(last?.verdict){step.total++;if(isPass(last))step.passed++;}
        else if(last)step.pending++;
        if(!update)continue;
        if(!prior){step.initial++;continue;}
        if(!prior.verdict||!update.verdict)continue;
        assert(!prior.taskHash||!update.taskHash||prior.taskHash===update.taskHash);
        step.repeat++;
        if(isPass(prior)!==isPass(update)){
          step[isPass(update)?'improved':'regressed'].push(x.id);
          changes.push([x.id,x.title,prior.version,prior.verdict,label,update.verdict,money(update.tariff),prior.taskHash===update.taskHash&&prior.taskHash?'一致':'首轮中断，缺指纹']);
        }
      }
      if(group===once||step.initial||step.repeat||step.tariff)summaries.push(step);
    }
  }
  const text=['# 版本变化和复测收益','',
    '按版本顺序逐题更新，每题取截至该版的最后一次提交。未复测的题沿用旧判，待判的题单列。首次覆盖数增加时不能直接比较两行百分比。复测仅统计前后均已判定的跨版本题目，转为通过和失去通过都列出。','',
    '各版实际样本不同。累计结果不能证明一版软件全量重跑的成功率。未通过包含失败、阻塞、未验证和提交后的中断。','',
    '|范围|截至版本|新增题|跨版复测|转通过|失去通过|本版费用（元）|累计最近通过|待判|',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|'];
  for(const s of summaries)text.push('|'+[s.group,s.label,s.initial,s.repeat,s.improved.length,s.regressed.length,money(s.tariff),rate(s.passed,s.total),s.pending].join('|')+'|');
  text.push('','## 每次通过状态的变化','',
    '含中断恢复。相同题面仍可能有外部来源变化、模型随机性、执行框架或时限调整。只对有完整指纹的同题做版本配对。','',
    '|题号|插件|前版|前判|后版|后判|后次费用（元）|题目指纹|','|---|---|---|---|---|---|---:|---|');
  for(const row of changes)text.push('|'+row.join('|')+'|');
  text.push('','[逐题结果和版本指纹](RESULTS.md) · [原始运行索引](evidence.json)');
  return {summaries,text:text.join('\n')};
}

function signature(task,worker){
  if(task.status==='done')return 'done';
  const msg=String(task.error||worker?.result?.error||'');
  if(/人民币预算不足以预留|等待人民币预算预留超时/.test(msg))return 'funds';
  if(msg.includes('模型请求排队超时'))return 'queue';
  if(/文件|write_file|read_file|读写|本地日志/.test(msg))return 'files';
  if(/核验|验证/.test(msg))return 'review';
  return 'other';
}
export function observations(rows){
  const all=[];
  for(const row of rows.filter(x=>x.batch==='b06')){
    for(const t of row.attempts.filter(a=>a.submitted&&a.window&&a.traceHash)){
      const folder=path.join(root,'test/.private/atomic/runs',t.runId,row.id);
      const file=path.join(folder,'trace.jsonl');
      assert.equal(digest(file),t.traceHash);
      const evidence=json(path.join(folder,'window-evidence.json'));
      const events=lines(file),snap=events.findLast(e=>e.kind==='snapshot');
      const window=events.findLast(e=>e.kind==='window');
      const workers=path.join(folder,'workers');
      const byRun=new Map((fs.existsSync(workers)?fs.readdirSync(workers):[]).filter(n=>n.endsWith('.json')).map(n=>{
        const w=json(path.join(workers,n)).trace;
        return [w.runId,w];
      }));
      const runs=[];
      for(const instance of evidence.attempts??[]){
        const task=snap.data.state.tasks.find(x=>x.id===instance.taskId);
        const worker=byRun.get(instance.runId);
        assert(task&&worker?.taskId===task.id,row.id);
        const seen=new Set(workerReceipts(worker.messages).values());
        const receipts=row.required.filter(tool=>seen.has(tool));
        const actions=events.filter(e=>e.kind==='control'&&e.data.contract_id===instance.runId&&e.data.kind==='action');
        const prior=actions.find(e=>e.data.payload.tool==='schedule_observation'&&e.data.payload.previous);
        const quiet=actions.find(e=>e.data.payload.tool==='schedule_record_only');
        runs.push({runId:instance.runId,started:instance.startedAt,assisted:instance.assisted,
          state:signature(task,worker),receipts,previousRef:prior?.seq,quietRef:quiet?.seq});
      }
      all.push({id:row.id,title:row.title,version:t.version,runId:t.runId,latest:t===row.attempts.findLast(a=>a.submitted),
        snapshot:snap.seq,window:window?.seq,runs});
    }
  }
  const text=['# 常驻任务逐次执行核对','',
    '这里只统计已封存观察记录的实际执行实例。计划创建失败、未进入观察或执行前中断的题仍在[常驻题全表](b06.md)中。表中一行对应一次版本提交。','',
    '按最后一次状态区分已完成、人民币预算预留不足、请求排队超时、文件相关错误、核验未完成和其他失败。分类只描述可确认的末端现象。较早版本的排队超时可能包含预算等待，不能全部归为费用不足。一次实例在预算拦截前也可能已读过数据源。','',
    '读取列为该次执行存在至少一项题定工具成功回执的次数。前次记录和仅记录列为控制事件次数。这三列可重合，不计入成功率。最终验收仍依据完整时长、五次不同自主完成、全部必选项和独立判定。','',
    '|插件|版本|执行|完成|预留不足|排队超时|文件|核验|其他|读取|前次记录|仅记录|快照序号|',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|'];
  const count=runs=>[runs.length,...['done','funds','queue','files','review','other'].map(k=>runs.filter(r=>r.state===k).length),
    runs.filter(r=>r.receipts.length).length,runs.filter(r=>r.previousRef).length,runs.filter(r=>r.quietRef).length];
  for(const a of all)text.push('|'+[a.title,a.version,...count(a.runs),'#'+a.snapshot].join('|')+'|');
  for(const label of [...new Set(all.map(a=>a.version))].sort())
    text.push('|'+['按版小计',label,...count(all.filter(a=>a.version===label).flatMap(a=>a.runs)),''].join('|')+'|');
  text.push('|'+['最近一次提交','合计',...count(all.filter(a=>a.latest).flatMap(a=>a.runs)),''].join('|')+'|',
    '','[逐次索引](evidence.json) 的 observations 列出运行编号、源工具和相关事件序号。快照序号定位到本次提交的 trace.jsonl。');
  return {all,text:text.join('\n')};
}
