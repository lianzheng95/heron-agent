import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {alipayPlugin,expenseShare} from "../../server/plugins/builtin/alipay.js";
import {Store} from "../../server/store.js";
import {stripHtml} from "../../server/net.js";
import {matchingCalendarName} from "../../server/plugins/builtin/calendar.js";
import {releaseRequest} from "../../server/github-evidence.js";
import {readLimit,reviewLimits} from "../../server/source-claims.js";

test("calendar attribution requires an actual matching calendar label, never a title or private URL",()=>{
  const event="BEGIN:VEVENT\r\nSUMMARY:Team Lab\r\nX-WR-CALNAME:Team Lab\r\nEND:VEVENT";
  const sample=(header:string)=>"BEGIN:VCALENDAR\r\n"+header+"\r\n"+event+"\r\nEND:VCALENDAR";
  const match=(s:string)=>s==="Team Lab";
  const valid=sample("X-WR-CALNAME:Team\r\n  Lab");
  assert.match(matchingCalendarName(valid,match),/Team Lab/);
  assert.equal(matchingCalendarName(valid),"");
  assert.equal(matchingCalendarName(valid,()=>false),"");
  for(const header of ["","X-WR-CALNAME:Other","X-WR-CALNAME:Team Lab\r\nX-WR-CALNAME:Other"]){
    assert.equal(matchingCalendarName(sample(header),match),"");
  }
  for(const invalid of ["person@example.org","https://example.org/ics","private-abc","a".repeat(100)]){
    assert.equal(matchingCalendarName(sample("X-WR-CALNAME:"+invalid),()=>true),"");
  }
  assert.equal(matchingCalendarName(valid+"\n"+valid,match),"");
});
test("a singular latest stable request does not require a review of the entire search page",()=>{
  for(const text of ["列出最近的正式版，说明主要变化","请确认最新稳定版本。","查最新一个正式版"]){
    assert.equal(releaseRequest(text).latestStable,true);
  }
  for(const text of ["汇总最近三次正式版","最新正式版和前一版","不要看最新正式版","最新正式版，分别列出每个版本","近90天发布次数","最新正式版和预发布"]){
    assert.ok(!releaseRequest(text).latestStable,text);
  }
});
test("structured page fields retain term and value boundaries",()=>{
  const html="<dl><dt>Group</dt><dd>Example</dd><dt>Updates</dt><dd>234</dd></dl>";
  assert.equal(stripHtml(html,true),"Group\nExample\nUpdates\n234");
  assert.equal(stripHtml(html),"Group Example Updates 234");
});
test("read guidance is restricted to selected successful operations",()=>{
  assert.equal(readLimit("toString"),undefined);
  assert.equal(reviewLimits([{tool:"resume_status",status:"error"},{tool:"other",status:"ok"}]),"");
  const row={tool:"hn_search",status:"ok"};
  const text=reviewLimits([row,row,{tool:"hn_top_stories",status:"ok"},{tool:"github_search_code",status:"denied"}]);
  assert.equal(text.split("评论量").length,2);
  assert.doesNotMatch(text,/仓库/);
  assert.match(reviewLimits([{tool:"package_info",status:"ok"}]),/安装/);
});

test("review only explains the web alias with a successful gateway read",()=>{
  for(const tool of ["fetch_url","webpage_snapshot","other"])
    assert.doesNotMatch(reviewLimits([{tool,status:"ok"}]),/fetch_url/);
  assert.equal(reviewLimits([{tool:"web_fetch",status:"failed"}]),"");
  assert.match(reviewLimits([{tool:"web_fetch",status:"ok"}]),/fetch_url.*web_fetch/);
  assert.match(readLimit("resume_status")!,/摘要.*代表经历/);
  assert.match(readLimit("pubmed_search")!,/未提及/);
});
test("expense shares round half-up at two decimals and reject missing denominators",()=>{
  assert.match(expenseShare(1,32),/3\.13%$/);
  assert.match(expenseShare(1,3),/33\.33%$/);
  assert.match(expenseShare(0,3),/ 0\.00%$/);
  for(const [part,whole] of [[0,0],[1,0],[4,3],[-1,2],[NaN,1],[1,Infinity],[1,1e20]])
    assert.equal(expenseShare(part,whole),"");
});
test("Alipay category shares include omitted categories and exclude other directions and months",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"category-share-"));
  const store=new Store(path.join(root,"store"));
  t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
  const dir=path.join(root,"bills");
  fs.mkdirSync(dir);
  const rows=["交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注"];
  for(const [i,n] of [7,5,4,3,1,1,80,55,63].entries()){
    const date=i===8?"2026-09":"2026-10";
    const direction=i===6?"收入":i===7?"不计收支":"支出";
    rows.push(`${date}-01 12:30:00,类别${i},商家,商品,${direction},${n},余额,交易成功,20261001${i},,`);
  }
  fs.writeFileSync(path.join(dir,"bills.csv"),rows.join("\r\n"));
  const summary=alipayPlugin.tools.find(t=>t.name==="alipay_summary")!;
  const result=await summary.execute!({store,pluginId:"alipay",config:{billsDir:dir}},{month:"2026-10"});
  const receipt=result.content.map(c=>c.text).join("\n");
  assert.ok(!result.isError,receipt);
  assert.match(receipt,/类别0：¥7.00.*33\.33%/);
  assert.match(receipt,/支出：¥21\.00/);
  assert.equal(receipt.match(/占当月账单支出/g)?.length,5);
});
