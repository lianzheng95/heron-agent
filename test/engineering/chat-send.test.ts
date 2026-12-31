import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {runInNewContext} from "node:vm";

// Execute the actual component callbacks with delayed local I/O. Reuse the
// same render to reproduce two clicks before React can update streaming.
function mount(workbench:boolean){
  const source=fs.readFileSync(workbench?"web/src/WorkbenchWorkspace.tsx":"web/src/App.tsx","utf8");
  const begin=source.indexOf("  const send = async (");
  const end=source.indexOf("\n  };",begin);
  assert.ok(begin>=0&&end>begin);
  const code=stripTypeScriptTypes(source.slice(begin,end+5)+"\nsend;");
  const create=Promise.withResolvers<{id:string}>();
  const history=Promise.withResolvers<unknown[]>();
  const calls:any[]=[];
  let count=0,messages:any[]=[],serial=0,refreshes=0,busy=false;
  const uid=()=>"id"+(++serial);
  const pendingNewChatRef={current:true},chatSessionRef={current:undefined as string|undefined};
  const send=runInNewContext(code,{
    streaming:false,streamingRef:{current:false},sendVersion:{current:0},
    setStreaming:(b:boolean)=>{busy=b;},pendingNewChatRef,chatSessionRef,slashOverlayRef:{current:false},
    activeSessionConnectionId:"bound",activeWorkspaceDir:"test",pendingAutomationId:undefined,
    setChatSessionId:()=>{},setPendingApiConnectionId:()=>{},notifyPetChatSentiment:()=>{},uid,localMessageId:uid,
    sessionId:"session",workbench:{id:"wb"},onArtifactSaved:()=>{},refresh:()=>{},
    setMessages:(f:any)=>{messages=typeof f==="function"?f(messages):f;},
    getChatMessages:()=>{refreshes++;return history.promise;},
    createChatSession:()=>{count++;return create.promise;},
    streamChat:(text:string,callbacks:any,id:string,options:any)=>{
      const done=Promise.withResolvers<void>();
      calls.push({text,callbacks,id,options,done});
      return done.promise;
    },
  });
  return {create,send,calls,history,chatSessionRef,pendingNewChatRef,
    get count(){return count;},get busy(){return busy;},get messages(){return messages;},get refreshes(){return refreshes;}};
}

const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
for(const wb of [false,true]){
  const label=wb?"workbench":"main chat";
  test(label+" sends only once before the next render and releases the guard after completion",async()=>{
    const s=mount(wb);
    const refs=[{id:"ref"}];
    const first=s.send("one",refs),second=s.send("two");
    assert.equal(s.count,wb?0:1);
    assert.ok(s.busy);
    s.create.resolve({id:"session"});
    await tick();
    assert.equal(s.calls.length,1);
    assert.equal(s.calls[0].id,"session");
    assert.equal(s.calls[0].options.references,refs);
    assert.equal(s.calls[0].options[wb?"workbenchId":"apiConnectionId"],wb?"wb":"bound");
    s.calls[0].callbacks.onDone();
    s.calls[0].done.resolve();
    await Promise.all([first,second]);
    assert.ok(!s.busy);
    const next=s.send("next");
    assert.equal(s.calls.length,2);
    s.calls[1].callbacks.onDelta("live");
    s.history.resolve([{text:"stale"}]);
    await tick();
    assert.equal(s.messages.at(-1).text,"live");
    s.calls[1].done.resolve();
    await next;
    assert.ok(!s.busy);
  });
  test(label+" preserves the replacement and visible error without reloading an earlier answer",async()=>{
    const s=mount(wb);
    s.create.resolve({id:"session"});
    const sent=s.send("test");
    await tick();
    const {callbacks,done}=s.calls[0];
    callbacks.onDelta("old");
    callbacks.onReplace("approved text");
    callbacks.onError("local failure");
    done.resolve();
    await sent;
    assert.equal(s.refreshes,0);
    assert.match(s.messages.at(-1).text,/^approved text\s+\[错误\] local failure$/);
    assert.ok(!s.busy);
  });
  test(label+" does not release a second turn from the preceding stream's late cleanup",async()=>{
    const s=mount(wb);
    s.create.resolve({id:"session"});
    const a=s.send("first");
    await tick();
    s.calls[0].callbacks.onDone();
    const b=s.send("next");
    s.calls[0].done.resolve();
    await a;
    if(s.calls.length===1){
      await b;
      assert.ok(!s.busy);
    }else{
      assert.ok(s.busy);
      s.calls[1].done.resolve();
      await b;
    }
    assert.ok(!s.busy);
  });
  test(label+" keeps the second turn's error after a slow history read for the first turn",async()=>{
    const s=mount(wb);
    s.create.resolve({id:"session"});
    const a=s.send("first");
    await tick();
    s.calls[0].callbacks.onDone();
    s.calls[0].done.resolve();
    await a;
    assert.equal(s.refreshes,1);
    const b=s.send("second");
    s.calls[1].done.reject(new Error("disconnected"));
    await b;
    assert.ok(!s.busy);
    s.history.resolve([{text:"old server state"}]);
    await tick();
    assert.equal(s.refreshes,1);
    assert.match(s.messages.at(-1).text,/\[错误\].*disconnected/);
  });
}
test("automatic session creation after a failed preflight binds only to the submitted chat",async()=>{
  const s=mount(false);
  const sent=s.send("fallback");
  s.create.reject(new Error("preflight"));
  await tick();
  assert.equal(s.calls.length,1);
  const {callbacks,done,id}=s.calls[0];
  assert.equal(id,undefined);
  callbacks.onSession("serverCreated");
  assert.equal(s.chatSessionRef.current,"serverCreated");
  s.chatSessionRef.current="chosen";
  callbacks.onSession("late");
  callbacks.onDone();
  done.resolve();
  await sent;
  assert.equal(s.chatSessionRef.current,"chosen");
  assert.equal(s.refreshes,0);
  assert.ok(!s.busy);
});
test("failed preflight after switching chats must not use the selected chat as a fallback",async()=>{
  const s=mount(false);
  const sent=s.send("first");
  s.chatSessionRef.current="chosen";
  s.create.reject(new Error("preflight"));
  await tick();
  assert.equal(s.calls.length,0);
  await sent;
  assert.equal(s.chatSessionRef.current,"chosen");
  assert.ok(!s.busy);
});
test("switching chats during session creation cannot send into or replace the chosen session",async()=>{
  const s=mount(false);
  const sent=s.send("first");
  s.chatSessionRef.current="chosen";
  s.create.resolve({id:"abandoned"});
  await tick();
  assert.equal(s.calls.length,0);
  await sent;
  assert.equal(s.chatSessionRef.current,"chosen");
  assert.ok(!s.busy);
});
