import test from "node:test";
import assert from "node:assert/strict";
import { alipayExternalId, alipayPlugin, decodeAlipayText, parseAlipayAmount, parseAlipayCsv, parseAlipayTime } from "../server/plugins/builtin/alipay.js";
import {
  detectWechatFormat,
  findWechatMatches,
  parseWechatArchive,
  wechatExternalId,
  wechatPlugin,
} from "../server/plugins/builtin/wechat.js";
import type { PluginToolContext } from "../server/plugins/types.js";

function emptyToolContext(pluginId: string): PluginToolContext {
  return {
    // No configured sources: the tools must stop before touching the filesystem.
    store: { listSources: () => [] } as unknown as PluginToolContext["store"],
    pluginId,
    config: {},
  };
}

const ALIPAY_PREAMBLE = [
  "支付宝交易记录明细查询",
  "账号:personal@example.com",
  "起始日期:[2026-10-01 00:00:00] 终止日期:[2026-10-31 23:59:59]",
  "---------------------------------交易记录明细列表------------------------------------",
];

/* -------------------------------------------------------------------------- */
/* Alipay: CSV parsing                                                        */
/* -------------------------------------------------------------------------- */

test("parseAlipayCsv finds the header after the metadata preamble and parses rows", () => {
  const csv = [
    ...ALIPAY_PREAMBLE,
    "交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注",
    '2026-10-01 12:30:00,餐饮美食,张三,午餐,支出,"¥1,234.56",余额宝,交易成功,2026100122001,2026100122001,',
    "2026-10-02 08:00:00,转账红包,李四,还款,收入,¥500.00,余额,交易成功,2026100222002,,还款备注",
    "2026-10-03 09:00:00,其他,王五,测试,不计收支,¥10.00,花呗,交易关闭,2026100322003,,",
  ].join("\r\n");

  const transactions = parseAlipayCsv(csv);
  assert.equal(transactions.length, 3);

  const [lunch, repayment, neutral] = transactions;
  assert.equal(lunch.category, "餐饮美食");
  assert.equal(lunch.counterparty, "张三");
  assert.equal(lunch.description, "午餐");
  assert.equal(lunch.direction, "支出");
  assert.equal(lunch.amount, 1234.56, "quoted amount with thousands separator must parse");
  assert.equal(lunch.paymentMethod, "余额宝");
  assert.equal(lunch.status, "交易成功");
  assert.equal(lunch.orderId, "2026100122001");
  assert.equal(lunch.time, "2026-10-01 12:30:00");
  assert.equal(lunch.isoTime, new Date(2026, 9, 1, 12, 30, 0).toISOString());

  assert.equal(repayment.direction, "收入");
  assert.equal(repayment.amount, 500);
  assert.equal(repayment.note, "还款备注");
  assert.equal(neutral.direction, "不计收支");
  assert.equal(neutral.amount, 10);
});

test("parseAlipayCsv maps columns by header name even when their order differs", () => {
  const csv = [
    "交易时间,金额,收/支,交易对方,商品说明,交易分类,交易状态,交易订单号",
    "2026/11/02 9:05,￥88.00,支出,便利店,咖啡,餐饮美食,交易成功,order-1",
  ].join("\n");

  const [transaction] = parseAlipayCsv(csv);
  assert.ok(transaction);
  assert.equal(transaction.time, "2026-11-02 09:05:00");
  assert.equal(transaction.amount, 88);
  assert.equal(transaction.direction, "支出");
  assert.equal(transaction.counterparty, "便利店");
  assert.equal(transaction.description, "咖啡");
  assert.equal(transaction.category, "餐饮美食");
  assert.equal(transaction.orderId, "order-1");
});

test("parseAlipayCsv skips malformed rows and keeps every 收/支 value", () => {
  const csv = [
    ...ALIPAY_PREAMBLE,
    "交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注",
    "this is not a transaction row",
    "2026-10-01 12:30:00,餐饮,张三,午餐,支出,¥28.00,余额宝,交易成功,A1,, ",
    ",,,,,,,,,,",
    "2026-10-04 18:00:00,购物,京东,耳机,收入,¥300.00,余额,交易成功,A2,,",
    "2026-10-05 20:00:00,其他,某商户,红包,不计收支,¥1.00,余额,交易成功,A3,,",
  ].join("\n");

  const transactions = parseAlipayCsv(csv);
  assert.deepEqual(
    transactions.map((transaction) => transaction.direction),
    ["支出", "收入", "不计收支"],
  );
  assert.deepEqual(
    transactions.map((transaction) => transaction.amount),
    [28, 300, 1],
  );
});

test("parseAlipayCsv tolerates a missing header by falling back to standard columns", () => {
  const csv = [
    "2026-10-01 12:30:00,餐饮,张三,午餐,支出,¥28.00,余额宝,交易成功,A1,,备注",
    "2026-10-02 12:30:00,餐饮,李四,晚餐,支出,¥35.00,余额宝,交易成功,A2,,",
  ].join("\n");
  const transactions = parseAlipayCsv(csv);
  assert.equal(transactions.length, 2);
  assert.equal(transactions[0].counterparty, "张三");
  assert.equal(transactions[1].amount, 35);
});

test("parseAlipayAmount strips currency signs and separators, rejects junk", () => {
  assert.equal(parseAlipayAmount("¥1,234.56"), 1234.56);
  assert.equal(parseAlipayAmount("￥88"), 88);
  assert.equal(parseAlipayAmount("123.45"), 123.45);
  assert.equal(parseAlipayAmount("¥0.00"), 0);
  assert.equal(parseAlipayAmount("-28.00"), -28);
  assert.equal(parseAlipayAmount("28.00元"), 28);
  assert.equal(parseAlipayAmount("¥"), undefined);
  assert.equal(parseAlipayAmount("abc"), undefined);
  assert.equal(parseAlipayAmount(""), undefined);
});

test("parseAlipayTime normalises bill timestamps and rejects impossible dates", () => {
  const parsed = parseAlipayTime("2026/10/01 9:05");
  assert.ok(parsed);
  assert.equal(parsed.display, "2026-10-01 09:05:00");
  assert.equal(parsed.iso, new Date(2026, 9, 1, 9, 5, 0).toISOString());
  assert.equal(parsed.ms, new Date(2026, 9, 1, 9, 5, 0).getTime());

  assert.equal(parseAlipayTime("2026-11-02")?.display, "2026-11-02 00:00:00");
  assert.equal(parseAlipayTime("2026-11-02T09:30:00Z")?.iso, new Date("2026-11-02T09:30:00Z").toISOString());

  assert.equal(parseAlipayTime("not a date"), undefined);
  assert.equal(parseAlipayTime("2026-13-01 10:00:00"), undefined);
  assert.equal(parseAlipayTime("2026-02-30"), undefined);
  assert.equal(parseAlipayTime(""), undefined);
});

test("alipayExternalId is deterministic and prefers the order id", () => {
  const base = {
    orderId: "2026100122001",
    isoTime: "2026-10-01T04:30:00.000Z",
    counterparty: "张三",
    description: "午餐",
    amount: 28,
    direction: "支出" as const,
  };
  const id = alipayExternalId(base);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(alipayExternalId({ ...base }), id);
  assert.notEqual(alipayExternalId({ ...base, orderId: "other-order" }), id);

  const withoutOrder = { ...base, orderId: "" };
  assert.equal(alipayExternalId(withoutOrder), alipayExternalId({ ...withoutOrder }));
  assert.notEqual(alipayExternalId(withoutOrder), alipayExternalId({ ...withoutOrder, amount: 29 }));
});

test("decodeAlipayText strips a UTF-8 BOM", () => {
  const text = "交易时间,金额";
  const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, ...Buffer.from(text, "utf8")]);
  assert.equal(decodeAlipayText(bytes), text);
});

/* -------------------------------------------------------------------------- */
/* WeChat: archive parsing                                                    */
/* -------------------------------------------------------------------------- */

test("parseWechatArchive reads sender-timestamp header format txt exports", () => {
  const text = [
    "张三 2026-11-30 21:00:00",
    "明天的评审改到下午三点了",
    "",
    "李四 2026-11-30 21:02:00",
    "收到，我会准时到",
  ].join("\n");

  const archive = parseWechatArchive({ relativePath: "群聊/产品讨论.txt", text });
  assert.equal(archive.format, "txt");
  assert.equal(archive.messages.length, 2);
  assert.equal(archive.messages[0].sender, "张三");
  assert.match(archive.messages[0].text, /评审/);
  assert.equal(archive.messages[1].sender, "李四");
  assert.equal(archive.messages[1].at, "2026-11-30 21:02:00");
  assert.ok(archive.title.startsWith("产品讨论 · "), "title = filename without extension + first message snippet");
  assert.match(archive.title, /张三/);
  assert.match(archive.abstract, /评审改到下午三点/);
});

test("parseWechatArchive reads inline 'timestamp sender: text' txt exports", () => {
  const text = ["2026-11-30 21:00:00 张三: 你好", "2026-11-30 21:01:00 李四: 收到"].join("\n");
  const archive = parseWechatArchive({ relativePath: "chat.txt", text });
  assert.equal(archive.messages.length, 2);
  assert.equal(archive.messages[0].at, "2026-11-30 21:00:00");
  assert.equal(archive.messages[0].sender, "张三");
  assert.equal(archive.messages[0].text, "你好");
  assert.equal(archive.messages[1].sender, "李四");
  assert.equal(archive.preview, "张三: 你好");
});

test("parseWechatArchive reads CSV and JSON archive exports", () => {
  const csvArchive = parseWechatArchive({
    relativePath: "chat.csv",
    text: ["时间,发送者,内容", "2026-11-30 21:00:00,张三,你好", "2026-11-30 21:01:00,李四,收到"].join("\n"),
  });
  assert.equal(csvArchive.format, "csv");
  assert.equal(csvArchive.messages.length, 2);
  assert.equal(csvArchive.messages[0].sender, "张三");
  assert.equal(csvArchive.messages[1].text, "收到");

  const jsonArchive = parseWechatArchive({
    relativePath: "chat.json",
    text: JSON.stringify([
      { sender: "张三", time: "2026-11-30 21:00:00", content: "你好" },
      { sender: "李四", text: "收到" },
    ]),
  });
  assert.equal(jsonArchive.format, "json");
  assert.equal(jsonArchive.messages.length, 2);
  assert.equal(jsonArchive.messages[0].sender, "张三");
  assert.equal(jsonArchive.messages[0].text, "你好");
  assert.equal(jsonArchive.messages[1].sender, "李四");
});

test("parseWechatArchive maps export-tool CSV headers without picking id columns as text", () => {
  const csv = [
    "localId,TalkerId,MsgSvrID,Type,IsSender,CreateTime,StrContent",
    "1,123@chatroom,9001,1,0,2026-11-30 21:00:00,大家好",
    "2,123@chatroom,9002,1,1,2026-11-30 21:01:00,收到",
  ].join("\n");
  const archive = parseWechatArchive({ relativePath: "chat.csv", text: csv });
  assert.equal(archive.messages.length, 2);
  assert.equal(archive.messages[0].sender, "123@chatroom");
  assert.equal(archive.messages[0].at, "2026-11-30 21:00:00");
  assert.equal(archive.messages[0].text, "大家好", "content column must win over the MsgSvrID column");
  assert.equal(archive.messages[1].text, "收到");
});

test("parseWechatArchive detects format by extension and caps the abstract", () => {
  assert.equal(detectWechatFormat("a.TXT"), "txt");
  assert.equal(detectWechatFormat("a.md"), "md");
  assert.equal(detectWechatFormat("a.csv"), "csv");
  assert.equal(detectWechatFormat("a.json"), "json");
  assert.equal(detectWechatFormat("a.bin"), undefined);

  const unknownExtension = parseWechatArchive({ relativePath: "chat.dat", text: "随便一段文字" });
  assert.equal(unknownExtension.format, "txt");
  assert.equal(unknownExtension.messages.length, 1);

  const longText = "x".repeat(5000);
  const longArchive = parseWechatArchive({ relativePath: "long.txt", text: longText });
  assert.equal(longArchive.abstract.length, 4001);
  assert.equal(longArchive.abstract.endsWith("…"), true);

  const truncatedArchive = parseWechatArchive({ relativePath: "big.txt", text: "abc", truncated: true });
  assert.equal(truncatedArchive.truncated, true);
  assert.match(truncatedArchive.abstract, /只读取了前 2MB/);
});

test("parseWechatArchive tolerates an empty archive", () => {
  const archive = parseWechatArchive({ relativePath: "empty.txt", text: "  \n\t" });
  assert.equal(archive.messages.length, 0);
  assert.equal(archive.preview, "");
  assert.equal(archive.title, "empty");
});

test("wechatExternalId is deterministic and content-sensitive", () => {
  const id = wechatExternalId("群聊/a.txt", 1234, 1700000000000);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(wechatExternalId("群聊/a.txt", 1234, 1700000000000), id);

  assert.notEqual(wechatExternalId("群聊/a.txt", 1235, 1700000000000), id);
  assert.notEqual(wechatExternalId("群聊/a.txt", 1234, 1700000000001), id);
  assert.notEqual(wechatExternalId("群聊/b.txt", 1234, 1700000000000), id);
});

test("findWechatMatches is case-insensitive and reports line numbers", () => {
  const text = ["张三: 预算要再降 10%", "李四: 好", "张三: 预算表我明早发"].join("\n");
  const matches = findWechatMatches(text, "预算");
  assert.equal(matches.length, 2);
  assert.equal(matches[0].line, 1);
  assert.equal(matches[1].line, 3);
  assert.match(matches[1].snippet, /预算表/);

  const english = findWechatMatches("Hello World\nhello again", "HELLO");
  assert.equal(english.length, 2);
  assert.deepEqual(findWechatMatches(text, ""), []);
  assert.deepEqual(findWechatMatches(text, "不存在的内容"), []);
});

/* -------------------------------------------------------------------------- */
/* Manifests, tools and honest error messages                                 */
/* -------------------------------------------------------------------------- */

test("plugin manifests declare poll sources, tools, fields and hints", () => {
  assert.equal(wechatPlugin.id, "wechat");
  assert.equal(wechatPlugin.category, "source");
  assert.equal(wechatPlugin.version, "1.0.0");
  assert.equal(wechatPlugin.defaultEnabled, false);
  assert.equal(wechatPlugin.icon, "💬");
  assert.ok(wechatPlugin.value);
  assert.ok(wechatPlugin.setupHint?.includes("Webhook"), "setup must point push ingress at the webhook plugin");
  assert.deepEqual(wechatPlugin.source?.types, ["wechat"]);
  assert.equal(wechatPlugin.source?.observe, "poll");
  assert.deepEqual(wechatPlugin.fields.map((field) => field.key), ["archiveDir", "format"]);
  assert.deepEqual(wechatPlugin.source?.sourceFields.map((field) => field.key), ["path", "maxItems"]);
  assert.deepEqual(wechatPlugin.tools.map((tool) => tool.name), ["wechat_recent", "wechat_search"]);
  assert.equal(wechatPlugin.chatHint, "可以查询你导出的微信聊天记录（本地归档）。");

  assert.equal(alipayPlugin.id, "alipay");
  assert.equal(alipayPlugin.category, "source");
  assert.equal(alipayPlugin.version, "1.0.0");
  assert.equal(alipayPlugin.defaultEnabled, false);
  assert.equal(alipayPlugin.icon, "💰");
  assert.ok(alipayPlugin.value);
  assert.ok(alipayPlugin.setupHint);
  assert.deepEqual(alipayPlugin.source?.types, ["alipay"]);
  assert.equal(alipayPlugin.source?.observe, "poll");
  assert.deepEqual(alipayPlugin.fields.map((field) => field.key), ["billsDir", "defaultMinAmount"]);
  assert.deepEqual(alipayPlugin.source?.sourceFields.map((field) => field.key), ["path", "minAmount", "maxItems"]);
  assert.deepEqual(alipayPlugin.tools.map((tool) => tool.name), ["alipay_transactions", "alipay_summary"]);
  assert.equal(alipayPlugin.chatHint, "可以查询支付宝账单（本地 CSV）：某段时间花了多少、按分类汇总。");
});

test("wechat tools explain the missing archive directory in Chinese", async () => {
  const context = emptyToolContext("wechat");
  const recent = wechatPlugin.tools.find((tool) => tool.name === "wechat_recent");
  assert.ok(recent?.execute);
  const recentResult = await recent!.execute!(context, {});
  assert.equal(recentResult.isError, true);
  assert.match(recentResult.content[0].text, /还没配置本地记录目录/);

  const search = wechatPlugin.tools.find((tool) => tool.name === "wechat_search");
  assert.ok(search?.execute);
  const searchResult = await search!.execute!(context, { query: "预算" });
  assert.equal(searchResult.isError, true);
  assert.match(searchResult.content[0].text, /还没配置本地记录目录/);

  const missingQuery = await search!.execute!(context, {});
  assert.equal(missingQuery.isError, true);
  assert.match(missingQuery.content[0].text, /缺少 query/);
});

test("alipay tools explain the missing bills directory in Chinese", async () => {
  const context = emptyToolContext("alipay");
  const transactions = alipayPlugin.tools.find((tool) => tool.name === "alipay_transactions");
  assert.ok(transactions?.execute);
  const transactionsResult = await transactions!.execute!(context, {});
  assert.equal(transactionsResult.isError, true);
  assert.match(transactionsResult.content[0].text, /还没配置账单目录/);

  const summary = alipayPlugin.tools.find((tool) => tool.name === "alipay_summary");
  assert.ok(summary?.execute);
  const summaryResult = await summary!.execute!(context, {});
  assert.equal(summaryResult.isError, true);
  assert.match(summaryResult.content[0].text, /还没配置账单目录/);
});
