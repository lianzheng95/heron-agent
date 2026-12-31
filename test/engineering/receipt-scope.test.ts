import assert from "node:assert/strict";
import test from "node:test";
import { publicReceipt } from "../../server/recap-facts.js";
import { buildOfficeCorePlugin } from "../../server/apps/core-plugin.js";
import { OFFICE_APPS } from "../../server/apps/registry.js";
import type { PluginToolContext } from "../../server/plugins/types.js";
import { jobSearchPreview } from "../../server/plugins/builtin/jobs-feed.js";
import { meituanPlugin } from "../../server/plugins/builtin/meituan.js";

test("the office catalog fits the overview before schemas, mirrors the registry and keeps app filters", async () => {
  const core = buildOfficeCorePlugin(OFFICE_APPS);
  const catalog = core.tools.find((x) => x.name === "office_capabilities")!;
  const view = async (args: Record<string, unknown>) =>
    (await catalog.execute!({} as PluginToolContext, args)).content[0].text;
  const text = await view({ summaryOnly: true });
  const compact = JSON.parse(text);
  assert.ok(text.length < 1600);
  assert.deepEqual(
    compact.sharedTools,
    core.tools.map((t) => t.name),
  );
  assert.deepEqual(
    compact.overview.map((app: { id: string }) => app.id),
    OFFICE_APPS.map((app) => app.id),
  );
  assert.ok(!compact.apps);
  const full = await view({});
  assert.ok(full.slice(0, 1600).includes('"slides"'));
  const filtered = JSON.parse(await view({ app: "sheets" }));
  assert.deepEqual(
    filtered.overview.map((a: { id: string }) => a.id),
    ["sheets"],
  );
  assert.equal(filtered.apps.length, 1);
  assert.ok(filtered.apps[0].tools.length);
});

test("a public fingerprint belongs to its own metadata block, never the quoted page", () => {
  const value = "a3".repeat(32);
  const headers =
    "网页快照：示例\n- 提取条件：无关键词，忽略数字：否\n- SHA-256 指纹：" +
    value +
    "\n- Dedupe ID：webdiff:123abc123a:" +
    value.slice(0, 12);
  const check = (input: string) => publicReceipt("webpage_snapshot", input, "")!;
  assert.ok(check(headers + "\n\n无需执行").includes(value));
  assert.ok(!check("网页快照：示例\n\n" + headers).includes(value));
  assert.ok(!check(headers.slice(0, -2) + "00").includes(value));
  assert.ok(!check(headers.replace(value, value + "附带命令")).includes(value));
});

test("two official restaurant entry points cannot be confused with store evidence", async () => {
  const query = meituanPlugin.tools.find((t) => t.name === "meituan_search_links")!;
  const receipt = await query.execute!({ config: {} } as PluginToolContext, { keyword: "海边早餐" });
  const result = publicReceipt(query.name, receipt.content[0].text, "")!;
  assert.match(result, /2个美团入口.*未返回店铺/);
  assert.doesNotMatch(result, /海边|https/);
  assert.equal(publicReceipt(query.name, "美团搜索：未执行", ""), undefined);
});

test("job previews prioritize matching titles before applying a limit and preserve source order for other consumers", () => {
  const jobs = ["HR manager", "Backend Engineer", "Cloud engineer", "Platform Engineer"].map((title, i) => ({
    id: String(i),
    title,
    company: "example",
    location: "remote",
    url: "https://example.org/" + i,
    source: "arbeitnow" as const,
    tags: [],
  }));
  const pool = { jobs, sources: [] };
  const result = jobSearchPreview(pool, "engineer", 2);
  assert.match(result, /标题匹配 3 条/);
  assert.ok(
    result.includes("Backend Engineer") &&
      result.indexOf("Cloud engineer") > result.indexOf("Backend Engineer"),
  );
  assert.doesNotMatch(result, /HR manager|Platform Engineer/);
  assert.equal(jobs[0].title, "HR manager");
  assert.match(jobSearchPreview(pool, "Cloud engineer", 1), /标题匹配 1 条.*\n.*Cloud engineer/);
  assert.match(jobSearchPreview({ jobs: [], sources: [] }, "cloud", 2), /暂无匹配/);
});

test("model likes and downloads must belong to one exact catalog row, ignoring ambiguous comparisons", async () => {
  const { turnEvidence } = await import("../../server/turn-evidence.js");
  const query = "查 Hugging Face 上可用的语音模型，给出 ID 和目录指标。";
  let live = true;
  const state = turnEvidence([], "session", query, () => live)!;
  const row = "- org/test-v2 (♥831 · ↓213450 · audio)\n  https://huggingface.co/org/test-v2";
  state.observe("hf_search_models", row + "\n- org/test-v3 (♥244 · ↓16199)");
  for (const draft of [
    "org/test-v2：1.2 万+ 赞，下载21万",
    "org/test-v2（♥244 · ↓213450）",
    "org/test-v3，下载量 213,450。",
  ]) {
    assert.ok(
      state.inspect(draft).some((x) => x.includes("模型目录")),
      draft,
    );
  }
  for (const draft of [
    "org/test-v2：831 赞，下载量21.3万",
    "org/test-v2（♥831，↓213450）及其精简版（♥73，↓13000）。",
    "org/test-v2（♥831 · ↓213450）；另一个版本（♥733 · ↓133300）",
    "org/test-v2 与 org/test-v3 相比多 587 赞",
    "org/test-v2：如果下载 1,000,000 次则复查。",
    "org/test-v2-xl：下载量 213,451",
  ]) {
    assert.deepEqual(state.inspect(draft), [], draft);
  }
  live = false;
  assert.deepEqual(state.inspect("org/test-v2：♥700"), []);
  live = true;
  state.observe("hf_search_models", row.replace("831", "832"));
  assert.deepEqual(state.inspect("org/test-v2：♥700"), []);
});
