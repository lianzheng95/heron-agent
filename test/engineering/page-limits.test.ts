import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {PluginService} from "../../server/plugins/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";
import {executeTool} from "../../server/gateway.js";
import {digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {reviewInput,selectReviewRules,type Candidate} from "../../server/verifier.js";
import {repairRequest} from "../../server/repair-input.js";
import {reviewReceipt,pageRule,linkCut,textCut,linkHeading} from "../../server/page-limits.js";
import {stripHtml} from "../../server/net.js";
import {stripHtmlTags} from "../../server/plugins/http-kit.js";
import {translationRevision} from "../../server/translation-revision.js";

const url="https://93.184.216.34/example";
function reader(t:TestContext){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"pages-"));
  const store=new Store(tmp),plugins=new PluginService(store,BUILTIN_PLUGINS);
  const prior=globalThis.fetch;
  t.after(()=>{globalThis.fetch=prior;store.close();fs.rmSync(tmp,{recursive:true,force:true});});
  const tools=["web_fetch","webpage_snapshot"];
  for(const name of tools)plugins.update(plugins.toolOwner(name)!.id,{enabled:true});
  let counter=0;
  return async(html:string,tool=tools[0],goal="翻译并保留所有链接")=>{
    let calls=0;
    globalThis.fetch=async()=>{calls++;return new Response(html,{status:200});};
    const contract=openContract(store,{goal,id:"test-"+(++counter),sessionId:store.createChatSession().id});
    const result=await executeTool(store,{contract,allowedTools:tools,plugins},tool,{url});
    assert.equal(result.isError,false,result.content[0].text.slice(0,80));
    assert.equal(calls,1);
    const r=evidence(store,contract).filter(e=>e.kind==="operation").at(-1)!.payload as Receipt;
    assert.equal(r.outputHash,digest(result.content[0].text));
    assert.equal(r.clipped,false);
    return r;
  };
}

function check(r:Receipt,limits?:string[]){
  const x:Candidate={contract:{goal:"test",inputs:[],outputs:[]},receipts:[r],documents:{},stage:"reply",answer:"sample"};
  const before=JSON.stringify(x),input=reviewInput(x),rules=selectReviewRules(input);
  const repair=repairRequest(x,[],[]);
  for(const row of [input.operations[0],repair.input.receipts[0]]){
    assert.equal(row.excerpt,r.excerpt);
    assert.equal(row.clipped,!!limits||r.clipped);
    assert.deepEqual(row.pageLimits,limits);
  }
  assert.equal(rules.text.includes(pageRule),!!limits);
  assert.equal(repair.prompt.includes(pageRule),!!limits);
  assert.equal(JSON.stringify(x),before);
}
test("gateway distinguishes page limits from evidence capacity and projects both review and repair",async t=>{
  const read=reader(t);
  const links=Array.from({length:31},(_,i)=>'<a href="/'+i+'">link</a>').join(" ");
  for(const [input,limits] of [["A".repeat(8000),undefined],["A".repeat(8001),["text"]],
    [links,["links"]],["B".repeat(8001)+links,["text","links"]]] as const){
    const r=await read(input);
    assert.deepEqual(r.pageLimits,limits);
    check(r,limits&&[...limits]);
    check({...r,pageLimits:undefined},limits&&[...limits]);
  }
});
test("webpage_snapshot captures the text preview and transport limit independently",async t=>{
  const read=reader(t);
  for(const [html,limits] of [["A".repeat(2000),undefined],["A".repeat(2001),["text"]],
    ["A".repeat(530000),["response","text"]],["<p>intro</p>"+" ".repeat(530000),["response"]]] as const){
    const r=await read(html,"webpage_snapshot");
    assert.deepEqual(r.pageLimits,limits);
    check(r,limits&&[...limits]);
    check({...r,pageLimits:undefined},limits&&[...limits]);
  }
});
test("a page discussing truncation, a failed fetch and unrelated tools supply no clipping authority",()=>{
  const r:Receipt={call:"example",tool:"web_fetch",status:"ok",outputHash:"none",clipped:false,
    excerpt:"URL: "+url+"\n\n"+textCut+"\n"+linkCut};
  check(r);
  const old={...r,excerpt:"URL: "+url+"\n\n"+"a".repeat(8000)+"\n"+textCut};
  for(const input of [{...old,tool:"read_file"},{...old,status:"denied" as const},r])
    assert.equal(reviewReceipt(input),input);
  check({...r,clipped:true});
  check({...old,excerpt:"fragment",pageLimits:["text","links"],clipped:true},["text","links"]);
});
test("translation keeps paragraph and lead boundaries at the same display budget without changing ordinary reads",async t=>{
  const read=reader(t);
  const html="<main><h1>Feature</h1><p>Lead \n<strong>text</strong>.</p><p>Author</p><script>secret</script><blockquote>Text</blockquote></main>";
  const a=await read(html),b=await read(html,"web_fetch","读取网站");
  assert.equal(a.excerpt,"URL: "+url+"\n\nFeature\nLead text .\nAuthor\nText");
  assert.equal(b.excerpt,"URL: "+url+"\n\n"+stripHtml(html));
  assert.equal(a.excerpt!.replace(/\n/g," "),b.excerpt!.replace(/\n/g," "));
});
test("an appended link label alone cannot establish a term in the article",()=>{
  const doc="## 术语表\n| widget | 组件 | 首次出现保留英文。 |\n## 译文\n这个组件可以使用。\n组件（widget）";
  const write:Receipt={tool:"write_file",call:"w",status:"ok",path:"out.md",created:true,complete:true,writeMode:"overwrite",hash:digest(doc),outputHash:""};
  const apply=(text:string)=>{
    const excerpt="URL: "+url+"\n\n"+text+"\n"+linkHeading+"\nwidget → https://example.org/widget";
    return translationRevision({stage:"reply",contract:{goal:"把 "+url+" 翻译成简体中文，术语表首次出现保留英文。",inputs:[],outputs:["out.md"]},
      receipts:[{tool:"web_fetch",call:"r",status:"ok",clipped:false,excerpt,outputHash:digest(excerpt)},write],
      answer:"done",documents:{"out.md":doc}},"out.md",doc);
  };
  assert.equal(apply("Other product."),undefined);
  const use=apply("Title\nA widget.");
  assert.equal(use?.proof.edits[0].sourceOffset,("URL: "+url+"\n\nTitle\nA ").length);
});
test("plugin text normalization preserves whitespace semantics and keeps only structural breaks",()=>{
  const parts=[" ","\t","\n","\r","\r\n","  ","&nbsp;","<br/>","</p>","A","中"];
  for(const a of parts)for(const b of parts)for(const c of parts){
    const html="start"+a+b+c+"end";
    const prior=html.replace(/<br\/>|<\/p>/g,"\n").replace(/&nbsp;/g," ")
      .replace(/[ \t]+\n/g,"\n").replace(/\n{3,}/g,"\n\n").replace(/[ \t]{2,}/g," ").trim();
    assert.equal(stripHtmlTags(html),prior);
    assert.equal(stripHtml(html,true).replace(/\n/g," "),stripHtml(html));
  }
});
