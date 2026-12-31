import test from "node:test";
import assert from "node:assert/strict";
import {draftJobGreeting,formatMatchedJobMarkdown,parseResumeProfile,scoreJobAgainstResume} from "../../server/resume.js";
import type {JobPosting} from "../../server/plugins/builtin/life/kit.js";
import {digest,type Receipt} from "../../server/quality.js";
import type {Store} from "../../server/store.js";
import {inspect,review,reviewInput,type Candidate} from "../../server/verifier.js";
import {focusPrompt,itemLengthFindings,reviewFocus} from "../../server/review-focus.js";

const job:JobPosting={source:"arbeitnow",title:"Designer (Maps)",company:"Example",location:"Paris",
  id:"1",url:"https://example.org/jobs/1",tags:[]};
const cv=parseResumeProfile("求职意向：后端开发工程师\n教育背景：某大学地理信息科学专业学士，毕业设计关于地图\n工作年限：3 年\n核心技术栈：Python、SQL");
const tool=(name:string,text:string):Receipt=>({tool:name,call:"op",status:"ok",excerpt:text,outputHash:digest(text)});
function candidate(goal:string,answer:string,receipts:Receipt[]=[]):Candidate{
  return {contract:{goal,inputs:[],outputs:[]},answer,receipts,documents:{}};
}
const accepted=async()=>JSON.stringify({decision:"PASS",checks:[{target:"答复",evidence:"ok",matches:true}],issues:[]});

test("job drafts use the same conservative profile facts for all four sources",()=>{
  assert.equal(cv.yearsExperience,3);
  assert.ok(cv.highlights[0]?.includes("教育背景"));
  for(const source of ["boss","maimai","remotive","arbeitnow"] as const){
    const m=scoreJobAgainstResume({...job,source},cv);
    assert.ok(m.greetingDraft.includes(job.title)&&m.greetingDraft.includes(job.company));
    assert.match(m.greetingDraft,/3 年经验.*Python/);
    assert.doesNotMatch(m.greetingDraft,/教育背景|大学|参与过|主导|熟练|契合|相关实战/);
    const formatted=formatMatchedJobMarkdown(m,0);
    assert.match(formatted,/匹配亮点\*\*：未识别到明确匹配项/);
    assert.match(formatted,/薪资\*\*：未提供/);
    assert.ok(formatted.includes(job.url)&&formatted.includes(m.score+"分"));
    const match=scoreJobAgainstResume({...job,source,location:"北京",tags:["SQL"],salary:"15-25K"},cv);
    assert.deepEqual(match.matchedSkills,["SQL"]);
    assert.match(match.greetingDraft,/SQL/);
    assert.doesNotMatch(match.greetingDraft,/Python/);
    assert.match(formatMatchedJobMarkdown(match),/15-25K.*来源/);
    assert.doesNotMatch(formatMatchedJobMarkdown(match),/未识别到明确匹配项|薪资\*\*：未提供/);
  }
});
test("missing experience and skill data cannot become self-endorsements",()=>{
  for(const yearsExperience of [undefined,0,-1]){
    const draft=draftJobGreeting(job,{skills:[],yearsExperience},["invented"]);
    assert.doesNotMatch(draft,/工作经验|年经验|长期|熟练|背景|invented|项目实践|简历中列有/);
  }
});
test("an abbreviated role gets a source pointer only for the same employer and a bound receipt",()=>{
  const match=scoreJobAgainstResume(job,cv);
  const raw=formatMatchedJobMarkdown(match,3);
  const r=tool("jobs_resume_match",raw);
  const x=candidate("对照岗位名称和匹配亮点","第一行\n**Designer — Example**",[r]);
  assert.deepEqual(reviewFocus(x),[{kind:"jobTitle",op:1,rows:[4],line:2},{kind:"jobReasons",op:1,rows:[4]}]);
  assert.equal(inspect(x).decision,"PASS");
  for(const text of ["**Designer (Maps) — Example**","**Designer — Other**"])
    assert.ok(!reviewFocus({...x,answer:text})?.some(h=>h.kind==="jobTitle"));
  const other=raw+"\n\n"+formatMatchedJobMarkdown({...match,job:{...job,title:"Designer"}},4);
  assert.ok(!reviewFocus({...x,receipts:[tool(r.tool,other)]})?.some(h=>h.kind==="jobTitle"));
  for(const patch of [{status:"denied" as const},{redacted:true},{clipped:true},{outputHash:"other"},{tool:"web_fetch"}])
    assert.equal(reviewFocus({...x,receipts:[{...r,...patch}]}),undefined);
});
test("an ambiguous escalation is checked against the same subject and minute, never assigned a risk level",async()=>{
  const raw="已返回一封\n- [2026-12-05 09:30:00 +08:00] 开票进度 — 示例\n请尽快处理";
  const r=tool("mail_recent",raw);
  const answer="| 时间 | 主题 | P1 / 升级 |\n|---|---|---|\n| 12-05 09:30 | 开票进度 | 否，但属升级前兆 |";
  const x=candidate("邮件逐封判断是否涉及升级",answer,[r]);
  const expected=[{kind:"mailRisk",op:1,rows:[2],line:3}];
  assert.deepEqual(reviewInput(x).focus,expected);
  assert.doesNotMatch(JSON.stringify(reviewFocus(x)),/开票进度|示例|尽快/);
  let calls=0;
  const v=await review({} as Store,x,{provider:"local",model:"test"},{costUsd:0,inputTokens:0,outputTokens:0},1000,
    async(_s,prompt,input)=>{
      calls++;assert.match(prompt,/催办/);
      assert.deepEqual((input as {focus:unknown}).focus,expected);
      return accepted();
    });
  assert.equal(calls,1);
  assert.equal(v.decision,"PASS");
  for(const text of [answer.replace("09:30","09:31"),answer.replace("开票进度","其他主题"),answer.replace("但属升级前兆","未提及投诉")])
    assert.equal(reviewFocus({...x,answer:text}),undefined);
  assert.equal(reviewFocus({...x,receipts:[tool("mail_recent",raw+"\n"+raw)]}),undefined);
  assert.equal(focusPrompt(undefined),"");
});
test("rank review points only at a same-recipient dispute outside an unambiguously matched table",async()=>{
  const raw=["- [2026-01-03 12:04:00 +08:00] 登录故障 — a@example.invalid","收件人：help@example.invalid","无法登录。",
    "- [2026-01-03 15:00:00 +08:00] 付款问题 — b@example.invalid","收件人：help@example.invalid","120 元未到账。",
    "- [2026-01-03 16:00:00 +08:00] 付款问题 — c@example.invalid","收件人：sales@example.invalid","300 元重复扣款。"].join("\n");
  const goal="按紧急程度从高到低排序，选第一封邮件。";
  const answer=["| 日期 | 发件人 | 主题 |","|---|---|---|","| 01-03 12:04 | a@example.invalid | 登录故障 |",
    "排序原则：账户故障 > 账单争议 > 一般咨询。"].join("\n");
  const receipt={...tool("mail_recent",raw),mailWindow:[1,4,7]};
  const x=candidate(goal,answer,[receipt]);
  const expected=[{kind:"mailPriority",op:1,rows:[4],line:4}];
  assert.deepEqual(reviewInput(x).focus,expected);
  const result=await review({} as Store,x,{provider:"local",model:"test"},{inputTokens:0,outputTokens:0,costUsd:0},1000,
    async(_s,prompt,input)=>{
      assert.match(prompt,/金额本身不决定/);
      assert.deepEqual((input as {focus:unknown}).focus,expected);
      return accepted();
    });
  assert.equal(result.decision,"PASS");
  for(const change of [{mailWindow:[1,4]},{clipped:true},{redacted:true},{outputHash:"other"},
    tool("mail_recent",raw.replace("未到账","到账")),tool("mail_recent",raw.replace("120 元","款项")),
    tool("mail_recent",raw.replaceAll("help@example.invalid","one@example.invalid, two@example.invalid"))])
    assert.equal(reviewFocus({...x,receipts:[{...receipt,...change}]}),undefined);
  for(const a of [answer.replace("12:04","12:05"),answer.replace("排序原则","说明"),answer+"\n排序规则：账单 > 其他。"])
    assert.equal(reviewFocus({...x,answer:a}),undefined);
});
test("translation review distinguishes possible exclusions and glossary commitments without rewriting or failing a draft",()=>{
  const goal="将网页翻译成中文并附术语表。";
  const doc=["## 术语表","| feature | 功能 | 首次出现保留英文 |","| beta | 测试版 | 仅限部分用户 |",
    "## 译文","> 此功能仅支持付费用户。","正文的功能（feature）。","## 待确认","是否排除其他用户？"].join("\n");
  const path="translation.md",r=tool("web_fetch","The feature is only available for paid accounts.");
  const write={...tool("write_file",""),path,hash:digest(doc)};
  const x=candidate(goal,"交付译文。",[r,write]);
  x.contract.outputs=[path];x.documents[path]=doc;x.stage="reply";
  const rows=[{kind:"translationScope",op:1,rows:[3,5]},{kind:"firstUse",op:1,rows:[2,5]}];
  const request=reviewInput(x);
  assert.deepEqual(request.focus,rows);assert.equal(request.artifacts[path],doc);
  assert.match(focusPrompt(request.focus),/不能据此直接判错/);
  assert.equal(request.operations[0].excerpt,r.excerpt);
  assert.deepEqual(reviewFocus({...x,documents:{[path]:doc.replace("此功能","此功能（feature）")}}),rows.slice(0,1));
  for(const patch of [{outputHash:"other"},{clipped:true},{redacted:true},{status:"denied" as const}])
    assert.equal(reviewFocus({...x,receipts:[{...r,...patch},write]}),undefined);
  for(const receipts of [[r],[r,r,write],[r,{...write,path:"other.md"}]])assert.equal(reviewFocus({...x,receipts}),undefined);
  for(const text of [doc+"\n## 译文",doc.replace("术语表","摘要"),doc+"\n~~~"])
    assert.equal(reviewFocus({...x,documents:{[path]:text}}),undefined);
});
test("a prior tentative statement and later confirmation must share source, day, sender and exact read bytes",()=>{
  const body="[2026-01-04 09:05:00] 甲\n晚点确认\n[2026-01-04 10:13:00] 甲\n确认了";
  const x=candidate("说明多个版本","已确认");
  const path="log.txt";
  const read={...tool("read_file",""),path,complete:true,hash:digest(body)};
  x.receipts=[read];
  x.documents[path]=body;
  assert.deepEqual(reviewFocus(x),[{kind:"statusChange",op:1,rows:[1,3]}]);
  assert.equal(reviewFocus({...x,receipts:[{...read,complete:false}]}),undefined);
  assert.equal(reviewFocus({...x,documents:{[path]:body+"改动"}}),undefined);
  assert.equal(reviewFocus({...x,receipts:[read,{...read,tool:"write_file"}]}),undefined);
  for(const s of [body.replace("] 甲","] 乙"),body.replace("01-04","01-05")])
    assert.equal(reviewFocus({...x,receipts:[{...read,hash:digest(s)}],documents:{[path]:s}}),undefined);
});
test("per-item limits count only the named label and survive a semantic false pass",async()=>{
  const goal="每篇给出题名和不超过 5 字的中文摘要。";
  const answer="- **题名**：的确很长的标题\n- 摘要：甲乙丙丁🐦\n- **中文摘要**：甲乙丙丁🐦 戊";
  const x=candidate(goal,answer);
  const result=await review({} as Store,x,{provider:"local",model:"test"},{costUsd:0,inputTokens:0,outputTokens:0},1000,accepted);
  assert.equal(result.decision,"REPAIR_REQUIRED");
  assert.deepEqual(result.issues.map(i=>i.code),["ITEM_LENGTH"]);
  assert.match(result.issues[0].detail,/第 3 行.*6 字.*5 字/);
  assert.equal(inspect({...x,answer:answer.slice(0,-1)}).decision,"PASS");
  for(const g of ["全文不超过 5 字的中文摘要",goal+"另附不超过 8 字的摘要。",goal.replace("每篇","例如每篇"),
    goal.replace("每篇","每篇不必"),goal.replace("摘要","简介"),goal+"不含英文。",goal+"附录不限字数。"]){
    assert.deepEqual(itemLengthFindings(g,"答复",answer),[]);
  }
  assert.deepEqual(itemLengthFindings(goal,"答复","~~~\n"+answer+"\n~~~"),[]);
  assert.deepEqual(itemLengthFindings(goal,"答复","摘要：[短](https://example.org)"),[]);
  const path="out.md";
  x.contract.outputs=[path];
  x.documents[path]="摘要：合格";
  x.receipts=[{...tool("write_file",""),path,hash:digest(x.documents[path])}];
  assert.equal(inspect(x).decision,"PASS");
  x.documents[path]=answer;
  x.receipts[0].hash=digest(answer);
  assert.equal(inspect(x).issues[0].target,path);
});
