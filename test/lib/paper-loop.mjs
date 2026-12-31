// Full chat tool loop with a scripted model and a local Atom response.
// No provider, credentials or direct service requests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {setImmediate as flush} from "node:timers/promises";
import {fauxAssistantMessage as reply,fauxText as text,fauxToolCall as call,fauxProvider} from "@earendil-works/pi-ai";

const xml="<feed><entry><id>https://arxiv.org/abs/2612.00001v1</id><title>Cooldown fixture</title>"+
  "<published>2026-12-13T10:00:00Z</published><summary>Simulated paper only.</summary></entry></feed>";
const hash=value=>createHash("sha256").update(value).digest("hex");
// The gateway holds a process-wide queue and cache across test contexts.
let clock=0;

export async function paperLoop(mock,folder,run){
  const source=name=>import(pathToFileURL(path.resolve(folder,"server",name+".ts")).href);
  const [{Store},{Runtime},{WorkbenchService},{createMemoryNotifier},{openContract,evidence},{withHarnessTrace},{closeOfficeDb}]=
    await Promise.all(["store","runtime","workbench/service","outbox","quality","harness","apps/db"].map(source));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-paper-"));
  const store=new Store(dir),rt=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
  const original=process.env.RUN_MAX_RUNTIME_MS;
  try{
    mock.timers.enable({apis:["Date","setTimeout"],now:Math.max(clock,Date.now())});
    let handler;
    mock.method(globalThis,"fetch",async input=>handler(input));
    let seq=0;
    return await run(async({goal,queries,code=429,second=200,seconds=60,during="",budget=115000,scope="teaching",prior=false})=>{
      mock.timers.tick(700000);
      process.env.RUN_MAX_RUNTIME_MS=String(budget);
      const start=Date.now();
      rt.plugins.update("arxiv",{enabled:true});
      const sessionId=scope==="default"?store.createChatSession().id:new WorkbenchService(store).create({scenarioId:scope}).chatSessionId;
      const contract=openContract(store,{id:"sample-"+(++seq),sessionId,goal});
      const agent=rt.getChatAgent(sessionId,goal,"",undefined,{contract,workspaceDir:store.defaultFilesDir(),
        priorHistory:prior?[{role:"user",content:"先前问题"}]:[]});
      const o=agent.options;
      assert.ok(o.initialState.tools.some(t=>t.name==="arxiv_search"));
      const messages=[reply(queries.map(q=>call("arxiv_search",structuredClone(q))),{stopReason:"toolUse"}),reply([text("结束")])];
      const events=[],seen=[],requests=[];
      o.initialState.model=fauxProvider().getModel();o.getApiKey=undefined;
      o.streamFn=(_,ctx)=>{
        seen.push(JSON.stringify(ctx.messages));
        const message=messages.shift();assert.ok(message);
        return (async function*(){yield {type:"done",message};})();
      };
      handler=input=>{
        const url=new URL(input);
        requests.push({at:Date.now()-start,host:url.hostname,digest:hash(url.href)});
        const status=requests.length===1?code:second;
        return new Response(status===200?xml:null,{status,headers:{"Retry-After":String(seconds)}});
      };
      let finished=false,failure;
      const task=withHarnessTrace(e=>events.push(e),()=>agent.prompt(goal)).catch(e=>{failure=e;}).finally(()=>{finished=true;});
      for(let i=0;i<100&&!finished&&!events.some(e=>e.type==="tool_execution_end");i++)await flush();
      await flush();
      if(during==="revoke")rt.plugins.update("arxiv",{enabled:false});
      if(during==="cancel")agent.abort();
      const boundary=code===429?60000:3100;
      mock.timers.tick(boundary-1);
      await flush();
      assert.ok(requests.length<=1);
      mock.timers.tick(1);
      for(let i=0;i<100&&!finished;i++)await flush();
      assert.ok(finished,"tool loop did not settle");
      await task;
      if(failure&&during!=="cancel")throw failure;
      assert.ok(requests.every(r=>r.host==="export.arxiv.org"));
      const ends=events.filter(e=>e.type==="tool_execution_end");
      const starts=events.filter(e=>e.type==="tool_execution_start");
      const ops=evidence(store,contract).filter(e=>e.kind==="operation").map(e=>e.payload.status);
      return {eligible:!!o.paperRetry,requests:requests.map(({at,digest})=>({at,digest})),ops,
        modelSteps:seen.length,offered:hash(JSON.stringify(events.find(e=>e.type==="prompt").tools)),
        toolErrors:ends.map(e=>e.isError),retry:starts.filter(e=>e.origin==="paper_retry").length,
        linked:starts.length===2&&starts[1].parentToolCallId===starts[0].toolCallId&&ends[1]?.parentToolCallId===starts[0].toolCallId,
        gotPaper:!!seen[1]?.includes("Cooldown fixture"),got429:!!seen[1]?.includes("HTTP 429")};
    });
  }finally{
    if(original===undefined)delete process.env.RUN_MAX_RUNTIME_MS;else process.env.RUN_MAX_RUNTIME_MS=original;
    clock=Date.now();
    mock.reset();
    rt.stop();closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});
  }
}
