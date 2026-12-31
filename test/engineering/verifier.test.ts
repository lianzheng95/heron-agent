import assert from "node:assert/strict";
import {test} from "node:test";
import {inspect,verdictFromText,reviewInput,review,markdownBudget,type Candidate} from "../../server/verifier.js";
import {publicPageLinks,buildArxivSearchQuery,formatArxivSearchXml,evidenceParameters} from "../../server/gateway.js";
import {boundReceipts} from "../../server/verifier.js";
import {parseContract} from "../../server/quality.js";
import {digest} from "../../server/quality.js";
import {DatabaseSync} from "node:sqlite";
import type {Store} from "../../server/store.js";
test("existing listed output needs an exact current read, semantic review and no explicit fresh write",()=>{
 const day="2026-12-21";
 const goal="生成当日输出：\n- daily-YYYY-MM-DD.md：简报";
 const path="daily-2026-12-21.md";
 const candidate=(instruction:string):Candidate=>({stage:"execution",contract:{...parseContract(instruction,day),executionDate:day},
   documents:{[path]:"本日记录"},receipts:[{call:"1",tool:"read_file",status:"ok",path,complete:true,hash:digest("本日记录"),outputHash:"1"}],
   answer:"已复核，沿用同日版本"});
 const x=candidate(goal);
 assert.deepEqual(inspect(x).issues,[]);
 assert.deepEqual(reviewInput(x).retainedOutputs,[path]);
 assert.deepEqual(reviewInput(x).artifacts,{});
 assert.equal(reviewInput(x).sources[path],"本日记录");
 for(const variant of [candidate(goal+"\n必须重新生成日报。"),candidate(goal+"\n写入 "+path),{...x,stage:"reply" as const},
   {...x,documents:{[path]:"后来更新"}},{...x,receipts:[{...x.receipts[0],complete:false}]},{...x,receipts:[]}]){
   assert.ok(inspect(variant).issues.some(i=>i.code==="MISSING_OUTPUT"));
 }
});
function sample():Candidate{
 return {contract:{goal:"读取 a.md 写入 b.md",inputs:["a.md"],outputs:["b.md"]},documents:{"a.md":"1","b.md":"2"},
 receipts:[{call:"1",tool:"read_file",status:"ok",path:"a.md",complete:true,hash:digest("1"),outputHash:"1"},
 {call:"2",tool:"write_file",status:"ok",path:"b.md",hash:digest("2"),outputHash:"2"}],answer:"完成 b.md"};
}
test("only exact query quotes in the current deliverable can confirm a search, without passing the argument list",()=>{
  const c=sample(),term="topic AND condition",queryDigest=digest(term);
  c.receipts.push({tool:"pubmed_search",status:"ok",queryDigest,outputHash:"x",call:"a"});
  c.documents["a.md"]="\x60"+term+"\x60"; // input only
  assert.equal(reviewInput(c).operations.at(-1)?.quotedQuery,undefined);
  c.documents["b.md"]=c.documents["a.md"];
  assert.equal(reviewInput(c).operations.at(-1)?.quotedQuery,term);
  c.documents["b.md"]="\x60other query\x60";
  assert.equal(reviewInput(c).operations.at(-1)?.quotedQuery,undefined);
  c.answer="检索式 \x60"+term+"\x60";
  assert.equal(reviewInput(c).operations.at(-1)?.quotedQuery,term);
  assert.ok(!JSON.stringify(reviewInput(c)).includes(queryDigest));
  c.receipts.at(-1)!.status="error";
  assert.equal(reviewInput(c).operations.at(-1)?.quotedQuery,undefined);
  assert.deepEqual(evidenceParameters("weather_forecast",{location:"hidden",days:3}),{provider:"Open-Meteo",days:3});
});
test("arXiv keyword declarations bind to audited successful calls without disclosing the remaining arguments",()=>{
  const c=sample();
  const db=new DatabaseSync(":memory:");
  try{
    db.exec("CREATE TABLE tool_calls(id TEXT PRIMARY KEY, name TEXT,status TEXT,args_json TEXT)");
    const store={db:{get:(q:string,id:string)=>db.prepare(q).get(id)}} as unknown as Store;
    const query='all:agent AND all:"language model" AND all:undisclosed';
    c.receipts.push({call:"a",status:"ok",tool:"arxiv_search",outputHash:"x",queryDigest:digest(query)});
    db.prepare("INSERT INTO tool_calls VALUES(?,?,?,?)").run("a","arxiv_search","ok",JSON.stringify({query}));
    c.documents["a.md"]="检索词：undisclosed";
    c.answer="相关性筛选：memory、tool use。";
    assert.equal(reviewInput(c,store).arxivTerms,undefined);
    c.documents["b.md"]="## 筛选标准\n- **检索关键词**：agent、agentic、Language model、multi-agent、harness 等，在全字段检索。";
    const result=reviewInput(c,store);
    assert.deepEqual(result.arxivTerms?.map(v=>v.operations),[[3],[],[3],[],[]]);
    assert.ok(!JSON.stringify(result.arxivTerms).includes("undisclosed"));
    assert.ok(!JSON.stringify(result).includes(query));
    c.receipts.at(-1)!.queryDigest=digest("mismatch");
    assert.equal(reviewInput(c,store).arxivTerms,undefined);
    c.receipts.at(-1)!.queryDigest=digest(query);
    db.exec("UPDATE tool_calls SET status='error'");
    assert.equal(reviewInput(c,store).arxivTerms,undefined);
  }finally{db.close();}
});
test("currency review uses declared quotation direction without forwarding arbitrary arguments or changing unrelated reviews",async()=>{
  assert.deepEqual(evidenceParameters("fx_rates",{base:"usd",symbols:"cny, eur",date:"2025-12-01",amount:927,other:"no"}),
    {base:"USD",symbols:"CNY,EUR",date:"2025-12-01"});
  assert.equal(evidenceParameters("fx_rates",{base:"usd-abc",symbols:"CNY,name",date:"private"}),undefined);
  const x=sample();
  x.receipts.push({call:"a",status:"ok",tool:"fx_rates",outputHash:"x",excerpt:"1 USD = 6 CNY"});
  for(const goal of ["分析汇率敏感性","查询汇率"]){
    x.contract.goal=goal;
    let prompt="";
    await review({} as Store,x,{provider:"deepseek",model:"deepseek-flash"},{inputTokens:0,outputTokens:0,costUsd:0},3000,
      async(_,instruction)=>{prompt=instruction;return JSON.stringify({decision:"PASS",issues:[],checks:[{target:"a",matches:true,evidence:"b"}]});});
    assert.equal(prompt.includes("倒数报价"),goal.includes("敏感性"));
  }
});
test("post-write readback of a dynamically named file cannot be evidence that the file existed before the run",()=>{
  const c=sample();
  c.contract.outputs=[];
  c.receipts.push({...c.receipts[1],call:"3",tool:"read_file"});
  const input=reviewInput(c);
  assert.deepEqual(input.sources,{"a.md":"1"});
  assert.deepEqual(input.artifacts,{"b.md":"2"});
  assert.deepEqual(input.operations.map(r=>r.index),[1,2,3]);
  assert.equal(input.operations[1].hash,input.operations[2].hash);
});
test("only mark a proven version current",()=>{
 const c=sample();
 assert.equal(inspect(c).decision,"PASS");
 c.documents["b.md"]="3";
 assert.equal(inspect(c).decision,"UNVERIFIED");
});
test("table width is checked against an explicit Markdown header only, skipping code and escaped delimiters",()=>{
  const c=sample();
  c.answer=["| 名称 | 价格 |","| --- | :---: |","| a\\|b | 12 |","| 缺了列 |","","~~~","| a | b |","|---|---|","| x |","~~~"].join("\n");
  const result=inspect(c);
  assert.deepEqual(result.issues.map(i=>i.code),["TABLE_WIDTH"]);
  assert.match(result.issues[0].detail,/第 4 行/);
});
test("near copy of an observed fingerprint is detected without guessing unrelated or abbreviated values",()=>{
  const c=sample();
  const fingerprint=digest("a page");
  c.receipts.push({call:"3",tool:"webpage_snapshot",status:"ok",outputHash:"3",excerpt:fingerprint});
  c.answer=[fingerprint.toUpperCase(),digest("unrelated"),fingerprint.slice(0,20)+"…"].join(" ");
  assert.equal(inspect(c).decision,"PASS");
  c.answer+=" "+fingerprint.slice(0,30)+fingerprint.slice(33);
  assert.deepEqual(inspect(c).issues.map(i=>i.code),["FINGERPRINT_MISMATCH"]);
});
test("stale inputs and absent writes cannot pass",()=>{
 const c=sample();
 c.documents["a.md"]="x";
 assert.equal(inspect(c).issues[0].code,"STALE_SOURCE");
 c.receipts.pop();
 assert.equal(inspect(c).issues.at(-1)?.code,"MISSING_OUTPUT");
});
test("incomplete receipt and unsubstantiated claims",()=>{
 const c=sample();
 c.receipts[0].complete=false;
 c.answer="已全部回读";
 assert.deepEqual(inspect(c).issues.map(i=>i.code),["SOURCE_INCOMPLETE","FALSE_READ"]);
});
test("invalid verifier text cannot promote a candidate",()=>{
 for(const s of ["PASS",'{"decision":"PASS","issues":[{}]}','{"decision":"ERROR","issues":[]}',"{}"])
 assert.throws(()=>verdictFromText(s));
 assert.equal(verdictFromText('{"checks":[{"target":"回复","evidence":"数值 2","matches":true}],"decision":"PASS","issues":[]}').decision,"PASS");
});
test("Markdown totals include links but never borrow a per-item or qualified limit",()=>{
  const x=sample();
  x.contract.goal="简介不超过 20 字。要求：中文 Markdown，≤100 字。";
  x.documents["b.md"]="词 ".repeat(90)+"[资料](https://example.org/a)";
  assert.equal(markdownBudget(x)?.limit,100);
  assert.equal(inspect(x).issues[0].code,"MARKDOWN_LENGTH");
  for(const goal of ["每段不超过 100 字。","输出 Markdown，≤100 字（不含链接）。","正文不超过 30 字。","输出 Markdown，最多 100 字的短评三则。"]){
    x.contract.goal=goal;
    assert.equal(markdownBudget(x),undefined);
  }
  x.contract.goal="输出 Markdown，最多 120 字。";
  x.contract.outputs=[];
  assert.equal(markdownBudget(x)?.target,"答复");
  assert.equal(parseContract("仅作一次总结。输出 Markdown，最多 120 字。").mode,"complex");
  assert.equal(parseContract("按以下要求整理这份数据。① 核对收支 ② 金额分类 ③ 退款分类。"+"依据实际数据。".repeat(16)).mode,"complex");
});
test("article links are resolved as citations, never copied from scripts, internal or secret targets",()=>{
  const anchors=['<a href="/help?a=1&amp;token=hide">私密</a>',"<a href='/docs?a=1'>筛选</a>",
    '<a href="http://localhost/private">本地</a>','<a href="javascript:danger()">脚本</a>',
    '<a href="//user:pw@domain.com">账户</a>','<a data-href="/sample">假链接</a>',
    '<a href="/post?id=42&amp;lang=en"><b>Original</b></a>','<script><a href="/script">忽略</a></script>'];
  const body='<a href="/header">Nav</a><article>'+anchors.join("")+'</article>';
  assert.equal(publicPageLinks(body,"https://example.org/news/"),"Original → https://example.org/post?id=42&lang=en");
});
test("explicit body limit excludes only separate reference sections and ignores formatting overhead",()=>{
  const x=sample();
  x.contract.goal="要求：正文不超过 100 字（不含来源行）。";
  x.contract.outputs=[];
  x.answer="**"+"甲".repeat(99)+"**\n## 5. 来源\n"+"乙".repeat(200);
  assert.equal(markdownBudget(x)?.actual,99);
  assert.equal(inspect(x).decision,"PASS");
  x.answer="甲".repeat(101)+"\n**来源说明**：邮件";
  assert.equal(inspect(x).issues[0].code,"MARKDOWN_LENGTH");
  x.answer+="\n## 正文续篇";
  assert.equal(markdownBudget(x),undefined);
});
test("compact searches disclose clipping and a focused entry can supply the actual abstract and subject categories",()=>{
  const query="submittedDate:[202612010000 TO 202612152359]";
  assert.equal(buildArxivSearchQuery(query),query);
  const entry="<entry><id>https://arxiv.org/abs/2612.12345v1</id><category term='cs.CL'/><category term='cs.AI'/><title>Test</title><summary>"+
    "x".repeat(1200)+" Late finding.</summary></entry>";
  const one=formatArxivSearchXml("<feed>"+entry+"</feed>");
  assert.match(one,/categories cs.CL, cs.AI/);
  assert.match(one,/Late finding/);
  assert.doesNotMatch(one,/截断/);
  assert.match(formatArxivSearchXml("<feed>"+entry.repeat(20)+"</feed>"),/摘要截断/);
  const receipt:Candidate["receipts"][number]={tool:"arxiv_search",status:"ok",outputHash:"a",call:"b",
    excerpt:"x".repeat(6500)+"\n\n---\n\n"+one};
  boundReceipts([receipt],"入选论文 2612.12345v1",5000);
  assert.equal(receipt.passages?.[0]?.text,one);
  assert.equal(receipt.passages?.[0]?.offset,6507);
});
