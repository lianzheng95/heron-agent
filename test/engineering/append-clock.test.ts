import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {appendObservation,routeBinding,alignSnapshot} from "../../server/append-clock.js";
import {localISO} from "../../server/observation-time.js";
import {digest,openContract,appendEvidence,evidence,type Contract,type Evidence,type Receipt} from "../../server/quality.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {Store} from "../../server/store.js";
import {executeTool} from "../../server/gateway.js";
import {inspect,snapshotCandidate,reviewInput} from "../../server/verifier.js";
import {deliver} from "../../server/delivery.js";

const instant="2026-02-14T10:25:42.300Z",time=localISO(instant)!;
const day=time.slice(0,10),rounded=time.slice(0,16)+":00"+time.slice(-6);
const name="log/events.jsonl",file="log/snap.jsonl",audit="log/checks.jsonl";
const route="中心广场→展览中心",goal="用 amap_route 查询 "+route+"，追加到 "+name+"，observed_at 为查询时刻。";
const eventGoal="每条新信息追加写入 "+name+"，含 observed_at（ISO 时间）。";
const batchGoal="使用 hf_search_models，追加快照到 "+file+"，fetched_at=实际采集时间。另向 "+audit+" 追加审计。";
const row={date:day,observed_at:rounded,route,mode:"驾车",source:"amap_route",status:"normal",duration_min:20,distance_km:3.5};
const query={origin:"市区中心广场南门",destination:"展览中心正门",mode:"driving"};
const binding=routeBinding(goal,query)!;
const raw="高德驾车路线：市区中心广场南门 → 展览中心正门\n- 预计耗时：20 分钟\n- 距离：3.5 km";
const receipt:Receipt={tool:"amap_route",status:"ok",observedAt:instant,call:"q",excerpt:raw,outputHash:digest(raw),routeBinding:binding};
const event={tool:"monitor_event",taskId:"t",monitorId:"m",sourceId:"s",url:"https://example.test/account",
  receivedAt:instant,publishedAt:"2026-02-14T10:25:40.100Z"};
const item={date:day,observed_at:rounded,url:event.url};
const contract=(goal:string)=>({id:"r",taskId:"t",runId:"r",goal,executionDate:day} as Contract);
const op=(payload:Receipt)=>({kind:"operation",payload} as Evidence);
const action=(payload:unknown)=>({kind:"action",payload} as Evidence);
const json=(v:unknown)=>JSON.stringify(v)+"\n";
const clock=(text:string,ops=[op(receipt)])=>appendObservation(contract(goal),ops,name,text);
const snapshot={date:day,fetched_at:rounded,models:[{id:"m/two"}],datasets:[{id:"d/one"}]};
const auditRow={date:day,fetched_at:rounded,rules:["daily"],alerts:[]};
const batch=["模型","数据集"].map((kind,i)=>{
  const excerpt="Hugging Face "+kind+"检索结果（共 1 条）：\n- "+(i?"d/one":"m/two")+" (♥10 · ↓5)";
  return op({tool:"hf_search_models",status:"ok",call:"c"+i,observedAt:i?instant:"2026-02-14T10:25:35.222Z",
    excerpt,outputHash:digest(excerpt)});
});
test("route metadata follows the actual response, not JSON values, order or a different route",()=>{
  const input=json({...row,note:"空 格 不能 丢"}).replace(/":/g,'": ').replace("\n","\r\n");
  const res=clock(input)!;
  assert.equal(res.content,input.replace(rounded,time));
  assert.equal(res.proof.requestedHash,digest(input));
  assert.equal(res.proof.appendedHash,digest(res.content));
  assert.equal(res.proof.addedBytes,Buffer.byteLength(res.content));
  assert.deepEqual(res.proof.changes[0].operations,[1]);
  assert.equal(clock(res.content),undefined);
  for(const delta of [{mode:"公交"},{route:"甲区广场→展览中心"},{source:"amap_route + 天气"},{distance_km:4},{duration_min:21},
    {observed_at:rounded.slice(0,16)+rounded.slice(-6)},{observed_at:"2026-02-14T00:00:00Z"},{date:"2026-02-13"}])
    assert.equal(clock(json({...row,...delta})),undefined);
});
test("multiple matches, redacted sources, missing metadata and duplicated records never select a query",()=>{
  for(const delta of [{redacted:true},{clipped:true},{excerpt:"changed"},{status:"error" as const},{observedAt:"invalid"}])
    assert.equal(clock(json(row),[op({...receipt,...delta})]),undefined);
  assert.equal(clock(json(row),[op(receipt),op(receipt)]),undefined);
  assert.equal(clock(json(row)+json(row)),undefined);
});
test("decline duplicate keys, ambiguous clock fields, stale dates, unrelated paths and old records",()=>{
  const src=json(row);
  for(const body of [src.replace("{",'{"observed_at":"old",'),src.replace("{",'{"observed\\u005fat":"old",'),
    src+"invalid",src+json({...row,date:"2000-03-04"}),json({...row,fetched_at:rounded}),json({...row,note:rounded})])
    assert.equal(clock(body),undefined);
  for(const g of [goal.replace("追加","读到"),"按分钟"+goal,goal+"原样保留。",goal.replace(name,"other/"+name)])
    assert.equal(appendObservation(contract(g),[op(receipt)],name,src),undefined);
});
test("an error is timed only from the last matching throttle, never converted to a valid route",()=>{
  const er={...row,status:"error",duration_min:null,distance_km:null};
  const failure:Receipt={...receipt,status:"error",excerpt:"高德地图 API 10021（QPS 超限）"};
  const list=[op({...failure,observedAt:"2026-02-14T10:25:38.987Z"}),op(failure)];
  const adjusted=clock(json(er),list)!;
  assert.equal(adjusted.content,json({...er,observed_at:time}));
  assert.equal(adjusted.proof.changes[0].basis,"query_error");
  assert.deepEqual(adjusted.proof.changes[0].operations,[2]);
  for(const delta of [{routeBinding:undefined},{status:"ok" as const},{excerpt:"unsupported"}])
    assert.equal(clock(json(er),[op({...failure,...delta})]),undefined);
  assert.equal(clock(json(er),[...list,op(receipt)]),undefined);
  assert.equal(clock(json({...er,distance_km:0}),list),undefined);
});
test("ambiguous address mappings do not yield a route binding",()=>{
  assert.match(binding,/^[a-f0-9]{64}$/);
  assert.equal(routeBinding(goal+"，中心广场南门→展览中心正门",query),undefined);
  assert.equal(routeBinding(goal,{...query,origin:query.destination}),undefined);
  assert.equal(routeBinding(goal,{...query,mode:"other"}),undefined);
  assert.notEqual(routeBinding(goal,{...query,mode:"transit"}),binding);
});
test("a monitor-only record uses the arrival of this event, ignoring arbitrary source fields",()=>{
  const apply=(e:unknown,other:Evidence[]=[])=>appendObservation(contract(eventGoal),[action(e),...other],name,json(item),"m");
  assert.equal(apply({...event,observedAt:"9999"})!.content,json({...item,observed_at:time}));
  for(const delta of [{monitorId:"n"},{taskId:"x"},{url:"https://example.test/other"},{receivedAt:undefined},{publishedAt:"2026-02-14T12:00:00.000Z"}])
    assert.equal(apply({...event,...delta}),undefined);
  assert.equal(apply(event,[action(event)]),undefined);
  assert.equal(apply(event,[op(receipt)]),undefined);
  assert.equal(apply({...event,publishedAt:"2026-02-14T10:24:01.000Z"}),undefined);
  assert.equal(appendObservation(contract(eventGoal+"不要自动校准时间"),[action(event)],name,json(item),"m"),undefined);
});
test("the current collection must match all IDs in both complete successful results",()=>{
  const apply=(q:Evidence[],input:unknown)=>appendObservation(contract(batchGoal),q,file,json(input));
  assert.equal(apply(batch,snapshot)!.content,json({...snapshot,fetched_at:time}));
  assert.equal(apply([...batch].reverse(),snapshot)!.content,json({...snapshot,fetched_at:time}));
  for(const q of [batch.slice(1),[...batch,...batch],[batch[1],batch[1]],[batch[0],op({...batch[1].payload,clipped:true})]])
    assert.equal(apply(q,snapshot),undefined);
  assert.equal(apply(batch,{...snapshot,datasets:[{id:"other"}]}),undefined);
  assert.equal(apply(batch,auditRow),undefined);
});

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-clock-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const c=openContract(store,{id:"r",runId:"r",taskId:"t",executionDate:day,goal:batchGoal});
  for(const e of batch)appendEvidence(store,c,e.kind,e.payload);
  const drafts=new RunDrafts("r",dir),old="前一日 记录\r\n";
  fs.mkdirSync(path.join(dir,"log"));
  for(const f of [file,audit])fs.writeFileSync(path.join(dir,f),old);
  const ctx={workspaceDir:dir,drafts,runId:"r",taskId:"t",allowedTools:["write_file"],contract:c};
  const put=(f:string,r:unknown)=>executeTool(store,ctx,"write_file",{mode:"append",path:f,content:json(r)});
  const initial="快照已追加到 "+file+"，fetched_at="+rounded+"，审计已追加到 "+audit+"。";
  return {dir,c,store,drafts,old,ctx,initial,put};
}
test("no timing changes outside a live run-owned append and explicit write grant",async t=>{
  const {dir,drafts,ctx,store}=setup(t);
  const args={path:file,content:json(snapshot),mode:"append"};
  assert.ok((await executeTool(store,{...ctx,allowedTools:[]},"write_file",args)).isError);
  assert.ok((await executeTool(store,{...ctx,runId:"other"},"write_file",args)).isError);
  assert.equal(drafts.size,0);
  const write=await executeTool(store,ctx,"write_file",{...args,mode:"overwrite"});
  assert.equal(write.fileEvidence?.appendClock,undefined);
  assert.equal(drafts.read(dir,file).text,json(snapshot));
});
test("both original and delta hashes must agree before updating an explicit current summary",async t=>{
  const {put,dir,store,c,initial,drafts}=setup(t);
  for(const [f,row] of [[file,snapshot],[audit,auditRow]] as const){
    const result=await put(f,row);
    assert.ok(result.content[0].text.includes(time));
  }
  const x=snapshotCandidate(store,c,dir,initial,drafts);
  assert.equal(alignSnapshot(x),initial.replace(rounded,time));
  assert.ok(inspect(x).issues.some(i=>i.code==="STALE_SNAPSHOT_TIME"));
  for(const answer of ["上次"+initial,initial+rounded,initial.replace("fetched_at","triggeredAt"),initial.replace(file,"x")])
    assert.equal(alignSnapshot({...x,answer}),undefined);
  assert.equal(alignSnapshot({...x,documents:{...x.documents,[file]:"changed"}}),undefined);
  const broken=structuredClone(x);
  broken.receipts.at(-1)!.appendClock!.requestedHash="stale";
  assert.equal(alignSnapshot(broken),undefined);
  assert.equal(reviewInput(x).operations.at(-1)!.appendClock![0].basis,"batch");
});
for(const outcome of ["approved","veto","revoked","changed"])test("only reviewed bytes can be published after clock alignment, "+outcome,async t=>{
  const {store,c,dir,initial,drafts,old,put}=setup(t);
  await put(file,snapshot);await put(audit,auditRow);
  let can=true,reviews=0;
  const result=await deliver(store,c,dir,initial,{model:"stub",provider:"test"},{inputTokens:0,outputTokens:0,costUsd:0},
    {started:Date.now(),alive:()=>true,canWrite:()=>can,drafts},async(_s,prompt,data:any)=>{
      reviews++;
      assert.match(prompt,/appendClock/);
      assert.equal(data.finalReply,initial.replace(rounded,time));
      assert.equal(fs.readFileSync(path.join(dir,file),"utf8"),old);
      assert.equal(data.artifacts[file],old+json({...snapshot,fetched_at:time}));
      if(outcome==="revoked")can=false;
      if(outcome==="changed")fs.writeFileSync(path.join(dir,audit),"其他任务");
      const pass=outcome!=="veto";
      return JSON.stringify({decision:pass?"PASS":"UNVERIFIED",checks:[file,audit,"答复"].map(target=>({target,matches:pass,evidence:"核对"})),
        issues:pass?[]:[{code:"UNCLEAR",detail:"证据不足",target:"答复"}]});
    });
  assert.equal(reviews,1);
  assert.equal(result.verdict.decision==="PASS",outcome==="approved",JSON.stringify(result.verdict));
  assert.ok(evidence(store,c).some(e=>e.kind==="action"&&e.payload.tool==="snapshot_clock"));
  assert.equal(fs.readFileSync(path.join(dir,file),"utf8"),outcome==="approved"?old+json({...snapshot,fetched_at:time}):old);
  assert.equal(fs.readFileSync(path.join(dir,audit),"utf8"),outcome==="approved"?old+json({...auditRow,fetched_at:time}):outcome==="changed"?"其他任务":old);
});
