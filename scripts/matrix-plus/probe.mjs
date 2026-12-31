// Inspect publicly accessible sources independently of generation. Explicit
// fixed read calls, no model stream, real account, browser, mail or checkout.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { urls } from "../matrix/design.mjs";
import { added } from "./tasks.mjs";
assert(process.argv.includes("--public"));
for (const k of Object.keys(process.env))
  if (/TOKEN|API_KEY|GITHUB_|^PI_|HERON_|_SECRET/i.test(k)) delete process.env[k];
Object.assign(process.env, { TZ: "Asia/Shanghai", PI_PROVIDER: "deepseek", PI_MODEL: "deepseek-flash" });
const { Store } = await import("../../server/store.ts");
const { Runtime } = await import("../../server/runtime.ts");
const { createMemoryNotifier } = await import("../../server/outbox.ts");
const { setup, permit } = await import("./setup.mjs");
const probes = [
  ["weather-6", "weather_forecast", { location: "杭州", days: 3 }],
  ["calendar-6", "calendar_search", { query: "元旦", days: 45 }],
  ["calendar-7", "calendar_upcoming", { days: 30 }],
  ["npm_pypi-6", "package_info", { name: "typescript", ecosystem: "npm" }],
  ["finance_fx-6", "fx_rates", { amount: 430, base: "USD", symbols: "CNY", date: "2025-03-18" }],
  ["podcast-6", "podcast_search", { query: "Planet Money", country: "us", limit: 3 }],
  ["github-6", "github_repo_releases", { repo: "facebook/react", limit: 2, includePrereleases: false }],
  ["github-7", "github_repo_issues", { repo: "microsoft/TypeScript", kind: "issues", state: "open", limit: 3 }],
  ["rail12306-6", "rail_train_search", { from: "上海虹桥", to: "杭州东", seatType: "二等座" }],
  ["web-7", "fetch_url", { url: urls.w3 }],
  ["webpage_diff-6", "webpage_snapshot", { url: urls.ex }],
  ["uptime-6", "uptime_check", { url: urls.py }],
  ["hackernews-6", "hn_top_stories", { feed: "front_page", limit: 5 }],
  ["huggingface-6", "hf_search_models", { query: "sentence-transformers", limit: 2 }],
  ["arxiv-6", "arxiv_search", { query: "1706.03762", limit: 1 }],
  ["v2ex-6", "v2ex_topics", { feed: "hot", limit: 5 }],
  ["ashare-6", "ashare_quote", { symbols: "600519,000858" }],
  ["scholar_feeds-6", "pubmed_search", { query: "walking blood pressure", limit: 2 }],
  ["steam-6", "steam_app_details", { appId: "620" }],
  ["jobs_feed-6", "jobs_public_search", { provider: "remotive", keyword: "developer", limit: 2 }],
  ["jobs_feed-7", "jobs_public_search", { provider: "arbeitnow", keyword: "engineer", limit: 2 }],
];
const root = path.resolve("test/.private/matrix-plus-1230");
fs.mkdirSync(root, { recursive: true });
const home = fs.mkdtempSync(path.join(root, "probe-"));
const store = new Store(home),
  rt = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false }),
  sid = store.createChatSession().id;
const workspaceDir = path.join(home, "study");
fs.mkdirSync(workspaceDir);
const summary = [];
try {
  await setup({ rt, store, sid, home, workspaceDir, task: { subject: "free" } });
  for (const [subject, name, args] of probes) {
    const task = added.find((t) => t.id === "p-" + subject);
    assert(task && task.turns[0].need.includes(name) && permit(name, args, { task }));
    const agent = rt.getChatAgent(sid, task.turns[0].q, "", undefined, { workspaceDir });
    const tool = agent.options.initialState.tools.find((t) => t.name === name);
    assert(tool, name);
    agent.options.streamFn = () => {
      throw Error("Model disabled");
    };
    if (name === "arxiv_search") await wait(3200);
    const started = Date.now();
    let raw = "",
      status = "error";
    try {
      const r = await tool.execute("probe", args, AbortSignal.timeout(45000));
      raw = r.content.map((b) => b.text).join("\n");
      if (!r.isError)
        status =
          !raw.trim() ||
          /没有找到|没有搜到|未找到与|没有符合|(?:共|命中|返回|找到)\s*0\s*(?:条|篇|个)|暂无(?:匹配|符合|相关)|没有查到|未检索到|暂无可用数据|无匹配结果|未搜索到/.test(
            raw.slice(0, 165),
          )
            ? "empty"
            : "data";
    } catch (e) {
      raw = String(e.message);
    }
    if (/限流|429/.test(raw.slice(0, 100)) && status === "error") status = "rate-limited";
    const row = {
      id: task.id,
      name,
      status,
      at: new Date(started).toISOString(),
      ms: Date.now() - started,
      hash: createHash("sha256").update(raw).digest("hex"),
    };
    summary.push(row);
    fs.writeFileSync(path.join(home, subject + ".txt"), raw);
    console.log(name, status, row.ms);
  }
  fs.writeFileSync(path.join(root, "sources.json"), JSON.stringify(summary, null, 2) + "\n");
} finally {
  rt.stop();
  store.close();
}
