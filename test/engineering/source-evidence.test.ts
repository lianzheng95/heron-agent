import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import {formatWeatherReport,normalizeWeatherReport} from "../../server/plugins/builtin/weather.js";
import {PluginService} from "../../server/plugins/service.js";
import {personalFinancePlugin} from "../../server/plugins/builtin/personal-finance.js";
import {alipayPlugin} from "../../server/plugins/builtin/alipay.js";
import type {Store} from "../../server/store.js";

test("daily weather distinguishes observed zero from unavailable precipitation and wind",()=>{
  const report=normalizeWeatherReport({name:"City",latitude:1,longitude:2},{daily:{
    time:["2026-12-01","2026-12-02","2026-12-03"],precipitation_sum:[0,null,1.5],
    precipitation_probability_max:[0,null,83],wind_speed_10m_max:[0,null,15.7]}});
  const rows=formatWeatherReport(report).split("\n").filter(s=>s.startsWith("- 2026-"));
  assert.match(rows[0],/降水 0.0mm.*降水概率 0%.*最大风速 0.0 km\/h/);
  assert.match(rows[1],/降水量未返回.*降水概率未返回.*最大风速未返回/);
  assert.match(rows[2],/降水 1.5mm.*降水概率 83%.*最大风速 15.7 km\/h/);
});

test("bill tools are recommended only for the user's matching configured workspace directory and scope",()=>{
  const root=path.resolve("test","fake-private-root"),dir=path.join(root,"data","wx");
  const store={config:{plugins:{
    personal_finance:{enabled:true,config:{dataPath:dir}},
    alipay:{enabled:true,config:{billsDir:path.join(root,"data","ali")}}
  }},listSources:()=>[],listPlaybooks:()=>[]} as unknown as Store;
  const p=new PluginService(store,[personalFinancePlugin,alipayPlugin]);
  const tools=personalFinancePlugin.tools.map(x=>x.name);
  const user="汇总已导出的账单 "+String.fromCharCode(96)+"data/wx/"+String.fromCharCode(96);
  const hints=(message:string,allowed?:string[])=>p.chatHints(allowed,{message,root}).join("\n");
  assert.match(hints(user),/finance_summary.*finance_transactions/);
  assert.match(hints("账单在 data/ali/ 目录"),/alipay_summary.*alipay_transactions/);
  assert.doesNotMatch(hints(user),/alipay_summary|fake-private-root/);
  assert.doesNotMatch(hints("分析 data/wx-other/ 目录"),/finance_summary/);
  assert.doesNotMatch(hints("分析 data/wx/raw.csv 这个文件"),/finance_summary/);
  assert.doesNotMatch(hints("汇总 other/data/wx/"),/finance_summary/);
  assert.doesNotMatch(hints(user,tools.slice(0,1)),/finance_summary|finance_transactions/);
  assert.doesNotMatch(hints(user,[]),/finance_summary|finance_transactions/);
  assert.doesNotMatch(hints("汇总 data/wx/",tools),/alipay_summary/);
  assert.doesNotMatch(hints("汇总 data/wx/",tools),/data\/wx/);
  assert.doesNotMatch(p.chatHints().join("\n"),/finance_summary|alipay_summary/);
  store.config.plugins!.personal_finance.tools={finance_transactions:false};
  assert.doesNotMatch(hints(user),/finance_summary|finance_transactions/);
});
