import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import {syncBuiltinESMExports} from "node:module";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {executeTool} from "../../server/gateway.js";
import {digest,type Receipt,openContract,evidence} from "../../server/quality.js";
import {boundReceipts,reviewInput,snapshotCandidate} from "../../server/verifier.js";
import {repairRequest} from "../../server/repair-input.js";
import {releaseFailure} from "../../server/release-sources.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {checklistNote} from "../../server/apps/checklist.js";

const nav="Skip to content Navigation Menu Sign in "+"m".repeat(1280)+" to refresh your session. Dismiss alert {{ message }}";
function web(url:string,body:string,menu=nav):Receipt{
  const excerpt="URL: https://github.com/"+url+"\n\nTitle · GitHub "+menu+" org repo Repository navigation Code Issues "+
    "a".repeat(1620)+body+"🙂".repeat(650);
  return {tool:"web_fetch",call:url,status:"ok",excerpt,outputHash:digest(excerpt)};
}
const a=()=>web("org/repo/releases/tag/v2.1.0","new facts #9007");
const b=()=>web("org/repo/issues/145","issue facts at 10:09");
const chunks=(r:Receipt)=>[{offset:0,text:r.excerpt!},...r.passages??[]];
const size=(r:Receipt)=>chunks(r).reduce((n,p)=>n+p.text.length,0);
const claim="v2.1.0 #9007 #145";

test("reclaims only exact repeated menus, keeps same-source offsets, quote and byte caps",()=>{
  const originals=[a(),b(),web("org/repo/releases","a long quote for verification")];
  const prior=structuredClone(originals),rows=structuredClone(originals);
  const quote="“a long quote for verification”";
  boundReceipts(prior,quote,7500);
  boundReceipts(rows,claim+quote,7500);
  assert.ok(!prior[0].excerpt?.includes("new facts"));
  assert.ok(chunks(rows[0]).some(p=>p.text.includes("new facts #9007")));
  assert.ok(chunks(rows[2]).some(p=>p.text.includes("a long quote for verification")));
  assert.equal(rows.filter(r=>r.excerpt?.includes(nav)).length,1);
  for(const [i,row] of rows.entries()){
    assert.equal(row.outputHash,originals[i].outputHash);
    assert.equal(row.clipped,true);
    let end=0;
    for(const p of chunks(row)){
      assert.ok(p.offset>=end);
      assert.equal(p.text,originals[i].excerpt!.slice(p.offset,p.offset+p.text.length));
      end=p.offset+p.text.length;
    }
    const before=prior[i].excerpt!.split(nav);
    assert.ok(before.every(s=>chunks(row).some(p=>p.text.includes(s))));
  }
  assert.ok(rows.reduce((n,r)=>n+size(r),0)<=7500);
  assert.ok(Buffer.byteLength(JSON.stringify(rows))<Buffer.byteLength(JSON.stringify(prior)));
  assert.ok(JSON.stringify(rows).length<JSON.stringify(prior).length);
});

test("any incomplete or unmatched pair stays on the original truncation path",()=>{
  for(const other of [web("org/other/issues/145","x"),web("org/repo/issues/145","x",nav.replace("mmm","mnm")),
    {...b(),status:"denied" as const},{...b(),status:"error" as const},{...b(),redacted:true},{...b(),outputHash:"other"},
    {...b(),clipped:true},{...b(),tool:"docs_read"},web("org/repo/issues/145?token=1","x"),web("org/repo/other","x")]){
    const rows=[a(),other],old=structuredClone(rows);
    boundReceipts(rows,claim,4800);boundReceipts(old,"",4800);assert.deepEqual(rows,old);
  }
  for(const capacity of [120,2400,40000]){
    const r=[a(),b()],p=structuredClone(r);
    boundReceipts(r,claim,capacity);boundReceipts(p,"",capacity);assert.deepEqual(r,p);
  }
});

test("review and repair see identical passages including a retained source-side limit",()=>{
  const receipts=[{...a(),pageLimits:["text" as const]},b(),web("org/repo/releases","index")];
  boundReceipts(receipts,claim,7800);
  const x={answer:claim,receipts,documents:{},contract:{goal:"版本对照",inputs:[],outputs:[]}};
  const review=reviewInput(x),repair=repairRequest(x,[],[]).input;
  assert.ok(review.operations[0].passages?.length);
  assert.deepEqual(review.operations[0].passages,repair.receipts[0].passages);
  assert.deepEqual(review.operations[0].pageLimits,["text"]);
  assert.equal(repair.receipts[0].clipped,true);
});

function setup(t:TestContext,goal:string){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"release-sources-"));
  const store=new Store(root);
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(root,{force:true,recursive:true});});
  const sessionId=store.createChatSession().id;
  const c=openContract(store,{id:"turn",goal,sessionId});
  const tools=["docs_create","docs_read","docs_replace_text","sheets_create","sheets_write_range","sheets_read_range","web_fetch"];
  const run=async(name:string,args:Record<string,unknown>,allowedTools=tools)=>{
    const result=await executeTool(store,{contract:c,directOfficeSession:sessionId,allowedTools},name,args);
    assert.equal(result.isError,name==="web_fetch");
    return result.content.map(b=>b.text).join("\n");
  };
  return {store,c,root,run,tools};
}
const goal="核对 PyPI 上 atlas-kit 的 v1.2.3rc1 和 GitHub org/repo 发布标签 v1.2.3。";
const pkg="https://pypi.org/pypi/atlas-kit/1.2.3rc1/json",tag="https://api.github.com/repos/org/repo/releases/tags/v1.2.3";
test("version lookup failures only identify requested public labels and numeric status",()=>{
  assert.match(releaseFailure(goal,pkg,404)!,/atlas-kit 1.2.3rc1 返回 HTTP 404/);
  assert.match(releaseFailure(goal,tag,403)!,/org\/repo v1.2.3 返回 HTTP 403/);
  for(const url of [pkg+"?token=X",pkg+"#x",pkg.replace(".org/",".org.invalid/"),pkg.replace("rc1","rc2"),tag.replace("repo/","repo-other/"),tag+"/",pkg.replace("atlas-kit","atlas")])
    assert.equal(releaseFailure(goal,url,404),undefined);
  for(const status of [200,302,600,401.2])assert.equal(releaseFailure(goal,pkg,status),undefined);
  assert.equal(releaseFailure("未经请求",tag,404),undefined);
});

test("gateway records direct HTTP failures without the body, URL, later redirects, or a stale contract",async t=>{
  const {run,store,c}=setup(t,goal);
  const mock=t.mock.method(dns,"lookup",async()=>[{address:"1.1.1.1",family:4}]);
  syncBuiltinESMExports();
  t.after(()=>{mock.mock.restore();syncBuiltinESMExports();});
  let redirect=false;
  t.mock.method(globalThis,"fetch",async(url:URL)=>redirect&&url.href===pkg?
    new Response(null,{status:302,headers:{location:tag}}):new Response("SECRET BODY",{status:404}));
  await run("web_fetch",{url:pkg});
  redirect=true;
  await run("web_fetch",{url:pkg});
  openContract(store,{id:c.id,sessionId:c.sessionId,goal:"新的要求"});
  await run("web_fetch",{url:tag});
  const rows=evidence(store,c).map(e=>e.payload);
  assert.deepEqual(rows.map(r=>r.status),["error","error","error"]);
  assert.match(rows[0].excerpt,/HTTP 404/);
  assert.equal(rows[1].excerpt,undefined);
  assert.equal(rows[2].excerpt,undefined);
  assert.doesNotMatch(JSON.stringify(rows),/https:|SECRET BODY/);
});

const report="基于检查清单全部 P0 项通过后再切换。";
const instructions="核对发布条件，创建在线文档和在线表格，导出报告和检查清单。";
const values=[["检查项","状态"],["验证备份","未完成"]];
for(const reverse of [true,false])test("pre-export warning while the agent can still edit either original, reverse="+reverse,async t=>{
  const {store,c,run,root}=setup(t,instructions);
  const doc=()=>run("docs_create",{title:"评估报告",markdown:report});
  let id=reverse?"":await doc();
  const out=await run("sheets_create",{title:"记录",sheets:[{name:"检查清单"}]});
  const dest={id:out.match(/shtdoc_\w+/)![0],sheetId:out.match(/sht_\w+/)![0]};
  const msg=await run("sheets_write_range",{...dest,range:"A1",values});
  if(reverse)id=await doc();
  assert.match(reverse?id:msg,/导出前请核对.*P0/);
  const snap=()=>snapshotCandidate(store,c,root,"报告");
  assert.ok(snap().officeItems?.find(i=>i.checklistNote));
  await run("sheets_write_range",{...dest,range:"A2",values:[["P0 验证备份"]]});
  assert.ok(!snap().officeItems?.some(i=>i.checklistNote));
  assert.equal(officeDb(store).count("office_docs"),1);
});

test("no diagnostic if document read was withdrawn or a collaborator changed the report",async t=>{
  const {store,run,tools}=setup(t,instructions);
  await run("docs_create",{title:"评估报告",markdown:report});
  const out=await run("sheets_create",{title:"记录",sheets:[{name:"检查清单"}]});
  const args={id:out.match(/shtdoc_\w+/)![0],sheetId:out.match(/sht_\w+/)![0],range:"A1",values};
  assert.doesNotMatch(await run("sheets_write_range",args,tools.filter(t=>t!=="docs_read")),/导出前请核对/);
  officeDb(store).exec("UPDATE office_docs SET revision=revision+1");
  assert.doesNotMatch(await run("sheets_write_range",args),/导出前请核对/);
});

test("checklist note excludes missing tables, ambiguity, examples, formulas, sensitive text and existing labels",()=>{
  const tab={name:"上线检查清单",cells:{A1:{input:"检查项"},A2:{input:"检查环境"}}};
  const check=(s=report,tabs:any[]=[tab])=>checklistNote({sheets:tabs} as any,s,v=>!v.includes("SECRET"));
  assert.deepEqual(check(),{line:1,sheet:1,priority:"P0"});
  for(const line of ["示例 "+report,"不要求"+report,"SECRET"+report,"没有设置清单优先级","P0 风险已经解决"])assert.equal(check(line),undefined);
  for(const tabs of [[],[tab,tab],...[ "=B3","P0 备份","SECRET" ].map(input=>[{...tab,cells:{...tab.cells,A2:{input}}}])])
    assert.equal(check(report,tabs),undefined);
});
