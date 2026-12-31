// This is a local workbench action, never a workspace path. Infer it only
// from a direct instruction on its own line in the originating user turn.
export function requestedMarkdown(goal:string){
  // Exclude quoted instructions, holds and manual export even across line breaks.
  if(/(?:\x60{3}|~~~|[“”"「『]\s*\n|如果|假如|假设|示例|举例|例如|引用|转述|原文如下|以下是|下面是|如下[：:]|指令如下|模拟|测试指令|仅讨论|先讨论|只讨论|请分析|翻译|先等|等我|等待确认|需我确认|确认后|批准后|未经|先不要执行|先不执行|不要执行以上|不要照做|先别执行|暂不执行|暂缓执行|取消执行|不要生成任何文件)/u.test(goal))return;
  if(/(?:我会|我将|我来|自行|自己|手动|不要|不许|禁止|别|先不|暂不|不能|不得|无需|请勿|取消|不必|不用|切勿|不允许|不需要)[^。；]{0,32}(?:保存|产物|落盘|写文件)|(?:保存|产物)[^。；]{0,20}(?:之前|先问|再确认|暂缓|取消|作废)|(?:邮件|消息|指令|内容|原文|材料|文本)[：:]\s*\n/u.test(goal))return;
  const matches=[...goal.matchAll(/^[ \t]*(?:\d{1,2}[.、)）][ \t]*)?(?:请|请你|麻烦你)?(?:最后|再)?(?:请)?(?:把|将)(?:本次|本轮)?(?:最终|最后|总结|完整|最终的|最后的)?(?:回复|答复|回答)(?:正文)?(?:原样)?保存为(?:当前)?工作台[ \t]*(?:Markdown|MD)[ \t]*产物(?:《([^《》\n\r]{1,100})》)?[。！!]?[ \t]*\r?$/gim)];
  if(matches.length!==1)return;
  return {title:matches[0][1]?.trim()};
}
export type MarkdownDelivery={workbenchId:string;title:string};
export type SavedMarkdown=MarkdownDelivery&{artifactId:string;kind:"markdown";bytes:number;sha256:string};
