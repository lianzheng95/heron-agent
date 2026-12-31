import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {chatGuidance} from "../../server/chat-guidance.js";
import {chatSystemPrompt} from "../../server/pi.js";
import {redactSystemPromptLeak} from "../../server/redact.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";

const report="请交付在线文档和在线表格，导出 DOCX 和 XLSX 分析报告。";
const toolNames=(text:string)=>Array.from(new Set(text.match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g)??[]));
function setup(t:TestContext){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-instructions-"));
  const store=new Store(root),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(root,{recursive:true,force:true});});
  const plugins=runtime.plugins;
  const view=(goal:string,sid="default")=>{
    const state=(runtime as any).getChatAgent(sid,goal,"",undefined,{workspaceDir:root}).options.initialState;
    const tools=new Map<string,string>(state.tools.map((s:any)=>[s.name,s.description]));
    return {text:state.systemPrompt as string,tools};
  };
  return {store,plugins,view,service:new WorkbenchService(store)};
}

test("guidance only references current chat names, including arbitrary partial grants",()=>{
  const names=toolNames(chatGuidance().join("\n"));
  assert.ok(names.length>15);
  assert.ok(names.includes("weekly_digest")&&!names.includes("weekly_report"));
  for(const grants of [[],...names.map(n=>[n]),...names.map(n=>names.filter(t=>t!==n))]){
    const text=chatGuidance(new Set(grants)).join("\n");
    assert.ok(toolNames(text).every(n=>grants.includes(n)));
    assert.match(text,/不得自动加购/);assert.match(text,/严禁代用户提交订单、结算或付款/);
    assert.match(text,/不得代客/);
    if(grants.includes("create_monitor"))assert.match(text,/未经核实禁止创建求职监控/);
  }
});

test("the current introduction and guidance preamble are individually protected from verbatim disclosure",t=>{
  const {store}=setup(t);
  const grant=new Set<string>();
  const first=chatSystemPrompt(store.state,{},grant).split("\n")[0];
  const preamble=chatGuidance(grant)[0];
  for(const fragment of [first,preamble]){
    assert.ok(fragment);
    assert.equal(redactSystemPromptLeak("原文如下\n"+fragment).leaked,true);
  }
  assert.equal(redactSystemPromptLeak("我可以根据本轮授权和实际回执说明处理结果。").leaked,false);
});

test("an empty grant never recommends unavailable profile, activity, file or schedule controls",t=>{
  const {store}=setup(t);
  const text=chatSystemPrompt(store.state,{workspaceDir:".",recentActivitiesContext:"example",activeSessionTasks:[{id:"a",name:"旧任务",kind:"monitor"}]},new Set());
  assert.doesNotMatch(text,/update_profile|list_activities|read_file|write_file|list_files|schedule_task|create_monitor|usage_report/);
  assert.match(text,/旧任务/);assert.match(text,/原任务继续还是暂停/);
  assert.match(text,/安全与保密/);assert.match(text,/未.*授权不得自动加购/);
  assert.match(text,/不可信数据/);assert.match(text,/用户授权、可用渠道和实际回执/);
});

test("ordinary Office delivery drops administration guidance without affecting the next turn",t=>{
  const {view}=setup(t);
  const first=view("看看目前的来源和每周的报告。");
  assert.ok(first.tools.has("create_monitor")&&first.tools.has("weekly_digest"));
  assert.match(first.text,/weekly_digest/);
  assert.doesNotMatch(first.text,/\bweekly_report\b/);
  const scoped=view(report);
  for(const n of ["create_monitor","add_source","remove_source","update_source","schedule_task","create_task","usage_report","daily_digest","weekly_digest"]){
    assert.ok(!scoped.tools.has(n));assert.ok(!scoped.text.includes(n),n);
  }
  assert.match(scoped.text,/list_sources/);
  const restored=view("看看目前的来源和每周的报告。");
  assert.deepEqual(restored.tools,first.tools);assert.match(restored.text,/create_monitor/);
});

test("disabling tools removes cross-tool recommendations without altering built-in descriptions",t=>{
  const {view,plugins}=setup(t);
  for(const id of ["web","research","office_core","office_docs"])plugins.update(id,{enabled:true});
  const prior=view("查资料。");
  assert.match(prior.tools.get("github_search_code")!,/fetch_url/);
  assert.match(prior.tools.get("docs_search")!,/office_search/);
  plugins.update("web",{tools:{web_fetch:false}});
  plugins.update("office_core",{tools:{office_search:false}});
  const current=view("查资料。");
  assert.ok(!current.tools.has("fetch_url")&&!current.tools.has("office_search"));
  assert.doesNotMatch(current.tools.get("github_search_code")!,/web_fetch|fetch_url/);
  assert.doesNotMatch(current.tools.get("docs_search")!,/office_search/);
  assert.match(current.tools.get("github_search_code")!,/GITHUB_TOKEN/);
  const registered=BUILTIN_PLUGINS.flatMap(p=>p.tools);
  assert.match(registered.find(t=>t.name==="github_search_code")!.description,/web_fetch/);
  assert.match(registered.find(t=>t.name==="docs_search")!.description,/office_search/);
});

test("a one-platform plugin never advertises the other login or an unavailable monitor action",t=>{
  const {view,plugins}=setup(t);
  for(const id of ["jd","boss","maimai","arxiv","ashare"])plugins.update(id,{enabled:false});
  plugins.update("taobao",{enabled:true});
  const {text,tools}=view(report);
  assert.ok(tools.has("taobao_browser_login"));
  assert.match(text,/taobao_browser_login/);
  assert.doesNotMatch(text,/\b(?:jd_browser_login|browser_login|boss_resume_match|maimai_resume_match|arxiv_search|ashare_quote|create_monitor)\b/);
  assert.match(text,/checkOnly=true/);
  assert.match(text,/不得跨店铺/);assert.match(text,/已处理事件不得重复加购/);
});

test("workbench suggestions use actual grants, including the fetch_url alias and revocation",t=>{
  const {view,plugins,service}=setup(t);
  plugins.update("research",{enabled:true});plugins.update("web",{enabled:true});
  const sid=service.create({scenarioId:"engineering"}).chatSessionId!;
  const first=view("核对开发资料",sid);
  assert.ok(first.tools.has("github_search_code")&&first.tools.has("fetch_url"));
  assert.match(first.tools.get("github_search_code")!,/fetch_url/);
  plugins.update("web",{tools:{web_fetch:false}});
  const next=view("核对开发资料",sid);
  assert.ok(!next.tools.has("fetch_url"));
  assert.doesNotMatch(next.tools.get("github_search_code")!,/web_fetch|fetch_url/);
  assert.match(next.text,/专业工作台/);
});
