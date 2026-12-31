// Session-scoped negative cache only. A challenge never stands for an empty
// result. A fresh scheduled execution always reads the source again.
const locks=new WeakMap<object,Map<string,{until:number;reason:string}>>();
export function searchBlocked(store:object|undefined,platform:string,now=Date.now()){
  const map=store&&locks.get(store),entry=map?.get(platform);
  if(!entry)return;
  if(entry.until<=now){map!.delete(platform);return}
  return entry.reason+" 访问冷却中，本轮请停止重复搜索。";
}
export function blockSearch(store:object|undefined,platform:string,code:string,now=Date.now()){
  const reason=/verification_required|rate_limited/.test(code)?"平台要求验证或限制了访问。":
    /redirect_loop/.test(code)?"职位页与登录页循环跳转，已停止。":
    /session_unconfirmed/.test(code)?"尚未确认登录态，请检查专用窗口。":
    /wrong_role/.test(code)?"请切换到求职者身份。":
    /login_required|needs_login/.test(code)?"平台要求登录。":undefined;
  if(!reason)return;
  const message=platform+" "+code+" "+reason+"未取得有效列表，不能据此推断无货或无职位。";
  if(store){
    const map=locks.get(store)??new Map();
    map.set(platform,{until:now+90000,reason:message});
    locks.set(store,map);
  }
  return message;
}
export function resetSearchBlock(store:object,platform:string){locks.get(store)?.delete(platform)}
