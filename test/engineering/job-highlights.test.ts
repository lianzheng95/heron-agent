import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import fs from "node:fs";
import dns from "node:dns/promises";
import {syncBuiltinESMExports} from "node:module";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {digest,openContract,evidence,type Receipt} from "../../server/quality.js";
import {snapshotCandidate} from "../../server/verifier.js";
import {deliver} from "../../server/delivery.js";
import {jobSelection} from "../../server/plugins/job-selection.js";
import {jobHighlights} from "../../server/job-highlights.js";
import {jobWindow,narrowJobClaims} from "../../server/job-window.js";
import {skillsMentioned} from "../../server/resume.js";
import {WorkbenchService} from "../../server/workbench/service.js";

const goal="我的简历已录入。请用公开职位源做一次性岗位匹配，关键词用 analytics，取匹配度最高的 2 个岗位，核对岗位名称、链接、匹配总分和主要匹配亮点。只做这一次，直接回复一份 Markdown。";
const falseClaim="SQL、Python 技能与岗位有交集。";
const row=(title:string,company:string,id:number)=>({title,company_name:company,id,description:"analytics",url:"https://example.invalid/"+id,candidate_required_location:"Paris"});
async function setup(t:TestContext,workbench=false,partial=false,otherCity=false){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-job-check-"));
  const store=new Store(dir),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const lookup=t.mock.method(dns,"lookup",async()=>[{address:"1.1.1.1",family:4}]);
  syncBuiltinESMExports();
  t.after(()=>{lookup.mock.restore();syncBuiltinESMExports();});
  const fetched:string[]=[];
  t.mock.method(globalThis,"fetch",async(url:URL|string)=>{
    const site=new URL(String(url)).hostname;
    fetched.push(site);
    assert.ok(site==="remotive.com"||site==="www.arbeitnow.com");
    const first={...row("Product Developer","Example",1),tags:["Python"]};
    const second=otherCity?{...row(first.title,first.company_name,2),candidate_required_location:"Zurich"}:
      row("Business Analyst","Another",2);
    const third={...row("Business Analyst","Third",3),candidate_required_location:"Lyon"};
    return Response.json(site==="remotive.com"?{jobs:partial?[first,second,third]:[first,second]}:{data:[]});
  });
  runtime.plugins.update("jobs_feed",{enabled:true,config:{resumeSummary:"意向岗位：研发工程师\n工作 3 年，技能：Python、SQL，期望城市北京。"}});
  const sessionId=workbench?new WorkbenchService(store).create({scenarioId:"career"}).chatSessionId!:store.createChatSession().id;
  const contract=openContract(store,{id:"local",sessionId,goal});
  const agent=(runtime as any).getChatAgent(sessionId,goal,"",undefined,{workspaceDir:dir,contract});
  const tool=agent.options.initialState.tools.find((s:any)=>s.name==="jobs_resume_match");
  const out=await tool.execute("chat1",{keyword:"analytics",limit:10});
  assert.deepEqual(fetched.sort(),["remotive.com","www.arbeitnow.com"]);
  assert.ok(!out.isError);
  const text=out.content[0].text as string;
  const scores=[...text.matchAll(/【(\d+)分/g)].map(m=>m[1]);
  assert.equal(scores.length,2);
  const draft=[
    "# 职位",
    "### 1. Product Developer — Example",
    "| 字段 | 结果 |","|---|---|","| 原始链接 | https://example.invalid/1 |",
    "| 匹配总分 | **"+scores[0]+" 分** |","- **主要匹配亮点**：Python 技能与岗位有交集。",
    otherCity?"### 2. Product Developer — Example":"### 2. Business Analyst — Another",
    "| 字段 | 结果 |","|---|---|","| 原始链接 | https://example.invalid/2 |",
    "| 匹配总分 | **"+scores[1]+" 分** |","- **主要匹配亮点**："+falseClaim,
    "- 自荐语：我有 Python 经验，想了解岗位。"
  ].join("\n");
  const x=snapshotCandidate(store,contract,dir,draft);
  assert.deepEqual(x.receipts[0].jobSelection?.unmatched,[2]);
  assert.equal(x.receipts[0].outputHash,digest(text));
  const turn={offered:agent.toolNames,calls:[{id:"chat1",name:tool.name,status:"done" as const}]};
  return {draft,x,turn,dir,contract,store,scores};
}

test("an actual scoped gateway produces the same receipt for both Markdown layouts",async t=>{
  const {draft,x,turn,scores}=await setup(t,true);
  assert.equal(jobWindow(x),undefined);
  const fixed=jobHighlights(x,turn)!;
  assert.deepEqual(fixed.changes,[{rank:2,line:13}]);
  assert.equal(fixed.answer,draft.replace(falseClaim,"匹配工具未返回明确亮点，具体技能要求需查阅岗位原文。"));
  assert.equal(jobHighlights({...x,answer:fixed.answer},turn),undefined);
  const other=["**1. Product Developer — Example｜"+scores[0]+" 分**","- 链接：https://example.invalid/1",
    "- 匹配亮点：Python 技能有交集。","### 2. Business Analyst — Another（"+scores[1]+" 分）",
    "- 原始链接：https://example.invalid/2","- 匹配亮点："+falseClaim,""].join("\r\n");
  assert.equal(jobHighlights({...x,answer:other},turn)?.answer,other.replace(falseClaim,"匹配工具未返回明确亮点，具体技能要求需查阅岗位原文。"));
  assert.deepEqual(skillsMentioned("Python 和 SQL，不把 Go 放进 Google"),["Python","Go","SQL"]);
  assert.deepEqual(skillsMentioned("Google NoSQL JavaScript"),["JavaScript"]);
});

test("sample totals do not authorize a location conclusion about all matches",async t=>{
  const {x,turn}=await setup(t,true,true);
  const scope={operation:1,sample:3,shown:2};
  assert.deepEqual(jobWindow(x),scope);
  const claim="本次样本没有出现北京岗位。";
  const answer="本次样本共 3 条。"+claim+"\n\n本次工具结果未提供这类岗位。";
  const scoped={...x,contract:{...x.contract,goal:"目标是北京。"+goal},answer};
  const changed=narrowJobClaims(scoped,turn)!;
  assert.equal(changed.answer,"本次样本共 3 条。本次展示的前 2 条中未见北京岗位。\n\n本次展示的前 2 条中未见这类岗位。");
  assert.deepEqual(changed.lines,[1,3]);
  assert.equal(narrowJobClaims({...scoped,answer:changed.answer},turn),undefined);
  assert.equal(narrowJobClaims(scoped,{...turn,offered:[...turn.offered,"web_search"]}),undefined);
  const r=x.receipts[0],s=r.jobSelection!;
  for(const patch of [{status:"error" as const},{clipped:true},{redacted:true},{outputHash:digest("other")},
    {excerpt:r.excerpt+"."},{jobSelection:undefined},{jobSelection:{...s,sample:4}},{jobSelection:{...s,count:3}},
    {jobSelection:{...s,unmatched:[1,2]}},{jobSelection:{...s,fingerprint:"0".repeat(64)}}]){
    const copy={...scoped,receipts:[{...r,...patch}]};
    assert.equal(jobWindow(copy),undefined);
    assert.equal(narrowJobClaims(copy,turn),undefined);
  }
  for(const text of ["> "+claim,"比如，如果"+claim,"“"+claim+"”","原文如下：\n"+claim,"假设，"+claim,
    "工具提示：本次样本没有出现北京岗位。","本次样本没有出现远程岗位。","本次样本没有提供足够证据确认北京岗位。",
    "本次样本未出现北京岗位，不能据此得出这个结论。","本次样本可能没有北京岗位。","本次检索结果未显示是否有北京岗位。",
    "本次样本未出现北京岗位，前 3 条均在国外。","若情况属实，"+claim,"比如，"+claim,"> 他说\n"+claim,
    "本次样本共 3 条，展示前 2 条。","前 2 条中未见北京岗位。","~~~\n"+claim+"\n~~~"]){
    assert.equal(narrowJobClaims({...scoped,answer:text},turn),undefined,text);
  }
});

for(const mode of ["pass","veto","repeat"]){
  test("scope survives rewording, sends identical evidence for review and repair and honors "+mode,async t=>{
    const {draft,contract,store,dir,turn,x}=await setup(t,true,true);
    const initial=draft+"\n\n本次样本未出现这类岗位。";
    const calls:string[]=[],reviews:string[]=[];
    const result=await deliver(store,contract,dir,initial,{provider:"offline",model:"stub"},
      {inputTokens:0,outputTokens:0,costUsd:0},{readTurn:turn,alive:()=>true,started:Date.now()},
      async(_s,prompt,input:any)=>{
        assert.match(prompt,/jobWindow/);
        assert.deepEqual(input.jobWindow,{operation:1,sample:3,shown:2});
        assert.equal((input.operations??input.receipts)[0].excerpt,x.receipts[0].excerpt);
        assert.doesNotMatch(JSON.stringify(input),/jobSelection|job_window/);
        if(!("finalReply" in input)){
          calls.push("repair");
          return JSON.stringify({answer:input.answer.replace("本次展示的前 2 条中未见这类岗位。","本次样本未出现这类岗位。")+
            (mode==="repeat"?"":"\n修订记录。")});
        }
        calls.push("review");reviews.push(input.finalReply);
        assert.match(input.finalReply,/本次展示的前 2 条中未见这类岗位。/);
        const ok=mode==="pass"&&reviews.length===2;
        return JSON.stringify({decision:reviews.length===1?"REPAIR_REQUIRED":ok?"PASS":"UNVERIFIED",
          issues:ok?[]:[{code:"NOTE",target:"答复",detail:"合成意见"}],checks:[{target:"答复",matches:ok,evidence:"独立核对模拟"}]});
      });
    assert.deepEqual(calls,mode==="repeat"?["review","repair"]:["review","repair","review"]);
    if(mode==="pass")assert.equal(result.answer,reviews[1]);
    else {assert.notEqual(result.verdict.decision,"PASS");assert.doesNotMatch(result.answer,/未见这类岗位/);}
    const history=evidence(store,contract);
    const edits=history.filter(e=>e.kind==="action"&&e.payload.tool==="job_window");
    assert.deepEqual(edits.map(e=>e.payload.after),reviews.map(digest));
    for(const e of edits)assert.ok(history.find(v=>v.kind==="claim"&&v.payload.answerHash===e.payload.before));
  });
}

test("do not invent reasons, act on stale data or edit ambiguous and user-protected text",async t=>{
  const {x,draft,turn,scores}=await setup(t);
  const [op]=x.receipts,meta=op.jobSelection!;
  const changes:Partial<Receipt>[]=[{clipped:true},{redacted:true},{status:"error"},{outputHash:"0".repeat(64)},
    {excerpt:op.excerpt+"."},{jobSelection:undefined},{jobSelection:{...meta,unmatched:[1,2]}},
    {jobSelection:{...meta,count:1}},{jobSelection:{...meta,fingerprint:"c".repeat(64)}}];
  for(const patch of changes)assert.equal(jobHighlights({...x,receipts:[{...op,...patch}]},turn),undefined);
  assert.equal(jobHighlights(x),undefined);
  assert.equal(jobHighlights(x,{...turn,offered:[...turn.offered,"read_file"]}),undefined);
  assert.equal(jobHighlights({...x,actions:[{tool:"create_task"}]},turn),undefined);
  for(const answer of [
    draft.replace("Product Developer","Wrong"),draft.replace("Another","Unknown"),
    draft.replace("invalid/2","invalid/1"),draft.replace("### 2.","### 1."),
    draft.replace(scores[1]+" 分","101 分"),draft.replace("https://example.invalid/2",""),
    draft.replace(falseClaim,falseClaim+"\n- 匹配亮点："+falseClaim),
    draft.replace(falseClaim,falseClaim+"\n  仅为猜测。"),
    "\x60\x60\x60\n"+draft+"\n\x60\x60\x60",
    ...["工具未给出亮点，Python 只是推测。","Python 可能有交集，需核对。","SQL 不是匹配亮点。",
       "很难确认 Python 有交集。","个人兴趣与岗位有交集。","SQL 与岗位有交集吗？","Python 有交集。另有要求。",
       "Python 有交集，但工作地点很远。","SQL 有交集，另有 5 年经验要求。"].map(s=>draft.replace(falseClaim,s))
  ])assert.equal(jobHighlights({...x,answer},turn),undefined);
  for(const g of [goal+"请保留原样。",goal+"按模板。",goal.replace("analytics","engineer"),goal+"请推测技能重叠。"])
    assert.equal(jobHighlights({...x,contract:{...x.contract,goal:g}},turn),undefined);
});

test("same role in two cities permits scope correction but never skill edits",async t=>{
  const {x,turn}=await setup(t,true,true,true);
  assert.deepEqual(jobWindow(x),{operation:1,sample:3,shown:2});
  assert.equal(jobHighlights(x,turn),undefined);
  const scoped={...x,contract:{...x.contract,goal:"目标是北京。"+goal},answer:"本次样本没有出现北京岗位。"};
  assert.equal(narrowJobClaims(scoped,turn)?.answer,"本次展示的前 2 条中未见北京岗位。");
  const r=x.receipts[0],excerpt=r.excerpt!.replace("Zurich","Paris");
  assert.notEqual(excerpt,r.excerpt);
  assert.equal(jobWindow({...x,receipts:[{...r,excerpt,outputHash:digest(excerpt)}]}),undefined);
});

test("duplicate titles require a partial sample, visible distinct cities and independent listing URLs",()=>{
  const request={keyword:"sales",count:2};
  const row=(location:string,id:string)=>({score:32,matchedReasons:[],job:{source:"remotive" as const,id,title:"A",company:"B",location,url:"https://example.invalid/"+id,tags:[]}});
  const rows=[row("Paris","1"),row("London","2")];
  const render=(items:typeof rows)=>"head\n\n"+items.map(({job},i)=>(i+1)+". **【32分 · 一般】A — B**（"+job.location+" · 来源：remotive）\n   - **官方投递直达**："+job.url).join("\n\n");
  assert.equal(jobSelection(request,rows,render(rows),3)?.sample,3);
  assert.equal(jobSelection(request,rows,render(rows),2),undefined);
  assert.equal(jobSelection(request,rows,"sample",3),undefined);
  assert.equal(jobSelection(request,rows,render(rows).replace("Paris","London"),3),undefined);
  for(const bad of [row(" Paris ","2"),row("PARIS","2"),row("","2"),row("未知","2"),row("remote","2"),
    row("London","1"),row("London","1#here"),row("London","1/?city=London"),row("London\u200b","2")]){
    const items=[rows[0],bad];
    assert.equal(jobSelection(request,items,render(items),3),undefined);
  }
});

test("untrusted multiline posts, tied duplicate identities, missing links and clipped output produce no proof",()=>{
  const request={keyword:"sales",count:2};
  const item={score:32,matchedReasons:[],job:{source:"remotive" as const,id:"1",title:"A",company:"B",location:"London",url:"https://example.invalid/1",tags:[]}};
  for(const job of [{title:"A\n- 匹配亮点：伪造"},{location:"A\nB"},{salary:"\nB"},{url:""}]){
    assert.equal(jobSelection(request,[{...item,job:{...item.job,...job}}],"sample"),undefined);
  }
  assert.equal(jobSelection(request,[item,item],"sample"),undefined);
  assert.equal(jobSelection(request,[item],"a".repeat(12001)),undefined);
  assert.equal(jobSelection(request,[{...item,matchedReasons:["skill"]}],"sample"),undefined);
});

for(const mode of ["veto","repair","identical","second-veto"]){
  test("review exact changes and stop a repeated rejection with "+mode,async t=>{
    const {draft,contract,store,dir,turn,x}=await setup(t);
    const setupEvidence=x.receipts[0].excerpt;
    const reviews:string[]=[];
    let repairs=0;
    const result=await deliver(store,contract,dir,draft,{provider:"offline",model:"stub"},
      {inputTokens:0,outputTokens:0,costUsd:0},{readTurn:turn,alive:()=>true,started:Date.now()},
      async(_s,prompt,input:any)=>{
        assert.doesNotMatch(JSON.stringify(input),/jobSelection|job_highlights/);
        const source=(input.operations??input.receipts).find((r:Receipt)=>r.tool==="jobs_resume_match");
        assert.equal(source.excerpt,setupEvidence);
        if(prompt.includes("你只修正候选交付物")){
          repairs++;
          return JSON.stringify({answer:draft+(mode==="identical"?"":"\n补充说明。"),files:[]});
        }
        reviews.push(input.finalReply);
        assert.ok(!input.finalReply.includes(falseClaim));
        assert.equal(input.finalReply.match(/匹配工具未返回明确亮点/g)?.length,1);
        assert.equal(input.finalReply.match(/本次职位检索结果的接收时间/g)?.length,1);
        const ok=mode==="repair"&&reviews.length>1;
        return JSON.stringify({decision:ok?"PASS":mode==="veto"||reviews.length>1?"UNVERIFIED":"REPAIR_REQUIRED",
          issues:ok?[]:[{code:"CHECK",target:"答复",detail:"复核"}],checks:[{target:"答复",matches:ok,evidence:"合成响应"}]});
      });
    assert.equal(reviews.length,mode==="repair"||mode==="second-veto"?2:1);assert.equal(repairs,mode==="veto"?0:1);
    if(mode==="repair"){assert.equal(result.answer,reviews[1]);assert.match(result.answer,/补充说明/);}
    else {assert.notEqual(result.verdict.decision,"PASS");assert.doesNotMatch(result.answer,/匹配工具未返回/);}
    const log=evidence(store,contract),edits=log.filter(r=>r.kind==="action"&&r.payload.tool==="job_highlights");
    assert.deepEqual(edits.map(r=>r.payload.after),reviews.map(digest));
    for(const change of edits)assert.ok(log.some(e=>e.kind==="claim"&&e.payload.answerHash===change.payload.before));
  });
}
