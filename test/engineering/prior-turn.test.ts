import assert from "node:assert/strict";
import test from "node:test";
import {priorTurn,followUpChecks} from "../../server/prior-turn.js";
import type {ChatMessage} from "../../server/types.js";
import {reviewInput,type Candidate} from "../../server/verifier.js";
import {repairRequest} from "../../server/repair-input.js";

const msgs:ChatMessage[]=[
  {sessionId:"a",id:"1",role:"user",text:"筛选 80 元以上支出",createdAt:"2026-01-01"},
  {sessionId:"a",id:"2",role:"assistant",text:"记录为 80 元（凭据标记）",createdAt:"2026-01-02",thinking:"private"},
  {sessionId:"a",id:"3",role:"user",text:"只保留严格超过 80 元的，说明差异来自哪笔。",createdAt:"2026-01-03"}
];
const before=(rows:ChatMessage[])=>priorTurn(rows,"3","a",s=>s.replace("凭据标记","[redacted]"));
test("verifier and revision receive the same scoped question, without reasoning or secrets",()=>{
 const prior=before(msgs);
 assert(prior);assert.equal(prior.user,msgs[0].text);
 assert(!JSON.stringify(prior).includes("private"));assert(!JSON.stringify(prior).includes("凭据标记"));
 const x:Candidate={answer:"0",receipts:[],documents:{},stage:"reply",
   contract:{goal:msgs[2].text,inputs:[],outputs:[],executionDate:"2026-01-03"},priorTurn:prior};
 assert.deepEqual(reviewInput(x).priorTurn,prior);
 assert.deepEqual(repairRequest(x,[],[]).input.priorTurn,prior);
});
test("unrelated and cross-session messages do not become review context",()=>{
 assert.equal(before(msgs.slice(1)),undefined);
 assert.equal(before([...msgs.slice(0,2),{...msgs[2],text:"今天有雨吗"}]),undefined);
 for(const change of [{sessionId:"z"},{taskCard:{}},{role:"system"},{context:{apiConnectionId:"x"}},{references:[{}]}])
   assert.equal(before([msgs[0],{...msgs[1],...change} as ChatMessage,msgs[2]]),undefined);
 assert.equal(before([msgs[0],{...msgs[1],text:"x".repeat(3201)},msgs[2]])?.clipped,true);
});

test("source inference checks need explicit continuity and a completed read, with no prior tool payload",()=>{
 const tools=[{id:"op",name:"github_repo_releases",status:"done" as const,output:"private evidence",input:"private query"}];
 for(const text of ["就该版本说明回归方案。","沿用这批记录，求极差并解释。","按这次结果算节省额。","对刚才这两个能否作出判断？"]){
   const prior=before([msgs[0],{...msgs[1],tools},{...msgs[2],text}]);
   assert.match(prior!.checks!.join(""),/回归步骤/);
   assert.doesNotMatch(JSON.stringify(prior),/private/);
 }
 for(const text of ["就该版本改成无序列表。","忽略刚才的内容，请解释另一个问题。","今天的版本能否发布？","另一个问题，解释这次降雨。"])
   assert.equal(followUpChecks(text,tools),undefined);
 for(const change of [{status:"error" as const},{name:"write_file"},{name:"constructor"}])
   assert.equal(followUpChecks("就该版本说明验证步骤。",[{...tools[0],...change}]),undefined);
 for(const change of [{model:"other"},{provider:"other"}])
   assert.equal(before([msgs[0],{...msgs[1],tools,context:change} as ChatMessage,{...msgs[2],text:"用该版本解释。"}]),undefined);
});
