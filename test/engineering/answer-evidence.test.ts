import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {answerCorrection} from "../../server/answer-evidence.js";
import {billDisplay} from "../../server/bill-review.js";
import {inspect,type Candidate} from "../../server/verifier.js";
import {appendEvidence,digest,evidence,openContract,type Receipt} from "../../server/quality.js";
import {deliver} from "../../server/delivery.js";
import {weatherSummaryPatch,periodFindings} from "../../server/weather-summary.js";
import {executeTool} from "../../server/gateway.js";

const receipt=(tool:string,excerpt:string):Receipt=>({tool,call:digest(excerpt),status:"ok",excerpt,outputHash:digest(excerpt)});
function make(goal:string,answer:string,receipts:Receipt[]):Candidate{
  return {stage:"reply",contract:{goal,inputs:[],outputs:[]},documents:{},answer,receipts};
}
const start="2026-04-01",end="2026-04-04",days=[start,"2026-04-02","2026-04-03",end];
const metric=["steps","sleep","resting_hr"] as const;
const title=["每日步数","睡眠时长","静息心率"],unit=["步","小时","bpm"];
function activity(values=[[6500,8000,5900,6200],[7,6,5.6,6],[68,72,72,74]]){
  const goal="请只用这份数据，核对 Apple Health 2026-04-01 至 2026-04-04 的三项日均值。近 2 天与前 2 天的趋势如何？";
  const answer="- 三项指标同向移动：步数、睡眠减少，静息心率增加。不能说明因果。\r\n"+
    "1. 步数和睡眠降低，静息心率升高，三项方向一致。";
  return make(goal,answer,metric.map((m,i)=>{
    const raw="Apple Health「"+title[i]+"」\n"+days.map((d,j)=>"- "+d+"："+values[i][j]+" "+unit[i]).join("\n");
    return {...receipt("health_metrics",raw),healthRead:{metric:m,start,end,snapshot:"sample",requested:[...metric],recorded:4,first:start,last:end}};
  }));
}
const arrival="我们 4 点半到，先过去等。";
function chat(text=arrival){
  const raw="节选\n消息 1\n[2026-04-01 09:01:00] 小何\n"+text+"\n\n消息 2\n[2026-04-01 09:20:00] 小马\n订好了，17:00。";
  return make("从微信导出记录里核对周日聚餐的参加情况和最终时间，说明依据。只根据导出记录，输出 Markdown，≤200 字。",
    "**最终时间**：17:00\r\n参加者有小马、小何。\r\n\r\n**群回复草稿**\r\n> 准时见。",
    [{...receipt("wechat_recent",raw),wechatPage:{version:digest(raw),headers:[3,7],range:{offset:0,total:2}}}]);
}
const file="sample.csv";
function billing(){
  const month="2026-04",expense={count:2,cents:31050},income={count:1,cents:1000},neutral={count:0,cents:0};
  const r={...receipt("alipay_summary","支付宝流水"),parameters:{month},billTotals:{expense,income,neutral,month,netCents:-30050}};
  const doc=["交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注",
    "2026-04-01 09:33:00,电器,甲,/,商品,支出,210.50,信用卡,交易成功,a,b,/",
    "2026-04-02 09:33:00,餐饮,乙,/,商品,支出,100,信用卡,交易成功,c,d,/",
    "2026-04-03 09:33:00,电器,甲,/,退款,收入,10,信用卡,退款成功,e,f,/"].join("\n");
  const x=make("请只读分析 2026 年 4 月支付宝账单，核对单笔 ≥100 元的大额支出清单（日期、交易对方、商品说明、金额、支付方式），提出省钱建议。",
    "## 建议\n1. 信用卡支出合计 ￥310.50。信用卡下月应还 310.50 元。\n2. 会员费可另查。",
    [r,{...receipt("read_file",doc),hash:digest(doc),complete:true,path:file}]);
  x.documents[file]=doc;
  return x;
}

test("review directions only for complete consecutive samples, not outcomes, quoted speech or a third period",()=>{
  const x=activity(),e=answerCorrection(x)!;
  assert.deepEqual(e.lines,[1,2]);assert.equal(e.answer.split("方向并不相同").length,3);
  assert.ok(e.answer.includes("不能说明因果。\r\n"));
  assert.equal(answerCorrection(activity([[2000,100,100,10],[6,7,4,5],[72,72,71,70]])),undefined);
  assert.equal(answerCorrection(activity([[1,1,1,1],[7,7,4,5],[72,72,76,79]])),undefined);
  for(const prefix of ["误以为，","- 假设，","## 原文\n","- 目标变化，","- 上月，","- 举例，"])
    assert.equal(answerCorrection({...x,answer:prefix+x.answer.split("\r")[0].slice(2)}),undefined);
  for(const extra of [{recorded:3},{snapshot:"later"},{start:end},{metric:"sleep" as const}]){
    const y=activity();Object.assign(y.receipts[0].healthRead!,extra);
    assert.equal(answerCorrection(y),undefined);
  }
  for(const date of ["近 3 天与前 3 天","近 2 天（04-01～04-02）与前 2 天（04-03～04-04）"])
    assert.equal(answerCorrection({...x,contract:{...x.contract,goal:x.contract.goal.replace("近 2 天与前 2 天",date)}}),undefined);
});

test("quote an earlier arrival without converting the clock or rewriting the separate outgoing draft",()=>{
  const x=chat(),e=answerCorrection(x)!;
  assert.equal(e.answer,x.answer.replace("17:00","17:00\r\n- 小何在 04-01 09:01 说“"+arrival+"”"));
  for(const s of ["可能"+arrival,arrival+" 别告诉大家。","小何 4:30 到，先去等。",arrival+"改到下周。",arrival+"\n取消。"])
    assert.equal(answerCorrection(chat(s)),undefined);
  for(const goal of ["不要透露到达时间","仅列最终时间","还要核对周一安排","匿名处理","不要引用原话"])
    assert.equal(answerCorrection({...x,contract:{...x.contract,goal:x.contract.goal+goal}}),undefined);
  for(const answer of [x.answer.replace("小何","小秦"),x.answer.replace("17:00","16:00"),"小何先到。\n"+x.answer])
    assert.equal(answerCorrection({...x,answer}),undefined);
  x.receipts[0].wechatPage!.range!.total=3;assert.equal(answerCorrection(x),undefined);
});

test("exact source totals and payment method are required before withdrawing a repayment inference",()=>{
  const x=billing(),a=answerCorrection(x)!;
  assert.match(a.answer,/支出合计 ￥310.50。.*不能据此确定应还金额/);
  assert.ok(a.answer.endsWith("2. 会员费可另查。"));
  for(const answer of [x.answer.replace("310.50 元","300.50 元"),x.answer.replace("￥310.50","￥30"),
    x.answer.replace("信用卡下月","花呗下月"),x.answer.replace("信用卡下月","如果信用卡下月"),x.answer.replace("应还","可能应还")])
    assert.equal(answerCorrection({...x,answer}),undefined);
  for(const s of ["还款日","分期金额","应还 310.50 元"]){
    const y=billing();y.documents[file]+="\n"+s;
    y.receipts[1].hash=digest(y.documents[file]);assert.equal(answerCorrection(y),undefined);
  }
  x.receipts[1].complete=false;assert.equal(answerCorrection(x),undefined);
  const y=billing();y.documents[file]+=".";assert.equal(answerCorrection(y),undefined);
  const z=billing();z.receipts[0].billTotals!.income.count++;assert.equal(answerCorrection(z),undefined);
});

for(const [name,makeCase] of [["health",activity],["chat",chat],["bill",billing]] as const){
  test(name+" correction is idempotent, preserves receipts, rejects denial and never publishes an unapproved revision",async t=>{
    const x=makeCase(),e=answerCorrection(x)!;
    assert.equal(inspect(x).decision,"REPAIR_REQUIRED");
    assert.equal(answerCorrection({...x,answer:e.answer}),undefined);
    for(const patch of [{outputHash:"bad"},{status:"error" as const},{clipped:true},{redacted:true}]){
      assert.equal(answerCorrection({...x,receipts:[{...x.receipts[0],...patch},...x.receipts.slice(1)]}),undefined);
    }
    assert.equal(answerCorrection({...x,stage:"execution"}),undefined);
    assert.equal(answerCorrection({...x,actions:[{tool:"notify"}]}),undefined);
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-ans-")),store=new Store(dir);
    t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
    for(const [n,s] of Object.entries(x.documents))fs.writeFileSync(path.join(dir,n),s);
    for(const mode of ["PASS","UNVERIFIED","REPAIR_REQUIRED"]){
      const c=openContract(store,{goal:x.contract.goal,sessionId:store.createChatSession().id,id:name+mode});
      for(const r of x.receipts)appendEvidence(store,c,"operation",r);
      const reviews:string[]=[];
      const result=await deliver(store,c,dir,x.answer,{provider:"test",model:"stub"},{costUsd:0,inputTokens:0,outputTokens:0},
        {started:Date.now(),alive:()=>true},async(_s,_p,input:any)=>{
          if("issues" in input)return JSON.stringify({answer:x.answer});
          reviews.push(digest(input.finalReply));
          return JSON.stringify({decision:mode,checks:[{target:"答复",matches:mode==="PASS",evidence:"synthetic"}],
            issues:mode==="PASS"?[]:[{code:"CHECK",target:"答复",detail:"未核实"}]});
        });
      assert.deepEqual(reviews,[digest(e.answer)],name+" "+mode);
      const log=evidence(store,c);
      const a=log.find(l=>l.kind==="action"&&l.payload.tool==="answer_evidence")!;
      assert.equal(a.payload.before,digest(x.answer));assert.equal(a.payload.after,digest(e.answer));
      assert.ok(log.some(v=>v.kind==="claim"&&v.payload.answerHash===a.payload.before));
      assert.equal(result.answer===e.answer,mode==="PASS");assert.equal(result.verdict.decision==="PASS",mode==="PASS");
      assert.equal(log.filter(v=>v.kind==="operation").length,x.receipts.length);
    }
  });
}

const raw="当地 当前：晴\n\n未来预报：\n- 2026-04-01：晴 · 4~21°C\n- 2026-04-02：晴 · 5~22°C";
test("currency padding preserves integers, conditional language, quotes and does not accept an unbalanced split",()=>{
  const x=billing();x.contract.goal+="请直接回复 Markdown。";
  x.answer="合计 ¥30.50（餐饮 10 + 文具 20.5）。\r\n净额为 ¥0。\r\n商品叫“合计 ¥123”。\n"+
    "餐饮支出 ¥10.00 来自 2、3、5 三笔。\n另外 ¥7.00 来自 2、3 两笔。\n门槛 ¥50，2 人。";
  const edit=billDisplay(x)!;
  assert.equal(edit.amounts,6);
  assert.equal(edit.answer,x.answer.replace("餐饮 10","餐饮 10.00").replace(" 20.5）"," 20.50）")
    .replace("¥0。","¥0.00。").replace("2、3、5","2.00、3.00、5.00"));
  assert.equal(billDisplay({...x,answer:edit.answer}),undefined);
  assert.equal(billDisplay({...x,contract:{...x.contract,goal:x.contract.goal+"金额用整数。"}}),undefined);
  assert.equal(billDisplay({...x,receipts:[{...x.receipts[0],clipped:true}]}),undefined);
});
test("zero rain volume does not imply certainty, preserve changed advice outside the original sentence",()=>{
  const dates=Array.from({length:7},(_,i)=>"2026-04-0"+(i+1));
  const raw="当地 当前：晴\n\n未来预报：\n"+dates.map((d,i)=>"- "+d+"：晴 · 4~21°C · 降水 0.0mm · 降水概率 "+(i===2?6:0)+"%").join("\n");
  const table="|日期|天气|\n|---|---|\n"+dates.map(d=>"|"+d+"|晴|").join("\n");
  const r={...receipt("weather_forecast",raw),parameters:{days:7}};
  const x=make("查询七天天气预报，说明预报不确定性。",table+"\n这个周末没有雨雪。原建议。",[r]);
  const v=inspect(x);
  assert.deepEqual(v.issues.map(i=>i.code),["WEATHER_OUTLOOK"]);
  const next={...x,answer:x.answer.replace("原建议","建议出门再查询")};
  assert.equal(weatherSummaryPatch(x,next,v,[])?.answer,next.answer.replace("没有雨雪","预计无明显雨雪"));
  assert.equal(weatherSummaryPatch(x,{...x,answer:x.answer.replace("这个周末","本周末")},v,[]),undefined);
  for(const t of ["如果这个周末没有雨雪","预计这个周末没有雨雪","上周末没有雨雪","这个周末降水概率 0–6%"])
    assert.equal(periodFindings({...x,answer:x.answer.replace("这个周末没有雨雪",t)}).length,0);
  for(const other of [raw.replace("6%","0%"),raw.replace("降水概率 6%","降水概率未返回"),raw.replace("0.0mm","3.0mm")])
    assert.equal(periodFindings({...x,receipts:[{...r,excerpt:other,outputHash:digest(other)}]}).length,0);
});
const weather={...receipt("weather_forecast",raw),parameters:{days:2}};
const daily="|日期|天气|最低/最高气温|\n|---|---|---|\n|04-01|晴|4/21°C|\n|04-02|晴|5/22°C|";
const report=daily+"\n\n|日期|出行建议|\n|---|---|\n|04-01 周三|可散步；下午气温约 17°C，留意变化。|";
const pathName="forecast.md",weatherGoal="用天气工具核对未来两天天气预报和出行建议，保存到工作区 forecast.md。";
test("daily observations do not establish a specific hour, preserve conditional thresholds and suggested times",()=>{
  const x=make("用天气工具获取逐日天气预报。",report,[weather]);
  const p=weatherSummaryPatch(x,x,inspect(x),[])!;
  assert.equal(p.answer,report.replace("下午气温约 17°C","下午气温未单独提供"));
  assert.equal(periodFindings({...x,answer:p.answer}).length,0);
  for(const s of ["下午 14:00 出门","若下午气温约 17°C","下午最高 17°C 以上再出门","示例，下午气温约 17°C",
    "当日最高 21°C","“中午 17°C”","当前实测 17°C","下午气温约 17°C，属于估算"])
    assert.equal(periodFindings({...x,answer:report.replace("下午气温约 17°C",s)}).length,0,s);
  for(const answer of [report.replace("周三","周四"),report.replace("出行建议","历史记录"),report.replace("04-01 周三","04-08")])
    assert.equal(periodFindings({...x,answer}).length,0);
  for(const receipts of [[weather,receipt("read_file","raw")],[{...weather,outputHash:"stale"}],[{...weather,clipped:true}]])
    assert.equal(periodFindings({...x,receipts}).length,0);
});
for(const decision of ["PASS","UNVERIFIED"]){
  test("hourly claim in an approved-for-edit file remains pending until independent review "+decision,async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-day-")),store=new Store(dir);
    t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
    const c=openContract(store,{id:"weather",goal:weatherGoal,sessionId:store.createChatSession().id});
    appendEvidence(store,c,"operation",weather);
    const action=await executeTool(store,{contract:c,workspaceDir:dir,allowedTools:["write_file"]},"write_file",{path:pathName,content:report});
    assert.ok(!action.isError);
    const body=()=>fs.readFileSync(path.join(dir,pathName),"utf8");
    const seen:string[]=[];
    const result=await deliver(store,c,dir,"请查看 forecast.md。",{provider:"local",model:"fixture"},{inputTokens:0,outputTokens:0,costUsd:0},
      {alive:()=>true,started:Date.now(),canWrite:()=>true},async(_s,_p,input:any)=>{
        assert.equal(body(),report);
        assert.ok(input.artifacts);
        seen.push(input.artifacts[pathName]);
        const ok=seen.length===1||decision==="PASS";
        return JSON.stringify({decision:ok?"PASS":"UNVERIFIED",checks:[{target:pathName,matches:ok,evidence:"synthetic"}],
          issues:ok?[]:[{target:pathName,code:"VETO",detail:"待核对"}]});
      });
    assert.deepEqual(seen,[report,report.replace("下午气温约 17°C","下午气温未单独提供")]);
    assert.equal(body(),decision==="PASS"?seen[1]:report);assert.equal(result.verdict.decision,decision);
  });
}
