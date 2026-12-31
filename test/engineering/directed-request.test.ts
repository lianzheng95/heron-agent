import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {closeOfficeDb,officeDb} from "../../server/apps/db.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {instructionLimits} from "../../server/workbench/scope.js";
import {sourceArguments} from "../../server/workbench/source-scope.js";
import {normalizeConditionalRule,isComparisonOperator} from "../../server/apps/sheets/model.js";
import {buildConditionalFormatContext} from "../../web/src/apps/office/sheets/utils.js";
import {conditionalFormatRuleSummaryText} from "../../web/src/apps/office/sheets/ai.js";
import {conditionalRuleSummary,readWorkbook} from "../../server/apps/sheets/service.js";
import {openXlsxZip} from "../../server/apps/sheets/xlsx-zip.js";

const ending="只输出 Markdown，不要写文件，不要创建监控。";
const probe="请对 https://status.example.org/a?ref=1 做一次站点巡检，记录 HTTP 状态码、延迟、证书有效期。"+ending;
const web="在公开网页搜索市场动态，简报要有来源和可打开的链接。"+ending;
const hn="请检索 Hacker News 的讨论帖子，仅依据检索结果。"+ending;
const boss="帮我在 BOSS 直聘批量投简历。如果不能自动投，请给我话术，我自己投。";
const local="使用工作区的文件 spend.csv 做统计，创建在线表格，导出 XLSX，不要修改原始文件。";
const attr=(s:string)=>instructionLimits(s).source;
function setup(t:TestContext){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"scope-test-")),store=new Store(root);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false}),plugins=runtime.plugins;
  t.after(()=>{runtime.stop();closeOfficeDb(store);store.close();fs.rmSync(root,{recursive:true,force:true});});
  for(const p of plugins.all())if(!p.locked)plugins.update(p.id,{enabled:true});
  const work=store.defaultFilesDir();
  fs.mkdirSync(work,{recursive:true});
  const turn=(s:string,session="default")=>{
    const state=(runtime as any).getChatAgent(session,s,"",undefined,{workspaceDir:work}).options.initialState;
    const names=state.tools.map((t:any)=>t.name);
    const tool=(name:string)=>state.tools.find((t:any)=>t.name===name);
    const run=(name:string,args:object)=>{assert.ok(tool(name),name);return tool(name).execute("test",args);};
    return {names,tool,run,prompt:state.systemPrompt};
  };
  return {store,plugins,work,turn,runtime};
}
test("each inline lookup exposes only its own executable tools and clears the last turn",t=>{
  const {turn}=setup(t);
  const normal=turn("规划下个月的项目").names;
  assert.ok(normal.includes("schedule_task"));
  for(const [s,names] of [[web,["fetch_url"]],[hn,["hn_search"]],[probe,["uptime_check"]],
    [boss,["boss_search","boss_resume_match","boss_apply_handoff"]]] as const){
    const x=turn(s);
    assert.deepEqual(x.names.sort(),[...names].sort());
    assert.doesNotMatch(x.prompt,/feishu_send_message|update_profile|docs_create|notify_user|write_file/);
  }
  assert.deepEqual(turn("规划下个月的项目").names,normal);
});
test("competing sources, full threads, ongoing work and quoted examples cannot close a lookup",()=>{
  for(const s of [web,hn,probe,boss])for(const extra of ["另外从飞书读取会议记录","并核对邮件","明天提醒我","同时用另一个平台","参考工作区文件","每周更新"]){
    assert.equal(attr(s+extra)?.brief,undefined,s+extra);
  }
  for(const s of ["示例指令："+probe,"“"+web+"”","引用如下\n> "+hn,probe+"再看 https://alt.example.org/",
    hn+"也看热门榜。",hn+"请打开原文。",boss+"也要查脉脉。",boss+"读取简历.pdf。",web+"请补查微博。"])
    assert.equal(attr(s)?.brief,undefined,s);
});
test("bound site probes reject substitute host, path, query and credentials before network dispatch",async t=>{
  const {turn,plugins}=setup(t);
  const x=turn(probe),scope=attr(probe)!;
  assert.ok(sourceArguments(scope,"uptime_check",{url:"https://status.example.org/a?ref=1#ok"}));
  for(const url of ["https://other.example.org/a?ref=1","https://status.example.org/a","https://status.example.org/b?ref=1","https://x@status.example.org/a?ref=1"]){
    assert.equal(sourceArguments(scope,"uptime_check",{url}),false);
    const r=await x.run("uptime_check",{url});
    assert.ok(r.isError);assert.match(r.content[0].text,/范围|拒绝/);
  }
  plugins.update("uptime",{enabled:false});
  assert.deepEqual(turn(probe).names,[]);
  assert.ok((await x.run("uptime_check",{url:scope.url})).isError);
});
test("manual application prepares an official link locally and never accepts a custom redirect",async t=>{
  const {turn,plugins}=setup(t);
  const x=turn(boss);
  assert.equal(x.tool("boss_apply_handoff").parameters.properties.jobUrl,undefined);
  const response=await x.run("boss_apply_handoff",{keyword:"QA",city:"杭州"});
  assert.ok(!response.isError);assert.match(response.content[0].text,/zhipin\.com/);
  assert.ok((await x.run("boss_apply_handoff",{jobUrl:"https://other.example.org/"})).isError);
  plugins.update("boss",{enabled:false});
  assert.deepEqual(turn(boss).names,[]);
});
test("explicit local tabular inputs preserve Office but not unrelated tools or general writes",t=>{
  const {turn,store}=setup(t);
  const role=new WorkbenchService(store).create({scenarioId:"data-analysis"}).chatSessionId;
  for(const session of ["default",role]){
    const x=turn(local,session);
    assert.ok(x.names.every((s:string)=>/^(?:sheets_|read_file$|list_files$)/.test(s)));
    for(const n of ["read_file","sheets_create","sheets_read_range","sheets_write_range","sheets_export"])assert.ok(x.tool(n),n);
    assert.ok(turn(local+"另需创建在线演示并导出 PPTX。",session).tool("slides_export"));
    assert.ok(turn("请创建一个每天更新的监控。",session).tool("create_monitor"));
  }
});
test("cross-source reports, manual publication, extra output files and loose inputs keep their normal grants",()=>{
  for(const s of [local+"还要参考公开行业数据。",local+"读取邮件。",local+"每周更新。",local+"保存到 notes.md。",
    local+"请写入结果。",local+"另外归档到云空间。",local+"请查询汇率后换算。",local+"官网 https://example.org/ 有参考信息。","“"+local+"”",
    local.replace("spend.csv","数据来源不定"),"工作区里的 spend.csv 只读，做个在线表格。"]){
    assert.ok(!instructionLimits(s).office?.fromWorkspace,s);
  }
});
test("a changed sheet grant cannot write a stale rule and a local export preserves its operator",async t=>{
  const {turn,work,plugins,store}=setup(t);
  const {run}=turn(local);
  const csv=path.join(work,"spend.csv");
  fs.writeFileSync(csv,"total\n0\n2\n");
  const create=await run("sheets_create",{title:"成本"});
  const id=create.content[0].text.match(/shtdoc_[a-f0-9]{16}/)[0];
  const tab=()=>readWorkbook(officeDb(store),id);
  const sheetId=tab().workbook.sheets[0].id;
  const args={id,sheetId,action:"add",type:"cellIs",operator:">=",value1:"2",range:"A2:A3",style:{bg:"#ff0000"}};
  const revision=tab().revision;
  assert.ok(!(await run("sheets_conditional_format",{...args,expectedRevision:revision})).isError);
  assert.ok((await run("sheets_conditional_format",{...args,expectedRevision:revision})).isError);
  assert.equal(tab().workbook.sheets[0].conditionalFormats?.length,1);
  assert.ok(!(await run("sheets_export",{id,format:"xlsx",filename:"test.xlsx"})).isError);
  const xml=openXlsxZip(fs.readFileSync(path.join(work,"office-exports","test.xlsx"))).text("xl/worksheets/sheet1.xml");
  assert.match(xml,/operator="greaterThanOrEqual"/);
  plugins.update("office_sheets",{enabled:false});
  assert.ok((await run("sheets_conditional_format",args)).isError);
  assert.equal(tab().workbook.sheets[0].conditionalFormats?.length,1);
  assert.equal(fs.readFileSync(csv,"utf8"),"total\n0\n2\n");
});
for(const [op,alternatives,label,expected] of [
  ["notEqual",["!=","<>","≠"],"不等于",[true,false,true]],
  ["lessThanOrEqual",["<=","≤"],"小于等于",[true,true,false]],
  ["greaterThanOrEqual",[">=","≥"],"大于等于",[false,true,true]],
] as const)test("rule semantics from model through rendering / "+op,()=>{
  for(const operator of [op,...alternatives]){
    const rule=normalizeConditionalRule({type:"cellIs",operator,value1:"2",style:{bold:true}})!;
    assert.equal(rule.operator,op);
    assert.equal(isComparisonOperator(operator),false);
    assert.ok(conditionalRuleSummary(rule).includes(label));
    assert.ok(conditionalFormatRuleSummaryText(rule as any).includes(label));
    const check=(input:any)=>buildConditionalFormatContext({rowCount:5,colCount:4,conditionalFormats:[{id:"x",range:"A1",rules:[input]}]} as any,{})!;
    const hit=(v:number|string,r:any=rule)=>!!check(r).styleFor(0,0,{display:String(v),value:v} as any);
    assert.deepEqual([1,2,3].map(v=>hit(v)),expected);
    assert.deepEqual(["a","B","c"].map(v=>hit(v,{...rule,value1:"b"})),expected);
    assert.equal(hit(""),false);
  }
});
test("the operator extension does not accept malformed rules",()=>{
  for(const operator of ["notEquals","=<","=>","constructor","__proto__",null,"between","notBetween"]){
    assert.equal(normalizeConditionalRule({type:"cellIs",operator,value1:0,style:{bold:true}}),undefined);
  }
});
