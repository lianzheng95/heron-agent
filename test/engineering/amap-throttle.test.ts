import test from "node:test";
import assert from "node:assert/strict";
import {amapRequestJson} from "../../server/plugins/builtin/amap.js";
import {PluginHttpError} from "../../server/plugins/http-kit.js";
import {toolDiagnostic} from "../../server/gateway.js";

const apiKey = "synthetic+key";
const limited = () => Response.json({status:"0",info:"CUQPS_HAS_EXCEEDED_THE_LIMIT",infocode:"10021"});
const ok = () => Response.json({status:"1",route:{duration:42}});
function replay(responses: Response[], maxRetries?: number) {
  const waits:number[] = [];
  const urls:string[] = [];
  const run = () => amapRequestJson("/v3/direction/driving", {origin:"116,40"}, {
    apiKey, maxRetries, skipPublicUrlCheck:true,
    sleepImpl:async ms=>{waits.push(ms)},
    fetchImpl:async url=>{
      urls.push(String(url));
      const response=responses.shift();
      if(!response)throw new Error("unexpected request");
      return response;
    },
  });
  return {run,waits,urls};
}

test("commute polls retry a QPS rejection after a delay without changing the route",async()=>{
  const x = replay([limited(),limited(),ok()]);
  assert.deepEqual((await x.run()).route,{duration:42});
  assert.equal(x.urls.length,3);
  assert.equal(new Set(x.urls).size,1);
  assert.equal(x.waits.length,2);
  assert.ok(x.waits[0]>=1000 && x.waits[0]<1500);
  assert.ok(x.waits[1]>=2000 && x.waits[1]<2500);
});

test("Amap shares the retry limit between HTTP and QPS in either order",async()=>{
  for(const responses of [[new Response("",{status:503}),limited(),limited()],
    [limited(),new Response("",{status:429}),limited()]]){
    const x = replay(responses);
    await assert.rejects(x.run,/请求过于频繁.*10021/);
    assert.equal(x.urls.length,3);
    assert.equal(x.waits.length,2);
  }
  const x = replay([limited(),ok()],0);
  await assert.rejects(x.run,(error:unknown)=>{
    assert.ok(error instanceof PluginHttpError);
    const message=error.message+" https://example.invalid/?key=synthetic";
    assert.equal(toolDiagnostic("error","amap_route",message),"高德地图 API 10021（QPS 超限）");
    assert.equal(toolDiagnostic("error","amap_route","未知文本"+message),undefined);
    assert.equal(toolDiagnostic("denied","amap_route",message),undefined);
    return true;
  });
  assert.equal(x.urls.length,1);
  assert.deepEqual(x.waits,[]);
});

test("Amap fails closed for daily limits and bad credentials and redacts both HTTP and business errors",async()=>{
  for(const response of [new Response("invalid key "+encodeURIComponent(apiKey),{status:400}),
    ...["10001","10003","10009"].map(infocode=>Response.json({status:"0",info:"err "+apiKey,infocode}))]){
    const x = replay([response,ok()]);
    await assert.rejects(x.run,(error:unknown)=>{
      assert.ok(error instanceof PluginHttpError);
      const details=error.message+" "+error.bodySnippet;
      assert.doesNotMatch(details,/synthetic/i);
      assert.match(details,/REDACTED/);
      return true;
    });
    assert.equal(x.urls.length,1);
    assert.deepEqual(x.waits,[]);
  }
});
