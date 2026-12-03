import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "../server/plugins/registry.js";
import { executeTool } from "../server/gateway.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-plugins-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("every built-in plugin has a unique id and every source type has one owner", () => {
  const ids = BUILTIN_PLUGINS.map((plugin) => plugin.id);
  assert.equal(new Set(ids).size, ids.length);
  const toolNames = BUILTIN_PLUGINS.flatMap((plugin) => plugin.tools.map((tool) => tool.name));
  assert.equal(new Set(toolNames).size, toolNames.length, "tool names must not collide");
  for (const plugin of BUILTIN_PLUGINS) {
    for (const type of plugin.source?.types ?? []) {
      assert.equal(pluginForSourceType(type)?.id, plugin.id);
    }
  }
});

test("a plugin is enabled by its default until the user chooses otherwise", () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    const feishu = plugins.get("feishu");
    assert.ok(feishu);
    assert.equal(plugins.enabled("feishu"), feishu.defaultEnabled);
    plugins.update("feishu", { enabled: false });
    assert.equal(plugins.enabled("feishu"), false);
    // Persisted, so a fresh service on the same store sees the choice.
    assert.equal(new PluginService(store, BUILTIN_PLUGINS).enabled("feishu"), false);
    plugins.update("feishu", { enabled: true });
    assert.equal(plugins.enabled("feishu"), true);
  } finally {
    close(store, dir);
  }
});

test("core plugins are locked on and cannot be disabled through the API", () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    const core = plugins.get("core");
    assert.ok(core?.locked);
    plugins.update("core", { enabled: false });
    assert.equal(plugins.enabled("core"), true);
    // Its tools stay in every bundle.
    assert.ok(plugins.availableToolNames().includes("remember"));
    assert.ok(plugins.availableToolNames().includes("read_file"));
  } finally {
    close(store, dir);
  }
});

test("disabling a plugin removes its tools from bundles and rejects its tools", async () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    assert.ok(plugins.availableToolNames().includes("feishu_send_message"));
    const before = await executeTool(
      store,
      { allowedTools: plugins.availableToolNames() },
      "feishu_send_message",
      { text: "hi" },
    );
    // Without credentials the tool still answers with a clear error — the point
    // here is that it is dispatched at all.
    assert.match(before.content[0].text, /飞书|配置|挂载/);

    plugins.update("feishu", { enabled: false });
    assert.equal(plugins.availableToolNames().includes("feishu_send_message"), false);
    const after = await executeTool(
      store,
      { allowedTools: ["feishu_send_message"] },
      "feishu_send_message",
      { text: "hi" },
    );
    assert.equal(after.isError, true);
    assert.match(after.content[0].text, /插件|停用/);
  } finally {
    close(store, dir);
  }
});

test("per-tool permissions narrow the bundle without disabling the plugin", () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("web", { tools: { web_search: false } });
    assert.equal(plugins.availableToolNames().includes("web_search"), false);
    assert.ok(plugins.availableToolNames().includes("web_fetch"));
    // A monitor that explicitly asked for it still cannot get a disabled tool.
    assert.deepEqual(plugins.allowedToolNames(["web_search", "web_fetch"]), ["web_fetch"]);
    plugins.update("web", { tools: { web_search: true } });
    assert.ok(plugins.availableToolNames().includes("web_search"));
  } finally {
    close(store, dir);
  }
});

test("worker prompt fragments stay scoped to the source plugin", () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    const arxivHints = plugins.workerInstructionsFor("arxiv", ["arxiv_search", "web_fetch", "citations_lookup"]);
    const arxivText = arxivHints.join("\n");
    assert.match(arxivText, /arXiv/);
    // No other source plugin's instructions leak into an arXiv worker.
    for (const other of ["飞书", "微信", "支付宝", "日历"]) {
      assert.doesNotMatch(arxivText, new RegExp(other));
    }

    // A monitor that turned its source plugin off gets no fragment at all.
    plugins.update("arxiv", { enabled: false });
    assert.deepEqual(plugins.workerInstructionsFor("arxiv", ["arxiv_search"]), []);
  } finally {
    close(store, dir);
  }
});

test("source observation is gated by the plugin switch", async () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    const source = store.addSource({
      name: "feed",
      type: "rss",
      config: { url: "https://example.com/feed.xml" },
    });
    assert.equal(plugins.sourceEnabled("rss"), true);
    plugins.update("rss", { enabled: false });
    assert.equal(plugins.sourceEnabled("rss"), false);
    await assert.rejects(plugins.fetchSource(source), /停用/);
    // The synthetic demo source has no plugin and is always observable.
    assert.equal(plugins.sourceEnabled("demo"), true);
  } finally {
    close(store, dir);
  }
});

test("secret fields are never returned by the plugin catalog view", () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("feishu", { config: { appId: "cli_1", appSecret: "super-secret" } });
    const view = plugins.listViews().find((item) => item.id === "feishu");
    assert.ok(view);
    const secret = view.fields.find((field) => field.key === "appSecret");
    assert.ok(secret);
    assert.equal(secret.value, undefined);
    assert.equal(secret.hasValue, true);
    const appId = view.fields.find((field) => field.key === "appId");
    assert.equal(appId?.value, "cli_1");
    // The secret is still usable internally.
    assert.equal(plugins.config("feishu").appSecret, "super-secret");
  } finally {
    close(store, dir);
  }
});

test("unknown plugin ids and unknown tools are rejected", async () => {
  const { store, dir } = fixture();
  try {
    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    assert.equal(plugins.update("does-not-exist", { enabled: true }), undefined);
    assert.equal(plugins.get("does-not-exist"), undefined);
    const result = await executeTool(store, { allowedTools: ["not_a_tool"] }, "not_a_tool", {});
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /不在当前 Monitor|未知工具/);
  } finally {
    close(store, dir);
  }
});
