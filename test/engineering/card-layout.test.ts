import assert from "node:assert/strict";
import test from "node:test";
import {fitStudyCards} from "../../server/card-layout.js";
import {digest,type Receipt} from "../../server/quality.js";
import {textLength} from "../../server/markdown-length.js";
import {inspect,type Candidate} from "../../server/verifier.js";

function note(title:string,file:string):Receipt{
  const excerpt="知识库：课程笔记\n文件: "+file+" · 标签: #class\n\n# "+title+"\n示例正文";
  return {tool:"notes_read",call:file,status:"ok",excerpt,outputHash:digest(excerpt),clipped:false};
}
const source=[note("数的比较","数学/比较.md"),note("估算与校验","数学/估算.md")];
const draft=["# 数学复习卡","","## 卡1 比较",
  "①注意比较方向。保留原始小数位。",
  "②《数的比较》"+String.fromCharCode(96)+"数学/比较.md"+String.fromCharCode(96),
  "③误区：比较时忽略单位。",
  "④先做什么？答：让单位一致。","","## 卡2 估算",
  "①估算并非精确结果。应保留不确定性。",
  "②《估算与校验》"+String.fromCharCode(96)+"数学/估算.md"+String.fromCharCode(96),
  "③误区：省略误差范围。",
  "④是否相等？答：不能断言相等，误差约为 0.08。"].join("\n");
const full=textLength(draft);
function sample(limit:number):Candidate{
  return {answer:"这是尚未补完的原稿。",receipts:source.map(r=>({...r})),stage:"reply",documents:{},
    contract:{inputs:[],outputs:[],goal:"根据本地知识库检索“数学”，整理 2 张复习卡。每张卡包含：① 核心结论；② 来源笔记（标题 + 相对路径）；③ 易混点；④ 自测题和答案。输出 Markdown，≤"+limit+" 字。"}};
}
const issue={code:"SOURCE",target:"第二张",detail:"补充依据"};
function compact(limit=full-1,body=draft,x=sample(limit)){
  return fitStudyCards(x,body,[issue],limit);
}

test("compaction uses the least change that fits and keeps every four-field card, decimal, and citation",()=>{
  const levels=new Set<string>();
  for(let i=1;i<=full;i++){
    const limit=full-i;
    const x=sample(limit),before=JSON.stringify(x);
    const r=compact(limit,draft,x);
    assert.equal(before,JSON.stringify(x));
    if(!r)continue;
    levels.add(r.proof.style);
    assert.equal(r.proof.before,digest(draft));
    assert.equal(r.proof.after,digest(r.answer));
    assert.deepEqual(r.proof.references,[[1],[2]]);
    assert.ok(textLength(r.answer)<=limit);
    assert.equal(textLength(r.answer),r.proof.actual);
    for(const value of ["比较方向","保留原始小数位","估算并非精确结果","应保留不确定性","不能断言相等","0.08",
      "数的比较","数学/比较.md","估算与校验","数学/估算.md","是否相等？","让单位一致","比较时忽略单位","省略误差范围"])
      assert.ok(r.answer.includes(value),value);
    for(const marker of "①②③④")assert.equal(r.answer.split(marker).length,3);
    assert.equal(inspect({...x,answer:r.answer}).decision,"PASS");
  }
  assert.deepEqual([...levels],["references","headings","compact"]);
  assert.equal(compact(1),undefined);
  assert.equal(compact(full),undefined);
  assert.deepEqual(compact(full-1,draft.replaceAll("\n","\r\n"))!.answer,compact()!.answer);
});

test("only complete, unambiguous matching reads from one vault support references",()=>{
  for(const patch of [{status:"error"},{clipped:true},{redacted:true},{complete:false},{tool:"read_file"},
    {path:"其他.md"},{outputHash:"wrong"},{excerpt:"改动过的原文"}]){
    const x=sample(full-1);Object.assign(x.receipts[0],patch);
    assert.equal(compact(full-1,draft,x),undefined);
  }
  for(const replace of ["知识库：其他","知识库：课程笔记\n# 另一个标题","知识库：课程笔记\n…（内容已截断）"]){
    const x=sample(full-1),op=x.receipts[0];
    op.excerpt=op.excerpt!.replace("知识库：课程笔记",replace);op.outputHash=digest(op.excerpt);
    assert.equal(compact(full-1,draft,x),undefined);
  }
  const x=sample(full-1);x.receipts.push(source[0]);
  assert.equal(compact(full-1,draft,x),undefined);
});

test("do not reinterpret quoted text, inconsistent numbering, malformed fields, or unsupported paths",()=>{
  for(const [a,b] of [["卡1","卡01"],["卡1","卡2"],["数学复习卡","历史复习卡"],["数学/估算.md","数学/其他.md"],
    ["数的比较","估算与校验"],["②《","③《"],["先做什么？答：","先做什么？"],["④","④④"],
    ["①注意","①[注意](https://example.invalid/)"],["①注意","①注意\n另有条件"],["①注意","①**注意**"],
    ["估算.md","../估算.md"],["①注意","①注意 |"],["估算.md","估算.md#段落"]])
    assert.equal(compact(full-15,draft.replace(a,b)),undefined,b);
  assert.equal(compact(full-1,draft+"\n\n另有重要前提"),undefined);
});

test("a user layout, a disputed format, files or lack of a strict reply limit prevents compaction",()=>{
  const limit=full-1;
  for(const suffix of ["请保留标题。","严格按模板输出。","使用反引号。","不含来源。","每张不超过 80 字。"]){
    const x=sample(limit);x.contract.goal+=suffix;
    assert.equal(compact(limit,draft,x),undefined);
  }
  for(const patch of [{stage:"setup"},{stage:"execution"},{pending:[]},{actions:[{}]},{documents:{x:"abc"}},
    {plannedMarkdown:{title:"title"}},{pastedMaterial:"原文"},{answer:draft}]){
    const x=sample(limit);Object.assign(x,patch);
    assert.equal(compact(limit,draft,x),undefined);
  }
  const x=sample(limit);
  assert.equal(fitStudyCards(x,draft,[{...issue,detail:"修复排版"}],limit),undefined);
  assert.equal(fitStudyCards(x,draft,[issue],limit-1),undefined);
  x.contract.outputs.push("notes.md");
  assert.equal(compact(limit,draft,x),undefined);
});
