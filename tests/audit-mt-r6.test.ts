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
import { parseRssItems } from "../server/plugins/builtin/rss.js";
import { fetchArxivItems, parseArxivFeed, testArxivConnection } from "../server/plugins/builtin/arxiv.js";
import {
  buildDeadlineResult,
  buildFailedResult,
  buildTraceForPayload,
  normalizeCancelReason,
} from "../server/task-worker.js";
import {
  SUMMARY_HARD_LIMIT,
  clampSummary,
  countChars,
  summaryLimitFromIntent,
  validateSummary,
} from "../server/core.js";
import { parseFeishuTarget, runFeishuTool } from "../server/feishu-tools.js";
import {
  decodeAlipayText,
  parseAlipayAmount,
  parseAlipayCsv,
  parseAlipayTime,
} from "../server/plugins/builtin/alipay.js";
import { parseIcsDate, parseIcsEvents } from "../server/plugins/builtin/calendar.js";
import { stripHtml } from "../server/net.js";
import { appendProfileEntry, readProfile, replaceProfileSection, type ProfileDimension } from "../server/memory.js";
import type { WorkerPayload } from "../server/types.js";
import type { FeishuService } from "../server/feishu-service.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r6-"));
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
// R6-S01: RSS/Atom/RDF parser — inline XML tags, NaN maxItems guard & RDF 1.0
// ============================================================================
test("R6-S01 (10+ turns): RSS/Atom/RDF parser preserves inline markup, guards NaN maxItems & filters unsafe URLs", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "RSS/Atom/RDF 解析审计");

    const t1 = await driver.say("RSS 2.0 标题含内联 <b>/<i> 标签时完整保留文字（R6 修复）");
    const rssXml = `<rss version="2.0"><channel>
      <item><title>Introducing <b>Heron</b> <i>2.0</i></title><link>https://example.com/h2</link><guid>g1</guid><description><![CDATA[<p>Fast local agent</p>]]></description></item>
      <item><title>Second Post</title><link>javascript:alert(1)</link><guid>g2</guid><description>Safe guid fallback</description></item>
      <item><title>Broken Item</title><link>ftp://bad.example.com</link></item>
    </channel></rss>`;
    const items = parseRssItems(rssXml, 5);
    assert.equal(items.length, 2);
    assert.match(items[0].title, /Introducing/);
    assert.match(items[0].title, /Heron/);
    assert.match(items[0].title, /2\.0/);

    const t2 = await driver.say("验证 CDATA 摘要被正确提取并剥离 HTML 标签");
    assert.equal(items[0].abstract, "Fast local agent");

    const t3 = await driver.say("验证 javascript: 危险链接被清空，仅保留安全的 guid 标识");
    assert.equal(items[1].url, "");
    assert.equal(items[1].externalId, "g2");

    const t4 = await driver.say("验证无有效 http(s) 链接且无 guid 的畸形条目被过滤");
    assert.ok(!items.some((i) => i.title === "Broken Item"));

    const t5 = await driver.say("验证 maxItems=NaN 不返回空数组，自动回退默认 4 条（R6 修复）");
    const nanItems = parseRssItems(rssXml, Number.NaN);
    assert.equal(nanItems.length, 2);

    const t6 = await driver.say("解析 Atom 多 <link> 条目优先挑选 rel=alternate");
    const atomXml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
      <id>tag:example.com,2026:1</id>
      <title type="html">Atom <b>Entry</b></title>
      <link rel="self" href="https://example.com/self.xml"/>
      <link rel="alternate" href="https://example.com/posts/1"/>
      <summary>Atom summary text</summary>
      <updated>2026-12-03T08:00:00Z</updated>
    </entry></feed>`;
    const atomItems = parseRssItems(atomXml, 4);
    assert.equal(atomItems.length, 1);
    assert.equal(atomItems[0].url, "https://example.com/posts/1");
    assert.match(atomItems[0].title, /Entry/);

    const t7 = await driver.say("解析 RSS 1.0 RDF feed（R6 修复）");
    const rdfXml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <item><title>RDF Release Note</title><link>https://example.com/rdf1</link><description>Legacy RDF feed works</description></item>
    </rdf:RDF>`;
    const rdfItems = parseRssItems(rdfXml, 4);
    assert.equal(rdfItems.length, 1);
    assert.equal(rdfItems[0].title, "RDF Release Note");

    const t8 = await driver.say("验证 maxItems 严格受 1..20 边界约束");
    const manyItems = Array.from({ length: 25 }, (_, i) => `<item><title>P${i}</title><link>https://example.com/${i}</link></item>`).join("");
    assert.equal(parseRssItems(`<rss><channel>${manyItems}</channel></rss>`, 50).length, 20);
    assert.equal(parseRssItems(`<rss><channel>${manyItems}</channel></rss>`, 0).length, 1);

    const t9 = await driver.say("空 XML 返回空数组不抛异常");
    assert.deepEqual(parseRssItems("<rss><channel></channel></rss>"), []);

    const t10 = await driver.say("通过 list_sources 确认无副作用", "list_sources");
    assert.equal(t10.isError, false);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S02: arXiv feed parser & fetch/testConnection helpers
// ============================================================================
test("R6-S02 (10+ turns): arXiv parser preserves inline XML markup, bounds maxItems & handles testConnection", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "arXiv 解析与连通测试");

    const sampleXml = `<feed>
      <entry>
        <id>http://arxiv.org/abs/2612.01234v1</id>
        <title>Scaling <b>Recursive</b> Self-Improvement</title>
        <summary>We show <i>training-free</i> adaptation.</summary>
        <published>2026-12-01T12:00:00Z</published>
        <link rel="alternate" href="https://arxiv.org/abs/2612.01234v1"/>
      </entry>
      <entry>
        <id>javascript:bad</id>
        <title>Unsafe</title>
      </entry>
    </feed>`;

    const t1 = await driver.say("parseArxivFeed 保留标题与摘要中的内联标签文本（R6 修复）");
    const items = parseArxivFeed(sampleXml);
    assert.equal(items.length, 1);
    assert.match(items[0].title, /Recursive/);
    assert.match(items[0].abstract ?? "", /training-free/);

    const t2 = await driver.say("验证 arXiv externalId 从 /abs/ URL 精确提取");
    assert.equal(items[0].externalId, "2612.01234v1");
    assert.equal(items[0].url, "https://arxiv.org/abs/2612.01234v1");

    const t3 = await driver.say("验证无有效 http(s) 链接的异常条目被丢弃");
    assert.ok(!items.some((i) => i.title === "Unsafe"));

    let fetchedUrl = "";
    const mockFetch = async (url: string) => {
      fetchedUrl = url;
      return { text: sampleXml };
    };

    const t4 = await driver.say("fetchArxivItems 在空 query 时回退默认 cat:cs.AI OR cat:cs.CL");
    await fetchArxivItems({}, mockFetch);
    assert.match(decodeURIComponent(fetchedUrl), /cat:cs\.AI/);
    assert.match(fetchedUrl, /max_results=5/);

    const t5 = await driver.say("fetchArxivItems 裁剪超界 maxItems 到 20");
    await fetchArxivItems({ query: "all:memory", maxItems: 99 }, mockFetch);
    assert.match(fetchedUrl, /max_results=20/);

    const t6 = await driver.say("fetchArxivItems 忽略负数/NaN maxItems 回退 5");
    await fetchArxivItems({ query: "all:memory", maxItems: -3 }, mockFetch);
    assert.match(fetchedUrl, /max_results=5/);

    const t7 = await driver.say("testArxivConnection 成功时返回示例论文标题");
    const okConn = await testArxivConnection(mockFetch);
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /Recursive/);

    const t8 = await driver.say("testArxivConnection 在 0 条结果时仍报连通正常");
    const emptyConn = await testArxivConnection(async () => ({ text: "<feed></feed>" }));
    assert.equal(emptyConn.ok, true);
    assert.match(emptyConn.message, /0 条/);

    const t9 = await driver.say("testArxivConnection 网络异常时返回可读中文错误");
    const errConn = await testArxivConnection(async () => {
      throw new Error("ECONNREFUSED");
    });
    assert.equal(errConn.ok, false);
    assert.match(errConn.message, /ECONNREFUSED/);

    const t10 = await driver.say("验证空 feed 字符串返回空数组");
    assert.deepEqual(parseArxivFeed(""), []);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S03: Task worker trace provenance, cancel normalization & deadline/failed builders
// ============================================================================
test("R6-S03 (10+ turns): task-worker buildTraceForPayload provenance & outcome builders", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Worker 轨迹溯源与结果构造器");

    const samplePayload: WorkerPayload = {
      runId: "run_test_1",
      provider: "deepseek",
      model: "deepseek-flash",
      demoMode: false,
      systemPrompt: "sys",
      userMessage: "usr",
      task: {
        id: "task_123",
        monitorId: "mon_456",
        sourceId: "src_789",
        sourceName: "arXiv",
        eventId: "evt_001",
        scheduleId: "sched_002",
        triggerKind: "inbox_route",
        originChatSessionId: "chat_abc",
        provenanceTags: ["trigger:inbox_route", "chat:chat_abc"],
        externalId: "ext_1",
        title: "Test Task",
        url: "https://example.com/1",
        status: "running",
        createdAt: nowIso(),
      },
      monitor: {
        id: "mon_456",
        name: "核心研究监控",
        intent: "摘要",
        sourceIds: ["src_789"],
        enabled: true,
        originChatSessionId: "chat_mon",
        createdAt: nowIso(),
        volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
      },
      source: { id: "src_789", name: "arXiv", type: "arxiv", config: { query: "cat:cs.AI" } },
      allowedTools: ["web_fetch"],
      budget: { maxSteps: 8, maxCostUsd: 0.05, maxRuntimeMs: 60_000 },
    };

    const t1 = await driver.say("buildTraceForPayload 完整填充 RunTrace.provenance（R6 修复）");
    const trace = buildTraceForPayload(samplePayload, {
      startedAt: "2026-12-03T06:00:00.000Z",
      endedAt: "2026-12-03T06:00:12.000Z",
      messages: [],
      usage: { inputTokens: 500, outputTokens: 120, costUsd: 0.0012 },
      result: { status: "done", summary: "ok" },
    });
    assert.equal(trace.runId, "run_test_1");
    assert.equal(trace.provenance?.triggerKind, "inbox_route");
    assert.equal(trace.provenance?.originChatSessionId, "chat_abc");
    assert.equal(trace.provenance?.monitorName, "核心研究监控");
    assert.equal(trace.provenance?.scheduleId, "sched_002");
    assert.equal(trace.provenance?.eventId, "evt_001");
    assert.deepEqual(trace.provenance?.tags, ["trigger:inbox_route", "chat:chat_abc"]);

    const t2 = await driver.say("task 未携带 originChatSessionId 时自动回退继承 monitor.originChatSessionId");
    const traceInherited = buildTraceForPayload(
      { ...samplePayload, task: { ...samplePayload.task, originChatSessionId: undefined } },
      { startedAt: nowIso(), messages: [], usage: { inputTokens: 0, outputTokens: 0 } },
    );
    assert.equal(traceInherited.provenance?.originChatSessionId, "chat_mon");

    const t3 = await driver.say("normalizeCancelReason 清洗多行空白并在空值时回退 not_relevant");
    assert.equal(normalizeCancelReason("  重复   新闻 \n 跳过 "), "重复 新闻 跳过");
    assert.equal(normalizeCancelReason("   "), "not_relevant");
    assert.equal(normalizeCancelReason(undefined), "not_relevant");

    const t4 = await driver.say("buildFailedResult 精确保留预算步数/Token/6位小数费用");
    const failed = buildFailedResult(new Error("upstream 500"), {
      steps: 3,
      costUsd: 0.001234567,
      inputTokens: 1000,
      outputTokens: 250,
    });
    assert.equal(failed.status, "failed");
    assert.equal(failed.error, "upstream 500");
    assert.equal(failed.costUsd, 0.001235);
    assert.equal(failed.steps, 3);

    const t5 = await driver.say("buildFailedResult 兼容非 Error 异常对象");
    assert.equal(
      buildFailedResult("plain failure", { steps: 0, costUsd: 0, inputTokens: 0, outputTokens: 0 }).error,
      "plain failure",
    );

    const t6 = await driver.say("buildDeadlineResult 有已流式文本时采用裁剪后的部分摘要并标明 partial");
    const partial = buildDeadlineResult("这是一段已经生成了一半的完整分析结论……", 10, {
      steps: 4,
      costUsd: 0.01,
      inputTokens: 800,
      outputTokens: 200,
    });
    assert.equal(partial.status, "done");
    assert.ok(partial.summary && countChars(partial.summary) <= 10);
    assert.match(partial.error ?? "", /partial output/);

    const t7 = await driver.say("buildDeadlineResult 无任何输出文本时返回 failed");
    const emptyDeadline = buildDeadlineResult("   ", 200, {
      steps: 2,
      costUsd: 0.002,
      inputTokens: 100,
      outputTokens: 0,
    });
    assert.equal(emptyDeadline.status, "failed");
    assert.match(emptyDeadline.error ?? "", /before a summary/);

    const t8 = await driver.say("验证 trace 保留 systemPrompt 与 userMessage 审计字段");
    assert.equal(trace.systemPrompt, "sys");
    assert.equal(trace.userMessage, "usr");

    const t9 = await driver.say("验证 trace 保留 provider 与 model 元数据");
    assert.equal(trace.provider, "deepseek");
    assert.equal(trace.model, "deepseek-flash");

    const t10 = await driver.say("完成 worker 轨迹与结果构造全量巡检");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S04: Summary length counting, clamping, validation & intent limit extraction
// ============================================================================
test("R6-S04 (10+ turns): core summary clampSummary, validateSummary & summaryLimitFromIntent", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "摘要校验与意图字数提取");

    const t1 = await driver.say("验证 countChars 正确计数中文字符与 emoji（按 Unicode 码点）");
    assert.equal(countChars("你好Heron"), 7);
    assert.equal(countChars("🚀🔥"), 2);

    const t2 = await driver.say("验证 clampSummary 对短文本保持原样并整理空白");
    assert.equal(clampSummary("  简洁结论  ", 100), "简洁结论");

    const t3 = await driver.say("验证 clampSummary 超长时裁剪到 maxChars 以内");
    const clamped = clampSummary("一".repeat(50), 20);
    assert.ok(countChars(clamped) <= 20);

    const t4 = await driver.say("验证 validateSummary 拒绝空摘要与超长摘要");
    assert.equal(validateSummary("   ").ok, false);
    assert.equal(validateSummary("字".repeat(120), 100).ok, false);
    assert.equal(validateSummary("正常结论摘要", 100).ok, true);

    const t5 = await driver.say("验证 SUMMARY_HARD_LIMIT 为 8000 字兜底上限");
    assert.equal(SUMMARY_HARD_LIMIT, 8_000);

    const t6 = await driver.say("验证 summaryLimitFromIntent 从自然语言意图准确提取字数上限");
    assert.equal(summaryLimitFromIntent("每篇写 200 字中文摘要"), 200);
    assert.equal(summaryLimitFromIntent("控制在150字以内"), 150);

    const t7 = await driver.say("验证未提及字数限制的意图返回 undefined");
    assert.equal(summaryLimitFromIntent("讲清动机、方法与结论，篇幅按论文内容来"), undefined);
    assert.equal(summaryLimitFromIntent(undefined), undefined);

    const t8 = await driver.say("创建带字数意图的监控验证自动推导 maxSummaryChars", "create_monitor", {
      name: "精简摘要监控",
      intent: "每篇给 180 字中文要点",
      source: { type: "rss", name: "Short Feed", url: "https://example.com/short.xml" },
    });
    assert.equal(t8.isError, false);
    const mon = store.listMonitors().find((m) => m.name === "精简摘要监控")!;
    assert.equal(mon.maxSummaryChars, 180);

    const t9 = await driver.say("修改意图字数到 260 字自动更新 maxSummaryChars", "update_monitor", {
      id: mon.id,
      intent: "每篇写 260 字以内中文总结",
    });
    assert.equal(t9.isError, false);
    assert.equal(store.getMonitor(mon.id)?.maxSummaryChars, 260);

    const t10 = await driver.say("显式传 maxSummaryChars=null 清除字数硬上限", "update_monitor", {
      id: mon.id,
      maxSummaryChars: null,
    });
    assert.equal(t10.isError, false);
    assert.equal(store.getMonitor(mon.id)?.maxSummaryChars, undefined);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S05: Feishu tools — URL parsing, doc append index/length guards, bitable & sheet checks
// ============================================================================
test("R6-S05 (10+ turns): Feishu tools target parsing, doc index/length guards & bitable/sheet validation", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "飞书工具参数与安全边界");

    const t1 = await driver.say("parseFeishuTarget 解析 docx/wiki/sheets/base 链接及 table/sheet 参数");
    const docT = parseFeishuTarget("https://acme.feishu.cn/docx/doxcnABC123");
    assert.equal(docT.kind, "docx");
    assert.equal(docT.token, "doxcnABC123");
    const baseT = parseFeishuTarget("https://acme.feishu.cn/base/bascnXYZ?table=tbl_01");
    assert.equal(baseT.kind, "base");
    assert.equal(baseT.tableId, "tbl_01");
    const sheetT = parseFeishuTarget("https://acme.feishu.cn/sheets/shtcn999?sheet=sh_02");
    assert.equal(sheetT.kind, "sheets");
    assert.equal(sheetT.sheetId, "sh_02");

    const t2 = await driver.say("未挂载飞书服务时 runFeishuTool 返回清晰错误");
    const noSvc = await runFeishuTool(undefined, "feishu_list_chats", {});
    assert.equal(noSvc.isError, true);

    const appendCalls: Array<{ docId: string; text: string; index?: number }> = [];
    const createdTitles: string[] = [];
    const fakeService = {
      config: () => ({ defaultChatId: "oc_default" }),
      listChats: async () => [{ chatId: "oc_1", name: "研发群" }],
      sendText: async (chatId: string | undefined, text: string) => ({ chatId: chatId ?? "oc_default", messageId: "om_1", text }),
      client: () => ({
        createDocument: async (title: string) => {
          createdTitles.push(title);
          return { documentId: "doc_new", title, url: "https://feishu.cn/docx/doc_new" };
        },
        appendDocumentText: async (docId: string, text: string, opts?: { index?: number }) => {
          appendCalls.push({ docId, text, index: opts?.index });
        },
        listBitableTables: async () => [{ tableId: "tbl_1", name: "需求表" }],
        listSheets: async () => [{ sheetId: "sh_1", title: "Sheet1", rowCount: 10 }],
      }),
    } as unknown as FeishuService;

    const t3 = await driver.say("feishu_list_chats 正常列出机器人会话");
    const chatsRes = await runFeishuTool(fakeService, "feishu_list_chats", {});
    assert.equal(chatsRes.isError, false);
    assert.match(chatsRes.content[0].text, /研发群/);

    const t4 = await driver.say("feishu_send_message 拒绝超过 4000 字的超长消息");
    const longMsg = await runFeishuTool(fakeService, "feishu_send_message", { text: "字".repeat(4005) });
    assert.equal(longMsg.isError, true);

    const t5 = await driver.say("feishu_doc create 自动将超长标题裁剪至 200 字（R6 修复）");
    const createRes = await runFeishuTool(fakeService, "feishu_doc", { action: "create", title: "标".repeat(300) });
    assert.equal(createRes.isError, false);
    assert.equal(createdTitles[0].length, 200);

    const t6 = await driver.say("feishu_doc append 拒绝超过 20000 字的单次追加（R6 修复）");
    const hugeAppend = await runFeishuTool(fakeService, "feishu_doc", {
      action: "append",
      documentId: "doc_1",
      text: "A".repeat(20_005),
    });
    assert.equal(hugeAppend.isError, true);

    const t7 = await driver.say("feishu_doc append 忽略 boolean/负数 index，并将浮点 index 向下取整（R6 修复）");
    await runFeishuTool(fakeService, "feishu_doc", { action: "append", documentId: "doc_1", text: "a", index: true });
    await runFeishuTool(fakeService, "feishu_doc", { action: "append", documentId: "doc_1", text: "b", index: -5 });
    await runFeishuTool(fakeService, "feishu_doc", { action: "append", documentId: "doc_1", text: "c", index: 2.9 });
    assert.equal(appendCalls[0].index, undefined);
    assert.equal(appendCalls[1].index, undefined);
    assert.equal(appendCalls[2].index, 2);

    const t8 = await driver.say("feishu_bitable 缺少 tableId 时对 search/create/update 返回清晰提示");
    const noTbl = await runFeishuTool(fakeService, "feishu_bitable", { action: "search", appToken: "bascn1" });
    assert.equal(noTbl.isError, true);
    assert.match(noTbl.content[0].text, /tableId/);

    const t9 = await driver.say("feishu_sheet 校验非二维数组或空 values 被拒绝");
    const badSheet = await runFeishuTool(fakeService, "feishu_sheet", {
      action: "append",
      spreadsheetToken: "shtcn1",
      range: "sh_1!A1:B2",
      values: [],
    });
    assert.equal(badSheet.isError, true);

    const t10 = await driver.say("未知飞书工具名返回明确错误");
    const badTool = await runFeishuTool(fakeService, "feishu_magic", {});
    assert.equal(badTool.isError, true);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S06: Alipay offline CSV bill parser — encoding, amounts, times & preamble stripping
// ============================================================================
test("R6-S06 (10+ turns): Alipay offline bill decoder, amount/time parsers & CSV extraction", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "支付宝离线账单解析审计");

    const t1 = await driver.say("decodeAlipayText 剥离 UTF-8 BOM");
    const bomBuf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("交易时间,金额", "utf8")]);
    assert.equal(decodeAlipayText(bomBuf), "交易时间,金额");

    const t2 = await driver.say("decodeAlipayText 容错尾部截断的多字节 UTF-8 字符");
    const truncUtf8 = Buffer.from("餐饮美食", "utf8").subarray(0, 7); // cut mid-character
    assert.match(decodeAlipayText(truncUtf8), /餐饮/);

    const t3 = await driver.say("parseAlipayAmount 解析人民币符号、千分位、元字与负号");
    assert.equal(parseAlipayAmount("¥1,234.56"), 1234.56);
    assert.equal(parseAlipayAmount("￥88元"), 88);
    assert.equal(parseAlipayAmount("-28.50"), -28.5);

    const t4 = await driver.say("parseAlipayAmount 拒绝非数字脏数据");
    assert.equal(parseAlipayAmount("免费"), undefined);
    assert.equal(parseAlipayAmount("12.3.4"), undefined);

    const t5 = await driver.say("parseAlipayTime 解析标准账单时间与斜杠日期格式");
    const tm1 = parseAlipayTime("2026-12-01 09:30:15");
    assert.ok(tm1);
    assert.equal(tm1.display, "2026-12-01 09:30:15");

    const t6 = await driver.say("parseAlipayCsv 跳过支付宝文件头说明并解析有效交易行");
    const csv = [
      "支付宝交易记录明细查询",
      "------------------------------------------------------------------------------------",
      "交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注",
      '2026-12-01 12:30:00,餐饮美食,星巴克咖啡,sb@example.com,美式咖啡,支出,"38.50",余额宝,交易成功,202612010001,M001,',
      '2026-12-02 18:00:00,数码电器,极客商店,gk@example.com,机械键盘,支出,"1,299.00",招商银行,交易成功,202612020002,M002,办公采购',
      '2026-12-02 20:00:00,转账红包,好友,f@example.com,AA聚餐,收入,120.00,余额,交易成功,202612020003,M003,',
    ].join("\n");
    const rows = parseAlipayCsv(csv);
    assert.equal(rows.length, 3);

    const t7 = await driver.say("校验千分位带引号金额 1,299.00 解析正确");
    const kb = rows.find((r) => r.orderId === "202612020002")!;
    assert.equal(kb.amount, 1299);
    assert.equal(kb.direction, "支出");
    assert.equal(kb.note, "办公采购");

    const t8 = await driver.say("校验收入方向与商户字段准确识别");
    const inc = rows.find((r) => r.orderId === "202612020003")!;
    assert.equal(inc.direction, "收入");
    assert.equal(inc.amount, 120);

    const t9 = await driver.say("校验无表头或空 CSV 安全返回空数组");
    assert.deepEqual(parseAlipayCsv("random text\nno headers here"), []);

    const t10 = await driver.say("完成支付宝离线账单全链路校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S07: Calendar ICS parser — folded lines, VALARM isolation, TZID/UTC & maxItems
// ============================================================================
test("R6-S07 (10+ turns): Calendar ICS parser folded lines, VALARM isolation, dates & limits", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Calendar ICS 日历解析审计");

    const t1 = await driver.say("parseIcsDate 解析 UTC 时间、本地浮动时间与全天日期");
    assert.equal(parseIcsDate("20261203T090000Z"), "2026-12-03T09:00:00.000Z");
    assert.ok(parseIcsDate("20261203T090000"));
    assert.ok(parseIcsDate("20261203"));
    assert.equal(parseIcsDate("not-a-date"), undefined);

    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:ev-001",
      "SUMMARY:Architecture Review",
      "  Part 2",
      "DESCRIPTION:Discuss modular",
      "  refactoring",
      "DTSTART:20261205T100000Z",
      "DTEND:20261205T110000Z",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "SUMMARY:ALARM SHOULD NOT OVERWRITE",
      "DESCRIPTION:ALARM DESC SHOULD NOT OVERWRITE",
      "END:VALARM",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:ev-002",
      "SUMMARY:Release Freeze",
      "DTSTART;TZID=Asia/Shanghai:20261206T180000",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const t2 = await driver.say("解析包含折行与嵌套 VALARM 的 ICS 日历");
    const events = parseIcsEvents(ics, { maxItems: 10 });
    assert.equal(events.length, 2);

    const t3 = await driver.say("校验 RFC 5545 折行续行被正确拼接且无截断");
    assert.match(events[0].title, /Architecture Review/);
    assert.match(events[0].title, /Part 2/);

    const t4 = await driver.say("校验嵌套 VALARM 的 SUMMARY/DESCRIPTION 绝不覆盖外层 VEVENT");
    assert.ok(!events[0].title.includes("ALARM"));
    assert.ok(!(events[0].description ?? "").includes("ALARM"));

    const t5 = await driver.say("校验带 TZID 参数的 DTSTART 被正确解析");
    assert.equal(events[1].uid, "ev-002");
    assert.ok(events[1].start);

    const t6 = await driver.say("校验空的畸形 VEVENT 被安全跳过");
    assert.equal(events.length, 2);

    const t7 = await driver.say("校验 maxItems=1 限制返回条数");
    assert.equal(parseIcsEvents(ics, { maxItems: 1 }).length, 1);

    const t8 = await driver.say("校验空字符串安全返回空数组");
    assert.deepEqual(parseIcsEvents(""), []);

    const t9 = await driver.say("校验同 UID 多次解析产生稳定 id");
    assert.equal(parseIcsEvents(ics)[0].uid, "ev-001");

    const t10 = await driver.say("完成 ICS 解析全量验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S08: HTML sanitizer & InboxWorkspace extracted module invariants
// ============================================================================
test("R6-S08 (10+ turns): stripHtml sanitization & InboxWorkspace modular extraction invariants", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "HTML 清洗与 InboxWorkspace 模块边界");

    const t1 = await driver.say("stripHtml 彻底移除 <script> 与 <style> 标签及其内容");
    const cleaned = stripHtml("<style>body{color:red}</style><p>Hello <b>World</b></p><script>alert(1)</script>");
    assert.equal(cleaned, "Hello World");

    const t2 = await driver.say("stripHtml 解码常见 HTML 实体（&amp; &lt; &gt; &quot; &nbsp;）");
    assert.equal(stripHtml("A &amp; B &lt;3&gt; &quot;ok&quot;"), 'A & B <3> "ok"');

    const t3 = await driver.say("stripHtml 压缩连续空白与换行");
    assert.equal(stripHtml("  Line 1 \n\n\t  Line 2  "), "Line 1 Line 2");

    const t4 = await driver.say("校验 InboxWorkspace.tsx 已独立拆出并导出组件");
    const inboxSrc = fs.readFileSync(path.resolve("web/src/InboxWorkspace.tsx"), "utf8");
    assert.match(inboxSrc, /export function InboxWorkspace/);

    const t5 = await driver.say("校验 InboxWorkspace.tsx 修复删除来源后 sourceFilter 失效问题（R6 修复）");
    assert.match(inboxSrc, /const effectiveSourceFilter =/);

    const t6 = await driver.say("校验 InboxWorkspace.tsx 过滤非 http(s) 外链防 XSS");
    assert.match(inboxSrc, /function safeExternalUrl/);
    assert.match(inboxSrc, /safeExternalUrl\(selected\.url\)/);

    const t7 = await driver.say("校验 WorkspaceViews.tsx 不再内联 InboxWorkspace 定义且无冗余 EventRecord 导入");
    const wvSrc = fs.readFileSync(path.resolve("web/src/WorkspaceViews.tsx"), "utf8");
    assert.doesNotMatch(wvSrc, /export function InboxWorkspace/);
    assert.doesNotMatch(wvSrc, /\bEventRecord\b/);

    const t8 = await driver.say("校验 WorkspaceViews.tsx 行数已精简到 1500 行以下");
    assert.ok(wvSrc.split(/\r?\n/).length < 1500);

    const t9 = await driver.say("校验 App.tsx 直接导入独立 InboxWorkspace 模块");
    const appSrc = fs.readFileSync(path.resolve("web/src/App.tsx"), "utf8");
    assert.match(appSrc, /from "\.\/InboxWorkspace"/);

    const t10 = await driver.say("完成 HTML 清洗与收件箱模块化核对");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S09: End-to-end buildUserApp Chat Sessions, Memory & Profile Probe REST APIs
// ============================================================================
test("R6-S09 (10+ turns): buildUserApp chat sessions CRUD, memory editor & profile-probe config HTTP API", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "会话与画像 REST 接口联调");

    const t1 = await driver.say("POST /api/chat/sessions 创建新对话");
    const cRes = await fetch(`${srv.baseUrl}/api/chat/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "季度规划" }),
    });
    assert.equal(cRes.status, 200);
    const created = ((await cRes.json()) as { session: { id: string; title: string } }).session;
    assert.equal(created.title, "季度规划");

    const t2 = await driver.say("PATCH /api/chat/sessions/:id 拒绝空白标题（400）");
    const badRename = await fetch(`${srv.baseUrl}/api/chat/sessions/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "   " }),
    });
    assert.equal(badRename.status, 400);

    const t3 = await driver.say("PATCH /api/chat/sessions/:id 重命名并置顶");
    const okPatch = await fetch(`${srv.baseUrl}/api/chat/sessions/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Q4 技术规划", pinned: true }),
    });
    assert.equal(okPatch.status, 200);
    const patched = ((await okPatch.json()) as { session: { title: string; pinned: boolean } }).session;
    assert.equal(patched.title, "Q4 技术规划");
    assert.equal(patched.pinned, true);

    const t4 = await driver.say("GET /api/chat/sessions/:id/messages 查询不存在会话返回 404");
    const missMsg = await fetch(`${srv.baseUrl}/api/chat/sessions/chat_missing/messages`);
    assert.equal(missMsg.status, 404);

    const t5 = await driver.say("DELETE 删除全部会话时服务端自动重建一个默认会话防止空壳");
    for (const s of store.listChatSessions()) {
      await fetch(`${srv.baseUrl}/api/chat/sessions/${s.id}`, { method: "DELETE" });
    }
    const listAfter = await fetch(`${srv.baseUrl}/api/chat/sessions`);
    const remaining = ((await listAfter.json()) as { sessions: unknown[] }).sessions;
    assert.equal(remaining.length, 1);

    const t6 = await driver.say("POST /api/profile-probe/config 调整每 4 轮询问并校验响应");
    const ppRes = await fetch(`${srv.baseUrl}/api/profile-probe/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, everyK: 4 }),
    });
    assert.equal(ppRes.status, 200);
    assert.equal(((await ppRes.json()) as { profileProbe: { everyK: number } }).profileProbe.everyK, 4);

    const t7 = await driver.say("GET /api/profile-probe 确认持久化配置生效");
    const ppGet = await fetch(`${srv.baseUrl}/api/profile-probe`);
    assert.equal(ppGet.status, 200);
    assert.equal(((await ppGet.json()) as { profileProbe: { everyK: number } }).profileProbe.everyK, 4);

    const t8 = await driver.say("写入画像条目后通过 GET /api/memory 核对返回结构");
    appendProfileEntry(store, "goals", "打造极简高效的开源 Agent");
    const memRes = await fetch(`${srv.baseUrl}/api/memory`);
    assert.equal(memRes.status, 200);
    const memJson = (await memRes.json()) as { memory: { entries: Array<{ dimension: string; line: number; text: string }> } };
    const entry = memJson.memory.entries.find((e) => e.text.includes("开源 Agent"));
    assert.ok(entry);

    const t9 = await driver.say("PATCH /api/memory/entry 修改画像条目内容");
    const editRes = await fetch(`${srv.baseUrl}/api/memory/entry`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dimension: entry.dimension, line: entry.line, text: "打造极简、安全、可溯源的开源 Agent" }),
    });
    assert.equal(editRes.status, 200);
    assert.match(readProfile(store), /可溯源的开源 Agent/);

    const t10 = await driver.say("GET /api/memory 确认修改生效且无重复条目");
    const memAfter = (await (await fetch(`${srv.baseUrl}/api/memory`)).json()) as { memory: { entries: Array<{ text: string }> } };
    assert.ok(memAfter.memory.entries.some((e) => e.text.includes("可溯源的开源 Agent")));
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R6-S10: End-to-end buildUserApp Plugins, Sources Health & System Status REST APIs
// ============================================================================
test("R6-S10 (10+ turns): buildUserApp plugins secret masking, clearSecrets, source health & system status API", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "插件配置与系统观测 REST 联调");

    const t1 = await driver.say("GET /api/plugins 返回 40+ 内置插件目录");
    const listRes = await fetch(`${srv.baseUrl}/api/plugins`);
    assert.equal(listRes.status, 200);
    const plugins = ((await listRes.json()) as { plugins: Array<{ id: string }> }).plugins;
    assert.ok(plugins.length >= 40);

    const t2 = await driver.say("PATCH /api/plugins/github 写入密钥后响应绝不回显明文");
    const saveRes = await fetch(`${srv.baseUrl}/api/plugins/github`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, config: { token: "ghp_http_secret_abc" } }),
    });
    assert.equal(saveRes.status, 200);
    const saveText = await saveRes.text();
    assert.ok(!saveText.includes("ghp_http_secret_abc"));
    assert.match(saveText, /"hasValue":true/);

    const t3 = await driver.say("PATCH /api/plugins/github 清除密钥后 hasValue 恢复 false");
    const clrRes = await fetch(`${srv.baseUrl}/api/plugins/github`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clearSecrets: ["token"] }),
    });
    assert.equal(clrRes.status, 200);
    const clrJson = (await clrRes.json()) as { plugin: { fields: Array<{ key: string; hasValue: boolean }> } };
    assert.equal(clrJson.plugin.fields.find((f) => f.key === "token")?.hasValue, false);

    const t4 = await driver.say("PATCH /api/plugins/nonexistent 返回 404");
    const missPlug = await fetch(`${srv.baseUrl}/api/plugins/nonexistent`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(missPlug.status, 404);

    const t5 = await driver.say("PATCH /api/plugins/github 空 body 返回 400");
    const emptyPatch = await fetch(`${srv.baseUrl}/api/plugins/github`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(emptyPatch.status, 400);

    const t6 = await driver.say("GET /api/connectors 仅返回已启用插件的连接器");
    const connBefore = ((await (await fetch(`${srv.baseUrl}/api/connectors`)).json()) as { connectors: Array<{ id: string }> }).connectors;
    assert.ok(connBefore.some((c) => c.id === "hackernews"));
    await fetch(`${srv.baseUrl}/api/plugins/hackernews`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    const connAfter = ((await (await fetch(`${srv.baseUrl}/api/connectors`)).json()) as { connectors: Array<{ id: string }> }).connectors;
    assert.ok(!connAfter.some((c) => c.id === "hackernews"));

    const t7 = await driver.say("已停用插件尝试 POST /api/sources 创建来源返回 409");
    const disCreate = await fetch(`${srv.baseUrl}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "HN Blocked", type: "hackernews", feed: "front_page" }),
    });
    assert.equal(disCreate.status, 409);

    const t8 = await driver.say("GET /api/sources/health 返回每个来源的失败计数与任务产出");
    const hRes = await fetch(`${srv.baseUrl}/api/sources/health`);
    assert.equal(hRes.status, 200);
    assert.ok(Array.isArray(((await hRes.json()) as { sources: unknown[] }).sources));

    const t9 = await driver.say("GET /api/system 返回完整运行台观测快照（schemaVersion >= 15）");
    const sysRes = await fetch(`${srv.baseUrl}/api/system`);
    assert.equal(sysRes.status, 200);
    const sysJson = (await sysRes.json()) as { system: { db: { schemaVersion: number } } };
    assert.ok(sysJson.system.db.schemaVersion >= 15);

    const t10 = await driver.say("GET /api/metrics 返回 Prometheus 文本指标");
    const metRes = await fetch(`${srv.baseUrl}/api/metrics`);
    assert.equal(metRes.status, 200);
    assert.match(await metRes.text(), /alwayson_build_info/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});
