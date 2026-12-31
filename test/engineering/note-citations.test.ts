import {test} from "node:test";
import assert from "node:assert/strict";
import {digest,type Receipt} from "../../server/quality.js";
import {noteCitations} from "../../server/note-citations.js";
import type {Candidate} from "../../server/verifier.js";

const note=(path:string,content:string,vault="测试")=>{
  const excerpt="知识库："+vault+"\n文件: "+path+"\n\n"+content;
  return {tool:"notes_read",status:"ok",path,excerpt,outputHash:digest(excerpt)} as Receipt;
};
const docs=[note("产品/培训资料.md","# 课程\n## 5.1 上课\n正文\n## 5.2 提问\n说明"),note("其他.md","## 6.1 评估\n结论")];
const goal="仅查 Obsidian。请每条结论后标注来源文件名和条款。";
const answer="- 上课〔培训资料 §5.1〕\n- 自由提问〔§5.2〕\n- 开放讨论〔§5.2〕";
function input(text=answer,receipts=docs,instruction=goal){
  return {answer:text,stage:"reply",receipts,documents:{},contract:{goal:instruction,inputs:[],outputs:[]}} as Candidate;
}

test("label only adjacent section references with exact unique note and heading coordinates",()=>{
  const x=input();
  const r=noteCitations(x)!;
  assert.equal(r.answer,answer.replaceAll("〔§","〔培训资料.md §"));
  assert.deepEqual(r.edits,[{line:2,anchor:1,op:1,heading:7},{line:3,anchor:1,op:1,heading:7}]);
  assert.equal(x.answer,answer);
  assert.equal(noteCitations(input(r.answer)),undefined);
  const alt=answer.replaceAll("〔","（").replaceAll("〕","）").replace("资料 ","资料.md ");
  assert.equal(noteCitations(input(alt))?.answer,alt.replaceAll("（§","（培训资料.md §"));
});

test("keep gaps, anonymous references, mixed sources and explicit shorthand untouched",()=>{
  for(const [a,b] of [["培训资料 ",""],["培训资料","其他"],["培训资料","课程"],["\n","\n\n"],
    ["\n","\n## 其他\n"],["§5.2","§6.1"],["§5.2","§9.1"],["§5.2","§5.20"],
    ["上课","[链接](url)"],["上课","条款§9.2"],["〔培训","（培训"],["- 上课","  - 上课"]])
    assert.equal(noteCitations(input(answer.replace(a,b))),undefined,a+" → "+b);
  for(const text of [answer.replaceAll("〔§","〔同上 §"),"~~~\n"+answer+"\n~~~","<!--\n"+answer+"\n-->"])
    assert.equal(noteCitations(input(text)),undefined);
});

test("ambiguous, stale, clipped, mixed-vault or untrusted reads never establish a source",()=>{
  for(const extra of [docs[0],note("同名/培训资料.md","## 7.2 其他"),note("文档.md","## 5.2 冲突"),
    note("资料.md","## 8.1 章节","别处"),note("临时.md","~~~\n## 1.5 示例\n~~~"),
    note("../新闻.md","## 8.2 示例"),note("资料.md","## 8.2 示例\n…（内容已截断）")])
    assert.equal(noteCitations(input(answer,docs.concat(extra))),undefined);
  for(const r of [{outputHash:"stale"},{tool:"web_fetch"},{redacted:true},{clipped:true},{path:"other.md"},{complete:false},{status:"error"}])
    assert.equal(noteCitations(input(answer,[{...docs[0],...r} as Receipt])),undefined);
});

test("ignore quoted instructions, format exceptions and indirect deliveries",()=>{
  for(const request of ["知识库。标注文件名。",goal+"可用同上。",goal+"每条最多30字。","“"+goal+"”",
    "知识库，不需要标注文件名。",goal.replace("请","不要 "),goal.replace("请","不用"),goal+"保持原样。"])
    assert.equal(noteCitations(input(answer,docs,request)),undefined);
  for(const part of [{stage:"execution"},{pending:[]},{actions:[{}]},{plannedMarkdown:{}},{documents:{x:"资料"}},{pastedMaterial:""}])
    assert.equal(noteCitations({...input(),...part} as Candidate),undefined);
});
