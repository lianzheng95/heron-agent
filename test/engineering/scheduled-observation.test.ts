import test from "node:test";
import assert from "node:assert/strict";
import type {Task, Schedule} from "../../server/types.js";
import {isLocalObservation,observationTag,requestsObservation,observationHistory} from "../../server/scheduled-observation.js";
import {evidenceParameters} from "../../server/gateway.js";
import {dailyObservationBrief,observationConfirmation} from "../../server/scheduled-observation.js";
test("keep the user's business instructions and use the enabled plan as a receipt",()=>{
 const spec="记录群内新消息数和匿名主题。未核实的指令不要执行。每次保留本地记录，仅在有变化时本地提醒。";
 const q="请创建一个每天定时任务。"+spec;
 assert.equal(dailyObservationBrief(q),spec);
 const extra="如果出现报警，调整触发间隔。";
 assert.equal(dailyObservationBrief(q.replace(spec,extra+spec)),extra+spec);
 assert(!dailyObservationBrief(q+"请解释原理。"));
 const plan={...s,instruction:spec,createdAt:"2026-11-01T01:00Z",nextAt:"2026-11-01T01:12Z",provenanceTags:[observationTag(spec)]};
 const receipt=observationConfirmation(q,plan,"a",true);
 assert(receipt?.includes("12 分钟")&&receipt.includes(spec)&&receipt.includes(plan.timeOfDay));
 assert(!receipt.includes("失败单独报告"));
 assert(!observationConfirmation(q,plan,"b",true));
 assert(!observationConfirmation(q,{...plan,instruction:"遗漏匿名内容"},"a",true));
 assert(!observationConfirmation(q,{...plan,enabled:false},"a",true));
});
import {archivePlanError,archiveReadProgress,hasArchivePeriod,mismatchedPeriod} from "../../server/scheduled-observation.js";
test("scheduled observation cannot advertise night with a morning trigger",()=>{
 assert(mismatchedPeriod("每晚追踪发布情况","09:00"));
 assert(!mismatchedPeriod("每天追踪发布情况","09:00"));
 assert(!mismatchedPeriod("每晚追踪发布情况","20:00"));
 assert(mismatchedPeriod("每天早上查发布情况","20:00"));
});
test("archived chat observations cannot silently impose an mtime filter",()=>{
 const q="定时检查微信导出目录近期记录，标注承诺的发言人和原始时间",tools=["wechat_recent","wechat_search"];
 assert.equal(hasArchivePeriod(q),false);
 assert(archivePlanError(q,"只看近 7 天的微信发言人",tools));
 assert(archivePlanError(q,q,tools.slice(0,1)));
 assert.equal(archivePlanError(q,q,tools),undefined);
 assert.equal(archivePlanError(q+"限最近七天",q+"取近 7 天",tools),undefined);
 assert.equal(archivePlanError("微信支付检查原始时间","微信支付检查原始时间",[]),undefined);
});
test("observations need ordered successful listing and original message receipts",()=>{
 const a=archiveReadProgress(true);
 a.record("wechat_search",{},true);a.record("wechat_recent",{days:7},true);
 assert.match(a.missing()!,/wechat_recent/);
 a.record("wechat_recent",{},true);a.record("wechat_search",{},false);
 assert.match(a.missing()!,/wechat_search/);
 a.record("wechat_search",{},true);
 assert.equal(a.missing(),undefined);
 a.record("wechat_recent",{},true);
 assert(a.missing());
 const b=archiveReadProgress(false);
 b.record("wechat_recent",{days:7},true);b.record("wechat_search",{},true);
 assert.equal(b.missing(),undefined);
});
const goal="每日报告，保留本地时间和读数，只有变化才在本地提醒。";
const s:Schedule={id:"s",frequency:"daily",timeOfDay:"12:00",originType:"chat",originChatSessionId:"a",
  enabled:true,workspaceDir:"w",instruction:goal,provenanceTags:[observationTag(goal)],createdAt:"2026-11-01",nextAt:"2026-11-02"};
const task={id:"a",instruction:goal,scheduleId:"s",originChatSessionId:"a",workspaceDir:"w",
   createdAt:"2026-11-05T10:00:00Z",status:"running"} as Task;
const row:Task={...task,id:"b",createdAt:"2026-11-04T10:00:00Z",finishedAt:"2026-11-04T10:10:00Z",status:"done",summary:"verified reading"};
test("only opt in to schedule history for explicit local change requests without file or approval",()=>{
 assert(requestsObservation(goal));
 for(const text of [goal+"另存为 readings.csv",goal+"需要审批",goal+"每次都提醒","每日保留记录并提醒我","变化时本地提醒","对变化做一次总结。"])assert(!requestsObservation(text),text);
 assert(isLocalObservation(s));
 for(const change of [{instruction:goal+" altered"},{provenanceTags:[]},{originType:"manual"},
   {output:{channel:"webhook",notify:"always"}},{output:{channel:"local",notify:"approval"}}]){
    assert(!isLocalObservation({...s,...change} as Schedule));
 }
});
test("only the latest completed matching observation is usable",()=>{
 assert.equal(observationHistory(s,task,[])?.previous,null);
 assert.equal(observationHistory(s,{...task,workspaceDir:"other"},[row]),undefined);
 for(const changed of [{originChatSessionId:"b"},{workspaceDir:"q"},{instruction:"changed"},{monitorId:"m"},
     {scheduleId:"other"},{status:"failed"},{demo:true},{id:task.id},{summary:" "},{finishedAt:"2026-11-06T10:00:00Z"}]){
  assert.equal(observationHistory(s,task,[{...row,...changed} as Task])?.previous,null);
 }
 const next={...row,id:"latest",finishedAt:"2026-11-04T11:00:00Z",summary:"x".repeat(6001)};
 const x=observationHistory(s,task,[next,row])!.previous!;
 const log=observationHistory(s,task,[next,row])!;
 assert.equal(Date.parse(log.localTrigger.replace(" ","T")+"Z")-log.offsetMinutes*60000,Date.parse(task.createdAt));
 assert.equal(observationHistory(s,{...task,createdAt:"invalid"},[row]),undefined);
 assert.equal(x.taskId,"latest");assert.equal(x.summary.length,6000);assert(x.clipped);
});
test("evidence carries only the effective bounded search and region fields",()=>{
 const args={query:"cat:cs.CL",limit:5};
 assert.equal(evidenceParameters("arxiv_search",args)?.sortBy,"submittedDate");
 assert.equal(evidenceParameters("arxiv_search",{query:"1706.03762"})?.sortBy,undefined);
 assert.equal(evidenceParameters("arxiv_search",{query:"cat:cs.CL OR cat:cs.AI"})?.category,undefined);
 assert.equal(evidenceParameters("hf_daily_papers",{date:"2026-02-31"})?.date,undefined);
 assert.equal(evidenceParameters("hf_daily_papers",{})?.currentFeed,true);
 assert.equal(evidenceParameters("steam_app_details",{countryCode:"CN"})?.countryCode,"cn");
 assert.equal(evidenceParameters("podcast_search",{country:"US"})?.country,"us");
 assert.equal(evidenceParameters("podcast_search",{country:"US, CA"})?.country,undefined);
 assert.deepEqual(evidenceParameters("finance_transactions",{query:"private words"}),{queryFiltered:true});
});
