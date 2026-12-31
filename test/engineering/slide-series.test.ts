import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {Store} from "../../server/store.js";
import {officeDb,closeOfficeDb} from "../../server/apps/db.js";
import {SLIDES_TOOLS} from "../../server/apps/slides/tools.js";
import {getDeckDetail} from "../../server/apps/slides/service.js";
import {openZip} from "../../server/apps/slides/import.js";
import {buildPptx} from "../../server/apps/slides/export.js";
import type {PluginToolContext} from "../../server/plugins/types.js";

function fixture(t:import("node:test").TestContext){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-series-"));
  const store=new Store(dir);
  t.after(()=>{closeOfficeDb(store);store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const ctx:PluginToolContext={store,pluginId:"office_slides",config:{}};
  const run=async(name:string,args:Record<string,unknown>)=>SLIDES_TOOLS.find(d=>d.name===name)!.execute!(ctx,args);
  return {store,run};
}
const chart=(values:(number|null)[],field="data")=>({type:"chart",chartType:"bar",title:"Sample",
    data:{labels:values.map((_,i)=>"Q"+i),series:[{name:"Revenue",[field]:values}]}});
test("agent series aliases survive deck storage, readback, PPTX caches and embedded worksheets",async t=>{
  const {store,run}=fixture(t);
  const values=[[0,13.5,7,-8,86,77],[6,78,42,98,41,32,9]];
  const result=await run("slides_create",{title:"A",slides:values.map(v=>({layout:"blank",elements:[chart(v)]}))});
  assert.ok(!result.isError,result.content[0].text);
  const deckId=result.content[0].text.match(/sld_\w+/)![0];
  const {deck}=getDeckDetail(officeDb(store),deckId);
  const elements=deck.slides.map(s=>s.elements[0]);
  assert.deepEqual(elements.map(e=>e.type==="chart"&&e.data.series[0].values),values);
  const read=await run("slides_get_deck",{deckId});
  assert.match(read.content[0].text,/0,\s*13\.5,\s*7,\s*-8,\s*86,\s*77/);
  const pptx=openZip(await buildPptx(deck,"A"));
  for(const [i,nums] of values.entries()){
    const xml=pptx.text("ppt/charts/chart"+(i+1)+".xml")!;
    const cache=xml.match(/<c:numCache>([\s\S]*?)<\/c:numCache>/)![1];
    assert.deepEqual([...cache.matchAll(/<c:v>([^<]*)<\/c:v>/g)].map(m=>Number(m[1])),nums);
    const xls=pptx.names.filter(n=>n.startsWith("ppt/embeddings/")&&n.endsWith(".xlsx")).sort()[i];
    const sheet=openZip(pptx.get(xls)!.data).text("xl/worksheets/sheet1.xml")!;
    const cells=[...sheet.matchAll(/<c\b[^>]*\br="B(\d+)"[^>]*><v>([^<]*)<\/v>/g)].filter(m=>Number(m[1])>1);
    assert.deepEqual(cells.map(m=>Number(m[2])),nums);
  }
  const ref={deckId,slideId:deck.slides[0].id};
  const bad=await run("slides_add_elements",{...ref,elements:[chart([1,2],"values"),chart([1,null])]});
  assert.equal(bad.isError,true);
  assert.equal(getDeckDetail(officeDb(store),deckId).deck.slides[0].elements.length,1);
  const edited=await run("slides_update_element",{...ref,elementId:elements[0].id,patch:{data:chart([34,0]).data}});
  assert.ok(!edited.isError,edited.content[0].text);
  const changed=getDeckDetail(officeDb(store),deckId).deck.slides[0].elements[0];
  assert.deepEqual(changed.type==="chart"&&changed.data.series[0].values,[34,0]);
});
test("reject unknown, misaligned and conflicting series before creating a deck",async t=>{
  const {run}=fixture(t);
  for (const series of [{numbers:[1,2]},{data:[2]},{data:[3,4],values:[1,2]},{values:[false,0]},{values:[]}]){
    const result=await run("slides_create",{slides:[{layout:"blank",elements:[{type:"chart",data:{labels:["A","B"],series:[series]}}]}]});
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,/values/);
  }
  const response=await run("slides_list",{});
  assert.doesNotMatch(response.content[0].text,/sld_/);
  const table=await run("slides_create",{slides:[{layout:"blank",elements:[{type:"table",data:{rows:[["A","B"],["1","2"]]}}]}]});
  assert.ok(!table.isError,table.content[0].text);
});
