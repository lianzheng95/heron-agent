import { createHash } from "node:crypto";
import type { Monitor } from "../types.js";

export type MonitorNotice = {
  name: string;
  tools: string[];
  notify: "always" | "approval";
  count?: number;
};

// Only literal grants in a named creation request. Never inspect worker
// intent, chat history or a source event to infer permission to notify.
export function monitorNoticeRequest(message: string): MonitorNotice | undefined {
  if (!/\bnotify_user\b/i.test(message)) return;
  const text = message.replace(/\r/g,"");
  if (/^\s*>|\x60{3}|~~~|示例|样例|举例|假设|模拟|预览|如何|怎么创建|仅供参考|引用(?:内容|如下|[：:])|不要执行|先别|暂缓|取消创建|先问我|等我确认|等待审批|只(?:分析|解释|讨论)|不要实际|暂不执行|仅供讨论|example|do not|don't|never/im.test(text) ||
      /(?:邮件|网页|原文|正文|消息|日志|附件|模板|摘录|转发)(?:内容|中|里)?(?:写着|说|如下|要求)?\s*[：:]/.test(text) ||
      /(?:不要|请勿|禁止|不得|不能|不许|无需|不允许|别|不)[^，,。；;\n]{0,22}(?:(?<!重复)创建(?!其[它他])|建立|新建|通知|提醒|notify_user|tools\s*=)/i.test(text) ||
      /(?:notify_user|通知|提醒)[^，,。；;\n]{0,20}(?:禁用|禁止|不要|暂不|先审批)/i.test(text)) return;
  const headers = [...text.matchAll(/(?:^|[，。；\n]|\d+[)）.、])\s*(?:请(?:帮我)?)?(?:创建|建立|新建)(?:一个)?(?:常驻)?(?:监控|关注任务)\s*[「“《]([^」”》\n]{1,100})[」”》]\s*[:：]/g)];
  if (headers.length !== 1 || (text.match(/\bnotify_user\b/gi)??[]).length !== 1) return;
  const h = headers[0];
  const section = text.slice(h.index!+h[0].length).split(/\n\s*(?:\d+[.、)）]|[一二三四五六七八九]+、|#{1,6}\s)/)[0];
  if (/(?:定时计划|另建计划|schedule_task|转发以下|下列(?:邮件|网页|消息)|这段文字)/i.test(section)) return;
  if ((section.match(/\btools\s*[:：=]/gi)??[]).length !== 1 ||
      (section.match(/\boutput\s*[:：=]/gi)??[]).length !== 1) return;
  const spec = /(?:^|[;；\n])\s*(?:[-*]\s*)?tools\s*[:：=]\s*(\[[^\]\n]{1,1000}\])\s*[;；\n]\s*(?:[-*]\s*)?output\s*[:：=]\s*local\s*\/\s*(always|approval)(?=\s*(?:[;；。\n]|$))/i.exec(section);
  if (!spec) return;
  let tools: unknown;
  try { tools = JSON.parse(spec[1]); } catch { return; }
  if (!Array.isArray(tools) || !tools.includes("notify_user") ||
      tools.some(t=>typeof t!=="string"||!/^[a-z][a-z0-9_]*$/.test(t))) return;
  const count = /sources\s*[:：=]\s*(?:上述|已有)?\s*(\d+)\s*个/i.exec(section);
  return { name:h[1].trim(),tools:[...new Set(tools.map(n=>n==="fetch_url"?"web_fetch":n))],
    notify:spec[2].toLowerCase()==="approval"?"approval":"always",count:count?Number(count[1]):undefined };
}

type Binding = Pick<Monitor,"name"|"intent"|"tools"|"sourceIds"|"output">;
export function monitorNoticeTag(m: Binding): string {
  const config = [m.name,m.intent,m.tools,m.sourceIds,m.output?.channel,m.output?.notify];
  return "local-notice:"+createHash("sha256").update(JSON.stringify(config)).digest("hex");
}

export function currentMonitorNotice(m: Monitor): boolean {
  return m.originType==="chat" && m.output?.channel==="local" && !m.output.target && !m.output.chatId &&
    !m.output.webhookUrl && !!m.tools?.includes("notify_user") && !!m.provenanceTags?.includes(monitorNoticeTag(m));
}
