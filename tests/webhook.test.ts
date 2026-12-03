import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWebhookPayload, verifyWebhookSecret } from "../server/webhook.js";

test("webhook accepts a single item and preserves explicit fields", () => {
  const items = normalizeWebhookPayload({
    id: "msg-1",
    title: "Deploy finished",
    text: "Production deploy succeeded.",
    url: "https://example.com/deploys/1",
    publishedAt: "2026-11-25T00:00:00.000Z",
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "msg-1");
  assert.equal(items[0].title, "Deploy finished");
  assert.equal(items[0].abstract, "Production deploy succeeded.");
  assert.equal(items[0].url, "https://example.com/deploys/1");
  assert.equal(items[0].publishedAt, "2026-11-25T00:00:00.000Z");
});

test("webhook accepts arrays and common items wrappers with stable fallback ids", () => {
  const payload = {
    items: [
      { message: { text: "First message" } },
      { message: { text: "Second message" } },
    ],
  };
  const first = normalizeWebhookPayload(payload);
  const second = normalizeWebhookPayload(payload);
  assert.equal(first.length, 2);
  assert.deepEqual(
    first.map((item) => item.externalId),
    second.map((item) => item.externalId),
  );
  assert.equal(first[0].title, "First message");
  assert.ok(first[0].externalId.length >= 16);
});

test("webhook normalizes a Feishu-like event message", () => {
  const items = normalizeWebhookPayload(
    {
      header: { token: "hook-token" },
      event: {
        message: {
          message_id: "om_123",
          content: JSON.stringify({ text: "Build failed on main" }),
          create_time: "1764000000000",
        },
      },
    },
    "feishu",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "om_123");
  assert.equal(items[0].title, "Build failed on main");
  assert.equal(items[0].abstract, "Build failed on main");
  assert.match(items[0].publishedAt ?? "", /^2025-/);
});

test("webhook normalizes Slack Events messages", () => {
  const items = normalizeWebhookPayload(
    {
      type: "event_callback",
      event: {
        type: "message",
        channel: "C123",
        user: "U123",
        text: "Deploy is blocked",
        ts: "1764000000.000100",
      },
    },
    "slack",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "C123:1764000000.000100");
  assert.equal(items[0].title, "Deploy is blocked");
  assert.equal(items[0].abstract, "Deploy is blocked");
  assert.match(items[0].publishedAt ?? "", /^2025-/);
});

test("webhook normalizes inbound email payloads", () => {
  const items = normalizeWebhookPayload(
    {
      Subject: "Incident update",
      "body-plain": "Checkout latency is back to normal.",
      From: "alerts@example.com",
      "Message-Id": "<mail-1@example.com>",
      timestamp: "1764000000",
    },
    "email",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, "<mail-1@example.com>");
  assert.equal(items[0].title, "Incident update");
  assert.match(items[0].abstract ?? "", /From: alerts@example.com/);
  assert.match(items[0].abstract ?? "", /back to normal/);
  assert.match(items[0].publishedAt ?? "", /^2025-/);
});

test("webhook normalizes WeCom / DingTalk / Ruliu style message payloads", () => {
  const wecom = normalizeWebhookPayload(
    { msgtype: "text", text: { content: "WeCom alert" }, msgid: "wecom-1", create_time: 1764000000 },
    "wecom",
  );
  assert.equal(wecom[0].externalId, "wecom-1");
  assert.equal(wecom[0].title, "WeCom alert");

  const dingtalk = normalizeWebhookPayload(
    { msgtype: "text", text: { content: "DingTalk alert" }, msgId: "ding-1", createAt: 1764000000000 },
    "dingtalk",
  );
  assert.equal(dingtalk[0].externalId, "ding-1");
  assert.equal(dingtalk[0].title, "DingTalk alert");

  const ruliu = normalizeWebhookPayload(
    { title: "Ruliu alert", content: "Please check the incident", message_id: "ruliu-1" },
    "ruliu",
  );
  assert.equal(ruliu[0].externalId, "ruliu-1");
  assert.equal(ruliu[0].title, "Please check the incident");
  assert.equal(ruliu[0].abstract, "Please check the incident");
});

test("webhook secret comparison is exact", () => {
  assert.equal(verifyWebhookSecret("abc123", "abc123"), true);
  assert.equal(verifyWebhookSecret("abc123", "abc124"), false);
  assert.equal(verifyWebhookSecret("abc123", "abc1234"), false);
  assert.equal(verifyWebhookSecret(undefined, "abc123"), false);
  assert.equal(verifyWebhookSecret("abc123", 123), false);
});
