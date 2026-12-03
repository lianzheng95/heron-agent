import test from "node:test";
import assert from "node:assert/strict";
import type { Monitor, PendingItem, Source } from "../server/types.js";
import { defaultVolumePolicy, isBatchDue, selectBatch } from "../server/volume.js";

const arxiv: Source = {
  id: "arxiv-ai",
  name: "arXiv cs.AI",
  type: "arxiv",
  config: { query: "cat:cs.AI", maxItems: 5 },
  seen: [],
};

const rss: Source = {
  id: "openai-blog",
  name: "OpenAI Blog",
  type: "rss",
  config: { url: "https://openai.com/blog/rss.xml", maxItems: 4 },
  seen: [],
};

function pending(id: string, publishedAt: string): PendingItem {
  return {
    sourceId: arxiv.id,
    sourceName: arxiv.name,
    externalId: id,
    title: id,
    url: `https://example.com/${id}`,
    publishedAt,
    discoveredAt: "2026-11-25T00:00:00.000Z",
  };
}

function monitor(policy: Monitor["volume"]): Monitor {
  return {
    id: "monitor-test",
    name: "测试",
    intent: "测试",
    sourceIds: [arxiv.id],
    enabled: true,
    createdAt: "2026-11-25T00:00:00.000Z",
    volume: policy,
    pending: [],
  };
}

test("arXiv analyses continuously in capped batches; RSS drains immediately", () => {
  const arxivPolicy = defaultVolumePolicy([arxiv.id], [arxiv, rss]);
  assert.equal(arxivPolicy.mode, "continuous");
  assert.equal(arxivPolicy.topK, 5);
  assert.equal(arxivPolicy.maxTasksPerDay, 50);

  const rssPolicy = defaultVolumePolicy([rss.id], [arxiv, rss]);
  assert.equal(rssPolicy.mode, "immediate");
});

test("continuous monitors are always due and never exceed their batch cap", () => {
  const continuous = monitor({ mode: "continuous", minIntervalMinutes: 60, topK: 2, maxTasksPerDay: 50 });
  continuous.pending = [
    pending("old", "2026-11-20T00:00:00.000Z"),
    pending("new", "2026-11-25T00:00:00.000Z"),
    pending("middle", "2026-11-22T00:00:00.000Z"),
  ];
  continuous.lastBatchAt = "2026-11-25T00:59:00.000Z";
  assert.equal(isBatchDue(continuous, new Date("2026-11-25T01:00:00.000Z")), true);
  assert.deepEqual(
    selectBatch(continuous, 20, new Date("2026-11-25T01:00:00.000Z")).map((item) => item.externalId),
    ["new", "middle"],
  );
});

test("selectBatch ranks by published time, takes TopK, and respects capacity", () => {
  const base = monitor({ mode: "rate_limited", minIntervalMinutes: 60, topK: 2, maxTasksPerDay: 20 });
  base.pending = [
    pending("old", "2026-11-20T00:00:00.000Z"),
    pending("new", "2026-11-25T00:00:00.000Z"),
    pending("middle", "2026-11-22T00:00:00.000Z"),
  ];

  const selected = selectBatch(base, 20, new Date("2026-11-25T01:00:00.000Z"));
  assert.deepEqual(selected.map((item) => item.externalId), ["new", "middle"]);

  const capped = selectBatch(base, 1, new Date("2026-11-25T01:00:00.000Z"));
  assert.deepEqual(capped.map((item) => item.externalId), ["new"]);
});

test("rate-limited batches only become due after the interval", () => {
  const limited = monitor({ mode: "rate_limited", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 20 });
  limited.lastBatchAt = "2026-11-25T00:00:00.000Z";
  assert.equal(isBatchDue(limited, new Date("2026-11-25T00:59:00.000Z")), false);
  assert.equal(isBatchDue(limited, new Date("2026-11-25T01:00:00.000Z")), true);

  const immediate = monitor({ mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 });
  assert.equal(isBatchDue(immediate, new Date("2026-11-25T00:00:00.000Z")), true);
});

test("a rejection retry overrides the rate-limit interval", () => {
  const limited = monitor({ mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 });
  limited.lastBatchAt = "2026-11-25T00:00:00.000Z";
  limited.retryAt = "2026-11-25T00:01:00.000Z";

  assert.equal(isBatchDue(limited, new Date("2026-11-25T00:00:30.000Z")), false, "not yet");
  assert.equal(isBatchDue(limited, new Date("2026-11-25T00:01:00.000Z")), true, "retry fires long before the hour");
});
