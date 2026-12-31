import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {buildWorkbenchChatContext,buildWorkbenchInstruction,hasExplicitLayout} from "../../server/workbench/prompt.js";
import {scopedTags} from "../../server/workbench/scope.js";
import {registerWorkbenchRoutes} from "../../server/routes/workbench.js";

const limited="按紧急性筛选客户工单。只输出一份 Markdown（表格 + 简短说明）。";
const defaults=/第一段写 3 句话|先给结论|给出结论\/摘要|附上可选回复模板|最后给通过|提醒用户可以保存为产物/;
const layout=/遵守本次指定的结构/;
function setup(t:TestContext,custom?:string){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-wb-layout-"));
  const store=new Store(dir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  const svc=new WorkbenchService(store);
  const wb=svc.create({scenarioId:"customer-support",instructions:custom});
  const binding=svc.chatContext(wb.id)!;
  const chat=(q:string,id=binding.sessionId)=>(rt as any).getChatAgent(id,q,"",binding.context,
    {workspaceDir:store.defaultFilesDir()}).options.initialState;
  t.after(()=>{rt.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {store,rt,svc,wb,binding,chat};
}

test("explicit response layouts and total budgets are distinct from source mentions, examples and field length",()=>{
  for(const q of [limited,"请只输出译文。","只返回 JSON","输出一份 Markdown 巡检报告：结论、证据表和建议。",
    "答复不超过 800 字。","输出 Markdown，≤1200 字。","必须按以下字段返回结果。","严格按章节顺序输出",
    "Return only JSON","respond with CSV only","最终回复**只输出**《项目说明》","请只输出一张表。"])
    assert.ok(hasExplicitLayout(q),q);
  for(const q of ["","帮我总结客户邮件。","请读 Markdown 文档。","不要只输出一张表","不要输出 Markdown（表格）。",
    "以下是原话：只输出表格","示例：只返回 JSON","> 只输出报告\n请点评。","请翻译“只输出报告”。",
    "回复模板中每条建议不超过 20 字。","报告格式不限。只输出一份 Markdown",
    "~~~\n只输出正文\n~~~","\u0060\u0060\u0060txt\nReturn only JSON\n\u0060\u0060\u0060",
    "讨论 \u0060只输出表格\u0060 的含义","给出一份报告。标题限 20 字。","CSV 文件里有一句话"])
    assert.ok(!hasExplicitLayout(q),q);
});

test("a constrained turn drops competing layouts, keeps source and escalation checks and restores defaults next turn",t=>{
  const {chat,svc,wb}=setup(t);
  const a=chat("梳理最近的客户诉求"),b=chat(limited),c=chat("帮我写回复");
  assert.match(a.systemPrompt,defaults);
  assert.match(b.systemPrompt,layout);
  assert.doesNotMatch(b.systemPrompt,defaults);
  for(const text of ["区分催办、实际升级和处理建议","复核顺序和落选项","不承诺无法确认的政策",
    "不要编造","不能自行扩大权限","文件和回复中的每处归因"])assert.ok(b.systemPrompt.includes(text),text);
  assert.ok(b.systemPrompt.length<a.systemPrompt.length);
  assert.match(c.systemPrompt,defaults);
  assert.deepEqual(svc.get(wb.id)?.skillIds,wb.skillIds);
  const tools=(x:any)=>x.tools.map(({name,parameters}:any)=>({name,parameters}));
  const original=WorkbenchService.prototype.chatContext;
  t.mock.method(WorkbenchService.prototype,"chatContext",function(this:WorkbenchService,id:string){
    return original.call(this,id);
  });
  const sameRequest=chat(limited);
  assert.match(sameRequest.systemPrompt,defaults);
  assert.deepEqual(tools(sameRequest),tools(b));
  assert.deepEqual(tools(chat("帮我写回复")),tools(c));
});

test("custom workbench instructions, extra skills and the original task survive a strict manual run",t=>{
  const rule="出现账单争议必须注明需复核。";
  const {binding}=setup(t,rule);
  const custom={id:"custom-layout",name:"自定义规则",description:"custom",icon:"✉",prompt:"核对资料版本号。",custom:true};
  const base={...binding,skillIds:["email",custom.id,"review"],extraSkills:[custom]};
  const direct=buildWorkbenchInstruction({...base,prompt:limited});
  const context=buildWorkbenchChatContext({...base,constrained:true});
  assert.ok(context.includes(rule)&&context.includes(custom.prompt));
  assert.match(context,layout);assert.doesNotMatch(context,defaults);
  assert.doesNotMatch(context,/数据分析（|数据分析：/);
  assert.equal(direct,limited);
  assert.match(buildWorkbenchInstruction({...base,prompt:"请审阅"}),defaults);
});

test("a workbench worker takes format from the saved request, never a feed title or the previous event",async t=>{
  const {store,rt,wb,binding}=setup(t);
  rt.plugins.update("mail_archive",{enabled:true});
  const source=store.addSource({type:"email",name:"support",config:{}});
  const worker=async(intent:string,title:string,id:string)=>{
    const m=store.addMonitor({name:"support",intent,sourceIds:[source.id],tools:["mail_recent"],
      workspaceDir:store.defaultFilesDir(),originChatSessionId:binding.sessionId,
      provenanceTags:scopedTags(wb),output:{channel:"local",notify:"approval"}});
    const task=store.insertTask({monitorId:m.id,sourceId:source.id,sourceName:source.name,
      eventId:id,externalId:id,url:"",title})!;
    let payload:any;
    (rt as any).spawnWorker=async(w:any)=>{payload=w;return {status:"failed",error:"offline"};};
    await (rt as any).runWorker(task,"offline-"+id);
    assert.ok(payload);
    return payload;
  };
  const a=await worker("整理客户反馈",limited,"one");
  const b=await worker(limited,"普通反馈","two");
  const c=await worker("整理客户反馈","普通反馈","three");
  assert.match(a.systemPrompt,defaults);assert.match(c.systemPrompt,defaults);
  assert.doesNotMatch(a.systemPrompt,layout);
  assert.match(b.systemPrompt,layout);assert.doesNotMatch(b.systemPrompt,defaults);
  assert.deepEqual(b.allowedTools,a.allowedTools);
  assert.deepEqual(b.toolSpecs,a.toolSpecs);
});

test("manual route separates the user task from role defaults, checks the saved run and applies the selected skills to workers",async t=>{
  const {store,rt,svc,wb}=setup(t,"按客户原话核实，严禁杜撰。");
  const routes=new Map<string,Function>();
  const app={get(){},post:(p:string,h:Function)=>routes.set(p,h),patch(){},put(){},delete(){}};
  (rt as any).wake=()=>{};
  registerWorkbenchRoutes(app as any,{store,runtime:rt,fail:()=>assert.fail("unexpected refusal")});
  const create=(prompt:string)=>{
    let body:any;
    const res={status:(n:number)=>{assert.equal(n,201);return res;},json:(v:any)=>{body=v;}};
    routes.get("/api/workbench/:id/runs")!({params:{id:wb.id},body:{prompt,skillIds:["review"]}},res);
    assert.ok(body?.ok);
    return store.getTask(body.task.id)!;
  };
  const prompt="只输出一份 Markdown（表格和说明）。不要写文件、不要创建任务或监控。";
  const task=create(prompt);
  assert.equal(task.instruction,prompt);
  assert.ok(task.provenanceTags?.includes("workbench:request"));
  const current=svc.forTask(task)!;
  assert.match(current.context,/按客户原话核实/);
  assert.match(current.context,/复核顺序和落选项/);
  assert.doesNotMatch(current.context,/商务沟通|长文档写作/);
  let payload:any;
  (rt as any).spawnWorker=async(w:any)=>{payload=w;return {status:"failed",error:"offline"};};
  await (rt as any).runWorker(task,"local");
  assert.ok(payload.userMessage.includes(prompt));
  assert.match(payload.systemPrompt,layout);
  assert.match(payload.systemPrompt,/按客户原话核实/);
  assert.equal(payload.systemPrompt.split("复核顺序和落选项").length,2);
  assert.doesNotMatch(payload.systemPrompt,defaults);
  assert.ok(!payload.allowedTools.includes("write_file"));
  assert.throws(()=>svc.forTask({...task,instruction:"其他任务"}),/不匹配/);
  assert.throws(()=>svc.forTask({...task,id:"stale"}),/不匹配/);
  const old=create("帮我分析工单");
  assert.ok(old.instruction!.includes("工作台要求："));
  assert.ok(!old.provenanceTags?.includes("workbench:request"));
  assert.equal(svc.forTask(old)?.manualRules,undefined);
  const save="只输出一份 Markdown（结论和建议）。写入工作区 replies.md。";
  const allowed=create(save);
  await (rt as any).runWorker(allowed,"before");
  assert.ok(payload.allowedTools.includes("write_file"));
  svc.update(wb.id,{instructions:"限只读，不要写文件。"});
  await (rt as any).runWorker(allowed,"after");
  assert.ok(!payload.allowedTools.includes("write_file"));
  assert.ok(!payload.toolSpecs.some((s:any)=>s.name==="write_file"));
});
