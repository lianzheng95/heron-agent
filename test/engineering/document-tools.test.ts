import test from "node:test";
import assert from "node:assert/strict";
import {fauxProvider,fauxAssistantMessage as reply,fauxText,fauxToolCall as call,normalizeContext,validateToolArguments} from "@earendil-works/pi-ai";
import {streamSimple} from "@earendil-works/pi-ai/api/openai-completions";
import {buildDocsTools} from "../../server/apps/docs/tools.js";
import {BLOCK_ARRAY_PARAM,modelToolDefinitions} from "../../server/apps/docs/block-parameters.js";
import {HeronAgent,withHarnessTrace,type AgentTool} from "../../server/harness.js";

const target={provider:"deepseek",api:"openai-completions"} as const;
const names=["docs_create","docs_insert_blocks","docs_append_blocks","docs_replace_content"];
const tools=()=>buildDocsTools().filter(t=>names.includes(t.name)).map(({name,description,parameters})=>
  ({name,description,parameters:structuredClone(parameters)}));
const blocks=(t:any)=>t.parameters.properties.blocks;
const otherFields=(t:any)=>JSON.stringify(t,(k,v)=>k==="blocks"?null:v);
const model={...fauxProvider().getModel(),...target,id:"offline",baseUrl:"https://example.invalid/v1"};

test("only a visible document writer can supply another writer's schema, in either order",()=>{
  for(let mask=0;mask<16;mask++)for(const reverse of [true,false]){
    const subset=tools().filter((_,i)=>mask&(1<<i));
    if(reverse)subset.reverse();
    const initial=structuredClone(subset),defs=modelToolDefinitions(target,subset);
    assert.deepEqual(subset,initial);
    assert.deepEqual(defs.map(otherFields),subset.map(otherFields));
    if(subset.length<2){assert.deepEqual(defs,subset);continue;}
    assert.deepEqual(defs[0],subset[0]);
    for(const def of defs.slice(1)){
      const item=blocks(def).items;
      assert.ok(item.description.includes(defs[0].name+".blocks"));
      const full=blocks(defs[0]).items;
      assert.deepEqual(item.required,full.required);
      assert.deepEqual(item.properties.type,full.properties.type);
      assert.deepEqual(item.properties.rows,full.properties.rows);
      assert.equal(item.properties.spans.items.properties.text.type,"string");
      assert.ok(JSON.stringify(blocks(def)).length<JSON.stringify(blocks(defs[0])).length);
      const {description,...clone}=structuredClone(item);
      const {description:help,...original}=structuredClone(full);
      for(const property of Object.values(original.properties) as any[])delete property.description;
      assert.deepEqual(clone,original);
    }
    for(const hidden of names.filter(n=>!subset.some(t=>t.name===n)))
      assert.ok(!JSON.stringify(defs).includes(hidden));
  }
});

test("other providers, divergent schemas, duplicate names and unrelated tools retain their definitions",()=>{
  const all=tools();
  for(const m of [{...target,api:"responses"},{...target,provider:"local"}])
    assert.deepEqual(modelToolDefinitions(m,all),all);
  const duplicates=[...all,all[0]];
  assert.deepEqual(modelToolDefinitions(target,duplicates),duplicates);
  const external={...all[0],name:"external_create"};
  const altered=structuredClone(all[0]);
  blocks(altered).items.properties.text.minLength=10;
  const subset=[external,altered,...all.slice(1)];
  const defs=modelToolDefinitions(target,subset);
  assert.deepEqual(defs.slice(0,3),subset.slice(0,3));
  assert.ok(blocks(defs[3]).items.description.includes(all[1].name+".blocks"));
  assert.deepEqual(modelToolDefinitions(target,subset.slice(0,3)),subset.slice(0,3));
  assert.deepEqual(blocks(tools()[0]),BLOCK_ARRAY_PARAM);
});

const paragraph={type:"paragraph",spans:[{text:"合成内容",bold:true,footnote:{text:"注释"}}]};

test("all block constraints and nested help survive, including on append and replace",()=>{
  const original=tools(),defs=modelToolDefinitions(target,original);
  assert.equal(JSON.stringify(original).length-JSON.stringify(defs).length,663);
  for(const [i,t] of defs.entries()){
    const full=blocks(original[i]).items.properties,shown=blocks(t).items.properties;
    assert.deepEqual(shown.spans,full.spans);
    assert.deepEqual(Object.keys(shown),Object.keys(full));
    for(const name of Object.keys(full)){
      const {description,...expected}=full[name],{description:hint,...actual}=shown[name];
      assert.deepEqual(actual,expected);
      assert.equal(hint,i===0?description:undefined);
    }
  }
});

const payload={docId:"fixture",index:0,blocks:[paragraph,{type:"table",rows:[["A","B"]]}],expectedRevision:7};
const toolName="docs_insert_blocks";
const usage=()=>({type:"toolCall" as const,id:"call",name:toolName,arguments:structuredClone(payload)});
test("detailed blocks remain expressible with a shared reference, without loosening the executable schema",()=>{
  const full=tools().find(t=>t.name===toolName)!;
  const def=modelToolDefinitions(target,tools()).find(t=>t.name===toolName)!;
  assert.deepEqual(validateToolArguments(full,usage()),validateToolArguments(def,usage()));
  for(const block of [{type:"image",mask:"invalid"},{type:"paragraph",spans:[{text:"a",bold:{wrong:true}}]},
    {type:"table",colWidths:[{}]},{type:"columns",widthRatios:[{}]}]){
    assert.throws(()=>validateToolArguments(full,{...usage(),arguments:{...payload,blocks:[block]}}));
    assert.throws(()=>validateToolArguments(def,{...usage(),arguments:{...payload,blocks:[block]}}));
  }
});

async function run(worker:boolean,bad=false){
  const seen:any[]=[],events:any[]=[],received:any[]=[];
  const replies=[
    reply([call(toolName,bad?{...payload,blocks:[{type:"image",mask:"invalid"}]}:payload)],{stopReason:"toolUse"}),
    worker?reply([call("finish_task",{})],{stopReason:"toolUse"}):reply([fauxText("ok")]),
  ];
  const suite:AgentTool[]=tools().map(t=>({...t,label:t.name,execute(_id,args){
    received.push(args);return {content:[{type:"text" as const,text:"ok"}]};
  }}));
  if(worker)suite.unshift({name:"finish_task",label:"finish",description:"end",parameters:{type:"object",properties:{}},
    execute(){return {terminate:true,content:[{type:"text",text:"done"}]};}});
  const agent=new HeronAgent({initialState:{model,systemPrompt:"offline",tools:suite},requireFinishTask:worker,
    streamFn: ((_m:any,ctx:any)=>{
      seen.push(ctx.messages[0].toolsAdded);
      const message=replies.shift();assert.ok(message);
      return (async function*(){
        for(const c of message.content)if(c.type==="text")yield {type:"text_delta",delta:c.text};
        yield {type:"done",message};
      })();
    }) as any});
  await withHarnessTrace(e=>events.push(e),()=>agent.prompt("test"));
  assert.equal(seen.length,2);
  const prompt=events.find(e=>e.type==="prompt");
  assert.deepEqual(seen[0],prompt.tools);
  assert.deepEqual(seen[1],prompt.tools);
  assert.deepEqual(agent.toolNames,prompt.tools.map((t:any)=>t.name));
  assert.ok(blocks(seen[0].find((t:any)=>t.name===toolName)).items.description.includes("docs_create.blocks"));
  assert.deepEqual(blocks(suite.find(t=>t.name===toolName)),BLOCK_ARRAY_PARAM);
  if(bad){
    assert.equal(received.length,0);
    assert.ok(agent.state.messages.some(m=>m.role==="toolResult"&&m.isError));
  }else assert.deepEqual(received,[payload]);
}

test("chat and worker traces match each provider request while valid edits execute",async()=>{
  await run(false);await run(true);
});
test("a bad nested property still fails validation before dispatch in both modes",async()=>{
  await run(false,true);await run(true,true);
});

test("the installed OpenAI-compatible serializer sends complete schemas with one shared set of field hints",async()=>{
  let sent=0,wire:any;
  const defs=modelToolDefinitions(target,tools());
  const ctx=normalizeContext({systemPrompt:"local",tools:defs,messages:[{role:"user",content:"check",timestamp:1}]});
  for(const supportsStrictMode of [true,false]){
    await streamSimple({...model,compat:{supportsStrictMode}},ctx,{apiKey:"offline",fetch:async()=>{sent++;throw Error("no transport");},
      onPayload:data=>{wire=structuredClone(data);throw Error("stop before network");}}).result();
    assert.equal(sent,0);
    assert.ok(wire.tools.every((t:any)=>t.type==="function"&&t.function.strict===(supportsStrictMode?false:undefined)));
    assert.deepEqual(wire.tools.map(({function:{strict,...rest}}:any)=>rest),defs);
  }
});
