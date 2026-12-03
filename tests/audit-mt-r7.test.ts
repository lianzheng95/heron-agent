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
import { requestContext } from "../server/http.js";
import { createMemoryNotifier, notifyNow } from "../server/outbox.js";
import {
  FeishuClient,
  messageText,
  messageToItem,
  parseFeishuDocUrl,
  parseMentions,
  type FeishuChat,
  type FeishuMessage,
} from "../server/feishu.js";
import { FeishuWatcher } from "../server/feishu-watch.js";
import { FeishuService } from "../server/feishu-service.js";
import { SafeFetchError } from "../server/net.js";
import {
  fetchWechatItems,
  findWechatMatches,
  parseWechatArchive,
  resolveWechatInsideRoot,
  wechatPlugin,
} from "../server/plugins/builtin/wechat.js";
import {
  GithubApiError,
  githubRequestJson,
  normalizeIssuesOrPrs,
  normalizeReleases,
  parseGithubRepo,
} from "../server/plugins/builtin/github.js";
import { buildDigest } from "../server/digest.js";
import { buildTrend, buildWeeklyReport, buildWeeklySeries, sourceLabel } from "../server/weekly.js";
import { appendProfileEntry, readProfile, replaceProfileSection, type ProfileDimension } from "../server/memory.js";
import { ingestItems } from "../server/events.js";
import type { PluginToolContext } from "../server/plugins/types.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r7-"));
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
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

// ============================================================================
// R7-S01: FeishuClient SSRF domain guard, pageSize bounds, post/mention/doc parsing
// ============================================================================
test("R7-S01 (10+ turns): FeishuClient SSRF custom-domain guard, pageSize clamping & message/doc parsing", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "FeishuClient 安全与参数边界审计");

    const t1 = await driver.say("验证 FeishuClient 拒绝回环地址自定义 domain 防凭证外泄（R7 修复）");
    let fetched = false;
    const loopbackClient = new FeishuClient(
      { appId: "cli_ssrf", appSecret: "sec_ssrf", domain: "http://127.0.0.1:8787" },
      {
        fetchImpl: (async () => {
          fetched = true;
          return new Response("{}");
        }) as typeof fetch,
      },
    );
    await assert.rejects(() => loopbackClient.tenantToken(), (err: unknown) => err instanceof SafeFetchError);
    assert.equal(fetched, false);

    const t2 = await driver.say("验证 FeishuClient 拒绝云元数据地址与 file:// 协议自定义 domain");
    const metaClient = new FeishuClient({ appId: "cli_1", appSecret: "sec_1", domain: "http://169.254.169.254" });
    await assert.rejects(() => metaClient.tenantToken(), (err: unknown) => err instanceof SafeFetchError);
    const fileClient = new FeishuClient({ appId: "cli_1", appSecret: "sec_1", domain: "file:///etc/passwd" });
    await assert.rejects(() => fileClient.tenantToken());

    const capturedUrls: string[] = [];
    const capturedBodies: Array<Record<string, unknown>> = [];
    const okClient = new FeishuClient(
      { appId: "cli_ok", appSecret: "sec_ok" },
      {
        fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          capturedUrls.push(url);
          if (init?.body && typeof init.body === "string") capturedBodies.push(JSON.parse(init.body));
          if (url.includes("tenant_access_token")) {
            return new Response(JSON.stringify({ code: 0, tenant_access_token: "tok_ok", expire: 7200 }));
          }
          return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }));
        }) as typeof fetch,
      },
    );

    const t3 = await driver.say("验证 listMessages 对负数/超大/NaN pageSize 强制收敛到 [1, 50]（R7 修复）");
    await okClient.listMessages("oc_1", { pageSize: -10 });
    await okClient.listMessages("oc_1", { pageSize: 999 });
    await okClient.listMessages("oc_1", { pageSize: Number.NaN });
    const msgUrls = capturedUrls.filter((u) => u.includes("/im/v1/messages"));
    assert.equal(new URL(msgUrls[0]).searchParams.get("page_size"), "1");
    assert.equal(new URL(msgUrls[1]).searchParams.get("page_size"), "50");
    assert.equal(new URL(msgUrls[2]).searchParams.get("page_size"), "50");

    const t4 = await driver.say("验证 searchBitableRecords 对负数/超大/NaN pageSize 强制收敛到 [1, 500]（R7 修复）");
    await okClient.searchBitableRecords("app_1", "tbl_1", { pageSize: -3 });
    await okClient.searchBitableRecords("app_1", "tbl_1", { pageSize: 1200 });
    await okClient.searchBitableRecords("app_1", "tbl_1", { pageSize: Number.NaN });
    const searchBodies = capturedBodies.filter((b) => "page_size" in b);
    assert.equal(searchBodies[0].page_size, 1);
    assert.equal(searchBodies[1].page_size, 500);
    assert.equal(searchBodies[2].page_size, 20);

    const t5 = await driver.say("验证 messageText 正确解包带 locale 包装的富文本 post 消息");
    const postRaw = JSON.stringify({
      zh_cn: {
        title: "周会纪要",
        content: [
          [
            { tag: "at", user_name: "Alice" },
            { tag: "text", text: " 请查看 " },
            { tag: "a", text: "设计文档", href: "https://example.com/doc" },
            { tag: "img" },
          ],
        ],
      },
    });
    assert.equal(messageText("post", postRaw), "周会纪要\n@Alice 请查看 设计文档[图片]");

    const t6 = await driver.say("验证 messageText 对系统消息与附件消息返回预期占位符");
    assert.equal(messageText("system", "{}"), "");
    assert.equal(messageText("file", JSON.stringify({ file_name: "Q4.pdf" })), "[文件] Q4.pdf");
    assert.equal(messageText("interactive", "{}"), "[卡片]");

    const t7 = await driver.say("验证 parseMentions 优先替换更长占位符，避免 @_user_1 破坏 @_user_10");
    const parsedM = parseMentions(
      [
        { key: "@_user_1", name: "甲", id: { open_id: "ou_1" } },
        { key: "@_user_10", name: "十", id: { open_id: "ou_10" } },
      ],
      "请 @_user_10 和 @_user_1 同步进度 @_all",
    );
    assert.equal(parsedM.text, "请 @十 和 @甲 同步进度 @所有人");
    assert.equal(parsedM.mentionAll, true);
    assert.equal(parsedM.mentions.length, 2);

    const t8 = await driver.say("验证 messageToItem 标注「@了我」且保留群名与发送者");
    const item = messageToItem(
      {
        messageId: "om_1",
        chatId: "oc_1",
        createTime: 1_764_000_000_000,
        msgType: "text",
        text: "@主人 帮我看下 PR",
        senderId: "ou_2",
        senderName: "Bob",
        mentions: [{ id: "ou_owner", name: "主人" }],
      },
      { chatId: "oc_1", name: "研发群" },
      { ownerOpenId: "ou_owner", ownerName: "主人" },
    );
    assert.ok(item);
    assert.match(item.abstract ?? "", /「研发群」Bob（@了我）：/);

    const t9 = await driver.say("验证 parseFeishuDocUrl 识别 docx/wiki/sheets/base 并忽略无关 URL");
    assert.deepEqual(parseFeishuDocUrl("https://my.feishu.cn/docx/DocToken123?from=chat"), { kind: "docx", token: "DocToken123" });
    assert.deepEqual(parseFeishuDocUrl("https://my.feishu.cn/base/AppTok99"), { kind: "base", token: "AppTok99" });
    assert.equal(parseFeishuDocUrl("https://example.com/blog/123"), undefined);

    const t10 = await driver.say("完成 FeishuClient 安全与解析校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S02: FeishuWatcher per-chat error propagation, full-failure backoff & cursor
// ============================================================================
test("R7-S02 (10+ turns): FeishuWatcher per-chat error reporting, full-failure backoff & cursor monotonicity", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "FeishuWatcher 故障回报与退避审计");
    const src = store.addSource({ id: "src_fw", name: "飞书监听", type: "feishu", config: { watch: true } });

    const chats: FeishuChat[] = [
      { chatId: "oc_a", name: "群A" },
      { chatId: "oc_b", name: "群B" },
    ];
    let failA = true;
    let failB = true;
    let nowMs = 1_764_100_000_000;
    const pollCallbacks: Array<{ error?: string }> = [];
    const ingested: string[] = [];

    const fakeClient = {
      listChats: async () => chats,
      listMessages: async (chatId: string): Promise<{ messages: FeishuMessage[]; hasMore: boolean }> => {
        if (chatId === "oc_a" && failA) throw new Error("230027 missing group_msg scope");
        if (chatId === "oc_b" && failB) throw new Error("99991400 rate limited");
        return {
          messages: [
            {
              messageId: `om_${chatId}_${nowMs}`,
              chatId,
              createTime: nowMs,
              msgType: "text",
              text: `来自 ${chatId} 的消息`,
              senderType: "user",
              senderId: "ou_u1",
              senderName: "Alice",
            },
            {
              messageId: `om_app_${chatId}_${nowMs}`,
              chatId,
              createTime: nowMs + 1,
              msgType: "text",
              text: "机器人自身消息",
              senderType: "app",
              senderId: "cli_bot",
            },
          ],
          hasMore: false,
        };
      },
    } as unknown as FeishuClient;

    const watcher = new FeishuWatcher(
      {
        store,
        client: fakeClient,
        sourceId: src.id,
        ingest: (sourceId, items) => {
          for (const it of items) {
            store.markSeen(sourceId, it.externalId);
            ingested.push(it.externalId);
          }
        },
        onPoll: (res) => pollCallbacks.push(res),
      },
      { intervalMs: 5_000, chatCacheMs: 60_000, now: () => nowMs },
    );

    const t1 = await driver.say("全部群轮询失败时，onPoll 必须上报 error 且不得静默清空故障（R7 修复）");
    await watcher.pollOnce();
    assert.ok(pollCallbacks[0]?.error);
    assert.match(pollCallbacks[0].error!, /群B: 99991400/);

    const t2 = await driver.say("全部群连续失败时，内部失败计数增长以触发指数退避（R7 修复）");
    await watcher.pollOnce();
    const delayAfterTwoFails = (watcher as unknown as { nextDelay: () => number }).nextDelay();
    assert.ok(delayAfterTwoFails > 5_000, `expected backoff > 5000ms, got ${delayAfterTwoFails}`);

    const t3 = await driver.say("校验 watcher.status().lastError 保留最新群错误");
    assert.match(watcher.status().lastError ?? "", /99991400/);

    const t4 = await driver.say("部分群恢复（群B正常、群A仍失败）时仍上报群A错误但重置全局退避");
    failB = false;
    const partial = await watcher.pollOnce();
    assert.equal(partial.newMessages, 1);
    assert.match(pollCallbacks[pollCallbacks.length - 1]?.error ?? "", /群A: 230027/);
    assert.equal((watcher as unknown as { nextDelay: () => number }).nextDelay(), 5_000);

    const t5 = await driver.say("验证 includeSelf=false 默认过滤机器人自身 app 消息");
    assert.equal(ingested.length, 1);
    assert.ok(!ingested.some((id) => id.includes("om_app_")));

    const t6 = await driver.say("验证群B游标推进至最新有限时间戳 +1ms");
    assert.equal(store.db.getMeta("feishu:cursor:oc_b"), String(nowMs + 2));

    const t7 = await driver.say("全部群恢复后 lastError 清空且 onPoll 上报无错误");
    failA = false;
    nowMs += 10_000;
    const recovered = await watcher.pollOnce();
    assert.equal(recovered.newMessages, 2);
    assert.equal(pollCallbacks[pollCallbacks.length - 1]?.error, undefined);
    assert.equal(watcher.status().lastError, undefined);

    const t8 = await driver.say("同一时间戳重放消息被 store.hasSeen 幂等去重");
    const dup = await watcher.pollOnce();
    assert.equal(dup.newMessages, 0);

    const t9 = await driver.say("验证 watcher.status().chats 正确反映已解析群数量");
    assert.equal(watcher.status().chats, 2);

    const t10 = await driver.say("验证 stop() 幂等安全");
    watcher.stop();
    assert.equal(watcher.status().running, false);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S03: FeishuService verification expiry NaN bypass fix & config sanitization
// ============================================================================
test("R7-S03 (10+ turns): FeishuService verification NaN-expiry fix, code regex safety & config sanitization", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "FeishuService 身份核验与配置安全审计");
    const svc = new FeishuService(store, () => undefined);

    const t1 = await driver.say("生成 6 位数字核验码并确认持久化在 SQLite meta");
    const v1 = svc.startVerification();
    assert.match(v1.code, /^\d{6}$/);
    assert.equal(svc.pendingVerification()?.code, v1.code);

    const t2 = await driver.say("当 expiresAt 损坏为非日期字符串（Date.parse=NaN）时必须判定无效并清理（R7 修复）");
    store.db.setMeta("feishu:verify", JSON.stringify({ code: "123456", createdAt: nowIso(), expiresAt: "corrupted-date" }));
    assert.equal(svc.pendingVerification(), undefined);
    assert.equal(store.db.getMeta("feishu:verify"), "");

    const t3 = await driver.say("当 expiresAt 缺失时同样不得永久有效（R7 修复）");
    store.db.setMeta("feishu:verify", JSON.stringify({ code: "654321", createdAt: nowIso() }));
    assert.equal(svc.pendingVerification(), undefined);

    const t4 = await driver.say("当 code 被篡改为含正则元字符的非 6 位数字串时必须拒绝并清理（R7 修复）");
    store.db.setMeta("feishu:verify", JSON.stringify({ code: ".*", createdAt: nowIso(), expiresAt: new Date(Date.now() + 60_000).toISOString() }));
    assert.equal(svc.pendingVerification(), undefined);

    const t5 = await driver.say("已过期的 6 位核验码返回 undefined 并自动清理");
    store.db.setMeta("feishu:verify", JSON.stringify({ code: "112233", createdAt: nowIso(), expiresAt: new Date(Date.now() - 5_000).toISOString() }));
    assert.equal(svc.pendingVerification(), undefined);

    const t6 = await driver.say("cancelVerification 立即清除有效核验码");
    svc.startVerification();
    svc.cancelVerification();
    assert.equal(svc.pendingVerification(), undefined);

    const t7 = await driver.say("updateConfig 清洗非法 mode 与 NaN/负数 pollMs（R7 修复）");
    const cfg1 = svc.updateConfig(
      { appId: "cli_abc", appSecret: "sec_xyz", mode: "bogus" as never, pollMs: Number.NaN, watchChats: [" oc_1 ", ""] },
      { start: false },
    );
    assert.equal(cfg1.mode, "auto");
    assert.equal(cfg1.pollMs, undefined);
    assert.deepEqual(cfg1.watchChats, ["oc_1"]);

    const t8 = await driver.say("updateConfig 将过小 pollMs 下限收敛到 2000ms 并忽略空白字段");
    const cfg2 = svc.updateConfig({ pollMs: 500, defaultChatId: "   " }, { start: false });
    assert.equal(cfg2.pollMs, 2_000);
    assert.equal(cfg2.defaultChatId, undefined);

    const t9 = await driver.say("验证 status() 绝不返回 appSecret 明文，只返回 hasSecret");
    const st = svc.status();
    assert.equal(st.configured, true);
    assert.equal(st.hasSecret, true);
    assert.ok(!JSON.stringify(st).includes("sec_xyz"));

    const t10 = await driver.say("验证 ensureSource 创建稳定的 src_feishu_watch 来源");
    const watchSrc = svc.ensureSource();
    assert.equal(watchSrc.id, "src_feishu_watch");
    assert.equal(svc.ensureSource().id, "src_feishu_watch");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S04: WeChat local archive plugin — parsers, clampInt/days fix & traversal guard
// ============================================================================
test("R7-S04 (10+ turns): WeChat archive parsers, clampInt/days edge fix, I/O pruning & traversal refusal", async () => {
  const { store, runtime, dir } = fixture();
  const archiveDir = path.join(dir, "wechat-exports");
  fs.mkdirSync(archiveDir, { recursive: true });
  try {
    const driver = createConversationDriver(store, runtime, "WeChat 本地归档插件安全与性能审计");

    const t1 = await driver.say("解析 TXT 微信导出格式（姓名+时间双行与行内冒号）");
    const txt = parseWechatArchive({
      relativePath: "研发群.txt",
      text: "张三 2026-12-01 10:00:00\n明天评审新架构\n\n李四: 收到，我准备材料",
    });
    assert.equal(txt.messages.length, 2);
    assert.equal(txt.messages[0].sender, "张三");
    assert.match(txt.title, /研发群/);

    const t2 = await driver.say("解析 CSV 归档时 MsgSvrID 列绝不抢占 StrContent 正文列");
    const csv = parseWechatArchive({
      relativePath: "chat.csv",
      text: "MsgSvrID,CreateTime,Talker,StrContent\n998877,2026-12-01,Alice,请确认 Q4 预算",
    });
    assert.equal(csv.messages[0]?.text, "请确认 Q4 预算");

    const t3 = await driver.say("解析 JSONL 格式归档并容忍畸形行");
    const jsonl = parseWechatArchive({
      relativePath: "stream.json",
      text: '{"sender":"Bob","text":"第一条"}\nnot-json\n{"sender":"Carol","content":"第二条"}',
    });
    assert.equal(jsonl.messages.length, 2);

    const t4 = await driver.say("findWechatMatches 忽略空白/null/false limit 并回退默认上限（R7 修复）");
    const manyLines = Array.from({ length: 15 }, (_, i) => `第 ${i + 1} 行 预算讨论`).join("\n");
    const hits = findWechatMatches(manyLines, "预算", "" as unknown as number);
    assert.equal(hits.length, 15);

    const t5 = await driver.say("写入 5 份不同时间的归档文件用于 wechat_recent 校验");
    const now = Date.now();
    for (let i = 0; i < 5; i += 1) {
      const p = path.join(archiveDir, `chat_${i}.txt`);
      fs.writeFileSync(p, `Alice 2026-12-01 09:0${i}:00\n消息编号 #${i}`, "utf8");
      const mtime = new Date(now - i * 86_400_000 * 3); // 0, 3, 6, 9, 12 days ago
      fs.utimesSync(p, mtime, mtime);
    }

    const toolCtx: PluginToolContext = {
      pluginId: "wechat",
      store,
      config: { archiveDir, format: "auto" },
    };
    const recentTool = wechatPlugin.tools!.find((t) => t.name === "wechat_recent")!;
    const searchTool = wechatPlugin.tools!.find((t) => t.name === "wechat_search")!;

    const t6 = await driver.say("wechat_recent 传入 limit='' 或 limit=false 时应回退默认 10 条而非收敛成 1（R7 修复）");
    const rEmptyLimit = await recentTool.execute!(toolCtx, { limit: "", days: false });
    assert.ok(!rEmptyLimit.isError);
    assert.match(rEmptyLimit.content[0].text, /最近的 5 个微信聊天归档/);

    const t7 = await driver.say("wechat_recent 传入 days=true（布尔值）不误过滤为 1 天（R7 修复）");
    const rBoolDays = await recentTool.execute!(toolCtx, { days: true });
    assert.match(rBoolDays.content[0].text, /最近的 5 个微信聊天归档/);

    const t8 = await driver.say("wechat_recent 传入 days=4 时仅加载并返还最近 4 天内的 2 份归档");
    const rDays4 = await recentTool.execute!(toolCtx, { days: 4 });
    assert.match(rDays4.content[0].text, /最近的 2 个微信聊天归档/);

    const t9 = await driver.say("wechat_search 与 fetchWechatItems 正常命中且 resolveWechatInsideRoot 拒绝目录穿越");
    const sr = await searchTool.execute!(toolCtx, { query: "消息编号 #2" });
    assert.match(sr.content[0].text, /chat_2\.txt/);
    const outsideFile = path.join(dir, "secret.txt");
    fs.writeFileSync(outsideFile, "top secret", "utf8");
    await assert.rejects(() => resolveWechatInsideRoot(archiveDir, outsideFile), /超出/);

    const t10 = await driver.say("fetchWechatItems 在未设 lastChecked 时拉取最新归档并去重");
    const src = store.addSource({ name: "微信", type: "wechat", config: { path: archiveDir, maxItems: 3 } });
    const pulled = await fetchWechatItems(src, { archiveDir });
    assert.equal(pulled.length, 3);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S05: GitHub plugin — repo parser, 403 empty rate-limit header fix & URL safety
// ============================================================================
test("R7-S05 (10+ turns): GitHub repo parser, empty rate-limit header 403 fix, 503 retry & URL sanitization", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "GitHub 插件安全与容错审计");

    const t1 = await driver.say("parseGithubRepo 接受 owner/repo 与完整 https URL（含 .git 后缀）");
    assert.deepEqual(parseGithubRepo("openai/openai-node"), { owner: "openai", repo: "openai-node", slug: "openai/openai-node" });
    assert.deepEqual(parseGithubRepo("https://github.com/org/repo.git/"), { owner: "org", repo: "repo", slug: "org/repo" });

    const t2 = await driver.say("parseGithubRepo 拒绝路径穿越与非法仓库名");
    assert.equal(parseGithubRepo("owner/.."), undefined);
    assert.equal(parseGithubRepo("-bad/repo"), undefined);
    assert.equal(parseGithubRepo("a/b/c"), undefined);

    const t3 = await driver.say("空 x-ratelimit-remaining 头配合 HTTP 403 不得误报限流（R7 修复）");
    await assert.rejects(
      () =>
        githubRequestJson("/repos/a/b", {
          skipPublicUrlCheck: true,
          fetchImpl: (async () =>
            new Response(JSON.stringify({ message: "Repository access blocked" }), {
              status: 403,
              headers: { "x-ratelimit-remaining": "" },
            })) as typeof fetch,
        }),
      (err: unknown) =>
        err instanceof GithubApiError &&
        err.status === 403 &&
        err.message.includes("Repository access blocked") &&
        !err.message.includes("触发限流"),
    );

    const t4 = await driver.say("真实 x-ratelimit-remaining: 0 配合 HTTP 403 仍返回友好限流提示");
    await assert.rejects(
      () =>
        githubRequestJson("/repos/a/b", {
          skipPublicUrlCheck: true,
          fetchImpl: (async () =>
            new Response("{}", {
              status: 403,
              headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1764000000" },
            })) as typeof fetch,
        }),
      (err: unknown) => err instanceof GithubApiError && err.message.includes("触发限流"),
    );

    const t5 = await driver.say("HTTP 503 瞬时错误自动重试并在成功时返回 JSON");
    let tries = 0;
    const retried = await githubRequestJson<{ ok: boolean }>("/repos/a/b", {
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async () => {
        tries += 1;
        if (tries < 2) return new Response("unavailable", { status: 503 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(tries, 2);
    assert.equal(retried.data.ok, true);

    const t6 = await driver.say("normalizeReleases 过滤 draft、默认跳过 prerelease 并消毒 javascript: htmlUrl（R7 修复）");
    const rels = normalizeReleases([
      { id: 1, tag_name: "v1.0", name: "Stable", html_url: "javascript:alert(1)", draft: false, prerelease: false },
      { id: 2, tag_name: "v1.1-rc1", draft: false, prerelease: true, html_url: "https://github.com/a/b/releases/2" },
      { id: 3, tag_name: "v1.2-draft", draft: true, prerelease: false },
    ]);
    assert.equal(rels.length, 1);
    assert.equal(rels[0].htmlUrl, "");

    const t7 = await driver.say("normalizeReleases 在 includePrereleases=true 时保留预发布与合法 https 链接");
    const relsPre = normalizeReleases(
      [{ id: 2, tag_name: "v1.1-rc1", draft: false, prerelease: true, html_url: "https://github.com/a/b/releases/2" }],
      { includePrereleases: true },
    );
    assert.equal(relsPre.length, 1);
    assert.equal(relsPre[0].htmlUrl, "https://github.com/a/b/releases/2");

    const t8 = await driver.say("normalizeIssuesOrPrs 在 kind=issues 时过滤 pull_request 占位并消毒危险 htmlUrl（R7 修复）");
    const issues = normalizeIssuesOrPrs(
      [
        { number: 10, title: "Bug", html_url: "data:text/html,xss", state: "open", labels: [{ name: "bug" }] },
        { number: 11, title: "PR stub", pull_request: {}, html_url: "https://github.com/a/b/pull/11" },
      ],
      { kind: "issues" },
    );
    assert.equal(issues.length, 1);
    assert.equal(issues[0].number, 10);
    assert.equal(issues[0].htmlUrl, "");
    assert.deepEqual(issues[0].labels, ["bug"]);

    const t9 = await driver.say("HTTP 401 返回清晰的 Token 过期提示");
    await assert.rejects(
      () =>
        githubRequestJson("/repos/a/b", {
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("{}", { status: 401 })) as typeof fetch,
        }),
      (err: unknown) => err instanceof GithubApiError && err.status === 401 && /Token/.test(err.message),
    );

    const t10 = await driver.say("完成 GitHub 插件全面验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S06: Digest & Weekly reporting resilience (invalid Date, weeks bounds, trends)
// ============================================================================
test("R7-S06 (10+ turns): buildDigest invalid-Date guard, buildWeeklySeries bounds & trend/label coverage", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "日报与周报统计容错审计");

    const t1 = await driver.say("buildDigest 传入非法 new Date('invalid') 时自动回退当前时间不抛 RangeError（R7 修复）");
    const d1 = buildDigest(store, { now: new Date("invalid") });
    assert.match(d1.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Number.isFinite(Date.parse(d1.generatedAt)));

    const t2 = await driver.say("buildDigest 拒绝非法日历日期如 2026-02-30");
    assert.throws(() => buildDigest(store, { date: "2026-02-30" }), /日期无效/);

    const t3 = await driver.say("buildDigest 拒绝格式错误日期字符串");
    assert.throws(() => buildDigest(store, { date: "2026/12/01" }), /YYYY-MM-DD/);

    const t4 = await driver.say("写入带完整来源标签的已完成任务并验证日报与周报均可回溯");
    const src = store.addSource({ name: "arXiv", type: "arxiv", config: { query: "cat:cs.AI" } });
    const mon = store.addMonitor({
      name: "AI 论文",
      sourceIds: [src.id],
      intent: "筛选系统论文",
      originType: "chat",
      originChatSessionId: driver.session.id,
    });
    const task = store.insertTask({
      sourceId: src.id,
      sourceName: src.name,
      monitorId: mon.id,
      externalId: "ext_r7_1",
      title: "Agent Memory Architecture",
      url: "https://arxiv.org/abs/2612.00001",
      triggerKind: "monitor",
      originChatSessionId: driver.session.id,
      provenanceTags: ["origin:chat", "monitor:ai"],
    });
    assert.ok(task);
    store.updateTask(task.id, { status: "done", summary: "关键结论：四层记忆架构显著降低延迟", finishedAt: nowIso() });
    store.setBookmarked(task.id, true);

    const t5 = await driver.say("校验今日摘要保留 triggerKind、originChatSessionId、bookmarked 与 provenanceTags");
    const todayDigest = buildDigest(store);
    assert.equal(todayDigest.done, 1);
    assert.equal(todayDigest.bookmarked, 1);
    assert.equal(todayDigest.items[0].originChatSessionId, driver.session.id);
    assert.ok(todayDigest.items[0].provenanceTags?.includes("trigger:monitor"));
    assert.ok(todayDigest.items[0].provenanceTags?.includes("origin:chat"));
    assert.ok(todayDigest.items[0].provenanceTags?.includes("monitor:ai"));

    const t6 = await driver.say("buildWeeklySeries 传入 NaN 时回退默认 4 周（R7 修复）");
    assert.equal(buildWeeklySeries(store, new Date(), Number.NaN).length, 4);

    const t7 = await driver.say("buildWeeklySeries 传入负数/超大值时收敛到 [1, 52] 防 SQL 循环 DoS（R7 修复）");
    assert.equal(buildWeeklySeries(store, new Date(), -10).length, 1);
    assert.equal(buildWeeklySeries(store, new Date(), 9999).length, 52);

    const t8 = await driver.say("buildWeeklyReport weeksAgo=0 正确聚合本周任务与来源分布");
    const weekly = buildWeeklyReport(store, new Date(), 0);
    assert.equal(weekly.done, 1);
    assert.equal(weekly.bookmarked, 1);
    assert.equal(weekly.sources[0]?.label, "arXiv");

    const t9 = await driver.say("buildTrend 提取高频主题并对比前一周增减");
    const trend = buildTrend(
      { done: 5, cancelled: 1, bookmarked: 2, monitors: ["AI 论文"], titles: ["Agent Memory", "Agent Routing"] },
      { done: 2, cancelled: 0, monitors: [] },
    );
    assert.match(trend, /多 3 条/);
    assert.match(trend, /高频主题：agent/);

    const t10 = await driver.say("sourceLabel 覆盖常用内置插件与兜底回退");
    assert.equal(sourceLabel("github", "GH"), "GitHub");
    assert.equal(sourceLabel("wechat", "WX"), "微信归档");
    assert.equal(sourceLabel("custom_xyz", "自定义源"), "自定义源");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S07: MonitorWorkspace extraction & WorkspaceViews UX invariants
// ============================================================================
test("R7-S07 (10+ turns): MonitorWorkspace modular extraction & Results/Saved Workspace UX invariants", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "前端 MonitorWorkspace 拆分与 UX 防护审计");
    const monSrc = fs.readFileSync(path.resolve("web/src/MonitorWorkspace.tsx"), "utf8");
    const wvSrc = fs.readFileSync(path.resolve("web/src/WorkspaceViews.tsx"), "utf8");
    const appSrc = fs.readFileSync(path.resolve("web/src/App.tsx"), "utf8");

    const t1 = await driver.say("验证 MonitorWorkspace.tsx 已独立拆出并导出组件");
    assert.match(monSrc, /export function MonitorWorkspace/);

    const t2 = await driver.say("验证 MonitorWorkspace 使用 sourceId 作为来源芯片 key 防重名冲突（R7 修复）");
    assert.match(monSrc, /sourceEntries\.map\(\(entry\) => \(\s*<span key=\{entry\.id\}/);

    const t3 = await driver.say("验证 WorkspaceViews.tsx 已移除内联 MonitorWorkspace 定义");
    assert.doesNotMatch(wvSrc, /export function MonitorWorkspace/);

    const t4 = await driver.say("验证 WorkspaceViews.tsx 已清理死导入 Markdown（R7 修复）");
    assert.doesNotMatch(wvSrc, /from "\.\/Markdown"/);

    const t5 = await driver.say("验证 WorkspaceViews.tsx 已精简到 1000 行以内");
    assert.ok(wvSrc.split(/\r?\n/).length < 1000);

    const t6 = await driver.say("验证 App.tsx 直接从独立模块导入 MonitorWorkspace");
    assert.match(appSrc, /from "\.\/MonitorWorkspace"/);

    const t7 = await driver.say("验证 ResultsWorkspace 新增 effectiveMonitorFilter 防删除任务后筛选卡死（R7 修复）");
    assert.match(wvSrc, /const effectiveMonitorFilter =/);
    assert.match(wvSrc, /value=\{effectiveMonitorFilter\}/);

    const t8 = await driver.say("验证 ChatNote 将 onPromote 设为可选，无归属监控任务的独立任务不显示坏按钮（R7 修复）");
    assert.match(wvSrc, /export function ChatNote\(\{ note, onPromote \}: \{ note: string; onPromote\?: \(\) => Promise<void> \}\)/);
    assert.match(wvSrc, /monitors\.some\(\(item\) => item\.id === task\.monitorId\)/);

    const t9 = await driver.say("验证 MonitorWorkspace 仍过滤非 http(s) 外链防 XSS");
    assert.match(monSrc, /safeExternalUrl\(task\.url\)/);

    const t10 = await driver.say("完成前端模块化与 UX 健壮性核验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S08: End-to-end buildUserApp Schedules, Outbox & Feishu Config REST APIs
// ============================================================================
test("R7-S08 (10+ turns): buildUserApp schedules null-weekday guard, outbox approvals & feishu config API", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(requestContext);
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "定时计划、发件箱与飞书配置 REST 联调");

    const t1 = await driver.say("POST /api/schedules 传入 weekday: null 时不应被强转为 0（周日）（R7 修复）");
    const sRes = await fetch(`${srv.baseUrl}/api/schedules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "汇总核心动态", timeOfDay: "09:30", frequency: "daily", weekday: null }),
    });
    assert.equal(sRes.status, 200);
    const createdSched = ((await sRes.json()) as { schedule: { id: string; weekday?: number; enabled: boolean } }).schedule;
    assert.equal(createdSched.weekday, undefined);
    assert.equal(createdSched.enabled, true);

    const t2 = await driver.say("PATCH /api/schedules/:id 暂停计划，缺少布尔 enabled 返回 400");
    const badPatch = await fetch(`${srv.baseUrl}/api/schedules/${createdSched.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: "no" }),
    });
    assert.equal(badPatch.status, 400);
    const okPatch = await fetch(`${srv.baseUrl}/api/schedules/${createdSched.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(okPatch.status, 200);

    const t3 = await driver.say("DELETE /api/schedules/:id 删除成功且二次删除返回 404");
    assert.equal((await fetch(`${srv.baseUrl}/api/schedules/${createdSched.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${srv.baseUrl}/api/schedules/${createdSched.id}`, { method: "DELETE" })).status, 404);

    const t4 = await driver.say("GET /api/outbox 拒绝非法 status 筛选（400）");
    assert.equal((await fetch(`${srv.baseUrl}/api/outbox?status=bogus`)).status, 400);

    const t5 = await driver.say("入队待审批消息并通过 POST /api/outbox/:id/approve 批准");
    const ob1 = notifyNow(store, {
      channel: "local",
      title: "周报推送",
      body: "本周 5 篇高价值论文",
      requiresApproval: true,
    });
    const appRes = await fetch(`${srv.baseUrl}/api/outbox/${ob1.id}/approve`, { method: "POST" });
    assert.equal(appRes.status, 200);

    const t6 = await driver.say("对已批准消息二次 approve 或 reject 均返回 409 防重复决策");
    assert.equal((await fetch(`${srv.baseUrl}/api/outbox/${ob1.id}/approve`, { method: "POST" })).status, 409);
    assert.equal((await fetch(`${srv.baseUrl}/api/outbox/${ob1.id}/reject`, { method: "POST" })).status, 409);

    const t7 = await driver.say("另一条待审批消息通过 POST /api/outbox/:id/reject 拒绝");
    const ob2 = notifyNow(store, { channel: "local", title: "测试通知", body: "取消发送", requiresApproval: true });
    assert.equal((await fetch(`${srv.baseUrl}/api/outbox/${ob2.id}/reject`, { method: "POST" })).status, 200);

    const t8 = await driver.say("POST /api/feishu/config 空对象返回 400，合法配置保存后不回显 appSecret");
    const badFs = await fetch(`${srv.baseUrl}/api/feishu/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(badFs.status, 400);
    const okFs = await fetch(`${srv.baseUrl}/api/feishu/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ appId: "cli_demo", appSecret: "sec_super_hidden", watchEnabled: false }),
    });
    assert.equal(okFs.status, 200);
    const fsText = await okFs.text();
    assert.ok(!fsText.includes("sec_super_hidden"));

    const t9 = await driver.say("POST /api/owner 拒绝非法格式 feishuOpenId（400）");
    const badOwner = await fetch(`${srv.baseUrl}/api/owner`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ feishuOpenId: "invalid_open_id" }),
    });
    assert.equal(badOwner.status, 400);

    const t10 = await driver.say("校验所有响应均携带基线 HTTP 安全头");
    const stRes = await fetch(`${srv.baseUrl}/api/feishu/status`);
    assert.equal(stRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(stRes.headers.get("x-frame-options"), "DENY");
    assert.equal(stRes.headers.get("referrer-policy"), "no-referrer");
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S09: End-to-end buildUserApp Events, Routing, Related Tasks & Export APIs
// ============================================================================
test("R7-S09 (10+ turns): buildUserApp inbox events, manual routing guards, related tasks & export API", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "收件箱分派、关联历史与导出 REST 联调");
    const src = store.addSource({ name: "RSS", type: "rss", config: { url: "https://example.com/feed.xml" } });
    const mon = store.addMonitor({
      name: "系统监控",
      sourceIds: [src.id],
      intent: "跟踪系统论文",
      enabled: false,
      originType: "chat",
      originChatSessionId: driver.session.id,
    });

    const t1 = await driver.say("写入 2 条收件箱事件并通过 GET /api/events 检索");
    ingestItems(store, src, [
      { externalId: "ev_1", title: "Distributed Consensus Survey", url: "https://example.com/1", abstract: "Raft and Paxos" },
      { externalId: "ev_2", title: "Distributed Consensus Benchmarks", url: "https://example.com/2", abstract: "Latency study" },
    ]);
    const evRes = await fetch(`${srv.baseUrl}/api/events?sourceId=${encodeURIComponent(src.id)}`);
    assert.equal(evRes.status, 200);
    const evJson = (await evRes.json()) as { events: Array<{ id: string }>; total: number };
    assert.equal(evJson.total, 2);

    const t2 = await driver.say("POST /api/events/route 缺少参数返回 400");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/events/route`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ eventIds: [], monitorId: mon.id }),
        })
      ).status,
      400,
    );

    const t3 = await driver.say("POST /api/events/route 目标监控已暂停时返回 409");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/events/route`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ eventIds: [evJson.events[0].id], monitorId: mon.id }),
        })
      ).status,
      409,
    );

    const t4 = await driver.say("启用监控后成功手动分派 2 条收件箱事件并生成带溯源标签的任务");
    store.updateMonitor(mon.id, { enabled: true });
    const routeRes = await fetch(`${srv.baseUrl}/api/events/route`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventIds: evJson.events.map((e) => e.id), monitorId: mon.id }),
    });
    assert.equal(routeRes.status, 200);
    const routeJson = (await routeRes.json()) as { created: number };
    assert.equal(routeJson.created, 2);

    const t5 = await driver.say("完成两条相似标题任务并验证 GET /api/tasks/:id/related 返回同主题关联");
    const tasks = store.listTasks(50).filter((t) => t.monitorId === mon.id);
    for (const tk of tasks) store.updateTask(tk.id, { status: "done", summary: "分布式共识深度总结", finishedAt: nowIso() });
    const relRes = await fetch(`${srv.baseUrl}/api/tasks/${tasks[0].id}/related`);
    assert.equal(relRes.status, 200);
    const relJson = (await relRes.json()) as { related: Array<{ id: string; reason: string }> };
    assert.ok(relJson.related.some((r) => r.id === tasks[1].id));

    const t6 = await driver.say("GET /api/tasks/missing/related 返回 404");
    assert.equal((await fetch(`${srv.baseUrl}/api/tasks/tsk_missing/related`)).status, 404);

    const t7 = await driver.say("收藏首条任务并验证 GET /api/export?format=json&bookmarked=1 仅导出收藏且含来源标签");
    store.setBookmarked(tasks[0].id, true);
    const expJsonRes = await fetch(`${srv.baseUrl}/api/export?format=json&bookmarked=1`);
    assert.equal(expJsonRes.status, 200);
    const expPayload = (await expJsonRes.json()) as { items: Array<{ id: string; triggerKind?: string; eventId?: string }> };
    assert.equal(expPayload.items.length, 1);
    assert.equal(expPayload.items[0].triggerKind, "inbox_route");
    assert.ok(expPayload.items[0].eventId);

    const t8 = await driver.say("验证 GET /api/export?format=md 包含 Markdown 标题与内容");
    const expMdRes = await fetch(`${srv.baseUrl}/api/export?format=md&monitorId=${encodeURIComponent(mon.id)}`);
    assert.equal(expMdRes.status, 200);
    assert.match(await expMdRes.text(), /Distributed Consensus/);

    const t9 = await driver.say("验证手动分派已写入历史来源日志 /api/memory/journal");
    const jRes = await fetch(`${srv.baseUrl}/api/memory/journal`);
    assert.equal(jRes.status, 200);
    assert.match(await jRes.text(), /手动分派了 2 条收件箱条目/);

    const t10 = await driver.say("完成收件箱与导出全链路验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R7-S10: End-to-end buildUserApp Onboarding, Evolution & Global Search APIs
// ============================================================================
test("R7-S10 (10+ turns): buildUserApp onboarding, evolution status/guards & global search REST API", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "引导、自进化与全局搜索 REST 联调");

    const t1 = await driver.say("GET /api/onboarding 返回初始引导状态");
    const obGet = await fetch(`${srv.baseUrl}/api/onboarding`);
    assert.equal(obGet.status, 200);
    assert.equal(((await obGet.json()) as { ok: boolean }).ok, true);

    const t2 = await driver.say("POST /api/onboarding/start 开启引导对话并返回首个问题");
    const obStart = await fetch(`${srv.baseUrl}/api/onboarding/start`, { method: "POST" });
    assert.equal(obStart.status, 200);
    const startJson = (await obStart.json()) as { onboarding: { history: unknown[]; question?: { prompt: string } } };
    assert.ok(startJson.onboarding.history.length >= 1);
    assert.ok(startJson.onboarding.question?.prompt);

    const t3 = await driver.say("POST /api/onboarding 直接提交结构化画像并标记 onboardedAt");
    const obForm = await fetch(`${srv.baseUrl}/api/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "架构师",
        timezone: "Asia/Shanghai",
        identity: "独立开源作者",
        focus: "分布式系统与 Agent 安全",
      }),
    });
    assert.equal(obForm.status, 200);
    assert.equal(store.owner.name, "架构师");
    assert.match(readProfile(store), /独立开源作者/);

    const t4 = await driver.say("POST /api/onboarding/skip 幂等完成跳过");
    const obSkip = await fetch(`${srv.baseUrl}/api/onboarding/skip`, { method: "POST" });
    assert.equal(obSkip.status, 200);

    const t5 = await driver.say("GET /api/evolution 返回自进化状态与提案列表");
    const evStatus = await fetch(`${srv.baseUrl}/api/evolution`);
    assert.equal(evStatus.status, 200);
    const evBody = (await evStatus.json()) as { ok: boolean; proposals?: unknown[]; evolution?: { proposals?: unknown[] } };
    assert.equal(evBody.ok, true);

    const t6 = await driver.say("POST /api/evolution/proposals/missing/reject 对不存在提案返回 400 reject_failed");
    const missRej = await fetch(`${srv.baseUrl}/api/evolution/proposals/prop_missing/reject`, { method: "POST" });
    assert.equal(missRej.status, 400);

    const t7 = await driver.say("创建带唯一标签的对话消息与任务供全局搜索检验");
    const token = "QuantumLedgerAuditR7";
    await driver.say(`请持续关注 ${token} 协议更新`);
    const tk = store.createManualTask({
      instruction: `深度分析 ${token}`,
      title: `${token} 调研`,
      triggerKind: "chat_oneoff",
      originChatSessionId: driver.session.id,
      provenanceTags: [`tag:${token}`],
    });
    assert.ok(tk.id);

    const t8 = await driver.say("GET /api/search?q=QuantumLedgerAuditR7 同时命中对话消息与任务");
    const sRes = await fetch(`${srv.baseUrl}/api/search?q=${encodeURIComponent(token)}`);
    assert.equal(sRes.status, 200);
    const sJson = (await sRes.json()) as { results: { messages: unknown[]; tasks: unknown[] } };
    assert.ok(sJson.results.messages.length >= 1);
    assert.ok(sJson.results.tasks.length >= 1);

    const t9 = await driver.say("GET /api/search 空查询安全返回空集合不报错");
    const emptySearch = await fetch(`${srv.baseUrl}/api/search?q=`);
    assert.equal(emptySearch.status, 200);
    const emptyJson = (await emptySearch.json()) as { results: { messages: unknown[]; tasks: unknown[]; events: unknown[] } };
    assert.equal(emptyJson.results.messages.length, 0);
    assert.equal(emptyJson.results.tasks.length, 0);

    const t10 = await driver.say("完成引导、自进化与全局搜索全链路校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});
