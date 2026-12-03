import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { safeIsoFromMs, safeIsoFromSec } from "../server/plugins/http-kit.js";
import { createRaindropBookmark } from "../server/plugins/builtin/raindrop.js";
import { normalizeTelegramUpdates, sendTelegramMessage } from "../server/plugins/builtin/telegram.js";
import { normalizeSlackMessages, postSlackMessage } from "../server/plugins/builtin/slack-app.js";
import {
  clearDingtalkTokenCache,
  createDingtalkTodo,
  sendDingtalkRobotMessage,
} from "../server/plugins/builtin/dingtalk-app.js";
import {
  clearWecomTokenCache,
  normalizeWecomSchedules,
  sendWecomAppMessage,
  sendWecomRobotMessage,
} from "../server/plugins/builtin/wecom-app.js";
import { normalizeOpenReviewNotes } from "../server/plugins/builtin/scholar-feeds.js";
import { normalizeSteamNews } from "../server/plugins/builtin/steam.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import type { Monitor, Source } from "../web/src/types.js";

test("p0-r18: non-idempotent external write mutations default to maxRetries=0 to prevent duplicate messages/bookmarks/todos", async () => {
  clearDingtalkTokenCache();
  clearWecomTokenCache();

  // 1. Raindrop POST createRaindropBookmark
  let raindropAttempts = 0;
  await assert.rejects(() =>
    createRaindropBookmark(
      { link: "https://example.com/article" },
      {
        token: "rd_tok",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          raindropAttempts += 1;
          return new Response("bad gateway", { status: 502 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(raindropAttempts, 1);

  // 2. Telegram sendTelegramMessage
  let tgAttempts = 0;
  await assert.rejects(() =>
    sendTelegramMessage(
      { chatId: "12345", text: "Hello once" },
      {
        botToken: "111:AAA",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          tgAttempts += 1;
          return new Response("service unavailable", { status: 503 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(tgAttempts, 1);

  // 3. Slack postSlackMessage
  let slackAttempts = 0;
  await assert.rejects(() =>
    postSlackMessage(
      { channelId: "C01234567", text: "Hello once" },
      {
        botToken: "xoxb-1",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          slackAttempts += 1;
          return new Response("gateway timeout", { status: 504 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(slackAttempts, 1);

  // 4. DingTalk robot + todo create
  let dtRobotAttempts = 0;
  await assert.rejects(() =>
    sendDingtalkRobotMessage(
      { webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=abc", text: "Ping" },
      {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          dtRobotAttempts += 1;
          return new Response("bad gateway", { status: 502 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(dtRobotAttempts, 1);

  let dtTodoAttempts = 0;
  await assert.rejects(() =>
    createDingtalkTodo(
      { unionId: "u_1", subject: "One todo" },
      {
        appKey: "ak",
        appSecret: "as",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async (input) => {
          const url = String(input);
          if (url.includes("/oauth2/accessToken")) {
            return new Response(JSON.stringify({ accessToken: "tok", expireIn: 7200 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          dtTodoAttempts += 1;
          return new Response("unavailable", { status: 503 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(dtTodoAttempts, 1);

  // 5. WeCom robot + app send
  let wcRobotAttempts = 0;
  await assert.rejects(() =>
    sendWecomRobotMessage(
      { webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k1", content: "Ping" },
      {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          wcRobotAttempts += 1;
          return new Response("unavailable", { status: 503 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(wcRobotAttempts, 1);

  let wcAppAttempts = 0;
  await assert.rejects(() =>
    sendWecomAppMessage(
      { agentId: 100001, content: "Ping once" },
      {
        corpId: "ww1",
        corpSecret: "sec1",
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async (input) => {
          const url = String(input);
          if (url.includes("/cgi-bin/gettoken")) {
            return new Response(JSON.stringify({ errcode: 0, access_token: "wc_tok", expires_in: 7200 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          wcAppAttempts += 1;
          return new Response("bad gateway", { status: 502 });
        }) as typeof fetch,
      },
    ),
  );
  assert.equal(wcAppAttempts, 1);

  clearDingtalkTokenCache();
  clearWecomTokenCache();
});

test("p0-r18: out-of-range upstream timestamps never throw RangeError across scholar-feeds, steam, telegram, slack, and wecom", () => {
  assert.equal(safeIsoFromMs(9e16), undefined);
  assert.equal(safeIsoFromSec(9e13), undefined);
  assert.equal(safeIsoFromMs(1764600000000), new Date(1764600000000).toISOString());

  // OpenReview huge millisecond timestamp
  const papers = normalizeOpenReviewNotes({
    notes: [{ id: "n1", content: { title: { value: "Paper" } }, pdate: 99999999999999999 }],
  });
  assert.equal(papers.length, 1);
  assert.equal(papers[0].publishedAt, undefined);

  // Steam huge seconds timestamp
  const news = normalizeSteamNews(
    { appnews: { newsitems: [{ gid: "g1", title: "Patch", date: 99999999999999 }] } },
    730,
  );
  assert.equal(news.length, 1);
  assert.equal(news[0].publishedAt, undefined);

  // Telegram huge seconds timestamp
  const tg = normalizeTelegramUpdates([
    {
      update_id: 1,
      message: { message_id: 1, date: 99999999999999, chat: { id: 1, type: "private" }, text: "hi" },
    },
  ]);
  assert.equal(tg.length, 1);
  assert.equal(tg[0].publishedAt, undefined);

  // Slack huge float ts
  const slack = normalizeSlackMessages([{ ts: "99999999999999.000100", text: "hi", user: "U1" }], "C01234567");
  assert.equal(slack.length, 1);
  assert.equal(slack[0].publishedAt, undefined);

  // WeCom huge schedule start_time/end_time
  const sched = normalizeWecomSchedules({
    schedule_list: [{ schedule_id: "s1", summary: "Sync", start_time: 99999999999999, end_time: 99999999999999 }],
  });
  assert.equal(sched.length, 1);
  assert.equal(sched[0].startIso, undefined);
  assert.equal(sched[0].endIso, undefined);
});

test("p0-r18: parseMonitorConfig rejects boolean coercion for numeric fields, accepts schemaVersion, and MonitorConfigCard handles Escape & busy", () => {
  const monitor: Monitor = {
    id: "mon_1",
    name: "Test",
    intent: "Track AI",
    sourceIds: ["src_1"],
    enabled: true,
    createdAt: "2026-12-01T00:00:00Z",
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
  };
  const sources: Source[] = [
    { id: "src_1", name: "RSS", type: "rss", config: { url: "https://example.com/rss" } },
  ];

  // Boolean `true` must NOT coerce to 1 for maxSummaryChars or volume.topK
  const badSummary = parseMonitorConfig(
    JSON.stringify({ ...monitor, maxSummaryChars: true }),
    monitor,
    sources,
  );
  assert.equal(badSummary.ok, false);

  const badVolume = parseMonitorConfig(
    JSON.stringify({ ...monitor, volume: { mode: "continuous", minIntervalMinutes: 60, topK: true, maxTasksPerDay: 50 } }),
    monitor,
    sources,
  );
  assert.equal(badVolume.ok, false);

  // Exported `schemaVersion` must be accepted cleanly
  const withSchema = parseMonitorConfig(
    JSON.stringify({ ...monitor, schemaVersion: 1 }),
    monitor,
    sources,
  );
  assert.equal(withSchema.ok, true);

  // MonitorConfigCard handles Escape in JSON editor & disables share button while busy
  const cardSrc = fs.readFileSync(path.resolve("web/src/MonitorConfigCard.tsx"), "utf8");
  assert.match(cardSrc, /if \(event\.key === "Escape"\) \{\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*cancelEditing\(\);/);
  assert.match(cardSrc, /分享/);
  assert.match(cardSrc, /if \(busy\) return;[\s\S]*?setHistory\(await getIntentHistory/);
});

test("p0-r18: streamChat unwraps JSON error bodies, normalizes CRLF, flushes trailing SSE frames, and index.ts guards invalid PORT", () => {
  const apiSrc = fs.readFileSync(path.resolve("web/src/api.ts"), "utf8");
  assert.match(apiSrc, /const parsed = JSON\.parse\(raw\) as \{ error\?: unknown \}/);
  assert.match(apiSrc, /replace\(\/\\r\\n\/g, "\\n"\)/);
  assert.match(apiSrc, /buffer \+= decoder\.decode\(\)\.replace/);
  assert.match(apiSrc, /finally \{\s*reader\.releaseLock\(\);\s*\}/);

  const indexSrc = fs.readFileSync(path.resolve("server/index.ts"), "utf8");
  assert.match(indexSrc, /Number\.isInteger\(rawPort\) && rawPort >= 1 && rawPort <= 65535 \? rawPort : 8787/);
});
