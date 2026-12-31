import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import {executeTool} from "../../server/gateway.js";
import {inspect,type Candidate} from "../../server/verifier.js";
import {forecastDays} from "../../server/weather-evidence.js";
import {spreadFindings,weatherSummaryPatch} from "../../server/weather-summary.js";

const dates=["2027-12-28","2027-12-29","2027-12-30","2027-12-31","2028-01-01","2028-01-02","2028-01-03"];
const excerpt="测试市 当前：阴\n\n未来预报：\n"+dates.map((d,i)=>"- "+d+"：阴 · "+(i-4)+"~"+(i===0?8:i+1)+"°C · 降水概率"+
  (i===0?" 0%":i===4?" 80%":"未返回")).join("\n");
const receipt:Receipt={tool:"weather_forecast",call:"c",status:"ok",parameters:{days:7},excerpt,outputHash:digest(excerpt)};
const goal="查询本周天气，给逐日温度、温差和带伞建议。";
const table=["# 七日天气","|日期|天气状况|最低/最高气温|降水概率|","|---|---|---|---|",...dates.map((d,i)=>
  "|"+d+"|阴|"+(i-4)+" ~ "+(i===0?8:i+1)+"°C|"+(i===0?"0%":i===4?"80%":"未返回")+"|")].join("\r\n");
const advice=["## 跨年安排","|日期|天气|建议|","|---|---|---|","|12-31 周五|阴|室内|",
  "|01-01 周六|阴，降水概率 80%|室内|","|01-02 周日|阴|室内|","","**穿衣**：加一件外套。","",
  "**带伞**：三天降水概率均较低，**不用带雨伞**。可以带一把折叠伞备用。"].join("\r\n");
const text=table+"\r\n"+advice;
const rank="- 降水概率 0%，全周最低。\r\n- 01-01 降水概率 80% 是本周最高。";
const wrong="- 昼夜温差约 3–15°C。";
const sample=(answer:string,receipts=[receipt]):Candidate=>({stage:"reply",contract:{goal,inputs:[],outputs:[]},answer,receipts,documents:{}});
const propose=(c:Candidate)=>weatherSummaryPatch(c,c,inspect(c),[]);
test("daily spreads use paired endpoints and protect CRLF, the original table and unrelated advice",()=>{
  const c=sample(table+"\r\n"+wrong);
  assert.deepEqual(inspect(c).issues.map(i=>i.code),["WEATHER_SPREAD"]);
  assert.match(spreadFindings(c)[0].detail,/12、5、5、5、5、5、5/);
  assert.equal(propose(c)?.answer,table+"\r\n- 按逐日表计算的昼夜温差为 5–12°C。");
  assert.deepEqual(spreadFindings(sample(table+"\n昼夜温差为 5–12°C。")),[]);
});
test("cannot infer a range from a forecast subset, unchecked column, conflicting series or quoted statement",()=>{
  for(const prefix of ["周末","明天","周一","多数日子","过去 3 天","示例：","如果","旧稿：","## 周末\n","12/29 "])
    assert.equal(spreadFindings(sample(table+"\n"+prefix+wrong)).length,0,prefix);
  for(const body of [table.replace("8°C","9°C"),table.replace("最高气温","最高体感"),table.replace("2028","2026"),table+"\n"+table])
    assert.equal(spreadFindings(sample(body+"\n"+wrong)).length,0);
  assert.equal(propose(sample(text,[receipt,{...receipt,outputHash:"bad"}])),undefined);
  const c=sample(text);c.contract.goal+="原样保留。";
  assert.equal(propose(c),undefined);
});
test("a direct data error is repaired before using the same table for a derived range",()=>{
  const c=sample(table.replace("0%|","5%|")+"\n"+wrong);
  assert.deepEqual(inspect(c).issues.map(i=>i.code),["WEATHER_VALUE"]);
  assert.equal(propose(c),undefined);
  assert.ok(spreadFindings(sample(table+"\n"+wrong)).length);
});
test("count claim uses the adjacent dated subset across a year boundary and preserves fallback",()=>{
  const c=sample(text);
  const p=propose(c)!;
  assert.equal(p.answer,text.replace("三天降水概率均较低，**不用带雨伞**。","降水概率分别为 12-31 未返回、01-01 80%、01-02 未返回。出门前请再查当天预报。"));
  assert.equal(inspect(sample(p.answer)).decision,"PASS");
  assert.equal(c.answer,text);
});
test("decline ambiguous dates, new sections, other places, changed figures or lost context",()=>{
  for(const bad of [text.replace("12-31 周五","12-31 周三"),text.replace("01-02 周日","01-03 周一"),
    text.replace("阴，降水概率 80%","阴，降水概率 40%"),text.replace("穿衣","天气"),
    text.replace("**带伞**","## 另一座城市\n**带伞**"),text.replace("建议|","城市|"),text.replace("三天","四天"),
    text.replace("**穿衣**","**明天**"),table+"\n三天降水概率都很低。"])
    assert.equal(propose(sample(bad)),undefined,bad.slice(-90));
});
test("observed rank accepts an explicit zero and limits the comparison to dates with data",()=>{
  const c=sample(table+"\n"+rank);
  assert.equal(forecastDays(c.receipts)?.[0].probability,0);
  const p=propose(c)!;
  assert.equal(p.changes.length,2);
  assert.ok(p.answer.endsWith("- 降水概率 0%，在有数据的 2 天中最低。\r\n- 01-01 降水概率 80%，在有数据的 2 天中最高。"));
  for(const bad of [rank.replace("01-01","12-29"),rank.replace("80%","30%"),rank.replace("全周最低","全周最高")])
    assert.equal(propose(sample(table+"\n"+bad)),undefined);
});
test("unmatched receipt, reviewer target or newly introduced sentence cannot confer editing authority",()=>{
  const c=sample(text),v=inspect(c);
  assert.equal(weatherSummaryPatch(c,c,{...v,decision:"FAIL"},[]),undefined);
  assert.equal(weatherSummaryPatch(c,c,{...v,issues:v.issues.map(i=>({...i,detail:"different"}))},[]),undefined);
  assert.equal(weatherSummaryPatch(c,sample(text.replace("均较低","都很低")),v,[]),undefined);
  assert.equal(weatherSummaryPatch(c,sample(text.replace("**带伞**","**雨具**")),v,[]),undefined);
});
const file="weekly.md";
test("a simple answer needs one independent approval but no model repair for a checked range",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-weather-simple-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{force:true,recursive:true});});
  const c=openContract(store,{id:"simple-weather",goal:"本周天气如何？"});
  assert.equal(c.mode,"simple");
  appendEvidence(store,c,"operation",receipt);
  let reviews=0;
  const result=await deliver(store,c,dir,table+"\n"+wrong,{provider:"test",model:"mock"},{inputTokens:0,outputTokens:0,costUsd:0},
    {alive:()=>true,started:Date.now()},async(_s,_p,input:any)=>{
      reviews++;
      assert.equal(input.allowed,undefined);
      assert.match(input.finalReply,/5–12°C/);
      return response("PASS");
    });
  assert.equal(reviews,1);
  assert.equal(result.count,1);
  assert.equal(result.verdict.decision,"PASS");
});
const response=(decision:string)=>JSON.stringify({decision,checks:[{target:file,matches:decision==="PASS",evidence:"核对逐日表"}],
  issues:decision==="PASS"?[]:[{target:file,code:"SOURCE_CHECK",detail:"核对报告的来源说明"}]});
for(const mode of ["local","combined","denied","veto","concurrent","cancel","revoked","alreadyFixed"]){
  test("review, then recheck the current candidate and commit only the approved version, "+mode,async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-weather-scope-")),store=new Store(dir);
    t.after(()=>{store.close();fs.rmSync(dir,{force:true,recursive:true});});
    const c=openContract(store,{id:"weather",goal:goal+"核对数据，把天气报告保存到工作区 "+file+"。"});
    assert.equal(c.mode,"complex");
    appendEvidence(store,c,"operation",receipt);
    const first=text+"\r\n来源待说明。";
    const name=path.join(dir,file);
    const op=await executeTool(store,{contract:c,workspaceDir:dir,allowedTools:["write_file"]},"write_file",{path:file,content:first});
    assert.ok(!op.isError);
    const initial=mode==="local"?text:first;
    let reviews=0,repairs=0,live=true,allowed=mode!=="denied",submitted="";
    const mixed=mode!=="local"&&mode!=="denied";
    const result=await deliver(store,c,dir,"见 weekly.md。",{provider:"test",model:"mock"},{inputTokens:0,outputTokens:0,costUsd:0},
      {alive:()=>live,canWrite:()=>allowed,started:Date.now()},async(_s,_p,input:any)=>{
        if(input.allowed){
          repairs++;
          assert.deepEqual(input.allowed,[file]);
          let body=initial.replace("来源待说明","来源为天气工具");
          if(mode==="alreadyFixed")body=body.replace(/^.*三天降水概率.*$/m,"按当天预报决定是否带伞。");
          return JSON.stringify({answer:"来源已核对。其余内容保持不变。",files:[{path:file,text:body}]});
        }
        reviews++;
        if(reviews===1)return response(mixed?"REPAIR_REQUIRED":"PASS");
        assert.equal(fs.readFileSync(name,"utf8"),first);
        submitted=input.artifacts[file];
        assert.ok(!submitted.includes("不用带雨伞"));
        if(mixed)assert.ok(submitted.includes("来源为天气工具"));
        if(mixed&&mode!=="alreadyFixed")assert.ok(!input.finalReply.includes("保持不变"));
        if(mode==="concurrent")fs.writeFileSync(name,"其他人的修改");
        if(mode==="cancel")live=false;
        if(mode==="revoked")allowed=false;
        return response(mode==="veto"?"FAIL":"PASS");
      });
    const ok=["local","combined","alreadyFixed"].includes(mode);
    assert.equal(reviews,mode==="denied"?1:2);
    assert.equal(repairs,Number(mixed));
    assert.equal(result.verdict.decision==="PASS",ok);
    assert.equal(fs.readFileSync(name,"utf8"),ok?submitted:mode==="concurrent"?"其他人的修改":first);
    const fixes=evidence(store,c).filter(e=>e.kind==="repair"&&e.payload.method==="weather_summary");
    assert.equal(fixes.length,Number(mode!=="denied"&&mode!=="alreadyFixed"));
    if(fixes.length)assert.equal(fixes[0].payload.weatherChanges[0].code,"WEATHER_COVERAGE");
  });
}
