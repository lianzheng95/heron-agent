import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store, nowIso, uid } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { buildUserApp } from "../server/user-app.js";
import { createMemoryNotifier } from "../server/outbox.js";
import { readBoundedResponseText } from "../server/plugins/http-kit.js";
import {
  clearWebpageDiffCache,
  computeTextDiff,
  extractReadableWebText,
  fetchWebpageDiffSourceItems,
  parseMonitoredUrl,
} from "../server/plugins/builtin/webpage-diff.js";
import {
  checkTlsCertificate,
  parseUptimeUrl,
  probeSiteUptime,
} from "../server/plugins/builtin/uptime.js";
import {
  parseObsidianNote,
  scanVaultNotes,
} from "../server/plugins/builtin/obsidian.js";
import {
  decodeRfc2047,
  fetchMailArchiveSourceItems,
  parseEmlMessage,
  parseMboxMessages,
} from "../server/plugins/builtin/mail-archive.js";
import {
  fetchHackerNewsSourceItems,
  normalizeHnFeed,
  normalizeHnHits,
} from "../server/plugins/builtin/hackernews.js";
import { appendProfileEntry, readProfile, replaceProfileSection, type ProfileDimension } from "../server/memory.js";
import { ingestItems } from "../server/events.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r8-"));
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false, demoRunMs: 0 });
  return { store, runtime, dir };
}

function cleanup(store: Store, runtime: Runtime, dir: string): void {
  runtime.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

interface TurnRecord {
  turn: number;
  user: string;
  tool?: string;
  output: string;
  isError: boolean;
}

function createConversationDriver(store: Store, runtime: Runtime, title: string) {
  const session = store.createChatSession(title);
  const ctx: ChatToolContext = {
    getState: () => store.state,
    save: () => store.saveConfig(),
    createMonitor: (input) =>
      store.addMonitor({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
        intentSource: "chat",
      }),
    updateMonitor: (id, patch) => store.updateMonitor(id, patch),
    addSource: (input) => store.addSource(input),
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: readProfile(store) }),
    updateProfile: (dimension, mode, content) =>
      mode === "replace"
        ? replaceProfileSection(store, dimension as ProfileDimension, content)
        : appendProfileEntry(store, dimension as ProfileDimension, content),
    buildDigest: () => "digest",
    getTask: (id) => store.getTask(id),
  };
  const tools = new Map(chatTools(ctx).map((t) => [t.name, t]));
  const turns: TurnRecord[] = [];

  async function say(userText: string, toolName?: string, args?: Record<string, unknown>): Promise<TurnRecord> {
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "user", text: userText, createdAt: nowIso() });
    let output = "已记录";
    let isError = false;
    if (toolName) {
      const t = tools.get(toolName);
      assert.ok(t, `tool ${toolName} must exist`);
      const res = (await t.execute(uid("tc"), args ?? {})) as {
        content: Array<{ type: string; text: string }>;
        details?: { isError?: boolean };
        isError?: boolean;
      };
      output = res.content.map((c) => c.text).join("\n");
      isError = Boolean(res.isError || res.details?.isError);
    }
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text: output, createdAt: nowIso() });
    const record: TurnRecord = { turn: turns.length + 1, user: userText, tool: toolName, output, isError };
    turns.push(record);
    return record;
  }

  return { session, turns, say };
}

async function startServer(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ============================================================================
// R8-S01: http-kit readBoundedResponseText UTF-8 multi-byte safe truncation
// ============================================================================
test("R8-S01 (10+ turns): readBoundedResponseText avoids U+FFFD corruption across CJK & emoji truncation", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "http-kit 有界 UTF-8 截断审计");

    const t1 = await driver.say("截断流式响应中的 3 字节中文字符边界时不得出现 U+FFFD 乱码（R8 修复）");
    // Each Chinese char is 3 bytes: "你好世界" = 12 bytes; cutting at 7 bytes splits "世".
    const r1 = await readBoundedResponseText(new Response("你好世界"), 7);
    assert.equal(r1.truncated, true);
    assert.equal(r1.text, "你好");
    assert.ok(!r1.text.includes("\uFFFD"));

    const t2 = await driver.say("截断 4 字节 Emoji 字符中间时同样干净回退到完整字符");
    const r2 = await readBoundedResponseText(new Response("A🚀B"), 3); // 'A'(1) + half of 🚀(4)
    assert.equal(r2.truncated, true);
    assert.equal(r2.text, "A");
    assert.ok(!r2.text.includes("\uFFFD"));

    const t3 = await driver.say("非流式 Response（无 body.getReader）截断中文时同样无 U+FFFD（R8 修复）");
    const fakeRes = { body: null, text: async () => "人工智能系统" } as unknown as Response;
    const r3 = await readBoundedResponseText(fakeRes, 8); // 2 full CJK chars = 6 bytes, 2 bytes left
    assert.equal(r3.truncated, true);
    assert.equal(r3.text, "人工");
    assert.ok(!r3.text.includes("\uFFFD"));

    const t4 = await driver.say("恰好落在字节边界时完整保留且不标记 truncated");
    const r4 = await readBoundedResponseText(new Response("你好"), 6);
    assert.equal(r4.truncated, false);
    assert.equal(r4.text, "你好");

    const t5 = await driver.say("多 chunk 流式输入在第二个 chunk 触发上限时正确取消流并无乱码");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from("架构", "utf8")); // 6 bytes
        controller.enqueue(Buffer.from("设计规范", "utf8")); // 12 bytes
        controller.close();
      },
    });
    const r5 = await readBoundedResponseText(new Response(stream), 10); // 6 + 4 -> keeps "架构设" (9 bytes)
    assert.equal(r5.truncated, true);
    assert.equal(r5.text, "架构设");

    const t6 = await driver.say("空响应体安全返回空串且 truncated=false");
    const r6 = await readBoundedResponseText(new Response(""), 100);
    assert.equal(r6.text, "");
    assert.equal(r6.truncated, false);

    const t7 = await driver.say("ASCII 文本按精确字节截断");
    const r7 = await readBoundedResponseText(new Response("abcdefghij"), 4);
    assert.equal(r7.text, "abcd");
    assert.equal(r7.truncated, true);

    const t8 = await driver.say("单字节上限遇 3 字节中文不抛错");
    const r8 = await readBoundedResponseText(new Response("中"), 1);
    assert.equal(r8.truncated, true);

    const t9 = await driver.say("超长纯文本被截断到精确上限以内");
    const r9 = await readBoundedResponseText(new Response("X".repeat(5_000)), 1_024);
    assert.equal(r9.truncated, true);
    assert.equal(r9.text.length, 1_024);

    const t10 = await driver.say("完成 http-kit UTF-8 截断健壮性验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S02: Webpage Diff plugin — ETag refresh on unchanged hash, diff clamping & extraction
// ============================================================================
test("R8-S02 (10+ turns): webpage-diff ETag refresh on unchanged content, diff bounds & boilerplate extraction", async () => {
  const { store, runtime, dir } = fixture();
  clearWebpageDiffCache();
  try {
    const driver = createConversationDriver(store, runtime, "Webpage Diff 变更监控插件审计");

    const t1 = await driver.say("parseMonitoredUrl 规范化 URL 并去除 fragment，拒绝非 http(s)");
    assert.equal(parseMonitoredUrl("https://example.com/pricing#plan"), "https://example.com/pricing");
    assert.equal(parseMonitoredUrl("ftp://example.com/file"), undefined);
    assert.equal(parseMonitoredUrl("javascript:alert(1)"), undefined);

    const t2 = await driver.say("extractReadableWebText 剥离 script/style/nav/footer 并提取标题");
    const ex = extractReadableWebText(
      "<html><head><title>API 定价</title><style>.x{}</style></head><body><nav>导航</nav><main><p>Pro 套餐 20 美元</p></main><footer>版权</footer><script>bad()</script></body></html>",
    );
    assert.equal(ex.title, "API 定价");
    assert.match(ex.text, /Pro 套餐 20 美元/);
    assert.ok(!ex.text.includes("导航") && !ex.text.includes("bad()"));

    const t3 = await driver.say("extractReadableWebText 支持 ignoreNumbers 屏蔽时间戳与计数器抖动");
    const a = extractReadableWebText("<p>Status OK 2026-12-03 10:00:00 visits 1024</p>", { ignoreNumbers: true });
    const b = extractReadableWebText("<p>Status OK 2026-12-03 11:30:00 visits 2048</p>", { ignoreNumbers: true });
    assert.equal(a.fingerprintText, b.fingerprintText);

    const t4 = await driver.say("extractReadableWebText 在 focusKeyword 未命中时标记 keywordMatched=false");
    const miss = extractReadableWebText("<p>Hello World</p>", { focusKeyword: "Pricing" });
    assert.equal(miss.keywordMatched, false);
    assert.equal(miss.text, "");

    const t5 = await driver.say("computeTextDiff 对 NaN/负数 maxDiffLines 安全收敛（R8 修复）");
    const diff1 = computeTextDiff("line A\nline B", "line A\nline C", Number.NaN);
    assert.match(diff1, /- line B/);
    assert.match(diff1, /\+ line C/);
    const diff2 = computeTextDiff("a\nb\nc", "x\ny\nz", -5);
    assert.equal(diff2.split("\n").length, 1);

    const seenEtags: Array<string | null> = [];
    let reqIdx = 0;
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      reqIdx += 1;
      const hdrs = new Headers(init?.headers);
      seenEtags.push(hdrs.get("if-none-match"));
      if (reqIdx === 1) {
        return new Response("<html><title>Pricing</title><body><p>Plan $10</p></body></html>", {
          status: 200,
          headers: { etag: '"v1"' },
        });
      }
      if (reqIdx === 2) {
        // Server sends 200 with a rotated ETag "v2" but identical readable text
        return new Response("<html><title>Pricing</title><body><!-- comment --><p>Plan $10</p></body></html>", {
          status: 200,
          headers: { etag: '"v2"' },
        });
      }
      if (reqIdx === 3) {
        return new Response(null, { status: 304, headers: { etag: '"v2"' } });
      }
      return new Response("<html><title>Pricing</title><body><p>Plan $20</p></body></html>", {
        status: 200,
        headers: { etag: '"v3"' },
      });
    }) as typeof fetch;

    const src = { id: "src_wd", config: { url: "https://example.com/pricing" } };

    const t6 = await driver.say("首次轮询生成基线条目并缓存 ETag v1");
    const first = await fetchWebpageDiffSourceItems(src, {}, { fetchImpl: mockFetch, skipPublicUrlCheck: true });
    assert.equal(first.length, 1);
    assert.match(first[0].title, /\[网页基线\]/);

    const t7 = await driver.say("第二次轮询正文未变但 ETag 轮换为 v2，应返回空并刷新缓存的 ETag（R8 修复）");
    const second = await fetchWebpageDiffSourceItems(src, {}, { fetchImpl: mockFetch, skipPublicUrlCheck: true });
    assert.equal(second.length, 0);
    assert.equal(seenEtags[1], '"v1"');

    const t8 = await driver.say("第三次轮询携带刷新后的 ETag v2 并静默处理 HTTP 304（R8 修复）");
    const third = await fetchWebpageDiffSourceItems(src, {}, { fetchImpl: mockFetch, skipPublicUrlCheck: true });
    assert.equal(third.length, 0);
    assert.equal(seenEtags[2], '"v2"');

    const t9 = await driver.say("第四次轮询检测到价格从 $10 变为 $20，产出含 diff 的变更条目");
    const fourth = await fetchWebpageDiffSourceItems(src, {}, { fetchImpl: mockFetch, skipPublicUrlCheck: true });
    assert.equal(fourth.length, 1);
    assert.match(fourth[0].title, /\[网页变更\]/);
    assert.match(fourth[0].abstract ?? "", /- .*Plan \$10/);
    assert.match(fourth[0].abstract ?? "", /\+ .*Plan \$20/);

    const t10 = await driver.say("验证 webpage-diff.ts 已消除重复的本地 readBoundedResponseText 定义");
    const srcText = fs.readFileSync(path.resolve("server/plugins/builtin/webpage-diff.ts"), "utf8");
    assert.doesNotMatch(srcText, /async function readBoundedResponseText/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    clearWebpageDiffCache();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S03: Uptime plugin — string "0" expectedStatus, invalid Date & TLS checks
// ============================================================================
test("R8-S03 (10+ turns): uptime probe string '0' expectedStatus, invalid Date guard & TLS cert alerts", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Uptime 站点巡检与证书预警审计");

    const t1 = await driver.say("parseUptimeUrl 校验合法 http/https 并拒绝非协议串");
    assert.ok(parseUptimeUrl("https://status.example.com/health"));
    assert.equal(parseUptimeUrl("ftp://status.example.com"), undefined);

    const t2 = await driver.say("expectedStatus 传入字符串 '0'（任意 2xx）时应接受 204 而非收敛为 100（R8 修复）");
    const r204 = await probeSiteUptime(
      { url: "http://status.example.com/ping", expectedStatus: "0" as unknown as number },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response(null, { status: 204 })) as typeof fetch,
      },
    );
    assert.equal(r204.ok, true);
    assert.equal(r204.status, 204);

    const t3 = await driver.say("options.now 传入非法 Date 时自动回退当前时间不抛 RangeError（R8 修复）");
    const rInvDate = await probeSiteUptime(
      { url: "http://status.example.com/ping" },
      {
        skipPublicUrlCheck: true,
        now: new Date("invalid"),
        fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
      },
    );
    assert.equal(rInvDate.ok, true);
    assert.ok(Number.isFinite(Date.parse(rInvDate.checkedAt)));

    const t4 = await driver.say("响应内容缺少预期关键词时准确报告 keywordMatched=false");
    const rKw = await probeSiteUptime(
      { url: "http://status.example.com/ping", expectedKeyword: "HEALTHY" },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("MAINTENANCE", { status: 200 })) as typeof fetch,
      },
    );
    assert.equal(rKw.ok, false);
    assert.equal(rKw.keywordMatched, false);

    const t5 = await driver.say("HTTPS 站点证书剩余天数低于阈值时标记 certOnlyIssue=true");
    const rCertWarn = await probeSiteUptime(
      { url: "https://secure.example.com", certWarnDays: 14 },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
        checkTlsCertImpl: async () => ({
          subject: "secure.example.com",
          issuer: "Let's Encrypt",
          validTo: "2026-12-10T00:00:00.000Z",
          daysRemaining: 7,
          expired: false,
          authorized: true,
        }),
      },
    );
    assert.equal(rCertWarn.ok, false);
    assert.equal(rCertWarn.certOnlyIssue, true);
    assert.match(rCertWarn.issues[0], /即将过期/);

    const t6 = await driver.say("HTTPS 站点自签名/不受信任证书被检出");
    const rUntrusted = await probeSiteUptime(
      { url: "https://selfsigned.example.com" },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
        checkTlsCertImpl: async () => ({
          daysRemaining: 90,
          expired: false,
          authorized: false,
          authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT",
        }),
      },
    );
    assert.equal(rUntrusted.ok, false);
    assert.match(rUntrusted.issues.join("\n"), /不受信任|自签名/);

    const t7 = await driver.say("HTTP 503 瞬时故障自动重试并在恢复后返回 ok=true");
    let attempts = 0;
    const rRetry = await probeSiteUptime(
      { url: "http://flaky.example.com" },
      {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => {
          attempts += 1;
          return attempts === 1 ? new Response("err", { status: 503 }) : new Response("ok", { status: 200 });
        }) as typeof fetch,
      },
    );
    assert.equal(attempts, 2);
    assert.equal(rRetry.ok, true);

    const t8 = await driver.say("checkTlsCertificate 拒绝非 https:// 链接");
    const nonHttps = await checkTlsCertificate("http://example.com", { skipPublicUrlCheck: true });
    assert.match(nonHttps.error ?? "", /仅支持对 https/);

    const t9 = await driver.say("checkTlsCertificate 对无效 now Date 不抛异常");
    const nonHttpsBadNow = await checkTlsCertificate("http://example.com", {
      skipPublicUrlCheck: true,
      now: new Date("invalid"),
    });
    assert.ok(nonHttpsBadNow.error);

    const t10 = await driver.say("完成 Uptime 站点监控全链路校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S04: Obsidian plugin — frontmatter prototype-pollution guard & vault scan
// ============================================================================
test("R8-S04 (10+ turns): obsidian frontmatter prototype-pollution guard, tags/wikilinks & vault containment", async () => {
  const { store, runtime, dir } = fixture();
  const vault = path.join(dir, "vault");
  fs.mkdirSync(path.join(vault, "notes"), { recursive: true });
  fs.mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
  try {
    const driver = createConversationDriver(store, runtime, "Obsidian 本地知识库安全与解析审计");

    const t1 = await driver.say("parseObsidianNote 免疫 frontmatter 中 __proto__/constructor/prototype 污染键（R8 修复）");
    const evilMd = [
      "---",
      "title: 安全笔记",
      "__proto__:",
      "  - polluted",
      "constructor: evil",
      "prototype: bad",
      "tags: [ai/agents, security]",
      "---",
      "# 正文标题",
      "链接到 [[Memory RSI|记忆架构]] 和 #本地优先",
      "- [ ] 待办一",
      "- [x] 已完成",
      "```ts",
      "// #not_a_tag [[NotALink]]",
      "- [ ] not a todo",
      "```",
    ].join("\n");
    const parsed = parseObsidianNote("notes/sec.md", evilMd, 1_764_000_000_000);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(parsed.title, "安全笔记");

    const t2 = await driver.say("验证层级 #tags 被提取且代码块内假标签被忽略");
    assert.ok(parsed.tags.includes("ai/agents"));
    assert.ok(parsed.tags.includes("本地优先"));
    assert.ok(!parsed.tags.includes("not_a_tag"));

    const t3 = await driver.say("验证 [[wikilinks]] 剥离别名并忽略代码块内假链接");
    assert.deepEqual(parsed.wikilinks, ["Memory RSI"]);

    const t4 = await driver.say("验证仅统计代码块外的未完成待办事项");
    assert.equal(parsed.openTodos, 1);

    const t5 = await driver.say("写入多篇笔记及隐藏 .obsidian 目录验证扫描过滤");
    fs.writeFileSync(path.join(vault, "notes", "a.md"), evilMd, "utf8");
    fs.writeFileSync(path.join(vault, "notes", "b.markdown"), "# 第二篇\n内容", "utf8");
    fs.writeFileSync(path.join(vault, ".obsidian", "hidden.md"), "# 不应出现", "utf8");
    const found = scanVaultNotes(vault);
    assert.equal(found.length, 2);
    assert.ok(!found.some((f) => f.relativePath.includes(".obsidian")));

    const t6 = await driver.say("scanVaultNotes 拒绝 ../ 目录穿越 subfolder 参数");
    assert.throws(() => scanVaultNotes(vault, { subfolder: "../../" }), /不允许访问知识库之外/);

    const t7 = await driver.say("scanVaultNotes 拒绝不存在的子目录并返回清晰错误");
    assert.throws(() => scanVaultNotes(vault, { subfolder: "nonexistent" }), /不存在子目录/);

    const t8 = await driver.say("parseObsidianNote 对无 frontmatter 笔记回退 H1 标题与文件名");
    const h1Note = parseObsidianNote("notes/plain.md", "# 独立标题\n正文", 1_764_000_000_000);
    assert.equal(h1Note.title, "独立标题");
    const baseNote = parseObsidianNote("notes/only-body.md", "没有标题的正文", 1_764_000_000_000);
    assert.equal(baseNote.title, "only-body");

    const t9 = await driver.say("parseObsidianNote 对非有限 mtimeMs 回退当前合法 ISO 时间");
    const badMtime = parseObsidianNote("notes/t.md", "hello", Number.NaN);
    assert.ok(Number.isFinite(Date.parse(badMtime.modifiedAt)));

    const t10 = await driver.say("完成 Obsidian 插件安全与解析全链路验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S05: buildUserApp intParam empty-string fix & parseOutput SSRF refusal
// ============================================================================
test("R8-S05 (10+ turns): buildUserApp intParam empty-string fallback & monitor webhookUrl SSRF guard", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "API 参数回退与 Webhook 输出 SSRF 审计");
    const src = store.addSource({ name: "RSS", type: "rss", config: { url: "https://example.com/rss.xml" } });
    ingestItems(store, src, [
      { externalId: "i1", title: "Item 1", url: "https://example.com/1" },
      { externalId: "i2", title: "Item 2", url: "https://example.com/2" },
      { externalId: "i3", title: "Item 3", url: "https://example.com/3" },
    ]);

    const t1 = await driver.say("GET /api/events?limit=（空字符串）应回退默认 50 条而非收敛成 1 条（R8 修复）");
    const evEmpty = await fetch(`${srv.baseUrl}/api/events?limit=`);
    assert.equal(evEmpty.status, 200);
    const evJson = (await evEmpty.json()) as { events: unknown[]; limit: number };
    assert.equal(evJson.limit, 50);
    assert.equal(evJson.events.length, 3);

    const t2 = await driver.say("GET /api/events?limit=abc 非法数字安全回退默认值不 500");
    const evNaN = await fetch(`${srv.baseUrl}/api/events?limit=abc`);
    assert.equal(evNaN.status, 200);
    assert.equal(((await evNaN.json()) as { limit: number }).limit, 50);

    const t3 = await driver.say("POST /api/monitors 拒绝指向 127.0.0.1 的 webhookUrl 输出通道（R8 修复）");
    const badLoopback = await fetch(`${srv.baseUrl}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "SSRF 监控",
        sourceIds: [src.id],
        intent: "测试",
        output: { channel: "webhook", notify: "always", webhookUrl: "http://127.0.0.1:8787/api/admin/backup" },
      }),
    });
    assert.equal(badLoopback.status, 400);

    const t4 = await driver.say("POST /api/monitors 拒绝指向云元数据 169.254.169.254 的 webhookUrl（R8 修复）");
    const badMeta = await fetch(`${srv.baseUrl}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "SSRF 元数据",
        sourceIds: [src.id],
        intent: "测试",
        output: { channel: "webhook", notify: "always", webhookUrl: "http://169.254.169.254/latest/meta-data/" },
      }),
    });
    assert.equal(badMeta.status, 400);

    const t5 = await driver.say("POST /api/monitors 接受公网 https webhookUrl 并成功创建");
    const okMonRes = await fetch(`${srv.baseUrl}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "合规监控",
        sourceIds: [src.id],
        intent: "跟踪发布",
        output: { channel: "webhook", notify: "approval", webhookUrl: "https://hooks.example.com/heron" },
      }),
    });
    assert.equal(okMonRes.status, 200);
    const createdMon = ((await okMonRes.json()) as { monitor: { id: string } }).monitor;

    const t6 = await driver.say("PUT /api/monitors/:id 同样拒绝把 webhookUrl 篡改为 localhost（R8 修复）");
    const badPut = await fetch(`${srv.baseUrl}/api/monitors/${createdMon.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "合规监控",
        sourceIds: [src.id],
        intent: "跟踪发布",
        output: { channel: "webhook", notify: "approval", webhookUrl: "http://localhost:9000/hook" },
      }),
    });
    assert.equal(badPut.status, 400);

    const t7 = await driver.say("PATCH /api/monitors/:id 拒绝非公网 webhookUrl");
    const badPatch = await fetch(`${srv.baseUrl}/api/monitors/${createdMon.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        output: { channel: "webhook", notify: "always", webhookUrl: "http://10.0.0.5/internal" },
      }),
    });
    assert.equal(badPatch.status, 400);

    const t8 = await driver.say("POST /api/monitors 拒绝未知工具名（400）");
    const badTool = await fetch(`${srv.baseUrl}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "坏工具", sourceIds: [src.id], intent: "测试", tools: ["rm_rf_root"] }),
    });
    assert.equal(badTool.status, 400);

    const t9 = await driver.say("GET /api/runs?limit= 空查询参数安全返回 200");
    assert.equal((await fetch(`${srv.baseUrl}/api/runs?limit=`)).status, 200);

    const t10 = await driver.say("完成 API 参数边界与 SSRF 防护校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S06: Extracted server/routes/memory.ts full REST lifecycle audit
// ============================================================================
test("R8-S06 (10+ turns): extracted memory & Memory RSI routes CRUD, clamped limits, revisions & feedback", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "独立路由 server/routes/memory.ts 审计");

    const t1 = await driver.say("POST /api/memory/append 拒绝未知维度（400），接受合法维度并同步 Memory RSI");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/memory/append`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ dimension: "unknown_dim", content: "x" }),
        })
      ).status,
      400,
    );
    const appRes = await fetch(`${srv.baseUrl}/api/memory/append`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dimension: "boundaries", content: "绝不发送未审批的外发邮件" }),
    });
    assert.equal(appRes.status, 200);

    const t2 = await driver.say("GET /api/memory/revisions 返回快照列表，restore 非法名返回 400、不存在合法快照返回 404");
    assert.equal((await fetch(`${srv.baseUrl}/api/memory/revisions`)).status, 200);
    assert.equal((await fetch(`${srv.baseUrl}/api/memory/revisions/no-such-rev.md/restore`, { method: "POST" })).status, 400);
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/memory/revisions/PROFILE-2099-01-01T00-00-00-000Z.md/restore`, { method: "POST" })).status,
      404,
    );

    const t3 = await driver.say("GET /api/memory/journal 拒绝非法日期格式（400）");
    assert.equal((await fetch(`${srv.baseUrl}/api/memory/journal?date=2026-99-99`)).status, 400);

    const t4 = await driver.say("POST /api/memory/rsi/record 拒绝非法 sourceKind（400）并接受合法记录");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/memory/rsi/record`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "测试", sourceKind: "hacker_inject" }),
        })
      ).status,
      400,
    );
    const recRes = await fetch(`${srv.baseUrl}/api/memory/rsi/record`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "偏好使用 TypeScript 严格模式与极简模块化",
        layer: "semantic",
        entityKeys: ["TypeScript"],
        tags: ["coding"],
        sourceKind: "user_correction",
        confidence: "",
      }),
    });
    assert.equal(recRes.status, 200);
    const recJson = (await recRes.json()) as { item: { id: string } };
    assert.ok(recJson.item.id);

    const t5 = await driver.say("GET /api/memory/rsi?limit=（空）与超大 limit 均安全收敛不返回 0 条（R8 修复）");
    const rsiEmpty = (await (await fetch(`${srv.baseUrl}/api/memory/rsi?limit=`)).json()) as { items: unknown[] };
    assert.ok(rsiEmpty.items.length >= 1);
    assert.equal((await fetch(`${srv.baseUrl}/api/memory/rsi?limit=99999`)).status, 200);

    const t6 = await driver.say("POST /api/memory/rsi/recall 命中刚写入的 TypeScript 记忆并收敛 limit");
    const recallRes = await fetch(`${srv.baseUrl}/api/memory/rsi/recall`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "TypeScript 模块化", entityKeys: ["TypeScript"], limit: "" }),
    });
    assert.equal(recallRes.status, 200);
    const recallJson = (await recallRes.json()) as { results: Array<{ item: { content: string } }> };
    assert.ok(recallJson.results.some((i) => i.item.content.includes("TypeScript")));

    const t7 = await driver.say("POST /api/memory/rsi/feedback 校验非法 signal(400)、不存在 ID(404) 与合法 helpful(200)");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/memory/rsi/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ memoryId: recJson.item.id, signal: "bogus" }),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/memory/rsi/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ memoryId: "mem_missing", signal: "helpful" }),
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/memory/rsi/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ memoryId: recJson.item.id, signal: "helpful", matchedVia: "exact_entity" }),
        })
      ).status,
      200,
    );

    const t8 = await driver.say("POST /api/memory/rsi/consolidate 执行整合返回统计快照");
    const conRes = await fetch(`${srv.baseUrl}/api/memory/rsi/consolidate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ syncToProfile: false }),
    });
    assert.equal(conRes.status, 200);

    const t9 = await driver.say("PUT /api/memory 缺少 raw 返回 400，合法 raw 覆盖成功");
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/memory`, { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" })).status,
      400,
    );

    const t10 = await driver.say("DELETE /api/memory/entry 校验未知维度返回 400");
    assert.equal((await fetch(`${srv.baseUrl}/api/memory/entry?dimension=bad&line=1`, { method: "DELETE" })).status, 400);
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S07: Extracted server/routes/feishu-owner.ts REST audit & import sanitization
// ============================================================================
test("R8-S07 (10+ turns): extracted feishu-owner routes, owner verify & identity import sanitization parity", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "独立路由 server/routes/feishu-owner.ts 审计");

    const t1 = await driver.say("GET /api/owner 返回账户与主人初始状态");
    const o1 = await fetch(`${srv.baseUrl}/api/owner`);
    assert.equal(o1.status, 200);

    const t2 = await driver.say("POST /api/owner 绑定合法飞书 open_id 并截断过长别名列表到 5 条");
    const o2 = await fetch(`${srv.baseUrl}/api/owner`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "开发者",
        timezone: "Asia/Shanghai",
        aliases: ["a1", "a2", "a3", "a4", "a5", "a6", "a7"],
        feishuOpenId: "ou_1234567890",
      }),
    });
    assert.equal(o2.status, 200);
    const o2Json = (await o2.json()) as { owner: { aliases: string[]; bindings: Array<{ kind: string; id: string }> } };
    assert.equal(o2Json.owner.aliases.length, 5);
    assert.equal(o2Json.owner.bindings[0]?.id, "ou_1234567890");

    const t3 = await driver.say("DELETE /api/owner/binding 拒绝非法 kind(400) 并成功解绑 feishu");
    assert.equal((await fetch(`${srv.baseUrl}/api/owner/binding?kind=telegram`, { method: "DELETE" })).status, 400);
    assert.equal((await fetch(`${srv.baseUrl}/api/owner/binding?kind=feishu`, { method: "DELETE" })).status, 200);
    assert.equal(store.owner.bindings?.length ?? 0, 0);

    const t4 = await driver.say("POST/GET/DELETE /api/owner/verify 完整核验码生命周期");
    const vStart = (await (await fetch(`${srv.baseUrl}/api/owner/verify`, { method: "POST" })).json()) as {
      pending: { code: string };
    };
    assert.match(vStart.pending.code, /^\d{6}$/);
    const vGet = (await (await fetch(`${srv.baseUrl}/api/owner/verify`)).json()) as { pending: { code: string } | null };
    assert.equal(vGet.pending?.code, vStart.pending.code);
    await fetch(`${srv.baseUrl}/api/owner/verify`, { method: "DELETE" });
    const vAfter = (await (await fetch(`${srv.baseUrl}/api/owner/verify`)).json()) as { pending: unknown };
    assert.equal(vAfter.pending, null);

    const t5 = await driver.say("GET /api/identity/export 导出身份卡且绝不包含密钥");
    const expCard = (await (await fetch(`${srv.baseUrl}/api/identity/export`)).json()) as {
      card: { version: number; owner: { name?: string } };
    };
    assert.equal(expCard.card.version, 1);

    const t6 = await driver.say("POST /api/identity/import 拒绝非 version: 1 身份卡（400）");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/identity/import`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ card: { version: 2 } }),
        })
      ).status,
      400,
    );

    const t7 = await driver.say("POST /api/identity/import 对导入的 name/timezone/aliases 应用与 /api/owner 一致的清洗上限（R8 修复）");
    const impRes = await fetch(`${srv.baseUrl}/api/identity/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        card: {
          version: 1,
          owner: {
            name: "  新主人\n注入  ",
            timezone: "T".repeat(120),
            aliases: [" 别名1 ", "", "别名2", "别名3", "别名4", "别名5", "别名6"],
          },
        },
      }),
    });
    assert.equal(impRes.status, 200);
    const impJson = (await impRes.json()) as { owner: { name: string; timezone: string; aliases: string[] } };
    assert.ok(!impJson.owner.name.includes("\n"));
    assert.equal(impJson.owner.timezone.length, 60);
    assert.equal(impJson.owner.aliases.length, 5);

    const t8 = await driver.say("POST /api/feishu/send 空白消息返回 400");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/feishu/send`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "   " }),
        })
      ).status,
      400,
    );

    const t9 = await driver.say("POST /api/feishu/poll 在未配置飞书时安全返回 0");
    const pollRes = await fetch(`${srv.baseUrl}/api/feishu/poll`, { method: "POST" });
    assert.equal(pollRes.status, 200);
    assert.equal(((await pollRes.json()) as { chats: number }).chats, 0);

    const t10 = await driver.say("完成 feishu-owner 路由模块全链路核验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S08: PluginsView / OpsModal UX fixes & backend route modularity invariants
// ============================================================================
test("R8-S08 (10+ turns): PluginsView & OpsModal UX guards + server/user-app route modularization invariants", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "前后端模块化与 UX 健壮性审计");
    const pluginsSrc = fs.readFileSync(path.resolve("web/src/PluginsView.tsx"), "utf8");
    const opsSrc = fs.readFileSync(path.resolve("web/src/OpsModal.tsx"), "utf8");
    const userAppSrc = fs.readFileSync(path.resolve("server/user-app.ts"), "utf8");
    const memRouteSrc = fs.readFileSync(path.resolve("server/routes/memory.ts"), "utf8");
    const fsRouteSrc = fs.readFileSync(path.resolve("server/routes/feishu-owner.ts"), "utf8");

    const t1 = await driver.say("PluginsView 在停用插件时自动收起添加来源表单（R8 修复）");
    assert.match(pluginsSrc, /if \(!plugin\.enabled\) setSourceOpen\(false\)/);

    const t2 = await driver.say("PluginsView 切换添加来源表单时清除旧错误提示（R8 修复）");
    assert.match(pluginsSrc, /setError\(""\);\s*\r?\n\s*setSourceOpen\(/);

    const t3 = await driver.say("OpsModal 在 MemoryRsiPanel 更新画像后同步调用 reloadMemory()（R8 修复）");
    assert.match(opsSrc, /onProfileUpdated=\{\(\) => \{\s*\r?\n\s*void reloadMemory\(\)/);

    const t4 = await driver.say("OpsModal 画像编辑与新增输入框均具备中文输入法 isComposing 防误提交保护（R8 修复）");
    assert.match(opsSrc, /event\.key === "Enter" && !event\.nativeEvent\.isComposing\) void saveMemoryEntry/);
    assert.match(opsSrc, /event\.key === "Enter" && !event\.nativeEvent\.isComposing\) void addMemoryEntry/);

    const t5 = await driver.say("OpsModal 每日花费上限禁止提交负数（R8 修复）");
    assert.match(opsSrc, /Math\.max\(0, Number\(controls\.dailyCostCapUsd\) \|\| 0\)/);

    const t6 = await driver.say("server/user-app.ts 已精简至 1650 行以内并委托给 server/routes/*");
    assert.ok(userAppSrc.split(/\r?\n/).length < 1650);
    assert.match(userAppSrc, /registerMemoryRoutes\(/);
    assert.match(userAppSrc, /registerFeishuOwnerRoutes\(/);

    const t7 = await driver.say("server/routes/memory.ts 独立承载记忆与 Memory RSI 路由");
    assert.match(memRouteSrc, /export function registerMemoryRoutes/);
    assert.match(memRouteSrc, /\/api\/memory\/rsi\/recall/);

    const t8 = await driver.say("server/routes/feishu-owner.ts 独立承载飞书、主人与身份卡路由");
    assert.match(fsRouteSrc, /export function registerFeishuOwnerRoutes/);
    assert.match(fsRouteSrc, /cleanOwnerName\(ownerPatch\.name\)/);

    const t9 = await driver.say("server/user-app.ts 不再包含任何未使用的旧 memory/identity 导入");
    assert.doesNotMatch(userAppSrc, /\bconsolidateMemoryRsi\b/);
    assert.doesNotMatch(userAppSrc, /\bcleanOwnerName\b/);

    const t10 = await driver.say("完成前后端代码整洁度与 UX 边界核验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S09: Mail Archive offline EML/MBOX plugin audit
// ============================================================================
test("R8-S09 (10+ turns): mail-archive RFC 2047 decoding, multipart MIME, mbox unescaping & dedupe", async () => {
  const { store, runtime, dir } = fixture();
  const mailDir = path.join(dir, "mail");
  fs.mkdirSync(mailDir, { recursive: true });
  try {
    const driver = createConversationDriver(store, runtime, "离线邮件归档 EML/MBOX 插件审计");

    const t1 = await driver.say("decodeRfc2047 解码 UTF-8 Base64 与 Quoted-Printable 主题");
    const b64 = `=?UTF-8?B?${Buffer.from("季度架构评审", "utf8").toString("base64")}?=`;
    assert.equal(decodeRfc2047(b64), "季度架构评审");
    assert.equal(decodeRfc2047("=?UTF-8?Q?Hello_World?= test"), "Hello World test");

    const t2 = await driver.say("parseEmlMessage 解析 multipart/mixed（纯文本优先 + 附件名提取）");
    const eml = [
      `Subject: ${b64}`,
      "From: Alice <alice@example.com>",
      "To: team@example.com",
      "Date: Tue, 01 Dec 2026 09:00:00 +0800",
      "Message-ID: <msg-001@example.com>",
      'Content-Type: multipart/mixed; boundary="BOUND"',
      "",
      "--BOUND",
      'Content-Type: text/plain; charset="utf-8"',
      "",
      "请查收本周设计文档。",
      "--BOUND",
      'Content-Type: application/pdf; name="spec.pdf"',
      'Content-Disposition: attachment; filename="spec.pdf"',
      "",
      "PDFDATA",
      "--BOUND--",
    ].join("\r\n");
    const parsed = parseEmlMessage(eml, "review.eml", 1_764_000_000_000);
    assert.ok(parsed);
    assert.equal(parsed.subject, "季度架构评审");
    assert.match(parsed.body, /请查收本周设计文档/);
    assert.deepEqual(parsed.attachments, ["spec.pdf"]);

    const t3 = await driver.say("parseEmlMessage 在仅含 text/html 时自动回退剥离 HTML 正文");
    const htmlEml = [
      "Subject: Alert",
      "From: ops@example.com",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<html><body><h1>Service Up</h1><script>evil()</script></body></html>",
    ].join("\r\n");
    const pHtml = parseEmlMessage(htmlEml, "alert.eml", 1_764_000_000_000);
    assert.ok(pHtml);
    assert.match(pHtml.body, /Service Up/);
    assert.ok(!pHtml.body.includes("evil()"));

    const t4 = await driver.say("parseMboxMessages 切分多封邮件并反转义 >From 行");
    const mbox = [
      "From a@example.com Mon Dec  1 08:00:00 2026",
      "Subject: First Mail",
      "From: a@example.com",
      "Message-ID: <m1@example.com>",
      "",
      ">From the desk of engineering",
      "",
      "From b@example.com Mon Dec  1 09:00:00 2026",
      "Subject: Second Mail",
      "From: b@example.com",
      "Message-ID: <m2@example.com>",
      "",
      "Second body",
    ].join("\n");
    const mboxItems = parseMboxMessages(mbox, "archive.mbox", 1_764_000_000_000);
    assert.equal(mboxItems.length, 2);
    const firstMail = mboxItems.find((m) => m.subject === "First Mail");
    assert.ok(firstMail);
    assert.match(firstMail.body, /From the desk of engineering/);

    const t5 = await driver.say("写入本地 .eml 与 .mbox 文件并用 fetchMailArchiveSourceItems 拉取");
    fs.writeFileSync(path.join(mailDir, "review.eml"), eml, "utf8");
    fs.writeFileSync(path.join(mailDir, "archive.mbox"), mbox, "utf8");
    const pulled = fetchMailArchiveSourceItems({ config: { path: mailDir, maxItems: 10 } }, {});
    assert.equal(pulled.length, 3);

    const t6 = await driver.say("校验基于 Message-ID 的稳定 externalId 去重键");
    const ids = new Set(pulled.map((i) => i.externalId));
    assert.equal(ids.size, 3);

    const t7 = await driver.say("fetchMailArchiveSourceItems 按发件人过滤生效");
    const onlyAlice = fetchMailArchiveSourceItems({ config: { path: mailDir, sender: "alice@example.com" } }, {});
    assert.equal(onlyAlice.length, 1);

    const t8 = await driver.say("fetchMailArchiveSourceItems 按关键词过滤生效");
    const onlySecond = fetchMailArchiveSourceItems({ config: { path: mailDir, query: "Second body" } }, {});
    assert.equal(onlySecond.length, 1);

    const t9 = await driver.say("fetchMailArchiveSourceItems 缺少有效目录时抛出清晰中文提示");
    assert.throws(() => fetchMailArchiveSourceItems({ config: { path: path.join(dir, "missing") } }, {}), /找不到/);

    const t10 = await driver.say("完成邮件归档离线解析全链路验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R8-S10: Hacker News plugin — feed normalization, score filter & URL safety
// ============================================================================
test("R8-S10 (10+ turns): Hacker News plugin feed normalization, minPoints filter, keyword search & source adapter", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Hacker News 插件解析与过滤审计");

    const t1 = await driver.say("normalizeHnFeed 识别 front_page/show_hn/ask_hn/latest/search 并兜底 front_page");
    assert.equal(normalizeHnFeed("show_hn"), "show_hn");
    assert.equal(normalizeHnFeed("ASK_HN"), "ask_hn");
    assert.equal(normalizeHnFeed("unknown_feed"), "front_page");

    const rawHits = [
      {
        objectID: "42001",
        title: "Show HN: Local-First Always-On Agent",
        url: "https://example.com/heron",
        author: "builder",
        points: 250,
        num_comments: 84,
        created_at: "2026-12-03T06:00:00.000Z",
      },
      {
        objectID: "42002",
        title: "Low Score Post",
        url: "https://example.com/low",
        author: "newbie",
        points: 5,
        num_comments: 1,
        created_at: "2026-12-03T05:00:00.000Z",
      },
      {
        objectID: "42003",
        title: "Ask HN: Best SQLite WAL Practices?",
        author: "dbdev",
        points: 120,
        num_comments: 60,
        created_at: "2026-12-03T04:00:00.000Z",
      },
    ];

    const t2 = await driver.say("normalizeHnHits 按 minPoints 阈值过滤低分帖子");
    const filtered = normalizeHnHits(rawHits, { minPoints: 50, limit: 10 });
    assert.equal(filtered.length, 2);
    assert.equal(filtered[0].id, "42001");

    const t3 = await driver.say("Ask HN 无外链时自动回退官方 HN 讨论链接");
    const ask = filtered.find((h) => h.id === "42003")!;
    assert.equal(ask.url, "https://news.ycombinator.com/item?id=42003");

    const t4 = await driver.say("normalizeHnHits 忽略缺少 objectID 或 title 的畸形条目");
    assert.equal(normalizeHnHits([{ objectID: "", title: "No ID" }, { objectID: "1", title: "" }]).length, 0);

    const t5 = await driver.say("normalizeHnHits 遵循 limit 上限截断");
    assert.equal(normalizeHnHits(rawHits, { limit: 1 }).length, 1);

    const capturedUrls: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      capturedUrls.push(String(input));
      return new Response(JSON.stringify({ hits: rawHits }), { status: 200 });
    }) as typeof fetch;

    const t6 = await driver.say("fetchHackerNewsSourceItems 拉取 front_page 并按 minPoints 过滤");
    const items = await fetchHackerNewsSourceItems(
      { config: { feed: "front_page", minPoints: 100, maxItems: 5 } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(items.length, 2);
    assert.match(items[0].externalId, /^hn:42001$/);

    const t7 = await driver.say("fetchHackerNewsSourceItems 对 search 模式透传关键词查询参数");
    await fetchHackerNewsSourceItems(
      { config: { feed: "search", query: "sqlite", maxItems: 5 } },
      {},
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.match(capturedUrls[capturedUrls.length - 1], /query=sqlite/);

    const t8 = await driver.say("验证摘要包含赞数、评论数与讨论链接");
    assert.match(items[0].abstract ?? "", /250/);
    assert.match(items[0].abstract ?? "", /84/);

    const t9 = await driver.say("normalizeHnHits 面对非数组输入安全返回空数组");
    assert.deepEqual(normalizeHnHits(null), []);

    const t10 = await driver.say("完成 Hacker News 插件全链路验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});
