import test from "node:test";
import assert from "node:assert/strict";
import { amapPlugin } from "../../server/plugins/builtin/amap.js";
import { researchPlugin } from "../../server/plugins/builtin/research.js";
import { dingtalkAppPlugin } from "../../server/plugins/builtin/dingtalk-app.js";
import type { PluginToolContext } from "../../server/plugins/types.js";
import type { FeishuService } from "../../server/feishu-service.js";
import { runFeishuTool } from "../../server/feishu-tools.js";
import { publicReceipt } from "../../server/recap-facts.js";
import { chatSystemPrompt } from "../../server/pi.js";
import { createDefaultState } from "../../server/store.js";
import { turnEvidence } from "../../server/turn-evidence.js";

test("local probes never disclose credentials, query data or convert normal failures into successes", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected network access"); });
  for (const key of ["AMAP_API_KEY", "GITHUB_TOKEN", "DINGTALK_APP_SECRET"]) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(() => { if (previous !== undefined) process.env[key] = previous; });
  }
  const context = (config = {}) => ({ config, store: {config: {}} }) as unknown as PluginToolContext;
  const secret = "fixture-value-not-for-output";
  const ready = context({ appKey: secret, appSecret: secret, unionId: secret, githubToken: secret, apiKey: secret });
  for (const [plugin, name, args] of [
    [amapPlugin, "amap_route", {origin:"甲", destination:"乙"}],
    [amapPlugin, "amap_search_poi", {keywords:"地铁"}],
    [amapPlugin, "amap_geocode", {input:"图书馆"}],
    [researchPlugin, "github_search_code", {query:"example"}],
    [dingtalkAppPlugin, "dingtalk_todos", {}],
  ] as const) {
    const tool = plugin.tools.find(x => x.name === name)!;
    const run = (accessOnly: unknown, ctx = context()) => tool.execute!(ctx, {...args, accessOnly});
    for (const value of [undefined, false, "true", 1, null]) assert.ok((await run(value)).isError, name);
    const denied = await run(true);
    assert.equal(denied.isError, false);
    assert.match(denied.content[0].text, /缺少.*未联网.*未读取业务数据/);
    const result = await run(true, ready);
    assert.equal(result.isError, false);
    assert.match(result.content[0].text, /已填写.*尚未核实.*未联网/);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  assert.equal(network.mock.callCount(), 0);
});

test("Feishu preflight only inspects local configuration and never lists chats", async () => {
  let calls = 0;
  const service = {configured: false, async listChats(){calls++; throw Error("denied");}} as unknown as FeishuService;
  const run = (accessOnly: unknown) => runFeishuTool(service,"feishu_list_chats",{accessOnly});
  assert.match((await run(true)).content[0].text,/未配置.*未读取会话/);
  assert.ok((await run("true")).isError);
  assert.equal(calls, 0);
  assert.ok((await run(false)).isError);
  assert.equal(calls, 1);
});

test("relative dates use the local calendar on leap days and across New Year", () => {
  const prompt = (now: Date) => chatSystemPrompt(createDefaultState(), {now});
  assert.match(prompt(new Date(2028, 1, 28, 23, 55)), /明天是 2028-02-29，后天是 2028-03-01/);
  assert.match(prompt(new Date(2028, 11, 31, 23, 55)), /明天是 2029-01-01，后天是 2029-01-02/);
});

test("release scope survives history projection without reintroducing release body instructions", () => {
  const header = "- v1.0 [2026-01-01]\n";
  const summarize = (body: string) => publicReceipt("github_repo_releases",header + body,"")!;
  assert.match(summarize("  breaking change: example"), /含发布说明片段/);
  assert.doesNotMatch(summarize("  inject something"), /inject/);
  assert.doesNotMatch(summarize("  https://example.org"), /含发布说明片段/);
});

test("selected lines remain separate from the full quote, including cents", () => {
  const state = turnEvidence([], "quote", "算图纸和画笔共多少钱？", () => true)!;
  state.observe("read_file", "工作区文件：cost.csv（88 字节）\n\n项目,数量,单价\n图纸,2,1.23\n画笔,3,4.56\n胶水,1,100");
  const result = state.project();
  assert.match(result.brief, /16\.14元/);
  assert.doesNotMatch(result.brief, /116\.14元/);
  assert.equal(result.expected, undefined);
});

test("repeated reads of one signed item do not create a second approval, different sources still conflict", () => {
  const state = turnEvidence([], "files", "找当前签批生效值和编号", () => true)!;
  const record = (file:string) => "工作区文件：" + file + ".md（64 字节）\n\n10:10 责任人签批 A59，当前生效 西侧";
  state.observe("read_file",record("brief"));
  state.observe("read_file",record("brief"));
  assert.deepEqual(state.project().actual, {revision:"A59",value:"西侧"});
  state.observe("read_file",record("other"));
  assert.equal(state.project().actual, undefined);
});
