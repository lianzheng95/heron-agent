import assert from "node:assert/strict";
import test from "node:test";
import {paperFindings} from "../../server/paper-summary.js";
import {digest} from "../../server/quality.js";
import {inspect,type Candidate} from "../../server/verifier.js";

const file="list.md",date="2026-10-09";
const source="Some title\nhttps://arxiv.org/abs/2610.81001v2\npublished "+date+
  "\nauthors Alice, Bob, Chen, Diego 等（仅列前四位）\ncategories cs.CL\nA test set with 40 realistic tasks.";
const section="## 入选 1 篇";
const document="> 检索日期：2026-10-22\n\n"+section+"\n### 1. Some title\n- **作者**：Alice, Bob, Chen, Diego 等（工具仅列前四位）\n"+
  "- **提交日期**："+date+"\n- **arXiv**：https://arxiv.org/abs/2610.81001\n- **中文贡献总结**：选用 40 个拟真任务。";
const span="2026-10-01 到 2026-10-08，按 arXiv 提交日期";
function candidate(window=span,body=document):Candidate{
  return {stage:"reply",contract:{inputs:[],outputs:[file],goal:"挑出近期论文（"+window+"），基于 arXiv 摘要，写入 list.md。"},
    receipts:[{tool:"arxiv_search",status:"ok",call:"a",excerpt:source,outputHash:digest(source)},
      {tool:"write_file",path:file,status:"ok",call:"w",writeMode:"overwrite",hash:digest(body),outputHash:"w"}],
    documents:{[file]:body},answer:"见清单。"};
}
test("published date can be factual but outside an explicit selection interval",()=>{
  for(const text of [span,"提交日期为 2026-10-10 至 2026-10-20"]){
    const x=candidate(text);
    const result=inspect(x);
    assert.equal(result.decision,"REPAIR_REQUIRED");
    assert.deepEqual(result.issues.map(i=>i.code),["ARXIV_WINDOW"]);
    assert.equal(paperFindings(x)[0].after,undefined);
    assert.ok(result.issues[0].detail.includes(date));
  }
});
test("inclusive submission bounds, ambiguous windows, retrieval dates and exceptions do not imply a violation",()=>{
  for(const window of [span.replace("08","09"),"提交日期在 2026-10-09 至 2026-10-10","近期",
    "2026-10-01 到 2026-10-08，按检索日期",span+"，允许延长",span+" 或 2026-10-09 到 2026-10-19",
    "不按"+span,span+"，不足时补充历史论文",span+"，北京时间",span.replace("10-08","09-31"),span.replace("10-08","09-30")]){
    assert.deepEqual(paperFindings(candidate(window)),[],window);
  }
});
test("do not apply a submission filter to exclusions, background citations or a paper without its own receipt",()=>{
  for(const heading of ["## 排除清单","## 入选论文以外的相关文献","## 补充","## 精选反例","## 1. 历史背景"]){
    assert.deepEqual(paperFindings(candidate(span,document.replace(section,heading))),[]);
  }
  const x=candidate();
  x.receipts.shift();
  assert.deepEqual(paperFindings(x),[]);
});
test("a title space affects rewrite eligibility but cannot hide conflicting metadata",()=>{
  const diff=document.replace("Some title","Sometitle").replace("拟真","真实");
  const bad=candidate(span,diff.replace(date,"2026-10-06"));
  assert.deepEqual(paperFindings(bad).map(e=>e.issue.code),["ARXIV_DATE"]);
  assert.deepEqual(paperFindings(candidate(span,diff)).map(e=>e.issue.code),["ARXIV_WINDOW"]);
  assert.deepEqual(paperFindings(candidate("近期",diff)),[]);
  assert.deepEqual(paperFindings(candidate("近期",diff.replace("Sometitle","Some title"))).map(e=>e.issue.code),["ARXIV_QUALIFIER"]);
  assert.deepEqual(paperFindings(candidate(span,document.replace("Some title","Another title"))),[]);
  assert.deepEqual(paperFindings(candidate(span,document.replace("检索日期","引用日期"))),[]);
});
