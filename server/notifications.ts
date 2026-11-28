export const NO_OUTBOUND_NOTIFICATION_NOTICE =
  "\n\n说明：结果默认只出现在应用内任务列表（同时记进本地 outbox 日志）。想推到群里，可以在 Monitor 里配置 webhook 通道（Slack / 飞书 / 钉钉），并建议开启“发送前需要审批”；邮件与桌面推送暂未接入。";

/** Deterministic guard: never let the model imply an outbound notification channel exists. */
export function needsNotificationNotice(userMessage: string, answer: string): boolean {
  const asks = /通知|提醒|notify|alert/i.test(userMessage);
  const alreadyExplained = /外发通知|应用内任务列表/.test(answer);
  return asks && !alreadyExplained;
}
