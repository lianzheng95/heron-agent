import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {loopbackRequest} from "../lib/loopback-request.mjs";

test("evaluation control requests use independent loopback connections; only a reset read can be repeated",async t=>{
  let reads=0,writes=0;
  const sockets=new Set(),events:any[]=[];
  const server=createServer((req,res)=>{
    assert.equal(req.headers.connection,"close");
    assert.equal(req.headers["x-round"],"private-auth");
    sockets.add(req.socket);
    if(req.method!=="GET"){writes++;req.socket.destroy();return;}
    if(++reads===1){req.socket.destroy();return;}
    res.end("ok");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const origin="http://127.0.0.1:"+(server.address() as any).port;
  const log=(_:string,e:any)=>events.push(e);
  const response=await loopbackRequest(origin,"/api/bootstrap?token=secret",{},"private-auth",log);
  assert.equal(await response.text(),"ok");
  assert.equal(reads,2);
  for(const [method,route] of [["PATCH","/api/plugins/local"],["POST","/api/chat"]]){
    await assert.rejects(()=>loopbackRequest(origin,route,{method,body:"{}"},"private-auth",log));
  }
  assert.equal(writes,2);
  assert.equal(sockets.size,4);
  assert.deepEqual(events.map(e=>e.retry),[true,false,false]);
  assert.doesNotMatch(JSON.stringify(events),/secret|private-auth/);
  await assert.rejects(()=>loopbackRequest("https://example.org","/api/bootstrap",{},"x",log),/invalid local endpoint/);
});
