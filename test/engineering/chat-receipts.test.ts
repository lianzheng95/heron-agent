import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {appendEvidence,digest,evidence,openContract} from "../../server/quality.js";
import {recordNativeRead,confirmedChanges} from "../../server/chat-receipts.js";
import {review,snapshotCandidate} from "../../server/verifier.js";
import {summarizeActivityDiffRollup} from "../../server/digest.js";
import {buildWeeklyReport} from "../../server/weekly.js";
import {templateById} from "../../server/templates.js";
import {inlineDraftOnly} from "../../server/workbench/control-limits.js";
import {skillsMentioned} from "../../server/resume.js";
import type {ActivityEntry} from "../../server/activity-journal.js";
import type {AgentTool} from "../../server/harness.js";

function setup(t:TestContext,goal:string){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-result-"));
  const store=new Store(root);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  runtime.wake=()=>{};
  t.after(()=>{runtime.stop();store.close();fs.rmSync(root,{recursive:true,force:true})});
  const sid=store.createChatSession().id;
  const c=openContract(store,{id:"msg_check",goal,sessionId:sid});
  const tools=()=>(runtime as any).getChatAgent(sid,goal,"","",{contract:c,workspaceDir:root}).options.initialState.tools as AgentTool[];
  const invoke=async(name:string,args={})=>{
    const tool=tools().find(t=>t.name===name);
    assert.ok(tool,name);
    return await tool.execute(name+"-call",args);
  };
  return {runtime,store,c,root,invoke,tools};
}

test("source and monitor inventories are available on demand, never a prompt-wide receipt", async t => {
  const { store, runtime, c, root, invoke } = setup(t,"已登记哪些 RSS 信息源？");
  const feed = store.addSource({type:"rss",name:"FEED-INVENTORY-764",config:{url:"https://example.org/sample"}});
  store.addMonitor({
    name:"WATCH-INVENTORY-783",intent:"汇总公开动态",sourceIds:[feed.id],
    volume:{mode:"immediate",minIntervalMinutes:10,topK:1,maxTasksPerDay:2},
  });
  const agent = (goal:string) => (runtime as any).getChatAgent(c.sessionId,goal,"","",{workspaceDir:root});
  for (const text of ["推荐一本书。","查看已登记的信息源。","哪些监控已启用？"]) {
    const {systemPrompt} = agent(text).options.initialState;
    assert.doesNotMatch(systemPrompt,/FEED-INVENTORY|WATCH-INVENTORY|当前系统状态概览/);
  }
  const listing = JSON.stringify(await invoke("list_sources"));
  assert.match(listing,/FEED-INVENTORY.*对应插件已启用.*不代表监控状态.*抓取健康状态.*无单独启用字段/);
  assert.doesNotMatch(listing,/WATCH-INVENTORY/);
  assert.match(JSON.stringify(await invoke("list_monitors")), /WATCH-INVENTORY/);
  assert.ok(agent("哪些监控已启用？").modelTools.some((t:AgentTool) => t.name === "list_monitors"));
});

test("inline drafts cannot persist personal data or delegate writes, even via discovery",t=>{
  const {tools,runtime}=setup(t,"先核对接入状态，只生成话术草稿，不联系任何人、不投递。");
  const offered=tools().map(tool=>tool.name);
  for(const name of ["resume_save","write_file","create_task","create_monitor","schedule_task","remember","update_profile"])
    assert.ok(!offered.includes(name),name);
  for(const p of runtime.plugins.all())for(const tool of p.tools)
    if(tool.risk!=="read")assert.ok(!offered.includes(tool.name),tool.name);
  assert.ok(offered.includes("resume_status"));
  assert.ok(inlineDraftOnly("请只起草一份会议纪要草稿，不保存。"));
  for(const text of ["只生成草稿，保存到 draft.md","请在在线文档里只写草稿","引用原文“只生成话术草稿”。请另存。","示例：只写草稿。"])
    assert.ok(!inlineDraftOnly(text),text);
});

test("an explicit no-save instruction also excludes the profile and generic file writer",t=>{
  const {tools}=setup(t,"查看岗位要求，不保存简历。");
  const names=tools().map(tool=>tool.name);
  for(const name of ["resume_save","write_file","remember","update_profile"])assert.ok(!names.includes(name),name);
});

test("storefront sources default to observation even without an explicit ban",t=>{
  const {runtime}=setup(t,"检查设置");
  const tpl=templateById("shop-lychee-icewine")!;
  assert.ok(tpl.sources?.every(s=>s.config.autoAddToCart===false));
  assert.ok(!tpl.tools?.some(tool=>tool.endsWith("_rush_cart")));
  for(const id of ["taobao","jd"]){
    const field=runtime.plugins.get(id)!.source!.sourceFields.find(f=>f.key==="autoAddToCart")!;
    assert.equal(field.default,false);
  }
});

test("native reads reach independent verification exactly once without recording profiles",async t=>{
  const {store,c,root,invoke}=setup(t,"核对已记录的工作足迹和本周活动，说明本地来源范围。");
  for(const name of ["daily_digest","weekly_digest","usage_report","list_connectors"])await invoke(name);
  recordNativeRead(store,c,"read_profile","x","PRIVATE",false);
  const x=snapshotCandidate(store,c,root,"本周暂无活动。");
  assert.deepEqual(x.receipts.map(r=>r.tool),["daily_digest","weekly_digest","usage_report","list_connectors"]);
  assert.ok(x.receipts.every(r=>r.status==="ok"&&r.observedAt&&r.excerpt));
  let seen="";
  await review(store,x,{provider:"deepseek",model:"deepseek-flash"},{inputTokens:0,outputTokens:0,costUsd:0},3000,
    async(_store,_system,input)=>{seen=JSON.stringify(input);return "{}"},()=>false);
  assert.match(confirmedChanges(store,c,root),/条工作足迹.*跳过/);
  assert.match(seen,/daily_digest/);assert.match(seen,/weekly_digest/);
  assert.doesNotMatch(seen,/PRIVATE/);
});

test("native receipts bound and redact evidence including failed queries",t=>{
  const {store,c}=setup(t,"请核对结果");
  recordNativeRead(store,c,"get_task","id","https://example.org/feed?sig=PRIVATE 密码：PRIVATE。"+"甲".repeat(20000),true);
  const row=evidence(store,c).find(e=>e.kind==="operation")!.payload;
  assert.ok(row.redacted&&row.clipped&&row.status==="error");
  assert.equal(row.excerpt.length,12000);
  assert.doesNotMatch(row.excerpt,/PRIVATE/);
});

test("a newly bound source supersedes the earlier listing, with no URL or credential in the proof",async t=>{
  const {store,c,root,invoke}=setup(t,"为公开 RSS 来源创建常驻监控，只在本地保存。");
  await invoke("list_sources");
  const result=await invoke("create_monitor",{name:"产品更新",intent:"有新版本时记录标题",source:{type:"rss",name:"版本来源",url:"https://example.org/feed?sig=PRIVATE"}});
  assert.ok(!result.isError,result.content[0].text);
  const action=evidence(store,c).find(e=>e.payload.tool==="create_monitor")!.payload;
  assert.equal(action.boundSources.length,1);
  assert.equal(action.boundSources[0].exists,true);
  assert.equal(action.boundSources[0].id,action.sourceIds[0]);
  assert.doesNotMatch(JSON.stringify(action),/PRIVATE/);
  assert.match(confirmedChanges(store,c,root),/已启用/);
  store.updateMonitor(action.id,{enabled:false});
  assert.match(confirmedChanges(store,c,root),/已暂停/);
  assert.equal(confirmedChanges(store,{...c,revision:2},root),"");
  assert.equal(confirmedChanges(store,{...c,sessionId:store.createChatSession().id},root),"");
});

test("an interrupted real chat reports the persisted monitor without asserting a delivered alert",async t=>{
  const {runtime:r,store,c}=setup(t,"监控公开订阅");
  const feed=store.addSource({type:"rss",name:"产品新闻",config:{url:"https://example.org/feed"}});
  store.updateSettings({demoMode:false,paused:false});
  store.hasApiKey=()=>true;
  store.hasApiKeyForConnection=()=>true;
  const rt=r as any,agentFor=rt.getChatAgent.bind(rt);
  rt.ensureFreshActivities=async()=>{};
  rt.maybeAskProfileQuestion=async()=>{};
  rt.getChatAgent=(...args:any[])=>{
    const agent=agentFor(...args);
    agent.prompt=async()=>{
      const create=agent.options.initialState.tools.find((t:AgentTool)=>t.name==="create_monitor");
      await create.execute("persist",{name:"版本提醒",intent:"关注公开版本动态",sourceIds:[feed.id],tools:["web_fetch"]});
      throw Error("模拟中断");
    };
    return agent;
  };
  const results:string[]=[];
  await r.chat("为产品新闻订阅创建常驻监控。",e=>{if(e.type==="error")results.push(String(e.message))},c.sessionId);
  assert.equal(store.listMonitors().filter(m=>m.enabled&&m.originChatSessionId===c.sessionId).length,1);
  assert.match(results.join(""),/已创建关注任务.*已启用.*避免重复创建/);
  assert.doesNotMatch(results.join(""),/已送达|已经通知/);
  assert.match(store.listChat(8,c.sessionId).at(-1)!.text,/已启用/);
});

test("only unchanged, committed workspace files are reported on failed verification",t=>{
  const {store,c,root}=setup(t,"汇总报告");
  for(const [name,staged] of [["ok.md",false],["new.md",true],["changed.md",false]] as const){
    fs.writeFileSync(path.join(root,name),name==="changed.md"?"changed":"original");
    appendEvidence(store,c,"operation",{tool:"write_file",path:name,status:"ok",hash:digest("original"),staged});
  }
  const text=confirmedChanges(store,c,root);
  assert.match(text,/ok\.md.*仍待核实/);assert.doesNotMatch(text,/changed|new/);
});

test("plugin access reports settings without values and keeps disabled tools inaccessible",t=>{
  const {runtime:r}=setup(t,"核对插件");
  r.plugins.update("weather",{enabled:false});
  assert.equal(r.plugins.accessFor("明天的天气")[0].status,"disabled");
  assert.ok(!r.plugins.isToolAvailable("weather_forecast"));
  r.plugins.update("maimai",{enabled:true});
  assert.equal(r.plugins.availability("maimai"),"limited");
  r.plugins.update("maimai",{config:{sessionCookie:"PRIVATE"}});
  assert.equal(r.plugins.availability("maimai"),"enabled");
  assert.doesNotMatch(JSON.stringify(r.plugins.accessFor("脉脉、天气")) ,/PRIVATE|sessionCookie/);
  assert.deepEqual(r.plugins.accessFor("请总结文本"),[]);
});

test("a platform reference rechecks current settings and drops ambiguous or unrelated history",t=>{
  const {runtime:r}=setup(t,"接入情况");
  const context="帮我在脉脉与 BOSS直聘求职";
  const ask="告诉我两家平台的接入状态";
  assert.deepEqual(r.plugins.accessFor(ask,context).map(p=>p.id).sort(),["boss","maimai"]);
  r.plugins.update("maimai",{enabled:false});
  assert.equal(r.plugins.accessFor(ask,context).find(p=>p.id==="maimai")?.status,"disabled");
  assert.deepEqual(r.plugins.accessFor("重新整理上轮文字",context),[]);
  assert.deepEqual(r.plugins.accessFor(ask,context+"。另查京东。"),[]);
  assert.deepEqual(r.plugins.accessFor(ask,""),[]);
});

test("a draft-only follow-up still delivers both platform snapshots into the current review",t=>{
  const q="请按前述要求继续，先告诉我两家平台的接入状态，只生成话术草稿，不联系任何人、不投递。";
  const {runtime,store,c,root}=setup(t,q);
  const user={id:"m",role:"user",sessionId:c.sessionId,text:"在脉脉和 BOSS直聘准备求职",createdAt:new Date().toISOString()};
  const agent=(runtime as any).getChatAgent(c.sessionId,q,"","",{contract:c,workspaceDir:root,priorHistory:[user]});
  const access=evidence(store,c).find(e=>e.payload.tool==="plugin_access")?.payload;
  assert.deepEqual(access?.entries.map((v:{id:string})=>v.id).sort(),["boss","maimai"]);
  assert.ok(!agent.options.initialState.tools.some((t:AgentTool)=>t.name==="write_file"));
});

test("overlap uses repo paths, latest working tree, and preserves other files and commits",()=>{
  const entry=(ref:string,n:number,at:number,kind:ActivityEntry["kind"]="workspace_fs"):ActivityEntry=>({
    id:ref+at,kind,targetRef:ref,title:"sample",source:"test",occurredAt:new Date(at).toISOString(),
    metadata:{linesAdded:n,linesDeleted:n===2?1:0,changedSections:["sub/inventory.ts"]},
  });
  const rows=[entry("git_wt:/one",9,1),entry("file:/one/sub/inventory.ts",2,2),entry("git_wt:/one",2,3),
    entry("file:/two/sub/inventory.ts",3,3),entry("sha",1,1,"git_commit")];
  assert.match(summarizeActivityDiffRollup(rows.reverse())!,/\+6 \/ -1 行.*Git 提交 1 次/);
});

test("partial weekly reports retain calendar slots but never summarize future days as inactive",t=>{
  const {store}=setup(t,"核对周报");
  const report=buildWeeklyReport(store,new Date(2026,11,31,14,0),0);
  assert.equal(report.end,"2026-12-31");assert.equal(report.daily.length,7);
  assert.match(report.markdown,/周四/);assert.doesNotMatch(report.markdown,/周五|周六|周日/);
});

test("resume skill matching ignores fixture descriptions but preserves real QA work",()=>{
  const skills=skillsMentioned("以下是用于测试的虚构简历，熟练掌握 SQL、Python 和 Power BI。");
  assert.ok(skills.includes("Power BI")&&!skills.includes("测试"));
  assert.ok(skillsMentioned("测试工程师，负责自动化测试").includes("测试"));
});
