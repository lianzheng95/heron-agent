import assert from "node:assert/strict";
import test from "node:test";
import {PaperQueue,submittedRange,paperDiagnostic} from "../../server/scholar-requests.js";
import {formatArxivSearchXml,toolDiagnostic} from "../../server/gateway.js";

test("paper requests are spaced, coalesce concurrent matches and honor Retry-After without phantom HTTP responses",async()=>{
  let now=0;
  const calls:number[]=[];
  const queue=new PaperQueue(()=>now,async(ms:number)=>{now+=ms;});
  const read=async()=>{calls.push(now);return {body:"paper"};};
  const miss=()=>undefined;
  await Promise.all([queue.run("a",read,miss),queue.run("a",read,miss),queue.run("b",read,miss)]);
  assert.deepEqual(calls,[0,3100]);
  queue.throttle("90");
  const skipped=await queue.run("c",read,miss);
  assert.match(skipped.body,/90 秒，本次未联网/);
  assert.match(paperDiagnostic("error","arxiv_search",skipped.body)!,/本次未联网/);
  assert.equal((await queue.run("d",read,()=>"cached")).body,"cached");
  now+=89999;
  assert.match((await queue.run("c",read,miss)).body,/暂停请求/);
  now+=1;
  assert.equal((await queue.run("c",read,miss)).body,"paper");
  assert.deepEqual(calls,[0,3100,93100]);
  await assert.rejects(queue.run("failure",async()=>{throw Error("socket");},miss));
  assert.equal((await queue.run("failure",read,miss)).body,"paper");
});

test("only generated failure diagnostics reach the verification receipt",()=>{
  for(const [name,raw,diagnostic] of [
    ["openreview_papers","OpenReview 拒绝访问（HTTP 403）：credential hint","OpenReview HTTP 403"],
    ["pubmed_search","PubMed 请求失败（HTTP 500）：private","PubMed HTTP 500"],
  ]){
    assert.equal(toolDiagnostic("error",name,raw),diagnostic);
    for(const bad of ["secret "+raw,raw.replace("）","?secret）")])
      assert.equal(toolDiagnostic("error",name,bad),undefined);
    assert.equal(toolDiagnostic("error","other",raw),undefined);
    assert.equal(toolDiagnostic("ok",name,raw),undefined);
  }
  assert.equal(toolDiagnostic("error","amap_route","高德地图 API 返回错误（10021：CUQPS_HAS_EXCEEDED_THE_LIMIT）"),"高德地图 API 10021（QPS 超限）");
  assert.equal(toolDiagnostic("error","openreview_papers","OpenReview 触发限流（HTTP 429），请稍后重试。"),"OpenReview HTTP 429（限流）");
  assert.equal(paperDiagnostic("error","arxiv_search","arXiv HTTP 429"),"arXiv HTTP 429");
  assert.equal(paperDiagnostic("error","arxiv_search","arXiv HTTP 429?key=secret"),undefined);
  assert.equal(paperDiagnostic("ok","arxiv_search","arXiv HTTP 429"),undefined);
  assert.equal(paperDiagnostic("error","other_plugin","arXiv HTTP 429"),undefined);
});

const entry=(id:string,time:string)=>"<entry><title>Study "+id+"</title><id>http://arxiv.org/abs/"+id+
  "</id><published>"+time+"</published><summary>"+"a".repeat(1400)+" Final finding.</summary></entry>";
const query="all:test AND submittedDate:[202612090000 TO 202612162359]";
const sample=entry("2612.12345v2","2026-12-16T23:59:58Z");
const late=entry("2612.12346v1","2026-12-17T00:00:00Z");

test("filter out-of-window Atom entries without misapplying an OR clause or adding nonexistent dates",()=>{
  const fmt=(q:string)=>formatArxivSearchXml("<feed>"+sample+late+"</feed>",q);
  assert.match(fmt(query),/12345/);
  assert.doesNotMatch(fmt(query),/12346/);
  assert.match(fmt(query+" OR cat:cs.AI"),/12346/);
  assert.match(formatArxivSearchXml("<feed>"+late+"</feed>",query),/均越界/);
  assert.equal(submittedRange("submittedDate:[20261209 TO 20261216]")!("2026-12-16T23:59:59Z"),true);
  assert.throws(()=>submittedRange("submittedDate:[20261216 TO 20261209]"));
  assert.throws(()=>formatArxivSearchXml("<feed>"+sample+"</feed>","2612.12345v1"));
});
test("cached abstracts retain exact versions, permit local lookups during cooldown and exclude date rejects",()=>{
  const cache=new Map<string,string>();
  const list=formatArxivSearchXml("<feed>"+sample.repeat(12)+late+"</feed>",query,(k,v)=>cache.set(k,v));
  assert.match(list,/摘要截断/);
  assert.match(cache.get("2612.12345")!,/Final finding/);
  assert.equal(cache.size,2);
  assert.equal(cache.get("2612.12345"),cache.get("2612.12345v2"));
  cache.clear();
  formatArxivSearchXml("<feed>"+sample+"</feed>","arXiv:2612.12345v2",(k,v)=>cache.set(k,v));
  assert.equal(cache.size,1);
  assert.ok(cache.has("2612.12345v2"));
});
