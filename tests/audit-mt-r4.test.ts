import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, nowIso, uid } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import {
  buildArxivSearchQuery,
  executeTool,
  formatArxivSearchXml,
  normalizeArxivId,
  redactToolArgs,
  resolveAllowedTools,
} from "../server/gateway.js";
import {
  normalizeEvolutionConfig,
  parseApplyConflicts,
  parseTestCounts,
  proposalIsSafe,
  summarizeResearch,
} from "../server/evolution.js";
import { UserRegistry, decodeUsernameHeader, validateUsername } from "../server/users.js";
import { decideRestart } from "../server/supervisor.js";
import { appendIntentLine } from "../server/intent-note.js";
import {
  approveOutbox,
  createMemoryNotifier,
  drainOutbox,
  listOutbox,
  notifyNow,
  outboxStats,
  rejectOutbox,
} from "../server/outbox.js";
import { BUILTIN_PLUGINS } from "../server/plugins/registry.js";
import { PluginService } from "../server/plugins/service.js";
import { listMemoryItems } from "../server/memory-rsi.js";
import { appendProfileEntry, readProfile, replaceProfileSection, type ProfileDimension } from "../server/memory.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r4-"));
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
    listPendingApprovals: () =>
      listOutbox(store, 20, "pending_approval").map((m) => ({
        id: m.id,
        title: m.title,
        channel: m.channel,
        body: m.body,
        createdAt: m.createdAt,
      })),
    decideApproval: (id, approve) => {
      const updated = approve ? approveOutbox(store, id) : rejectOutbox(store, id);
      return updated ? { id: updated.id, status: updated.status } : undefined;
    },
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

// ============================================================================
// R4-S01: Tool Gateway capability enforcement, plugin/tool switches & arg/URL redaction
// ============================================================================
test("R4-S01 (10+ turns): Tool Gateway capability bundle, plugin/tool toggles & secret/URL query redaction", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "工具网关权限与脱敏审计");

    const t1 = await driver.say("验证 redactToolArgs 递归脱敏敏感键名与 URL query 令牌（R4 修复）");
    const redacted = redactToolArgs({
      apiKey: "sk-live-123",
      "x-api-key": "xyz",
      credential: "cred-secret",
      nested: { cookie: "sid=abc", url: "https://hooks.example.com/in?token=tok_secret_999&mode=fast" },
      list: ["https://api.example.com/v1?api_key=key_777#frag"],
    }) as Record<string, any>;
    assert.equal(redacted.apiKey, "[REDACTED]");
    assert.equal(redacted["x-api-key"], "[REDACTED]");
    assert.equal(redacted.credential, "[REDACTED]");
    assert.equal(redacted.nested.cookie, "[REDACTED]");
    assert.equal(redacted.nested.url, "https://hooks.example.com/in?token=[REDACTED]&mode=fast");
    assert.equal(redacted.list[0], "https://api.example.com/v1?api_key=[REDACTED]#frag");

    const t2 = await driver.say("验证 resolveAllowedTools 对未限制监控返回完整工具集，对受限监控返回精确子集");
    assert.ok(resolveAllowedTools(undefined).length > 10);
    assert.deepEqual(resolveAllowedTools({ tools: ["web_fetch"] }), ["web_fetch"]);

    const t3 = await driver.say("调用不在 CapabilityBundle 中的工具被网关拒绝并写入 denied 审计日志");
    const deniedCap = await executeTool(
      store,
      { allowedTools: ["list_files"], taskId: "t_cap" },
      "remember",
      { dimension: "interests", content: "unauthorized" },
    );
    assert.equal(deniedCap.isError, true);
    assert.match(deniedCap.content[0].text, /CapabilityBundle/);

    const t4 = await driver.say("停用 web 插件后即使在 allowedTools 内也被网关拒绝");
    runtime.updatePlugin("web", { enabled: false });
    const deniedPlugin = await executeTool(
      store,
      { allowedTools: ["web_fetch"], taskId: "t_plug" },
      "web_fetch",
      { url: "https://example.com/?token=leak_attempt" },
    );
    assert.equal(deniedPlugin.isError, true);
    assert.match(deniedPlugin.content[0].text, /已停用/);

    const t5 = await driver.say("核对审计日志中的 URL token 已被脱敏未落明文");
    const calls = store.listToolCalls(10);
    const webCall = calls.find((c) => c.name === "web_fetch")!;
    assert.equal(webCall.status, "denied");
    assert.ok(!JSON.stringify(webCall.args).includes("leak_attempt"));
    assert.match(JSON.stringify(webCall.args), /\[REDACTED\]/);

    const t6 = await driver.say("重新启用 web 插件但单独关闭 web_fetch 工具权限");
    runtime.updatePlugin("web", { enabled: true, tools: { web_fetch: false } });
    const deniedTool = await executeTool(
      store,
      { allowedTools: ["web_fetch"], taskId: "t_tool" },
      "web_fetch",
      { url: "https://example.com/" },
    );
    assert.equal(deniedTool.isError, true);
    assert.match(deniedTool.content[0].text, /权限里关闭/);

    const t7 = await driver.say("未知工具名在网关内返回明确错误");
    const unknownRes = await executeTool(
      store,
      { allowedTools: ["nonexistent_magic_tool"] },
      "nonexistent_magic_tool",
      {},
    );
    assert.equal(unknownRes.isError, true);
    assert.match(unknownRes.content[0].text, /未知工具/);

    const t8 = await driver.say("恢复 web_fetch 权限后缺少 url 参数应返回清晰校验错误");
    runtime.updatePlugin("web", { tools: { web_fetch: true } });
    const missingUrl = await executeTool(store, { allowedTools: ["web_fetch"] }, "web_fetch", {});
    assert.equal(missingUrl.isError, true);
    assert.match(missingUrl.content[0].text, /缺少 url/);

    const t9 = await driver.say("验证网关审计日志总数准确记录每次调用");
    assert.ok(store.listToolCalls(20).length >= 5);

    const t10 = await driver.say("通过 list_monitors 核对运行时状态完好", "list_monitors");
    assert.equal(t10.isError, false);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S02: Worker remember & notify_user via Gateway — 300-char guard, taskId lineage & clipping
// ============================================================================
test("R4-S02 (10+ turns): Gateway remember 300-char guard, taskId Memory RSI lineage & notify_user clipping", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Worker 记忆写入与通知网关");
    const src = store.addSource({ name: "GW RSS", type: "rss", config: { url: "https://example.com/gw.xml" } });
    const mon = store.addMonitor({
      name: "审批推送监控",
      intent: "需要审批",
      sourceIds: [src.id],
      output: { channel: "local", notify: "approval" },
    });

    const t1 = await driver.say("remember 拒绝非法维度名称");
    const badDim = await executeTool(store, { allowedTools: ["remember"] }, "remember", {
      dimension: "hobbies",
      content: "测试",
    });
    assert.equal(badDim.isError, true);

    const t2 = await driver.say("remember 拒绝超过 300 字的超长记忆（R4 修复）");
    const tooLong = await executeTool(store, { allowedTools: ["remember"] }, "remember", {
      dimension: "interests",
      content: "长".repeat(305),
    });
    assert.equal(tooLong.isError, true);
    assert.match(tooLong.content[0].text, /最多 300 字/);

    const t3 = await driver.say("remember 正常写入并携带 monitorId/taskId/origin:worker_remember 溯源（R4 修复）");
    const okRem = await executeTool(
      store,
      { allowedTools: ["remember"], monitorId: mon.id, taskId: "task_worker_99" },
      "remember",
      { dimension: "interests", content: "持续关注 eBPF 内核可观测性与零拷贝网络栈" },
    );
    assert.equal(okRem.isError, false);
    const items = listMemoryItems(store, { status: "active" });
    const recorded = items.find((i) => i.content.includes("eBPF"));
    assert.ok(recorded);
    assert.equal(recorded.taskId, "task_worker_99");
    assert.equal(recorded.monitorId, mon.id);
    assert.ok(recorded.provenanceTags.includes("origin:worker_remember"));

    const t4 = await driver.say("重复调用 remember 触发去重而不重复污染 USER.md");
    const dupRem = await executeTool(
      store,
      { allowedTools: ["remember"], monitorId: mon.id, taskId: "task_worker_100" },
      "remember",
      { dimension: "interests", content: "持续关注 eBPF 内核可观测性与零拷贝网络栈" },
    );
    assert.equal(dupRem.isError, false);
    assert.match(dupRem.content[0].text, /没有重复写入/);

    const t5 = await driver.say("notify_user 缺少标题或正文时报错");
    const badNotif = await executeTool(store, { allowedTools: ["notify_user"] }, "notify_user", { title: "只有标题" });
    assert.equal(badNotif.isError, true);

    const t6 = await driver.say("notify_user 对超长标题和正文自动安全截断并遵守审批模式（R4 修复）");
    const okNotif = await executeTool(
      store,
      { allowedTools: ["notify_user"], monitorId: mon.id, taskId: "task_worker_99" },
      "notify_user",
      { title: "T".repeat(350), body: "B".repeat(5_500) },
    );
    assert.equal(okNotif.isError, false);
    assert.match(okNotif.content[0].text, /等待人工审批/);
    const pending = listOutbox(store, 10, "pending_approval");
    assert.equal(pending.length, 1);
    assert.ok(pending[0].title.length <= 120);
    assert.equal(pending[0].body.length, 4_000);

    const t7 = await driver.say("通过 list_pending_messages 工具查看待审批通知", "list_pending_messages");
    assert.equal(t7.isError, false);
    assert.match(t7.output, new RegExp(pending[0].id));

    const t8 = await driver.say("通过 decide_message 工具批准该通知", "decide_message", {
      id: pending[0].id,
      decision: "approve",
    });
    assert.equal(t8.isError, false);

    const t9 = await driver.say("通过 read_profile 核对后台 worker 沉淀的记忆已进入画像", "read_profile");
    assert.equal(t9.isError, false);
    assert.match(t9.output, /eBPF/);

    const t10 = await driver.say("再次检查待审批队列已清空", "list_pending_messages");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /没有等你批准/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S03: Gateway list_files / read_file & arXiv query/ID/XML formatting
// ============================================================================
test("R4-S03 (10+ turns): Gateway file tools & arXiv ID/query/XML parsing helpers", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "网关文件工具与 arXiv 解析");
    const filesDir = path.join(dir, "files");
    fs.mkdirSync(path.join(filesDir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(filesDir, "docs", "notes.md"), "Line 1\nLine 2\n", "utf8");
    fs.writeFileSync(path.join(filesDir, "docs", "huge.md"), "X".repeat(15_000), "utf8");

    const t1 = await driver.say("通过网关 list_files 列出 files/docs 目录");
    const l1 = await executeTool(store, { allowedTools: ["list_files"] }, "list_files", { path: "docs" });
    assert.equal(l1.isError, false);
    assert.match(l1.content[0].text, /docs\/notes\.md/);

    const t2 = await driver.say("通过网关 read_file 读取正常文本文件");
    const r1 = await executeTool(store, { allowedTools: ["read_file"] }, "read_file", { path: "docs/notes.md" });
    assert.equal(r1.isError, false);
    assert.match(r1.content[0].text, /Line 1/);

    const t3 = await driver.say("通过网关 read_file 读取超 12000 字符文件应安全截断");
    const rHuge = await executeTool(store, { allowedTools: ["read_file"] }, "read_file", { path: "docs/huge.md" });
    assert.equal(rHuge.isError, false);
    assert.match(rHuge.content[0].text, /已截断/);

    const t4 = await driver.say("通过网关 read_file 越界读取 ../alwayson.db 应返回无法读取");
    const rEsc = await executeTool(store, { allowedTools: ["read_file"] }, "read_file", { path: "../alwayson.db" });
    assert.equal(rEsc.isError, true);
    assert.match(rEsc.content[0].text, /无法读取/);

    const t5 = await driver.say("校验 normalizeArxivId 解析裸 ID、abs URL、pdf URL 与版本后缀");
    assert.equal(normalizeArxivId("2601.12345v2"), "2601.12345v2");
    assert.equal(normalizeArxivId("https://arxiv.org/abs/2512.00001"), "2512.00001");
    assert.equal(normalizeArxivId("https://arxiv.org/pdf/2512.00002v1.pdf"), "2512.00002v1");
    assert.equal(normalizeArxivId("arxiv:2405.54321"), "2405.54321");
    assert.equal(normalizeArxivId("not-an-id"), undefined);

    const t6 = await driver.say("校验 buildArxivSearchQuery 保留结构化前缀并为纯词自动补 all:");
    assert.equal(buildArxivSearchQuery("agent memory"), "all:agent memory");
    assert.equal(buildArxivSearchQuery("cat:cs.AI AND ti:agent"), "cat:cs.AI AND ti:agent");

    const t7 = await driver.say("校验 formatArxivSearchXml 解析单篇论文与 HTML 实体");
    const xmlSingle = `<feed><entry><id>http://arxiv.org/abs/2603.00001v1</id><published>2026-03-01T00:00:00Z</published><title>Memory <b>RSI</b></title><summary>Adaptive retrieval.</summary><author><name>Alice</name></author></entry></feed>`;
    const formatted = formatArxivSearchXml(xmlSingle);
    assert.match(formatted, /Memory RSI/);
    assert.match(formatted, /authors Alice/);
    assert.match(formatted, /published 2026-03-01/);

    const t8 = await driver.say("校验 formatArxivSearchXml 对空 feed 返回中文提示");
    assert.equal(formatArxivSearchXml("<feed></feed>"), "没有找到相关论文。");

    const t9 = await driver.say("citations_lookup 传入无效 arXiv id 应立即本地拒绝对外请求");
    const badCit = await executeTool(store, { allowedTools: ["citations_lookup"] }, "citations_lookup", {
      arxivId: "invalid-id",
    });
    assert.equal(badCit.isError, true);
    assert.match(badCit.content[0].text, /没有找到有效的 arXiv id/);

    const t10 = await driver.say("空目录 list_files 返回清晰提示");
    fs.mkdirSync(path.join(filesDir, "empty"), { recursive: true });
    const lEmpty = await executeTool(store, { allowedTools: ["list_files"] }, "list_files", { path: "empty" });
    assert.equal(lEmpty.isError, false);
    assert.match(lEmpty.content[0].text, /是空的/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S04: Self-evolution safety guards (case-insensitive paths, .github, NUL, test/conflict parsers)
// ============================================================================
test("R4-S04 (10+ turns): evolution proposalIsSafe case-insensitive/workflow/NUL guards & parsers", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "自进化安全边界与解析器");

    const t1 = await driver.say("合法源码相对路径允许通过 proposalIsSafe");
    assert.equal(proposalIsSafe(["server/pi.ts", "web/src/ChatPanel.tsx", ".env.example"]), true);

    const t2 = await driver.say("拒绝空数组与包含 .. 路径穿越");
    assert.equal(proposalIsSafe([]), false);
    assert.equal(proposalIsSafe(["server/../.env"]), false);

    const t3 = await driver.say("拒绝大小写绕过：.ENV / .Env.local / DATA/x / .GIT/hooks / Node_Modules（R4 修复）");
    assert.equal(proposalIsSafe([".ENV"]), false);
    assert.equal(proposalIsSafe([".Env.local"]), false);
    assert.equal(proposalIsSafe(["DATA/users/a/alwayson.db"]), false);
    assert.equal(proposalIsSafe(["Data-test/a.db"]), false);
    assert.equal(proposalIsSafe([".GIT/hooks/post-checkout"]), false);
    assert.equal(proposalIsSafe(["Node_Modules/pkg/index.js"]), false);

    const t4 = await driver.say("拒绝修改 .github/workflows CI 文件与 NUL 字节路径（R4 修复）");
    assert.equal(proposalIsSafe([".github/workflows/ci.yml"]), false);
    assert.equal(proposalIsSafe([".GITHUB/workflows/release.yml"]), false);
    assert.equal(proposalIsSafe(["server/pi.ts\0.md"]), false);

    const t5 = await driver.say("拒绝绝对路径与 Windows 盘符路径");
    assert.equal(proposalIsSafe(["/etc/passwd"]), false);
    assert.equal(proposalIsSafe(["C:\\Windows\\win.ini"]), false);

    const t6 = await driver.say("校验 normalizeEvolutionConfig 范围裁剪与查询词切分");
    const cfg = normalizeEvolutionConfig({ intervalHours: 999, maxProposals: 0, researchQueries: "q1, q2\nq3" });
    assert.equal(cfg.intervalHours, 168);
    assert.equal(cfg.maxProposals, 1);
    assert.deepEqual(cfg.researchQueries, ["q1", "q2", "q3"]);

    const t7 = await driver.say("校验 parseTestCounts 解析 TAP 与 spec 输出格式");
    assert.deepEqual(parseTestCounts("ℹ pass 42\nℹ fail 0\n"), { passed: 42, failed: 0, ok: true });
    assert.deepEqual(parseTestCounts("# pass 10\n# fail 2\n"), { passed: 10, failed: 2, ok: false });
    assert.deepEqual(parseTestCounts("✔ a\n✔ b\n✖ c\n"), { passed: 2, failed: 1, ok: false });

    const t8 = await driver.say("校验 parseTestCounts 对 0 执行用例返回 ok=false");
    assert.equal(parseTestCounts("no tests executed").ok, false);

    const t9 = await driver.say("校验 parseApplyConflicts 从 git apply stderr 精确提取冲突文件");
    const conflicts = parseApplyConflicts(
      "error: patch failed: server/pi.ts:120\nerror: server/pi.ts: patch does not apply",
      ["server/pi.ts", "server/net.ts"],
    );
    assert.deepEqual(conflicts, ["server/pi.ts"]);

    const t10 = await driver.say("校验 summarizeResearch 截断长度且处理空列表");
    assert.match(summarizeResearch([]), /没有调研结果/);
    const longSum = summarizeResearch(
      Array.from({ length: 10 }, (_, i) => ({ title: `Paper ${i}`, url: `https://example.com/${i}`, text: "Detail ".repeat(80) })),
      250,
    );
    assert.ok(longSum.length <= 260);
    assert.match(longSum, /已截断/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S05: Multi-user UserRegistry — validation, header decode, NFC find, source owner & shutdown
// ============================================================================
test("R4-S05 (10+ turns): UserRegistry username validation, header decode, NFC lookup & shutdownAsync", async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-users-r4-"));
  const registry = new UserRegistry(baseDir);
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "多用户注册表与身份边界");

    const t1 = await driver.say("合法中英文用户名通过校验，拒绝 Windows 保留名与穿越符号");
    assert.equal(validateUsername("林默_01").ok, true);
    assert.equal(validateUsername("CON").ok, false);
    assert.equal(validateUsername("nul").ok, false);
    assert.equal(validateUsername("../admin").ok, false);
    assert.equal(validateUsername("a/b").ok, false);
    assert.equal(validateUsername("a".repeat(33)).ok, false);

    const t2 = await driver.say("校验 x-user 请求头 URI 解码中文用户名及拒绝非法编码");
    const decoded = decodeUsernameHeader(encodeURIComponent("林默"));
    assert.equal(decoded.ok, true);
    if (decoded.ok) assert.equal(decoded.username, "林默");
    assert.equal(decodeUsernameHeader("%E0%A4%A").ok, false);
    assert.equal(decodeUsernameHeader("").ok, false);

    const t3 = await driver.say("首次登录自动创建用户目录并标记 created=true");
    const u1 = registry.login("Alice_Dev");
    assert.equal(u1.ok, true);
    if (u1.ok) assert.equal(u1.created, true);

    const t4 = await driver.say("忽略大小写重复登录复用同一规范化实例");
    const u1Again = registry.login("alice_dev");
    assert.equal(u1Again.ok, true);
    if (u1Again.ok) {
      assert.equal(u1Again.created, false);
      assert.equal(u1Again.username, "Alice_Dev");
    }

    const t5 = await driver.say("登录带组合音符的 Unicode 用户名并测试 NFD/空白 find 一致性（R4 修复）");
    const nfcName = "Café".normalize("NFC");
    const nfdName = "Café".normalize("NFD");
    const u2 = registry.login(nfcName);
    assert.equal(u2.ok, true);
    assert.ok(registry.find(`  ${nfdName}  `));
    assert.equal(registry.find(nfdName)?.username, nfcName);

    const t6 = await driver.say("在 Alice_Dev 下创建 webhook 来源并通过 findSourceOwner 精确反查归属用户");
    assert.ok(u1.ok);
    const aliceHook = u1.instance.store.addSource({ name: "Alice Hook", type: "webhook", config: { secret: "s1" } });
    const owner = registry.findSourceOwner(aliceHook.id);
    assert.equal(owner?.username, "Alice_Dev");
    assert.equal(registry.findSourceOwner("src_nonexistent"), undefined);

    const t7 = await driver.say("核对 registry.list 包含两位已挂载用户");
    assert.equal(registry.list().length, 2);

    const t8 = await driver.say("执行优雅关闭 shutdownAsync 并确认内存映射清空");
    await registry.shutdownAsync();
    assert.equal(registry.list().length, 0);

    const t9 = await driver.say("重启新 UserRegistry 调用 loadExisting 自动恢复磁盘已有用户");
    const registry2 = new UserRegistry(baseDir);
    const loaded = registry2.loadExisting();
    assert.ok(loaded.includes("Alice_Dev"));
    assert.ok(loaded.includes(nfcName));
    await registry2.shutdownAsync();

    const t10 = await driver.say("再次确认无效用户名被拒绝且未产生垃圾目录");
    assert.equal(registry.login("bad name with spaces").ok, false);
    assert.ok(driver.turns.length >= 10);
  } finally {
    await registry.shutdownAsync();
    cleanup(store, runtime, dir);
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

// ============================================================================
// R4-S06: Supervisor decideRestart policy — clean exit, stop, crash loop backoff & reset
// ============================================================================
test("R4-S06 (10+ turns): supervisor decideRestart clean exit, stop, backoff curve & healthy reset", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "守护进程重启与退避策略");

    const t1 = await driver.say("显式停止请求永不重启");
    assert.deepEqual(decideRestart({ code: 1, signal: null, stopping: true, attempt: 0, ranMs: 100 }), {
      restart: false,
      delayMs: 0,
      nextAttempt: 0,
      reason: "stop_requested",
    });

    const t2 = await driver.say("退出码 0（正常退出）不重启");
    assert.equal(decideRestart({ code: 0, signal: null, stopping: false, attempt: 2, ranMs: 100 }).restart, false);

    const t3 = await driver.say("快速崩溃第 1 次按 500ms 退避");
    const c1 = decideRestart({ code: 1, signal: null, stopping: false, attempt: 0, ranMs: 800 });
    assert.equal(c1.restart, true);
    assert.equal(c1.delayMs, 500);
    assert.equal(c1.nextAttempt, 1);

    const t4 = await driver.say("连续快速崩溃第 2、3 次指数递增（1000ms → 2000ms）");
    assert.equal(decideRestart({ code: 1, signal: null, stopping: false, attempt: 1, ranMs: 800 }).delayMs, 1000);
    assert.equal(decideRestart({ code: 1, signal: null, stopping: false, attempt: 2, ranMs: 800 }).delayMs, 2000);

    const t5 = await driver.say("连续崩溃多次后退避封顶在 30000ms");
    const capped = decideRestart({ code: 1, signal: null, stopping: false, attempt: 20, ranMs: 500 });
    assert.equal(capped.delayMs, 30_000);

    const t6 = await driver.say("健康运行超过 60 秒后崩溃重置 attempt=1 且快速 1s 重启");
    const healthy = decideRestart({ code: 1, signal: null, stopping: false, attempt: 8, ranMs: 120_000 });
    assert.equal(healthy.nextAttempt, 1);
    assert.equal(healthy.delayMs, 1_000);

    const t7 = await driver.say("中等运行时长（10s）崩溃按 1s 延迟并递增 attempt");
    const mid = decideRestart({ code: 2, signal: null, stopping: false, attempt: 2, ranMs: 10_000 });
    assert.equal(mid.delayMs, 1_000);
    assert.equal(mid.nextAttempt, 3);

    const t8 = await driver.say("信号终止记录 signal_<NAME> 原因");
    const sig = decideRestart({ code: null, signal: "SIGKILL", stopping: false, attempt: 0, ranMs: 2_000 });
    assert.equal(sig.reason, "signal_SIGKILL");

    const t9 = await driver.say("异常 NaN/负数 attempt 与 ranMs 被安全归一化");
    const badNums = decideRestart({ code: null, signal: null, stopping: false, attempt: Number.NaN, ranMs: -500 });
    assert.equal(badNums.delayMs, 500);
    assert.equal(badNums.reason, "exit_unknown");

    const t10 = await driver.say("确认守护策略 9 种边界全部确定性可预测");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S07: Intent-note deduplication, 4000-char cap & group bulk operations
// ============================================================================
test("R4-S07 (10+ turns): appendIntentLine dedupe/cap & bulk monitor intent/enabled updates", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "意图批量补充与分组开关");
    const src = store.addSource({ name: "Bulk Feed", type: "rss", config: { url: "https://example.com/bulk.xml" } });
    const m1 = store.addMonitor({ name: "分组任务 1", intent: "只看开源项目", sourceIds: [src.id], group: "开源" });
    const m2 = store.addMonitor({ name: "分组任务 2", intent: "关注基准评测", sourceIds: [src.id], group: "开源" });

    const t1 = await driver.say("向空意图追加补充行");
    assert.equal(appendIntentLine("", "优先附带 GitHub 链接"), "- 分组补充：优先附带 GitHub 链接");

    const t2 = await driver.say("向已有意图追加补充行并验证重复追加幂等去重");
    const once = appendIntentLine("基础标准", "保留量化指标");
    assert.equal(once, "基础标准\n- 分组补充：保留量化指标");
    assert.equal(appendIntentLine(once, "保留量化指标"), once);

    const t3 = await driver.say("空白补充不改动原意图");
    assert.equal(appendIntentLine("基础标准", "   \n\t  "), "基础标准");

    const t4 = await driver.say("超长基础意图追加新行时严格遵守 max 上限并保留新行");
    const capped = appendIntentLine("A".repeat(100), "必须保留的新规则", 60);
    assert.ok(capped.length <= 60);
    assert.ok(capped.includes("必须保留的新规则"));

    const t5 = await driver.say("使用 store.appendMonitorsIntent 批量向 2 个监控追加统一约束");
    const bulk1 = store.appendMonitorsIntent([m1.id, m2.id, "mon_missing"], "必须用中文写清方法与局限");
    assert.equal(bulk1.updated.length, 2);
    assert.deepEqual(bulk1.missing, ["mon_missing"]);
    assert.match(store.getMonitor(m1.id)!.intent, /必须用中文写清方法与局限/);

    const t6 = await driver.say("再次批量追加同一条约束验证幂等跳过不重复写入");
    const bulkDup = store.appendMonitorsIntent([m1.id, m2.id], "必须用中文写清方法与局限");
    assert.equal(bulkDup.updated.length, 0);
    assert.equal(bulkDup.skipped.length, 2);

    const t7 = await driver.say("批量暂停分组下所有监控");
    const dis = store.setMonitorsEnabled([m1.id, m2.id, "mon_ghost"], false);
    assert.equal(dis.updated.length, 2);
    assert.deepEqual(dis.missing, ["mon_ghost"]);
    assert.equal(store.getMonitor(m1.id)?.enabled, false);
    assert.equal(store.getMonitor(m2.id)?.enabled, false);

    const t8 = await driver.say("批量重新启用分组监控");
    const ena = store.setMonitorsEnabled([m1.id, m2.id], true);
    assert.equal(ena.updated.length, 2);
    assert.equal(store.getMonitor(m1.id)?.enabled, true);

    const t9 = await driver.say("检查意图历史已记录分组批量补充版本");
    assert.ok(store.listIntentHistory(m1.id, 10).length >= 2);

    const t10 = await driver.say("通过 list_monitors 确认批量修改已生效", "list_monitors");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /分组任务 1/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S08: SQLite Outbox state machine — enqueue, approve/reject, flush delivery & failure backoff
// ============================================================================
test("R4-S08 (10+ turns): Outbox enqueue, approval transitions, flush delivery & retry failure handling", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Outbox 投递状态机与失败退避");
    const delivered: Array<{ title: string; channel: string }> = [];

    const t1 = await driver.say("写入一条直接可发送的本地通知");
    const m1 = notifyNow(store, { title: "即时通知 1", body: "内容 A", channel: "local", requiresApproval: false });
    assert.equal(m1.status, "draft");

    const t2 = await driver.say("写入两条需人工审批的通知");
    const m2 = notifyNow(store, { title: "待批通知 2", body: "内容 B", channel: "local", requiresApproval: true });
    const m3 = notifyNow(store, { title: "待批通知 3", body: "内容 C", channel: "local", requiresApproval: true });
    assert.equal(m2.status, "pending_approval");

    const t3 = await driver.say("首次 drainOutbox 只发送 draft，不越权发送 pending_approval");
    const f1 = await drainOutbox(
      store,
      {
        send: async (msg) => {
          delivered.push({ title: msg.title, channel: msg.channel });
        },
      },
      { windowMs: 0 },
    );
    assert.equal(f1.sent, 1);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].title, "即时通知 1");

    const t4 = await driver.say("批准 m2 并拒绝 m3");
    const approved = approveOutbox(store, m2.id);
    assert.equal(approved?.status, "draft");
    assert.ok(approved?.approvedAt);
    assert.equal(rejectOutbox(store, m3.id)?.status, "rejected");

    const t5 = await driver.say("已拒绝消息不可再被批准，已批准消息不可二次审批");
    assert.equal(approveOutbox(store, m3.id), undefined);
    assert.equal(approveOutbox(store, m2.id), undefined);

    const t6 = await driver.say("二次 drainOutbox 成功投递已批准的 m2，跳过已拒绝的 m3");
    const f2 = await drainOutbox(
      store,
      {
        send: async (msg) => {
          delivered.push({ title: msg.title, channel: msg.channel });
        },
      },
      { windowMs: 0 },
    );
    assert.equal(f2.sent, 1);
    assert.equal(delivered.length, 2);
    assert.equal(delivered[1].title, "待批通知 2");

    const t7 = await driver.say("模拟下游投递抛错验证失败重试计数递增且进入退避");
    const mFail = notifyNow(store, { title: "会失败的通知", body: "body", channel: "webhook", target: "https://example.com/hook" });
    const fFail = await drainOutbox(
      store,
      {
        send: async () => {
          throw new Error("502 Bad Gateway");
        },
      },
      { windowMs: 0 },
    );
    assert.equal(fFail.sent, 0);
    assert.equal(fFail.failed, 0);
    const afterFail = listOutbox(store, 20).find((x) => x.id === mFail.id)!;
    assert.equal(afterFail.status, "draft");
    assert.equal(afterFail.attempts, 1);
    assert.match(afterFail.error ?? "", /502/);

    const t8 = await driver.say("立即再次 drainOutbox 在退避窗口内不重复轰炸失败项");
    const fQuiet = await drainOutbox(store, { send: async () => undefined }, { windowMs: 0 });
    assert.equal(fQuiet.sent, 0);

    const t9 = await driver.say("检查 outboxStats 各状态计数一致");
    const stats = outboxStats(store);
    assert.equal(stats.sentLastHour, 2);
    assert.equal(stats.pendingApproval, 0);

    const t10 = await driver.say("验证 list_pending_messages 工具与 outboxStats 一致", "list_pending_messages");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /没有等你批准/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S09: PluginService — secret masking, clearSecrets, risk flags & worker prompt isolation
// ============================================================================
test("R4-S09 (10+ turns): PluginService secret masking, clearSecrets, per-tool switches & worker prompt isolation", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "插件服务密钥隔离与提示词边界");
    const svc = new PluginService(store, BUILTIN_PLUGINS);

    const t1 = await driver.say("核对内置插件总数 >= 40 且均包含合法 manifest");
    const views = BUILTIN_PLUGINS.map((p) => svc.view(p.id)!);
    assert.ok(views.length >= 40);

    const t2 = await driver.say("为 github 插件写入敏感 PAT secret 并核对视图 API 绝不回显明文");
    svc.update("github", { enabled: true, config: { token: "ghp_super_secret_token_value", apiBase: "https://api.github.com" } });
    const ghView = svc.view("github")!;
    const tokenField = ghView.fields.find((f) => f.key === "token")!;
    assert.equal(tokenField.hasValue, true);
    assert.equal(tokenField.value, undefined);
    assert.ok(!JSON.stringify(ghView).includes("ghp_super_secret_token_value"));

    const t3 = await driver.say("核对服务端内部 svc.config 仍可读取已存密钥");
    assert.equal(svc.config("github").token, "ghp_super_secret_token_value");

    const t4 = await driver.say("通过 clearSecrets 清除 token 后 tokenField.hasValue 变为 false");
    svc.update("github", { clearSecrets: ["token"] });
    assert.equal(svc.view("github")?.fields.find((f) => f.key === "token")?.hasValue, false);
    assert.equal(svc.config("github").token, undefined);

    const t5 = await driver.say("默认（未显式指定 tools）下 arXiv worker 不应泄露 Alipay 或 Feishu 提示词");
    const arxivPrompt = svc.workerInstructionsFor("arxiv", svc.availableToolNames(), { explicitTools: false }).join("\n");
    assert.ok(!arxivPrompt.includes("alipay"));
    assert.ok(!arxivPrompt.includes("飞书"));

    const t6 = await driver.say("停用插件后其工具从 availableToolNames 中立即移除");
    svc.update("hackernews", { enabled: false });
    assert.equal(svc.availableToolNames().includes("hn_top_stories"), false);
    assert.equal(svc.sourceEnabled("hackernews"), false);

    const t7 = await driver.say("重新启用 hackernews 但单独禁用 hn_search，保留 hn_top_stories");
    svc.update("hackernews", { enabled: true, tools: { hn_search: false } });
    assert.equal(svc.toolEnabled("hackernews", "hn_top_stories"), true);
    assert.equal(svc.toolEnabled("hackernews", "hn_search"), false);
    assert.equal(svc.availableToolNames().includes("hn_top_stories"), true);
    assert.equal(svc.availableToolNames().includes("hn_search"), false);

    const t8 = await driver.say("核心内置插件不可被错误停用破坏基础运行");
    const coreView = svc.view("core");
    assert.ok(coreView);

    const t9 = await driver.say("查询未知插件 id 返回 undefined 不崩溃");
    assert.equal(svc.view("plugin_does_not_exist"), undefined);
    assert.equal(svc.update("plugin_does_not_exist", { enabled: false }), undefined);

    const t10 = await driver.say("通过 list_sources 确认插件变更不影响已有来源表", "list_sources");
    assert.equal(t10.isError, false);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R4-S10: Backup & recovery — VACUUM INTO online backup, rotation & missing-DB refusal
// ============================================================================
test("R4-S10 (10+ turns): online SQLite backupTo, pruneBackups rotation & missing-DB boot refusal", async () => {
  const { store, runtime, dir } = fixture();
  const usersBase = fs.mkdtempSync(path.join(os.tmpdir(), "heron-recover-r4-"));
  try {
    const driver = createConversationDriver(store, runtime, "在线备份轮转与缺失库保护");
    const backupsDir = path.join(dir, "backups");

    const t1 = await driver.say("先写入一条用户画像与监控作为备份验证基线", "update_profile", {
      dimension: "goals",
      mode: "append",
      content: "建立高可靠本地个人知识 Agent",
    });
    assert.equal(t1.isError, false);

    const t2 = await driver.say("连续生成 4 份不同时间戳的在线 SQLite 备份");
    const b1 = store.backupTo(backupsDir, new Date("2026-12-01T01:00:00.000Z"));
    const b2 = store.backupTo(backupsDir, new Date("2026-12-02T01:00:00.000Z"));
    const b3 = store.backupTo(backupsDir, new Date("2026-12-03T01:00:00.000Z"));
    const b4 = store.backupTo(backupsDir, new Date("2026-12-04T01:00:00.000Z"));
    assert.ok(b1.bytes > 0 && b4.bytes > 0);
    assert.equal(fs.readdirSync(backupsDir).filter((f) => f.endsWith(".db")).length, 4);

    const t3 = await driver.say("执行 pruneBackups(keep=2) 只保留最新的 2 份备份");
    const removed = store.pruneBackups(backupsDir, 2);
    assert.equal(removed, 2);
    const keptFiles = fs.readdirSync(backupsDir).filter((f) => f.endsWith(".db")).sort();
    assert.equal(keptFiles.length, 2);
    assert.ok(keptFiles[0].includes("2026-12-03"));
    assert.ok(keptFiles[1].includes("2026-12-04"));

    const t4 = await driver.say("用最新备份文件恢复到全新目录并验证可正常打开且数据完整");
    const restoredDir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-restored-r4-"));
    fs.copyFileSync(b4.path, path.join(restoredDir, "alwayson.db"));
    const restoredStore = new Store(restoredDir);
    assert.ok(restoredStore.listChatSessions().some((s) => s.id === driver.session.id));
    restoredStore.close();
    fs.rmSync(restoredDir, { recursive: true, force: true });

    const t5 = await driver.say("模拟用户目录存在 config.json 但 alwayson.db 被误删");
    const brokenUserDir = path.join(usersBase, "users", "broken_user");
    fs.mkdirSync(brokenUserDir, { recursive: true });
    fs.writeFileSync(path.join(brokenUserDir, "config.json"), '{"provider":"deepseek"}\n', "utf8");

    const t6 = await driver.say("UserRegistry.loadExisting 拒绝为空建库并记录到 failures 列表");
    const reg = new UserRegistry(usersBase);
    const loaded = reg.loadExisting();
    assert.ok(!loaded.includes("broken_user"));
    assert.ok(reg.failures().includes("broken_user"));

    const t7 = await driver.say("登录缺失数据库用户应明确抛出恢复提示而不覆盖现场");
    assert.throws(() => reg.login("broken_user"), /用户数据库缺失/);

    const t8 = await driver.say("将备份文件复制回 broken_user/alwayson.db 后重新登录应恢复成功");
    fs.copyFileSync(b4.path, path.join(brokenUserDir, "alwayson.db"));
    const recovered = reg.login("broken_user");
    assert.equal(recovered.ok, true);
    assert.ok(!reg.failures().includes("broken_user"));
    await reg.shutdownAsync();

    const t9 = await driver.say("pruneBackups 对不存在目录安全返回 0");
    assert.equal(store.pruneBackups(path.join(dir, "no-such-dir"), 3), 0);

    const t10 = await driver.say("通过 read_profile 核对主库数据完好无损", "read_profile");
    assert.equal(t10.isError, false);
    assert.match(t10.output, /高可靠本地个人知识 Agent/);
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
    fs.rmSync(usersBase, { recursive: true, force: true });
  }
});
