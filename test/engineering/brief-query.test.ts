import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import express from "express";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {buildUserApp} from "../../server/user-app.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {executeTool} from "../../server/gateway.js";
import {appendProfileEntry} from "../../server/memory.js";
import {listMemoryItems} from "../../server/memory-rsi.js";
import {inspectUserResume,resumeFilePath,resumeMetaPath} from "../../server/resume.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {instructionLimits,workbenchScope} from "../../server/workbench/scope.js";

const ending="不要建监控，不要写文件，直接回复一份 Markdown。";
const weather="我住杭州，请查杭州未来 5 天的天气并安排快走，逐日说明。不要查其他网站。"+ending;
const crypto="帮我查 ETH 最新行情和 24 小时变化，并说明我的风险承受边界。"+ending;
const papers="请用 PubMed 检索睡眠研究，只依据工具返回的题录信息，不要查网页。"+ending;
const archive="只读我的简历档案，做一次简历诊断。工作区根目录的 test-resume.txt 也能读取。不要搜索岗位。"+ending;
const cv="候选人：模拟员工\n五年项目经验，技能 Python 和 TypeScript，意向岗位：软件工程师。";
function fixture(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-brief-"));
  const store=new Store(dir),runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  t.after(()=>{closeOfficeDb(store);runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  for(const plugin of runtime.plugins.all())if(!plugin.locked)runtime.plugins.update(plugin.id,{enabled:true});
  const root=store.defaultFilesDir();
  fs.mkdirSync(root,{recursive:true});
  const turn=(message:string,session="default")=>{
    const state=(runtime as any).getChatAgent(session,message,"",undefined,{workspaceDir:root}).options.initialState;
    const call=async(name:string,args:object={})=>{
      const tool=state.tools.find((v:any)=>v.name===name);
      assert.ok(tool,name);return tool.execute("fixture",args);
    };
    return {names:state.tools.map((v:any)=>v.name).sort(),prompt:state.systemPrompt as string,call};
  };
  const flags=()=>[fs.existsSync(resumeFilePath(store)),fs.existsSync(resumeMetaPath(store)),
    !!store.config.plugins?.jobs_feed?.config?.resumeSummary,listMemoryItems(store,{dimension:"goals"}).length];
  return {store,runtime,root,turn,flags};
}

test("single-source reports keep the exact query, and no automatic access to neighboring plugins",()=>{
  const tool=(s:string)=>instructionLimits(s).source?.tools;
  assert.deepEqual(tool(papers),["pubmed_search"]);
  assert.deepEqual(tool(papers.replace("PubMed","OpenReview")),["openreview_papers"]);
  assert.deepEqual(tool(weather),["weather_forecast"]);
  assert.deepEqual(tool(crypto),["crypto_quote"]);
  assert.deepEqual(tool("用最新 EUR/CNY 参考汇率帮我换算手头预算，不要建监控。只回复一份 Markdown。"),["fx_rates"]);
  assert.deepEqual(tool("请做一次只读量化参考，600000 的现价、指标和止损。"+ending),["ashare_quote","ashare_quant_analyze"]);
  assert.deepEqual(tool("请用 A 股核心龙头池进行量化扫描，给我现价和止损等只读行情。"+ending),
    ["ashare_screen","ashare_quote","ashare_quant_analyze"]);
  assert.deepEqual(tool(archive),["resume_status","read_file"]);
});
test("quotations, extra data sources, requests for later work, incomplete file names and mixed delivery stay outside brief queries",()=>{
  for(const work of ["明早 9 点提醒我","并查我的持仓","再核对钱包余额","再帮我发消息","帮我建个一次性任务","另给一份表格",
      "请把价格保存成 CSV","搜搜微博","查美股走势","我只是在举例","写进 daily.md"]){
    for(const text of [crypto+work+"。",work+"。"+crypto])assert.equal(instructionLimits(text).source?.brief,undefined,text);
  }
  for(const q of ["示例："+papers,"“"+papers+"”","请比较研究。\n> "+papers,"请不要只用 PubMed。"+papers,
    papers+"再用 arXiv 检索同题文献。",papers+"请同时查期刊网站。",papers+"再读附件里的清单。",papers+"每周更新一次。",
    papers+"导出为 Word。",weather+"并计算公交时间。",weather+"改为每天执行。",weather+"请读本地文件。",
    archive.replace("test-resume","../test-resume"),archive.replace("test-resume","test-resume.txt 和 another-resume"),
    crypto+"也请查人民币汇率。",crypto+"交易记录在工作区。",crypto+"另外发到飞书。",
    "请查最新 USD/CNY 汇率，查询银行实时牌价并对比参考汇率。"+ending])
    assert.equal(instructionLimits(q).source?.brief,undefined,q);
});
test("a single conversation can reopen scheduling, while bound roles cannot acquire foreign lookups or personal reads",async t=>{
  const {turn,runtime,store,root}=fixture(t);
  const later="请每周创建定时任务，持续关注新文献。";
  const before=turn(later).names;
  assert.ok(before.includes("schedule_task"));
  const current=turn(papers);
  assert.deepEqual(current.names,["pubmed_search"]);
  assert.doesNotMatch(current.prompt,/resume_save|create_monitor|write_file|sheets_create/);
  assert.deepEqual(turn(later).names,before);
  const service=new WorkbenchService(store);
  const roles=service.catalog().scenarios;
  const unrelated=roles.find(r=>!r.pluginIds.includes("scholar_feeds"))!;
  const assigned=roles.find(r=>r.pluginIds.includes("scholar_feeds"))!;
  const match=service.create({scenarioId:assigned.id});
  assert.deepEqual(turn(papers,match.chatSessionId!).names,["pubmed_search"]);
  assert.deepEqual(turn(papers,service.create({scenarioId:unrelated.id}).chatSessionId!).names,[]);
  const financial=roles.find(r=>r.pluginIds.includes("finance_fx"))!;
  assert.deepEqual(turn(crypto,service.create({scenarioId:financial.id}).chatSessionId!).names,["crypto_quote"]);
  const grant=workbenchScope(assigned,runtime.plugins,undefined,papers).tools;
  for(const tool of ["web_fetch","write_file","resume_save","openreview_papers"]){
    const result=await executeTool(store,{workspaceDir:root,allowedTools:grant},tool,{});
    assert.ok(result.isError,tool);
  }
  runtime.plugins.update("scholar_feeds",{enabled:false});
  assert.deepEqual(turn(papers).names,[]);
  assert.ok((await current.call("pubmed_search",{query:"fixture"})).isError);
});
test("personal context is bounded, revocable and omitted on request",async t=>{
  const {turn,runtime,store}=fixture(t);
  appendProfileEntry(store,"identity","无关身份信息 97531");
  appendProfileEntry(store,"boundaries","风险承受能力低，限制单笔回撤。");
  appendProfileEntry(store,"goals","每周户外快走。");
  const market=turn(crypto),forecast=turn(weather);
  assert.deepEqual(market.names,["crypto_quote","read_profile","recall_memory"]);
  assert.deepEqual(forecast.names,["read_profile","weather_forecast"]);
  assert.doesNotMatch(market.prompt,/97531|每周户外快走|单笔回撤/);
  const body=(await market.call("read_profile")).content[0].text;
  assert.match(body,/单笔回撤/);assert.doesNotMatch(body,/97531|户外/);
  const w=(await forecast.call("read_profile")).content[0].text;
  assert.match(w,/户外/);assert.doesNotMatch(w,/97531|单笔/);
  assert.deepEqual(turn(crypto+"请不要查我的记忆。").names,["crypto_quote"]);
  runtime.plugins.update("finance_fx",{enabled:false});
  assert.deepEqual(turn(crypto).names,[]);
  assert.ok((await market.call("read_profile")).isError);
  assert.ok((await market.call("recall_memory",{query:"风险"})).isError);
});
test("stored resume checks cannot substitute another workspace candidate or write a resume while missing",async t=>{
  const {turn,root,store,flags}=fixture(t);
  fs.writeFileSync(path.join(root,"unrelated-resume.txt"),cv+"OLD");
  const x=turn(archive);
  assert.deepEqual(x.names,["read_file","resume_status"]);
  const missing=await x.call("resume_status");
  assert.match(missing.content[0].text,/未找到/);
  const read=(p:string)=>x.call("read_file",{path:p});
  assert.ok((await read("unrelated-resume.txt")).isError);
  assert.ok((await read("../test-resume.txt")).isError);
  fs.writeFileSync(path.join(root,"test-resume.txt"),cv);
  assert.match((await read("test-resume.txt")).content[0].text,/TypeScript/);
  assert.deepEqual(flags(),[false,false,false,0]);
  assert.ok(inspectUserResume(store).ready);
  const context={workspaceDir:root,allowedTools:["resume_status","resume_save"]};
  assert.ok(!(await executeTool(store,context,"resume_status",{})).isError);
  assert.deepEqual(flags(),[false,false,false,0]);
  assert.ok(!(await executeTool(store,context,"resume_save",{resumeText:cv})).isError);
  assert.deepEqual(flags(),[true,true,true,1]);
  const profile=(await x.call("resume_status")).content[0].text;
  assert.match(profile,/工作年限/);assert.match(profile,/学历/);
  assert.deepEqual(flags(),[true,true,true,1]);
});
for(const choice of [false,true,undefined])test("resume upload respects saveAsResume="+choice,async t=>{
  const {store,runtime,flags,root}=fixture(t);
  const app=express();app.use(express.json());app.use(buildUserApp(store,runtime));
  const server=http.createServer(app);
  await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok));
  try{
    const addr=server.address();
    assert.ok(addr&&typeof addr==="object");
    const response=await fetch("http://127.0.0.1:"+addr.port+"/api/workspaces/upload",{method:"POST",
      headers:{"content-type":"application/json"},body:JSON.stringify({saveAsResume:choice,filename:"synthetic-resume.txt",
        base64:Buffer.from(cv).toString("base64")})});
    assert.equal(response.status,200);
    assert.equal((await response.json()).resumeParsed,choice!==false);
    assert.equal(fs.readFileSync(path.join(root,"synthetic-resume.txt"),"utf8"),cv);
    assert.deepEqual(flags(),choice===false?[false,false,false,0]:[true,true,true,1]);
  }finally{server.closeAllConnections();server.close();}
});
