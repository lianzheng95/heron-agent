import type {WorkerToolSpec} from "../types.js";
import {auxiliaryOffice,officeRequest,officeStage,visibleTools,type OfficeApp,type ToolStage} from "./workbook-stage.js";

// One parent-owned discovery state per execution. The actual grant, not
// the initial model view, continues to control object and write access.
export function workerOffice(input:string,specs:WorkerToolSpec[],newBooks?:Set<string>){
  const explicit=officeRequest(input);
  if(!explicit&&!auxiliaryOffice(input))return;
  const found=new Set<OfficeApp>();
  const stage=officeStage(specs,newBooks&&(()=>newBooks.size>0),{
    found,active:()=>true,live:()=>true,
  });
  // A plain new-workbook stage already has its own IPC protocol.
  if(!stage?.order)return;
  const office=specs.filter(t=>t.pluginId?.startsWith("office_"));
  return {
    explicit,found,deferred:[...stage.deferred],
    permits:(name:string)=>!stage.deferred.has(name)||stage.available(name),
    visible:(live:(name:string)=>boolean)=>
      visibleTools(office.filter(s=>live(s.name)),stage).map(t=>t.name),
  };
}
export type WorkerOffice=NonNullable<ReturnType<typeof workerOffice>>;

// The child can only filter its original definitions. Keep the first
// request's prefix and the parent's discovery order across later requests.
export function workerOfficeView(specs:WorkerToolSpec[],later:string[]){
  const office=new Set(specs.filter(t=>t.pluginId?.startsWith("office_")).map(t=>t.name));
  const deferred=new Set(later);
  let live:Map<string,number>|undefined;
  const stage:ToolStage={deferred,
    live:name=>!office.has(name)||!live||live.has(name),
    available:name=>live?.has(name)===true,
    order:name=>live?.get(name)??Infinity,
  };
  return {stage,refresh(names:string[]|undefined){
    live=new Map((names??[]).map((name,i)=>[name,i]));
  }};
}
