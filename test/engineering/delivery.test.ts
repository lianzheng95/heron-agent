import {test} from "node:test";
import assert from "node:assert/strict";
import {parsePatch,repairSet,checkVersions,deliver,reviewAllowance,fixTableSeparators} from "../../server/delivery.js";
import {digest,evidence,openContract} from "../../server/quality.js";
import {Store} from "../../server/store.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
test("only repair unambiguous trailing separator cells, preserving data, alignment and newlines",()=>{
  const body="| A | B |\r\n|---:|---|---|\r\n| 0 | 1 |\r\n\r\n|a|b|c|\r\n|--|:--|\r\n|1|2|3|\r\n";
  assert.equal(fixTableSeparators(body),body.replace("|---:|---|---|","|---:|---|").replace("|--|:--|","|--|:--|---|"));
  for(const bad of ["|a|b|\n|---|---|---:|\n|x|y|","|a|b|\n|-|-|-|\n|x|y|z|","|a|b|\n|-|-|-|",
    "|a|b|\n|-|-|-|\n|x\\|y|z|","|a|b|\n|-|-|\n|x|y|z|","~~~\n|a|b|\n|-|-|-|\n|x|y|\n~~~"])
    assert.equal(fixTableSeparators(bad),undefined,bad);
});
test("layout-only repair still consumes an attempt and needs a fresh independent review",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-divider-")),store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true})});
  const contract=openContract(store,{id:"layout",goal:"核对两份材料生成 Markdown 表格"});
  const draft="|列一|列二|\n|---|---|---|\n|甲|乙|";
  const seen:string[]=[];
  const result=await deliver(store,contract,dir,draft,{model:"stub",provider:"test"},
    {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>true,started:Date.now()},async(_s,prompt,data)=>{
      assert.doesNotMatch(prompt,/修正候选交付物/);
      seen.push((data as {finalReply:string}).finalReply);
      return JSON.stringify({decision:"PASS",checks:[{target:"答复",matches:true,evidence:"核对两列"}],issues:[]});
    });
  assert.deepEqual(seen,[draft.replace("---|---|---","---|---")]);
  assert.equal(result.answer,seen[0]);
  assert.equal(result.count,1);
  assert.equal(evidence(store,contract).find(x=>x.kind==="repair")?.payload.method,"table_separator");
});
test("compression continues past two edits, stops on a stagnant rewrite and respects explicit caps",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-length-"));
  const store=new Store(root);
  t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
  for(const [first,second,expected,pass] of [[111,98,2,true],[150,98,1,false],[130,110,2,false],[129,108,3,true]] as const){
    const contract=openContract(store,{id:"length-"+first,goal:"输出 Markdown，最多 100 字。"});
    assert.equal(contract.maxRepairs,undefined);
    if(first===130)contract.maxRepairs=2;
    let attempts=0;
    const measures:number[]=[];
    const result=await deliver(store,contract,root,"甲".repeat(150),{model:"stub",provider:"test"},
      {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>true,started:Date.now()},async(_s,prompt,data)=>{
        if(prompt.includes("修正候选交付物")){
          assert.match(prompt,/至少再减/);
          return JSON.stringify({answer:"乙".repeat(++attempts===1?first:attempts===2?second:98),files:[]});
        }
        measures.push((data as {lengthCheck:{actual:number}}).lengthCheck.actual);
        return JSON.stringify({decision:"PASS",checks:[{target:"答复",matches:true,evidence:"测试正文"}],issues:[]});
      });
    assert.equal(attempts,expected);
    assert.equal(result.verdict.decision==="PASS",pass);
    assert.deepEqual(measures,pass?[98]:[]);
    const terminal=expected===2&&!pass;
    assert.equal(result.verdict.localRejection?.reason,terminal?"repairs_exhausted":undefined);
    assert.equal(evidence(store,contract).filter(e=>e.kind==="verification").length,1+expected);
    if(terminal){
      assert.equal(result.verdict.issues[0].code,"MARKDOWN_LENGTH");
      assert.equal(result.verdict.checks,undefined);
    }
    if(!pass)assert.match(result.answer,/要求最多 100 字/);
  }
});
test("alternate drafts or defects cannot trigger an endless repair cycle",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-cycle-")),store=new Store(root);
  t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
  for(const kind of ["draft","issue"]){
    const c=openContract(store,{id:kind,goal:"核对两份材料并逐条汇总差异。"});
    let reviews=0,repairs=0;
    const r=await deliver(store,c,root,"初稿",{provider:"test",model:"fixture"},
      {inputTokens:0,outputTokens:0,costUsd:0},{started:Date.now(),alive:()=>true},async(_s,_p,data:any)=>{
        if(data.allowed){
          repairs++;
          assert.ok(repairs<=2);
          return JSON.stringify({answer:repairs===1?"第二稿":kind==="draft"?"初稿":"第三稿"});
        }
        const code=++reviews%2===1?"A":"B";
        return JSON.stringify({decision:"REPAIR_REQUIRED",checks:[{target:"答复",matches:false,evidence:"未通过"}],
          issues:[{code,target:"答复",detail:"问题"+reviews}]});
      });
    assert.equal(reviews,kind==="draft"?2:3);
    assert.equal(repairs,2);
    assert.equal(r.verdict.decision,"REPAIR_REQUIRED");
    assert.ok(evidence(store,c).some(x=>x.kind==="repair"&&x.payload.method===(kind==="draft"?"repeated_draft":"repeated_findings")));
  }
});

test("review extends beyond 45 s only within remaining runtime and saves a redacted draft before budget exhaustion", async t=>{
 assert.equal(reviewAllowance(190000),120000);
 assert.equal(reviewAllowance(61000),61000);
 assert.equal(reviewAllowance(-1),0);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"heron-draft-"));
 const store=new Store(root);
 t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
 const original=process.env.RUN_MAX_RUNTIME_MS;
 process.env.RUN_MAX_RUNTIME_MS="60000";
 t.after(()=>{if(original===undefined)delete process.env.RUN_MAX_RUNTIME_MS;else process.env.RUN_MAX_RUNTIME_MS=original;});
 const c=openContract(store,{id:"test",runId:"test",taskId:"worker",goal:"核对两份材料并指出差异"});
 const result=await deliver(store,c,root,"初稿内容\npassword: hidden_value",{model:"deepseek-flash",provider:"deepseek"},
  {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>true,started:0});
 assert.equal(result.verdict.decision,"UNVERIFIED");
 assert.doesNotMatch(result.answer,/初稿内容|hidden_value/);
 const rows=evidence(store,c);
 assert.equal(rows[0].kind,"claim");
 assert.match(rows[0].payload.draft,/初稿内容/);
 assert.doesNotMatch(JSON.stringify(rows),/hidden_value/);
 assert.equal(rows[1].payload.issues[0].code,"REVIEW_BUDGET");
});
test("foreground reviews and format retries have independent timeouts even after a long tool sequence",async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-chat-window-")),store=new Store(dir);
 t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
 const c=openContract(store,{id:"chat-window",sessionId:"chat",goal:"核对两份材料并指出差异"});
 const windows:number[]=[];
 const result=await deliver(store,c,dir,"已逐项核对两份材料。",{model:"stub",provider:"test"},
   {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>true,started:Date.now()-360000,steps:152},
   async(_s,_p,_d,_target,_usage,ms,_excerpts,deadline)=>{
     assert.equal(deadline,undefined);
     windows.push(ms);
     if(windows.length===1){
       await new Promise(resolve=>setTimeout(resolve,10));
       return JSON.stringify({decision:"PASS",checks:[{target:"答复",evidence:"缺判定"}],issues:[]});
     }
     return JSON.stringify({decision:"PASS",checks:[{target:"答复",matches:true,evidence:"已核对"}],issues:[]});
   });
 assert.equal(result.verdict.decision,"PASS");
 assert.deepEqual(windows,[120000,120000]);
});
test("a completed observation still has its own review window after 180 seconds unless an overall limit is explicitly set",async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-idle-review-"));
 const store=new Store(dir);
 const original=process.env.RUN_MAX_RUNTIME_MS;
 t.after(()=>{
   if(original===undefined)delete process.env.RUN_MAX_RUNTIME_MS;
   else process.env.RUN_MAX_RUNTIME_MS=original;
   store.close();fs.rmSync(dir,{recursive:true,force:true});
 });
 for(const limit of ["","180000"]){
   process.env.RUN_MAX_RUNTIME_MS=limit;
   const id="observation-"+(limit||"idle");
   const c=openContract(store,{id,taskId:"task-"+id,runId:id,goal:"每日核对两份材料并指出差异"});
   const windows:number[]=[];
   const result=await deliver(store,c,dir,"已逐项核对两份材料，记录差异。",{model:"stub",provider:"test"},
     {inputTokens:0,outputTokens:0,costUsd:0},{alive:()=>true,started:Date.now()-190_000,steps:150,observation:true},
     async(_s,_prompt,_data,_target,_usage,ms)=>{
       windows.push(ms);
       return JSON.stringify({decision:"PASS",checks:[{target:"答复",matches:true,evidence:"已核对"}],issues:[]});
     });
   assert.deepEqual(windows,limit?[]:[120_000]);
   if(limit)assert.equal(result.verdict.issues[0]?.code,"REVIEW_BUDGET");
   else assert.equal(result.verdict.decision,"PASS");
 }
});
test("reject unlisted and duplicate writes",()=>{
 const data={answer:"ok",files:[{path:"x.md",text:"new"}]};
 assert.throws(()=>parsePatch(JSON.stringify(data),[]));
 assert.equal(parsePatch(JSON.stringify(data),["x.md"]).answer,"ok");
 data.files.push(data.files[0]);
 assert.throws(()=>parsePatch(JSON.stringify(data),["x.md"]));
});
test("answer-only parsing accepts only an extra closing brace before an empty file list and never enables writes",()=>{
 const answer='内容中保留标点 } 以及 "files"';
 const exact=JSON.stringify({answer})+',"files":[]}';
 assert.deepEqual(parsePatch(exact,[]),{answer,files:[],normalized:true});
 assert.throws(()=>parsePatch(exact,["x.md"]));
 assert.throws(()=>parsePatch('{"answer":"x"},"files":[{"path":"x.md","text":"changed"}]}',[]));
 assert.throws(()=>parsePatch('{"answer":"x","unverified":true},"files":[]}',[]));
 assert.throws(()=>parsePatch('{"answer":"x"} trailing text',[]));
});
test("a reviewer can refer to an unambiguous basename but never to another directory or input",()=>{
 const path="out/report.md";
 const c={contract:{goal:"",inputs:[] as string[],outputs:[path]},documents:{[path]:"v1"},
   receipts:[{path,hash:digest("v1"),call:"saved",status:"ok" as const,outputHash:"o",tool:"write_file"}],answer:"ok"};
 const choose=(target:string)=>repairSet(c,{decision:"REPAIR_REQUIRED",issues:[{target,code:"err",detail:"test"}]});
 assert.deepEqual(choose("report.md 第1项"),[path]);
 for(const target of ["old/report.md","off/report.md","out/report.md.bak","path/out/report.md","fake-report.md","../report.md"])
   assert.deepEqual(choose(target),[],target);
 c.contract.inputs.push("in/report.md");
 assert.deepEqual(choose("report.md"),[]);
 assert.deepEqual(choose("out/report.md"),[path]);
 c.contract.inputs.push(path);
 assert.deepEqual(choose(path),[]);
});
test("an appended ledger cannot be replaced by an automatic repair",()=>{
 const receipts=(["append","overwrite"] as const).map((writeMode,i)=>({tool:"write_file",status:"ok" as const,path:"ledger.csv",
   hash:digest("latest"),outputHash:"proof",call:String(i),writeMode}));
 const c={contract:{goal:"",inputs:[],outputs:["ledger.csv"]},receipts,documents:{"ledger.csv":"latest"},answer:"ok"};
 const check={decision:"REPAIR_REQUIRED" as const,issues:[{target:"ledger.csv",detail:"malformed",code:"CSV_WIDTH"}]};
 assert.deepEqual(repairSet(c,check),[]);
 assert.deepEqual(repairSet({...c,receipts:receipts.slice(0,1)},check),[]);
});
test("repair only target of this attempt and never change input",()=>{
 const c={contract:{goal:"",inputs:["a.md"],outputs:["a.md","b.md"]},documents:{"a.md":"1","b.md":"2"},receipts:["a.md","b.md"].map((p,i)=>({path:p,hash:digest(String(i+1)),call:p,status:"ok" as const,outputHash:p,tool:"write_file"})),answer:"好"};
 assert.deepEqual(repairSet(c,{decision:"REPAIR_REQUIRED",issues:["a.md","b.md"].map(target=>({target,code:"err",detail:"测试"}))}),["b.md"]);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"delivery-"));
 for(const [file,text] of Object.entries(c.documents))fs.writeFileSync(path.join(root,file),text);
 assert.equal(checkVersions(root,c),true);
 fs.writeFileSync(path.join(root,"a.md"),"diff");
 assert.equal(checkVersions(root,c),false);
});
