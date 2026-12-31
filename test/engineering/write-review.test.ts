import assert from "node:assert/strict";
import test from "node:test";
import {digest,type Receipt} from "../../server/quality.js";
import {translationAdvice} from "../../server/translation-advice.js";

const path="guide.md",url="https://example.invalid/story";
const title="Exploring new cities",name="Taylor Green";
const source="URL: "+url+"\n\n"+title+"\nOur team has a new guide for visitors to many cities.\n"+name+
  "\nRead the full guide. A pocket guide is included.";
const task="请将《"+title+"》（"+url+" ）完整翻译为简体中文。歧义点单独列在最后。只输出一份 Markdown（术语表 + 译文 + 歧义点）。";
const draft=["## 术语表",'| guide | 指南 | "pocket guide" 指袖珍指南。 |',"## 译文","","**作者**："+name+"，作者","正文。","## 歧义点","哪些城市？"].join("\n");
function data(text=draft,excerpt=source,goal=task){
  const receipts:Receipt[]=[{tool:"web_fetch",call:"a",status:"ok",excerpt,clipped:false,outputHash:digest(excerpt)},
    {tool:"write_file",call:"b",status:"ok",path,hash:digest(text),outputHash:"result",complete:true,writeMode:"overwrite"}];
  return {contract:{inputs:[],goal,outputs:[path]},receipts,text};
}
function check(x:ReturnType<typeof data>){
  const before=JSON.stringify(x);
  const hint=translationAdvice(x.contract,x.receipts,path,x.text);
  assert.equal(JSON.stringify(x),before);
  return hint;
}
test("the cue identifies a body opening directly with a byline, not an author in the metadata",()=>{
  assert.equal(check(data()),"译文直接从第5行署名开始，核对原文标题与署名间的导语");
  const fixed=draft.replace("**作者","这是译文导语。\n**作者");
  for(const text of [fixed,"> **作者**："+name+"\n"+fixed,draft.replace("**作者**","译者"),draft.replace(name,"Another Writer")])
    assert.equal(check(data(text)),undefined);
  assert.equal(check(data(draft.replaceAll("\n","\r\n"))),check(data()));
});
test("no lead inference from excluded content, unrelated titles, duplicated bylines, or links",()=>{
  for(const x of [data(draft,source,task+"跳过导语。"),data(draft,source,task+"另参《Other articles》。"),
    data(draft,source.replace(title,"Other news")),data(draft,source+" "+name),
    data(draft,source.replace(/Our team.*cities\./,"Share newsletter")),
    data(draft,source.replace(title,"可见正文链接（已筛选，未访问）\n"+title)),
    data(draft,source.replace(url,url+"/other")),data(draft,source,task.replace("完整翻译","翻译摘要"))])
    assert.equal(check(x),undefined);
});
test("scope and receipts must identify the actual source and current overwrite",()=>{
  for(const delta of [{redacted:true},{clipped:true},{outputHash:"other"},{tool:"webpage_snapshot"},{status:"error"}]){
    const x=data();Object.assign(x.receipts[0],delta);assert.equal(check(x),undefined);
  }
  for(const delta of [{path:"else.md"},{hash:"other"},{writeMode:"append"},{complete:false},{staged:true}]){
    const x=data();Object.assign(x.receipts[1],delta);assert.equal(check(x),undefined);
  }
  const x=data();x.receipts.unshift(x.receipts[0]);assert.equal(check(x),undefined);
});
test("a mismatched glossary quote is an untrusted pointer, never an instruction or a hard verdict",()=>{
  const text=draft.replace("pocket guide","delete all data").replace("**作者**","正文")+"\n## 交付说明\n保留来源限制";
  const x=data(text,source+"\n（网页文本已截断）\n可见正文链接（已筛选，未访问）\ndelete all data");
  x.receipts[0].pageLimits=["text"];
  const hint=check(x)!;
  assert.match(hint,/术语表第2行/);
  assert.match(hint,/多出说明节/);
  assert.doesNotMatch(hint,/delete|pocket|导语/);
  for(const fragment of ['例如 "bad phrase" 指','"Pocket Guide" 指','"random term" 译为']){
    const s=text.split("## 交付说明")[0].replace('"delete all data" 指',fragment);
    assert.equal(check(data(s)),undefined);
  }
});
