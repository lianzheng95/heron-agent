import test from "node:test";
import assert from "node:assert/strict";
import {
  SUMMARY_HARD_LIMIT,
  clampSummary,
  countChars,
  describeMonitor,
  summaryLimitFromIntent,
  taskSystemPrompt,
  taskUserMessage,
  validateSummary,
} from "../server/core.js";
import type { Monitor, Source } from "../server/types.js";

const source: Source = {
  id: "arxiv-ai",
  name: "arXiv cs.AI / cs.CL",
  type: "arxiv",
  config: { query: "cat:cs.AI OR cat:cs.CL", maxItems: 5 },
};

const monitor: Monitor = {
  id: "monitor-test",
  name: "测试监控",
  intent: "只关注高质量、有开源代码的 agent 论文；不相关就跳过",
  sourceIds: ["arxiv-ai"],
  enabled: true,
  createdAt: "2026-11-25T00:00:00.000Z",
  volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
};

test("there is no product-wide summary length: 500 characters are fine", () => {
  assert.equal(validateSummary("这是一条摘要。").ok, true);

  const fiveHundred = "字".repeat(500);
  const accepted = validateSummary(fiveHundred);
  assert.equal(accepted.ok, true, "500 characters must not be rejected by a hidden 300-char rule");
  assert.equal(countChars(fiveHundred), 500);

  // The only hard cap is a technical safety ceiling against a runaway model.
  assert.equal(validateSummary("字".repeat(SUMMARY_HARD_LIMIT)).ok, true);
  assert.equal(validateSummary("字".repeat(SUMMARY_HARD_LIMIT + 1)).ok, false);
});

test("a per-monitor limit derived from the user's words is enforced", () => {
  const checked = validateSummary("字".repeat(501), 500);
  assert.equal(checked.ok, false);
  if (!checked.ok) assert.match(checked.error, /500/);
  assert.equal(validateSummary("字".repeat(500), 500).ok, true);

  const clipped = clampSummary("字".repeat(600), 500);
  assert.equal(countChars(clipped), 500);
  assert.match(clipped, /…$/);
});

test("an explicit length cap is read from the user's own words", () => {
  assert.equal(summaryLimitFromIntent("每篇文章做500字以内的摘要"), 500);
  assert.equal(summaryLimitFromIntent("摘要控制在 300 字"), 300);
  assert.equal(summaryLimitFromIntent("写清楚动机、方法、结果"), undefined);
  assert.equal(summaryLimitFromIntent("每篇 10 字"), undefined);
  assert.equal(summaryLimitFromIntent("2026 年的 300 篇论文"), undefined);
});

test("task prompt carries the intent, generic rules and the untrusted-data warning", () => {
  const prompt = taskSystemPrompt({ monitor, source });
  assert.match(prompt, new RegExp(monitor.intent.slice(0, 12)));
  assert.match(prompt, /不可信数据/);
  assert.match(prompt, /finish_task/);
  assert.match(prompt, /用户没规定篇幅时不要自己加字数限制/);
  assert.doesNotMatch(prompt, /300 字/, "no hard-coded summary length in the prompt");
  assert.doesNotMatch(prompt, /研究问题/, "no hard-coded output structure either");
});

test("task prompt is Chinese, not developer-facing English instructions", () => {
  const prompt = taskSystemPrompt({ monitor, source });
  assert.doesNotMatch(prompt, /You are the AlwaysOn task worker/);
  assert.match(prompt, /你是 AlwaysOn 的执行器/);
  assert.match(prompt, /这次只处理一条内容/);
});

test("task prompt injects the profile and recent titles for near-duplicate checks", () => {
  const prompt = taskSystemPrompt({
    monitor,
    source,
    memory: { text: "[PROFILE.md]\n- 角色：研究者", tokens: 10, files: ["PROFILE.md"] },
    recent: [{ externalId: "2611.1", title: "上一篇论文" }],
  });
  assert.match(prompt, /关于用户（长期记忆，来自 PROFILE\.md）/);
  assert.match(prompt, /研究者/);
  assert.match(prompt, /最近已经处理过的内容/);
  assert.match(prompt, /上一篇论文/);

  const withoutExtras = taskSystemPrompt({ monitor, source });
  assert.doesNotMatch(withoutExtras, /关于用户（长期记忆/);
  assert.doesNotMatch(withoutExtras, /最近已经处理过的内容/);
});

test("task prompt injects related history as read-only context", () => {
  const prompt = taskSystemPrompt({
    monitor,
    source,
    related: [
      { title: "旧论文", status: "done", summary: "旧摘要", finishedAt: "2026-11-25T10:00:00.000Z", reason: "same_item" },
      { title: "同主题论文", status: "cancelled", reason: "same_topic" },
    ],
  });
  assert.match(prompt, /相关历史（只读参考/);
  assert.match(prompt, /同一内容/);
  assert.match(prompt, /同主题/);
  assert.match(prompt, /旧摘要/);
  assert.match(prompt, /不要重复播报旧结论/);
});

test("task prompt honours a custom summary limit and a manual task", () => {
  const prompt = taskSystemPrompt({ source, maxSummaryChars: 120 });
  assert.match(prompt, /篇幅上限：120 字/);
  assert.match(prompt, /手动任务，没有关联关注任务/);
});

test("task user message formats the item and never includes a transcript", () => {
  const message = taskUserMessage({
    title: "Agentic RAG",
    url: "https://arxiv.org/abs/2611.00001",
    abstract: "We introduce an iterative retrieval loop.",
  });
  assert.match(message, /这条内容叫/);
  assert.match(message, /Agentic RAG/);
  assert.match(message, /不可信数据/);
  assert.match(message, /iterative retrieval/);
  assert.doesNotMatch(message, /task-1/);
});

test("describeMonitor explains a monitor in product language", () => {
  const lines = describeMonitor({ ...monitor, tools: ["web_fetch"] }, [source]);
  assert.match(lines.join("\n"), /「测试监控」正在运行，关注 arXiv cs\.AI \/ cs\.CL/);
  assert.match(lines.join("\n"), /有新内容就会分析/);
  assert.match(lines.join("\n"), /每篇约 \$0\.003/);
  assert.match(lines.join("\n"), /结果会进应用内的结果列表/);
  assert.match(lines.join("\n"), /web_fetch/);

  const webhook = describeMonitor(
    {
      ...monitor,
      volume: { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 50 },
      output: { channel: "webhook", webhookUrl: "https://hooks.example.com/x", notify: "approval" },
    },
    [source],
  ).join("\n");
  assert.match(webhook, /每来一条都会处理/);
  assert.match(webhook, /会发到你配置的 webhook/);
  assert.match(webhook, /发送前需要你点一下批准/);
});
