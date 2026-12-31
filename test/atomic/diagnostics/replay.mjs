// Schema regression on existing worker trace files. Does not rerun any user task.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {root,sha} from '../../lib/business-plan.mjs';
import {main,now,stamp,hash,writeNew} from '../suite.mjs';
import {workerReceipts,digest} from '../audit.mjs';
import {matchesWorkerTrace} from '../../lib/business-observation.mjs';
export function replay(){
 const from=path.join(root,'test/.private/rounds'),key=stamp()+'-'+randomUUID().slice(0,8);
 const dir=path.join(root,'test/.private/atomic/diagnostics',key);
 const rows=[],chat=[];
 for(const campaign of fs.readdirSync(from).filter(n=>/^2026122[12]T\d+Z-[\da-f]+$/.test(n)).sort()){
  const d=path.join(from,campaign);
  for(const id of fs.readdirSync(d).filter(n=>/^S\d+-(?:C|S)\d+/.test(n)).sort()){
   const workers=path.join(d,id,'workers');
   if(fs.existsSync(workers))for(const n of fs.readdirSync(workers).filter(n=>/^run_[\w-]+\.json$/.test(n)).sort()){
    const file=path.join(workers,n),b=fs.readFileSync(file);
    const record=JSON.parse(b),w=record.trace;
    assert(matchesWorkerTrace(record,n.slice(0,-5),w.taskId),n);
    const messages=w.messages;
    const original=messages.filter(m=>m.role==='toolResult'&&!m.isError).map(m=>m.toolName);
    const entries=messages.flatMap(m=>m.toolCalls??[]);
    const accepted=workerReceipts(messages);
    const expected=entries.filter(c=>c?.id&&c.name&&c.isError===false&&c.result?.trim());
    assert.deepEqual([...accepted],expected.map(c=>[c.id,c.name]));
    assert(!entries.some(c=>c.isError&&accepted.has(c.id)));
    rows.push({campaign,id,n,sha256:sha(b),status:w.result?.status,calls:entries.length,
      original:original.length,accepted:accepted.size,errored:entries.filter(c=>c.isError).length,
      incomplete:entries.filter(c=>!c.isError&&!accepted.has(c.id)).length});
   }
   if(!campaign.startsWith('20261222'))continue;
   const trace=path.join(d,id,'trace.jsonl');
   if(!fs.existsSync(trace))continue;
   const buf=fs.readFileSync(trace);
   const events=buf.toString().trim().split('\n').filter(Boolean).map(l=>JSON.parse(l))
      .filter(e=>e.channel==='harness'&&e.event?.type==='tool_execution_end').map(e=>e.event);
   chat.push({campaign,id,sha256:sha(buf),calls:events.length,errored:events.filter(e=>e.isError).length,
     accepted:events.filter(e=>e.isError===false&&e.result?.content?.some(c=>c.type==='text'&&c.text?.trim())).length});
  }
 }
 const sum=(items,k)=>items.reduce((n,e)=>n+e[k],0);
 const index={rows,chat};assert(rows.length&&sum(rows,'calls'));
 const meta={key,at:now(),type:'existing_trace_schema_only',audit:digest(fileURLToPath(new URL('../audit.mjs',import.meta.url))),
  script:digest(fileURLToPath(import.meta.url)),indexHash:hash(index),workers:rows.length,withCalls:rows.filter(r=>r.calls).length,
  recognizedBefore:rows.filter(r=>r.original).length,recognizedAfter:rows.filter(r=>r.accepted).length,
  allCalls:sum(rows,'calls'),accepted:sum(rows,'accepted'),errors:sum(rows,'errored'),incomplete:sum(rows,'incomplete'),
  doneWithCalls:rows.filter(r=>r.status==='done'&&r.accepted).length,
  foreground:{traces:chat.length,calls:sum(chat,'calls'),errors:sum(chat,'errored'),accepted:sum(chat,'accepted')}};
 writeNew(path.join(dir,'index.json'),index);writeNew(path.join(dir,'summary.json'),meta);
 return meta;
}
if(main(import.meta.url))console.log(JSON.stringify(replay()));
