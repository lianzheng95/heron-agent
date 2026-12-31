import {test} from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {exportFacts} from "../../server/apps/export-proof.js";
import {compareLiteral,decimalText,filterFor,isoDay} from "../../server/apps/sheets/evidence-criteria.js";

// Deliberately supply both good and bad caches without using Heron's evaluator.
async function sheet(cells:Record<string,number|string|[string,number|string]>){
  const book=new ExcelJS.Workbook(),tab=book.addWorksheet("检查");
  for(const [id,v] of Object.entries(cells))
    tab.getCell(id).value=Array.isArray(v)?{formula:v[0],result:v[1]}:v;
  const out=exportFacts("xlsx",Buffer.from(await book.xlsx.writeBuffer()));
  assert.ok("sheets" in out);
  return out.sheets[0];
}

test("date differences require unambiguous calendar inputs, including leap days and reversed dates",async()=>{
  const s=await sheet({A1:"2024-03-01",A2:"2024-02-28",A3:"2025-02-29",A4:"03/05/2025",
    B1:["IFERROR(A1-A2,DATEVALUE(A1)-DATEVALUE(A2))",2],
    B2:["IFERROR(A2-A1,DATEVALUE(A2)-DATEVALUE(A1))",2],
    B3:["DATEVALUE(A3)",5],B4:["DATEVALUE(A4)",2],B5:["IFERROR(MISSING(A1),0)",0],
    C1:["IFERROR(A1-A2,1)",1],C2:["IFERROR(3+4,0)",7]});
  assert.equal(s.checked,3);
  assert.deepEqual(s.differences,[["B2",2,-2]]);
  assert.equal(isoDay("1900-02-29"),undefined);
  assert.equal(isoDay("1900-03-01"),61);
  assert.equal(isoDay("2024-03-01T00:00:00Z"),undefined);
});

test("the actual result is recomputed for comparison filters made with & and numeric offsets",async()=>{
  const s=await sheet({A1:20,A2:21,A3:24,A4:26,B1:"open",B2:"done",B3:"open",B4:"open",C1:21,
    D1:['COUNTIFS(A1:A4,">="&C1,A1:A4,"<="&C1+3,B1:B4,"<>done")',1],
    D2:['SUMIF(A1:A4,">=24")',50],D3:['SUMIF(B1:B4,"op*",A1:A4)',70],
    D4:['AVERAGEIFS(A1:A4,B1:B4,"done")',21],D5:['COUNTIF(A1:A4,"21")',1],
    D6:['COUNTIFS(B1:B4,"*ne",A1:A4,"<21")',0]});
  assert.equal(s.checked,6);
  assert.equal(s.mismatches,0);
});

test("unambiguous wildcard filters use literal characters and reject unsupported expressions",()=>{
  for(const [mask,value,y] of [['*A.B*','_a.b_',true],['*a.b*','acb',false],
    ['<>DONE','done',false],['完成*','完成-01',true],['*通知','审批通知',true],
    ['高','偏高',false],['<=2.5',2.6,false],['>=-2',-1,true],['',null,true]] as const)
    assert.equal(filterFor(mask)?.(value),y);
  for(const mask of ["*","<>","x?","x~*","a*b","*>*<*","10%"," 1",">="])
    assert.equal(filterFor(mask),undefined,mask);
  assert.equal(filterFor("1")?.("001"),undefined);
  assert.equal(compareLiteral(null,0,"="),undefined);
  assert.equal(compareLiteral(0,"","="),false);
});

test("absent cells count as blank only where the function defines that operation",async()=>{
  const s=await sheet({A1:5,A3:0,B1:"收入",B3:"支出",C1:["COUNTBLANK(A1:A3)",1],
    C2:["COUNTA(A1:A3)",2],C3:["COUNT(B1:B3)",0],C4:['COUNTIF(B1:B3,"")',1],
    D1:['IF(OR(A1="",A2=""),"空白",A1-A2)',"空白"],
    D2:['IF(AND(A3<>"",A3=0),"零","缺失")',"零"],
    D3:["A2+1",1],D4:["UNKNOWN()",0],D5:["COUNTBLANK(D3:D4)",0],
    E1:['SUMIF(B1:B3,"支出",A1:A3)',0],E2:['SUMIF(B1:B3,"",A1:A3)',0]});
  assert.equal(s.checked,8);
  assert.equal(s.textChecked,2);
  assert.equal(s.mismatches,0);
  assert.doesNotMatch(JSON.stringify(s),/空白|收入|支出/);
});

test("aggregate checks use numeric cells, preserve even medians, and exclude unsupported caches",async()=>{
  const s=await sheet({A1:2,A2:6,A3:"文字",A4:12,A5:4,
    B1:["SUM(A1:A6)",24],B2:["AVERAGE(A1:A6)",6],B3:["MEDIAN(A1:A6)",5],
    B4:["MAX(A1:A6)",12],B5:["MIN(A1:A6)",2],B6:["COUNT(A1:A6)",5],
    C1:["UNKNOWN(A1)",999],C2:["SUM(C1:C1)",999],C3:["COUNT(A:A)",4]});
  assert.equal(s.checked,6);
  assert.deepEqual(s.differences,[["B6",5,4]]);
});

test("fixed decimal text retains signs and grouping and reports mismatches without the raw text",async()=>{
  const s=await sheet({A1:123456.25,A2:-1234.5,B1:['"小计 "&TEXT(A1,"#,##0.00")&" 元"',"小计 123,456.25 元"],
    B2:['TEXT(A2,"#,##0.00")',"错误的敏感值"],B3:['TEXT(A1,"0%")',"12345625%"]});
  assert.equal(s.checked,2);
  assert.equal(s.textChecked,2);
  assert.deepEqual(s.invalidText,["B2"]);
  assert.doesNotMatch(JSON.stringify(s),/敏感值|小计|123456/);
  assert.equal(decimalText(-1234.5,"#,##0.00"),"-1,234.50");
  assert.equal(decimalText(2.675,"0.00"),"2.68");
  assert.equal(decimalText(0,"0.00"),"0.00");
  for(const mask of ["[red]#,##0","mm/dd/yyyy","0.00;[Red]-0.00","currency","@"])
    assert.equal(decimalText(1,mask),undefined);
});
