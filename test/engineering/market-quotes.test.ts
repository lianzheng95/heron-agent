import assert from "node:assert/strict";
import {test,type TestContext} from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Runtime} from "../../server/runtime.js";
import {Store} from "../../server/store.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {WorkbenchService} from "../../server/workbench/service.js";
import {instructionLimits,scopedTags} from "../../server/workbench/scope.js";
import {decimalProduct,quoteScenarios} from "../../server/plugins/quote-numbers.js";
import {fxComparison} from "../../server/plugins/quote-request.js";
import {fetchFxRates,financeFxPlugin} from "../../server/plugins/builtin/finance-fx.js";
import {evidence,openContract,parseContract,type Receipt} from "../../server/quality.js";
import {reviewInput} from "../../server/verifier.js";
import {executeTool} from "../../server/gateway.js";

const brief="合同金额 12,000 欧元，请按当前 EUR/JPY 汇率折算，做 ±2%、±5% 敏感性分析，只回复 Markdown。";
const receipt:Receipt={tool:"fx_rates",status:"ok",call:"call",outputHash:"local",
  excerpt:"法币汇率（欧洲央行参考日期 2026-01-09）：\n- 1 EUR = 162.1 JPY（汇率 162.1）",
  observedAt:"2026-01-11T09:00:00Z",parameters:{date:"2026-01-10"}};

function fixture(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-fx-")),store=new Store(dir);
  const runtime=new Runtime(store,{notifier:createMemoryNotifier(),autoBackup:false});
  const service=new WorkbenchService(store),wb=service.create({scenarioId:"sales"});
  runtime.plugins.update("finance_fx",{enabled:true,config:{defaultBase:"USD",defaultQuotes:"CNY",fxApiBase:"https://93.184.216.34"}});
  t.after(()=>{runtime.stop();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const r=runtime as any;
  const tools=(message:string)=>r.getChatAgent(wb.chatSessionId,message,"").options.initialState.tools;
  return {runtime,r,store,wb,service,tools};
}

test("a single fiat conversion binds existing permissions to the quoted direction in chat and worker",async t=>{
  const {tools,wb,r,store,runtime}=fixture(t);
  const visible=tools(brief);
  assert.deepEqual(visible.map((x:any)=>x.name),["fx_rates"]);
  assert.deepEqual(visible[0].parameters.properties.base.enum,["EUR"]);
  assert.deepEqual(visible[0].parameters.properties.symbols.enum,["JPY"]);
  const task=store.createManualTask({instruction:brief,provenanceTags:scopedTags(wb)});
  r.spawnWorker=async(p:any,_t:any,_c:any,_d:any,_w:any,scope:any)=>({p,scope});
  const {p,scope}=await r.runWorker(task,"test");
  assert.deepEqual(p.allowedTools,["fx_rates"]);
  assert.deepEqual(scope.fx,{base:"EUR",target:"JPY"});
  assert.ok(tools("整理项目计划").some((x:any)=>x.name==="crypto_quote"));
  runtime.plugins.update("finance_fx",{tools:{fx_rates:false}});
  assert.equal(tools(brief).length,0);
  assert.ok((await visible[0].execute("later",{})).isError);
});

test("no inferred FX grant from quotes, additional sources, schedules, non-fiat pairs or other outputs",()=>{
  assert.equal(instructionLimits(brief).source?.fx?.base,"EUR");
  for(const extra of ["还要比较 USD/CNY","还要看看美元汇率","每天观察一次","发给销售团队","查一下银行牌价","写入工作区 a.md","需要 BTC 行情","补充上一份文件","结合个人资料","跨网站核对"]){
    assert.equal(instructionLimits(brief+extra).source?.fx,undefined,extra);
  }
  for(const msg of ["请解释“"+brief+"”","示例请求："+brief,brief.replace("EUR/JPY","BTC/USD"),brief.replace("EUR/JPY","USD/USD")]){
    assert.equal(instructionLimits(msg).source?.fx,undefined,msg);
  }
});

test("omitted FX arguments use the approved pair rather than account defaults and unauthorized pairs are denied before fetch",async t=>{
  const {store,runtime}=fixture(t),contract=openContract(store,{id:"fx",goal:brief});
  const sourceScope=instructionLimits(brief,runtime.plugins).source;
  const ctx={allowedTools:["fx_rates","crypto_quote"],sourceScope,contract};
  const urls:string[]=[];
  t.mock.method(globalThis,"fetch",async(url:string)=>{
    urls.push(String(url));return Response.json({base:"EUR",date:"2026-01-09",rates:{JPY:162.123456}});
  });
  for(const args of [{base:"USD"},{symbols:"JPY,USD"},{symbols:""},{base:null},{base:"JPY",symbols:"EUR"}]){
    assert.ok((await executeTool(store,ctx,"fx_rates",args)).isError);
  }
  assert.ok((await executeTool(store,ctx,"crypto_quote",{coins:"BTC"})).isError);
  assert.equal(urls.length,0);
  const result=await executeTool(store,ctx,"fx_rates",{date:"2026-01-10"});
  assert.ok(!result.isError,JSON.stringify(result.content));
  assert.match(urls[0],/2026-01-10\?base=EUR&symbols=JPY$/);
  const records=evidence(store,contract).filter(e=>e.kind==="operation").map(e=>e.payload);
  assert.deepEqual(records.at(-1).parameters,{base:"EUR",symbols:"JPY",date:"2026-01-10"});
  const x=reviewInput({stage:"reply",answer:"",contract:parseContract(brief),documents:{},receipts:records});
  assert.equal(x.fxComparison?.observations[0].referenceDate,"2026-01-09");
  assert.equal(x.fxComparison?.observations[0].requestedDate,"2026-01-10");
  assert.equal(x.fxComparison?.observations[0].observedAt,result.observedAt);
});

test("the conversion and both rate directions round once after applying the scenario",()=>{
  assert.equal(decimalProduct(0.1,0.2),"0.02");
  assert.equal(decimalProduct(1e-7,1e6),"0.1000000");
  assert.equal(decimalProduct(1.005,100),"100.500");
  const a=quoteScenarios(1,1.5,1);
  assert.deepEqual(a.directDown,{total:"1.49",decrease:"0.02"});
  assert.deepEqual(a.directUp,{total:"1.52",increase:"0.02"});
  assert.deepEqual(a.reciprocalUp,{total:"1.49",decrease:"0.01"});
  assert.throws(()=>quoteScenarios(1,1,100));
  assert.throws(()=>decimalProduct(1,Infinity));
});

test("independent comparison respects principal, provenance and ambiguity",()=>{
  const second={...receipt,excerpt:receipt.excerpt?.replaceAll("162.1","163.25")};
  const v=fxComparison(brief,[{...receipt,status:"error"},receipt,second])!;
  assert.equal(v.amount,12000);
  assert.deepEqual(v.observations.map(o=>[o.operation,o.rate,o.total]),[[2,162.1,"1945200.0"],[3,163.25,"1959000.00"]]);
  assert.deepEqual(v.observations[0].changes[1].directDown,{total:"1847940.00",decrease:"97260.00"});
  for(const r of [{...receipt,clipped:true},{...receipt,redacted:true},{...receipt,status:"denied" as const},
    {...receipt,excerpt:receipt.excerpt?.replace("EUR","USD")},{...receipt,excerpt:receipt.excerpt?.replace("01-09","02-31")}]){
    assert.equal(fxComparison(brief,[r]),undefined);
  }
  for(const goal of [brief+"本金 200 欧元",brief+"使用反向报价",brief.replace("欧元","日元"),brief.replace("12,000","")])
    assert.equal(fxComparison(goal,[receipt]),undefined);
});

test("FX keeps the returned reference day, exposes missing targets and refuses fabricated quotes",async t=>{
  let body:Record<string,unknown>={base:"USD",date:"2026-01-09",rates:{EUR:0.7,JPY:162.123456}};
  const f=t.mock.method(globalThis,"fetch",async()=>Response.json(body));
  const invoke=(args:any)=>financeFxPlugin.tools.find(x=>x.name==="fx_rates")!.execute({config:{fxApiBase:"https://93.184.216.34"}} as any,args);
  const r=await invoke({base:"USD",symbols:"JPY,CNY",date:"2026-01-10",amount:0.1});
  assert.match(r.content[0].text,/0.1 USD = 16\.2123456 JPY/);
  assert.match(r.content[0].text,/未返回报价 CNY/);
  assert.doesNotMatch(r.content[0].text,/EUR|Frankfurter|2026-01-10/);
  for(const args of [{symbols:"XYZ,?"},{symbols:"USD"},{amount:0},{amount:false},{date:"invalid"}])assert.ok((await invoke(args)).isError);
  assert.equal(f.mock.callCount(),1);
  for(const override of [{date:null},{base:"CNY"},{amount:"2"},{rates:{USD:1}},{rates:{CNY:" "}}]){
    const fetchImpl=async()=>Response.json({...body,...override});
    await assert.rejects(()=>fetchFxRates({base:"USD",symbols:"CNY"},{fetchImpl,skipPublicUrlCheck:true}));
  }
});

test("each crypto quote keeps its own timestamp, small change and missing fields",async t=>{
  t.mock.method(globalThis,"fetch",async()=>Response.json({
    bitcoin:{usd:90122.12345,usd_24h_change:-0.004,last_updated_at:1764561600},
    ethereum:{usd:2980,usd_24h_change:0,last_updated_at:0},
    solana:{usd:125.6,usd_24h_change:" ",last_updated_at:1e22},
  }));
  const tool=financeFxPlugin.tools.find(x=>x.name==="crypto_quote")!;
  const response=await tool.execute({config:{cryptoApiBase:"https://93.184.216.34",coingeckoApiKey:"fixture"}} as any,
    {coins:"BTC,ETH,SOL,dogecoin",vsCurrency:"USD"});
  const [label,btc,eth,sol,missing]=response.content[0].text.split("\n");
  assert.match(label,/自定义行情接口/);
  assert.match(btc,/90122\.12345 USD · 24h -0\.004%/);
  assert.ok(btc.endsWith(new Date(1764561600*1000).toISOString()));
  assert.match(eth,/24h \+0% · 更新时间未提供/);
  assert.match(sol,/24h 涨跌未提供 · 更新时间未提供/);
  assert.equal(missing,"未返回报价 dogecoin");
});
