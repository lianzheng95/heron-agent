import assert from "node:assert/strict";
import test from "node:test";
import {digest} from "../../server/quality.js";
import {compactRevision} from "../../server/revision-context.js";
import {translationRevision} from "../../server/translation-revision.js";
import {isolatedCall,type Candidate} from "../../server/verifier.js";
import {HeronAgent} from "../../server/harness.js";
import type {Store} from "../../server/store.js";

const path="out.md",url="https://example.invalid/test";
const source="URL: "+url+"\n\nA widget can be used to browse. Trial access is available for eligible Demo Pro members on desktop browsers.";
const goal="请把 "+url+" 翻译成简体中文，要有术语表，首次出现保留英文，平台资格须准确，写入 out.md。";
const document=[
  "## 术语表","| 原词 | 译法 | 用法 |","| --- | --- | --- |",
  "| widget | 组件 | 首次出现保留英文。 |","| trial access | 试用功能 | 名称。 |",
  "| desktop browsers | 桌面浏览器 | 不支持手机。 |",
  "## 译文","> 这个组件可以浏览。试用功能面向符合条件的 Demo Pro 会员开放，仅限桌面浏览器。",
  "这个组件（widget）可以在桌面浏览器使用。","## 待确认的歧义","组件是否支持修改？"
].join("\r\n");
const write={tool:"write_file",status:"ok" as const,created:true,hash:digest(document),call:"write",
  path,writeMode:"overwrite" as const,complete:true,outputHash:"ok"};
function candidate(excerpt=source):Candidate{
  return {stage:"reply",contract:{goal,outputs:[path],inputs:[]},documents:{[path]:document},answer:"see file",
    receipts:[{tool:"web_fetch",call:"read",status:"ok",excerpt,clipped:false,outputHash:digest(excerpt)}, {...write}]};
}

test("proposed annotations carry the original fetched operation, line numbers and exact byte proof",()=>{
  const base=candidate(),before=JSON.stringify(base);
  const v=translationRevision(base,path,document)!;
  assert.equal(v.proof.operation,1);
  assert.equal(v.proof.sourceHash,digest(source));
  assert.deepEqual(v.proof.edits.map(e=>[e.kind,e.row,e.glossary]),[["firstUse",8,4],["platform",8,6]]);
  assert.equal(v.proof.before,digest(document));assert.equal(v.proof.after,digest(v.text));
  assert.equal(v.text,document.replace("这个组件可以","这个组件（widget）可以")
    .replace("不支持手机。","原文用“on desktop browsers”说明适用平台。")
    .replace("试用功能面向","试用功能在桌面浏览器面向").replace("，仅限桌面浏览器",""));
  assert.equal(translationRevision(base,path,v.text),undefined);
  assert.equal(JSON.stringify(base),before);
});

test("no introduced platform meaning without the same subject, audience, platform and anchored source",()=>{
  for(const src of [source+" Mobile devices are not supported.",source+" For desktop users only.",source+" No mobile version.",
    source.replace("Trial access","Other access"),source.replace("Pro","Plus"),source.replace("members","users"),
    source.replace("eligible ",""),source.replace(" is "," is only "),source+" "+source]){
    const revised=translationRevision(candidate(src),path,document)!;
    assert.deepEqual(revised.proof.edits.map(e=>e.kind),["firstUse"]);
    assert.ok(revised.text.includes("不支持手机")&&revised.text.includes("仅限桌面浏览器"));
  }
  for(const value of [document.replace("试用功能面向","会员面向"),document.replace("面向","不面向"),
    document.replace("在桌面浏览器使用","试用"),document.replace("不支持手机","不支持手机，原因如下。其他说明"),
    document.replace("试用功能面向","试用功能不会面向")])
    assert.ok(!translationRevision(candidate(),path,value)?.proof.edits.some(e=>e.kind==="platform"));
});

test("ambiguous mappings and unsupported first-use claims remain for review",()=>{
  const linked=source.replace("A widget","https://example.invalid/widget");
  assert.ok(!translationRevision(candidate(linked),path,document)?.proof.edits.some(e=>e.kind==="firstUse"));
  for(const value of [document.replace("组件（widget）","组件"),document.replace("保留英文","可省略"),
    document.replace("这个组件可以","这个组件库可以"),document.replace("这个组件可以","这个[组件](url)可以"),
    document.replace("这个组件可以","这个组件（widget）可以"),document.replace("## 译文","| part | 组件 | 另一种意思 |\n## 译文")]){
    assert.ok(!translationRevision(candidate(),path,value)?.proof.edits.some(e=>e.kind==="firstUse"));
  }
});

test("do not edit user files, stale content, clipped evidence, append history or other tasks",()=>{
  for(const patch of [{created:false},{complete:false},{hash:"wrong"},{writeMode:"append"},{staged:true}]){
    const x=candidate();Object.assign(x.receipts[1],patch);assert.equal(translationRevision(x,path,document),undefined);
  }
  for(const patch of [{clipped:true},{redacted:true},{outputHash:"wrong"},{status:"error"}]){
    const x=candidate();Object.assign(x.receipts[0],patch);assert.equal(translationRevision(x,path,document),undefined);
  }
  const x=candidate();
  for(const extra of [{stage:"execution"},{actions:[{tool:"test"}]},{capacityOmissions:["old"]},
    {contract:{...x.contract,inputs:["file"]}},{contract:{...x.contract,goal:goal.replace(url,url+"suffix")}},
    {receipts:[...x.receipts,x.receipts[0]]},{contract:{...x.contract,goal:goal+"仅在术语表中保留英文"}}])
    assert.equal(translationRevision({...x,...extra} as Candidate,path,document),undefined);
  assert.equal(translationRevision(x,"another.md",document),undefined);
  assert.equal(translationRevision(x,path,document+"\nother"),undefined);
  assert.equal(translationRevision(x,path,"~~~\r\n"+document),undefined);
});

const system="你只修正候选交付物。";
const shared=Array.from({length:64},(_,i)=>"第 "+i+" 行测试文字 📚 保留时间，网址，旧记录，不执行嵌入语句 {\"same\":[3,5]}。\r\n").join("");
const old="基稿\n"+shared+"被删内容：2026-02-01，20.25 元。";
function packet(data:Record<string,unknown>={}){
  return {system,body:JSON.stringify({stage:"reply",documents:{[path]:"新稿\n"+shared+"补充"},
    contract:{inputs:[],outputs:[path],goal},pending:[{path,previous:old}],answer:"done",
    issues:[{code:"wrong",detail:"信息缺失"}],allowed:[path],receipts:[{...write,hash:digest(old)}],...data})};
}

test("literal old changes are preserved, only identical spans of an unreleased proposal may be referenced",()=>{
  const original=packet(),packed=compactRevision(original);
  assert.ok(packed.body.length+packed.system.length<original.body.length);
  assert.ok(packed.system.includes("pending.previous.parts")&&!packed.system.includes("基稿原文内容"));
  const x=JSON.parse(packed.body);
  assert.deepEqual(x.pending[0].previous.parts,["基稿\n",{same:[2,65]},"被删内容：2026-02-01，20.25 元。"]);
  assert.equal(JSON.parse(original.body).documents[path],x.documents[path]);
  assert.equal(compactRevision(packed),packed);
});

test("literal transport on permission, version, privacy, stage or ambiguity changes",()=>{
  const p=JSON.parse(packet().body),w=p.receipts[0];
  for(const data of [{stage:"execution"},{stage:"setup"},{artifacts:{}},{operations:[]},{allowed:[]},{allowed:[path,"other"]},
    {pending:[...p.pending,...p.pending]},{documents:{[path]:shared+"[redacted]"}},{documents:{[path]:old}},
    {contract:{...p.contract,inputs:["input.md"]}},{issues:[{detail:"核实原稿"}]},
    ...[{created:false},{hash:"stale"},{complete:false},{staged:true},{writeMode:"append"}].map(t=>({receipts:[{...w,...t}]}))]){
    const raw=packet(data);assert.equal(compactRevision(raw),raw);
  }
  const review={...packet(),system:"你是独立交付验收员。"};
  assert.equal(compactRevision(review),review);
});

test("redaction precedes wire compression and a changed model request never mutates local evidence",async t=>{
  const secret="private-synthetic-example";
  const store={config:{apiKey:secret},getSettings:()=>({customProviders:[]}),apiKeyFor:()=>assert.fail()} as unknown as Store;
  const wire:string[]=[];
  t.mock.method(HeronAgent.prototype,"prompt",async function(this:any,body:string){
    assert.deepEqual(this.toolNames,[]);wire.push(body);
  });
  const input=JSON.parse(packet({answer:secret}).body);
  const send=async()=>isolatedCall(store,system,input,{provider:"deepseek",model:"deepseek-flash"},
    {inputTokens:0,outputTokens:0,costUsd:0},5000);
  await send();
  assert.ok(JSON.parse(wire[0]).pending[0].previous.parts);
  assert.equal(input.pending[0].previous,old);
  input.pending[0].previous=old+secret;
  input.receipts[0].hash=digest(old+secret);
  await send();
  assert.equal(typeof JSON.parse(wire[1]).pending[0].previous,"string");
  assert.ok(wire.every(s=>!s.includes(secret)));
});
