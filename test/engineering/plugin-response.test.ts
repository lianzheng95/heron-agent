import test from "node:test";
import assert from "node:assert/strict";
import {responseCode,responseRows} from "../../server/plugins/response-check.js";
import {sendDingtalkRobotMessage} from "../../server/plugins/builtin/dingtalk-app.js";
import {sendWecomRobotMessage,wecomAppPlugin} from "../../server/plugins/builtin/wecom-app.js";
import type {PluginToolContext} from "../../server/plugins/types.js";

const url="https://example.invalid/test";
const opts={skipPublicUrlCheck:true,sleepImpl:async()=>{},maxRetries:2};
const code=(v:unknown)=>responseCode(v,"test");

test("read responses distinguish zero rows from missing, mixed, and error results without echoing payloads",()=>{
  const check=(r:unknown)=>responseRows(r,"test",["rows"],v=>v.id);
  assert.deepEqual(check([]),[]);
  assert.deepEqual(check({rows:[]}),[]);
  assert.deepEqual(check({rows:[{id:1}]}),[{id:1}]);
  for(const r of [null,{},["test"],{rows:0},{rows:{}},{rows:[{id:1},{}]},{rows:[null]},{success:false,rows:[]},
    {error:"private-example",rows:[]},{object:"error",rows:[]}]){
    assert.throws(()=>check(r),e=>e instanceof Error&&e.message.includes("无法确认结果")&&!e.message.includes("private-example"));
  }
});
test("message status must be an explicit integer code, never an implicit numeric conversion",()=>{
  for(const v of [false,undefined,null,""," ","00","0.0","0x0",[],[0],{},NaN])assert.throws(()=>code(v));
  for(const v of [0,"0"])assert.equal(code(v),0);
  assert.equal(code("81013"),81013);
});

test("ambiguous acknowledgements and transport failures never retry a send or create",async()=>{
  for(const status of [200,503]){
    let calls=0;
    const options={...opts,fetchImpl:async()=>{calls++;return Response.json({ok:true,result:{}},{status});}};
    await assert.rejects(sendDingtalkRobotMessage({webhookUrl:url,text:"test"},options));
    await assert.rejects(sendWecomRobotMessage({webhookUrl:url,content:"test"},options));
    assert.equal(calls,2);
  }
});

test("empty, whitespace and legacy broadcast defaults never initiate a WeCom request",async t=>{
  const tool=wecomAppPlugin.tools.find(t=>t.name==="wecom_send_message")!;
  const old=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;throw Error("unexpected request");};
  t.after(()=>{globalThis.fetch=old;});
  for(const [defaultToUser,toUser] of [["",undefined],["@all",undefined],["alice"," "],["alice","@all|bob"],["Alice","a||b"]]){
    const context={config:{defaultToUser,agentId:1,corpId:"synthetic",corpSecret:"test",apiBaseUrl:"https://93.184.216.34"}} as PluginToolContext;
    const r=await tool.execute!(context,{toUser,content:"test"});
    assert.equal(r.isError,true);assert.match(r.content[0].text,/接收人/);
  }
  assert.equal(calls,0);
});
