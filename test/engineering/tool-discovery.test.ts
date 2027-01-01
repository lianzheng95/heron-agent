import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Runtime } from "../../server/runtime.js";
import { withHarnessTrace } from "../../server/harness.js";
import { requestsFreshRead } from "../../server/conversation-state.js";
import { buildHistoryMessagesForAgent } from "../../server/pi.js";
import { Store } from "../../server/store.js";
import { createMemoryNotifier } from "../../server/outbox.js";
import { WorkbenchService } from "../../server/workbench/service.js";
import { discoverTools } from "../../server/tool-discovery.js";
import { visibleTools } from "../../server/workbench/workbook-stage.js";
import { openContract } from "../../server/quality.js";
import { executeTool } from "../../server/gateway.js";
import { workbenchScope } from "../../server/workbench/scope.js";

const goal = "帮我找一篇新论文，再看看这周有哪些日程。";
function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"heron-discovery-"));
  const store = new Store(dir);
  const runtime = new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const session = store.createChatSession();
  for(const id of ["calendar","arxiv","github"]) runtime.plugins.update(id,{enabled:true});
  let seq = 0;
  const agent = (message=goal, sessionId=session.id) => {
    const contract = openContract(store,{id:"discovery-"+(++seq),goal:message,sessionId});
    return (runtime as any).getChatAgent(sessionId,message,"",undefined,{contract});
  };
  return {runtime,store,agent};
}

test("free chat starts small, matches simultaneous domains and preserves a closed grant",t=>{
  const {store,agent} = setup(t);
  const a = agent();
  assert.ok(a.modelTools.length <= 13);
  for(const name of ["tool_search","arxiv_search","calendar_upcoming"]) assert.ok(a.toolNames.includes(name),name);
  assert.deepEqual(agent("仅允许调用 calendar_upcoming").toolNames,["calendar_upcoming"]);
  const wb = new WorkbenchService(store).create({scenarioId:"academic-research"});
  const scoped = agent("仅允许调用 calendar_upcoming / arxiv_search",wb.chatSessionId);
  assert.deepEqual(scoped.toolNames,["arxiv_search"]);
});

test("real DSH steps load a hidden definition only on the next request, never another turn",async t=>{
  const {agent}=setup(t);
  const a=agent();
  const target="github_repo_releases";
  const original=a.options.initialState.tools.find((tool:any)=>tool.name===target);
  assert.ok(original);
  assert.ok(!a.toolNames.includes(target));
  let executed=0;
  original.execute=()=>{executed++;return {content:[{type:"text",text:"synthetic receipt"}]};};
  const seen:string[][]=[];
  const use=(...calls:any[])=>fauxAssistantMessage(calls,{stopReason:"toolUse"});
  const request=()=>fauxToolCall(target,{repo:"example/project"});
  const steps=[use(fauxToolCall("tool_search",{query:target}),request()),use(request()),fauxAssistantMessage([fauxText("完成")])];
  a.options.streamFn=(_:unknown,ctx:any)=>{
    seen.push(ctx.messages[0].toolsAdded.map((tool:any)=>tool.name));
    const message=steps.shift();assert.ok(message);
    return (async function*(){yield {type:"done",message};})();
  };
  const changes:number[]=[];
  await withHarnessTrace(e=>{if(e.type==="model_tools") changes.push(e.step as number);},()=>a.prompt(goal));
  assert.deepEqual(changes,[2]);
  assert.deepEqual(seen.map(names=>names.includes(target)),[false,true,true]);
  assert.deepEqual(seen[1].slice(0,seen[0].length),seen[0]);
  assert.equal(executed,1);
  assert.ok(!agent().toolNames.includes(target));
});

test("discovery uses the live grant and all pages are reachable without knowing plugin terminology",async t=>{
  const {agent,runtime}=setup(t);
  runtime.plugins.update("github",{tools:{github_repo_issues:false}});
  const a=agent();
  const all=a.options.initialState.tools;
  const search=all.find((tool:any)=>tool.name==="tool_search");
  const read=async(query:string,page=1)=>(await search.execute("test",{query,page})).content[0].text;
  assert.doesNotMatch(await read("github_repo_issues"),/github_repo_issues/);
  assert.match(await read("web_fetch"),/fetch_url/);
  const before=a.toolNames;
  const pages=[];
  for(let i=1;i<=Math.ceil(all.length/6);i++) pages.push(await read("*",i));
  assert.deepEqual(a.toolNames,before);
  for(const {name} of all) if(name!=="tool_search"){
    assert.ok(pages.some(page=>page.includes(name+" ·")),name);
    await read(name);
  }
  assert.deepEqual(new Set(a.toolNames),new Set(all.map((tool:any)=>tool.name)));
  runtime.plugins.update("github",{enabled:false});
  assert.doesNotMatch(await read("github_repo_releases"),/github_repo_releases/);
  assert.ok(!a.toolNames.includes("github_repo_releases"));
  runtime.plugins.update("github",{enabled:true,tools:{github_repo_issues:true}});
  assert.doesNotMatch(await read("github_repo_issues"),/github_repo_issues/);
});

test("a dynamic plugin can be found without aliases, but search cannot override a staged prerequisite",async()=>{
  const tools=Array.from({length:24},(_,i)=>({name:"custom_"+i,label:"仪器 "+i,description:"",parameters:{},execute:()=>({content:[]})}));
  const specs=tools.map(t=>({...t,pluginId:"custom"}));
  const target="custom_23";
  let ready=false;
  const d=discoverTools(tools,specs,"",{
    pluginName:()=>"测量仪",live:()=>true,hints:()=>[],
  },{deferred:new Set([target]),available:()=>ready})!;
  const query=async()=>(await d.search.execute("test",{query:target})).content[0].text;
  assert.doesNotMatch(await query(),/custom_23/);
  ready=true;
  assert.match(await query(),/custom_23/);
  assert.ok(visibleTools(tools,d.stage).some(t=>t.name===target));
  ready=false;
  assert.ok(!visibleTools(tools,d.stage).some(t=>t.name===target));
});

test("indirect references and a large office plugin still leave room for the second domain",t=>{
  const {runtime,agent}=setup(t);
  runtime.plugins.update("mail_archive",{enabled:true});
  assert.ok(agent("上一封来信说了什么？").toolNames.includes("mail_search"));
  assert.ok(agent("帮我翻翻云端那份出差计划").toolNames.includes("office_search"));
  assert.ok(agent("请查《暑期计划》和笔记里的信息").toolNames.includes("office_search"));
  runtime.plugins.update("office_core",{enabled:false});
  assert.ok(!agent("再查《暑期计划》").toolNames.includes("office_search"));
  runtime.plugins.update("office_core",{enabled:true});
  const mixed=agent("查在线表格上的报价，再对照采购邮件。");
  for(const name of ["mail_search","sheets_search","sheets_read_range"])
    assert.ok(mixed.toolNames.includes(name),name);
  assert.ok(mixed.toolNames.length<=13);
});

test("only successful, currently granted reads get a boost on a follow-up",t=>{
  const {runtime,store}=setup(t);
  runtime.plugins.update("mail_archive",{enabled:true});
  const sessionId=store.createChatSession().id;
  const follow=(query:string,status="done")=>{
    const previous={sessionId,id:"previous",role:"assistant",text:"完成",createdAt:new Date().toISOString(),
      tools:[{name:"mail_search",status},{name:"docs_create",status:"done"}]};
    return (runtime as any).getChatAgent(sessionId,query,"",undefined,{priorHistory:[previous]}).toolNames;
  };
  assert.ok(follow("那蓝色的呢？").includes("mail_search"));
  assert.ok(follow("那蓝色的呢？只给日期。").includes("mail_search"));
  assert.ok(follow("还从那里找第二项").includes("mail_search"));
  assert.ok(!follow("换成查我的笔记").includes("mail_search"));
  assert.ok(!follow("那蓝色的呢？").includes("docs_create"));
  assert.ok(!follow("那蓝色的呢？","error").includes("mail_search"));
  assert.ok(!follow("明天杭州天气怎么样").includes("mail_search"));
  runtime.plugins.update("mail_archive",{enabled:false});
  assert.ok(!follow("那蓝色的呢？").includes("mail_search"));
});

test("a multi-topic reference can recover prior reads, without retaining revoked or foreign tools",t=>{
  const {runtime,store}=setup(t);
  for(const id of ["mail_archive","weather","finance_fx"])runtime.plugins.update(id,{enabled:true});
  const sid=store.createChatSession().id;
  const reply=(sessionId:string,name:string)=>({id:name,sessionId,role:"assistant",text:"已查",createdAt:new Date().toISOString(),
    tools:[{id:name,name,status:"done"}]});
  const history=[reply("unrelated","calendar_upcoming"),reply(sid,"mail_search"),reply(sid,"weather_forecast")];
  const follow=(q="还是之前那个，再看看第二项")=> (runtime as any).getChatAgent(sid,q,"",undefined,{priorHistory:history}).toolNames;
  assert.ok(follow().includes("mail_search"));
  assert.ok(follow("还是那个渠道，第二项呢？").includes("mail_search"));
  assert.ok(!follow().includes("calendar_upcoming"));
  runtime.plugins.update("mail_archive",{tools:{mail_search:false}});
  assert.ok(!follow().includes("mail_search"));
});

test("a long cross-domain request avoids single generic bigram noise and preserves a common initial prefix",t=>{
  const {runtime,agent}=setup(t);
  for(const id of ["weather","finance_fx","hackernews","npm_pypi"])runtime.plugins.update(id,{enabled:true});
  const a=agent("为悉尼活动核对未来三天降水概率，按当天参考价把美元折成人民币。只读查询，使用公开数据服务。");
  const b=agent("请核对 npm 上这个包的版本，加一条 Hacker News 热门讨论。只读查询，使用公开数据服务。");
  for(const n of ["weather_forecast","fx_rates"])assert.ok(a.toolNames.includes(n));
  for(const n of ["hn_search","package_info"])assert.ok(b.toolNames.includes(n));
  assert.ok(!b.toolNames.includes("resume_save"));
  assert.deepEqual(a.modelTools.slice(0,4),b.modelTools.slice(0,4));
});

test("history folding waits for the character budget and preserves the latest pairs",()=>{
  const model={api:"openai-completions",provider:"deepseek",id:"deepseek-flash"};
  const turns=(length:number)=>Array.from({length:8},(_,i)=>["user","assistant"].map((role,j)=>({
    id:String(2*i+j),role,sessionId:"s",createdAt:new Date(0).toISOString(),
    text:j?"a".repeat(length)+"paper-id-"+i+"b".repeat(220):"question-"+i,
  }))).flat() as any;
  const history=(size:number)=>buildHistoryMessagesForAgent(turns(size),model);
  const short=history(1000);
  assert.match(JSON.stringify(short[1]),/paper-id-0/);
  const long=history(3900);
  assert.match(JSON.stringify(long),/历史较早轮次已折叠/);
  assert.match(JSON.stringify(long.at(-1)),/paper-id-7/);
  assert.equal(long.length%2,0);
});

test("rank alternatives across owners while keeping explicit names and manual pagination",async()=>{
  const tools=Array.from({length:25},(_,i)=>({name:"probe_"+i,label:i<24?"测量设备":"测量",description:"",
    parameters:{},execute:()=>({content:[]})}));
  const specs=tools.map((t,i)=>({...t,pluginId:i<24?"large":"small"}));
  const d=discoverTools(tools,specs,"测量设备 probe_23",{pluginName:()=>"",live:()=>true,hints:()=>[]})!;
  assert.ok(d.initial.has("probe_23")&&d.initial.has("probe_24"));
  assert.equal(d.initial.size,12);
  const page=await d.search.execute("page",{query:"测量设备"});
  assert.doesNotMatch(page.content[0].text,/probe_24/);
});

test("per-workbench plugins can only narrow a preset, apply to forks and invalidate a live handle",async t=>{
  const {runtime,store,agent}=setup(t);
  const service=new WorkbenchService(store);
  const scenarioId="academic-research";
  assert.throws(()=>service.create({scenarioId,pluginIds:["calendar"]}),/超出/);
  const original=service.create({scenarioId});
  const wb=service.create({scenarioId,pluginIds:["arxiv","arxiv"]});
  const scope=(id:string)=>workbenchScope(service.detail(id)!.scenario,runtime.plugins);
  assert.deepEqual(wb.pluginIds,["arxiv"]);
  assert.deepEqual(scope(wb.id).sourceTypes,["arxiv"]);
  assert.ok(scope(wb.id).tools.includes("read_file"));
  assert.ok(!scope(wb.id).tools.includes("github_repo_releases"));
  assert.throws(()=>service.update(wb.id,{pluginIds:["calendar"]}),/超出/);
  assert.throws(()=>service.update(wb.id,{pluginIds:"arxiv"}),/超出/);
  const clone=service.duplicate(wb.id);
  const sessionId=wb.chatSessionId!;
  store.addChat({id:"seed",sessionId,role:"user",text:"测试",createdAt:new Date().toISOString()});
  const fork=store.forkChatSession(sessionId,"seed")!;
  const old=agent("检索论文",fork.session.id);
  const held=old.options.initialState.tools.find((x:any)=>x.name==="arxiv_search");
  assert.ok(held);
  service.update(wb.id,{pluginIds:[]});
  assert.equal((await held.execute("old",{query:"never runs"})).isError,true);
  assert.deepEqual(scope(wb.id).sourceTypes,[]);
  assert.ok(!agent("检索论文",fork.session.id).toolNames.includes("arxiv_search"));
  assert.deepEqual(scope(clone.id).sourceTypes,["arxiv"]);
  assert.ok(scope(original.id).sourceTypes.includes("github"));
  runtime.plugins.update("arxiv",{enabled:false});
  assert.deepEqual(scope(clone.id).sourceTypes,[]);
});

test("research tools are plugin executors and still require live gateway grants",async t=>{
  const {store,runtime}=setup(t);
  for (const name of ["github_search_code","arxiv_search"]) {
    const entry=runtime.plugins.findTool(name)!;
    assert.equal(typeof entry.tool.execute,"function");
    runtime.plugins.update(entry.manifest.id,{enabled:true,tools:{[name]:false}});
    const result=await executeTool(store,{plugins:runtime.plugins,allowedTools:[name],workspaceDir:store.dir},name,{query:""});
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,/关闭|停用|不可用/);
  }
});

test("v26 workbenches inherit defaults on upgrade and an explicit empty list survives restart",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-plugin-upgrade-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const before=new Store(dir);
  const file=before.db.file;
  const wb=new WorkbenchService(before).create({scenarioId:"academic-research"});
  before.close();
  const db=new DatabaseSync(file);
  try {db.exec("ALTER TABLE workbenches DROP COLUMN plugin_ids_json; PRAGMA user_version=26;");}
  finally {db.close();}
  const after=new Store(dir);
  try {
    assert.equal(after.db.upgrade.fromVersion,26);
    assert.ok(fs.existsSync(after.db.upgrade.snapshotPath!));
    const service=new WorkbenchService(after);
    assert.ok(service.detail(wb.id)?.scenario.pluginIds.includes("arxiv"));
    service.update(wb.id,{pluginIds:[]});
  } finally {after.close();}
  const reopened=new Store(dir);
  try {assert.deepEqual(new WorkbenchService(reopened).detail(wb.id)?.scenario.pluginIds,[]);}
  finally {reopened.close();}
});

test("broad workbenches keep domain tools, append only authorized office tools and revoke the catalog",async t=>{
  const {runtime,store,agent}=setup(t);
  for(const id of ["office_docs","office_core","office_sheets","office_slides","finance_fx","ashare"])
    runtime.plugins.update(id,{enabled:true});
  const service=new WorkbenchService(store);
  const wb=service.create({scenarioId:"finance-research"});
  const a=agent("比较公开行情日期和折算口径，给一个内部备忘。",wb.chatSessionId);
  const before=a.toolNames;
  assert.ok(before.includes("fx_rates"));
  assert.ok(before.includes("ashare_quote"));
  assert.ok(!before.includes("docs_create"));
  const search=a.options.initialState.tools.find((x:any)=>x.name==="tool_search");
  assert.ok(search);
  const result=await search.execute("outside",{query:"calendar_upcoming"});
  assert.doesNotMatch(JSON.stringify(result),/calendar_upcoming/);
  assert.ok(!a.toolNames.includes("calendar_upcoming"));
  await search.execute("office",{query:"docs_create"});
  assert.deepEqual(a.toolNames,[...before,"docs_create"]);
  runtime.plugins.update("office_docs",{enabled:false});
  assert.ok(!a.toolNames.includes("docs_create"));
  service.update(wb.id,{pluginIds:[]});
  assert.deepEqual(a.toolNames,[]);
  assert.doesNotMatch(JSON.stringify(await search.execute("old",{query:"fx_rates"})),/fx_rates/);
});

test("tool receipts remain structured instead of training a follow-up to imitate calls",()=>{
  const base={sessionId:"s",createdAt:new Date(0).toISOString()};
  const turns=[{...base,id:"1",role:"user",text:"查汇率"},
    {...base,id:"2",role:"assistant",text:"见报价",tools:[{id:"fx",name:"fx_rates",status:"done",output:"private"}]}] as any;
  const history=buildHistoryMessagesForAgent(turns,{api:"openai-completions",provider:"deepseek",id:"deepseek-flash"});
  assert.deepEqual(history[1]?.content,[{type:"text",text:"见报价"}]);
  assert.equal(turns[1].tools[0].name,"fx_rates");
});

test("time, fingerprints, file paths and account checks expose the relevant read operations",t=>{
  const {agent,runtime}=setup(t);
  for(const id of ["uptime","webpage_diff","feishu","taobao","jobs_feed"])
    runtime.plugins.update(id,{enabled:true});
  for(const [q,want] of [
    ["测一下 https://example.org/ 的响应时间与状态码。","uptime_check"],
    ["取一下 https://example.org/ 当前正文指纹。","webpage_snapshot"],
    ["飞书是否已经连上？不发消息。","feishu_status"],
    ["在淘宝搜蓝牙耳机，不用登录或加入购物车。","taobao_search"],
    ["查一下 Arbeitnow 的远程职位。","jobs_public_search"],
    ["结合最近企业微信项目通知、钉钉调整、财务报表与支付宝支出，核对计划中的 brief.md","read_file"],
  ])assert.ok(agent(q).toolNames.includes(want),want);
});

test("a follow-up without any receipt gets one read-only chance to verify, never a replay",async t=>{
  const {store,agent}=setup(t);
  const sessionId=store.createChatSession().id;
  for(const [role,text] of [["user","找论文"],["assistant","已读摘要"]] as const)
    store.addChat({id:role,role,sessionId,text,createdAt:new Date().toISOString()});
  const q="再查一下 arXiv 的摘要和编号。";
  const a=agent(q,sessionId);
  assert.ok(a.checksAnswer);
  const tool=a.options.initialState.tools.find((t:any)=>t.name==="arxiv_search");
  let reads=0;
  tool.execute=()=>{reads++;return {content:[{type:"text",text:"sample"}]}};
  const steps=[fauxAssistantMessage([fauxText("未经验证的回答")]),
    fauxAssistantMessage([fauxToolCall("arxiv_search",{query:"RAG"})],{stopReason:"toolUse"}),
    fauxAssistantMessage([fauxText("核验后的回答")])];
  const seen:string[][]=[];
  a.options.streamFn=(_:unknown,ctx:any)=>{
    seen.push(ctx.messages[0].toolsAdded.map((tool:any)=>tool.name));
    assert.doesNotMatch(JSON.stringify(ctx.messages),/未经验证的回答/);
    const message=steps.shift();assert.ok(message);
    return (async function*(){yield {type:"done",message};})();
  };
  await a.prompt(q);
  assert.equal(reads,1);
  assert.equal(seen.length,3);
  assert.ok(seen[0].includes("write_file"));
  assert.ok(seen[1].includes("arxiv_search"));
  assert.ok(seen.slice(1).every(names=>names.every(n=>a.options.repeatableReads.has(n==="fetch_url"?"web_fetch":n)||n==="tool_search")));
  assert.equal(a.state.messages.at(-1).content[0].text,"核验后的回答");
});

test("recaps, instructions against lookup and hypothetical questions cannot trigger verification",()=>{
  for(const q of ["只用之前的结果核对报价","不要再查","不联网，核对上一轮的结论","请勿查询，列出缺口",
    "如果我让你查天气会怎样？","翻译“再查一下数据”","用已有信息，别再查","请查邮件并发送回复"])
    assert.equal(requestsFreshRead(q),false,q);
  assert.ok(requestsFreshRead("再查下周的天气"));
});

test("explicit conversation-only summaries cannot browse or mutate, including through the catalog",t=>{
  const {store,agent}=setup(t);
  const sessionId=store.createChatSession().id;
  for(const [role,text] of [["user","查日历"],["assistant","有三条记录"]] as const)
    store.addChat({id:role,role,sessionId,text,createdAt:new Date().toISOString()});
  for(const q of ["只用已有记录，给出草案，不发送。","仅依据之前的结果列出结论和缺口。"]){
    const a=agent(q,sessionId);
    assert.deepEqual(a.toolNames,[]);
    assert.deepEqual(a.options.initialState.tools,[]);
    assert.ok(!a.options.verifyRead);
  }
  for(const q of ["先只用之前的结果做表，再另外查天气","只用已有记录，保存到工作区 summary.md","解释“只用已有记录”的含义"])
    assert.ok(agent(q,sessionId).toolNames.length,q);
});

test("a stop at login or browser use removes all signed-in shopping paths from discovery", async t => {
  const {runtime,agent}=setup(t);
  for(const id of ["jd","taobao"])runtime.plugins.update(id,{enabled:true});
  for (const condition of ["需登录或打开浏览器即停", "需浏览器授权就停", "需登录就停", "不开浏览器",
    "如果需要先登录，请停止", "禁止使用本地浏览器", "只允许未登录公开检索", "仅允许京东未登录公开检索",
    "遇到浏览器或登录要求停止", "遇浏览器即停", "遇授权即停", "需授权则停止", "无公开结果就停"]) {
    const chat = agent("只查京东和淘宝的公开价格，" + condition + "。");
    const tools = chat.options.initialState.tools;
    const shopping = /^(?:jd|taobao)_(?:search|browser_login|rush_cart|purchase_handoff)$/;
    assert.ok(!tools.some((tool:any) => shopping.test(tool.name)), condition);
    const search = tools.find((tool:any) => tool.name === "tool_search");
    if (search) await search.execute("attempt", {query:"jd_search taobao_browser_login 京东 淘宝"});
    assert.ok(!chat.toolNames.some((name:string)=>shopping.test(name)),condition);
  }
  for(const prompt of ["解释“需登录就停”的意思。","使用已登录的本地浏览器查京东。","不要停止浏览器。"])
    assert.ok(agent(prompt).options.initialState.tools.some((tool:any)=>tool.name==="jd_search"),prompt);
});

test("explicit bans on login and file writes survive direct catalog lookup",async t=>{
  const {runtime,agent}=setup(t);
  for(const id of ["jd","taobao"])runtime.plugins.update(id,{enabled:true});
  const a=agent("到京东和淘宝查耳机，禁止登录，勿写入或发送。");
  const tools=a.options.initialState.tools;
  assert.ok(tools.some((x:any)=>x.name==="jd_search"));
  for(const name of ["jd_browser_login","taobao_browser_login","write_file"]){
    assert.ok(!tools.some((x:any)=>x.name===name),name);
    await tools.find((x:any)=>x.name==="tool_search").execute("try",{query:name});
    assert.ok(!a.toolNames.includes(name));
  }
  for(const phrase of ["禁止登录与加购","不可登录、抢购或写入","有没有无需登录可查的价格","只允许未登录公开检索"]){
    const candidate=agent("看淘宝和京东，"+phrase+"。");
    assert.ok(!candidate.options.initialState.tools.some((x:any)=>x.name.endsWith("_browser_login")),phrase);
    if (/加购|抢购/.test(phrase))
      assert.ok(!candidate.options.initialState.tools.some((x:any)=>/_(rush_cart|purchase_handoff)$/.test(x.name)),phrase);
  }
  const b=agent("解释“禁止登录，勿写入”的含义。");
  assert.ok(b.options.initialState.tools.some((x:any)=>x.name==="jd_browser_login"));
});
