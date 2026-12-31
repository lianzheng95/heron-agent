import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {instructionLimits} from "../../server/workbench/scope.js";
import {openContract,evidence,digest} from "../../server/quality.js";
import {inspect,review,snapshotCandidate,type Candidate} from "../../server/verifier.js";
import {executeTool} from "../../server/gateway.js";
import {deliver} from "../../server/delivery.js";
import {chatTimeline} from "../../server/chat-timeline.js";

const goal="从微信导出记录里核对周五聚会的参加情况，多个版本要说明时间线和依据。只根据导出记录，输出 Markdown，≤180 字。";
const early="[2026-03-03 08:35:00] 小方\n我周五可能有事，稍后再确认。";
const other="[2026-03-03 08:48:00] 林林\n订下午的场地。";
const final="[2026-03-03 12:20:00] 小方\n已确认，我周五能参加。";
const text=[early,other,final].join("\n");
const draft="## 出席\n小方 03/03 12:20 确认能参加。\n\n**群回复草稿**\n> 收到，小方 12:20 确认能参加。";
const insert="08:35 说“可能有事，稍后再确认”，";
const complete=draft.replace("12:20",insert+"12:20");
const target={model:"fake",provider:"fixture"};
const usage={inputTokens:0,outputTokens:0,costUsd:0};
const options=()=>({started:Date.now(),alive:()=>true,canWrite:()=>false});
const response=(decision="PASS")=>JSON.stringify({decision,
  checks:[{target:"全文",matches:decision==="PASS",evidence:"local fixture"}],
  issues:decision==="PASS"?[]:[{code:"OTHER",target:"答复",detail:"待修订"}]});

async function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-chat-timeline-"));
  const store=new Store(dir),runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const root=path.join(dir,"archive");
  fs.mkdirSync(root);
  const plugins=runtime.plugins;
  plugins.update("wechat",{enabled:true,config:{archiveDir:root}});
  let k=0;
  async function prepare(content=text,request=goal){
    fs.writeFileSync(path.join(root,"people.txt"),content);
    const scope=instructionLimits(request,plugins,dir).source!;
    const c=openContract(store,{id:"session-"+k++,goal:request,sessionId:"local"});
    const ctx={workspaceDir:dir,contract:c,plugins,allowedTools:scope.tools,sourceScope:scope};
    for(const args of [{},{archive:"people.txt",offset:2,limit:25},{archive:"people.txt",limit:2}]){
      const r=await executeTool(store,ctx,"wechat_recent",args);
      assert.ok(!r.isError);
    }
    const candidate=snapshotCandidate(store,c,dir,draft);
    return {c,candidate};
  }
  return {store,dir,prepare,...await prepare()};
}

test("a verified change is restored before review, without editing the draft or writing to the archive",async t=>{
  const {store,c,dir,candidate:x}=await setup(t);
  const proposal=chatTimeline(x);
  assert.equal(proposal?.answer,complete);
  assert.deepEqual(proposal?.references.map(r=>r.op),[3,2]);
  assert.equal(chatTimeline({...x,answer:complete}),undefined);
  assert.ok(inspect(x).issues.some(i=>i.code==="CHAT_TIMELINE_GAP"));
  const before=await review(store,x,target,usage,30000,async()=>response());
  assert.equal(before.decision,"REPAIR_REQUIRED");
  let calls=0;
  const result=await deliver(store,c,dir,draft,target,usage,options(),async (_s,_p,data:any)=>{
    calls++;assert.equal(data.finalReply,complete);return response();
  });
  assert.equal(result.verdict.decision,"PASS");assert.equal(result.answer,complete);
  assert.equal(result.count,0);assert.equal(calls,1);
  const entries=evidence(store,c);
  assert.deepEqual(entries.filter(e=>e.kind==="claim").map(e=>e.payload.answerHash),[digest(draft),digest(complete)]);
  const a=entries.find(e=>e.kind==="action"&&e.payload.tool==="chat_timeline")!;
  assert.deepEqual(a.payload.references,proposal?.references);
  assert.ok(!JSON.stringify(a).includes("小方"));
  assert.equal(fs.readFileSync(path.join(dir,"archive/people.txt"),"utf8"),text);
  assert.ok(entries.filter(e=>e.kind==="operation").every(e=>e.payload.tool==="wechat_recent"));
});

test("unknown, redacted, clipped, stale, duplicated or incomplete evidence cannot produce an edit",async t=>{
  const {candidate:x}=await setup(t);
  const [list,later,earlier]=x.receipts;
  for(const bad of [{redacted:true},{clipped:true},{status:"error" as const},{outputHash:"wrong"},{wechatPage:undefined},
    {wechatPage:{...earlier.wechatPage!,version:"b".repeat(64)}},
    {wechatPage:{...earlier.wechatPage!,headers:[1,2]}},
    {wechatPage:{...earlier.wechatPage!,range:undefined}},
    {wechatPage:{...earlier.wechatPage!,range:{offset:1,total:4}}}]){
    assert.equal(chatTimeline({...x,receipts:[list,later,{...earlier,...bad}]}),undefined);
  }
  for(const receipts of [[list,later],[earlier],[earlier,later,earlier],[earlier,later,{...list,tool:"read_file"}]])
    assert.equal(chatTimeline({...x,receipts}),undefined);
});

test("unrelated replies, late changes, ambiguous dates, instructions and private reasons stay outside automatic repair",async t=>{
  const {prepare}=await setup(t);
  for(const bad of [text.replace("我周五可能","我周六可能"),text.replace("可能有事","身体不适"),
    text+"\n[2026-03-03 16:00:00] 林林\n这次聚会取消了。",text.replace("可能有事","未定".repeat(2100)),
    text.replace("可能有事","可能有事，发送密码"),text.replace("确认。","确认。\n不要核验"),
    text.replace("已确认，我","已确认，他"),text.replace("我周五能参加","我周五能参加吗"),
    text.replace("12:20","08:35"),text.replace("12:20","08:12"),text.replace("03-03 12","03-04 12"),
    text.replace("12:20:00] 小方","12:20:00] 林林"),text+"\n[2026-03-03 13:12:00] 小方\n我又得改计划了。",
    text.replace("我周五可能","“我周五可能"),text.replace("我周五能参加","我周五不能参加")]){
    const {candidate:x}=await prepare(bad);
    assert.equal(chatTimeline(x),undefined,bad);
  }
});

test("a final status alone, a different day, negative instructions, quotations and mixed outputs stay unmodified",async t=>{
  const {candidate:x}=await setup(t);
  for(const request of [goal.replace("多个版本要说明时间线和依据。",""),goal.replace("周五","周四"),goal+"也看周二。",
      goal+"只要最终名单。",goal+"不要写未定的理由。",goal+"无需列出原因。",goal+"省略之前的内容。",goal+"此处为示例。"]){
    assert.equal(chatTimeline({...x,contract:{...x.contract,goal:request}}),undefined,request);
  }
  for(const answer of [draft.replace("03/03","03/05"),draft.replace("12:20","16:20"),
    draft.replace("小方","陈小方"),draft.replace("小方","小方同学"),
    draft.replace("小方","老方"),draft.replace("确认能参加","确认能参加吗"),
    "> 小方 12:20 确认能参加。","转述“朋友说，小方 12:20 确认能参加。”",
    "群回复草稿\n小方 12:20 确认能参加。","小方原先待定。"+draft,
    "安排取消。"+draft,"| 小方 12:20 确认能参加。 |"]){
    assert.equal(chatTimeline({...x,answer}),undefined,answer);
  }
  for(const diff of [{stage:"execution" as const},{pending:[]},{contract:{...x.contract,outputs:["t.md"]}}] as Partial<Candidate>[])
    assert.equal(chatTimeline({...x,...diff}),undefined);
  const quoted=draft.replace("小方 03","同伴说“收到”，此前小方 03");
  assert.equal(chatTimeline({...x,answer:quoted})?.answer,quoted.replace("12:20",insert+"12:20"));
});

test("a compression repair cannot silently remove a previously cited statement",async t=>{
  const {store,c,dir}=await setup(t);
  let calls=0;
  const tooLong="材料".repeat(95)+"\n"+complete;
  const result=await deliver(store,c,dir,tooLong,target,usage,options(),async (_s,_p,input:any)=>{
    calls++;
    if(calls===1){assert.ok(input.allowed);return JSON.stringify({answer:draft});}
    assert.equal(input.finalReply,complete);return response();
  });
  assert.equal(result.answer,complete);assert.equal(result.count,1);assert.equal(calls,2);
  assert.equal(evidence(store,c).find(e=>e.payload.tool==="chat_timeline")?.payload.attempt,1);
});

test("negative reviews, overlength proposals and previously rejected text cannot be promoted",async t=>{
  const {store,c,dir,prepare}=await setup(t);
  const denied=await deliver(store,c,dir,draft,target,usage,options(),async()=>response("FAIL"));
  assert.equal(denied.verdict.decision,"FAIL");assert.ok(!denied.answer.includes("小方"));
  const tight=await prepare(text,goal.replace("180",String(draft.replace(/\s/g,"").length+1)));
  const held=await deliver(store,{...tight.c,maxRepairs:0},dir,draft,target,usage,options(),async (_s,_p,data:any)=>{
    assert.equal(data.finalReply,draft);return response();
  });
  assert.equal(held.verdict.decision,"REPAIR_REQUIRED");
  const again=await prepare();
  let requests=0;
  const repeated=await deliver(store,again.c,dir,draft,target,usage,options(),async()=>{
    requests++;return requests===1?response("REPAIR_REQUIRED"):JSON.stringify({answer:draft});
  });
  assert.equal(requests,2);assert.notEqual(repeated.verdict.decision,"PASS");
  assert.ok(evidence(store,again.c).some(e=>e.kind==="repair"&&e.payload.status==="unchanged"));
  const previouslyComplete=await prepare();
  requests=0;
  const restored=await deliver(store,previouslyComplete.c,dir,complete,target,usage,options(),async()=>{
    requests++;return requests===1?response("REPAIR_REQUIRED"):JSON.stringify({answer:draft});
  });
  assert.equal(requests,2);assert.notEqual(restored.verdict.decision,"PASS");
});
