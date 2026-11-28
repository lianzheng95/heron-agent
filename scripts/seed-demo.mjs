/**
 * Seed a demo workspace for screenshots or manual QA.
 *
 *   node scripts/seed-demo.mjs            # against http://127.0.0.1:8787
 *   APP_URL=http://127.0.0.1:8811 node scripts/seed-demo.mjs
 *
 * Creates a Feishu webhook source, one monitor that parks results for approval
 * and one that sends automatically, then posts a sample incident message.
 * Safe to run repeatedly: the webhook event id makes the task dedupe.
 */
const baseUrl = (process.env.APP_URL || "http://127.0.0.1:8787").replace(/\/$/, "");

async function request(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

const source = await request("/api/sources", { name: "事故告警（飞书）", type: "feishu" });
console.log(`source: ${source.source.id}`);

const approval = await request("/api/monitors", {
  name: "线上事故监控",
  intent: "只总结影响用户的事故，用中文一句话说明影响面与当前状态",
  sourceIds: [source.source.id],
  output: { channel: "local", notify: "approval" },
});
console.log(`monitor (approval): ${approval.monitor.id}`);

const auto = await request("/api/monitors", {
  name: "值班速览",
  intent: "把事故消息压缩成值班同学能一眼看懂的一句话",
  sourceIds: [source.source.id],
  tools: ["web_fetch"],
  output: { channel: "local", notify: "always" },
});
console.log(`monitor (auto): ${auto.monitor.id}`);

const message = {
  header: { event_type: "im.message.receive_v1" },
  event: {
    message: {
      message_id: `om_demo_${Date.now()}`,
      content: JSON.stringify({ text: "Production incident: checkout latency above 5s in eu-west, payment retries failing for 12% of requests" }),
      create_time: String(Date.now()),
    },
  },
};
const hook = await request(new URL(source.endpoint).pathname + new URL(source.endpoint).search, message);
console.log(`webhook: ${JSON.stringify(hook)}`);
