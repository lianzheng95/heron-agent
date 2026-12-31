import test from "node:test";
import assert from "node:assert/strict";
import {digest} from "../../server/quality.js";
import {fragmentScope} from "../../server/repair-fragments.js";
import {repairRequest} from "../../server/repair-input.js";
import {parsePatch} from "../../server/delivery.js";
import type {Candidate} from "../../server/verifier.js";

const name="reports/copy.md",allowed=[name];
const text="唯一标题\r\n"+"相同正文，保持原样。\r\n".repeat(180)+"🦢 术语说明\r\n尾注不变\r\n";
const write={tool:"write_file",call:"test",status:"ok" as const,path:name,created:true,complete:true,
  hash:digest(text),outputHash:digest("ok"),writeMode:"overwrite" as const};
function candidate():Candidate{
  return {stage:"reply",contract:{goal:"撰写报告",inputs:[],outputs:allowed},
    documents:{[name]:text},receipts:[{...write}],answer:"见报告"};
}
const scope=fragmentScope(candidate(),allowed)!;
const first={old:"唯一标题",new:"调整标题"},end={old:"术语说明",new:"术语（term）"};
const make=(...replacements:unknown[])=>JSON.stringify({answer:"交付",replacements});
const parse=(...edits:unknown[])=>parsePatch(make(...edits),allowed,scope);
test("fragment repair preserves untouched bytes, treats $ and JSON as text and seals offsets",()=>{
  const replacement='{"a":"$&:$1:$\\",:","t":1}';
  const patch=parse({...first,new:replacement},end);
  const result=text.replace(first.old,()=>replacement).replace(end.old,end.new);
  assert.deepEqual(patch.files,[{path:name,text:result}]);
  assert.ok("fragments" in patch&&patch.fragments);
  const proof=patch.fragments;
  assert.equal(proof.before,digest(text));
  assert.equal(proof.after,digest(result));
  assert.deepEqual(proof.spans.map(({start,end})=>text.slice(start,end)),[first.old,end.old]);
  assert.ok(!JSON.stringify(proof).includes(replacement));
  assert.equal(parse({old:"尾注不变\r\n",new:""}).files[0].text,text.slice(0,-6));
});

test("ambiguous, out of order, overlapping, recursive and absent matches reject the entire proposal",()=>{
  for(const edits of [[first,{old:"相同正文",new:"only once"}],[end,first],[first,first],
    [first,{old:"标题\r\n",new:"conflict"}],[first,{old:first.new,new:"again"}],
    [first,{old:"不存在的段落",new:"added"}],[{old:"标题",new:"短"}],[{...first,new:first.old}],
    [{old:"    ",new:"bad"}],[],Array(17).fill(first)])assert.throws(()=>parse(...edits));
});

test("a replacement cannot add a field, grant, file, path or duplicate JSON key",()=>{
  const raw=make(first);
  for(const extra of [{files:[]},{unverified:true},{path:"x"},{action:"send"}])
    assert.throws(()=>parsePatch(JSON.stringify({...JSON.parse(raw),...extra}),allowed,scope));
  assert.throws(()=>parse({...first,path:"x"}));
  assert.throws(()=>parsePatch(raw.replace('"answer"', '"a\\u006eswer":"bad","answer"'),allowed,scope));
  assert.throws(()=>parsePatch(raw.replace('"old"', '"old":"bad","old"'),allowed,scope));
  for(const list of [[],["other.md"],[name,"other.md"]])assert.throws(()=>parsePatch(raw,list,scope));
  assert.throws(()=>parsePatch(raw,allowed));
  for(const value of ["\0","\ud800","\r",". ".repeat(19000),null,true,{}])assert.throws(()=>parse({...first,new:value}));
});

test("fragment scope requires a complete current new text artifact with matching receipt",()=>{
  assert.deepEqual(scope,{path:name,text});
  const x=candidate();
  for(const change of [{created:false},{redacted:true},{complete:false},{staged:true},{hash:digest("")},
    {writeMode:"append" as const},{status:"denied" as const},{path:"other.md"}]){
    assert.equal(fragmentScope({...x,receipts:[{...write,...change}]},allowed),undefined);
  }
  assert.equal(fragmentScope({...x,stage:"execution"},allowed),undefined);
  assert.equal(fragmentScope(x,[]),undefined);
  assert.equal(fragmentScope(x,[name,"extra.txt"]),undefined);
  for(const doc of ["short",text+"[redacted]",text+"已隐藏密钥",text+"\r"]){
    assert.equal(fragmentScope({...x,documents:{[name]:doc},receipts:[{...write,hash:digest(doc)}]},allowed),undefined);
  }
});

test("the second revision uses the pending text and checks the original version",()=>{
  const x=candidate();
  x.pending=[{path:name,previous:text}];
  const pending=x.documents[name]=parse(first).files[0].text;
  const next=fragmentScope(x,allowed)!;
  assert.equal(next.text,pending);
  assert.throws(()=>parsePatch(make(first),allowed,next));
  assert.equal(parsePatch(make(end),allowed,next).files[0].text,pending.replace(end.old,end.new));
  x.pending[0].previous+="changed";
  assert.equal(fragmentScope(x,allowed),undefined);
});

test("legacy full replacement, answer only and append formats remain independent",()=>{
  const x=candidate(),full={answer:"修订",files:[{path:name,text:"全文"}]};
  assert.deepEqual(parsePatch(JSON.stringify(full),allowed,scope),full);
  const old=repairRequest(x,allowed,[]),enabled=repairRequest(x,allowed,[],"",undefined,true);
  assert.deepEqual(old.input,enabled.input);
  assert.match(enabled.prompt,/replacements/);
  for(const p of [old,repairRequest(x,[],[],"",undefined,true),repairRequest(x,[],[],"",{path:name,rows:1,field:"a"},true)])
    assert.doesNotMatch(p.prompt,/replacements/);
});
