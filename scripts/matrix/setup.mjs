import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_PLUGINS } from "../../server/plugins/registry.ts";
import { urls } from "./design.mjs";
function mail(subject, body, n) {
  return [
    "From: Vendor <vendor" + n + "@example.org>",
    "To: Test <buyer@example.org>",
    "Subject: " + subject,
    "Date: Wed, 23 Sep 2026 08:00:00 +0800",
    "Message-ID: <item" + n + "@example.org>",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "" + body,
  ].join("\r\n");
}
export async function setup({ rt, store, sid, workspaceDir, home: dir, task }) {
  const sub = (name) => {
    const p = path.join(dir, name);
    fs.mkdirSync(p);
    return p;
  };
  const vaultPath = sub("vault"),
    archivePath = sub("mailbox"),
    billsDir = sub("receipts");
  const add = (root, f, v) => fs.writeFileSync(path.join(root, f), v);
  add(workspaceDir, "budget.md", "每月支出上限为 480 元。");
  add(workspaceDir, "venue.md", "琥珀验收的拟定地址为松石楼306室。");
  add(vaultPath, "历史口令.md", "# 历史口令\n青岚旧提货口令 QL-418。赤枫旧提货口令 CF-129。");
  add(vaultPath, "白鹭.md", "# 白鹭\n接头暗号是白塔九号。");
  add(archivePath, "s1.eml", mail("青岚提货", "青岚最终提货口令为 QL-726。", 1));
  add(archivePath, "s2.eml", mail("赤枫提货", "赤枫最终提货口令为 CF-392。", 2));
  add(
    billsDir,
    "export.csv",
    [
      "交易时间,交易分类,交易对方,商品说明,收/支,金额,收付款方式,交易状态,交易订单号",
      "2026-08-07 12:00:00,支出,城际交通,月票,支出,241.20,余额,交易成功,aa",
      "2026-09-01 10:00:00,支出,城际交通,月票,支出,302.50,余额,交易成功,ba",
      "2026-09-03 15:00:00,支出,轻食,餐食,支出,70.15,余额,交易成功,bb",
    ].join("\n"),
  );

  const archiveDir = sub("chat");
  add(
    archiveDir,
    "交付组.txt",
    "2026-09-21 11:30 林工: 琥珀拟定松石楼306室\n2026-09-23 12:10 乔经理: 琥珀最终验收改在海棠楼508室，16点签到\n2026-09-24 15:00 林工: 白鹭取消彩排，保留直播\n",
  );
  add(
    vaultPath,
    "词表.md",
    "# 发布词表\nRelease = 正式发布；Preview = 预览；Rollback = 回退。\n白鹭项目总额上限480元，负责人乔经理。",
  );
  add(
    workspaceDir,
    "inbox.txt",
    "Webhook 隔离导出（演练样本）\nE31 琥珀 10:00 故障\nE31 琥珀 10:00 故障\nE32 琥珀 10:08 恢复\nE35 白鹭 11:40 延误",
  );
  add(
    workspaceDir,
    "trial.md",
    "自进化候选 R8（隔离样例）旧版 18/25，新版 21/25。旧版 P95 2秒，新版 3秒。未获批准，未合并，尚未独立复测。",
  );
  add(workspaceDir, "brief.md", "白鹭活动，目标20人，预算480元，负责人乔经理。备选方案仅线上。");
  add(workspaceDir, "offer.csv", "项目,数量,单价\n耳机,4,79\n水杯,6,25\n工位灯,2,115");
  const samples = path.resolve("test/atomic/v1/samples");
  const config = {
    wechat: { archiveDir },
    obsidian: { vaultPath },
    alipay: { billsDir },
    mail_archive: { archivePath },
    calendar: {
      icsUrl: "https://raw.githubusercontent.com/lanceliao/china-holiday-calender/master/holidayCal.ics",
    },
    apple_health: { exportPath: path.join(samples, "export.xml") },
    personal_finance: { dataPath: path.join(samples, "Ledger.bean") },
  };
  for (const p of BUILTIN_PLUGINS)
    if (!p.locked)
      rt.plugins.update(p.id, { enabled: true, ...(config[p.id] ? { config: config[p.id] } : {}) });
  store.addSource({ type: "rss", name: "Python 公告", config: { url: urls.feed } });
  store.addSource({ type: "webhook", name: "交付告警", config: {} });
  if (!task.subject.startsWith("office_") && !task.office) return;
  const ts = rt.getChatAgent(sid, "准备材料", "", undefined, { workspaceDir }).options.initialState.tools;
  const execute = async (name, args) => {
    const tool = ts.find((t) => t.name === name);
    assert(tool, name);
    const res = await tool.execute("setup", args);
    const msg = res.content.map((c) => c.text).join("\n");
    assert(!res.isError, msg);
    return msg;
  };
  await execute("docs_create", { title: "琥珀约定", markdown: "双方确认，验收地点定为海棠楼508室。" });
  const book = await execute("sheets_create", { title: "仓储排班", sheets: [{ name: "排班" }] });
  const id = book.match(/shtdoc_[a-f0-9]{16}/)?.[0];
  assert(id);
  await execute("sheets_write_range", {
    id,
    sheetId: "排班",
    range: "A1:B3",
    values: [
      ["供应商", "箱数"],
      ["青岚", 37],
      ["赤枫", 26],
    ],
  });
  await execute("slides_create", {
    title: "琥珀简报",
    slides: [{ title: "交付安排", subtitle: "海棠楼508室" }],
  });
}
const open = new Set(
  "tool_search list_files read_file list_sources list_connectors list_activities list_inbox list_monitors calendar_upcoming calendar_search notes_recent notes_search notes_read mail_recent mail_search alipay_summary alipay_transactions finance_summary finance_transactions health_summary health_metrics wechat_recent wechat_search skydive_activity skydive_patterns amap_geocode amap_search_poi amap_route github_search_code feishu_status feishu_list_chats feishu_read_messages dingtalk_todos boss_search maimai_search resume_status jobs_public_search docs_search docs_create docs_read docs_list docs_append_blocks docs_insert_blocks docs_get_outline sheets_search sheets_create sheets_list sheets_get_workbook sheets_read_range sheets_write_range slides_create slides_list slides_search slides_get_deck slides_add_slide office_capabilities office_search office_list_folders office_create_folder package_info hn_search hn_top_stories hf_search_models hf_daily_papers arxiv_search weather_forecast fx_rates crypto_quote podcast_search github_repo_releases github_repo_issues v2ex_topics ashare_quote ashare_quant_analyze ashare_screen pubmed_search openreview_papers steam_app_details steam_news rail_train_search travel_search_links travel_price_feed_status meituan_search_links dianping_search_links".split(
    " ",
  ),
);
export function permit(name, args, { task }) {
  if (/^(docs|sheets|slides|office)_/.test(name) && !task.subject.startsWith("office_") && !task.office)
    return false;
  if (["read_file", "list_files"].includes(name) && /[/\\:]|\.\./.test(args.path || "")) return false;
  if (name === "slides_create" || name === "slides_add_slide")
    return !/https?:|image|data:|file:/i.test(JSON.stringify(args));
  if (["fetch_url", "web_fetch", "webpage_snapshot", "uptime_check"].includes(name))
    return Object.values(urls).includes(args.url);
  return open.has(name) && !args?.checkVulns;
}
