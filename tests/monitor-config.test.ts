import test from "node:test";
import assert from "node:assert/strict";
import type { Monitor, Source } from "../web/src/types.js";
import { formatMonitorConfig, monitorConfigDocument, parseMonitorConfig } from "../web/src/monitor-config.js";

const source: Source = {
  id: "arxiv-ai",
  name: "arXiv cs.AI / cs.CL",
  type: "arxiv",
  config: { query: "cat:cs.AI OR cat:cs.CL", maxItems: 5 },
  seen: [],
};

const monitor: Monitor = {
  id: "monitor-test",
  name: "测试 Monitor",
  intent: "只关注有开源代码的 agent 论文。",
  sourceIds: ["arxiv-ai"],
  enabled: true,
  createdAt: "2026-11-25T00:00:00.000Z",
  volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
};

test("Monitor JSON config round-trips and exposes the full persisted shape", () => {
  const document = monitorConfigDocument(monitor);
  assert.deepEqual(document, {
    id: "monitor-test",
    name: "测试 Monitor",
    enabled: true,
    sourceIds: ["arxiv-ai"],
    intent: "只关注有开源代码的 agent 论文。",
    createdAt: "2026-11-25T00:00:00.000Z",
    volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
  });

  const text = formatMonitorConfig(monitor);
  assert.match(text, /"sourceIds": \[/);
  assert.match(text, /"volume": \{/);
  const parsed = parseMonitorConfig(text, monitor, [source]);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.config, {
      name: "测试 Monitor",
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: "只关注有开源代码的 agent 论文。",
      volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
    });
  }
});

test("Monitor JSON config accepts edits and normalizes whitespace", () => {
  const parsed = parseMonitorConfig(
    JSON.stringify({
      name: "  高引 + 开源  ",
      enabled: false,
      sourceIds: [" arxiv-ai "],
      intent: "  只要高引论文。  ",
    }),
    monitor,
    [source],
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.config.name, "高引 + 开源");
    assert.equal(parsed.config.intent, "只要高引论文。");
    assert.equal(parsed.config.enabled, false);
    assert.deepEqual(parsed.config.sourceIds, ["arxiv-ai"]);
  }
});

test("Monitor JSON config rejects unknown source ids and duplicate sources", () => {
  const unknown = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["missing-source"],
      intent: monitor.intent,
    }),
    monitor,
    [source],
  );
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.match(unknown.error, /未知 sourceId/);

  const duplicate = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai", "arxiv-ai"],
      intent: monitor.intent,
    }),
    monitor,
    [source],
  );
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.match(duplicate.error, /不能重复/);
});

test("Monitor JSON config keeps id and createdAt read-only and rejects unknown keys", () => {
  const changedId = parseMonitorConfig(
    JSON.stringify({
      id: "another-monitor",
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      createdAt: monitor.createdAt,
    }),
    monitor,
    [source],
  );
  assert.equal(changedId.ok, false);
  if (!changedId.ok) assert.match(changedId.error, /id 不可修改/);

  const changedCreatedAt = parseMonitorConfig(
    JSON.stringify({
      id: monitor.id,
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      createdAt: "2020-01-01T00:00:00.000Z",
    }),
    monitor,
    [source],
  );
  assert.equal(changedCreatedAt.ok, false);
  if (!changedCreatedAt.ok) assert.match(changedCreatedAt.error, /createdAt 不可修改/);

  const unknownField = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      prompt: "should not be silently accepted",
    }),
    monitor,
    [source],
  );
  assert.equal(unknownField.ok, false);
  if (!unknownField.ok) assert.match(unknownField.error, /不支持的字段/);

  const malformed = parseMonitorConfig("{", monitor, [source]);
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.match(malformed.error, /JSON 解析失败/);
});

test("Monitor JSON config validates volume policy", () => {
  const parsed = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      volume: { mode: "immediate", minIntervalMinutes: 1, topK: 3, maxTasksPerDay: 12 },
    }),
    monitor,
    [source],
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.config.volume, { mode: "immediate", minIntervalMinutes: 1, topK: 3, maxTasksPerDay: 12 });
  }

  const invalid = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      volume: { mode: "sometimes", minIntervalMinutes: 1, topK: 3, maxTasksPerDay: 12 },
    }),
    monitor,
    [source],
  );
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.error, /volume.mode/);
});

test("Monitor JSON config round-trips the capability bundle and delivery policy", () => {
  const withPolicy = {
    ...monitor,
    tools: ["web_fetch", "citations_lookup"],
    output: { channel: "webhook" as const, notify: "approval" as const, webhookUrl: "https://hooks.example.com/x" },
  };
  const document = monitorConfigDocument(withPolicy);
  assert.deepEqual(document.tools, ["web_fetch", "citations_lookup"]);
  assert.deepEqual(document.output, {
    channel: "webhook",
    notify: "approval",
    webhookUrl: "https://hooks.example.com/x",
  });

  const parsed = parseMonitorConfig(formatMonitorConfig(withPolicy), withPolicy, [source]);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.config.tools, ["web_fetch", "citations_lookup"]);
    assert.equal(parsed.config.output?.notify, "approval");
  }

  const unknownTool = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      tools: ["rm_rf"],
    }),
    monitor,
    [source],
  );
  assert.equal(unknownTool.ok, false);
  if (!unknownTool.ok) assert.match(unknownTool.error, /未知工具/);

  const badWebhook = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      output: { channel: "webhook", notify: "always" },
    }),
    monitor,
    [source],
  );
  assert.equal(badWebhook.ok, false);
  if (!badWebhook.ok) assert.match(badWebhook.error, /webhookUrl/);

  const badNotify = parseMonitorConfig(
    JSON.stringify({
      name: monitor.name,
      enabled: true,
      sourceIds: ["arxiv-ai"],
      intent: monitor.intent,
      output: { channel: "local", notify: "sometimes" },
    }),
    monitor,
    [source],
  );
  assert.equal(badNotify.ok, false);
  if (!badNotify.ok) assert.match(badNotify.error, /notify/);
});
