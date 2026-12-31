import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import {Store} from "../../server/store.js";
import {executeTool} from "../../server/gateway.js";
import {openContract,evidence,parseContract,appendEvidence,digest,type Receipt} from "../../server/quality.js";
import {describeSample} from "../../server/github-evidence.js";
import {scopeReleaseWrite,scopeReleaseAnswer} from "../../server/release-count.js";
import {deliver} from "../../server/delivery.js";
import {PluginService} from "../../server/plugins/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";
import {closeOfficeDb} from "../../server/apps/db.js";
import {snapshotCandidate} from "../../server/verifier.js";

const file="out/window.md",goal="交叉核验并统计 GitHub 的 Nova Kit（nova/kit）近 7 天发布次数。单页必须说明抽样口径。写入 "+file+"。";
const c={id:"local",revision:1,sessionId:"a",...parseContract(goal)};
const {sample,summary}=describeSample(["2026-12-19","2026-12-17","2026-12-10"].map(publishedAt=>({publishedAt,prerelease:false})),
  3,"argument",false,7,new Date("2026-12-20T10:00:00Z"));
const source:Receipt={tool:"github_repo_releases",call:"a",status:"ok",outputHash:"hash",parameters:sample,excerpt:"仓库 nova/kit "+summary};
const table="| 项目 | 仓库 | 近7天发布次数 |\n|---|---|---|\n| Nova Kit | nova/kit | 2（窗口内完整计数） |";
const prose="Nova Kit 返回的 3 条最早到 2026-12-10，窗口内无截断，计数为 2。";
const ledger=(content=table,ops=[source])=>scopeReleaseWrite(c,ops,"write_file",{path:file,content});
const edit=ledger()!;
const saved:Receipt={tool:"write_file",call:"b",status:"ok",path:file,hash:edit?.proof.after,created:true,outputHash:"hash",countEdit:edit?.proof};
const stored=[source,saved];

test("scope requires a project, requested period and a unique successful structured source",()=>{
  assert.equal(edit.proof.source,1);assert.equal(edit.proof.before,digest(table));assert.equal(edit.proof.after,digest(String(edit.args.content)));
  assert.equal(edit.args.content,table.replace("窗口内完整计数","单页样本，总数未核实"));
  assert.equal(ledger(String(edit.args.content)),undefined);
  for(const p of [{singlePage:false},{windowCount:3},{limit:4},{unknownPublished:1},{unknownTrack:1},{windowEndUtc:"2026-12-14"}])
    assert.equal(ledger(table,[{...source,parameters:{...sample,...p}}]),undefined);
  for(const ops of [[],[source,source],[{...source,parameters:{limit:3}}],[{...source,status:"error" as const}],
    [{...source,redacted:true}],[source,{...source,tool:"web_fetch",excerpt:"URL: https://api.github.com/repos/nova/kit/releases?page=2"}]])
    assert.equal(ledger(table,ops),undefined);
});

test("uncertain subjects, citations, contrary wording and different counts remain untouched",()=>{
  for(const body of [table.replace("nova/kit","nova/kit-old"),table.replace("近7天","近17天"),table.replace("2（","12（"),
    table.replace("Nova Kit","Other Kit"),table.replace("2（","≥2（"),table.replace("项目","引述"),table+"\n"+table,
    table+"\n| Nova Kit | nova/new | 1 |","\x60\x60\x60\n"+table+"\n\x60\x60\x60","> "+table,
    table+"\n> "+prose,table+"\n不要说"+prose,table+"\n"+prose.replace("3 条","4 条")])
    assert.equal(ledger(body),undefined,body);
  for(const v of [{goal:goal+"逐字照录"},{goal:goal+"翻页"},{runId:"x"},{outputs:[]},{sessionId:undefined}])
    assert.equal(scopeReleaseWrite({...c,...v},[source],"write_file",{path:file,content:table}),undefined);
  assert.equal(scopeReleaseWrite(c,[source],"write_file",{path:file,content:table,mode:"append"}),undefined);
});

test("only a freshly bound draft supplies the project identity for other artifacts and replies",()=>{
  const args={title:"新稿",markdown:prose};
  const doc=(ops:Receipt[])=>scopeReleaseWrite(c,ops,"docs_create",args);
  assert.equal(doc(stored)?.proof.changes,1);
  for(const op of [{...saved,created:false},{...saved,hash:"old"},{...saved,status:"error" as const}])assert.equal(doc([source,op]),undefined);
  assert.equal(doc([...stored,{...saved,countEdit:undefined}]),undefined);
  assert.equal(doc([source]),undefined);
  assert.equal(scopeReleaseWrite(c,stored,"docs_create",{markdown:table.replace("nova/kit","nova/alternate")}),undefined);
  const x={stage:"reply" as const,receipts:stored,answer:prose,contract:c,documents:{[file]:String(edit.args.content)}};
  assert.match(scopeReleaseAnswer(x)!.answer,/单页样本在窗口内有 2 条/);
  for(const answer of [prose.replace("Nova Kit","Beta"),"引述"+prose,prose.replace("为 2","为 22"),"“"+prose+"”","无法证明"+prose])
    assert.equal(scopeReleaseAnswer({...x,answer}),undefined);
  assert.equal(scopeReleaseAnswer({...x,stage:"execution"}),undefined);
  assert.equal(scopeReleaseAnswer({...x,documents:{[file]:table}}),undefined);
});

test("office edits preserve formulas, non-target cells, and optimistic revision checks",()=>{
  const id="shtdoc_0000000000000001";
  const create:Receipt={...source,tool:"sheets_create",officeWrite:{table:"office_sheets",revision:1,id}};
  const args={id,values:[["Nova Kit",2,"=B1*3","近7天Release 2条（窗口内完整计数）"]]};
  const sheet=(ops:Receipt[],overrides={})=>scopeReleaseWrite(c,ops,"sheets_write_range",{...args,...overrides});
  const ok=sheet([...stored,create])!;
  assert.equal(ok.proof.changes,1);assert.equal(ok.args.expectedRevision,1);
  assert.equal(ok.proof.before,digest(JSON.stringify(args)));
  assert.deepEqual((ok.args.values as any[][])[0].slice(0,3),["Nova Kit",2,"=B1*3"]);
  assert.match(String(args.values[0][3]),/完整计数/);
  assert.equal(sheet(stored),undefined);
  for(const v of [{expectedRevision:2},{mode:"paste"},{id:"other"},{values:[["Beta",args.values[0][3]]]},{values:[["Nova Kit","="+args.values[0][3]]]}])
    assert.equal(sheet([...stored,create],v),undefined);
  assert.equal(sheet([...stored,create,{...create,tool:"sheets_write_range",officeWrite:{table:"office_sheets",revision:3,id}}]),undefined);
  const slides=[{notes:prose,bullets:["Nova Kit：1.0 / 2026-12-19；近7天 Release 2（窗口内完整计数）"]}];
  assert.equal(scopeReleaseWrite(c,stored,"slides_create",{slides})?.proof.changes,2);
});

function setup(t:TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-sample-")),store=new Store(dir);
  const plugins=new PluginService(store,BUILTIN_PLUGINS);
  plugins.update("office_docs",{enabled:true});
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const workspaceDir=store.defaultFilesDir(),contract=openContract(store,{id:"draft",goal,sessionId:store.createChatSession().id});
  const ctx={plugins,contract,directOfficeSession:contract.sessionId,workspaceDir,allowedTools:["write_file","read_file","docs_create","docs_read"]};
  appendEvidence(store,contract,"operation",source);
  const body=()=>fs.readFileSync(path.join(workspaceDir,file),"utf8");
  const write=(context=ctx)=>executeTool(store,context,"write_file",{path:file,content:table});
  return {ctx,store,write,body,workspaceDir,contract};
}

test("a narrowed draft is independently reviewed together with the actual online readback",async t=>{
  const {ctx,store,write,body,workspaceDir,contract}=setup(t);
  assert.equal((await write()).fileEvidence?.hash,edit.proof.after);
  assert.equal(body(),edit.args.content);
  const doc=await executeTool(store,ctx,"docs_create",{title:"稿件",markdown:prose});
  assert.equal(doc.isError,false);
  const candidate=snapshotCandidate(store,contract,workspaceDir,prose);
  assert.match(JSON.stringify(candidate.officeItems?.[0].content),/单页样本在窗口内有 2 条/);
  let calls=0;
  const result=await deliver(store,contract,workspaceDir,prose,{model:"stub",provider:"stub"},
    {costUsd:0,inputTokens:0,outputTokens:0},{started:Date.now(),alive:()=>true},async(_store,_prompt,input:any)=>{
      calls++;
      assert.match(input.finalReply,/总数未核实/);assert.equal(input.operations[1].countEdit.source,1);
      assert.equal(input.operations[2].countEdit.changes,1);
      return JSON.stringify({decision:"FAIL",issues:[{code:"missing",target:"正文",detail:"尚缺证据"}],checks:[{target:"正文",evidence:"缺漏",matches:false}]});
    });
  assert.equal(calls,1);
  assert.ok(evidence(store,contract).some(v=>v.payload.tool==="release_count"));
  assert.equal(result.verdict.decision,"FAIL");
});

test("a revoked tool, missing read grant, wrong chat and pre-existing file get no scope edit",async t=>{
  const {ctx,store,write,body,contract}=setup(t);
  assert.equal((await write({...ctx,allowedTools:[]})).isError,true);
  assert.equal((await write({...ctx,directOfficeSession:"other"})).isError,false);
  assert.equal(body(),table);assert.equal((await write()).fileEvidence?.created,false);assert.equal(body(),table);
  assert.ok(evidence(store,contract).every(e=>!e.payload.countEdit));
  const fresh=setup(t);
  assert.equal((await fresh.write()).fileEvidence?.hash,edit.proof.after);
  const out=await executeTool(fresh.store,{...fresh.ctx,allowedTools:["docs_create"]},"docs_create",{title:"文档",markdown:prose});
  assert.ok(!out.isError&&!fresh.body().includes("完整计数"));
  assert.equal(evidence(fresh.store,fresh.contract).at(-1)?.payload.countEdit,undefined);
  fs.writeFileSync(path.join(fresh.workspaceDir,file),"用户的新稿");
  await executeTool(fresh.store,fresh.ctx,"docs_create",{title:"另一稿",markdown:prose});
  assert.equal(evidence(fresh.store,fresh.contract).at(-1)?.payload.countEdit,undefined);
  assert.equal(fresh.body(),"用户的新稿");
});
