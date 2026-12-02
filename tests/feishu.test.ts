import test from "node:test";
import assert from "node:assert/strict";
import { FeishuClient, messageText, messageToItem, parseFeishuDocUrl, parseMentions, type FeishuMessage } from "../server/feishu.js";
import { runFeishuTool, parseFeishuTarget } from "../server/feishu-tools.js";
import { createNotifier } from "../server/outbox.js";
import { normalizeMonitorOutput } from "../server/store.js";
import type { FeishuService } from "../server/feishu-service.js";

type Handler = (url: string, init?: RequestInit) => Promise<Response> | Response;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function clientWith(handler: Handler, options: { now?: () => number } = {}): { client: FeishuClient; urls: string[]; bodies: unknown[] } {
  const urls: string[] = [];
  const bodies: unknown[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input));
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return handler(String(input), init);
  }) as typeof fetch;
  return { client: new FeishuClient({ appId: "cli_test", appSecret: "secret" }, { fetchImpl, ...options }), urls, bodies };
}

const tokenResponse = () => json({ code: 0, msg: "ok", tenant_access_token: "t-token", expire: 7200 });

test("messageText flattens text and post bodies", () => {
  assert.equal(messageText("text", JSON.stringify({ text: "早上好" })), "早上好");
  const post = JSON.stringify({
    title: "周报",
    content: [[{ tag: "text", text: "第一段" }, { tag: "a", text: "链接", href: "https://x" }]],
  });
  assert.equal(messageText("post", post), "周报\n第一段链接");
  assert.equal(messageText("image", JSON.stringify({ image_key: "k" })), "[图片]");
  assert.equal(messageText("file", JSON.stringify({ file_name: "报表.xlsx" })), "[文件] 报表.xlsx");
});

test("a message becomes one deduped inbox item that names its sender", () => {
  const message: FeishuMessage = {
    messageId: "om_1",
    chatId: "oc_1",
    createTime: 1764000000000,
    msgType: "text",
    text: "部署失败了，谁看一下",
    senderType: "user",
    senderId: "ou_1",
    senderName: "张三",
  };
  const item = messageToItem(message, { chatId: "oc_1", name: "运维群" });
  assert.equal(item?.externalId, "om_1");
  assert.equal(item?.title, "部署失败了，谁看一下");
  assert.match(item?.abstract ?? "", /运维群/);
  assert.match(item?.abstract ?? "", /张三：部署失败了/, "the monitor has to know who is asking");
  assert.equal(item?.publishedAt, new Date(1764000000000).toISOString());

  // Without a resolved name the raw open_id still identifies the sender.
  const unnamed = messageToItem({ ...message, senderName: undefined, senderId: "ou_9" });
  assert.match(unnamed?.abstract ?? "", /ou_9：/);
});

test("sender names are looked up once and cached", async () => {
  let lookups = 0;
  const { client } = clientWith((url) => {
    if (url.includes("tenant_access_token")) return tokenResponse();
    if (url.includes("/contact/v3/users/")) {
      lookups += 1;
      return json({ code: 0, data: { user: { name: "李四" } } });
    }
    return json({ code: 0, data: {} });
  });
  assert.equal(await client.userName("ou_1"), "李四");
  assert.equal(await client.userName("ou_1"), "李四");
  assert.equal(lookups, 1);
});

test("mentions are resolved into names and the owner flag", () => {
  const message: FeishuMessage = {
    messageId: "om_2",
    chatId: "oc_1",
    createTime: 1_764_000_000_000,
    msgType: "text",
    text: "@张三 帮我看下这个",
    senderType: "user",
    senderId: "ou_other",
    senderName: "李四",
    mentions: [{ id: "ou_owner", name: "张三" }],
  };
  const mine = messageToItem(message, { chatId: "oc_1", name: "运维群" }, { ownerOpenId: "ou_owner", ownerName: "老王" });
  assert.match(mine?.abstract ?? "", /李四（@了我）：/, "the model must be able to tell it was mentioned");

  // The owner's own message is labelled as such, not by open_id.
  const fromOwner = messageToItem({ ...message, senderId: "ou_owner", mentions: [] }, undefined, {
    ownerOpenId: "ou_owner",
    ownerName: "老王",
  });
  assert.match(fromOwner?.abstract ?? "", /老王：/, "the owner speaks as themselves");

  const everyone = messageToItem({ ...message, mentions: [], mentionAll: true }, undefined, { ownerOpenId: "ou_owner" });
  assert.match(everyone?.abstract ?? "", /@了所有人/);
});

test("mention placeholders become names", () => {
  const parsed = parseMentions(
    [{ key: "@_user_1", id: { open_id: "ou_1" }, name: "张三" }],
    "@_user_1 看一下",
  );
  assert.equal(parsed.text, "@张三 看一下");
  assert.deepEqual(parsed.mentions, [{ id: "ou_1", name: "张三" }]);
  assert.equal(parsed.mentionAll, false);

  const all = parseMentions([{ key: "all", id: { user_id: "all" }, name: "所有人" }], "@_all 开会了");
  assert.equal(all.mentionAll, true);
  assert.match(all.text, /@所有人/);
});

test("a missing contact scope degrades to no name instead of an error", async () => {
  const { client } = clientWith((url) => {
    if (url.includes("tenant_access_token")) return tokenResponse();
    return json({ code: 99991672, msg: "no permission" });
  });
  assert.equal(await client.userName("ou_2"), undefined);
});

test("tenant token is cached across calls", async () => {
  let tokenCalls = 0;
  const { client } = clientWith((url) => {
    if (url.includes("tenant_access_token")) {
      tokenCalls += 1;
      return tokenResponse();
    }
    return json({ code: 0, data: { items: [{ chat_id: "oc_1", name: "群" }] } });
  });
  await client.listChats();
  await client.listChats();
  assert.equal(tokenCalls, 1);
});

test("an expired token refreshes once and retries the call", async () => {
  let tokenCalls = 0;
  let chatCalls = 0;
  const { client } = clientWith((url) => {
    if (url.includes("tenant_access_token")) {
      tokenCalls += 1;
      return tokenResponse();
    }
    chatCalls += 1;
    if (chatCalls === 1) return json({ code: 99991663, msg: "token expired" });
    return json({ code: 0, data: { items: [] } });
  });
  const chats = await client.listChats();
  assert.deepEqual(chats, []);
  assert.equal(tokenCalls, 2, "one refresh after the expired-token error");
  assert.equal(chatCalls, 2);
});

test("a permission error explains what to fix", async () => {
  const { client } = clientWith((url) => {
    if (url.includes("tenant_access_token")) return tokenResponse();
    return json({ code: 99991672, msg: "no permission" });
  });
  await assert.rejects(() => client.listChats(), /权限管理/);
});

test("a missing group-message scope names the exact scope", async () => {
  const { client } = clientWith((url) => {
    if (url.includes("tenant_access_token")) return tokenResponse();
    return json({ code: 230027, msg: "Lack of necessary permissions, ext=need scope: im:message.group_msg" });
  });
  await assert.rejects(() => client.listMessages("oc_1", {}), /im:message\.group_msg/);
});

test("sendText posts the Feishu text envelope", async () => {
  const { client, urls, bodies } = clientWith((url) => {
    if (url.includes("tenant_access_token")) return tokenResponse();
    return json({ code: 0, data: { message_id: "om_sent" } });
  });
  const messageId = await client.sendText("oc_1", "你好");
  assert.equal(messageId, "om_sent");
  assert.match(urls.at(-1) ?? "", /receive_id_type=chat_id/);
  assert.deepEqual(bodies.at(-1), {
    receive_id: "oc_1",
    msg_type: "text",
    content: JSON.stringify({ text: "你好" }),
  });
});

test("listMessages normalises create_time and body content", async () => {
  const { client } = clientWith((url) => {
    if (url.includes("tenant_access_token")) return tokenResponse();
    return json({
      code: 0,
      data: {
        items: [
          {
            message_id: "om_1",
            chat_id: "oc_1",
            create_time: "1764000000000",
            msg_type: "text",
            body: { content: JSON.stringify({ text: "第一行\n第二行" }) },
            sender: { id: "ou_1", sender_type: "user" },
          },
        ],
        has_more: false,
      },
    });
  });
  const result = await client.listMessages("oc_1", { startTime: 1764000000000 });
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].text, "第一行\n第二行");
  assert.equal(result.messages[0].createTime, 1764000000000);
  assert.equal(result.messages[0].senderType, "user");
});

test("doc URLs are parsed into a kind and token", () => {
  assert.deepEqual(parseFeishuDocUrl("https://x.feishu.cn/docx/ABC123"), { kind: "docx", token: "ABC123" });
  assert.deepEqual(parseFeishuDocUrl("https://x.feishu.cn/wiki/XYZ789"), { kind: "wiki", token: "XYZ789" });
  assert.equal(parseFeishuDocUrl("https://example.com/nope"), undefined);
  assert.deepEqual(parseFeishuTarget("https://x.feishu.cn/base/BASC_TOKEN?table=tblABC"), {
    kind: "base",
    token: "BASC_TOKEN",
    tableId: "tblABC",
    sheetId: undefined,
  });
});

test("monitor output accepts a feishu chat and rejects an empty one", () => {
  assert.deepEqual(normalizeMonitorOutput({ channel: "feishu", chatId: "oc_1", notify: "always" }), {
    channel: "feishu",
    chatId: "oc_1",
    notify: "always",
  });
  assert.deepEqual(normalizeMonitorOutput({ channel: "feishu", notify: "always" }), {
    channel: "local",
    notify: "always",
  });
});

test("the outbox delivers feishu messages through the injected sender", async () => {
  const sent: Array<{ chatId: string; text: string }> = [];
  const notifier = createNotifier({
    dir: "",
    feishu: async (chatId, text) => {
      sent.push({ chatId, text });
    },
  });
  await notifier.send({ channel: "feishu", target: "oc_9", title: "标题", body: "内容" });
  assert.deepEqual(sent, [{ chatId: "oc_9", text: "标题\n内容" }]);

  const broken = createNotifier({ dir: "" });
  await assert.rejects(async () => {
    await broken.send({ channel: "feishu", target: "oc_9", title: "t", body: "b" });
  }, /还没有配置飞书应用/);
});

// ---------------------------------------------------------------- tools

function fakeService(overrides: Partial<Record<string, unknown>> = {}): FeishuService {
  const client = {
    async documentRawContent(id: string) {
      return `文档 ${id} 的正文`;
    },
    async listDocumentBlocks() {
      return [{ blockId: "blk1", blockType: 2, text: "第一段" }];
    },
    async appendDocumentText() {},
    async createDocument(title: string) {
      return { documentId: "doc_new", title, url: "https://x.feishu.cn/docx/doc_new" };
    },
    async resolveWikiNode() {
      return { objToken: "doc_from_wiki", objType: "docx" };
    },
    async listBitableTables() {
      return [{ tableId: "tbl1", name: "任务" }];
    },
    async searchBitableRecords() {
      return { records: [{ recordId: "rec1", fields: { 名称: "甲" } }], hasMore: false, total: 1 };
    },
    async createBitableRecords() {
      return ["rec_new"];
    },
    async updateBitableRecord() {},
    async listSheets() {
      return [{ sheetId: "s1", title: "Sheet1", rowCount: 10 }];
    },
    async readSheetRange() {
      return [["a", "b"], ["c", "d"]];
    },
    async appendSheetRows() {
      return "s1!A3:B3";
    },
    async writeSheetRange() {},
    async listMessages() {
      return { messages: [], hasMore: false };
    },
    async sendText(chatId: string) {
      return ` om_${chatId} `;
    },
    async replyText() {
      return "om_reply";
    },
  };
  return {
    config: () => ({}),
    client: () => client,
    listChats: async () => [{ chatId: "oc_1", name: "群" }],
    sendText: async (chatId: string, text: string) => ({ chatId: chatId || "oc_default", messageId: "om_x", text }),
    ...overrides,
  } as unknown as FeishuService;
}

test("feishu_doc reads, appends and resolves wiki links", async () => {
  const read = await runFeishuTool(fakeService(), "feishu_doc", { action: "read", documentId: "doc_1" });
  assert.equal(read.isError, false);
  assert.match(read.content[0].text, /文档 doc_1 的正文/);

  const append = await runFeishuTool(fakeService(), "feishu_doc", {
    action: "append",
    url: "https://x.feishu.cn/wiki/WIKI1",
    text: "新增一段",
  });
  assert.equal(append.isError, false);
  assert.match(append.content[0].text, /已追加/);

  const created = await runFeishuTool(fakeService(), "feishu_doc", { action: "create", title: "周报" });
  assert.match(created.content[0].text, /doc_new/);
});

test("feishu_bitable lists, searches and creates", async () => {
  const tables = await runFeishuTool(fakeService(), "feishu_bitable", { action: "tables", appToken: "basc_1" });
  assert.match(tables.content[0].text, /tbl1/);

  const search = await runFeishuTool(fakeService(), "feishu_bitable", {
    action: "search",
    appToken: "basc_1",
    tableId: "tbl1",
  });
  assert.match(search.content[0].text, /rec1/);

  const created = await runFeishuTool(fakeService(), "feishu_bitable", {
    action: "create",
    url: "https://x.feishu.cn/base/basc_1?table=tbl1",
    fields: { 名称: "乙" },
  });
  assert.equal(created.isError, false);
  assert.match(created.content[0].text, /rec_new/);

  const missingTable = await runFeishuTool(fakeService(), "feishu_bitable", { action: "search", appToken: "basc_1" });
  assert.equal(missingTable.isError, true);
  assert.match(missingTable.content[0].text, /tableId/);
});

test("feishu_sheet reads and appends rows", async () => {
  const read = await runFeishuTool(fakeService(), "feishu_sheet", {
    action: "read",
    spreadsheetToken: "sht_1",
    range: "s1!A1:B2",
  });
  assert.match(read.content[0].text, /a\tb/);

  const append = await runFeishuTool(fakeService(), "feishu_sheet", {
    action: "append",
    spreadsheetToken: "sht_1",
    range: "s1!A1:B1",
    values: [["x", "y"]],
  });
  assert.match(append.content[0].text, /已追加 1 行/);
});

test("an unconfigured Feishu service says what to configure", async () => {
  const service = {
    config: () => ({}),
    client: () => undefined,
    listChats: async () => [],
    sendText: async () => {
      throw new Error("unreachable");
    },
  } as unknown as FeishuService;
  const result = await runFeishuTool(service, "feishu_doc", { action: "read", documentId: "doc_1" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /设置 → 飞书/);
});
