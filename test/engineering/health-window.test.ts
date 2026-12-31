import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {appleHealthPlugin,healthWindow} from "../../server/plugins/builtin/apple-health.js";
import type {PluginToolContext} from "../../server/plugins/types.js";

test("sparse metrics use calendar days ending at the archive boundary including leap day",async t=>{
  assert.equal(healthWindow([],30),undefined);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"heron-sparse-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const exportPath=path.join(dir,"export.xml");
  const record=(date:string,weight:boolean,value:number)=>'<Record type="HKQuantityTypeIdentifier'+(weight?'BodyMass':'StepCount')+
    '" unit="'+(weight?'kg':'count')+'" startDate="'+date+' 10:00:00 +0800" endDate="'+date+' 10:00:00 +0800" value="'+value+'"/>';
  fs.writeFileSync(exportPath,['<HealthData>',record("2024-01-20",true,60),record("2024-02-28",true,62),
    record("2024-02-29",true,64),record("2024-03-01",false,300),'</HealthData>'].join("\n"));
  const run=async(metric:string,days:number)=>{
    const entry=appleHealthPlugin.tools.find(t=>t.name==="health_metrics")!;
    const result=await entry.execute!({config:{exportPath}} as PluginToolContext,{metric,days});
    assert.equal(result.isError,false,result.content[0].text);
    return result.content[0].text;
  };
  assert.match(await run("weight",1),/暂无/);
  assert.match(await run("weight",2),/2024-02-29 ~ 2024-03-01，1 天有记录，记录均值 64 kg/);
  const month=await run("weight",30);
  assert.match(month,/2024-02-01 ~ 2024-03-01，2 天有记录，记录均值 63 kg/);
  assert.doesNotMatch(month,/2024-01-20/);
  assert.match(await run("weight",90),/3 天有记录，记录均值 62 kg/);
});
