import assert from "node:assert/strict";
import test from "node:test";
import {digest} from "../../server/quality.js";
import {translationRevision} from "../../server/translation-revision.js";
import {review,type Candidate} from "../../server/verifier.js";
import type {Store} from "../../server/store.js";

const path="translation.md",url="https://example.invalid/news";
const goal="请将 "+url+" 翻译成简体中文，附术语表，原文术语首次出现保留英文。";
const quoted="depends on local rules, region, and time zone";
const exact="depend on local rules, region, and time zone";
const article="Prices and discounts "+exact+".";
const draft=["## 术语表","| 英文术语 | 推荐译法 | 简短说明 |","| --- | --- | --- |",
  "| local rules | 本地规则 | “"+quoted+"”。 |","## 正文译文","价格和折扣取决于本地规则、地区和时区。","## 歧义点","时区依据？"].join("\r\n");
const source="URL: "+url+"\n\n";
function candidate(raw=article,task=goal):Candidate{
  const excerpt=source+raw;
  return {stage:"reply",contract:{goal:task,outputs:[path],inputs:[]},documents:{[path]:draft},answer:"见文件",
    receipts:[{tool:"web_fetch",call:"r",status:"ok",excerpt,clipped:false,outputHash:digest(excerpt)},
      {tool:"write_file",call:"w",status:"ok",created:true,hash:digest(draft),path,writeMode:"overwrite",complete:true,outputHash:"ok"}]};
}
test("a glossary quotation reuses a unique source span and keeps the exact line endings",()=>{
  const x=candidate(),before=JSON.stringify(x);
  const result=translationRevision(x,path,draft)!;
  assert.equal(result.text,draft.replace(quoted,exact));
  const offset=(source+article).indexOf(exact);
  assert.deepEqual(result.proof.edits,[{kind:"quote",row:4,glossary:4,sourceOffset:offset}]);
  assert.equal(x.receipts[0].excerpt!.slice(offset,offset+exact.length),exact);
  assert.equal(result.proof.before,digest(draft));assert.equal(result.proof.after,digest(result.text));
  assert.equal(translationRevision(x,path,result.text),undefined);
  assert.equal(JSON.stringify(x),before);
});
test("copy punctuation and case exactly, including a y to ies discrepancy",()=>{
  const src="Costs and discounts vary by local rules, region, and time zone.";
  const text=draft.replace("depends on","varies by").replace("“",'"').replace("”",'"');
  const r=translationRevision(candidate("First paragraph. "+src,goal+"保留链接（网址不改写）。"),path,text)!;
  assert.equal(r.text,text.replace("varies","vary"));
  assert.equal((source+"First paragraph. "+src).slice(r.proof.edits[0].sourceOffset,-1),exact.replace("depend on","vary by"));
});

test("no correction from alternate readings, duplicate endings, negative scope or link lists",()=>{
  for(const raw of [article+" "+article,article+" "+quoted+".",article.replace("depend","do not depend"),
    article.replace("depend","may depend"),article.replace("depend","only depend"),article.replace("depend","do depend"),
    article.replace("depend","rely"),article.replace("region","regions"),article.replace("zone.","zone unless otherwise stated."),
    "See notes.\n可见正文链接（已筛选，未访问）\n"+article,"See notes.\n（网页文本已截断）\n"+article,
    article.replace("rules","Rules"),article.replace("rules","rules in scope"),"This is a title "+article])
    assert.equal(translationRevision(candidate(raw),path,draft),undefined,raw);
});

test("skip explanations, examples, body references, protected wording and uncertain versions",()=>{
  for(const doc of [draft.replace("简短说明","例句"),draft.replace("“","例如“"),draft.replace("”。","”，不适用于本地。"),
    draft.replace("local rules |","regional pricing |"),draft.replace(" | “"," | 英文“"),draft.replace("## 术语表","## 示例"),
    draft.replace("“","**“").replace("”","”**"),draft.replace("## 正文译文","<!--\n## 正文译文"),
    draft.replace(quoted,"无")+'\n“'+quoted+'”',draft.replace(quoted,"depends on local rules")])
    assert.equal(translationRevision(candidate(),path,doc),undefined,doc);
  for(const rule of ["保留全部引语","不要修改英文","请勿改动术语表","只做示例","禁止修正原稿","（链接和原有引语不改写）"])
    assert.equal(translationRevision(candidate(article,goal+rule),path,draft),undefined,rule);
  for(const op of [{clipped:true},{redacted:true},{status:"error"},{outputHash:digest("another source")}]){
    const x=candidate();Object.assign(x.receipts[0],op);
    assert.equal(translationRevision(x,path,draft),undefined);
  }
  const x=candidate();x.documents[path]+="新内容";
  assert.equal(translationRevision(x,path,draft),undefined);
});
test("the short pending guide requires a verified new workspace file and preserves both versions",async()=>{
  for(const scenario of ["created","overwrite","unknown","staged","missing","mixed"]){
    const base=candidate(),x={...base,pending:[{path,previous:draft}]};
    const write=x.receipts[1];
    const proposed=draft.replace(quoted,exact);
    x.documents[path]=proposed;
    if(scenario==="overwrite")write.created=false;
    if(scenario==="staged")write.staged=true;
    if(scenario==="unknown")write.hash=digest("other");
    if(scenario==="missing")delete write.created;
    if(scenario==="mixed"){
      x.receipts.push({...write,path:"b.md",created:false,call:"w2"});
      x.pending.push({path:"b.md",previous:draft});
      x.documents["b.md"]=proposed;
      x.contract.outputs.push("b.md");
    }
    const calls:{prompt:string;input:any}[]=[];
    const verdict=await review({config:{}} as Store,x,{model:"fixed",provider:"offline"},
      {inputTokens:0,outputTokens:0,costUsd:0},45000,async(_s,prompt,input)=>{
        calls.push({prompt,input});
        return JSON.stringify({decision:"FAIL",checks:[{target:path,matches:false,evidence:"合成测试"}],issues:[{code:"FAIL",target:path,detail:"保留否决"}]});
      },()=>true);
    if(scenario==="unknown"){
      assert.equal(calls.length,0);
      assert.equal(verdict.decision,"UNVERIFIED");
      assert.ok(verdict.issues.some(i=>i.code==="STALE_OUTPUT"));
      continue;
    }
    assert.equal(calls.length,1,scenario+JSON.stringify(verdict));
    const {prompt,input}=calls[0];
    assert.equal(prompt.includes("本次新建的工作区基稿"),scenario==="created",scenario);
    assert.equal(prompt.includes("unknown 表示版本无法确认"),scenario!=="created",scenario);
    assert.equal(input.pending[0].previous,draft);assert.equal(input.artifacts[path],proposed);
    assert.equal(verdict.decision,"FAIL");
  }
});
