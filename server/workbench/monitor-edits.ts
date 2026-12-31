import type { Monitor } from "../types.js";
import type { Store } from "../store.js";
import type { PluginService } from "../plugins/service.js";
import { delegatedTools } from "./delegated-tools.js";
import { currentMonitorNotice } from "./monitor-notice.js";
import { scenarioFor, WorkbenchService } from "./service.js";
import { workbenchScope } from "./scope.js";

export type MonitorGrant = {tools:string[]; channels:string[]; approval:boolean};
const delivery = "delivery-scope:";
const approval = "delivery-approval:required";
export function monitorGrantTags(grant:MonitorGrant){
  return [delivery+grant.channels.join(","),...(grant.approval?[approval]:[])];
}

// An unbound conversation can manage existing automations. It must not
// promise access which the task's persisted worker grant will not honor.
// Keep the pause path independent of plugin availability and damaged grants.
export function monitorEditError(store:Store,plugins:PluginService,monitor:Monitor,
    patch:Partial<Pick<Monitor,"tools"|"output"|"sourceIds"|"name"|"intent"|"enabled">>){
  if(patch.enabled===false&&Object.keys(patch).length===1)return;
  const tags=monitor.provenanceTags??[];
  const next={...monitor,...patch};
  const channel=next.output?.channel??"local";
  if(patch.output!==undefined||patch.enabled){
    const scope=tags.find(t=>t.startsWith(delivery))?.slice(delivery.length).split(",");
    if(scope&&!scope.includes(channel))return "投递渠道超出创建监控时的授权。";
    if(tags.includes(approval)&&next.output?.notify!=="approval")return "原监控要求逐条审批。";
  }
  if(tags.some(t=>t.startsWith("local-notice:"))&&next.tools?.includes("notify_user")&&!currentMonitorNotice(next))
    return "修改会使本地通知授权失效，请重新确认通知规则。";
  const role=tags.indexOf("workbench");
  if(role>=0){
    const owner=new WorkbenchService(store).get(tags[role+1]);
    const scenario=owner&&scenarioFor(owner);
    if(!scenario||scenario.id!==tags[role+2]||!next.originChatSessionId||!store.workbenchSessionActive(next.originChatSessionId,tags[role+1]))
      return "原工作台范围已失效。";
    const live=workbenchScope(scenario,plugins,undefined,next.intent,currentMonitorNotice(next),monitor.workspaceDir);
    if(!live.channels.includes(channel))return "该渠道不在原工作台范围内。";
    if(next.sourceIds.some(id=>{
      const src=store.getSource(id);
      return !src||!live.sourceTypes.includes(src.type)||!plugins.sourceEnabled(src.type);
    }))return "来源不在原工作台范围内或已停用。";
    if(patch.tools?.some(name=>!live.tools.includes(name)))return "工具不在原工作台范围内。";
  }
  if(patch.tools||patch.enabled){
    try{
      const grant=delegatedTools(store.db,plugins,{id:monitor.id,monitorId:monitor.id},monitor);
      if(grant&&(patch.tools?.length===0||next.tools?.some(name=>!grant.tools.has(name))))
        return "工具超出监控创建时的授权或已停用，请保留可用工具。";
    }catch{return "无法核实原监控的后台工具授权。";}
  }
}
