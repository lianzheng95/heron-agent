import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {calendarLayout} from "../../server/calendar-layout.js";
import {calendarPage} from "../../server/plugins/calendar-window.js";
import {parseMarkdownBlocks} from "../../web/src/markdown-model.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {Store} from "../../server/store.js";
import {deliver} from "../../server/delivery.js";
import {budgetFromEnv} from "../../server/budget.js";
import {markdownBudget,type Candidate} from "../../server/verifier.js";

const range={from:"2028-02-27",to:"2028-02-29"};
const draft=[
  "## 2/27–29 日程（北京时间）","","**2/27 周日**",
  "- 09:30–10:10 读书｜图书室｜带卡",
  "- 10:00–10:45 小组讨论｜会议室｜带材料",
  "","**2/28 周一**：无安排","","**2/29 周二**",
  "- 18:30–19:00 回访｜线上｜需确认","","**重点**","- 2/27 重叠 10:00–10:10，回访待确认。"
].join("\n");
const size=Array.from(draft.replace(/\s/g,"")).length;
async function example(over=14):Promise<Candidate>{
  const events=[["27","01:30","02:10","读书"],["27","02:00","02:45","小组讨论"],["29","10:30","11:00","回访"]]
    .map(([day,a,b,title],i)=>({uid:"t"+i,start:"2028-02-"+day+"T"+a+":00Z",end:"2028-02-"+day+"T"+b+":00Z",
      title,description:["带卡","带材料","需确认"][i],location:["图书室","会议室","线上"][i],url:""}));
  const page=await calendarPage({...range},"test",async()=>({events,partial:false}),{},false);
  const excerpt=page.content[0].text;
  const r:Receipt={tool:"calendar_upcoming",call:"1",status:"ok",excerpt,outputHash:digest(excerpt),clipped:false};
  const goal="只根据日历，按天列出 2028-02-27 至 2028-02-29 的日程（北京时间）。输出 Markdown，最多 "+(size-over)+" 字。";
  return {stage:"reply",answer:draft,contract:{goal,inputs:[],outputs:[]},receipts:[r],documents:{}};
}

test("compact date labels with the current calendar page, retaining weekday, leap day, empty day and bullets",async()=>{
  const x=await example(),v=calendarLayout(x)!;
  assert.equal(v.layout.events,3);
  assert.equal(v.layout.paragraphs,false);
  assert.equal(v.layout.revised,size-14);
  assert.equal(v.verdict.decision,"REPAIR_REQUIRED");
  assert.match(v.patch.answer,/28日 周一：无安排\n\n29日 周二\n- 18:30/);
  assert.equal(calendarLayout({...x,answer:v.patch.answer}),undefined);
  assert.equal(x.answer,draft);
});
test("render each appointment separately if the bullets cost too much, preserve exact text and CRLF",async()=>{
  const x=await example(17);
  const p=calendarLayout({...x,answer:draft.replaceAll("\n","\r\n")})!;
  assert.equal(p.layout.paragraphs,true);
  assert.equal(p.layout.revised,p.layout.limit);
  assert.ok(!p.patch.answer.replaceAll("\r\n","").includes("\n"));
  const blocks=parseMarkdownBlocks(p.patch.answer);
  const activities=blocks.flatMap(b=>b.type==="paragraph"&&/^\d\d:/.test(b.text)?[b.text]:[]);
  assert.deepEqual(activities,draft.split("\n").filter(l=>l.startsWith("- ")&&l.includes("｜")).map(l=>l.slice(2)));
  assert.equal(calendarLayout(await example(18)),undefined);
  assert.equal(calendarLayout(await example(0)),undefined);
});
test("inconsistent daily structure, date, UTC conversion or time range cannot trigger a proposal",async()=>{
  const x=await example(3);
  for(const answer of [
    draft.replace("周二","周三"),draft.replace("2/29","2/27"),draft.replace("2/27–29","2/27–28"),
    draft.replace("2/27 周日","1/27 周日"),draft.replace("2/28 周一","2/29 周四"),
    draft.replace("09:30","01:30"),draft.replace("10:45","10:44"),draft.replace("18:30","20:00"),
    draft.replace("：无安排",""),draft.replace("：无安排","：无安排\n- 10:00–10:45 开会"),
    draft.replace("小组讨论","小组讨论\n  - 嵌套"),draft+"\n\n**3/1 周三**",draft+"\n\n~~~\n例子\n~~~"
  ])assert.equal(calendarLayout({...x,answer}),undefined,answer);
});
test("refuse tasks with another output, verbatim text, explicit styling, side effects or multiple months",async()=>{
  const x=await example();
  for(const suffix of ["日期为 MM/DD","保留加粗","原样输出","用表格","字数不含标题","以及邮件。"])
    assert.equal(calendarLayout({...x,contract:{...x.contract,goal:x.contract.goal+suffix}}),undefined,suffix);
  for(const change of [{stage:"execution" as const},{actions:[{tool:"silent_log"}]},{plannedMarkdown:{title:"行程"}},
    {contract:{...x.contract,goal:x.contract.goal.replace("02-29","03-01")}},
    {contract:{...x.contract,outputs:["a.md"]}},{documents:{"d.md":"other"}},{pending:[]},
    {receipts:[...x.receipts,{...x.receipts[0],tool:"web_search"}]}])
    assert.equal(calendarLayout({...x,...change}),undefined);
});
test("do not combine truncated pages or rely on missing, rewritten or denied evidence",async()=>{
  const x=await example(),r=x.receipts[0];
  const substitute=(excerpt:string)=>({...r,excerpt,outputHash:digest(excerpt)});
  for(const receipts of [[],[{...r,clipped:true}],[{...r,redacted:true}],[{...r,status:"denied" as const}],
    [{...r,outputHash:"changed"}],[substitute(r.excerpt!+"\n未解析")],
    [substitute(r.excerpt!.replace("本页 3","本页 1")),substitute(r.excerpt!.replace("本页 3","本页 2"))],
    [substitute(r.excerpt!.replace("2028-02-27 10:10","2028-02-28 10:10"))]])
    assert.equal(calendarLayout({...x,receipts}),undefined);
});
test("one local repair and one fresh review of the actual proposed bytes with working veto and cancellation",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-agenda-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const x=await example(17),expected=calendarLayout(x)!.patch.answer;
  for(const scenario of ["PASS","FAIL","cancel","limited"]){
    const c=openContract(store,{id:"calendar-"+scenario,goal:x.contract.goal});
    appendEvidence(store,c,"operation",x.receipts[0]);
    const seen:string[]=[];
    let alive=true;
    const limited=scenario==="limited";
    const result=await deliver(store,c,dir,x.answer,{provider:"fixture",model:"fixture"},
      {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>alive,started:Date.now(),canWrite:()=>false,
        steps:limited?budgetFromEnv().maxSteps-1:0},async(_s,_sys,data)=>{
          const input=data as {finalReply:string;lengthCheck:{actual:number}};
          seen.push(input.finalReply);
          assert.equal(input.lengthCheck.actual,markdownBudget({...x,answer:input.finalReply})!.actual);
          if(scenario==="cancel")alive=false;
          const fail=scenario==="FAIL"||limited;
          return JSON.stringify({decision:fail?"FAIL":"PASS",checks:[{target:"测试",matches:!fail,evidence:"模拟核对回执"}],
            issues:fail?[{code:"TEST",target:"答复",detail:"模拟否决"}]:[]});
        });
    assert.deepEqual(seen,limited?[]:[expected]);
    const log=evidence(store,c);
    assert.equal(log.filter(e=>e.kind==="operation").length,1);
    assert.equal(log.filter(e=>e.kind==="repair"&&e.payload.method==="calendar_layout").length,limited?0:1);
    assert.deepEqual(log.filter(e=>e.kind==="claim").map(e=>e.payload.answerHash),
      (limited?[draft]:[draft,expected]).map(d=>digest(d)));
    assert.equal(result.count,limited?0:1);
    assert.equal(result.verdict.decision==="PASS",scenario==="PASS");
    assert.equal(result.answer===expected,scenario==="PASS");
    assert.ok(!log.some(e=>e.kind==="artifact"));
  }
});
