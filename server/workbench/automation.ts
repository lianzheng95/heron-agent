import type { Store } from "../store.js";
import type { PluginService } from "../plugins/service.js";
import type { SourceType } from "../types.js";
import { WorkbenchService } from "./service.js";
import { scopedTags, workbenchScope } from "./scope.js";

// Only an explicit user API choice can bind a manual automation. Never
// infer a workbench from a shared path, name, source or a client-supplied
// session/tag. Existing unbound automations remain account scoped.
export function manualBinding(store:Store,plugins:PluginService,id:unknown,
  spec:{workspaceDir?:string;sourceIds?:string[];sourceTypes?:SourceType[];tools?:unknown;output?:unknown;intent?:string}){
  if(id===undefined)return {};
  if(typeof id!=="string"||!id.trim()||!spec.workspaceDir)throw Error("须指定工作台及对应工作区");
  const service=new WorkbenchService(store);
  const wb=service.get(id);
  const session=wb?.chatSessionId&&store.getChatSession(wb.chatSessionId);
  if(!wb||!session||session.workbenchId!==id||session.workspaceDir!==spec.workspaceDir||
     wb.workspaceDir!==spec.workspaceDir)throw Error("工作台与工作区不匹配");
  const channel=(spec.output as {channel?:unknown}|undefined)?.channel;
  if(channel!==undefined&&channel!=="local")throw Error("手动绑定工作台仅支持本地输出");
  const role=service.forSession(session.id);
  if(!role||role.workbench.id!==id)throw Error("工作台不存在");
  const explicit=spec.tools;
  if(explicit!==undefined&&(!Array.isArray(explicit)||!explicit.length))throw Error("工具清单无效");
  const localNotice=!!spec.sourceIds&&Array.isArray(explicit)&&explicit.includes("notify_user")&&
    /\bnotify_user\b/i.test(spec.intent??"");
  const scope=workbenchScope(role.scenario,plugins,undefined,"",localNotice);
  if(Array.isArray(explicit)&&explicit.some(name=>!scope.tools.includes(name)))throw Error("工具超出工作台范围或已停用");
  if(spec.sourceTypes?.some(type=>!scope.sourceTypes.includes(type)||!plugins.sourceEnabled(type)))
    throw Error("信息源超出工作台范围或已停用");
  if(spec.sourceIds?.some(sourceId=>{
    const source=store.getSource(sourceId);
    return !source||!scope.sourceTypes.includes(source.type)||!plugins.sourceEnabled(source.type);
  }))throw Error("信息源超出工作台范围或已停用");
  return {originChatSessionId:session.id,provenanceTags:scopedTags(wb)};
}
