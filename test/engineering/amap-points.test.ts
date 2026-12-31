import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {ensureSourceTimers} from "../../server/timers.js";
import {executeTool} from "../../server/gateway.js";
import {openContract,evidence} from "../../server/quality.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {queryAmapRoute,geocodeAmap,fetchAmapSourceItems,type AmapFetchOptions} from "../../server/plugins/builtin/amap.js";

const base="https://93.184.216.34",apiKey="synthetic-route";
const req={origin:"中心广场",destination:"会展中心",city:"示例市"};
const other={...req,destination:"车站"};
function transport(){
  const lookup:string[]=[],live:URL[]=[];
  let fail=0;
  const fetchImpl:typeof fetch=async input=>{
    const url=new URL(String(input));
    assert.ok(url.origin===base||url.origin==="https://93.184.216.35");
    if(url.pathname==="/v3/geocode/geo"){
      const address=url.searchParams.get("address")!;
      lookup.push(address);
      if(fail-->0)return Response.json({status:"1",geocodes:[{location:"bad"}]});
      const location=address===req.origin?"116,40":address===req.destination?"118,41":"119,42";
      return Response.json({status:"1",geocodes:[{location,city:"示例市"}]});
    }
    assert.match(url.pathname,/^\/v3\/direction\//);
    live.push(url);
    const data={distance:"2400",duration:String(60*(12+live.length))};
    return Response.json({status:"1",route:{paths:[data],transits:[data]}});
  };
  const opts:AmapFetchOptions={apiKey,apiBaseUrl:base,routeBatch:{owner:{},token:{}},fetchImpl,maxRetries:0};
  return {opts,lookup,live,fetchImpl,failNext:()=>{fail=1;}};
}
function fixture(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-route-points-"));
  const store=new Store(dir),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  const fake=transport(),old=globalThis.fetch;
  globalThis.fetch=fake.fetchImpl;
  t.after(()=>{globalThis.fetch=old;runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  runtime.plugins.update("amap",{enabled:true,config:{apiBaseUrl:base,apiKey}});
  return {...fake,runtime,store};
}

test("only successful address resolutions are reused across travel modes, never traffic or arrival estimates",async()=>{
  const {opts,lookup,live}=transport();
  const first=await queryAmapRoute(req,opts);
  const second=await queryAmapRoute({...req,mode:"transit"},opts);
  const third=await queryAmapRoute(other,opts);
  const repeat=await queryAmapRoute(req,opts);
  assert.deepEqual(lookup,[req.origin,req.destination,other.destination]);
  assert.equal(live.length,4);
  assert.equal(live[1].searchParams.get("city"),req.city);
  assert.deepEqual([first,second,third,repeat].map(r=>r.durationMinutes),[13,14,15,16]);
  assert.deepEqual([first,second,third].map(r=>r.destinationCoords),["118,41","118,41","119,42"]);
  await geocodeAmap(req.origin,{city:req.city},opts);
  await geocodeAmap(req.origin,{city:req.city},opts);
  assert.equal(lookup.length,5);
  await queryAmapRoute({origin:"116,40",destination:"118,41"},opts);
  assert.equal(lookup.length,5);
});

test("simultaneous route calls share identical lookups and keep separate live queries",async()=>{
  const {opts,lookup,live}=transport();
  const rows=await Promise.all(Array.from({length:12},()=>queryAmapRoute(req,opts)));
  assert.deepEqual(lookup,[req.origin,req.destination]);
  assert.equal(live.length,12);
  assert.equal(new Set(rows.map(r=>r.durationMinutes)).size,12);
});

test("one broken geocode cannot turn independent concurrent route requests into additional failures",async()=>{
  const {opts,lookup,live,failNext}=transport();
  failNext();
  const settled=await Promise.allSettled([queryAmapRoute(req,opts),queryAmapRoute(other,opts)]);
  assert.equal(settled[0].status,"rejected");
  assert.equal(settled[1].status,"fulfilled");
  assert.deepEqual(lookup,[req.origin,req.origin,other.destination]);
  assert.equal(live.length,1);
});

test("city, spelling, user, API base, key, request options and attempt delimit endpoint reuse",async()=>{
  const {opts,lookup}=transport();
  await queryAmapRoute(req,opts);
  await queryAmapRoute({...req,origin:req.origin+"东门"},opts);
  assert.equal(lookup.length,3);
  await queryAmapRoute({...req,city:"另一市"},opts);
  assert.equal(lookup.length,5);
  for(const patch of [{apiKey:"new-key"},{apiBaseUrl:"https://93.184.216.35"},{maxRetries:1},{skipPublicUrlCheck:true},
    {routeBatch:{...opts.routeBatch!,owner:{}}},{routeBatch:{...opts.routeBatch!,token:{}}},{routeBatch:undefined},{routeBatch:undefined}]){
    const n=lookup.length;
    await queryAmapRoute(req,{...opts,...patch});
    assert.equal(lookup.length,n+2);
  }
  await assert.rejects(queryAmapRoute(req,{...opts,apiKey:""}),/Key/);
});

test("errors, malformed points, revoked credentials and expired batches cannot serve a stale endpoint",async t=>{
  const {opts,lookup,failNext,live}=transport();
  let tick=1_000;
  t.mock.method(Date,"now",()=>tick);
  failNext();
  await assert.rejects(queryAmapRoute(req,opts),/未能解析/);
  assert.equal(live.length,0);
  await queryAmapRoute(req,opts);
  assert.equal(lookup.length,3);
  tick+=59_999;
  await queryAmapRoute(req,opts);
  assert.equal(lookup.length,3);
  tick++;
  await queryAmapRoute(req,opts);
  assert.equal(lookup.length,5);
  tick--;
  await queryAmapRoute(req,opts);
  assert.equal(lookup.length,7);
});

test("endpoint reuse is bounded even in a large batch",async()=>{
  const {opts,lookup}=transport();
  const request=(i:number)=>queryAmapRoute({origin:"116,40",destination:"车站"+i},opts);
  for(let i=0;i<65;i++)await request(i);
  assert.equal(lookup.length,65);
  await request(0);
  assert.equal(lookup.length,65);
  await request(64);
  assert.equal(lookup.length,66);
});

test("worker and chat retain a separate receipt per call and respect revocation and attempt changes",async t=>{
  const {runtime,store,lookup,live}=fixture(t);
  const allowedTools=["amap_route"],root=store.defaultFilesDir();
  const runId="run_synthetic",task=store.createManualTask({instruction:"查询通勤时间"});
  const c=openContract(store,{id:runId,runId,taskId:task.id,goal:task.instruction!});
  const drafts=new RunDrafts(runId,root);
  async function run(curr:RunDrafts){
    let result:any;
    await (runtime as any).handleToolRequest({connected:true,send:(r:any)=>{result=r;}},task,runId,
      {requestId:"query-"+live.length,name:"amap_route",args:req},allowedTools,curr);
    return result;
  }
  assert.ok(!(await run(drafts)).isError);
  assert.ok(!(await run(drafts)).isError);
  assert.equal(lookup.length,2);
  const rows=evidence(store,c).filter(e=>e.kind==="operation");
  assert.equal(rows.length,2);
  assert.notEqual(rows[0].payload.call,rows[1].payload.call);
  assert.notEqual(rows[0].payload.outputHash,rows[1].payload.outputHash);
  assert.doesNotMatch(JSON.stringify(rows),/synthetic-route|routeBatch/);
  assert.ok(!(await run(new RunDrafts(runId,root))).isError);
  assert.equal(lookup.length,4);
  const chat=openContract(store,{id:"turn",goal:"查询通勤时间"});
  const send=(contract:typeof chat)=>executeTool(store,{contract,allowedTools},"amap_route",req);
  assert.ok(!(await send(chat)).isError);
  assert.ok(!(await send(chat)).isError);
  assert.equal(lookup.length,6);
  assert.ok(!(await send(openContract(store,{id:"other",goal:chat.goal}))).isError);
  assert.equal(lookup.length,8);
  await runtime.plugins.notifyChanged("amap");
  assert.ok(!(await send(chat)).isError);
  assert.equal(lookup.length,10);
  const count=live.length;
  runtime.plugins.update("amap",{enabled:false});
  assert.ok((await send(chat)).isError);
  assert.ok((await run(drafts)).isError);
  assert.equal(live.length,count);
});

test("three commute sources share coordinates only in the same timer pass",async t=>{
  const {runtime,store,lookup,live}=fixture(t);
  const sources=[req,{...req,mode:"transit"},other].map((config,i)=>
    store.addSource({name:"通勤"+i,type:"amap",config}));
  store.addMonitor({name:"通勤",sourceIds:sources.map(s=>s.id),intent:"检查预计时间",enabled:true});
  const now=new Date();
  ensureSourceTimers(store,now);
  await (runtime as any).fireDueTimers(now,()=>false);
  assert.equal(lookup.length,3);
  assert.equal(live.length,3);
  await (runtime as any).fireDueTimers(new Date(now.getTime()+86_400_000),()=>false);
  assert.equal(lookup.length,6);
  assert.equal(live.length,6);
  await runtime.plugins.fetchSource(sources[0]);
  assert.equal(lookup.length,8);
  assert.equal(live.length,7);
});

test("a change in traffic updates the alert and deduplication identity even at identical coordinates",async()=>{
  const {lookup,live,opts}=transport();
  const source={config:{...req,maxMinutes:14}};
  const config={apiKey,apiBaseUrl:base};
  const [daily]=await fetchAmapSourceItems(source,config,opts);
  const [alert]=await fetchAmapSourceItems(source,config,opts);
  assert.match(daily.title,/通勤播报/);
  assert.match(alert.title,/通勤预警/);
  assert.notEqual(daily.externalId,alert.externalId);
  assert.equal(live.length,2);
  assert.equal(lookup.length,2);
});
