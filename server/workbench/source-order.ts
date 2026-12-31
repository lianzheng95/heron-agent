import {getContract,type Contract,type Link} from "../quality.js";
import type {Store} from "../store.js";
import type {PluginService} from "../plugins/service.js";
import {sourceFileReaders,type SourceScope} from "./source-scope.js";

// One parent-owned request. A tool name, text in a draft, prior run or
// restored model message cannot stand in for a successful source operation.
export function sourceOrder(store:Store,plugins:PluginService,scope:SourceScope,c:Contract){
  const readers=sourceFileReaders(scope);
  if(!readers||c.inputs.length||c.outputs.length!==1||c.outputs[0]!==scope.output||
    c.pastedMaterial!==undefined||/先(?:读|查看|检查|核对).{0,24}(?:旧稿|已有|原文件|工作区)|(?:失败|无法读取|不可用|读不到|无权限|未获取).{0,24}(?:写入|保存|另写|仍要|依然)/.test(c.goal))return;
  const ok=new Set<string>();
  const current=()=>getContract(store,c.id)?.revision===c.revision;
  const matches=(ref:Link|undefined)=>ref?.id===c.id&&ref.revision===c.revision;
  return {
    live:(name:string)=>current()&&plugins.isToolAvailable(name==="fetch_url"?"web_fetch":name),
    observe(name:string,ref:Link|undefined){
      if(readers.includes(name)&&matches(ref)&&current()&&plugins.isToolAvailable(name))ok.add(name);
    },
    available(name:string,ref:Link|undefined=c,allowed?:readonly string[]){
      return (name==="read_file"||name==="write_file")&&matches(ref)&&current()&&
        plugins.isToolAvailable(name)&&readers.some(n=>ok.has(n)&&(!allowed||allowed.includes(n))&&plugins.isToolAvailable(n));
    },
  };
}
