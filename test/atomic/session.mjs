import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {channel} from 'node:diagnostics_channel';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import express from 'express';
import {releaseShoppingReads} from '../../server/plugins/builtin/life/shopping-rush.ts';
import {Store} from '../../server/store.ts';
import {Runtime} from '../../server/runtime.ts';
import {buildUserApp} from '../../server/user-app.ts';
import {withHarnessTrace} from '../../server/harness.ts';
import {requirePaidBatch} from '../../server/test-spend.ts';
import {loopbackRequest} from '../lib/loopback-request.mjs';
import {matchesWorkerTrace,observeCase,windowActivation} from '../lib/business-observation.mjs';
import {json,sha} from '../lib/business-plan.mjs';
import {now,hash,materialize,writeNew,walk} from './suite.mjs';
import {requirements,isResource,permitted,readPayload} from './access.mjs';
import {binding,resourceFactory,chatFactory,configure,scrubber,readiness,allowed} from './connections.mjs';

const hosts={
 '01':'export.arxiv.org','02':'huggingface.co','03A':'api2.openreview.net','03B':'eutils.ncbi.nlm.nih.gov',
 '04':'api.github.com','05A':'registry.npmjs.org','05B':'pypi.org','05C':'api.osv.dev',
 '06':'example.com','07':'example.com','08':'hn.algolia.com','10':'www.v2ex.com',
 '18A':'open.feishu.cn','22':'calendar.google.com','25A':'api.frankfurter.dev','25B':'api.coingecko.com',
 '26A':'qt.gtimg.cn web.ifzq.gtimg.cn smartbox.gtimg.cn','29':'geocoding-api.open-meteo.com api.open-meteo.com',
 '30':'restapi.amap.com','31':'kyfw.12306.cn www.12306.cn','42A':'itunes.apple.com',
 '42B':'api.substack.com podcast.latent.space','43A':'store.steampowered.com','43B':'api.steampowered.com',
};
export function sourcePolicy(t){
 if(requirements[t.plugin]){
  const {config,missing,invalid}=binding(t.plugin);
  return (url,method)=>!missing.length&&!invalid.length&&permitted(t.plugin,config,url,method);
 }
 const list=new Set((t.id==='AT-07-03'?'www.rfc-editor.org':hosts[t.plugin]||'').split(' ').filter(Boolean));
 return (url,method)=>{
  if(url.protocol!=='https:'||url.port||!list.has(url.hostname))return false;
  if(['06','07'].includes(t.plugin)&&url.href!==t.prompts[0].match(/https:\/\/[A-Za-z0-9./-]+/)[0])return false;
  if(t.plugin==='04'&&!/^\/(repos\/cli\/cli\/(releases|issues)|search\/code)(\/|$)/.test(url.pathname))return false;
  if(t.plugin==='04'&&url.pathname==='/search/code'){
   const q=url.searchParams.get('q')??'';
   if(!/^(GH_TOKEN\s+repo:cli\/cli|repo:cli\/cli\s+GH_TOKEN)$/i.test(q.trim()))return false;
  }
  if(method==='POST')return t.plugin==='18A'&&url.pathname==='/open-apis/auth/v3/tenant_access_token/internal'||t.plugin==='05C';
  return ['GET','HEAD'].includes(method);
 };
}
export function lease(t,record){
 if(!t.observation)return;
 return ({frequency},date,nominal)=>{
  if(frequency!=='daily')return nominal;
  const next=new Date(date.getTime()+t.observation.scheduleIntervalMs);
  record('cadence',{frequency,nominal:nominal.toISOString(),next:next.toISOString()});
  return next;
 };
}
export function paidAdmission(){
 assert(/^atomic-[a-z0-9-]{1,40}$/.test(process.env.HERON_TEST_CNY_LEDGER??''),'requires dedicated atomic ledger');
 assert(process.env.DEEPSEEK_API_KEY?.trim(),'missing model key');
 assert.equal(process.env.HERON_TEST_MODEL_QUEUE,'1');
 return requirePaidBatch();
}
// Each session runs alone in a process. Block unexpected fetches before dispatch.
// The undici log additionally audits redirects. Exact tool inputs are checked by the judge.
export async function execute({suite,t,dir,runId,workerSnapshotDir,paid}){
 const row=suite.catalog.find(r=>r.id===t.plugin);
 assert(!readiness(suite,row)&&t.required.every(name=>allowed(row).includes(name)),t.id);
 if(paid)paidAdmission();
 const {clean,encode}=scrubber(),started=now(),auth=randomUUID();
 const storeDir=path.join(dir,'store'),workspace=path.join(storeDir,'files'),trace=path.join(dir,'trace.jsonl');
 const prompts=materialize(t,started);
 fs.mkdirSync(workspace,{recursive:true});
 writeNew(path.join(dir,'task.json'),{...t,prompts,started,runId,paid});
 let active=true,seq=0,submitted=false,origin,server,store,runtime,last=0,sessionId,window;
 const record=(kind,data)=>{
  if(data?.type==='thinking_delta'||data?.assistantMessageEvent?.type==='thinking_delta')return;
  if(active)fs.appendFileSync(trace,encode({seq:++seq,at:now(),kind,data})+'\n');
 };
 const errors=[],turns=[],receipts=[],hostsSeen=new Set(),violations=new Set();
 let status='setup_error',requests=0;
 const traceEvents=e=>{
  if(e.type==='model_request')requests++;
  if(e.type==='tool_execution_end'&&!e.isError)receipts.push(e.toolName);
  record('harness',e);
 };
 const permit=sourcePolicy(t),original=globalThis.fetch,stream=channel('undici:request:create');
 // A task detail is within scope only after the bound account returned
 // its ID to this run and the user requested an owner comparison.
 const ownerQuery=t.plugin==='19A'&&t.prompts.some(p=>/按负责人|按执行人/.test(p));
 const detailUrls=new Set();
 const ok=(u,m)=>u.origin===origin||ownerQuery&&submitted&&m==='GET'&&detailUrls.has(u.href)||paid&&submitted&&u.origin==='https://api.deepseek.com'&&m==='POST'||
  (submitted||['18A','22'].includes(t.plugin))&&permit(u,m);
 const watch=({request:r})=>{
  if(r.origin===origin)return;
  const u=new URL(r.path,r.origin);
  hostsSeen.add(u.hostname);
  if(!ok(u,r.method))violations.add(u.hostname);
  record('network',{host:u.hostname,method:r.method,pathHash:sha(u.pathname),allowed:ok(u,r.method)});
 };
 stream.subscribe(watch);
 globalThis.fetch=async(input,init)=>{
  const u=new URL(input?.url??input),m=(init?.method??input?.method??'GET').toUpperCase();
  if(!ok(u,m)||m==='POST'&&u.origin!==origin&&u.origin!=='https://api.deepseek.com'&&requirements[t.plugin]&&!readPayload(t.plugin,binding(t.plugin).config,init?.body)){
   violations.add(u.hostname);record('denied',{host:u.hostname,method:m});
   throw Error('network outside atomic scope');
  }
  const response=await original(input,requirements[t.plugin]&&u.origin!==origin&&u.origin!=='https://api.deepseek.com'?{...init,redirect:'error'}:init);
  if(ownerQuery&&m==='POST'&&u.origin==='https://api.dingtalk.com'&&u.pathname.endsWith('/org/tasks/query')&&response.ok){
    detailUrls.clear();
    const body=await response.clone().json();
    for(const r of body.todoCards??[])if(typeof r.taskId==='string'&&/^[-A-Za-z0-9_]{1,160}$/.test(r.taskId)&&!r.isDone)
      detailUrls.add(u.origin+u.pathname.replace(/\/org\/tasks\/query$/,'/tasks/')+r.taskId);
  }
  return response;
 };
 const send=async(route,init={})=>{
  const response=await loopbackRequest(origin,route,init,auth,record);
  if(!response.ok)throw Error(route+' HTTP '+response.status);
  return response;
 };
 const api=async(route,init)=>(await send(route,init)).json();
 const workerFile=id=>path.join(dir,'workers',id+'.json');
 const valid=(id,task)=>/^[\w-]+$/.test(id)&&fs.existsSync(workerFile(id))&&matchesWorkerTrace(json(workerFile(id)),id,task);
 async function capture(label){
  const state=(await api('/api/bootstrap')).state;
  const waiting=(await api('/api/interactions')).requests,runs=(await api('/api/runs?limit=500')).runs;
  const outbox=(await api('/api/outbox?limit=200')).outbox;
  for(const r of runs.filter(r=>r.endedAt&&r.tracePath&&/^[\w-]+$/.test(r.id)&&!fs.existsSync(workerFile(r.id)))){
   try{
    const archive=await api('/api/runs/'+r.id+'/trace');
    assert(matchesWorkerTrace(archive,r.id,r.taskId));
    writeNew(workerFile(r.id),encode(archive));
   }catch{record('missing_worker',{id:r.id})}
  }
  for(const row of store.db.all('SELECT * FROM task_evidence WHERE seq>? ORDER BY seq',last)){
   record('control',{...row,payload:JSON.parse(row.payload)});last=row.seq;
  }
  const body={state,waiting,runs,outbox};
  record('snapshot',{label,...body});
  return body;
 }
 async function chat(message,i){
  paidAdmission();
  record('submit',{message,sessionId,i});
  submitted=true;
  const response=await send('/api/chat',{method:'POST',body:JSON.stringify({message,workspaceDir:workspace,sessionId})});
  const turn={i,done:false,answer:''};
  turns.push(turn);
  function consume(line){
   if(!line.startsWith('data: '))return;
   const e=JSON.parse(line.slice(6));
   record('sse',e);
   if(e.type==='user'){
    if(sessionId)assert.equal(e.sessionId,sessionId);
    sessionId=e.sessionId;turn.sessionId=sessionId;
   }
   if(e.type==='delta')turn.answer+=e.text;
   if(e.type==='replace')turn.answer=e.text;
   if(e.type==='done')turn.done=true;
   if(e.type==='error')errors.push(clean(String(e.message??'stream error')).slice(0,240));
  }
  let buffer='';
  for await(const chunk of response.body.pipeThrough(new TextDecoderStream())){
   const lines=(buffer+chunk).split('\n');buffer=lines.pop();
   for(const line of lines)consume(line);
  }
  consume(buffer);
  writeNew(path.join(dir,'outputs','turn-'+(i+1)+'.json'),encode(turn));
  assert(turn.done&&turn.sessionId&&!errors.length,'incomplete turn');
 }
 try{
  record('start',{id:t.id,hash:t.taskHash,paid});
  store=new Store(storeDir,lease(t,record));
  const provider='deepseek',model='deepseek-flash';
  store.upsertApiConnection({name:'原子验收',provider,model,makeActive:true});
  store.updateSettings({provider,model,backgroundProvider:provider,backgroundModel:model,demoMode:false,paused:true});
  runtime=new Runtime(store,{autoBackup:false,concurrency:1,workerSnapshotDir,feishuClientFactory:t.plugin==='18A'?chatFactory:isResource(t.plugin)?resourceFactory(t.plugin):undefined});
  for(const p of runtime.plugins.listViews())if(p.enabled&&!p.locked)runtime.plugins.update(p.id,{enabled:false});
  assert(!runtime.plugins.enabled('evolution'));
  const app=express();
  app.use((req,res,next)=>req.get('x-round')===auth?withHarnessTrace(traceEvents,next):res.sendStatus(403));
  app.use(express.json({limit:'10mb'}));app.use(buildUserApp(store,runtime));
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  origin='http://127.0.0.1:'+server.address().port;
  await configure(suite,row,store,record,api);
  const before=await capture('before');
  assert(!violations.size&&!requests,'unexpected setup traffic');
  status='prepared';
  if(paid){
   paidAdmission();
   const armed=Date.now();
   store.updateSettings({paused:false});
   runtime.start();
   for(const [i,p] of prompts.entries())await chat(p,i);
   for(let i=0;i<60&&store.listTasks().some(t=>['running','queued'].includes(t.status));i++)await delay(1000);
   const after=await capture('after');
   status=after.waiting.some(q=>!before.waiting.some(b=>b.id===q.id))?'waiting_user':'pending_judge';
   if(t.observation&&status==='pending_judge'){
    const subjects=store.listSchedules().filter(m=>m.enabled);
    if(subjects.length!==1)status='invalid_schedule';
    else{
     const start=windowActivation({armed,before:before.state,subjects,captured:Date.now()});
     const tracker=observeCase({start,subjects,hasTrace:valid,policy:t.observation});
     for(;;){
      const body=await capture('observation');
      window={...tracker.collect(body,Date.now()),policy:t.observation};
      record('window',window);
      if(window.full||violations.size)break;
      await delay(Math.max(1,Math.min(tracker.deadline-Date.now(),t.observation.sampleMs)));
     }
     writeNew(path.join(dir,'window-evidence.json'),encode(window));
     if(!window.autonomousWindow)status='incomplete_window';
    }
   }
  }
 }catch(e){
  status=submitted?'execution_error':'setup_error';
  errors.push(clean(String(e.message)).slice(0,350));
  record('error',{errors});
  if(origin)try{await capture('exception')}catch{record('exception_capture_error',{})}
 }finally{
  runtime?.stop();
  if(store)await releaseShoppingReads(store);
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  store?.close();stream.unsubscribe(watch);globalThis.fetch=original;
 }
 if(violations.size)status='out_of_scope';
 const result={id:t.id,taskHash:t.taskHash,runId,started,ended:now(),status,paid,submitted,errors,requests,
  turns:turns.length,completeTurns:turns.filter(x=>x.done).length,receipts,hosts:[...hostsSeen],violations:[...violations]};
 record('end',result);active=false;
 const evidence=Object.fromEntries(fs.readdirSync(dir).filter(x=>x!=='store').sort().flatMap(k=>walk(path.join(dir,k)))
   .map(f=>[path.relative(dir,f).replaceAll('\\','/'),sha(fs.readFileSync(f))]));
 const output={...result,evidence,evidenceHash:hash(evidence)};
 writeNew(path.join(dir,'result.json'),encode(output));
 return output;
}
