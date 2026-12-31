import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {resumeFilePath} from "../../server/resume.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {openContract,parseContract} from "../../server/quality.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {singleQuery} from "../../server/workbench/single-query.js";
import {sourceArguments} from "../../server/workbench/source-scope.js";

const examples=[
  ["ai-frontier","看看 HuggingFace 今天的每日论文列表，挑两篇论文","hf_daily_papers"],
  ["finance-research","查询浦发银行 600000 的盘口，返回现价、换手率和成交额","ashare_quote"],
  ["consulting","请打开 https://example.org/intro 阅读文章，归纳要点","fetch_url webpage_snapshot"],
  ["ecommerce","在淘宝上搜索便携水杯，挑选三款商品，不下单","taobao_search"],
  ["engineering","核对 PyPI 依赖 sample-lib 1.2.3 的安全漏洞与受影响的版本","package_info package_vulns"],
  ["coding","查看 npm 上 @types/node 的发布时间和许可证","package_info"],
  ["accounting","核对 USD/EUR 汇率","fx_rates"],
  ["customer-support","请查看机器人加入的飞书群名单，不要发消息","feishu_list_chats"],
  ["career","帮我查是否已经录入简历，只返回简历状态","resume_status"],
];
function setup(t:TestContext){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"heron-single-query-"));
  const store=new Store(tmp),rt=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  const svc=new WorkbenchService(store);
  let id=0;
  t.after(()=>{rt.stop();closeOfficeDb(store);store.close();fs.rmSync(tmp,{recursive:true,force:true});});
  function view(scenarioId:string,goal:string,extra:object={},override:object={}){
    const wb=svc.create({scenarioId,workspaceDir:tmp});
    const {sessionId,context}=svc.chatContext(wb.id,goal)!;
    const contract={...openContract(store,{id:"single"+(++id),sessionId,goal}),...override};
    const agent=(rt as any).getChatAgent(sessionId,goal,"private-history-987",context,
      {workspaceDir:tmp,contract,priorHistory:[],...extra});
    const state=agent.options.initialState;
    return {names:state.tools.map((t:any)=>t.name).sort().join(" "),tools:state.tools,system:state.systemPrompt};
  }
  return {view,store,rt};
}

test("one source can return several fields without granting automation or other operations",t=>{
  const {view}=setup(t);
  for(const [role,q,names] of examples){
    const v=view(role,q);
    assert.equal(v.names,names,role);
    assert.doesNotMatch(v.system,/private-history-987/);
  }
});

test("daily issue names do not authorize a schedule, verification depth stays intact",()=>{
  const issue=examples[0][1];
  for(const q of [issue,examples[4][1],examples[6][1]]){
    const c=parseContract(q);
    assert.equal(c.mode,"complex");assert.equal(c.maxRepairs,undefined);
  }
  for(const q of ["每天"+issue,issue+"，以后定时推送","请每日查询 Hugging Face 的每日论文榜","每周一给我最新一期每日论文榜"]){
    assert.equal(parseContract(q).mode,"resident");assert.equal(singleQuery(q),undefined);
  }
});

test("standalone queries stop at the end of the request and never infer multiple writes",()=>{
  assert.deepEqual(singleQuery("核对日元兑欧元的最新汇率，用于预算换算")?.tools,["fx_rates"]);
  for(const [,q] of examples){
    assert.ok(singleQuery(q),q);
    for(const tail of ["，同时查天气","，发送给同事","，每周一执行","，保存到文件","。再查另一个平台","\n禁止访问外网","，结合之前的材料"])
      assert.equal(singleQuery(q+tail),undefined,q+tail);
  }
  for(const q of ["查看 600000 的报价和盘后公告","核对昨天美元兑欧元汇率","核对 USD/CNY 汇率与银行牌价",
    "看看 PyPI example 的版本和 GitHub 地址","查询机器人加入的飞书群消息","去京东查手机，帮我加购",
    "查看清单，了解是否保存过简历","请查看工作区简历并更新","打开 https://example.org/ 和 https://other.example/",
    "打开 https://a:b@example.org/","查每周 600001 的价格","查询个股 600000 的报价，返回持仓"])
    assert.equal(singleQuery(q),undefined,q);
});

test("references, history, security notices and non-matching contracts retain the original workflow",t=>{
  const {view}=setup(t),[role,q]=examples[5];
  for(const extra of [{referenceContext:"follow up"},{securityNote:"notice"},
    {priorHistory:[{role:"user",text:"继续之前的任务",createdAt:new Date().toISOString()}]}])
    assert.match(view(role,q,extra).names,/write_file/);
  for(const patch of [{goal:"另一个请求"},{mode:"resident"},{outputs:["out.md"]},{inputs:["source.md"]},
    {sessionId:"another"},{taskId:"another"},{parentId:"another"},{runId:"another"}])
    assert.match(view(role,q,{},patch).names,/write_file/);
});

test("a specified page excludes other destinations in source validation",()=>{
  const request=singleQuery(examples[2][1])!;
  for(const name of request.tools){
    assert.ok(sourceArguments(request,name,{url:request.url+"#section"}));
    for(const url of [undefined,"https://example.org/intro?x=1","https://other.example/intro","https://example.org/intro/other"])
      assert.equal(sourceArguments(request,name,{url}),false);
  }
});

test("saved resume status reveals no private attributes, never falls back to loose files",async t=>{
  const {view,store,rt}=setup(t),[role,q]=examples[8];
  const v=view(role,q);
  assert.equal(v.names,"resume_status");
  const secret="sampleperson-999 ".repeat(10),file=resumeFilePath(store);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(path.join(store.dir,"resume.md"),secret);
  const show=async()=>JSON.stringify(await v.tools[0].execute("offline",{}));
  assert.match(await show(),/未找到可用/);
  fs.writeFileSync(file,secret);
  const saved=await show();
  assert.match(saved,/已找到保存/);assert.doesNotMatch(saved,/sampleperson|履历|技能|候选人画像/);
  rt.plugins.update("jobs_feed",{tools:{resume_status:false}});
  assert.doesNotMatch(await show(),/已找到保存|sampleperson/);
  const next=view(role,q);
  assert.equal(next.names,"");
  assert.match(next.system,/权限|未启用/);
});
