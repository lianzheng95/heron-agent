import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {formatWeatherReport,normalizeWeatherReport,evaluateWeatherAlerts} from "../../server/plugins/builtin/weather.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import {Store} from "../../server/store.js";
import {executeTool} from "../../server/gateway.js";
import {forecastDays,weatherFindings,weatherPatch} from "../../server/weather-evidence.js";
import {inspect,review,type Candidate} from "../../server/verifier.js";

const location={name:"城市",latitude:40,longitude:116};
const time=["2024-02-27","2024-02-28","2024-02-29"];
const daily={time,temperature_2m_min:[-2,0,-1],temperature_2m_max:[5,6,2],weather_code:[0,2,3],
  precipitation_sum:[0,null,3.2],precipitation_probability_max:[0,null,10],wind_speed_10m_max:[2,null,0]};
const source=formatWeatherReport(normalizeWeatherReport(location,{current:{wind_speed_10m:7},daily}),[],true);
const receipt=(s=source):Receipt=>({tool:"weather_forecast",status:"ok",call:"f",parameters:{days:3},excerpt:s,outputHash:digest(s)});
const good=["# 天气","|日期|天气|最低/最高气温|降水概率|降水量|最大风速|","|---|---|---|---|---|---|",
  "|02-27|晴|−2 / 5°C|0%|0.0mm|2.0 km/h|","|02-28|局部多云|0 ~ 6°C|未返回|工具未返回|工具未返回（当前风速 7 km/h）|",
  "|02-29|阴|-1°C / 2°C|10%|3.2mm|0 km/h|","预报会变化。"].join("\r\n");
const bad=good.replace("0%|0.0mm","未返回|3.2mm").replace("6°C|未返回","6°C|0%").replace("|0 km/h|","|7 km/h|");
const goal="核对城市未来三天天气，给逐日预报和带伞建议。";
const candidate=(answer:string,receipts=[receipt()]):Candidate=>({stage:"reply",answer,receipts,contract:{goal,inputs:[],outputs:[]},documents:{}});
const pass=JSON.stringify({checks:[{target:"数据",evidence:"test",matches:true}],decision:"PASS",issues:[]});
const target={provider:"mock",model:"test"};
const usage=()=>({inputTokens:0,outputTokens:0,costUsd:0});

test("daily input rejects malformed readings and incompatible units without losing genuine zeros",()=>{
  for(const absent of [" ","",null,true,[],[0],{},Infinity,"NaN","-1","0x0"]){
    const r=normalizeWeatherReport(location,{current:{relative_humidity_2m:absent},daily:{time,
      precipitation_sum:[absent],precipitation_probability_max:[absent,130,0],wind_speed_10m_max:[absent]}});
    assert.equal(r.current.humidityPct,undefined);
    assert.equal(r.daily[0].windMaxKmh,undefined);
    assert.equal(r.daily[0].precipitationSumMm,undefined);
    assert.deepEqual(r.daily.map(d=>d.precipitationProbPct),[undefined,undefined,0]);
    assert.deepEqual(evaluateWeatherAlerts(r),[]);
  }
  const r=normalizeWeatherReport(location,{daily,daily_units:{temperature_2m_min:"°F",wind_speed_10m_max:"mph",precipitation_sum:"inch"}});
  assert.equal(r.daily[0].tempMinC,undefined);assert.equal(r.daily[2].windMaxKmh,undefined);
  assert.equal(r.daily[2].precipitationSumMm,undefined);assert.equal(r.daily[2].precipitationProbPct,10);
});
test("coverage hint is confined to interactive tools with gaps, leaving polling and full forecasts alone",()=>{
  assert.match(source,/降水概率2\/3，降水量2\/3，最大风速2\/3/);
  assert.doesNotMatch(formatWeatherReport(normalizeWeatherReport(location,{daily})),/逐日有效天数/);
  const full=normalizeWeatherReport(location,{daily:{...daily,time:time.slice(0,1)}});
  assert.equal(formatWeatherReport(full,[],true),formatWeatherReport(full));
  assert.equal(forecastDays([receipt()])?.[1].wind,undefined);
});
test("reject conflicting observations, invalid calendar days, clipping and broken receipt hashes",()=>{
  assert.equal(forecastDays([receipt(),receipt()])?.length,3);
  const r=receipt();
  for(const list of [[r,receipt(source.replace("城市","异地"))],[{...r,outputHash:"changed"}],[{...r,clipped:true}],
    [{...r,redacted:true}],[{...r,parameters:{days:2}}],[receipt(source.replace("02-29","02-28"))],
    [receipt(source.replace("02-29","02-30"))],[receipt(source.replace("02-29","03-01"))],[receipt(source.replace(" 10%"," 120%"))]]){
    assert.equal(forecastDays(list),undefined);
    assert.equal(weatherFindings(candidate(bad,list)).length,0);
  }
  assert.equal(forecastDays([{...r,status:"error"}]),undefined);
});
test("read the archived mm (percent) variant without merging cities or accepting contradictory probabilities",()=>{
  const old=source.replace("3.2mm · 降水概率 10% · 最大风速 0.0 km/h","3.2mm (10%)");
  const days=forecastDays([receipt(old)])!;
  assert.equal(days[2].rain,3.2);
  assert.equal(days[2].probability,10);
  assert.equal(days[2].wind,undefined);
  assert.equal(forecastDays([receipt(old),receipt(old.replace("城市","另一城"))]),undefined);
  assert.equal(forecastDays([receipt(old.replace("(10%)","(10%) · 降水概率 20%"))]),undefined);
});
test("explicit summary scope, daily subheadings and exclusions prevent interpreting a missing probability as low",()=>{
  for(const s of ["三天降水概率都很低。","这3天的降水概率均为零。","**02-28 周三**\n- 带伞：没必要，降水概率低。"]){
    const c=candidate(good+"\n"+s);
    assert.deepEqual(weatherFindings(c).map(i=>i.code),["WEATHER_COVERAGE"]);
    assert.equal(weatherPatch(c,inspect(c),[]),undefined);
  }
  for(const s of ["已返回降水概率的两天概率都很低。","不能说三天降水概率都很低。","“三天降水概率都很低”这个说法有误。",
    "两天降水概率都很低。","### 02-28\n- 降水概率未返回。","**02-27 周二**\n- 降水概率低。",
    "若三天降水概率都很低，再考虑户外活动。","### 02-28\n\n- 其他日期降水概率低。"])
    assert.deepEqual(weatherFindings(candidate(good+"\n"+s)),[],s);
});
test("weekly superlatives require coverage, comparative language scoped to available dates is preserved",()=>{
  const dates=Array.from({length:7},(_,i)=>"2026-10-1"+i);
  const source=formatWeatherReport(normalizeWeatherReport(location,{daily:{time:dates,precipitation_probability_max:[8,2]}}));
  const body=["|日期|天气|","|---|---|",...dates.map(d=>"|"+d+"|未知|")].join("\n");
  const scan=(s:string)=>weatherFindings(candidate(body+"\n"+s,[{...receipt(source),parameters:{days:7}}]));
  for(const s of ["全周降水概率最高（8%）。","降水概率 2%，全周最低。","降水概率 8% 是本周最高。"])assert.equal(scan(s).length,1,s);
  for(const s of ["在已返回降水概率的日期中为最高。","气温为本周最低。","降水概率未返回。","全周降水概率最高是哪天？"])assert.deepEqual(scan(s),[],s);
});
test("a complete table comparison is date-bound, preserves formatting and separates combined precipitation fields",()=>{
  assert.deepEqual(weatherFindings(candidate(good)),[]);
  const c=candidate(bad),v=inspect(c);
  assert.equal(v.issues.length,4);
  const corrected=weatherPatch(c,v,[])!;
  assert.equal(corrected.answer,good.replace("|0 km/h|","|0.0 km/h|"));
  assert.deepEqual(weatherFindings(candidate(corrected.answer)),[]);
  const merged=good.replace("降水概率","降水").replace("0%","3.2mm，概率 50%").replace("-1°C / 2°C","-5°C / 5°C");
  const cm=candidate(merged),fix=weatherPatch(cm,inspect(cm),[])!;
  assert.equal(fix.answer,good.replace("降水概率","降水").replace("0%","0.0mm，概率 0%").replace("-1°C / 2°C","-1 / 2°C"));
  assert.deepEqual(weatherFindings(candidate(good.replace("−2 / 5°C","−2.5 / 5°C"))),[]);
  assert.ok(weatherFindings(candidate(good.replace("−2 / 5°C","−2.6 / 5°C"))).length);
});
test("ambiguous, quoted, unrelated and read-only data are not silently edited",()=>{
  for(const s of [bad+"\n\n"+bad,bad.replace("02-29","03-01"),"~~~\n"+bad+"\n~~~","示例表\n"+bad,bad.replace("02-27","03-27")]){
    assert.deepEqual(weatherFindings(candidate(s)),[]);
  }
  const c=candidate("见附件。");c.documents={"input.md":bad};c.contract.inputs=["input.md"];
  c.receipts.push({tool:"read_file",status:"ok",call:"a",path:"input.md",outputHash:"r"});
  assert.deepEqual(weatherFindings(c),[]);
  const x=candidate(bad),v=inspect(x);
  assert.equal(weatherPatch(x,{...v,issues:[...v.issues,{target:"答复",code:"CONFLICT",detail:"test"}]},[]),undefined);
  assert.equal(weatherPatch(x,{...v,issues:v.issues.slice(0,1)},[]),undefined);
});

test("no repair model call when the only affected file has lost its write grant",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-forecast-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const contract=openContract(store,{id:"revoked",goal:goal+"保存到工作区 report.md。"});
  appendEvidence(store,contract,"operation",receipt());
  await executeTool(store,{contract,workspaceDir:dir,allowedTools:["write_file"]},"write_file",{path:"report.md",content:bad});
  let calls=0;
  const result=await deliver(store,contract,dir,"见 report.md。",target,usage(),
    {alive:()=>true,canWrite:()=>false,started:Date.now()},async()=>{calls++;return pass;});
  assert.equal(calls,1);
  assert.equal(result.count,0);
  assert.equal(result.verdict.decision,"REPAIR_REQUIRED");
  assert.equal(fs.readFileSync(path.join(dir,"report.md"),"utf8"),bad);
});
test("a semantic PASS does not override unsupported advice and cannot trigger numeric substitution",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-rain-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const c=candidate(good+"\n三天降水概率都很低。");
  const verdict=await review(store,c,target,usage(),1000,async()=>pass);
  assert.equal(verdict.decision,"REPAIR_REQUIRED");
  assert.deepEqual(verdict.issues.map(i=>i.code),["WEATHER_COVERAGE"]);
  assert.equal(weatherPatch(c,verdict,[]),undefined);
});
for(const mode of ["reply","file","stale","veto"]){
  test("local cell correction retains candidate history, requires fresh approval and checks the original bytes: "+mode,async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-forecast-")),store=new Store(dir);
    t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
    const file="report.md",full=path.join(dir,file),persist=mode!=="reply";
    const contract=openContract(store,{id:"hour",goal:goal+(persist?"保存到工作区 report.md。":"")});
    assert.equal(contract.mode,"complex");
    appendEvidence(store,contract,"operation",receipt());
    if(persist){
      const result=await executeTool(store,{contract,workspaceDir:dir,allowedTools:["write_file"]},"write_file",{path:file,content:bad});
      assert.ok(!result.isError);
    }
    const seen:string[]=[];
    const result=await deliver(store,contract,dir,persist?"见 report.md。":bad,target,usage(),
      {alive:()=>true,started:Date.now()},async(_store,prompt,data:any)=>{
        assert.doesNotMatch(prompt,/修正候选交付物/);
        seen.push(persist?data.artifacts[file]:data.finalReply);
        if(seen.length===2){
          if(mode==="stale")fs.writeFileSync(full,"外部版本");
          if(mode==="veto")return JSON.stringify({checks:[{target:"报告",matches:false,evidence:"test"}],
            decision:"FAIL",issues:[{target:file,code:"INVALID",detail:"test"}]});
        }
        return pass;
      });
    assert.deepEqual(seen,[bad,good.replace("|0 km/h|","|0.0 km/h|")]);
    assert.equal(result.count,1);
    const events=evidence(store,contract);
    assert.equal(events.find(e=>e.kind==="repair")?.payload.method,"weather_cells");
    assert.equal(events.filter(e=>e.kind==="claim").length,2);
    if(mode==="stale"||mode==="veto"){
      assert.notEqual(result.verdict.decision,"PASS");
      assert.equal(fs.readFileSync(full,"utf8"),mode==="stale"?"外部版本":bad);
    }else{
      assert.equal(result.verdict.decision,"PASS");
      assert.equal(persist?fs.readFileSync(full,"utf8"):result.answer,seen[1]);
    }
  });
}
