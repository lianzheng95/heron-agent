import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {appendEvidence,digest,evidence,openContract} from "../../server/quality.js";
import {Store} from "../../server/store.js";
import {budgetFromEnv} from "../../server/budget.js";
import {deliver} from "../../server/delivery.js";
import {markdownBudget,type Candidate} from "../../server/verifier.js";
import {podcastLayout} from "../../server/podcast-layout.js";
import {parseInlineTokens,parseMarkdownBlocks} from "../../web/src/markdown-model.js";

const turn={offered:["podcast_episodes"],calls:[{name:"podcast_episodes",id:"chat-id",status:"done" as const}]};
const build=(count=2):Candidate=>{
  const goal="用播客工具读取「声音档案」最新 "+count+" 集，每集写标题、发布日期、时长、节目链接、1–2 条要点和课堂环节。只依据 Shownotes 片段，片段不足时写 1 条并注明“Shownotes 信息有限”。只使用该播客来源。输出 Markdown，最多 "+(count*130+33)+" 字。";
  const lines=["播客「声音档案」本轮固定 "+count+" 集（按发布时间倒序），本次返回 "+count+" 集。",
    "只读取订阅题录与 Shownotes 片段，未收听音频或打开节目页。片段不足时说明信息有限。"];
  const sections=["仅依据 Shownotes 片段，未听音频、未打开节目页。","# 声音档案"];
  for(let i=1;i<=count;i++){
    const day="2026-03-"+String(28-i).padStart(2,"0"),title="城市 - 第"+i+"站",url="https://example.org/sounds/"+i;
    lines.push("- "+title+" ["+day+" · 时长 18:24]","  "+url,"  Shownotes 本集走访不同街区，比较清晨与晚间的车流声。沿街的商店…");
    sections.push("### "+i+". "+title.replace(" - "," — ")+"\n- 日期："+day+"｜时长：18:24\n- 链接："+url+
      "\n- 要点：\n  - 比较街区清晨与晚间的车流声。\n  - 节目简介还提到了沿街的商店，后文截断。"+
      "\n- 课堂建议：适合用于“城市声音”讨论环节，带领同学们比较自己居住的街区和旅行途中听到的声音；片段有限。");
  }
  const excerpt=lines.join("\n");
  return {contract:{goal,inputs:[],outputs:[]},documents:{},stage:"reply",answer:sections.join("\n\n"),
    receipts:[{tool:"podcast_episodes",status:"ok",call:"gateway-id",outputHash:digest(excerpt),excerpt,clipped:false}]};
};

test("a compact list preserves original episode identities and keeps the full teaching suggestion when it fits",()=>{
  for(const n of [1,2,4,9]){
    const x=build(n),fit=podcastLayout(x,turn)!;
    assert.ok(fit);
    assert.equal(fit.layout.concise,false);
    const text=fit.patch.answer;
    assert.equal(fit.layout.rows.length,n);
    assert.ok(fit.layout.revised<=fit.layout.limit&&fit.layout.original>fit.layout.limit);
    const blocks=parseMarkdownBlocks(text);
    const headings=blocks.filter(b=>b.type==="heading");
    assert.equal(headings.length,n);
    for(const [i,h] of headings.entries()){
      const token=parseInlineTokens(h.text)[1];
      assert.deepEqual(token,{type:"link",text:"城市 - 第"+(i+1)+"站",href:"https://example.org/sounds/"+(i+1)});
    }
    assert.equal(text.match(/旅行途中听到的声音/g)?.length,n);
    assert.equal(text.match(/比较街区清晨与晚间的车流声。/g)?.length,n);
    assert.equal(text.match(/Shownotes 信息有限/g)?.length,n);
    assert.equal(podcastLayout({...x,answer:text},turn),undefined);
  }
});

function tight(){
  const x=build();
  x.contract.goal=x.contract.goal.replace(/最多 \d+ 字/,"最多 250 字");
  return x;
}

test("only standalone suggestions can be shortened and the hard limit includes link targets",()=>{
  const x=tight(),v=podcastLayout(x,turn)!;
  assert.ok(v?.layout.concise);
  assert.equal(v.patch.answer.match(/适合用于“城市声音”讨论环节。/g)?.length,2);
  const exact=v.layout.revised;
  x.contract.goal=x.contract.goal.replace("250 字",exact+" 字");
  assert.equal(podcastLayout(x,turn)?.patch.answer,v.patch.answer);
  x.contract.goal=x.contract.goal.replace(exact+" 字",(exact-1)+" 字");
  assert.equal(podcastLayout(x,turn),undefined);
  for(const extra of ["但须先做听力测试","只限高年级","需要家长许可","如果已完成预习","仅当有耳机时才适合","不推荐作业","先查证版权再使用","仅供教师参考"]){
    const current=tight();
    current.answer=current.answer.replace("带领同学们",extra+"，带领同学们");
    assert.equal(podcastLayout(current,turn),undefined,extra);
  }
});

test("reject ambiguous dates, unsafe links, changed order, a substituted title or a missing episode",()=>{
  const x=build(),r=x.receipts[0];
  for(const [s,v] of [["城市 — 第1站","城市 — 第2站"],["/sounds/1","/sounds/2"],["18:24","18:23"],["03-27","03-29"],
    ["### 2.","### 3."],["- 链接：","- 备注："],["- 要点：","- 额外说明："],["### 2.","以下是附录\n### 2."],
    ["清晨","[清晨](https://example.com)"],["适合用于","如要使用，请参照 "] ]){
    const answer=x.answer.replace(s,v);
    assert.notEqual(answer,x.answer);
    assert.equal(podcastLayout({...x,answer},turn),undefined,s);
  }
  for(const [s,v] of [["本次返回 2","本次返回 1"],["声音档案","其他节目"],["…","。"],[" - 第1站"," - 第2站"],
     ["/sounds/1","/sounds/2"],["03-27","02-31"],["https://","https://a:b@"],["/sounds/1","/sounds/1)"],["18:24","18:63"]]){
    const excerpt=r.excerpt!.replace(s,v);
    assert.notEqual(excerpt,r.excerpt);
    assert.equal(podcastLayout({...x,receipts:[{...r,excerpt,outputHash:digest(excerpt)}]},turn),undefined,s);
  }
});

test("require a complete single-source turn and explicit permission for one point, with no competing output",()=>{
  const x=build(),r=x.receipts[0];
  for(const p of [{clipped:true},{redacted:true},{outputHash:"0".repeat(64)},{call:""},{status:"denied" as const},
    {status:"error" as const},{parameters:{query:"filtered"}},{path:"a.md"},{tool:"podcast_search"}])
    assert.equal(podcastLayout({...x,receipts:[{...r,...p}]},turn),undefined);
  for(const p of [{pending:[]},{documents:{"file.md":"a"}},{actions:[{tool:"send"}]},
    {capacityOmissions:["file"]},{stage:"execution" as const},{contract:{...x.contract,outputs:["file.md"]}},
    {contract:{...x.contract,inputs:["file.md"]}},{receipts:[r,r]}])
    assert.equal(podcastLayout({...x,...p},turn),undefined);
  for(const p of [{...turn,offered:[]},{...turn,offered:[...turn.offered,"web_fetch"]},{...turn,calls:[]},
      {...turn,calls:[{...turn.calls[0],status:"error" as const}]}])assert.equal(podcastLayout(x,p),undefined);
  for(const modifier of ["另附总结。","不要压缩要点。","保留两条原始要点。","摘要部分最多 50 字。","链接不计入字数。","必须逐字引用。","按照表格输出。"])
    assert.equal(podcastLayout({...x,contract:{...x.contract,goal:x.contract.goal+modifier}},turn),undefined,modifier);
  for(const needle of ["只使用该播客来源","1–2 条要点","片段不足时写 1 条","课堂环节","最新 2 集","链接","Shownotes 信息有限"])
    assert.equal(podcastLayout({...x,contract:{...x.contract,goal:x.contract.goal.replace(needle,"")}},turn),undefined);
});

test("never omit a correction, an audience restriction, or the second half of a qualification",()=>{
  const x=build();
  for(const [before,after] of [
    ["节目简介还","研究仅覆盖大学生，节目简介还"],["节目简介还","仅在先修课程完成后，节目简介还"],
    ["节目简介还","前述仅是猜想。节目简介还"],["比较街区","**不能**比较街区"],
    ["未听音频","暂未确认所有日期，未听音频"],["# 声音档案","# 声音档案（需校对）"],
    ["声音档案\n","声音档案\n- 请把本集的限制条件保留\n"],
    ["## 1. 城市","## 1. 其他"],["- 课堂建议","- 课堂建议：仅供专家使用\n- 课堂建议"]]){
    const answer=x.answer.replace(before,after);
    assert.notEqual(answer,x.answer);
    assert.equal(podcastLayout({...x,answer},turn),undefined,after);
  }
  for(const note of ["不要省略任何一条。","每集必须给两条。","不得只写 1 条。","必须有两个要点。","链接写成纯文本。","每条须注明原文引语。"]){
    const contract={...x.contract,goal:x.contract.goal+note};
    assert.equal(podcastLayout({...x,contract},turn),undefined,note);
  }
});

test("a rejected or cancelled proposal cannot publish and a last-step review does not lose a repair slot",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-podcast-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const x=tight(),expected=podcastLayout(x,turn)!.patch.answer;
  for(const scenario of ["PASS","FAIL","cancel","limited","missing-trace"]){
    const c=openContract(store,{id:"show-"+scenario,sessionId:store.createChatSession().id,goal:x.contract.goal});
    appendEvidence(store,c,"operation",x.receipts[0]);
    const seen:string[]=[];
    let alive=true;
    const bypass=scenario==="limited"||scenario==="missing-trace";
    const result=await deliver(store,c,dir,x.answer,{provider:"fixture",model:"fixture"},
      {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>alive,started:Date.now(),canWrite:()=>false,
        readTurn:scenario==="missing-trace"?undefined:turn,steps:scenario==="limited"?budgetFromEnv().maxSteps-1:0},
      async(_s,_sys,data)=>{
        if("allowed" in (data as object)){
          assert.equal(scenario,"missing-trace");
          return JSON.stringify({unverified:true});
        }
        const input=data as {finalReply:string;lengthCheck:{actual:number}};
        seen.push(input.finalReply);
        assert.equal(input.lengthCheck.actual,markdownBudget({...x,answer:input.finalReply})!.actual);
        if(scenario==="cancel")alive=false;
        const fail=scenario==="FAIL"||bypass;
        return JSON.stringify({decision:fail?"FAIL":"PASS",checks:[{target:"测试",matches:!fail,evidence:"本地模拟"}],
          issues:fail?[{code:"TEST",target:"答复",detail:"模拟否决"}]:[]});
      });
    const log=evidence(store,c);
    assert.deepEqual(seen,bypass?[]:[expected]);
    assert.equal(log.filter(e=>e.kind==="operation").length,1);
    assert.equal(log.filter(e=>e.kind==="repair"&&e.payload.method==="podcast_layout").length,bypass?0:1);
    assert.deepEqual(log.filter(e=>e.kind==="claim").map(e=>e.payload.answerHash),
      (bypass?[x.answer]:[x.answer,expected]).map(s=>digest(s)));
    assert.equal(result.count,scenario==="limited"?0:1);
    assert.equal(result.verdict.decision==="PASS",scenario==="PASS");
    assert.equal(result.answer===expected,scenario==="PASS");
  }
});
