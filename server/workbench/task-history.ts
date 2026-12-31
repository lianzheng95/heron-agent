import path from "node:path";
import type {Store} from "../store.js";
import type {Task} from "../types.js";
import type {PluginService} from "../plugins/service.js";
import type {WorkbenchScope} from "./scope.js";

export function requestsTaskHistory(instruction:string){
  const text=instruction.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|^\s*>[^\n]*|“[^”]*”|「[^」]*」|"[^"\n]*"/gm," ");
  if(/(?:禁止|不要|不用|不许|不得|不需要|不能|无需)[^，。；\n]{0,18}(?:任务记录|运行记录|执行记录|list_tasks|任务列表)|(?:示例|举例|原文|指令|模板|转发)[：:]|等我回来|我会在.{0,18}回来/.test(text))return false;
  return /(?:检查|核查|查看|核对|回顾|列出|列一下|盘点|汇总|统计|查询|复盘)[^。；\n]{0,30}(?:任务记录|任务列表|任务状态|运行记录|执行记录|任务执行情况|list_tasks)|(?:调用|用)\s*\x60?list_tasks\b/i.test(text)||
    /观察(?:窗|期).{0,15}(?:结束|已满)|(?:现在|请)(?:做|给我|写|生成)?(?:一份)?观察小结/.test(text)&&
    /(?:触发|运行|执行)(?:几次|次数|时间|记录)|最近一次运行|失败记录/.test(text);
}

type Row=Pick<Task,"workspaceDir"|"originChatSessionId"|"provenanceTags">;

// Resolve ownership before filtering by status, day or limit. Directory
// equality alone cannot confer access, including across sibling branches.
export function sessionTasks(store:Store,plugins:PluginService,sessionId:string,workspaceDir:string,
    owner:{id:string;scenarioId:string},initial:WorkbenchScope,live:WorkbenchScope,tasks:Task[]){
  if(!store.workbenchSessionActive(sessionId,owner.id)||initial.toolOnly||live.toolOnly)return [];
  const belongs=(row:Row|undefined)=>{
    if(!row||row.originChatSessionId!==sessionId)return false;
    if(row.workspaceDir&&path.resolve(row.workspaceDir)!==path.resolve(workspaceDir))return false;
    const tags=row.provenanceTags??[];
    const i=tags.indexOf("workbench");
    return i<0||tags[i+1]===owner.id&&tags[i+2]===owner.scenarioId;
  };
  const allowed=new Set(store.state.sources.filter(s=>initial.sourceTypes.includes(s.type)&&
    live.sourceTypes.includes(s.type)&&plugins.sourceEnabled(s.type)).map(s=>s.id));
  const monitors=new Map(store.state.monitors.map(m=>[m.id,m]));
  const schedules=new Map(store.listSchedules().map(s=>[s.id,s]));
  return tasks.filter(t=>{
    if(!belongs(t)||t.monitorId&&t.scheduleId)return false;
    if(t.monitorId){
      const m=monitors.get(t.monitorId);
      return m&&belongs(m)&&m.sourceIds.includes(t.sourceId)&&m.sourceIds.every(id=>allowed.has(id));
    }
    if(t.scheduleId)return belongs(schedules.get(t.scheduleId));
    return t.triggerKind==="chat_oneoff";
  });
}
