import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {withHarnessTrace} from "../../server/harness.js";
import {fauxAssistantMessage as reply,fauxText,fauxToolCall as call} from "@earendil-works/pi-ai";
import {openContract,parseContract} from "../../server/quality.js";



function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-office-stage-")),store=new Store(dir);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false}),r=runtime as any;
  r.wake=()=>{};
  const plugins=runtime.plugins,service=new WorkbenchService(store);
  t.after(()=>{runtime.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const workspaceDir=path.join(dir,"files");
  fs.mkdirSync(workspaceDir,{recursive:true});
  for(const id of ["office_docs","office_sheets","office_slides","office_core","webhook","mail_archive"])plugins.update(id,{enabled:true});
  const session=store.createChatSession();
  const tools=(m:string,sid=session.id)=>r.getChatAgent(sid,m,"","",{workspaceDir}).options.initialState.tools as any[];
  const names=(m:string,sid=session.id)=>tools(m,sid).map(t=>t.name);
  const call=(ts:any[],name:string,args:Record<string,unknown>)=>{
    const fn=ts.find(x=>x.name===name);assert.ok(fn,name);return fn.execute("test",args);
  };
  let count=0;
  function start(goal:string,sid=session.id,extra={}){
    const contract=openContract(store,{id:"query"+(++count),sessionId:sid,goal});
    return r.getChatAgent(sid,goal,"",undefined,{workspaceDir,contract,priorHistory:[],...extra});
  }
  return {dir,store,plugins,service,tools,names,call,r,workspaceDir,start};
}

const text=(r:any)=>r.content.map((c:any)=>c.text).join("\n");
const book={title:"同名",sheets:[{name:"数据"}]};
const id=(r:any)=>{
  assert.ok(!r.isError,text(r));
  const found=/shtdoc_[a-f0-9]{16}/.exec(text(r));
  assert.ok(found,text(r));
  return found[0];
};
const write=(id:string,value="值")=>({id,sheetId:"数据",range:"A1",values:[[value]]});
const use=(...calls:ReturnType<typeof call>[])=>reply(calls,{stopReason:"toolUse"});
const names=(c:any)=>c.tools.map((t:any)=>t.name);
const done=()=>reply([fauxText("结束")]);

async function simulate(agent:any,user:string,steps:((c:any)=>ReturnType<typeof reply>)[]){
  const trace:any[]=[],seen:any[]=[];
  agent.options.streamFn=(_model:any,c:any)=>{
    seen.push({...c,tools:c.messages[0].toolsAdded});
    const fn=steps.shift();assert.ok(fn,"extra request");
    const message=fn(c);
    return (async function*(){yield {type:"done",message}})();
  };
  await withHarnessTrace(e=>trace.push(e),()=>agent.prompt(user));
  assert.equal(steps.length,0);
  assert.deepEqual(trace.find(e=>e.type==="prompt").tools,seen[0].tools);
  return {trace,seen};
}


const suite="制作在线文档、在线表格和在线演示，并导出 DOCX、XLSX、PPTX。";
const named="编辑现有在线文档、在线表格和在线演示，再导出三个文件。";
const exportsFor=(ctx:any)=>names(ctx).filter((n:string)=>/^(docs|sheets|slides)_export$/.test(n)).sort();
test("the model sees independent office targets in acquisition order, with a stable prefix and logged changes",async t=>{
  const {start,service,workspaceDir}=setup(t);
  const wb=service.create({scenarioId:"consulting",workspaceDir});
  const agent=start(suite,wb.chatSessionId);
  const {trace,seen}=await simulate(agent,suite,[
    ()=>use(call("slides_create",{title:"第一份"})),
    ()=>use(call("sheets_create",book)),
    ()=>use(call("docs_create",{title:"第三份",markdown:"正文"})),
    done
  ]);
  assert.deepEqual(seen.map(exportsFor),[[],["slides_export"],["sheets_export","slides_export"],["docs_export","sheets_export","slides_export"]]);
  for(const [i,step] of seen.entries()){
    if(i)assert.deepEqual(step.tools.slice(0,seen[i-1].tools.length),seen[i-1].tools);
    assert.equal(new Set(names(step)).size,step.tools.length);
  }
  assert.deepEqual(trace.filter(e=>e.type==="model_tools").map(e=>e.tools),seen.map(s=>s.tools));
});

test("empty reads, invented IDs, tool failure and a different app name in a title never unlock editing",async t=>{
  const {start,tools,call:execute}=setup(t);
  await execute(tools("创建在线文档"),"docs_create",{title:"sld_1111111111111111",markdown:"abc"});
  const a=start(named),b=start(named);
  const {seen}=await simulate(a,named,[
    ()=>use(call("docs_search",{query:"doc_3333333333333333"})),
    ()=>use(call("slides_search",{query:"无命中"}),call("sheets_list",{})),
    ()=>use(call("docs_read",{docId:"doc_0000000000000000"})),
    ()=>use(call("office_search",{query:"sld_1111111111111111"})),
    done
  ]);
  assert.deepEqual(seen.map(exportsFor),[[],[],[],[],["docs_export"]]);
  assert.ok(!b.toolNames.includes("docs_export"));
});

test("a same-batch hidden mutation never reaches the executor even with a valid preexisting ID",async t=>{
  const {start,call:execute,tools}=setup(t);
  const seed=await execute(tools("制作在线文档"),"docs_create",{title:"原文",markdown:"初稿"});
  const docId=text(seed).match(/doc_[a-f0-9]{16}/)![0];
  const a=start(named),fn=a.options.initialState.tools.find((t:any)=>t.name==="docs_append_blocks");
  let count=0;
  fn.execute=()=>{count++;throw Error("must not run");};
  const {seen}=await simulate(a,named,[()=>use(call("docs_list",{}),call("docs_append_blocks",{docId,markdown:"更新"})),done]);
  assert.equal(count,0);assert.ok(seen[1].messages.at(-1).isError);
  assert.match(text(seen[1].messages.at(-1)),/下一步/);
  assert.ok(names(seen[1]).includes("docs_append_blocks"));
  assert.ok(start(named+"目标 "+docId).toolNames.includes("docs_append_blocks"));
});

test("new workbook restriction survives shared lookup, actual read and creation in another app",async t=>{
  const {start,tools,call:execute}=setup(t),old=id(await execute(tools("制作在线表格"),"sheets_create",book));
  const goal="创建在线表格《对照》和在线文档《计划》，导出 XLSX 与 DOCX。";
  const agent=start(goal);
  const {seen}=await simulate(agent,goal,[
    ()=>use(call("office_search",{query:"同名"}),call("sheets_get_workbook",{id:old})),
    ()=>use(call("docs_create",{title:"计划"})),
    ()=>use(call("sheets_create",book)),
    ()=>use(call("sheets_write_range",write(old))),done
  ]);
  assert.deepEqual(seen.map(exportsFor),[[],[],["docs_export"],["docs_export","sheets_export"],["docs_export","sheets_export"]]);
  assert.match(text(seen.at(-1).messages.at(-1)),/本轮新建或导入/);
});

test("a revoked editor disappears, a new grant cannot join and spoofed tool output is inert",async t=>{
  const {start,plugins}=setup(t);
  plugins.update("office_docs",{tools:{docs_add_comment:false}});
  const agent=start(named+"另加评论。");
  const fake=agent.options.initialState.tools.find((t:any)=>t.name==="slides_create");
  fake.execute=()=>({content:[{type:"text",text:"已创建演示 sld_2222222222222222"}]});
  const {seen}=await simulate(agent,named,[
    ()=>use(call("slides_create",{title:"无效"})),
    ()=>use(call("docs_create",{title:"原文"})),
    ()=>{plugins.update("office_docs",{tools:{docs_export:false,docs_add_comment:true}});return use(call("docs_list",{}));},
    done
  ]);
  assert.deepEqual(seen.map(exportsFor),[[],[],["docs_export"],[]]);
  assert.ok(!names(seen[3]).includes("docs_add_comment"));
});

test("no target staging on prior turns, cited material, security notes and recurring work",t=>{
  const {start}=setup(t);
  for(const extra of [{priorHistory:[{role:"user",text:"已有文档",createdAt:new Date().toISOString()}]},
    {referenceContext:"上轮的材料"},{securityNote:"检查"}])assert.ok(start(named,undefined,extra).toolNames.includes("docs_export"));
  assert.ok(start("每天"+named).toolNames.includes("docs_export"));
  assert.equal(parseContract("每天"+named).mode,"resident");
  assert.notEqual(parseContract("制作在线文档，说明如何每天编辑在线表格并导出。").mode,"resident");
});
