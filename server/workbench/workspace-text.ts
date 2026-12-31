// One short, explicit local read. The contract and tool projection must
// agree on the path even when a Chinese preposition touches the filename.
export function requestedWorkspaceText(input:string){
  if(input.length>120||/[\r\n]/.test(input))return;
  const q=input.trim().replace(/[。！？!?]$/u,"").replace(/^(?:请|麻烦)?(?:你)?(?:帮我)?(?:先)?/u,"").trim();
  const read=q.match(/^(?:看(?:看|下|一下)?|查看|读(?:取|一下)?|打开)(?:当前)?工作区(?:(?:里|下|中)?的\s*|(?:里|下|中)?\s+)([\p{L}\d][\p{L}\d_-]*(?:\/[\p{L}\d][\p{L}\d_-]*)*\.(?:md|txt|csv|json))(?:[，,]\s*(.+))?$/iu);
  if(!read)return;
  const action=read[2];
  if(action&&!/^(?:(?:把|将)?(?:正文|全文|内容)?(?:翻?译成|翻?译为)(?:简体|繁体)?(?:中文|英文|日文|法文|德文)|(?:总结|概括|提炼|归纳)(?:出)?(?:[一二三四五六七八九十\d]+[条点种个项])?(?:要点|观点|重点|内容|主旨|结论|建议|方向|视觉方向|设计方向|思路|摘要)|(?:按|根据|依据)?(?:现有内容|原文|内容)?(?:起草|拟)(?:一份)?(?:正式)?(?:通知|公告|摘要|提纲|大纲|发言稿))$/u.test(action))return;
  return read[1];
}
