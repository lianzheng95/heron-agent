// Read-only evidence viewer for the independent reviewer. Does not issue judgments.
import fs from 'node:fs';
import path from 'node:path';
import {json} from '../../lib/business-plan.mjs';
import {candidates} from './launch.mjs';
import {lines,workerReceipts} from '../audit.mjs';
const max=Number(process.env.REVIEW_CHARS??400),picks=process.argv.slice(2);
if(!picks.length)throw Error('Select plugins explicitly');
const clip=x=>String(x??'').slice(0,max);
for(const x of candidates().filter(x=>x.stage.startsWith('b06')&&picks.includes(x.id.split('-')[1]))){
 const file=k=>path.join(x.folder,k);
 if(!fs.existsSync(file('trace.jsonl')))continue;
 const events=lines(file('trace.jsonl'));
 const t=json(file('task.json'));
 console.log(x.id,x.key,x.r?.status??'open',t.prompts,t.criteria);
 const ctl=events.filter(e=>e.kind==='control');
 const schedule=ctl.find(e=>e.data.payload.tool==='schedule_task');
 if(schedule)console.log('schedule #'+schedule.seq,schedule.data.payload);
 const reply=file('outputs/turn-1.json');
 if(fs.existsSync(reply))console.log('initial',json(reply).answer);
 const shots=events.filter(e=>e.kind==='snapshot'),last=shots.at(-1)?.data;
 const w=events.findLast(e=>e.kind==='window');
 if(w)console.log('window #'+w.seq,w.data.started,w.data.deadline,'full',w.data.full,'autonomous',w.data.autonomous,'failed',w.data.failedExecutions,'assisted',w.data.assisted,'tries',w.data.retries);
 const notices=new Map();
 for(const e of shots)for(const r of e.data.outbox??[])if(!notices.has(r.id))notices.set(r.id,[e.seq,r.taskId,r.status,r.channel]);
 console.log('outbox first seen',Array.from(notices.values()),'last snapshot',shots.at(-1)?.seq,'denied',events.filter(e=>e.kind==='denied').map(e=>e.seq));
 const workers=file('workers');
 if(!fs.existsSync(workers)){console.log('no worker traces');continue}
 for(const r of fs.readdirSync(workers).filter(k=>k.endsWith('.json')).map(k=>json(path.join(workers,k)).trace).sort((a,b)=>a.startedAt.localeCompare(b.startedAt))){
  const row=last.state.tasks.find(t=>t.id===r.taskId);
  const calls=workerReceipts(r.messages);
  const ran=ctl.filter(e=>e.data.contract_id===r.runId);
  console.log('worker',r.runId,r.taskId,r.startedAt,r.endedAt,'worker status',r.result.status,'task status',row?.status,'receipts',Array.from(calls.values()));
  console.log('actions',ran.filter(t=>t.data.kind==='action').map(t=>[t.seq,t.data.payload.tool,t.data.payload.previous?.taskId]));
  for(const m of r.messages.filter(m=>m.role==='tool'))for(const c of m.toolCalls??[]){
   if(c.name==='finish_task')continue;
   console.log(c.name,clip(JSON.stringify(c.args)),c.isError?'ERROR':'OK',clip(c.result));
  }
  console.log('delivered',clip(row?.summary??row?.error??r.result.error), ran.filter(t=>t.data.kind==='verification').map(e=>[e.seq,e.data.payload.decision,e.data.payload.issues?.[0]?.code]));
 }
}
