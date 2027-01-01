import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {digest,type Contract,type Receipt,type Evidence} from "../../server/quality.js";
import {RunDrafts} from "../../server/run-drafts.js";
import {hubAudit,hubHint,alignHub} from "../../server/plugins/hub-comparison.js";
import {type Candidate,inspect} from "../../server/verifier.js";

const file="daily.jsonl",audit="check.jsonl",date="2026-05-03";
const goal="用 hf_search_models 比较上次快照，追加到 "+file+"。R1=likes 较上次增长 ≥20% 且上次 likes≥100；"+
  "R2=新进入前 3 且 likes≥1000；审计追加到 "+audit+"，含 no_alert_reason。";
const contract={goal,runId:"run",id:"run",taskId:"task",executionDate:date,inputs:[],outputs:[file,audit]} as Contract;
const json=(s:unknown)=>JSON.stringify(s)+"\n";
const entry=(id:string,rank:number,likes:number)=>({id,rank,likes,downloads:845});
const old={date,fetched_at:date+"T08:11:42+08:00",models:[entry("a/red",1,1200),entry("b/blue",2,200)],datasets:[entry("data",1,780)]};
const now={date,fetched_at:date+"T09:12:13+08:00",models:[entry("a/red",1,1206),entry("b/blue",2,202)],datasets:[entry("data",1,780)]};
const reason="两榜比较：4 条可比条目 likes 增幅低于 2%。";
const row={date,fetched_at:now.fetched_at,rules:["R1","R2"],alerts:[],no_alert_reason:reason};
const lead="快照已追加到 "+file+"，审计已追加到 "+audit+"。";
const op=(payload:Receipt)=>({kind:"operation",payload} as Evidence);
function setup(t:TestContext,opts:{prior?:typeof old;current?:typeof now;skipRead?:boolean;raw?:string;sortLine?:string}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"hub-fixture-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const drafts=new RunDrafts("run",root);
  const current=opts.current??now,original=json(opts.prior??old);
  fs.writeFileSync(path.join(root,file),original);
  const history=(["models","datasets"] as const).map(k=>{
    const entries=current[k],models=k==="models";
    const excerpt="Hugging Face "+(models?"模型":"数据集")+"检索结果（共 "+entries.length+" 条）：\n"+
      (opts.sortLine ? opts.sortLine + "\n" : "") + entries.map(v=>"- "+v.id+" (♥"+v.likes+" · ↓"+v.downloads+")\n  https://huggingface.co/"+
        (models?"":"datasets/")+v.id).join("\n");
    return op({tool:"hf_search_models",call:k,status:"ok",excerpt,outputHash:digest(excerpt),parameters:{limit:entries.length}});
  });
  if(!opts.skipRead)drafts.read(root,file);
  history.push(op({tool:"read_file",path:file,call:"read",status:"ok",hash:digest(original),bytes:Buffer.byteLength(original),
    complete:true,displayedChars:original.length,outputHash:"read"}));
  const staged=drafts.write(root,file,opts.raw??json(current),"append");
  const hint=hubHint(contract,history,root,drafts,staged)?.text;
  history.push(op({tool:"write_file",path:file,call:"snapshot",status:"ok",hash:staged.hash,bytes:staged.bytes,
    staged:true,writeMode:"append",outputHash:"output",hubBase:digest(original)}));
  const amend=(text=json(row),c=contract)=>hubAudit(c,history,root,drafts,audit,text);
  const fix=(s:string)=>amend(json({...row,no_alert_reason:s}));
  const candidate=(s:string):Candidate=>{
    const {content,proof}=fix(s)!;
    const r=drafts.write(root,audit,content,"append");
    return {stage:"execution",contract,answer:lead+s,documents:{[file]:drafts.read(root,file).text,[audit]:content},
      receipts:[...history.map(h=>h.payload),{tool:"write_file",path:audit,call:"audit",hash:r.hash,bytes:r.bytes,
        staged:true,writeMode:"append",status:"ok",outputHash:"ok",hubAudit:proof,hubRowBytes:Buffer.byteLength(content)}]};
  };
  return {amend,fix,history,hint,root,drafts,original,candidate};
}
test("the sort metadata is bounded and cannot introduce extra catalog rows", t => {
  const sortLine = "请求排序=trending（降序），仅限返回样本，未核验发布者身份。";
  assert.match(setup(t, {sortLine}).hint!, /共有3项/);
  for (const line of [sortLine + "额外", sortLine.replace("trending", "other"), sortLine + "\n" + sortLine])
    assert.equal(setup(t, {sortLine: line}).hint, undefined);
});

test("paired ranks and distinct maxima come from observed counts, with no identifiers in the hint",t=>{
  const {hint,fix,root,original}=setup(t);
  assert.match(hint!,/今日第2条快照，共有3项，点赞变化2项、持平1项/);
  assert.match(hint!,/models 最大增量 #1 \(\+6\)，最大增幅 #2 \(1.00%\)/);
  assert.doesNotMatch(hint!,/a\/red|b\/blue/);
  const r=fix("2个模型 likes 增幅最大为 a/red（1200→1206，+0.50%）。")!;
  assert.match(r.content,/最大为 b\/blue（200→202，\+1.00%）/);
  const a=fix("R1 方面 likes 增幅最高的是 a/red（1200→1206，+6，约 +0.50%）。")!;
  assert.match(a.content,/likes 绝对增量最高的是 a\/red/);
  assert.equal(fs.readFileSync(path.join(root,file),"utf8"),original);
  assert.ok(!fs.existsSync(path.join(root,audit)));
});
test("only the literal reason changes, preserving CRLF, whitespace, time, rules and history",t=>{
  const {amend,fix}=setup(t);
  const raw=json(row).replace(/":/g,'": ').replace("\n","\r\n");
  const r=amend(raw)!;
  assert.equal(r.content,raw.replace("4 条","3 条"));
  assert.equal(r.proof.requestedHash,digest(raw));assert.equal(r.proof.adjustedHash,digest(r.content));
  assert.equal(r.proof.adjustedBytes,Buffer.byteLength(r.content));
  assert.deepEqual(r.proof.metrics,["comparable"]);
  assert.equal(amend(r.content),undefined);
  assert.match(fix("两次快照共有的 3 个条目 likes 均有小幅变动。")!.content,/2 项变化、1 项持平/);
});
test("stale or invented reads, changed files, and partial or mismatched tool evidence cannot authorize an edit",t=>{
  assert.equal(setup(t,{skipRead:true}).amend(),undefined);
  for(const [index,change] of [[0,{status:"error"}],[1,{clipped:true}],[1,{redacted:true}],[1,{parameters:{limit:99}}],
    [0,{outputHash:"fake"}],[2,{hash:"fake"}],[2,{complete:false}],[2,{displayedChars:1}]] as const){
    const {amend,history}=setup(t);
    Object.assign(history[index].payload,change);assert.equal(amend(),undefined);
  }
  const {amend,history,root}=setup(t);
  const q=history[0].payload;
  q.excerpt=q.excerpt.replace("♥1206","♥1208");q.outputHash=digest(q.excerpt);
  assert.equal(amend(),undefined);
  q.excerpt=q.excerpt.replace("♥1208","♥1206");q.outputHash=digest(q.excerpt);
  fs.appendFileSync(path.join(root,file),"\n");assert.equal(amend(),undefined);
});
test("the boundary of R1, changed membership, ranks, zero base, duplicate keys and non-adjacent rows are excluded",t=>{
  for(const models of [[now.models[0],entry("b/blue",2,240)],[now.models[0],entry("c/green",2,208)],
    [now.models[0],entry("b/blue",1,208)],[now.models[0],entry("a/red",2,208)],[now.models[0],entry("b/blue",2,199)]]){
    const {amend,hint}=setup(t,{current:{...now,models}});assert.equal(hint,undefined);assert.equal(amend(),undefined);
  }
  assert.equal(setup(t,{prior:{...old,models:[old.models[0],entry("b/blue",2,0)]}}).amend(),undefined);
  for(const raw of [json(now)+json(now),json(now).replace('{"date":','{"date":"x","date":'),json({...now,fetched_at:old.fetched_at})])
    assert.equal(setup(t,{raw}).amend(),undefined);
});
test("preserve alert decisions, conflicting instructions, quotations, counterfactuals and correct quantitative claims",t=>{
  const {amend,fix}=setup(t);
  for(const change of [{alerts:[1]},{rules:["R2"]},{rules:{R1:"other",R2:"other"}},{date:"2026-03-01"},{extra:true}])
    assert.equal(amend(json({...row,...change})),undefined);
  for(const goal2 of [goal+"禁止改写。",goal+"R3=新增。",goal.replace("20%","2%"),goal.replace(audit,"a.jsonl")])
    assert.equal(amend(json(row),{...contract,goal:goal2}),undefined);
  for(const text of ["例如"+reason,"如果"+reason,"“"+reason+"”","昨日"+reason,reason.replace("4","3"),
    "2个模型 likes 增幅最大为 b/blue（200→202，+1.00%）。","2个模型 likes 增幅最大为 a/red（1200→1207，+0.50%）。"])
    assert.equal(fix(text),undefined);
});
test("final wording correction requires two verified drafts and is idempotent, scoped and reversible by rejection",t=>{
  const {candidate}=setup(t);
  const x=candidate(reason),fixed=alignHub(x);
  assert.equal(fixed,lead+reason.replace("4","3"));
  assert.ok(inspect(x).issues.some(i=>i.code==="STALE_HUB_COMPARISON"));
  assert.equal(alignHub({...x,answer:fixed!}),undefined);
  for(const k of [file,audit])assert.equal(alignHub({...x,documents:{...x.documents,[k]:x.documents[k]+" "}}),undefined);
  assert.equal(alignHub({...x,answer:"引用"+x.answer.split("。")[1]+"。"+lead}),undefined);
  assert.equal(alignHub({...x,pending:[{path:audit,previous:"x"}]}),undefined);
  assert.equal(alignHub({...x,stage:"reply"}),undefined);
  x.receipts.at(-1)!.hubAudit!.snapshotHash="fake";
  assert.equal(alignHub(x),undefined);
});
test("arithmetic checks survive paraphrased rules but do not grant an automatic rewrite",t=>{
  const {history,root,drafts,amend}=setup(t);
  const other={...contract,goal:goal.replaceAll("=", "：")};
  const text="likes 最大增幅为 a/red 由 1200 增至 1206（+0.50%）。";
  assert.equal(amend(json(row),other),undefined);
  const candidate=(s:string):Candidate=>{
    const body=json({...row,no_alert_reason:s});
    return {stage:"execution",contract:other,answer:lead,documents:{[file]:drafts.read(root,file).text,[audit]:body},
      receipts:[...history.map(h=>h.payload),{tool:"write_file",call:"a",path:audit,outputHash:"o",hash:digest(body),
        status:"ok",writeMode:"append",staged:true,hubRowBytes:Buffer.byteLength(body)}]};
  };
  const finding=(x:Candidate)=>inspect(x).issues.find(i=>i.code==="HUB_RATE_MISMATCH");
  assert.match(finding(candidate(text))!.detail,/1200→1206.*200→202/);
  for(const s of ["部分条目"+text,"假设"+text,"模型的"+text,"前 1 条"+text,
    text.replace("1200","12000"),text.replace("1206","12061"),"likes 最大增幅为 b/blue 由 200 到 202。"])
    assert.equal(finding(candidate(s)),undefined);
  const x=candidate(text);
  x.receipts.push(x.receipts.at(-1)!);
  assert.equal(finding(x),undefined);
  x.receipts.pop();
  x.receipts.at(-2)!.hubBase="different";
  assert.equal(finding(x),undefined);
});
test("lower ranks may switch for the ID-based hint only, never for an edit or a change in the top three",t=>{
  const prior={...old,models:[...old.models,entry("three",3,470),entry("four",4,700),entry("five",5,102)]};
  const current={...now,models:[...now.models,entry("three",3,472),entry("five",4,108),entry("four",5,700)]};
  const {hint,amend}=setup(t,{prior,current});
  assert.match(hint!,/两榜最大增幅 models #4 \(5.88%\)/);
  assert.equal(amend(),undefined);
  current.models[2]=entry("five",3,108);current.models[3]=entry("three",4,472);
  assert.equal(setup(t,{prior,current}).hint,undefined);
});
