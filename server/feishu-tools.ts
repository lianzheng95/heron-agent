/**
 * Feishu tools exposed to the model through the tool gateway.
 *
 * They run in the control plane (the worker only sees a name and a schema), so
 * the app secret never leaves this process. Every call is audited by
 * `executeTool` like any other capability.
 */
import {scopeKey as sheetScope} from "./observation-delta.js";
import {approvalSample,milestoneSample} from "./bound-observation.js";
import type { FeishuService } from "./feishu-service.js";
import { parseFeishuDocUrl } from "./feishu.js";

export interface ToolReply {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
}

const MAX_OUTPUT = 8_000;

function ok(text: string): ToolReply {
  return { content: [{ type: "text", text: clip(text) }], isError: false };
}

function fail(text: string): ToolReply {
  return { content: [{ type: "text", text }], isError: true };
}

function clip(text: string, max = MAX_OUTPUT): string {
  return text.length > max ? `${text.slice(0, max)}\n…（已截断 ${text.length - max} 字）` : text;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "" || typeof value === "boolean") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/** Accept a full Feishu URL or a bare token/target and return both parts. */
export function parseFeishuTarget(input: string): {
  kind: "docx" | "wiki" | "sheets" | "base" | "file" | "unknown";
  token: string;
  tableId?: string;
  sheetId?: string;
} {
  const value = input.trim();
  if (!value) return { kind: "unknown", token: "" };
  const parsed = parseFeishuDocUrl(value);
  if (!parsed) {
    // A bare token can only be a document; bitable/sheets need their app token.
    return { kind: "unknown", token: value };
  }
  let tableId: string | undefined;
  let sheetId: string | undefined;
  try {
    const url = new URL(value);
    tableId = url.searchParams.get("table") ?? undefined;
    sheetId = url.searchParams.get("sheet") ?? undefined;
  } catch {
    // not a URL: no query parameters to read
  }
  return { kind: parsed.kind, token: parsed.token, tableId, sheetId };
}

function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "?";
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Doc links may be wiki nodes; the caller only ever needs the docx document id. */
async function documentIdFrom(service: FeishuService, raw: string): Promise<string> {
  const target = parseFeishuTarget(raw);
  const token = target.token;
  if (!token) throw new Error("缺少文档链接或 documentId");
  if (target.kind === "wiki") {
    const client = service.client();
    if (!client) throw new Error("飞书还没配置");
    const node = await client.resolveWikiNode(token);
    if (!node.objToken) throw new Error(`知识库节点 ${token} 没有解析出文档 id`);
    return node.objToken;
  }
  return token;
}

function requireClient(service: FeishuService) {
  const client = service.client();
  if (!client) {
    throw new Error("飞书还没配置：在「设置 → 飞书」里填入 App ID 和 App Secret。");
  }
  return client;
}

// Defaults are read-only. Never infer a write destination or combine identifiers
// from an explicit resource with a table/sheet from a different resource.
export function feishuReadDefaults(name:string,args:Record<string,unknown>,cfg:Record<string,unknown>){
  if(str(args.url))return args;
  const action=str(args.action);
  if(name==="feishu_doc"&&["read","blocks"].includes(action)&&!str(args.documentId)){
    if(str(cfg.documentId))return {...args,documentId:cfg.documentId};
    if(str(cfg.fileUrl))return {...args,url:cfg.fileUrl};
  }
  if(name==="feishu_bitable"&&["tables","fields","search"].includes(action)&&!str(args.appToken)&&str(cfg.appToken))
    return {...args,appToken:cfg.appToken,tableId:str(args.tableId)||cfg.tableId};
  if(name==="feishu_sheet"&&["sheets","read"].includes(action)&&!str(args.spreadsheetToken)&&str(cfg.spreadsheetToken)){
    const range=str(args.range);
    return {...args,spreadsheetToken:cfg.spreadsheetToken,
      range:range&&!range.includes("!")&&str(cfg.sheetId)?str(cfg.sheetId)+"!"+range:range};
  }
  return args;
}

export async function runFeishuTool(
  service: FeishuService | undefined,
  name: string,
  args: Record<string, unknown>,
  observe?:import("./observation-delta.js").Collect,
  capture?:import("./structured-reads.js").CaptureRead,
): Promise<ToolReply> {
  if (!service) return fail("飞书能力没有挂载到当前运行时。");
  try {
    switch (name) {
      case "feishu_list_chats": {
        if (args.accessOnly !== undefined && typeof args.accessOnly !== "boolean") return fail("accessOnly 只能为布尔值");
        if (args.accessOnly) return ok("本地接入检查（飞书）：" +
          (service.configured ? "应用凭据已填写，群权限待核实。" : "应用凭据未配置，停止查询。") +
          "未联网，未读取会话，不能判断有哪些群。");
        return await listChats(service,observe);
      }
      case "feishu_read_messages":
        return await readMessages(service, args,observe);
      case "feishu_send_message":
        return await sendMessage(service, args);
      case "feishu_doc":
        return await doc(service, args,observe);
      case "feishu_bitable":
        return await bitable(service, args,capture);
      case "feishu_sheet":
        return await sheet(service, args,observe,capture);
      default:
        return fail(`未知的飞书工具：${name}`);
    }
  } catch (error) {
    return fail(`飞书调用失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function listChats(service: FeishuService,observe?:import("./observation-delta.js").Collect): Promise<ToolReply> {
  const chats = await service.listChats();
  if (!chats.length) return ok("机器人在 0 个会话里。先把应用拉进群，或让用户私聊机器人一次。");
  if(observe&&chats.length===1&&chats[0].chatId===service.config().defaultChatId){
    const {scopeKey}=await import("./observation-delta.js");
    observe({kind:"membership",scope:scopeKey(chats[0].chatId),items:[{key:"default",value:/测试|\btest\b/i.test(chats[0].name??"")?"test":"default"}]});
  }
  const lines = chats.map((chat) => `${chat.chatId}\t${chat.name || "(未命名)"}`);
  return ok(`机器人所在的会话（${chats.length}）：\n${lines.join("\n")}`);
}

async function readMessages(service: FeishuService, args: Record<string, unknown>,observe?:import("./observation-delta.js").Collect): Promise<ToolReply> {
  const client = requireClient(service);
  const chatId = str(args.chatId) || service.config().defaultChatId;
  if (!chatId) return fail("需要 chatId（或先在设置里选默认会话）。可以先用 feishu_list_chats 找。");
  const limit = num(args.limit, 20, 1, 50);
  const result = await client.listMessages(chatId, { pageSize: limit, sortType: "ByCreateTimeDesc" });
  if (!result.messages.length) return ok(`会话 ${chatId} 里没有读到消息。`);
  if(observe){
    const {scopeKey}=await import("./observation-delta.js");
    observe({kind:"membership",scope:scopeKey(chatId),items:result.messages.map(m=>({key:m.messageId,value:scopeKey(JSON.stringify([m.createTime,m.senderType,m.text]))}))},
      {source:"chat",rows:result.messages.map(m=>({id:m.messageId,time:m.createTime,type:m.senderType,text:m.text,stamp:formatTime(m.createTime)}))});
  }
  // Feishu returns newest-first here; the model reads a conversation top-down.
  const lines = [...result.messages].reverse().map((message) => {
    const who = message.senderType === "app" ? "机器人" : "用户";
    return `[${formatTime(message.createTime)}] ${who}(${message.messageId}): ${message.text.replace(/\n/g, " ")}`;
  });
  return ok(`会话 ${chatId} 最近 ${lines.length} 条：\n${lines.join("\n")}`);
}

async function sendMessage(service: FeishuService, args: Record<string, unknown>): Promise<ToolReply> {
  const text = str(args.text);
  if (!text) return fail("需要 text");
  if (text.length > 4_000) return fail("消息太长（上限 4000 字），请拆成几条或写成文档再发链接。");
  const chatId = str(args.chatId) || undefined;
  const replyTo = str(args.replyToMessageId);
  const client = requireClient(service);
  if (replyTo) {
    const messageId = await client.replyText(replyTo, text);
    return ok(`已在原消息下回复（${messageId}）。`);
  }
  const result = await service.sendText(chatId, text);
  return ok(`已发送到 ${result.chatId}（消息 ${result.messageId}）。`);
}

async function doc(service: FeishuService, args: Record<string, unknown>,observe?:import("./observation-delta.js").Collect): Promise<ToolReply> {
  const client = requireClient(service);
  const action = str(args.action) || "read";
  const raw = str(args.documentId) || str(args.url);
  if (str(args.documentId) && str(args.url) && str(args.documentId) !== str(args.url))
    return fail("请只指定一个飞书文档或文件。");
  const target = parseFeishuTarget(raw);
  if (target.kind === "file") {
    if (action !== "read" && action !== "blocks") return fail("飞书云盘文件仅支持只读操作。");
    const content = await client.driveFileText(target.token);
    if (!content.trim()) return ok("飞书云盘文件没有可读正文。");
    if (action === "read") return ok(content);
    // Uploaded files have no native document block IDs. Keep blank lines in the numbering.
    const lines = content.split(/\r\n?|\n/).flatMap((line, i) => line.trim() ? [`L${i + 1}\t${line}`] : []);
    if(observe&&lines.join("\n").length<MAX_OUTPUT-100){
      const sample=approvalSample(target.token,lines.map(l=>({blockId:l.split("\t")[0],text:l.slice(l.indexOf("\t")+1)})));
      if(sample)observe(sample);
    }
    return ok(`云盘文件正文（按提取文本的行号定位，无飞书原生块 ID）\n${lines.join("\n")}`);
  }
  if (raw.includes("/file/")) return fail("请使用有效的飞书或 Lark HTTPS 文件直链。");

  if (action === "create") {
    const title = (str(args.title) || "Heron 文档").slice(0, 200);
    const created = await client.createDocument(title, str(args.folderToken) || undefined);
    return ok(`已创建文档《${created.title}》\ndocumentId: ${created.documentId}${created.url ? `\n${created.url}` : ""}`);
  }

  if (!raw) return fail("需要 documentId 或飞书文档链接");

  if (action === "read") {
    const documentId = await documentIdFrom(service, raw);
    const content = await client.documentRawContent(documentId);
    if (!content.trim()) return ok(`文档 ${documentId} 是空的。`);
    return ok(`documentId: ${documentId}\n\n${content}`);
  }

  if (action === "blocks") {
    const documentId = await documentIdFrom(service, raw);
    const blocks = await client.listDocumentBlocks(documentId);
    const lines = blocks.map((block) => `${block.blockId}\t${block.text.replace(/\n/g, " ")}`);
    if(observe&&lines.join("\n").length<MAX_OUTPUT-150){
      const sample=approvalSample(documentId,blocks);
      if(sample)observe(sample);
    }
    return ok(`documentId: ${documentId}（${blocks.length} 个块）\n${lines.join("\n")}`);
  }

  if (action === "append") {
    const text = str(args.text);
    if (!text) return fail("append 需要 text");
    if (text.length > 20_000) return fail("追加内容太长（上限 20000 字），请分段追加。");
    const documentId = await documentIdFrom(service, raw);
    const rawIndex = args.index;
    const index =
      rawIndex !== undefined &&
      rawIndex !== null &&
      rawIndex !== "" &&
      typeof rawIndex !== "boolean" &&
      Number.isFinite(Number(rawIndex)) &&
      Number(rawIndex) >= 0
        ? Math.floor(Number(rawIndex))
        : undefined;
    await client.appendDocumentText(documentId, text, {
      parentBlockId: str(args.parentBlockId) || undefined,
      index,
    });
    return ok(`已追加到文档 ${documentId}。`);
  }

  return fail(`不认识的 doc action：${action}（可选 read / create / append / blocks）`);
}

async function bitable(service: FeishuService, args: Record<string, unknown>,capture?:import("./structured-reads.js").CaptureRead): Promise<ToolReply> {
  const client = requireClient(service);
  const action = str(args.action) || "tables";
  const target = parseFeishuTarget(str(args.appToken) || str(args.url));
  if (target.kind === "file") return fail("云盘文件请使用 feishu_doc 的 read 操作。");
  let appToken = target.token;
  if (!appToken) return fail("需要多维表格链接或 appToken");
  if (target.kind === "wiki") {
    const node = await client.resolveWikiNode(appToken);
    if (!node.objToken) return fail(`知识库节点 ${appToken} 没有解析出多维表格 appToken`);
    appToken = node.objToken;
  }
  const tableId = str(args.tableId) || target.tableId || "";

  const resource=(id:string)=>sheetScope(JSON.stringify([appToken,id])).slice(0,16);
  if (action === "tables") {
    const tables = await client.listBitableTables(appToken);
    if(tables.some(t=>t.tableId===tableId))capture?.({kind:"tableInfo",source:resource(tableId)});
    if (!tables.length) return ok("这个多维表格里没有数据表。");
    return ok(tables.map((table) => `${table.tableId}\t${table.name}\t表引用 ${resource(table.tableId)}${table.tableId===tableId?"（当前选定）":""}`).join("\n"));
  }

  if (!tableId) return fail("需要 tableId（多维表格链接里的 table= 参数）。可以先用 action=tables 找。");

  if (action === "fields") {
    const fields = await client.listBitableFields(appToken, tableId);
    // Confirm the selected ID against the same base. A schema alone does not prove the table name.
    const tables=await client.listBitableTables(appToken).catch(()=>[]);
    const tableName=tables.find(t=>t.tableId===tableId)?.name;
    const source=resource(tableId);
    if(JSON.stringify(fields).length<MAX_OUTPUT)capture?.({kind:"fields",table:tableId,source,tableName,fields});
    return ok(fields.length?`${tableName?JSON.stringify(tableName):"未核实表名"} · 表引用 ${source} · 表 ID ${tableId}（${fields.length} 个字段）\n`+fields.map((field) => `${field.fieldName}\ttype=${field.type}\t字段 ID ${field.fieldId||"未返回"}`).join("\n"):"没有字段。");
  }

  if (action === "search") {
    const limit = num(args.limit, 20, 1, 100);
    const result = await client.searchBitableRecords(appToken, tableId, {
      pageSize: limit,
      filter: isPlainObject(args.filter) ? args.filter : undefined,
    });
    if (!result.records.length) return ok("没有匹配的记录。");
    const rows = result.records.map((record) => `${record.recordId}\t${JSON.stringify(record.fields)}`);
    return ok(`共 ${result.total ?? rows.length} 条，返回 ${rows.length}：\n${rows.join("\n")}`);
  }

  if (action === "create") {
    const rows = Array.isArray(args.records) ? args.records.filter(isPlainObject) : undefined;
    if (Array.isArray(args.records) && args.records.length > 0 && (!rows || rows.length !== args.records.length)) {
      return fail("create 的 records 数组里每一项都必须是字段对象");
    }
    const ids = rows?.length
      ? await client.createBitableRecords(appToken, tableId, rows)
      : [await createOne(client, appToken, tableId, args.fields)];
    return ok(`已创建 ${ids.filter(Boolean).length} 条记录：${ids.filter(Boolean).join(", ")}`);
  }

  if (action === "update") {
    const recordId = str(args.recordId);
    const fields = args.fields;
    if (!recordId) return fail("update 需要 recordId");
    if (!isPlainObject(fields)) return fail("update 需要 fields 对象");
    await client.updateBitableRecord(appToken, tableId, recordId, fields);
    return ok(`已更新记录 ${recordId}。`);
  }

  return fail(`不认识的 bitable action：${action}（可选 tables / fields / search / create / update）`);
}

async function createOne(
  client: ReturnType<typeof requireClient>,
  appToken: string,
  tableId: string,
  fields: unknown,
): Promise<string> {
  if (!isPlainObject(fields)) throw new Error("create 需要 fields 对象，或 records 数组");
  const ids = await client.createBitableRecords(appToken, tableId, [fields]);
  return ids[0] ?? "";
}

async function sheet(service: FeishuService, args: Record<string, unknown>,observe?:import("./observation-delta.js").Collect,capture?:import("./structured-reads.js").CaptureRead): Promise<ToolReply> {
  const client = requireClient(service);
  const action = str(args.action) || "sheets";
  const target = parseFeishuTarget(str(args.spreadsheetToken) || str(args.url));
  if (target.kind === "file") return fail("云盘文件请使用 feishu_doc 的 read 操作。");
  let token = target.token;
  if (!token) return fail("需要电子表格链接或 spreadsheetToken");
  if (target.kind === "wiki") {
    const node = await client.resolveWikiNode(token);
    if (!node.objToken) return fail(`知识库节点 ${token} 没有解析出电子表格 token`);
    token = node.objToken;
  }

  if (action === "sheets") {
    const sheets = await client.listSheets(token);
    capture?.({kind:"sheetInfo",source:sheetScope(token)});
    if (!sheets.length) return ok("这个电子表格没有工作表。");
    return ok(
      sheets
        .map((item) => `${item.sheetId}\t${item.title}${item.rowCount ? ` (${item.rowCount} 行)` : ""}`)
        .join("\n"),
    );
  }

  const range = str(args.range) || (target.sheetId ? `${target.sheetId}!A1:Z100` : "");
  if (!range) return fail("需要 range，例如 sheetId!A1:C20（先用 action=sheets 拿 sheetId）");

  if (action === "read") {
    const values = await client.readSheetRange(token, range);
    if (!values.length) return ok("范围内没有数据。");
    const text=values.map((row) => row.join("\t")).join("\n");
    if(text.length<=MAX_OUTPUT)capture?.({kind:"sheet",range,rows:values,source:sheetScope(token)});
    if(observe&&text.length<=MAX_OUTPUT){
      const sample=milestoneSample(token,range,values);
      if(sample)observe(sample);
    }
    return ok(text);
  }

  if (action !== "append" && action !== "write") {
    return fail(`不认识的 sheet action：${action}（可选 sheets / read / append / write）`);
  }

  const rows = normalizeRows(args.values);
  if (!rows.length) return fail("write/append 需要 values：二维数组，例如 [[\"a\",\"b\"],[\"c\",\"d\"]]");

  if (action === "append") {
    const updated = await client.appendSheetRows(token, range, rows);
    return ok(`已追加 ${rows.length} 行${updated ? `（${updated}）` : ""}。`);
  }

  await client.writeSheetRange(token, range, rows);
  return ok(`已写入 ${rows.length} 行到 ${range}。`);
}

function normalizeRows(values: unknown): unknown[][] {
  if (!Array.isArray(values) || values.length === 0) return [];
  if (values.every((row) => !Array.isArray(row))) return [values];
  return values.filter((row): row is unknown[] => Array.isArray(row));
}
