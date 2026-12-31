// A numbered brief can give the event monitor an explicit tool list while
// requesting separate foreground and scheduled reports. Only subtract from
// existing grants. Never use a tool mention as permission to notify or write.
export function monitorList(raw:string){
  const direct=raw.replace(/\r/g,"").replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|~~~[\s\S]*?(?:~~~|$)/g," ")
    .replace(/^[ \t]*>[^\n]*|“[^”]*”|「[^」]*」|"[^"\n]*"|‘[^’]*’|'[^'\n]*'/gm," ");
  const sections=direct.split(/\n[ \t]*(?:(?:\d+|[一二三四五六七八九]+)[.、)）]|[①-⑳]|#{1,6}\s)/);
  const header=/(?:创建|建立|新建|设置|更新|修改)(?:一个)?(?:常驻|事件)?(?:监控|关注任务)/g;
  // Numbered setup steps may end with an unnumbered recap. Never read
  // permissions out of that recap or a separate scheduled task.
  const steps=sections.length>1?sections.map(s=>s.split(/\n\s*\n/)[0]):sections;
  const matches=steps.filter(s=>s.match(header));
  if(matches.length!==1||matches[0].match(header)?.length!==1)return;
  const section=matches[0];
  if(/示例|举例|例如|原文如下|模板如下|假如|假设|如何|只解释|模拟|暂缓|(?:不要|不得|不许|禁止|无需|别|不)(?:再)?(?:创建|建立|新建|设置|更新|修改)|定时任务|schedule_task|(?:邮件|消息|网页|附件|摘录|原文|日志|模板)(?:内容|要求|如下)?\s*[:：]/i.test(section))return;
  const lists=[...section.matchAll(/(?:^|[；;。:：\n，])\s*(?:工具\s*)?(?:只允许|仅允许|仅限|只限)\s*(?:[:：]\s*)?([^。；;\n]+)/g)];
  const named=lists.map(m=>m[1].trim()).filter(t=>/^\x60?[a-z][a-z0-9]*_/.test(t));
  if(named.length!==1)return;
  const clean=named[0].replace(/\x60([a-z][a-z0-9_]+)\x60/g,"$1");
  const list=clean.replace(/\s*[（(]\s*可选\s+([a-z][a-z0-9_]+)\s*[）)]$/,"、$1");
  const tools=list.split(/\s*[、，,\/]\s*/);
  if(!tools.every(t=>/^[a-z][a-z0-9]*_\w+$/.test(t)))return;
  const local=/本地输出|输出(?:只|仅)?(?:到|在)?(?:站内[\/、])?本地|(?:不要|不得|禁止|不)外发/.test(section);
  const existing=/(?:不要|禁止|不得|不)(?:重复)?(?:开|新增|创建|添加|新建)(?:一个|新的?)?(?:信息)?来源/.test(direct)||
    /已有来源|现有来源/.test(section)&&!/(?:新增|创建|添加|新建)(?:一个|新的?)?(?:信息)?来源/.test(direct);
  return {tools:new Set(tools.map(t=>t==="fetch_url"?"web_fetch":t)),local,existing};
}
