import test from "node:test";
import assert from "node:assert/strict";
import { Agent } from "@earendil-works/pi-agent-core";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { chatTools, chatSystemPrompt } from "../server/pi.js";
import { createDefaultState } from "../server/store.js";
import type { Source } from "../server/types.js";

test("Chat agent can call create_monitor with a scoped tool", async () => {
  const state = createDefaultState();
  let created: { name: string; intent: string; sourceIds: string[] } | undefined;

  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: (input) => {
      created = input;
      return {
        id: "monitor-test",
        name: input.name,
        intent: input.intent,
        sourceIds: input.sourceIds,
        enabled: true,
        createdAt: new Date().toISOString(),
        volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
      };
    },
    addSource: () => {
      throw new Error("not used");
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: () => undefined,
  });

  const faux = fauxProvider({ tokensPerSecond: 1000 });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();

  const agent = new Agent({
    initialState: {
      systemPrompt: "Use create_monitor when the user asks to monitor something.",
      model,
      tools,
      thinkingLevel: "off",
    },
    streamFn: models.streamSimple.bind(models),
  });

  faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall("create_monitor", {
          name: "测试 Monitor",
          intent: "只要高质量论文",
          sourceIds: ["arxiv-ai"],
        }),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage([fauxText("已创建。")]),
  ]);

  await agent.prompt("帮我监控 arXiv");
  assert.ok(created, "create_monitor was called");
  assert.equal(created.name, "测试 Monitor");
  assert.deepEqual(created.sourceIds, ["arxiv-ai"]);
});

test("chat tools list connectors and create platform webhook sources", async () => {
  const state = createDefaultState();
  let added: Source | undefined;
  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: () => {
      throw new Error("not used");
    },
    addSource: (input) => {
      added = {
        id: "src_webhook",
        name: input.name,
        type: input.type,
        config: input.config,
        seen: [],
      };
      return added;
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: () => undefined,
  });

  const list = tools.find((item) => item.name === "list_connectors");
  assert.ok(list);
  const listResult = (await list.execute("call-1", {})) as { content: Array<{ text: string }> };
  assert.match(listResult.content[0].text, /feishu/);
  assert.match(listResult.content[0].text, /slack/);

  const add = tools.find((item) => item.name === "add_webhook_source");
  assert.ok(add);
  const addResult = (await add.execute("call-2", { name: "Slack Hook", platform: "slack" })) as {
    content: Array<{ text: string }>;
  };
  assert.ok(added);
  assert.equal(added.type, "slack");
  assert.match(added.config.secret ?? "", /^[a-f0-9]{48}$/);
  assert.match(addResult.content[0].text, /api\/hooks/);

  const prompt = chatSystemPrompt(state);
  assert.match(prompt, /同事发消息/);
  assert.match(prompt, /个人微信|personal WeChat/);
});

test("create_monitor can provision its own source instead of asking the user first", async () => {
  const state = createDefaultState();
  let addedSource: Source | undefined;
  let createdInput: { sourceIds: string[]; intent: string } | undefined;

  const tools = chatTools({
    getState: () => state,
    save: () => {},
    addSource: (input) => {
      addedSource = { id: "src_new", name: input.name, type: input.type, config: input.config };
      state.sources.push(addedSource);
      return addedSource;
    },
    createMonitor: (input) => {
      createdInput = { sourceIds: input.sourceIds, intent: input.intent };
      return {
        id: "mon_new",
        name: input.name,
        intent: input.intent,
        sourceIds: input.sourceIds,
        enabled: true,
        createdAt: new Date().toISOString(),
        volume: (input.volume as never) ?? ({ mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 } as never),
        output: { channel: "local", notify: "always" },
      } as never;
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: () => undefined,
  });

  const create = tools.find((item) => item.name === "create_monitor")!;
  const result = (await create.execute("call-1", {
    name: "Agent 论文",
    intent: "只挑 agent 相关论文",
    source: { type: "rss", url: "https://example.com/feed.xml", name: "Example Feed" },
  })) as { content: Array<{ text: string }>; isError?: boolean };

  assert.notEqual(result.isError, true, "creation succeeds");
  assert.ok(addedSource, "the source is created on the fly");
  assert.equal(addedSource.type, "rss");
  assert.equal(addedSource.config.url, "https://example.com/feed.xml");
  assert.deepEqual(createdInput?.sourceIds, ["src_new"]);

  const rejected = (await create.execute("call-2", {
    name: "坏来源",
    intent: "i",
    source: { type: "rss", url: "ftp://example.com/feed" },
  })) as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /http/);

  const noSource = (await create.execute("call-3", { name: "空", intent: "i" })) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.equal(noSource.isError, true);
  assert.match(noSource.content[0].text, /来源/);
});

test("chat can list and decide pending outbox messages", async () => {
  const state = createDefaultState();
  const decisions: Array<{ id: string; approve: boolean }> = [];

  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: () => {
      throw new Error("not used");
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    addSource: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [
      {
        id: "out_1",
        title: "线上事故监控",
        channel: "local",
        body: "- 事故：结账延迟超过 5 秒",
        createdAt: "2026-11-27T00:00:00.000Z",
      },
    ],
    decideApproval: (id, approve) => {
      decisions.push({ id, approve });
      return id === "out_1" ? { id, status: approve ? "draft" : "rejected" } : undefined;
    },
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: () => undefined,
  });

  const list = tools.find((item) => item.name === "list_pending_messages")!;
  const listed = (await list.execute("call-1", {})) as { content: Array<{ text: string }> };
  assert.match(listed.content[0].text, /线上事故监控/);
  assert.match(listed.content[0].text, /结账延迟/);
  assert.match(listed.content[0].text, /out_1/, "the exact id must be in the list output");

  const decide = tools.find((item) => item.name === "decide_message")!;
  const approved = (await decide.execute("call-2", { id: "out_1", decision: "approve" })) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  assert.notEqual(approved.isError, true);
  assert.match(approved.content[0].text, /已批准/);
  assert.deepEqual(decisions, [{ id: "out_1", approve: true }]);

  const rejected = (await decide.execute("call-3", { id: "out_1", decision: "reject" })) as {
    content: Array<{ text: string }>;
  };
  assert.match(rejected.content[0].text, /已拒绝/);

  const unknown = (await decide.execute("call-4", { id: "nope", decision: "approve" })) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /不在待审批状态/);
});

test("chat can read and update the five-dimension profile", async () => {
  const state = createDefaultState();
  const writes: Array<{ dimension: string; mode: string; content: string }> = [];
  let profile = "# PROFILE.md\n## 身份与场景\n- 角色：产品经理";

  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: () => {
      throw new Error("not used");
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    addSource: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile }),
    updateProfile: (dimension, mode, content) => {
      writes.push({ dimension, mode, content });
      profile = `${profile}\n- ${content}`;
      return profile;
    },
    buildDigest: () => "",
    getTask: () => undefined,
  });

  const read = tools.find((item) => item.name === "read_profile")!;
  const readResult = (await read.execute("call-1", {})) as { content: Array<{ text: string }> };
  assert.match(readResult.content[0].text, /产品经理/);

  const update = tools.find((item) => item.name === "update_profile")!;
  const appended = (await update.execute("call-2", {
    dimension: "output",
    mode: "append",
    content: "喜欢先给结论",
  })) as { content: Array<{ text: string }>; isError?: boolean };
  assert.notEqual(appended.isError, true);
  assert.deepEqual(writes, [{ dimension: "output", mode: "append", content: "喜欢先给结论" }]);

  const empty = (await update.execute("call-3", { dimension: "output", mode: "append", content: "  " })) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  assert.equal(empty.isError, true);

  const bad = (await update.execute("call-4", { dimension: "nope", mode: "append", content: "x" })) as {
    isError?: boolean;
  };
  assert.equal(bad.isError, true);
});

test("get_task returns one stored result without a transcript", async () => {
  const state = createDefaultState();
  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: () => {
      throw new Error("not used");
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    addSource: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: (id) =>
      id === "task_1"
        ? ({
            id: "task_1",
            title: "Agentic RAG",
            url: "https://example.com/a",
            sourceId: "arxiv-ai",
            sourceName: "arXiv",
            externalId: "a",
            status: "done",
            summary: "结论：有效",
            createdAt: "2026-11-27T00:00:00.000Z",
            finishedAt: "2026-11-27T01:00:00.000Z",
          } as never)
        : undefined,
  });

  const getTask = tools.find((item) => item.name === "get_task")!;
  const found = (await getTask.execute("call-1", { id: "task_1" })) as { content: Array<{ text: string }>; isError?: boolean };
  assert.notEqual(found.isError, true);
  assert.match(found.content[0].text, /Agentic RAG/);
  assert.match(found.content[0].text, /结论：有效/);
  assert.match(found.content[0].text, /不包含运行过程/);

  const missing = (await getTask.execute("call-2", { id: "task_x" })) as { content: Array<{ text: string }>; isError?: boolean };
  assert.equal(missing.isError, true);
});

test("daily_digest returns the generated summary", async () => {
  const state = createDefaultState();
  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: () => {
      throw new Error("not used");
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    addSource: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: (date) => `# 今日摘要（${date ?? "today"}）`,
    getTask: () => undefined,
  });

  const digest = tools.find((item) => item.name === "daily_digest")!;
  const result = (await digest.execute("call-1", {})) as { content: Array<{ text: string }> };
  assert.match(result.content[0].text, /今日摘要（today）/);
  const dated = (await digest.execute("call-2", { date: "2026-11-26" })) as { content: Array<{ text: string }> };
  assert.match(dated.content[0].text, /今日摘要（2026-11-26）/);
});

test("update_monitor changes delivery policy and validates ids", async () => {
  const state = createDefaultState();
  state.monitors.push({
    id: "mon_1",
    name: "旧监控",
    intent: "旧意图",
    sourceIds: ["arxiv-ai"],
    enabled: true,
    createdAt: "2026-11-26T00:00:00.000Z",
    volume: { mode: "rate_limited", minIntervalMinutes: 60, topK: 1, maxTasksPerDay: 20 },
  });

  const patches: Array<Record<string, unknown>> = [];
  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: () => {
      throw new Error("not used");
    },
    addSource: () => {
      throw new Error("not used");
    },
    updateMonitor: (id, patch) => {
      assert.equal(id, "mon_1");
      patches.push(patch as Record<string, unknown>);
      return {
        ...state.monitors[0],
        ...patch,
        output: { channel: "local", notify: "approval" },
      } as never;
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: () => undefined,
  });

  const update = tools.find((item) => item.name === "update_monitor");
  assert.ok(update);
  const result = (await update.execute("call-1", {
    id: "mon_1",
    output: { channel: "local", notify: "approval" },
  })) as { content: Array<{ text: string }>; isError?: boolean };

  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0].output, { channel: "local", notify: "approval" });
  assert.match(result.content[0].text, /发送前需要你点一下批准/);

  const missing = (await update.execute("call-2", { id: "nope" })) as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /找不到 Monitor/);

  const prompt = chatSystemPrompt(state);
  assert.match(prompt, /应用内结果列表/);
});

test("chat can report Feishu state and save the non-secret half of the setup", async () => {
  const state = createDefaultState();
  let status: {
    configured: boolean;
    appId?: string;
    hasSecret: boolean;
    defaultChatId?: string;
    transport: "ws" | "poll" | "off";
    mode: "auto" | "ws" | "poll";
    connected: boolean;
    lastEventAt?: string;
    lastError?: string;
    chats: number;
  } = {
    configured: false,
    hasSecret: false,
    transport: "off",
    mode: "auto",
    connected: false,
    chats: 0,
  };
  const patches: Array<Record<string, unknown>> = [];

  const tools = chatTools({
    getState: () => state,
    save: () => {},
    createMonitor: () => {
      throw new Error("not used");
    },
    updateMonitor: () => {
      throw new Error("not used");
    },
    addSource: () => {
      throw new Error("not used");
    },
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: "" }),
    updateProfile: () => "",
    buildDigest: () => "",
    getTask: () => undefined,
    feishuStatus: () => status,
    feishuConfigure: (patch) => {
      patches.push(patch as Record<string, unknown>);
      if (typeof patch.appId === "string") status = { ...status, configured: true, appId: patch.appId };
      if (patch.mode) status = { ...status, mode: patch.mode };
      return { configured: status.configured, hasSecret: status.hasSecret };
    },
  });

  const statusTool = tools.find((item) => item.name === "feishu_status");
  assert.ok(statusTool);
  const before = (await statusTool.execute("call-1", {})) as { content: Array<{ text: string }> };
  assert.match(before.content[0].text, /设置 → 飞书/);

  const configure = tools.find((item) => item.name === "feishu_configure");
  assert.ok(configure);
  const saved = (await configure.execute("call-2", { appId: "cli_demo", mode: "ws" })) as {
    content: Array<{ text: string }>;
  };
  assert.deepEqual(patches[0], { appId: "cli_demo", mode: "ws" });
  assert.match(saved.content[0].text, /App Secret/);
  assert.match(saved.content[0].text, /设置 → 飞书/);

  status = { ...status, hasSecret: true, transport: "ws", connected: true, chats: 3 };
  const after = (await statusTool.execute("call-3", {})) as { content: Array<{ text: string }> };
  assert.match(after.content[0].text, /长连接已连接/);
  assert.match(after.content[0].text, /cli_demo/);

  const empty = (await configure.execute("call-4", {})) as { isError?: boolean };
  assert.equal(empty.isError, true);
});
