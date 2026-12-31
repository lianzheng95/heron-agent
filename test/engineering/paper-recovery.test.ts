import test from "node:test";
import assert from "node:assert/strict";
import {paperSelection,PaperTurn,PaperQueue} from "../../server/scholar-requests.js";
import {paperLoop} from "../lib/paper-loop.mjs";

const goal="请用 arXiv 选出 5 篇机器学习论文，写明首次提交日期";
const queries=[{query:"all:machine",limit:20}];
const batch=[...queries,{query:"all:learning"}];

test("paper selection respects explicit limits and requires a concrete selection request",()=>{
  assert.equal(paperSelection(goal),true);
  for(const limit of ["限一个查询","遇到 429 停止","不重试","做一次","不要再查","限时 2 分钟","不要等待","只查一遍","立即返回","每天执行","single request"]){
    assert.equal(paperSelection(goal+"。"+limit),false,limit);
  }
  for(const other of ["选 5 篇论文","请用 arXiv 选论文","arXiv 的 5 篇论文是什么","请用 arXiv 选出 5 篇文章"]){
    assert.equal(paperSelection(other),false);
  }
});

test("only the first remote throttle qualifies and the reserve survives a delayed wakeup",async()=>{
  const denied="arXiv HTTP 429，已暂停进一步检索",signal=new AbortController().signal;
  for(const messages of [[denied],["arXiv HTTP 503",denied],["arXiv 暂停请求"],["ok",denied]]){
    let budget=105000,waits=0;
    const turn=new PaperTurn(()=>budget,()=>true,async ms=>{waits++;budget-=ms+1;});
    messages.forEach(v=>turn.observe(v!=="ok",v));
    assert.equal(await turn.recover(60000,signal),false);
    assert.equal(waits,messages[0]===denied?1:0);
    assert.equal(await turn.recover(100,signal),false);
  }
});

test("a new 429 during the ordinary queue gap prevents a transmission",async()=>{
  let now=0;
  const q=new PaperQueue(()=>now,async gap=>{now+=gap;q.throttle("120");});
  await q.run("first",async()=>({body:"ok"}),()=>undefined);
  const res=await q.run("second",async()=>assert.fail("late cooldown ignored"),()=>undefined);
  assert.match(res.body,/120 秒，本次未联网/);
});

test("single search recovery reuses exact arguments and carries both operations into the same model turn",async t=>{
  await paperLoop(t.mock,"",async(run:any)=>{
    for(const scope of ["default","teaching"]){
      const r=await run({goal,queries,scope});
      assert.deepEqual(r.requests.map((x:any)=>x.at),[0,60000]);
      assert.equal(r.requests[0].digest,r.requests[1].digest);
      assert.deepEqual(r.ops,["error","ok"]);
      assert.deepEqual(r.toolErrors,[true,false]);
      assert.equal(r.retry,1);assert.ok(r.linked&&r.gotPaper&&r.got429);
      assert.equal(r.modelSteps,2);
    }
    // A background worker deadline no longer bounds an interactive search turn.
    const foreground=await run({goal,queries,budget:104999});
    assert.deepEqual(foreground.requests.map((x:any)=>x.at),[0,60000]);
    assert.equal(foreground.retry,1);
    assert.deepEqual(foreground.ops,["error","ok"]);
    const twice=await run({goal,queries,second:429});
    assert.deepEqual(twice.ops,["error","error"]);
    assert.equal(twice.retry,1);assert.ok(twice.got429&&!twice.gotPaper);
    assert.equal(twice.requests.length,2);
    const pair=await run({goal,queries:batch});
    assert.deepEqual(pair.ops,["error","ok"]);assert.equal(pair.retry,0);
    assert.notEqual(pair.requests[0].digest,pair.requests[1].digest);
    assert.equal(pair.requests[1].at,60000);
  });
});

test("explicit request limits, history, long waits, cancellation and access loss prevent replay",async t=>{
  await paperLoop(t.mock,"",async(run:any)=>{
    for(const item of [{goal:goal+"。只查一次"},{prior:true},{seconds:61},{code:503},{code:200},
      {during:"revoke"},{during:"cancel"}]){
      const r=await run({goal,queries,...item});
      assert.equal(r.requests.length,1,JSON.stringify(item));
      assert.equal(r.retry,0);
      assert.equal(r.gotPaper,item.code===200);
      assert.equal(r.modelSteps,item.during==="cancel"?1:2);
    }
    const blocked=await run({goal,queries:batch,code:200,during:"revoke"});
    assert.equal(blocked.requests.length,1);
    assert.deepEqual(blocked.ops,["ok","error"]);
    const normal=await run({goal,queries:batch,code:200});
    assert.deepEqual(normal.ops,["ok","ok"]);
    assert.equal(normal.requests[1].at,3100);
  });
});
