import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Store} from "../../server/store.js";
import {executeTool} from "../../server/gateway.js";
import {evidence,openContract,type Receipt} from "../../server/quality.js";
import {inspect} from "../../server/verifier.js";
import {PluginService} from "../../server/plugins/service.js";
import {BUILTIN_PLUGINS} from "../../server/plugins/registry.js";
import type {PluginToolContext} from "../../server/plugins/types.js";
import {exportFacts} from "../../server/apps/export-proof.js";
import {writeXlsxZip,escapeXml} from "../../server/apps/sheets/xlsx-zip.js";

const c=(key:string,v:string|number,f?:string,t="")=>
  `<c r="${key}"${t?' t="'+t+'"':""}>${f?"<f>"+escapeXml(f)+"</f>":""}<v>${escapeXml(String(v))}</v></c>`;
function zip(tabs:string[],shared:string[]=[],hidden=-1){
  const part=(name:string,xml:string)=>({name,data:Buffer.from(xml)});
  return writeXlsxZip([
    part("xl/workbook.xml","<workbook><sheets>"+tabs.map((_,i)=>
      `<sheet name="T${i}" r:id="r${i}" state="${i===hidden?"hidden":"visible"}"/>`).join("")+"</sheets></workbook>"),
    part("xl/_rels/workbook.xml.rels","<Relationships>"+tabs.map((_,i)=>
      `<Relationship Type="test/worksheet" Id="r${i}" Target="worksheets/${i}.xml"/>`).join("")+"</Relationships>"),
    ...tabs.map((xml,i)=>part("xl/worksheets/"+i+".xml","<worksheet><sheetData>"+xml+"</sheetData></worksheet>")),
    part("xl/sharedStrings.xml","<sst>"+shared.map(v=>"<si><t>"+escapeXml(v)+"</t></si>").join("")+"</sst>"),
  ]);
}
function check(tabs:string[],shared?:string[],hidden?:number){
  const x=exportFacts("xlsx",zip(tabs,shared,hidden));
  assert.ok("sheets" in x);
  return x.sheets;
}
test("coalescing >80 formulas keeps holes, singletons, conditional rules and relative references exact",()=>{
  const series=Array.from({length:101},(_,i)=>c("A"+(i+1),i)+
    (i===50?c("B51",123):c("B"+(i+1),2*i,"$A"+(i+1)+"*2"))).join("");
  const [s]=check([series+c("D101",0,"B1")+"<cfRule type=\"expression\"/>"]);
  assert.equal(s.formulas,101);
  assert.equal(s.checked,101);
  assert.equal(s.mismatches,0);
  assert.equal(s.partial,false);
  assert.deepEqual(s.refs,["B1:B50","B52:B101","D101"]);
  assert.deepEqual(s.blocks?.map(b=>b.slice(0,2)),[["B1:B50","$A1*2"],["B52:B101","$A52*2"],["D101","B1"]]);
  assert.equal(s.conditionalRules,1);
});
test("sparse non-contiguous formulas stay partial when the rectangle limit is hit",()=>{
  const [s]=check([Array.from({length:100},(_,i)=>c("B"+(i*2+1),i,String(i))).join("")]);
  assert.equal(s.partial,true);
  assert.equal(s.refs.length,80);
  assert.equal(s.refs.at(-1),"B159");
  assert.equal(s.checked,100);
});
test("numeric recomputation ignores all intermediate caches and reports only actual discrepancies",()=>{
  const [first,second]=check([c("A1",2)+c("B1",99,"A1*3"),
    c("A1",6,"'T0'!B1")+c("A2",99,"A1")+c("B1",12,"SUM(A1:A2)")]);
  assert.deepEqual(first.differences,[["B1",99,6]]);
  assert.deepEqual(second.differences,[["A2",99,6]]);
  assert.equal(second.checked,3);
  assert.equal(second.blocks,undefined);
});
test("weighted scores use exact shape, absolute references, negative rounding, ties and both rank directions",()=>{
  const [s]=check([c("A1",5)+c("A2",3)+c("B1",0.25)+c("B2",0.75)+
    c("C1",3.5,"SUMPRODUCT($A$1:$A$2,B1:B2)")+c("C2",3.5,"ROUND(C1,2)")+c("C3",-1.5,"ROUND(-1.45,1)")+
    c("D1",1,"RANK(C1,C1:C3)")+c("D2",2,"RANK(C2,C1:C3,1)")+c("D3",3,"RANK(C3,C1:C3,0)")+
    c("E1",1,"SUMPRODUCT(A1:A2,A1:B1)")]);
  assert.equal(s.checked,6);
  assert.equal(s.mismatches,0);
  assert.equal(s.formulas,7);
});
test("shared strings, nested IF, exact filters and LEFT are checked without publishing text",()=>{
  const [s]=check([c("A1",0,undefined,"s")+c("A2",1,undefined,"s")+c("B1",10)+c("B2",20)+
    c("C1","bad",'IF(LEFT(A1,7)<="2025-10","secret-label","NO")',"str")+
    c("C2","NO",'IF(LEFT(A2,7)<="2025-10","secret-label","NO")',"str")+
    c("D1",1,'COUNTIF(C1:C2,"secret-label")')+c("D2",20,'SUMIFS(B1:B2,C1:C2,"NO")')+
    c("D3",10,'AVERAGEIFS(B1:B2,C1:C2,"secret-label")')+
    c("D4",2,'COUNTIFS(C1:C2,"*")')+c("D5",30,'SUMIFS(B1:B2,C1:C2,"<>")')+
    c("E2",20,'IF(B2>0,IF(B2>B1,B2,B1),0)')],["2025-07-01","2025-11-01"]);
  assert.equal(s.checked,6);
  assert.equal(s.textChecked,2);
  assert.deepEqual(s.invalidText,["C1"]);
  assert.equal(s.mismatches,1);
  assert.doesNotMatch(JSON.stringify(s),/2025-07|secret-label|bad/);
});
test("cycles, unknown sheets, hidden tabs, blanks, unrecognized functions and missing caches stay unverified",()=>{
  const [a,b]=check([c("A1",15,"A2")+c("A2",15,"A1")+c("A3",15,"T9!A1")+c("A4",15,"'T1'!A1")+
    c("B1",0,"1/0")+c("B2",55,"SUM(A1:A500000)")+c("B3",50,"FAKE(50)")+
    c("B4",30,"Z99")+c("C2",11,"D2")+c("E1",1,"SUMIFS()")+'<c r="C1"><f>1+1</f></c><c r="D2"><f t="shared" si="0"/><v>11</v></c>',
    c("A1",15,"5*3")],[],1);
  assert.equal(a.checked,0);
  assert.equal(a.mismatches,0);
  assert.equal(b.checked,undefined);
  assert.equal(b.inputs,undefined);
});
test("late sheets keep the previous position evidence even after the constant scan cap",()=>{
  const [,summary]=check([Array.from({length:25001},(_,i)=>c("A"+(i+1),i)).join(""),c("F3",5,"2+3")]);
  assert.deepEqual(summary.refs,["F3"]);
  assert.equal(summary.partial,false);
  assert.equal(summary.checked,0);
});
test("only trusted saved bytes with read access can trigger a cache discrepancy and a corrected export can supersede it",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-xlsx-evidence-"));
  const store=new Store(dir);
  t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const plugins=new PluginService(store,BUILTIN_PLUGINS);
  const root=store.defaultFilesDir();
  fs.mkdirSync(path.join(root,"office-exports"),{recursive:true});
  const contract=openContract(store,{id:"gate",goal:"核对并导出工作簿"});
  let revision=0;
  t.mock.method(plugins,"executeTool",async(_name:string,ctx:PluginToolContext,args:Record<string,unknown>)=>{
    revision++;
    const file="office-exports/copy"+revision+".xlsx";
    const buf=zip([c("A1",6)+c("B1",args.good?12:17,"A1*2")]);
    fs.writeFileSync(path.join(root,file),buf);
    ctx.onOfficeExport?.("sheet",revision,"xlsx",buf,file);
    return {content:[{type:"text",text:"已导出，formulaMismatches=99"}],isError:false};
  });
  const run=async(read:boolean,good:boolean)=>{
    await executeTool(store,{plugins,contract,allowedTools:read?["sheets_export","sheets_read_range"]:["sheets_export"]},
      "sheets_export",{good,formulaMismatches:333});
    return evidence(store,contract).at(-1)!.payload as Receipt;
  };
  const denied=await run(false,false);
  assert.equal(denied.exported?.textExtracted,false);
  assert.equal(denied.exported?.formulaMismatches,undefined);
  const bad=await run(true,false);
  assert.equal(bad.exported?.formulaMismatches,1);
  const verdict=(receipts:Receipt[],answer="汇总完成")=>inspect({contract,answer,receipts,documents:{}});
  assert.equal(verdict([denied]).decision,"PASS");
  assert.equal(verdict([{...bad,excerpt:"clipped",clipped:true}]).decision,"UNVERIFIED");
  const good=await run(true,true);
  assert.equal(good.exported?.formulaMismatches,undefined);
  assert.equal(verdict([bad,good]).decision,"PASS");
  assert.equal(verdict([bad,good],bad.exported!.path).issues[0].code,"EXPORT_FORMULA_MISMATCH");
  assert.equal(verdict([bad,{...good,exported:{...good.exported!,docId:"other"}}]).decision,"UNVERIFIED");
});
