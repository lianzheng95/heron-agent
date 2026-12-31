import {test} from "node:test";
import assert from "node:assert/strict";
import {officeNames} from "../../server/apps/requested-copy.js";
import {outdatedExport,inspect,type Candidate} from "../../server/verifier.js";

const intro="A. 在线文档《分析》\nB. 在线表格《明细》\n";
const list="C. 导出在线文档 DOCX（`分析.docx`）与在线表格 XLSX。";
const chart="可添加图表（分布、变化）并导出 XLSX（`明细.xlsx`）。";
const names=(g:string)=>officeNames(g).map(n=>n.filename).sort();

test("a separate named export line must identify one specific kind and title",()=>{
  assert.deepEqual(names(intro+list),["分析.docx"]);
  assert.deepEqual(names(intro+chart+"\n"+list),["分析.docx","明细.xlsx"]);
  assert.deepEqual(names(intro+list.replace("文档 DOCX","表格 XLSX").replace("分析.docx","明细.xlsx")),["明细.xlsx"]);
  for(const text of [intro+list+"\n在线文档《另一份》",intro+list.replace("文档 DOCX","表格 DOCX"),
    intro+list.replace("在线文档",""),intro+list.replace("分析.docx","../分析.docx"),intro+list.replace("分析.docx","NUL.docx"),
    intro+list+" 另附 `原件.docx`",intro+"示例\n"+list,intro+"等待确认后导出\n"+list,intro+"可选：\n"+list,
    intro+"原文：\n"+list,intro+"邮件中写着：\n"+list,"请翻译：\n"+intro+list,
    intro+"> "+list,intro+list+"请先问我。",intro+list+"只给下载链接。"])assert.deepEqual(names(text),[],text);
});

test("a chart does not hide the workbook export, but optional or quoted exports stay out",()=>{
  assert.deepEqual(names("本次暂不调整数据。\n"+intro+chart),["明细.xlsx"]);
  for(const text of [intro+"如果需要，"+chart,intro+"按需：\n"+chart,intro+chart.replace("分布、变化","待确认"),
    intro+chart.replace("并导出","如需导出"),intro+chart+"仅在线",intro+chart+"\n请先确认",
    intro+"以下是原文\n"+chart,intro+chart.replace("明细.xlsx","A:明细.xlsx"),
    intro+chart.replace("并导出 XLSX","并导出 DOCX"),intro+chart.replace("并导出","并不要导出")])
    assert.deepEqual(names(text),[],text);
});

const build=(version=3):Candidate=>{
  const goal="请创建在线表格《明细》并导出 XLSX，文件名 `明细.xlsx`。";
  const docId="shtdoc_1234567890123456";
  return {stage:"reply",contract:{goal,inputs:[],outputs:[],executionDate:"2026-12-27"},answer:"已导出",documents:{},
    officeItems:[{id:docId,table:"office_sheets",revision:version,first:1,last:4,state:"observed",sha256:"abc"}],
    receipts:["明细","明细-v3"].map((n,i)=>({status:"ok",tool:"sheets_export",excerpt:"",complete:true,
      exported:{docId,revision:i+2,bytes:100,path:"office-exports/"+n+".xlsx",hash:"abc",textExtracted:true}}))} as Candidate;
};
test("an older requested copy fails locally even when there is another current file",()=>{
  const x=build();
  const issue=outdatedExport(x)!;
  assert.equal(issue.code,"OUTDATED_EXPORT");
  assert.match(issue.detail,/明细\.xlsx.*第 2 版.*第 3 版.*明细-v3\.xlsx/);
  assert.deepEqual(inspect(x),{decision:"UNVERIFIED",issues:[issue]});
  x.receipts[1].exported!.path="office-exports/明细-2.xlsx";
  assert.match(outdatedExport(x)!.detail,/明细-2\.xlsx/);
});
test("do not advertise an unrelated, older, unreadable or inconsistent export as a replacement",()=>{
  for(const change of [{path:"office-exports/其他.xlsx"},{path:"../明细-v3.xlsx"},{docId:"other"},
    {textExtracted:false},{revision:2},{formulaMismatches:1}]){
    const x=build();
    Object.assign(x.receipts[1].exported!,change);
    assert.match(outdatedExport(x)!.detail,/重新导出/);
  }
  const x=build();x.receipts.pop();
  assert.match(outdatedExport(x)!.detail,/重新导出/);
});
test("never infer a stale user file from a different object, unclear revision, or historical request",()=>{
  assert.equal(outdatedExport(build(2)),undefined);
  for(const change of [{state:"changed"},{state:"unavailable"},{sha256:undefined},{id:"other"},{table:"office_docs"}]){
    const x=build(); Object.assign(x.officeItems![0],change);
    assert.equal(outdatedExport(x),undefined);
  }
  const x=build();x.contract.goal+="保留各版。";assert.equal(outdatedExport(x),undefined);
  const y=build();y.receipts.shift();assert.equal(outdatedExport(y),undefined);
  const z=build();z.stage="setup";assert.equal(outdatedExport(z),undefined);
});
