import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {Store} from "../../server/store.js";
import {openContract,evidence,digest} from "../../server/quality.js";
import type {Candidate} from "../../server/verifier.js";
import {textLength} from "../../server/markdown-length.js";
import {deliver} from "../../server/delivery.js";
import {fitNamedLines} from "../../server/repair-lines.js";

const goal="核对两份材料。输出 Markdown，最多 100 字。";
const issue={code:"missing_advice",target:"答复第 2 项“建议：”行",detail:"第二项缺少行动建议"};
const intro="# 分析\n## 1. 甲\n- 事实：日期 2021-04-01\n- 建议：保留原样。\n## 2. 乙\n- 事实：记录 123 件\n- 建议：待定。";
const fixed=intro.replace("待定。","联系负责人核实。");
const next=fixed.replace("记录 123 件","错误改写".repeat(20)).replace("保留原样。","改写。");
const fixture=()=>({stage:"reply",answer:intro,contract:{goal,inputs:[],outputs:[]},receipts:[],documents:{}} as unknown as Candidate);

test("only the cited bullet changes, preserving dates, line breaks and all untouched text",()=>{
  const x=fixture();
  for(const sep of ["\n","\r\n"]){
    const prior=intro.replaceAll("\n",sep),expected=fixed.replaceAll("\n",sep);
    const value=fitNamedLines({...x,answer:prior},next,[issue],100)!;
    assert.equal(value.answer,expected);
    assert.deepEqual(value.proof,{lines:[7],otherChanges:2,actual:textLength(fixed),limit:100,
      previous:digest(prior),proposed:digest(next),after:digest(expected)});
  }
  const combined=fitNamedLines(x,next,[{...issue,target:"答复第 1、2 项“建议：”行"}],100)!;
  assert.deepEqual(combined.proof.lines,[4,7]);
  assert.equal(combined.answer,fixed.replace("保留原样。","改写。"));
});

test("no partial application for ambiguous instructions, changed structure or a still overlong result",()=>{
  const x=fixture();
  for(const target of ["答复","答复第 1–2 项“建议：”行","答复第 2、2 项“建议：”行","答复第 3 项“建议：”行",
    "答复第 2 项“原因：”行","文件第 2 项“建议：”行","答复第 2 项“建议：”行和各日期"])
    assert.equal(fitNamedLines(x,next,[{...issue,target}],100),undefined);
  for(const patch of [next+"\n",next.replace("2. 乙","2. 丙"),next.replace("2. 乙","1. 乙"),
    next.replace("联系负责人核实。","访问 https://example.invalid"),next.replace("联系负责人核实。","修改 30 项"),
    next.replace("联系负责人核实。","详细建议".repeat(30)),next.replace("联系负责人核实。","待定。"),
    next.replace("建议：联系","决定：联系"),fixed])assert.equal(fitNamedLines(x,patch,[issue],100),undefined);
  for(const line of ["- 建议：重复。","## 2. 重复","- 建议：联系"]){
    assert.equal(fitNamedLines({...x,answer:intro+"\n"+line},next+"\n"+line,[issue],100),undefined);
  }
  assert.equal(fitNamedLines(x,next,[issue,issue],100),undefined);
  for(const context of [{stage:"execution" as const},{actions:[{tool:"notify"}]}, {documents:{"source.md":"body"}},
    {contract:{...x.contract,goal:"按原样保留。"+goal}}, {answer:"~~~\n"+intro}]){
    assert.equal(fitNamedLines({...x,...context},next,[issue],100),undefined);
  }
});

for(const approved of [true,false]){
  test("the exact merged candidate needs a fresh review, approved="+approved,async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-named-lines-")),store=new Store(dir);
    t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
    const c=openContract(store,{id:"named",goal,sessionId:store.createChatSession().id});
    const reviewed:string[]=[];
    let edits=0;
    const usage={inputTokens:0,outputTokens:0,costUsd:0};
    const result=await deliver(store,c,dir,intro,{model:"stub",provider:"test"},usage,{alive:()=>true,started:Date.now()},
      async(_s,prompt,input:any)=>{
        if(input.issues){
          assert.ok(prompt.includes("最多增加 "+(100-textLength(intro))+" 字符"));
          edits++;
          return JSON.stringify({answer:next});
        }
        reviewed.push(input.finalReply);
        assert.equal(input.lengthCheck.actual,textLength(input.finalReply));
        const ok=approved&&reviewed.length===2;
        return JSON.stringify({decision:reviewed.length===1?"REPAIR_REQUIRED":ok?"PASS":"UNVERIFIED",
          checks:[{target:"答复",matches:ok,evidence:"synthetic"}],issues:ok?[]:[issue]});
      });
    assert.equal(edits,1);assert.deepEqual(reviewed,[intro,fixed]);
    const action=evidence(store,c).find(e=>e.kind==="repair"&&e.payload.method==="named_lines");
    assert.equal(action?.payload.scope.after,digest(fixed));
    assert.equal(action?.payload.scope.proposed,digest(next));
    if(approved)assert.equal(result.answer,fixed);
    else{assert.notEqual(result.verdict.decision,"PASS");assert.notEqual(result.answer,fixed);}
  });
}
