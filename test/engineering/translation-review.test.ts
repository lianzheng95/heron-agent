import assert from "node:assert/strict";
import test from "node:test";
import {digest} from "../../server/quality.js";
import {translationRevision} from "../../server/translation-revision.js";
import {translationEndFinding} from "../../server/review-focus.js";
import {repairRequest} from "../../server/repair-input.js";
import {inspect,review,type Candidate} from "../../server/verifier.js";
import type {Store} from "../../server/store.js";

const path="sample.md",url="https://example.invalid/demo",source="URL: "+url+"\n\nTrial access. A tool list mentions tools.";
const goal="翻译 "+url+" 为简体中文，术语表要求首次出现保留英文，歧义点单独列在最后。只输出一份 Markdown（术语表 + 译文 + 歧义点）。";
const article=["## 术语表","| trial access | 试用功能 | 首次出现括注英文。 |",
  "| tool list | 工具清单 | 先写 tool list，再写 tools；统一译为工具清单。 |","## 译文",
  "> 试用功能面向会员。","我们推出试用功能²（trial access）的新版本。","**²** 试用功能在下月结束。",
  "## 歧义点","具体日期？","## 交付说明","链接不全。"].join("\r\n");
function sample(doc=article,task=goal,src=source):Candidate{
  return {stage:"reply",contract:{goal:task,outputs:[path],inputs:[]},documents:{[path]:doc},answer:"见文件",
    receipts:[{tool:"web_fetch",call:"r",status:"ok",excerpt:src,clipped:false,outputHash:digest(src)},
      {tool:"write_file",call:"w",status:"ok",created:true,hash:digest(doc),path,writeMode:"overwrite",complete:true,outputHash:"ok"}]};
}

test("a required terminal section rejects sibling editorial notes even after semantic approval",async()=>{
  const x=sample(),before=JSON.stringify(x);
  const result=inspect(x);
  assert.equal(result.decision,"REPAIR_REQUIRED");
  assert.deepEqual(result.issues.map(v=>v.code),["TRANSLATION_END"]);
  assert.match(result.issues[0].detail,/第 10 行/);
  let calls=0;
  const run=(attempt:number)=>review({} as Store,x,{model:"fixed",provider:"offline"},
    {inputTokens:0,outputTokens:0,costUsd:0},45000,async()=>{
      calls++;
      return JSON.stringify({decision:"PASS",checks:[{target:path,evidence:"offline",matches:true}],issues:[]});
    },()=>true,{attempt,maxRepairs:2});
  assert.equal((await run(0)).decision,"REPAIR_REQUIRED");
  assert.equal(calls,1);
  assert.equal((await run(2)).localRejection?.reason,"repairs_exhausted");
  assert.equal(calls,1);
  assert.equal(JSON.stringify(x),before);
});

test("last-section check abstains for open formats, ambiguity and other evidence",()=>{
  for(const task of [goal.replace("只输出","例如输出"),goal.replace("列在最后","列出"),
    goal+"允许附录。",goal+"另附交付说明。",goal.replace(" + 歧义点"," + 歧义点 + 备注")])
    assert.equal(translationEndFinding(sample(article,task)),undefined);
  for(const doc of [article.replace("## 交付","### 交付"),article.replace("## 交付","## 其他"),
    article.replace("## 交付","<!--\n## 交付")+"\n-->",article+"\n## 其他",article+"\n~~~",
    article.replace("## 歧义点","## 歧义说明"),article.replace("## 译文","## 正文")])
    assert.equal(translationEndFinding(sample(doc)),undefined);
  const x=sample();
  assert.equal(translationEndFinding({...x,stage:"execution"}),undefined);
  assert.equal(translationEndFinding({...x,receipts:[...x.receipts,x.receipts[0]]}),undefined);
});

test("glossary disagreements are row hints on editable repairs only, never verdicts",()=>{
  const doc=article.split("## 交付")[0],x=sample(doc);
  assert.equal(inspect(x).decision,"PASS");
  assert.match(repairRequest(x,[path],[]).prompt,/核对术语表第 3 行/);
  assert.doesNotMatch(repairRequest(x,[],[]).prompt,/核对术语表/);
  for(const d of [doc.replace("tools","tool list"),doc.replace("统一译","分别译"),doc.replace("tool list |","term |")])
    assert.doesNotMatch(repairRequest(sample(d),[path],[]).prompt,/核对术语表/);
});

test("reuse the parenthesis, never the footnote, with source, donor and definition coordinates",()=>{
  const x=sample(),v=translationRevision(x,path,article)!;
  assert.equal(v.text,article.replace("> 试用功能","> 试用功能（trial access）"));
  assert.deepEqual(v.proof.edits,[{kind:"firstUse",row:5,glossary:2,sourceOffset:source.indexOf("Trial"),donor:6,definition:7}]);
  assert.equal(translationRevision(x,path,v.text),undefined);
});

test("refuse ambiguous, quoted, broken or non-body footnote evidence",()=>{
  for(const doc of [article.replace("**²**","**¹**"),article.replace("**²** 试用功能","**²** 试用功能集"),
    article.replace("**²**","² **²**"),article.replace("我们推出","    我们推出"),
    article.replace("我们推出","[我们推出"),article.replace("我们推出","<!--我们推出"),
    article.replace("推出","推出非"),article.replace("²（trial","²（other"),article.replace("**²**","## 歧义点\n**²**"),
    article.replace("> 试用","[试用"),article.replace("> 试用功能","> 试用功能（trial access）")])
    assert.equal(translationRevision(sample(doc),path,doc),undefined);
  assert.equal(translationRevision(sample(article,goal,source.replace("Trial","Full")),path,article),undefined);
});
