import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TOOLS } from "../../server/gateway.js";
import { BUILTIN_PLUGINS, pluginSourceTypes } from "../../server/plugins/registry.js";
import { getWorkbenchCatalog } from "../../server/workbench/catalog.js";

test("retired sources and tools are absent from the registry and every workbench",()=>{
  const removed=["reddit","youtube","reddit_search","reddit_subreddit","youtube_channel_videos","citations_lookup"];
  const live=BUILTIN_PLUGINS.flatMap(p=>[p.id,...p.tools.map(t=>t.name),...(p.fields??[]).map(f=>f.key)]);
  const scenarios=getWorkbenchCatalog().scenarios;
  const names=new Set([...live,...pluginSourceTypes(),...DEFAULT_TOOLS,...scenarios.flatMap(s=>[...s.pluginIds,...s.tools])]);
  for(const name of [...removed,"tavilyApiKey"])assert(!names.has(name),name);
  for(const name of ["web_fetch","github_search_code","mail_recent","steam_news","steam_app_details","wecom_send_message","wecom_robot_send","jd_search","taobao_search","skydive_activity","skydive_patterns"])assert(live.includes(name),name);
  for(const name of ["notion","yuque","readwise","imap_mail","telegram","caldav","ticktick","steam_recent_games","wecom_schedules","web_search","braveApiKey","steamId","searchProvider","defaultCalId","adzoneId"])assert(!names.has(name),name);
  assert(!new Set<string>(pluginSourceTypes()).has("wecom_app"));
  assert.equal(BUILTIN_PLUGINS.length,45);
  assert.equal(BUILTIN_PLUGINS.flatMap(p=>p.tools).length,193);
  for(const p of BUILTIN_PLUGINS.filter(x=>["jd","taobao"].includes(x.id))){
    assert.deepEqual(p.fields.map(f=>f.key),["cookieHeader"]);
    const mode=p.source?.sourceFields?.find(f=>f.key==="mode");
    assert.deepEqual(mode?.options?.map(o=>o.value),["rush","handoff"]);
  }
});
