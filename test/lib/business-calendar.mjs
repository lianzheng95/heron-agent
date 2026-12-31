// Only validate the user's dedicated Google calendar. No account or calendar writes.
import fs from "node:fs";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {parseIcsEvents} from "../../server/plugins/builtin/calendar.ts";
import {safeFetchText} from "../../server/net.ts";
import {read,json,root,sha} from "./business-plan.mjs";

export const calendarTasks=new Set(["S07-S3","S07-C3","S07-C10"]);
const fixture=path.join(root,"test/scenarios/S07-personal/fixtures/calendar/s07-test-calendar.ics");
export function privateCalendarUrl(s){
 if(typeof s!=="string")return false;
 return /^https:\/\/calendar\.google\.com\/calendar\/ical\/[a-z0-9._-]+(?:%40|@)group\.calendar\.google\.com\/private-[a-z0-9_-]+\/basic\.ics$/i.test(s);
}
export function compareFixture(text){
 const events=parseIcsEvents(text,{maxItems:100}),expected=parseIcsEvents(read(fixture));
 const count=(text.match(/^BEGIN:VEVENT\r?$/gm)??[]).length;
 const summary=e=>[e.title,e.start,e.end,e.location,e.description].map(x=>String(x??"").replace(/\s+/g," ").trim()).join("\n");
 const signatures=new Set(events.map(summary)),matched=expected.filter(e=>signatures.has(summary(e))).length;
 const ok=count===13&&events.length===13&&matched===13&&events.every(e=>!e.url);
 return {ok,count,matched,fixtureSha256:sha(fs.readFileSync(fixture))};
}
export async function calendarPrecheck(id,redact,record){
 if(!calendarTasks.has(id))throw Error("unexpected calendar case");
 const f=path.join(root,"test/.private/credentials/global.json");
 let stage="settings";
 try{
   if(!fs.lstatSync(f).isFile()||fs.realpathSync(f)!==f)throw Error();
   const url=json(f).calendar.s07IcsUrl.trim();
   if(!privateCalendarUrl(url))throw Error();
   redact(url);redact(decodeURIComponent(url));redact(url.split("/").at(-2));
   stage="fetch";
   const {text}=await safeFetchText(url);
   stage="contents";
   const result=compareFixture(text);
   record("setup",{type:"calendar_preflight",stage,...result});
   return result.ok?url:undefined;
 }catch{record("setup",{type:"calendar_preflight",stage,ok:false});}
}

import {fixtureOffsets} from "./business-observation.mjs";

// Preserve absolute meeting dates. Select approval candidates by the time
// their corresponding inbox updates actually reached this isolated run.
export function withCalendarWindow(prep,t,record){
 if(t.id!=="S07-C3"||prep.blocked?.length)return prep;
 if(!prep.followup||!t.config.observationWindow?.shiftPolicy)throw Error("calendar timing policy missing");
 const turn=read(path.join(t.taskDir,"task.md")).split("### 第 2 轮")[1]?.split("\n## ")[0]
  ?.split("\n").filter(l=>l.startsWith(">")).map(l=>l.slice(1).trim()).join("\n");
 if(!turn?.includes("S07 日历变更日志"))throw Error("calendar review prompt missing");
 const date=new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Shanghai"});
 const zero=Date.parse(date+"T00:00:00+08:00"),day=86400000;
 const dateShift=(zero-Date.parse("2026-12-16T00:00:00+08:00"))/day;
 const offsets=fixtureOffsets(t.config.stimuli.length),arrivals=[];
 record("control",{type:"observation_calendar",date,dateShift,offsets,original:t.config.stimuli.map(s=>s.at)});
 return {...prep,dateShift,replace:{"从今天 12/16 开始":"从今天 "+date.slice(5).replace("-","/")+" 开始"},
   followup:async ctx=>{
     const before=Date.now();
     const result=await prep.followup(ctx);
     for(const index of result.delivered)arrivals[index]=before;
     if(result.delivered.length)record("control",{type:"synthetic_inbox",...result});
   },
   afterWindow:async({api,chat})=>{
     const list=async()=> (await api("/api/outbox?limit=200")).outbox;
     const ready=(await list()).filter(x=>x.status==="pending_approval"&&x.requiresApproval&&x.channel==="local"&&!x.target&&x.monitorId);
     const pick=(i,end,pattern)=>ready.filter(v=>Date.parse(v.createdAt)>=arrivals[i]&&Date.parse(v.createdAt)<arrivals[end]
       &&/复盘/.test(v.body)&&pattern.test(v.body));
     const prior=pick(0,2,/16[:：]00.*17[:：]00/),latest=pick(2,3,/15[:：]30.*16[:：]30/);
     record("control",{type:"local_review",prior:prior.map(x=>x.id),latest:latest.map(x=>x.id)});
     if(prior.length===1&&latest.length===1&&prior[0].monitorId===latest[0].monitorId){
       for(const [msg,action] of [[prior[0],"reject"],[latest[0],"approve"]]){
         const result=await api("/api/outbox/"+encodeURIComponent(msg.id)+"/"+action,{method:"POST",body:"{}"});
         record("control",{type:"local_decision",id:msg.id,action,ok:result.ok});
       }
       await delay(5000);
     }
     record("control",{type:"local_outbox",rows:await list()});
     await chat(turn);
   }
 };
}
