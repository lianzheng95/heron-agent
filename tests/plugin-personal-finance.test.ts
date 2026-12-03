import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import {
  fetchPersonalFinanceSourceItems,
  financeExternalId,
  loadFinanceTransactions,
  parseBeancountText,
  parseFinanceAmount,
  parseWechatPayCsv,
  personalFinancePlugin,
  resolveContainedFinancePath,
  testPersonalFinanceConnection,
} from "../server/plugins/builtin/personal-finance.js";

const SAMPLE_WECHAT_CSV = `微信支付账单明细,,,,,,,,
昵称：[TestUser],,,,,,,,
起始时间：[2026-11-01 00:00:00] 终止时间：[2026-11-30 23:59:59],,,,,,,,
导出类型：[全部],,,,,,,,
----------------------微信支付账单明细列表--------------------,,,,,,,,
交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注
2026-11-28 19:30:00,商户消费,京东商城,Mechanical Keyboard,支出,¥899.00,招商银行信用卡,支付成功,4200001234567890\t,JD001,/
2026-11-28 19:30:00,商户消费,京东商城,Mechanical Keyboard,支出,¥899.00,招商银行信用卡,支付成功,4200001234567890\t,JD001,/
2026-11-25 12:15:00,商户消费,瑞幸咖啡,生椰拿铁,支出,￥18.50,零钱,支付成功,4200001234567891\t,LK002,午餐后
2026-11-20 09:00:00,转账,工作室客户,咨询费,收入,"¥3,200.00",零钱,已收钱,4200001234567892\t,/,项目尾款
2026-11-18 10:00:00,零钱通转入,零钱通,转入,/,¥1000.00,招商银行,已存入,4200001234567893\t,/,/
`;

const SAMPLE_BEANCOUNT = `; Personal Beancount Ledger
option "title" "My Ledger"

2026-11-29 * "Apple Store" "USB-C Hub & Cable"
  Expenses:Hardware:Accessories   680.00 CNY
  Assets:Bank:CMB                -680.00 CNY

2026-11-22 * "Blue Bottle" "Pour Over Coffee"
  Expenses:Food:Coffee             45.00 CNY
  Assets:Cash                     -45.00 CNY

2026-11-15 * "Acme Corp" "Monthly Salary"
  Assets:Bank:CMB               25000.00 CNY
  Income:Salary                -25000.00 CNY
`;

function tempDir(prefix = "heron-pf-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string, store?: Store): void {
  store?.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("personal_finance plugin: parseWechatPayCsv, parseBeancountText, amount parsing, and dedupe keys", () => {
  assert.equal(parseFinanceAmount("¥1,234.56"), 1234.56);
  assert.equal(parseFinanceAmount("￥88"), 88);
  assert.equal(parseFinanceAmount("45.00"), 45);
  assert.equal(parseFinanceAmount("not-a-number"), undefined);

  const wx = parseWechatPayCsv(SAMPLE_WECHAT_CSV);
  assert.equal(wx.length, 4, "duplicate 交易单号 must be deduplicated");
  assert.equal(wx[0].direction, "expense");
  assert.equal(wx[0].amount, 899);
  assert.equal(wx[0].counterparty, "京东商城");
  assert.equal(wx[0].orderId, "4200001234567890");
  assert.match(financeExternalId(wx[0]), /^pf:wx_[0-9a-f]{20}$/);

  const coffee = wx.find((t) => t.counterparty === "瑞幸咖啡");
  assert.ok(coffee);
  assert.equal(coffee.amount, 18.5);
  assert.equal(coffee.note, "午餐后");

  const income = wx.find((t) => t.direction === "income");
  assert.ok(income);
  assert.equal(income.amount, 3200);

  const neutral = wx.find((t) => t.direction === "neutral");
  assert.ok(neutral);
  assert.equal(neutral.amount, 1000);

  const bc = parseBeancountText(SAMPLE_BEANCOUNT);
  assert.equal(bc.length, 3);
  assert.equal(bc[0].source, "beancount");
  assert.equal(bc[0].direction, "expense");
  assert.equal(bc[0].amount, 680);
  assert.equal(bc[0].currency, "CNY");
  assert.equal(bc[0].category, "Expenses:Hardware:Accessories");
  assert.equal(bc[0].counterparty, "Apple Store");
  assert.match(financeExternalId(bc[0]), /^pf:bc_[0-9a-f]{20}$/);

  const salary = bc.find((t) => t.direction === "income");
  assert.ok(salary);
  assert.equal(salary.amount, 25000);
  assert.equal(salary.category, "Income:Salary");
});

test("personal_finance plugin: strict realpathSync containment blocks .. traversal and escaping symlinks", async () => {
  const baseDir = tempDir("heron-pf-sec-");
  const safeRoot = path.join(baseDir, "safe-bills");
  const outsideDir = path.join(baseDir, "outside-secret");
  fs.mkdirSync(safeRoot, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const insideCsv = path.join(safeRoot, "wechat-2026-11.csv");
  const outsideCsv = path.join(outsideDir, "secret.csv");
  fs.writeFileSync(insideCsv, SAMPLE_WECHAT_CSV, "utf8");
  fs.writeFileSync(
    outsideCsv,
    `交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注\n2026-11-30 12:00:00,商户消费,SECRET_MERCHANT,Leak,支出,¥9999.00,零钱,支付成功,SECRET001,/,/\n`,
    "utf8",
  );

  try {
    // Direct traversal via .. must throw
    assert.throws(
      () => resolveContainedFinancePath(safeRoot, path.join(safeRoot, "..", "outside-secret", "secret.csv")),
      /越界|逃逸/,
    );
    await assert.rejects(
      () => loadFinanceTransactions(path.join(safeRoot, "..", "outside-secret", "secret.csv"), { rootDir: safeRoot }),
      /越界|逃逸/,
    );

    // Escaping directory symlink/junction inside safeRoot must be rejected by realpathSync containment
    const escapingLink = path.join(safeRoot, "linked-outside");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(outsideDir, escapingLink, linkType);

    assert.throws(
      () => resolveContainedFinancePath(safeRoot, path.join(escapingLink, "secret.csv")),
      /越界|逃逸/,
    );

    // Directory scan must ignore the escaping symlink and never leak SECRET_MERCHANT
    const loaded = await loadFinanceTransactions(safeRoot);
    assert.equal(loaded.filesRead, 1);
    assert.ok(loaded.transactions.every((tx) => tx.counterparty !== "SECRET_MERCHANT"));
  } finally {
    cleanupDir(baseDir);
  }
});

test("personal_finance plugin: fetchPersonalFinanceSourceItems, tools execute, testPersonalFinanceConnection, and hot-toggle", async () => {
  const dir = tempDir("heron-pf-e2e-");
  const billsDir = path.join(dir, "finance");
  fs.mkdirSync(billsDir, { recursive: true });
  fs.writeFileSync(path.join(billsDir, "wechat.csv"), SAMPLE_WECHAT_CSV, "utf8");
  fs.writeFileSync(path.join(billsDir, "ledger.beancount"), SAMPLE_BEANCOUNT, "utf8");

  const store = new Store(path.join(dir, "state"));
  try {
    // Poll source: minAmount=500 should emit only large expenses (899 WeChat + 680 Beancount)
    const items = await fetchPersonalFinanceSourceItems(
      { config: { path: billsDir, format: "auto", minAmount: 500, maxItems: 20 } },
      {},
    );
    assert.equal(items.length, 2);
    assert.ok(items.every((item) => item.externalId.startsWith("pf:")));
    assert.match(items[0].title, /Apple Store|京东商城/);

    // Format filter: beancount only
    const bcOnly = await fetchPersonalFinanceSourceItems(
      { config: { path: billsDir, format: "beancount", minAmount: 500, maxItems: 20 } },
      {},
    );
    assert.equal(bcOnly.length, 1);
    assert.match(bcOnly[0].externalId, /^pf:bc_/);

    // testPersonalFinanceConnection: unconfigured vs configured
    const unconfigured = await testPersonalFinanceConnection({ config: {}, store });
    assert.equal(unconfigured.ok, false);
    assert.match(unconfigured.message, /尚未配置/);

    const okTest = await testPersonalFinanceConnection({ config: { dataPath: billsDir }, store });
    assert.equal(okTest.ok, true);
    assert.match(okTest.message, /共读取 2 个文件，解析 7 笔交易/);

    // PluginService: default disabled, then enable & run tools
    const plugins = new PluginService(store, [personalFinancePlugin]);
    assert.equal(plugins.view("personal_finance")?.enabled, false);
    const blockedBefore = await plugins.executeTool(
      "finance_summary",
      { store, pluginId: "personal_finance", config: plugins.config("personal_finance") },
      {},
    );
    assert.equal(blockedBefore.isError, true);
    assert.match(blockedBefore.content[0].text, /停用/);

    plugins.update("personal_finance", {
      enabled: true,
      config: { dataPath: billsDir, largeExpenseCny: 500 },
    });

    const txRes = await plugins.executeTool(
      "finance_transactions",
      { store, pluginId: "personal_finance", config: plugins.config("personal_finance") },
      { month: "2026-11", minAmount: 500, limit: 10 },
    );
    assert.equal(txRes.isError, false);
    assert.match(txRes.content[0].text, /京东商城/);
    assert.match(txRes.content[0].text, /Apple Store/);

    const badMonth = await plugins.executeTool(
      "finance_transactions",
      { store, pluginId: "personal_finance", config: plugins.config("personal_finance") },
      { month: "2026-13" },
    );
    assert.equal(badMonth.isError, true);

    const summaryRes = await plugins.executeTool(
      "finance_summary",
      { store, pluginId: "personal_finance", config: plugins.config("personal_finance") },
      { month: "2026-11" },
    );
    assert.equal(summaryRes.isError, false);
    assert.match(summaryRes.content[0].text, /2026-11 收支汇总/);
    assert.match(summaryRes.content[0].text, /总支出：¥1642\.50/);
    assert.match(summaryRes.content[0].text, /总收入：¥28200\.00/);

    // Hot-toggle disable again
    plugins.update("personal_finance", { enabled: false });
    assert.equal(plugins.isToolAvailable("finance_transactions"), false);
    assert.equal(plugins.isToolAvailable("finance_summary"), false);
  } finally {
    cleanupDir(dir, store);
  }
});
