import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {Runtime} from "../../server/runtime.js";
import {createMemoryNotifier} from "../../server/outbox.js";
import {ensureSourceTimers,pullForwardSourceTimer} from "../../server/timers.js";

for(const [failed,restart] of [[false,false],[true,false],[false,true]]){
  test("stop during poll prevents late DB access, rejected="+failed+" restart="+restart,async t=>{
    const home=fs.mkdtempSync(path.join(os.tmpdir(),"heron-poll-stop-"));
    const store=new Store(home),runtime=new Runtime(store,{autoBackup:false,notifier:createMemoryNotifier()});
    let closed=false;
    t.after(()=>{if(!closed){runtime.stop();store.close()}fs.rmSync(home,{recursive:true,force:true})});
    const src=store.addSource({name:"example",type:"rss",url:"https://example.org/feed",config:{}});
    store.addMonitor({name:"test",intent:"local",sourceIds:[src.id],enabled:true});
    ensureSourceTimers(store);
    pullForwardSourceTimer(store,src.id,new Date(0));
    let finish!:()=>void,entered=false;
    const pause=new Promise<void>(resolve=>{finish=resolve});
    t.mock.method(runtime.plugins,"fetchSource",async()=>{
      entered=true;
      await pause;
      if(failed)throw Error("offline");
      return [];
    });
    const record=t.mock.method(store,"recordSourcePoll");
    const errors=t.mock.method(console,"error",()=>{});
    const sched=t.mock.method(runtime as any,"fireDueSchedules");
    const tick=(runtime as any).tick();
    assert.ok(entered);
    runtime.stop();
    if(restart){
      t.mock.method(runtime.plugins,"reloadDynamicPlugins",async()=>{});
      runtime.start();
    }else{
      store.close();closed=true;
    }
    finish();
    await tick;
    const lines=errors.mock.calls.map(c=>String(c.arguments[0])).filter(v=>v.startsWith("[tick]"));
    assert.deepEqual(lines,[]);
    assert.equal(record.mock.callCount(),0);
    assert.equal(sched.mock.callCount(),0);
    if(restart){
      await (runtime as any).tick();
      assert.equal(record.mock.callCount(),1);
      assert.equal(sched.mock.callCount(),1);
    }
  });
}
