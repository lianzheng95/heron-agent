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
import {articleSource} from "../../server/article-source.js";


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

const title="Building a city garden",goal="完整翻译文章《"+title+"》 "+url+"，保留正文列表和链接";
const article='<article><h1>'+title+'</h1><p>Opening paragraph.</p><p>Alex Smith</p>'+
  '<ul><li>Plant trees</li><li>Collect rainwater</li></ul>'+
  '<blockquote>A shared space.</blockquote>'+
  '<p>Our garden guide in brief.</p>'+
  '<p>See the <a href="https://example.org/guide">garden guide</a> for details<a href="#note-1"><sup>1</sup></a>.</p></article>';
const note='<div id="note-1"><span>1</span><p>Access requires registration.</p></div>';
const wrap=(main=article+note)=>"<header><nav>"+"old news ".repeat(960)+"</nav></header><main>"+main+"</main><footer>Privacy</footer>";
test("named article retains the lead, list, quote, inline link and out-of-article notes",async t=>{
  const read=reader(t),doc=wrap();
  const r=await read(doc,"web_fetch",goal);
  check(r,["text"]);
  const [header,body]=r.excerpt!.split("\n"+linkHeading+"\n");
  assert.equal(body,"garden guide → https://example.org/guide");
  const [index,...lines]=header.split("\n").slice(2);
  assert.match(index,/h1 1，ul 4–5，blockquote 6，脚注1 8→9，链接1 8/);
  assert.equal(lines.join("\n"),stripHtml(article+note,true));
  assert.ok(r.excerpt!.length<8000);
  assert.doesNotMatch(header,/old news|Privacy/);
  const witness=await read(doc,"web_fetch","阅读文章");
  assert.ok(witness.excerpt!.includes(textCut));
  assert.deepEqual(witness.pageLimits,["text"]);
  assert.ok(!witness.excerpt!.includes("Access requires registration"));
});

test("unrequested cropping, ambiguous or external sections and oversize regions keep the existing reader",async t=>{
  const read=reader(t);
  for(const suffix of ["，包括整页","，还需提取所有链接","，加上《A second heading》","，不必翻译","，保留页脚"," https://example.org"]){
    const doc=wrap();assert.equal(articleSource(doc,stripHtml(doc,true),goal+suffix,""),undefined);
  }
  for(const doc of [wrap(article+article), wrap(article+"x".repeat(8010)),wrap()+note,
    wrap().replace("</header>",'<time>2026-01-01</time></header>'),wrap().replace(title,"Wrong title"),
    wrap().replace("</main>",""),wrap()+"<main>Another</main>",wrap()+"<footer class='footnote'>Important</footer>",
    wrap().replace("<article>","<section>"),wrap().replace("<h1>","<h2>")]){
    const r=await read(doc,"web_fetch",goal);
    assert.deepEqual(r.pageLimits,["text"]);
    assert.ok(r.excerpt!.startsWith("URL: "+url+"\n\n"+stripHtml(doc,true).slice(0,8000)));
  }
  const small="<main>"+article+note+"</main>";
  assert.equal(articleSource(small,stripHtml(small,true),goal,""),undefined);
});

test("ambiguous note references and filtered login links produce no new pointers",async t=>{
  const read=reader(t);
  const html=wrap(article.replace("https://example.org/guide","https://example.org/login?token=example")+
    note+'<div id="note-1">duplicate</div>');
  const r=await read(html,"web_fetch",goal);
  assert.match(r.excerpt!,/结构定位/);
  assert.doesNotMatch(r.excerpt!,/token=|login|脚注1|链接1/);
  const dup=wrap(article+note+'<p>Plant trees</p>');
  assert.doesNotMatch((await read(dup,"web_fetch",goal)).excerpt!,/ul 4/);
});
