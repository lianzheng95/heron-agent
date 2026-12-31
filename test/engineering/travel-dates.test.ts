import assert from "node:assert/strict";
import test from "node:test";
import {travelPlugin} from "../../server/plugins/builtin/travel.js";
import type {PluginToolContext} from "../../server/plugins/types.js";
import {toolDiagnostic} from "../../server/gateway.js";

const search=(args:Record<string,unknown>)=>travelPlugin.tools.find(t=>t.name==="travel_search_links")!
  .execute!({config:{}} as PluginToolContext,args);
test("past dates stay exact in both flight links and no past subscription polls a feed",async()=>{
  const result=await search({date:"2000-12-19"});
  assert.equal(result.isError,false);
  const body=result.content[0].text;
  assert.match(body,/depdate=2000-12-19/);
  assert.match(body,/ddate=2000-12-19/);
  assert.match(body,/日期已过去/);
  const fetch=travelPlugin.source!.fetch!;
  for(const config of [{kind:"flight",departDate:"2000-12-19"},{kind:"hotel",checkIn:"2000-12-19"}]){
    const rows=await fetch({source:{config},config:{priceApiUrl:"invalid"}} as Parameters<typeof fetch>[0]);
    assert.deepEqual(rows,[]);
  }
});
test("hotel dates cross leap days correctly and invalid inputs cannot silently select different dates",async()=>{
  const result=await search({kind:"hotel",checkIn:"2032-02-28"});
  assert.match(result.content[0].text,/2032-02-28 → 2032-03-01/);
  assert.match(result.content[0].text,/checkout=2032-03-01/);
  for(const args of [{kind:"hotel",checkIn:"2032-02-28",checkOut:"2032-02-27"},{date:"2031-02-29"},{date:"bad"}]){
    assert.ok((await search(args)).isError);
  }
  assert.match(toolDiagnostic("error","travel_price_feed_status","尚未配置自建价格接口 priceApiUrl")!,/仅支持/);
  assert.equal(toolDiagnostic("error","rail_train_search","12306 返回了非 JSON 响应（可能触发了风控）"),"12306 返回非 JSON，具体原因未确认");
});

test("a configuration check does not fetch or disclose a price feed and cannot stand in for a probe", async () => {
  const read=travelPlugin.tools.find(t=>t.name==="travel_price_feed_status")!.execute!;
  for(const priceApiUrl of ["","not-a-url?private=123"]) {
    const context={config:{priceApiUrl}} as PluginToolContext;
    const status=await read(context,{configOnly:true});
    assert.equal(status.isError,false);
    assert.match(status.content[0].text,priceApiUrl?/已配置/:/未配置/);
    assert.match(status.content[0].text,/未联网/);
    assert.doesNotMatch(status.content[0].text,/private|123|not-a-url/);
    if(!priceApiUrl) assert.ok((await read(context,{})).isError);
  }
});
