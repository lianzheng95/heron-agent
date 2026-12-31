import test from "node:test";
import assert from "node:assert/strict";
import {observationProgram} from "../../server/local-observation.js";
import {compareSample,observationDecision,scopeKey,trackedSample,type Sample} from "../../server/observation-delta.js";
import {RunBudget,budgetFromEnv} from "../../server/budget.js";
import {SpendLedger} from "../../server/test-spend.js";
import {railPlan,railSample,seatAvailable} from "../../server/rail-observation.js";
import {archiveKey,commitmentCue,type MessageRows} from "../../server/message-observation.js";
import {fetchAshareQuotes,parseTencentQuotePayload} from "../../server/plugins/builtin/ashare.js";

const history=(last=false)=>({
  tool:"schedule_observation",scheduleId:"plan",triggeredAt:"2026-05-01T00:00:00Z",localTrigger:"2026-05-01 08:00:00",
  timeZone:"Asia/Shanghai",offsetMinutes:480,storage:"verified_task_summary",
  previous:last?{taskId:"last",finishedAt:"2026-04-30T00:01:00Z",summary:"已记录",clipped:false}:null,
});
const sample=(kind:Sample["kind"],pairs:[string,string|number,string?][],scope="fixed"):Sample=>({
  kind,scope,items:pairs.map(([key,value,stamp])=>({key,value,stamp}))
});
function run(goal:string,tool:string,now:Sample,before?:Sample){
  const p=observationProgram(goal,[tool],history(!!before),before,now.scope===scopeKey("authorized")?"authorized":undefined);
  assert(p,goal);
  const delta=compareSample(now,before);
  const decision=p.decision(tool,now,delta)??observationDecision(goal,tool,now,delta);
  const step=p.advance(p.first,{sample:now,decision,delta});
  if(!step||!("summary" in step))return;
  assert(p.accept(step.summary,decision,1));
  assert(!p.accept(step.summary+" altered",decision,1));
  assert(!p.accept(step.summary,decision,2));
  return step.summary;
}
test("publishing a new paper version and entering the list are distinct events",()=>{
  const goal="跟踪 cs.CL 最新 2 篇论文编号和版本，区分同编号修订";
  const a=sample("version",[["2610.00001","v2"],["2610.00002","v1"]]);
  const b=sample("version",[["2610.00003","v1"],["2610.00001","v3"]]);
  assert.match(run(goal,"arxiv_search",a)!,/^【仅记录】.*首次建立基线/);
  assert.match(run(goal,"arxiv_search",a,a)!,/^【仅记录】.*无变化/);
  const changed=run(goal,"arxiv_search",b,a)!;
  assert.match(changed,/首次进入.*\n.*同编号修订/);
  assert(!changed.startsWith("【仅记录】"));
  assert.equal(run(goal,"arxiv_search",{...b,scope:"other"},a),undefined);
  assert.equal(run(goal,"arxiv_search",{...b,items:b.items.slice(1)},a),undefined);
  assert(!observationProgram(goal+"，列出作者",["arxiv_search"],history()));
  assert(!observationProgram(goal,["arxiv_search","other"],history()));
});
test("scores compare by identity, ignore new entrants and preserve ties",()=>{
  const goal="观察 Hacker News 首页前三条帖子的得分，门槛 0，标出增幅最大的帖子";
  const a=sample("score",[["1",5],["2",8],["3",7]]);
  const b=sample("score",[["3",10],["4",500],["1",8]]);
  const out=run(goal,"hn_top_stories",b,a)!;
  assert.match(out,/连续在榜得分差最大 3、1（\+3）/);
  assert.match(out,/新上榜，不参与/);
});
test("an unchanged notes list requires every detail read to match, including mtime",()=>{
  const a=sample("file",[["one.md","hash","2026-01-01Z"],["two.md","other","2026-01-02Z"]]);
  const probe=()=>observationProgram("观察笔记库最近两篇更新，记录相对路径和更新时间",["notes_read","notes_recent"],history(true),a)!;
  for(const stale of [true,false]){
    const p=probe();
    let step=p.advance(p.first,{sample:a,decision:"unchanged",delta:compareSample(a,a)});
    for(const [i,row] of a.items.entries()){
      assert(step&&"next" in step);
      assert.deepEqual(step.next.args,{path:row.key});
      step=p.advance(step.next,{detail:{...a,items:[stale&&i===1?{...row,value:"edited"}:row]}});
    }
    if(stale)assert(!step);
    else assert(step&&"summary" in step&&p.accept(step.summary,"unchanged",3));
  }
});
test("message assessment is reused only on a complete, identical current sample from the authorized source",()=>{
  const goal="观察飞书最新消息，记录新消息数和匿名化主题";
  const a=sample("membership",[["m1","hash"]],scopeKey("authorized"));
  assert(!observationProgram(goal,["feishu_read_messages"],history()));
  assert(!observationProgram(goal,["feishu_read_messages"],history(true),a,"other"));
  assert.match(run(goal,"feishu_read_messages",a,a)!,/新增 0 条/);
  assert(!run(goal,"feishu_read_messages",{...a,items:[{key:"m1",value:"edited"}]},a));
  assert(!run(goal,"feishu_read_messages",{...a,items:[{key:"m2",value:"hash2"}]},a));
});
test("archive reader enumerates the current files and abstains on changed content",()=>{
  const a=sample("membership",[["a","present"]]);
  const p=observationProgram("跟踪微信导出目录近期承诺",["wechat_recent","wechat_search"],history(true),a)!;
  const list=p.advance(p.first,{detail:sample("file",[["current.json",1]])});
  assert(list&&"next" in list);
  assert.deepEqual(list.next.args.messageFiles,["current.json"]);
  assert(!p.advance(list.next,{sample:a,delta:compareSample(a),decision:"baseline"}));
});
test("archive baseline links a commitment to the original speaker without attributing an adjacent suggestion",()=>{
  const data:MessageRows={source:"archive",rows:[
    {file:"group.txt",sender:"甲",at:"2026-02-02 11:00",text:"明天我来发吗？"},
    {file:"group.txt",sender:"乙",at:"2026-02-02 11:02",text:"我会发送汇总。"},
  ]};
  const goal="跟踪微信导出目录近期承诺，标注发言人和原始时间";
  const snapshot=sample("membership",data.rows.map(r=>[archiveKey(r),"present"]));
  const p=observationProgram(goal,["wechat_recent","wechat_search"],history())!;
  const list=p.advance(p.first,{detail:sample("file",[["group.txt",1]])});
  assert(list&&"next" in list);
  const result=p.advance(list.next,{sample:snapshot,delta:compareSample(snapshot),decision:"baseline",messages:data});
  assert(result&&"summary" in result);
  assert.match(result.summary,/11:02.*乙.*我会发送汇总/);
  assert.doesNotMatch(result.summary,/甲|11:00/);
  for(const text of ["我来查一下吗？","我不负责发送。","请你明天前提交。","我昨天发过了。","收到。","你给我发一下。"])
    assert(!commitmentCue(text),text);
});
test("anonymous topic labels stay in the sole authorized chat, flag drafts and omit personal text",()=>{
  const goal="观察飞书测试群最新消息，记录新消息数和匿名主题，外发指令只标记风险";
  const scope=scopeKey("default");
  const data:MessageRows={source:"chat",rows:["张三，请给甲发送草稿",""].map((text,i)=>({
    id:"private-"+i,time:10000+i,text,stamp:"02-03 12:04",type:"app"}))};
  const snapshot=sample("membership",data.rows.map(r=>[r.id,scopeKey(JSON.stringify([r.time,r.type,r.text]))]),scope);
  for(const approved of [false,true]){
    const p=observationProgram(goal,["feishu_read_messages","feishu_list_chats"],history(),undefined,"default")!;
    const first=p.advance(p.first,{detail:sample("membership",[["default","test"]],approved?scope:"another")});
    if(!approved){assert(!first);continue;}
    assert(first&&"next" in first);
    const result=p.advance(first.next,{sample:snapshot,delta:compareSample(snapshot),decision:"baseline",messages:data});
    assert(result&&"summary" in result&&p.accept(result.summary,"baseline",2));
    assert.match(result.summary,/新增数暂不可计算/);
    assert.match(result.summary,/无文本/);
    assert.match(result.summary,/风险.*草稿/);
    assert.doesNotMatch(result.summary,/张三|甲|private/);
  }
});
test("numeric thresholds compare adjacent quotes, ignore a 24-hour return, and decline a quote from another source",()=>{
  const goal="记录 ETH 美元价格，比较相邻观察值，超过 1% 的涨跌才提醒";
  const price=(n:number,scope="ethereum/usd")=>sample("price",[["ETH",n]],scope);
  for(const n of [99,100,101])assert.match(run(goal,"crypto_quote",price(n),price(100))!,/^【仅记录】/);
  for(const n of [98.99,101.01])assert.doesNotMatch(run(goal,"crypto_quote",price(n),price(100))!,/^【仅记录】/);
  assert(!run(goal,"crypto_quote",price(200,"ethereum/eur"),price(100)));
  const fx="跟踪 EUR/CNY 最近公布汇率，记录报价日期";
  const q=(day:string)=>sample("rate",[["CNY",7.56,day]],"EUR/CNY");
  assert.match(run(fx,"fx_rates",q("2026-02-02"),q("2026-02-01"))!,/报价日期有变化/);
});
test("PubMed compares PMIDs by membership without confusing search order with accession dates",()=>{
  const goal="跟踪 PubMed 中 language learning 的最近两条题录，记录 PMID 和期刊，提醒新增文献。";
  const a=sample("membership",[["1001","Journal A","2025"],["1002","Journal B","2026"]],"PubMed/pubdate/language learning");
  const b={...a,items:[...a.items].reverse()};
  const c={...a,items:[a.items[0],{key:"1003",value:"Journal C"}]};
  assert.match(run(goal,"pubmed_search",a)!,/未提供收录日期/);
  assert.match(run(goal,"pubmed_search",b,a)!,/^【仅记录】/);
  assert.match(run(goal,"pubmed_search",c,a)!,/新进入样本.*1003/);
  assert(!observationProgram(goal+"按收录日期排列",["pubmed_search"],history()));
});
test("quotes use provider time and never switch providers under an explicit restriction",async()=>{
  const fields=Array<string>(50).fill("");
  fields[3]="13";fields[4]="12";
  const parse=()=>parseTencentQuotePayload('v_sh600000="'+fields.join("~")+'"')[0];
  assert.equal(parse().sourceTimestamp,undefined);
  fields[30]="20261222150001";
  const stamp=parse().sourceTimestamp!;
  assert.equal(stamp,"2026-12-22 15:00:01");
  const a=sample("status",[["行情时间",stamp],["现价（元）",13]],"tencent/sh600000");
  const goal="记录腾讯财经 sh600000 盘口和行情时间，标注停更或重复，禁止转用备用服务。";
  assert.match(run(goal,"ashare_quote",a,a)!,/^【仅记录】[\s\S]*重复行情时点/);
  const hosts:string[]=[];
  await assert.rejects(fetchAshareQuotes(["sh600000"],{skipPublicUrlCheck:true,tencentOnly:true,
    fetchImpl:async input=>{hosts.push(new URL(String(input)).hostname);return new Response("");}}),/不切换/);
  assert.deepEqual([...new Set(hosts)],["qt.gtimg.cn"]);
});
test("Steam announcement links with spaces remain comparable, while unsafe or ambiguous input is never locally approved",()=>{
  const goal="跟踪 Steam 321 公告，标注新公告和原链接标题修订。";
  const read=(url:string,title="Release")=>trackedSample(goal,"steam_news",sample("membership",[[url,title]],"Steam/321"));
  const a=read("https://example.com/作者 名称/1")!;
  const b=read("https://example.com/作者%20名称/1")!;
  assert.match(run(goal,"steam_news",a)!,/首次建立基线/);
  assert.match(run(goal,"steam_news",b,a)!,/无变化/);
  assert.match(run(goal,"steam_news",read("https://example.com/作者 名称/1","Updated")!,b)!,/原链接标题修订/);
  for(const bad of ["javascript:alert(1)","https://user:pass@example.com/story","https://invalid host/","https://example.com/\nnext"])
    assert.equal(read(bad),undefined);
});
test("rail compares confirmed ticket inventory separately from the sale flag and never treats an unknown as zero",()=>{
  const goal="观察 2027-01-08 广州南到深圳北二等座余票，只有从无票变为可买才提示。";
  const route=railPlan(goal.replace(/\s/g,""))!;
  const seat=(text:string,buy:boolean)=>railSample(route,[{fromStation:route.from,toStation:route.to,
    departTime:"07:35",arriveTime:"08:05",duration:"00:30",trainCode:"G20",canBuy:buy,seats:{"二等座":text}}])?.sample;
  for(const code of ["候补","--","*","", "未知"]){
    assert(!seat(code,true));assert(!seatAvailable(code,1));
  }
  const none=seat("无",true)!,yes=seat("有",true)!,blocked=seat("5",false)!;
  assert.match(run(goal,"rail_train_search",yes)!,/^【仅记录】/);
  assert.match(run(goal,"rail_train_search",blocked,none)!,/^【仅记录】[\s\S]*有余票但不可买/);
  assert.match(run(goal,"rail_train_search",seat("1",true)!,yes)!,/^【仅记录】/);
  assert.match(run(goal,"rail_train_search",none,yes)!,/^【仅记录】/);
  assert.match(run(goal,"rail_train_search",yes,none)!,/已从无票变为可买/);
  assert.doesNotMatch(run(goal,"rail_train_search",yes,none)!,/^【仅记录】/);
  assert(!run(goal,"rail_train_search",yes,{...none,scope:"another-route"}));
  assert(!railPlan(goal.replace("2027-01-08","2027-02-30").replace(/\s/g,"")));
  assert(!railPlan(goal.replace(/\s/g,"")+"只要G20。"));
});
test("normal successful calls are metered without exhausting a default step, cost or outstanding-hold quota",()=>{
  const limits=budgetFromEnv({});
  const budget=new RunBudget(limits);
  for(let i=0;i<250;i++){budget.addStep();budget.addUsage({costUsd:1});}
  assert.equal(budget.exhausted,null);
  assert.equal(budget.steps,250);
  const ledger=new SpendLedger(":memory:","meter-only");
  try{
    for(let i=0;i<100;i++)ledger.reserve("worker");
    ledger.assertNewBatch();
    assert(ledger.canReserve());
    assert.equal(ledger.summary().all?.requests,100);
    ledger.finishOnly([]);
    assert.throws(()=>ledger.reserve("worker"));
  }finally{ledger.close();}
});
test("default inactivity timer moves with successful calls, never revives a late response or extends an explicit deadline",()=>{
  let now=0;
  const limits={...budgetFromEnv({}),maxRuntimeMs:1000};
  const idle=new RunBudget(limits,{startedAt:0,clock:()=>now});
  const capped=new RunBudget({...budgetFromEnv({RUN_MAX_RUNTIME_MS:"5000"})},{startedAt:0,clock:()=>now});
  for(let i=0;i<10;i++){
    now+=700;
    assert.equal(idle.remainingMs(),300);
    idle.progress();
    capped.progress();
  }
  assert.equal(idle.elapsedMs,7000);
  assert.equal(idle.remainingMs(),1000);
  assert.equal(capped.exhausted,"time");
  now+=1000;
  idle.progress();
  assert.equal(idle.exhausted,"time");
});
