import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "../server/plugins/registry.js";
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  fetchObsidianSourceItems,
  parseObsidianNote,
  readVaultNote,
  scanVaultNotes,
  searchVaultNotes,
  testObsidianConnection,
} from "../server/plugins/builtin/obsidian.js";

function tempEnv(prefix = "heron-obs-"): { store: Store; dir: string; vault: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const vault = path.join(dir, "vault");
  fs.mkdirSync(vault, { recursive: true });
  return { store: new Store(dir), dir, vault };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("obsidian plugin: parseObsidianNote parses frontmatter, inline tags outside code, wikilinks, and open todos", () => {
  const raw = [
    "---",
    "title: Heron 架构设计",
    "tags:",
    "  - project/ai",
    "  - Architecture",
    "---",
    "# 标题备选",
    "",
    "核心依赖 [[Plugin SDK|插件系统]] 与 [[Memory#Profile]]。",
    "行内标签 #个人助理 不应把 `#code_tag` 或 https://example.com/#anchor 当标签。",
    "```ts",
    "// #fenced_tag [[FakeLink]]",
    "```",
    "- [ ] 完成 Obsidian 插件",
    "- [x] 已完成任务",
    "- [ ] 写完测试",
  ].join("\n");

  const parsed = parseObsidianNote("Projects/Heron.md", raw, 1_764_500_000_000);
  assert.equal(parsed.title, "Heron 架构设计");
  assert.ok(parsed.tags.includes("project/ai"));
  assert.ok(parsed.tags.includes("architecture"));
  assert.ok(parsed.tags.includes("个人助理"));
  assert.equal(parsed.tags.includes("code_tag"), false);
  assert.equal(parsed.tags.includes("fenced_tag"), false);
  assert.equal(parsed.tags.includes("anchor"), false);
  assert.deepEqual(parsed.wikilinks, ["Plugin SDK", "Memory"]);
  assert.equal(parsed.openTodos, 2);
});

test("obsidian plugin: scanVaultNotes ignores .obsidian/hidden/custom dirs, blocks traversal, and skips escaping symlinks", () => {
  const { store, dir, vault } = tempEnv();
  try {
    fs.mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
    fs.mkdirSync(path.join(vault, "templates"), { recursive: true });
    fs.mkdirSync(path.join(vault, "Projects"), { recursive: true });

    fs.writeFileSync(path.join(vault, ".obsidian", "config.md"), "hidden", "utf8");
    fs.writeFileSync(path.join(vault, "templates", "daily.md"), "template", "utf8");
    fs.writeFileSync(path.join(vault, "RootNote.md"), "# Root\nhello", "utf8");
    fs.writeFileSync(path.join(vault, "Projects", "Heron.md"), "# Heron\nworld", "utf8");

    const outside = path.join(dir, "secret.md");
    fs.writeFileSync(outside, "TOP SECRET", "utf8");
    try {
      fs.symlinkSync(outside, path.join(vault, "escape.md"));
    } catch {
      // Symlink creation may require privilege on some Windows hosts; path traversal tests below still run unconditionally.
    }

    const all = scanVaultNotes(vault, { ignoreDirs: ["templates"] });
    const rels = all.map((e) => e.relativePath);
    assert.ok(rels.includes("RootNote.md"));
    assert.ok(rels.includes("Projects/Heron.md"));
    assert.equal(rels.includes(".obsidian/config.md"), false);
    assert.equal(rels.includes("templates/daily.md"), false);
    assert.equal(rels.includes("escape.md"), false, "escaping symlinks must never be indexed");

    const topOnly = scanVaultNotes(vault, { includeSubfolders: false, ignoreDirs: ["templates"] });
    assert.deepEqual(
      topOnly.map((e) => e.relativePath),
      ["RootNote.md"],
    );

    assert.throws(() => scanVaultNotes(vault, { subfolder: "../" }), /不允许|不存在/);
  } finally {
    cleanup(store, dir);
  }
});

test("obsidian plugin: fetchObsidianSourceItems filters hierarchical tags and produces content-hashed dedupe keys on edits", () => {
  const { store, dir, vault } = tempEnv();
  try {
    const noteFile = path.join(vault, "Plan.md");
    fs.writeFileSync(noteFile, "---\ntags: [project/heron]\n---\n# 计划\n初稿内容\n- [ ] 待办1", "utf8");
    fs.writeFileSync(path.join(vault, "Other.md"), "# 杂记\n#life", "utf8");

    const first = fetchObsidianSourceItems({ config: { path: vault, tag: "project" } }, {});
    assert.equal(first.length, 1);
    assert.match(first[0].title, /\[笔记\] 计划/);
    assert.match(first[0].abstract ?? "", /未完成待办: 1 条/);
    const idBefore = first[0].externalId;

    // Unchanged note keeps identical externalId (deduped cleanly).
    const same = fetchObsidianSourceItems({ config: { path: vault, tag: "project" } }, {});
    assert.equal(same[0].externalId, idBefore);

    // Editing the note changes contentHash -> fresh externalId enters inbox.
    fs.writeFileSync(noteFile, "---\ntags: [project/heron]\n---\n# 计划\n更新后的内容", "utf8");
    const edited = fetchObsidianSourceItems({ config: { path: vault, tag: "project" } }, {});
    assert.notEqual(edited[0].externalId, idBefore);
  } finally {
    cleanup(store, dir);
  }
});

test("obsidian plugin: readVaultNote supports wikilinks & blocks path traversal, and searchVaultNotes matches body/tags/links", () => {
  const { store, dir, vault } = tempEnv();
  try {
    fs.mkdirSync(path.join(vault, "Design"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, "Design", "Orchestrator.md"),
      "# 常驻编排器\n参考 [[WorkerPool]] 实现实时问答与任务分派。\n#architecture",
      "utf8",
    );

    // Read via wikilink title resolves nested path cleanly.
    const byLink = readVaultNote(vault, "[[Orchestrator|编排器]]");
    assert.equal(byLink.note.relativePath, "Design/Orchestrator.md");
    assert.match(byLink.content, /实时问答/);

    // Traversal and absolute paths must be rejected.
    assert.throws(() => readVaultNote(vault, "../secret.md"), /不允许/);
    assert.throws(() => readVaultNote(vault, path.join(dir, "secret.md")), /不允许/);

    // Search matches wikilink, tag, and body snippet.
    const byWiki = searchVaultNotes(vault, "WorkerPool");
    assert.equal(byWiki.length, 1);
    assert.equal(byWiki[0].matches[0].line, 2);

    const byTag = searchVaultNotes(vault, "", { tag: "architecture" });
    assert.equal(byTag.length, 1);
  } finally {
    cleanup(store, dir);
  }
});

test("obsidian plugin: tools, connection test, prompt isolation, hot-toggle gating, weekly label, and monitor-config parity", async () => {
  const { store, dir, vault } = tempEnv();
  try {
    assert.equal(pluginForSourceType("obsidian")?.id, "obsidian");
    assert.equal(sourceLabel("obsidian", "Vault"), "本地知识库");

    fs.writeFileSync(path.join(vault, "Journal.md"), "# 今日复盘\n完成了知识库插件。\n#daily", "utf8");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    // Disabled by default (requires user local vault path).
    assert.equal(plugins.enabled("obsidian"), false);
    const blocked = await executeTool(store, { allowedTools: ["notes_recent"] }, "notes_recent", {});
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    // Enable plugin and rely on source fallback for vault path.
    plugins.update("obsidian", { enabled: true });
    const src = store.addSource({ name: "My Vault", type: "obsidian", config: { path: vault } });

    const testRes = await testObsidianConnection({ store, config: plugins.config("obsidian") });
    assert.equal(testRes.ok, true);
    assert.match(testRes.message, /1 篇 Markdown 笔记/);

    const recentRes = await executeTool(store, { allowedTools: plugins.availableToolNames() }, "notes_recent", { limit: 5 });
    assert.equal(recentRes.isError, false);
    assert.match(recentRes.content[0].text, /今日复盘/);

    const searchRes = await executeTool(store, { allowedTools: plugins.availableToolNames() }, "notes_search", { query: "知识库" });
    assert.equal(searchRes.isError, false);
    assert.match(searchRes.content[0].text, /Journal\.md/);

    const readRes = await executeTool(store, { allowedTools: plugins.availableToolNames() }, "notes_read", { path: "Journal" });
    assert.equal(readRes.isError, false);
    assert.match(readRes.content[0].text, /完成了知识库插件/);

    // Prompt isolation: obsidian worker gets Obsidian instructions; arxiv worker does not.
    const obsPrompts = plugins.workerInstructionsFor("obsidian", plugins.availableToolNames()).join("\n");
    assert.match(obsPrompts, /本地知识库（Obsidian）插件/);
    assert.doesNotMatch(obsPrompts, /GitHub 仓库动态插件|Hugging Face 插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /本地知识库（Obsidian）插件/);

    // Monitor JSON config accepts all 3 new notes_* tools.
    const monitor = store.addMonitor({ name: "Watch Notes", intent: "track todos", sourceIds: [src.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [src.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["notes_recent", "notes_search", "notes_read"],
      }),
      monitor as any,
      [src as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("obsidian plugin: POST /api/plugins/obsidian/sources and POST /api/sources enforce enabled state and required path", async () => {
  const { store, dir, vault } = tempEnv();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // Disabled by default -> 409.
    const disabled = await fetch(`${base}/api/plugins/obsidian/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Vault", path: vault }),
    });
    assert.equal(disabled.status, 409);

    runtime.updatePlugin("obsidian", { enabled: true });

    // Missing required path -> 400.
    const missing = await fetch(`${base}/api/plugins/obsidian/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Vault" }),
    });
    assert.equal(missing.status, 400);

    // Valid creation via plugin endpoint.
    const okPlugin = await fetch(`${base}/api/plugins/obsidian/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Work Vault", path: vault, tag: "project", includeSubfolders: "false", maxItems: 50 }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "obsidian");
    assert.equal(body1.source.config.path, vault);
    assert.equal(body1.source.config.includeSubfolders, false);
    assert.equal(body1.source.config.maxItems, 30);

    // Valid creation via generic /api/sources endpoint.
    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Personal Notes", type: "obsidian", path: vault, tag: "daily" }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "obsidian");
    assert.equal(body2.source.config.tag, "daily");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
