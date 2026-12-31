import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import {snapshotCandidate} from "../../server/verifier.js";
import {healthCoverage} from "../../server/health-coverage.js";
import {appleHealthPlugin} from "../../server/plugins/builtin/apple-health.js";
import type {HealthRead,HealthRequest} from "../../server/plugins/health-request.js";
import type {PluginToolContext} from "../../server/plugins/types.js";

const goal="工作区 sample/ 里的 Apple Health 导出 export.xml。请只用这份数据，交叉核验，逐日对比 2024-02-27 至 2024-03-01 的步数、静息心率，说明缺失和统计口径。请直接回复 Markdown，不要写文件。";
const draft="## 日值表\n已按日对照记录。";
const row=(day:string,kind:string,n:number,unit="count")=>'<Record type="HKQuantityTypeIdentifier'+kind+'" startDate="'+day+' 09:00:00 +0800" unit="'+unit+'" value="'+n+'"/>';
function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-turn-")),root=path.join(dir,"files");
  const file=path.join(root,"sample","export.xml");
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,[row("2024-01-09","StepCount",14444),row("2024-02-27","StepCount",1),
    row("2024-02-28","StepCount",2),row("2024-02-29","RestingHeartRate",60),
    row("2024-02-29","RestingHeartRate",70),row("2024-03-08","RestingHeartRate",955),
    row("2024-02-28","BodyMass",4321,"kg")].join("\n"));
  const store=new Store(dir),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  runtime.plugins.update("apple_health",{enabled:true,config:{exportPath:file}});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{force:true,recursive:true});});
  const streams:fs.ReadStream[]=[],read=fs.createReadStream;
  const hooks:{started?:()=>void}={};
  t.mock.method(fs,"createReadStream",function(p:fs.PathLike,...args:any[]){
    const s=read(p,...args);if(p===file){streams.push(s);hooks.started?.();}return s;
  });
  const agent=(id:string,workbench=false)=>{
    const sessionId=workbench?new WorkbenchService(store).create({scenarioId:"healthcare"}).chatSessionId:store.createChatSession().id;
    const contract=openContract(store,{sessionId,id,goal});
    const active=(runtime as any).getChatAgent(sessionId,goal,"",undefined,{workspaceDir:root,contract});
    assert.deepEqual(active.toolNames,["health_metrics"]);
    const tool=active.options.initialState.tools[0];
    const calls:{id:string;name:string;status:"done"|"error"}[]=[];
    const call=async(metric:string,days?:number)=>{
      const id="chat"+(calls.length+1);
      const entry={id,name:tool.name,status:"done" as "done"|"error"};calls.push(entry);
      const r=await tool.execute(id,{metric,days});
      if(r.isError)entry.status="error";
      return {error:r.isError,text:r.content[0].text as string};
    };
    const candidate=()=>snapshotCandidate(store,contract,root,draft);
    return {contract,call,candidate,turn:{offered:active.toolNames,calls}};
  };
  return {agent,file,store,root,streams,hooks,plugins:runtime.plugins};
}

test("parallel queries share one scan per turn in chat and in an authorized workbench",async t=>{
  const {agent,streams,file}=setup(t);
  for(const workbench of [false,true]){
    const a=agent(String(workbench),workbench);
    const [first,second,duplicate]=await Promise.all([a.call("steps"),a.call("resting_hr"),a.call("steps")]);
    assert.equal(first.error,false);assert.equal(second.error,false);
    assert.deepEqual(first,duplicate);
    assert.match(first.text,/2024-02-27：1 步/);assert.match(second.text,/2024-02-29：65 bpm/);
    assert.doesNotMatch(first.text,/14444|955|4321|bpm|体重/);
    assert.doesNotMatch(second.text,/14444|955|4321|每日步数|体重/);
    assert.equal(new Set(a.candidate().receipts.map(r=>r.healthRead?.snapshot)).size,1);
    assert.ok(healthCoverage(a.candidate(),a.turn));
  }
  assert.equal(streams.length,2);
  assert.ok(streams.every(s=>s.bytesRead===fs.statSync(file).size));
});

test("no reuse across edits, deletion, new turns, or revocation",async t=>{
  const {agent,plugins,file,streams}=setup(t);
  const a=agent("a");assert.equal((await a.call("steps")).error,false);
  fs.appendFileSync(file,"\n"+row("2024-03-01","StepCount",3456));
  assert.equal((await a.call("resting_hr")).error,true);
  assert.equal(healthCoverage(a.candidate(),a.turn),undefined);
  const b=agent("b");
  assert.match((await b.call("steps")).text,/3456 步/);
  fs.unlinkSync(file);
  assert.equal((await b.call("resting_hr")).error,true);
  fs.writeFileSync(file,row("2024-03-01","StepCount",8));
  const c=agent("c");assert.equal((await c.call("steps")).error,false);
  plugins.update("apple_health",{enabled:false});
  assert.ok((await c.call("steps")).error);
  assert.equal(streams.length,3);
});

test("a revision during streaming is rejected for all callers sharing the scan",async t=>{
  const {agent,hooks,file}=setup(t),a=agent("change");
  hooks.started=()=>queueMicrotask(()=>fs.appendFileSync(file,"\n"+row("2024-02-29","StepCount",918)));
  const [one,two]=await Promise.all([a.call("steps"),a.call("resting_hr")]);
  assert.ok(one.error&&two.error);
  assert.ok(a.candidate().receipts.every(r=>!r.healthRead));
});

test("a shorter window has independent missing-day counts and cannot certify the full period",async t=>{
  const {agent,streams}=setup(t),a=agent("short");
  await a.call("steps");
  const narrow=await a.call("resting_hr",2);
  assert.match(narrow.text,/2024-02-29 ~ 2024-03-01/);
  assert.doesNotMatch(narrow.text,/2024-02-27/);
  assert.equal(a.candidate().receipts[1].healthRead,undefined);
  await a.call("resting_hr");
  assert.equal(healthCoverage(a.candidate(),a.turn),undefined);
  assert.equal(streams.length,2);
});

test("don't reuse a truncated set of measurements for a shorter view",async t=>{
  const {file}=setup(t);
  const raw=[...Array(101).fill(row("2024-02-27","BodyMass",70,"kg")),row("2024-03-01","BodyMass",62,"kg")];
  fs.writeFileSync(file,raw.join("\n"));
  const q:HealthRequest={directory:"sample",metrics:["steps","weight"],days:4,start:"2024-02-27",end:"2024-03-01",includeMeasurements:true};
  const reads:HealthRead[]=[];
  const ctx={config:{exportPath:file},healthRequest:q,onHealthRead:(r:HealthRead)=>reads.push(r)} as PluginToolContext;
  const tool=appleHealthPlugin.tools.find(t=>t.name==="health_metrics")!;
  const run=async(days:number)=>(await tool.execute!(ctx,{metric:"weight",days})).content[0].text;
  assert.match(await run(4),/102 条.*仅展示文件中前 100 条/);
  assert.match(await run(1),/称重 2024-03-01 62 kg/);
  assert.equal(reads.length,0);
});

test("the coverage statement must match every full receipt and uses no other source",async t=>{
  const {agent}=setup(t),a=agent("proof");
  await a.call("steps");
  assert.equal(healthCoverage(a.candidate(),a.turn),undefined);
  await a.call("resting_hr");
  const x=a.candidate(),note=healthCoverage(x,a.turn)!;
  assert.deepEqual(note.operations,[1,2]);
  assert.match(note.answer,/每日步数 2\/4 天/);assert.match(note.answer,/静息心率 1\/4 天/);
  assert.match(note.answer,/2024-01-09 至 2024-02-28/);
  assert.match(note.answer,/2024-02-29 至 2024-03-08/);
  assert.doesNotMatch(note.answer,/体重|称重|4321|955|14444/);
  assert.equal(healthCoverage({...x,answer:note.answer},a.turn),undefined);
  const [one,two]=x.receipts;
  const changes:Partial<Receipt>[]=[{redacted:true},{clipped:true},{status:"denied"},{healthRead:undefined},
    {outputHash:"f".repeat(64)},{healthRead:{...two.healthRead!,snapshot:"other"}},
    {healthRead:{...two.healthRead!,recorded:2}},{healthRead:{...two.healthRead!,first:"2024-02-28"}},
    {healthRead:{...two.healthRead!,requested:["resting_hr"]}}];
  const bad=two.excerpt!.replace("日均值","最大值");
  changes.push({excerpt:bad,outputHash:digest(bad)});
  for(const patch of changes)assert.equal(healthCoverage({...x,receipts:[one,{...two,...patch}]},a.turn),undefined);
  assert.equal(healthCoverage(x,{...a.turn,offered:["health_metrics","read_file"]}),undefined);
  for(const clause of ["不要标注区间外日期。","全文不超过300字。","仅列出表格。","严格按照模板输出。","禁止附加说明。"]){
    assert.equal(healthCoverage({...x,contract:{...x.contract,goal:goal+clause}},a.turn),undefined,clause);
  }
});

for(const mode of ["veto","repair","nochange"]){
  test("the exact health reply goes to isolated review with "+mode,async t=>{
    const {store,agent,root}=setup(t),a=agent(mode);
    await a.call("steps");await a.call("resting_hr");
    const reviews:string[]=[],usage={inputTokens:0,outputTokens:0,costUsd:0};
    let patches=0;
    const result=await deliver(store,a.contract,root,draft,{provider:"local",model:"stub"},usage,
      {started:Date.now(),alive:()=>true,readTurn:a.turn},async(_store,prompt,input:any)=>{
        assert.ok(!JSON.stringify(input).includes("healthRead"));
        if(prompt.includes("你只修正候选交付物")){
          patches++;return JSON.stringify({answer:draft+(mode==="repair"?"\n正文已更新。":""),files:[]});
        }
        reviews.push(input.finalReply);
        assert.equal(input.finalReply.match(/指标口径（本次查询）/g)?.length,1);
        const ok=reviews.length>1;
        return JSON.stringify({decision:ok?"PASS":mode==="veto"?"UNVERIFIED":"REPAIR_REQUIRED",
          issues:ok?[]:[{code:"CHECK",target:"答复",detail:"复核"}],checks:[{target:"答复",matches:ok,evidence:"合成响应"}]});
      });
    assert.equal(reviews.length,mode==="repair"?2:1);assert.equal(patches,mode==="veto"?0:1);
    assert.equal(usage.costUsd,0);
    if(mode==="repair"){assert.equal(result.answer,reviews[1]);assert.match(result.answer,/正文已更新/);}
    else{assert.notEqual(result.verdict.decision,"PASS");assert.doesNotMatch(result.answer,/指标口径/);}
    const events=evidence(store,a.contract).filter(r=>r.payload.tool==="health_coverage");
    assert.deepEqual(events.map(r=>r.payload.after),reviews.map(digest));
  });
}
