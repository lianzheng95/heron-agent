import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {createBackendRecovery,decideRestart} from "../../desktop/lib/backend-recovery.cjs";
import {startServer,findFreePort} from "../../desktop/lib/server.cjs";
import {globalStateDir} from "../../server/user-layout.js";
import {VERSION} from "../../server/version.js";

function control(options:Record<string,unknown>={}){
  const jobs:{ms:number;fn:()=>Promise<void>}[]=[];
  const logs:string[]=[], children:any[]=[];
  let ms=0,hits=0;
  const backend=createBackendRecovery({
    log:(s:string)=>logs.push(s),now:()=>ms,
    onLimit:()=>{hits++;},delay:async()=>{},
    timer:(fn:()=>Promise<void>,ms:number)=>{const job={ms,fn};jobs.push(job);return job;},
    cancel:(job:any)=>jobs.splice(jobs.indexOf(job),1),
    launch:async({onExit}:any)=>{
      const child={stopCount:0,exit:onExit,stop(){this.stopCount++;}};
      children.push(child);
      return child;
    },
    reload:async()=>{},
    ...options,
  });
  return {backend,jobs,children,logs,hitLimit:()=>hits,advance:(time:number)=>{ms+=time;},
    run:async()=>{assert.equal(jobs.length,1);await jobs.shift()!.fn();}};
}

test("a rapid ready/exit loop cannot keep resetting the desktop restart quota",async()=>{
  const {backend,children,advance,jobs,run,hitLimit}=control();
  await backend.start();
  for(const wait of [1000,2000,4000,8000,16000]){
    const child=backend.current;
    advance(200);
    child.exit({code:1});
    assert.deepEqual(jobs.map(r=>r.ms),[wait]);
    child.exit({code:1});
    await run();
    child.exit({code:1});
    assert.equal(jobs.length,0);
    assert.equal(backend.current,children.at(-1));
  }
  backend.current.exit({code:1});
  assert.equal(jobs.length,0);
  assert.equal(hitLimit(),1);
  assert.equal(children.length,6);
  await backend.stop();
});
test("ready time of 60 seconds restores the quota and shutdown cancels pending restart",async()=>{
  const {backend,advance,jobs,run}=control();
  assert.equal(decideRestart({attempt:5,ranMs:59_999,code:1}).restart,false);
  assert.equal(decideRestart({attempt:5,ranMs:60_000,code:1}).nextAttempt,1);
  await backend.start();
  backend.current.exit({code:1});
  await run();
  advance(60_000);
  backend.current.exit({code:1});
  assert.equal(jobs[0].ms,1000);
  await backend.stop();
  assert.equal(jobs.length,0);
  await assert.rejects(backend.start(),/stopping/);
});
test("navigation retries cannot create a second service or release a healthy one",async()=>{
  let calls=0;
  const {backend,children,jobs,run}=control({reload:async()=>{calls++;throw Error("window unavailable");}});
  await Promise.all([backend.start(),backend.start()]);
  assert.equal(children.length,1);
  backend.current.exit({code:0});
  await run();
  assert.equal(calls,2);
  assert.equal(children.length,2);
  assert.equal(jobs.length,0);
  assert.equal(backend.current,children[1]);
  await Promise.all([backend.stop(),backend.stop()]);
  assert.equal(children[1].stopCount,1);
});
test("stale callbacks and startup errors have one owner and one retry",async()=>{
  const events:any[]=[];
  let n=0;
  const {backend,jobs,run}=control({launch:async({onExit}:any)=>{
    n++;events.push(onExit);
    if(n===1)onExit({code:1});
    if(n>2&&n<6)throw Error("startup error");
    return {n,stop(){}};
  }});
  await backend.start();
  assert.equal(backend.current.n,2);
  events[0]({code:1});
  assert.equal(jobs.length,0);
  events[1]({code:1});
  await run();
  assert.equal(n,5);
  assert.deepEqual(jobs.map(r=>r.ms),[2000]);
  await run();
  assert.equal(backend.current.n,6);
  events[4]({code:1});
  assert.equal(jobs.length,0);
  await backend.stop();
});
test("a late startup result is stopped when quit arrives before health",async()=>{
  let resolve!:(handle:any)=>void,stops=0;
  const {backend,jobs}=control({launch:()=>new Promise(r=>{resolve=r;})});
  const opening=backend.start();
  const shutdown=backend.stop();
  resolve({stop(){stops++;}});
  await assert.rejects(opening,/stopping/);
  await shutdown;
  assert.equal(stops,1);
  assert.equal(backend.current,null);
  assert.deepEqual(jobs,[]);
});

test("desktop launches the actual Heron server, recovers once and closes both via IPC", {timeout:55_000},async t=>{
  const parent=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(parent,"heron-shell-test-"));
  const data=path.join(dir,"data-root");
  const children:any[]=[];
  let reloads=0;
  const {backend,run,jobs}=control({
    launch:async({onExit,signal}:any)=>{
      const port=await findFreePort(0);
      const handle=await startServer({
        entry:fileURLToPath(new URL("../../server/index.ts",import.meta.url)),port,cwd:dir,
        dataDir:data,logDir:path.join(dir,"logs"),signal,onExit,
        env:{NODE_OPTIONS:"--import "+import.meta.resolve("tsx"),HERON_DESKTOP:"1",HERON_WORKSPACE_ROOT:data,
          HERON_LEGACY_DATA_DIR:path.join(dir,"legacy"),SKIP_DATA_LOCK:"0",DOTENV_CONFIG_PATH:path.join(dir,"empty.env"),
          HERON_UPDATE_FEED_URL:"http://127.0.0.1:"+port+"/api/health"},
      });
      children.push(handle.child);
      return handle;
    },
    reload:async()=>{reloads++;},
  });
  t.after(async()=>{
    await backend.stop();
    if(children.length)await new Promise(r=>setTimeout(r,150));
    const owned=fs.realpathSync(dir);
    assert.ok(owned===dir&&path.dirname(owned)===parent&&path.basename(owned).startsWith("heron-shell-test-"));
    fs.rmSync(owned,{recursive:true,force:true,maxRetries:3});
  });
  const health=async()=>{
    const res=await fetch(backend.current.baseUrl+"/api/health",{signal:AbortSignal.timeout(3000)});
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(res.headers.get("x-powered-by"), null);
    const info=await res.json();
    assert.equal(info.ok,true);
    assert.equal(info.version,VERSION);
    assert.equal(info.users.loaded,0);
    assert.equal(info.degraded,false);
  };
  const lock=path.join(globalStateDir(data),".heron.lock");
  await backend.start();
  await health();
  assert.equal(JSON.parse(fs.readFileSync(lock,"utf8")).pid,children[0].pid);
  const stale = await fetch(backend.current.baseUrl+"/api/bootstrap", { headers: { "x-user": "AbsentProfile" } });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "profile_unavailable");
  const before=once(children[0],"close");
  children[0].send({type:"heron:shutdown"});
  await before;
  assert.equal(children[0].exitCode,0);
  assert.ok(!fs.existsSync(lock));
  assert.equal(jobs[0].ms,1000);
  await run();
  await health();
  assert.equal(reloads,1);
  assert.equal(children.length,2);
  assert.equal(JSON.parse(fs.readFileSync(lock,"utf8")).pid,children[1].pid);
  const after=once(children[1],"close");
  await backend.stop();await after;
  assert.equal(children[1].exitCode,0);
  assert.ok(!fs.existsSync(lock));
  assert.deepEqual(jobs,[]);
  assert.equal(fs.readFileSync(path.join(dir,"logs","server.log"),"utf8").split("[shutdown] ipc").length-1,2);
});
