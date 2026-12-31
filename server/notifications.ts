export const NO_OUTBOUND_NOTIFICATION_NOTICE =
  "\n\n说明：结果默认只出现在应用内任务列表（同时记进本地 outbox 日志）。想推到群里，可以在 Monitor 里选飞书会话，或配置 webhook 通道，并建议开启“发送前需要审批”；邮件与桌面推送暂未接入。";

/** Deterministic guard: never let the model imply an outbound notification channel exists. */
export function needsNotificationNotice(userMessage: string, answer: string): boolean {
  const request=userMessage.replace(/(?:不要|别|禁止|无需|不必|不需要|不得|不能|请勿)[^，。；！？\n]*(?:通知|提醒)[^，。；！？\n]*/gu,"");
  const asks = /(?:通知|提醒)(?:一下|给)?(?:我|我们|本人|团队|大家|群里|用户)|(?:给我|向我|发给我|请发|记得发|推送|发送|外发|收到|开启|设置)(?:一[个条次])?(?:消息|弹窗|邮件|飞书|到期|每日)?(?:通知|提醒)|(?:有变化|有消息|到了|每天|到时|届时|及时|定时)(?:就)?(?:提醒|通知)|\b(?:notify|alert)\s+(?:me|us|the team)\b/i.test(request);
  const alreadyExplained = /外发通知|应用内任务列表/.test(answer);
  return asks && !alreadyExplained;
}
