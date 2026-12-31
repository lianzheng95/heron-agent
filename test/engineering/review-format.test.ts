import test from "node:test";
import assert from "node:assert/strict";
import {parsePatch} from "../../server/delivery.js";
import {review,verdictFromText,type Candidate} from "../../server/verifier.js";
import {parseDeliveryJson} from "../../server/delivery-json.js";
import type {Store} from "../../server/store.js";

const check='{"target":"答复","evidence":"原表第 2 行","matches":true}';
const ok='{"checks":['+check+'],"decision":"PASS","issues":[]}';
const conflict='{"decision":"FAIL",'+ok.slice(1);
const bad=[
  conflict,ok.replace('"matches":true','"matches":false,"mat\\u0063hes":true'),
  ok.replace('"issues":[]','"issues":[{"code":"X"}],"issues":[]'),
  ok.replace('"checks"','"checks":[],"checks"'),
  ok.replace('"target"','"target":"文件","target"'),
  ok.replace('"evidence"','"evidence":"不符","evidence"'),
  ok.replace('"答复"','" \\n "')
];

test("a valid last property cannot erase an earlier disapproval or missing target",()=>{
  for(const raw of bad)assert.throws(()=>verdictFromText(raw));
  const payload={decision:"PASS",issues:[],checks:["a","b"].map(target=>({target,matches:true,evidence:'{"a":"}:", "a":"\\""}'}))};
  assert.deepEqual(verdictFromText(JSON.stringify(payload)),payload);
  assert.equal(verdictFromText(ok.replace('"PASS"','"PASS","formatFault":"duplicate"')).formatFault,undefined);
  assert.throws(()=>parseDeliveryJson('{"__proto__":null,"__proto__":{}}'));
  assert.deepEqual(parseDeliveryJson('[{"a":1},{"a":2}]'),[{a:1},{a:2}]);
  assert.deepEqual(parseDeliveryJson(JSON.stringify({text:'"\\{}:'.repeat(20000)})),{text:'"\\{}:'.repeat(20000)});
});

test("file patch parsing rejects duplicate admission, answer, path and contents before proposing",()=>{
  const allowed=["x.md"];
  const raw='{"answer":"已修改","files":[{"path":"x.md","text":"修正稿"}]}';
  for(const pair of [['"answer"','"answer":"旧稿","answer"'],['"path"','"path":"other.md","path"'],
    ['"text"','"text":"a","t\\u0065xt"'],['"files"','"files":[],"files"'],
    ['"files"','"unverified":true,"unverified":false,"files"']]){
    assert.throws(()=>parsePatch(raw.replace(pair[0],pair[1]),allowed));
  }
  assert.equal(parsePatch(raw,allowed).files[0].text,"修正稿");
  assert.throws(()=>parsePatch('{"answer":"a","answer":"b"},"files":[]}',[]));
  assert.equal(parsePatch('{"answer":"a"},"files":[]}',[]).answer,"a");
});

function retry(responses:string[],allowed=true,ms=10000){
 const calls:{prompt:string;body:string}[]=[];
 const x:Candidate={stage:"reply",contract:{goal:"对照原表说明进展",inputs:[],outputs:[]},answer:"原表共两行。",actions:[],receipts:[],documents:{}};
 const run=review({config:{}} as Store,x,{model:"stub",provider:"offline"},{inputTokens:0,outputTokens:0,costUsd:0},ms,
    async (_,prompt,data)=>{calls.push({prompt,body:JSON.stringify(data)});return responses[calls.length-1];},()=>allowed);
 return {run,calls};
}

test("format recovery names only the structural fault and never reuses old checks",async()=>{
 for(const [input,reason,pattern] of [
   ['{"checks":['+check+']}','verdict',/同时有 checks、decision 和 issues/],
   ['{"evidence":"\\$12"}','json',/JSON 转义/],
   [conflict,'duplicate',/字段名只能出现一次/],
   [ok.replace("true",'"true"'),'checks',/布尔 matches/]
 ] as const){
   const {run,calls}=retry([input,ok]);
   const v=await run;
   assert.equal(v.decision,"PASS");assert.equal(v.formatFault,reason);assert.equal(v.formatRetry,true);
   assert.equal(calls.length,2);assert.equal(calls[0].body,calls[1].body);
   assert.ok(calls[1].prompt.startsWith(calls[0].prompt));
   assert.match(calls[1].prompt.slice(calls[0].prompt.length),pattern);
   assert.doesNotMatch(JSON.stringify(calls),/原表第 2 行|\\\$12/);
 }
});

test("one retry only and no extra call when expired or disabled",async()=>{
 for(const [allowed,ms,n] of [[false,10000,1],[true,4000,1],[true,10000,2]] as const){
   const {run,calls}=retry([conflict,conflict,ok],allowed,ms);
   const v=await run;
   assert.equal(v.decision,"UNVERIFIED");assert.equal(v.formatFault,"duplicate");assert.equal(calls.length,n);
   assert.equal(!!v.formatRetry,n===2);
 }
 const {run,calls}=retry([ok]);
 assert.equal((await run).formatFault,undefined);
 assert.equal(calls.length,1);
});
