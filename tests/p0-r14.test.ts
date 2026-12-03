import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { getMemoryItem, recordMemoryItem } from "../server/memory-rsi.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS } from "../server/plugins/registry.js";
import type { PluginManifest } from "../server/plugins/types.js";
import { isRealPathContained, resolveContainedPath } from "../server/plugins/http-kit.js";
import { readVaultNote } from "../server/plugins/builtin/obsidian.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("p0-r14: Memory RSI supersedes plain-prose corrections without entity keys and upgrades layer durability", () => {
  const dir = makeTempDir("heron-p0-r14-mem-");
  const store = new Store(dir);
  try {
    // 1. Plain-prose positive memory followed by a shorter negation correction (no entityKeys)
    const oldRec = recordMemoryItem(store, {
      content: "每天早上 8 点定时推送 AI 行业早报给我",
      dimension: "output",
      layer: "episodic",
    });
    assert.equal(oldRec.action, "inserted");

    const correction = recordMemoryItem(store, {
      content: "不要再推送 AI 行业早报",
      dimension: "output",
      sourceKind: "user_correction",
    });
    assert.equal(correction.action, "superseded");
    assert.deepEqual(correction.affectedIds, [oldRec.item.id]);
    assert.equal(getMemoryItem(store, oldRec.item.id)?.status, "superseded");
    assert.equal(getMemoryItem(store, oldRec.item.id)?.supersededBy, correction.item.id);
    assert.equal(correction.item.content, "不要再推送 AI 行业早报");

    // 2. Unrelated negation boundary rules must coexist without falsely superseding each other
    const b1 = recordMemoryItem(store, {
      content: "不要在凌晨两点后发消息打扰",
      dimension: "boundaries",
      layer: "core",
    });
    const b2 = recordMemoryItem(store, {
      content: "不要推送未经核实的股票荐股广告",
      dimension: "boundaries",
      layer: "core",
    });
    assert.equal(b1.action, "inserted");
    assert.equal(b2.action, "inserted");
    assert.equal(getMemoryItem(store, b1.item.id)?.status, "active");
    assert.equal(getMemoryItem(store, b2.item.id)?.status, "active");

    // 3. Exact-hash reinforcement from episodic(monitor-scoped) -> core(global) must upgrade layer & decayRate
    const ep = recordMemoryItem(store, {
      content: "偏好使用简明中文要点输出结论",
      dimension: "output",
      layer: "episodic",
      monitorId: "mon_1",
    });
    assert.equal(ep.item.layer, "episodic");
    assert.equal(ep.item.monitorId, "mon_1");

    const promotedExact = recordMemoryItem(store, {
      content: "偏好使用简明中文要点输出结论",
      dimension: "output",
      layer: "core",
      sourceKind: "profile_sync",
    });
    assert.equal(promotedExact.action, "reinforced");
    assert.equal(promotedExact.item.id, ep.item.id);
    assert.equal(promotedExact.item.layer, "core");
    assert.equal(promotedExact.item.decayRate, 0);
    assert.equal(promotedExact.item.monitorId, undefined);

    // 4. Near-duplicate merge from episodic -> semantic must also upgrade layer & decayRate
    const epNear = recordMemoryItem(store, {
      content: "重点追踪大模型推理加速与量化部署进展",
      dimension: "interests",
      layer: "episodic",
    });
    const mergedSem = recordMemoryItem(store, {
      content: "重点追踪大模型推理加速与量化部署最新进展",
      dimension: "interests",
      layer: "semantic",
    });
    assert.equal(mergedSem.action, "merged");
    assert.equal(mergedSem.item.id, epNear.item.id);
    assert.equal(mergedSem.item.layer, "semantic");
    assert.ok(mergedSem.item.decayRate <= 0.01);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("p0-r14: PluginService masks password fields without secret:true, preserves them on blank PATCH, exposes canTest, and Runtime triggers onConfigChanged", async () => {
  const dir = makeTempDir("heron-p0-r14-plugin-");
  const store = new Store(dir);
  let runtime: Runtime | undefined;
  try {
    let configChangedCalls = 0;
    const customPlugin: PluginManifest = {
      id: "custom_pw_test",
      name: "Custom PW Test",
      description: "Verifies password masking and onConfigChanged",
      icon: "🔐",
      category: "capability",
      version: "1.0.0",
      defaultEnabled: true,
      fields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          required: true,
        },
        {
          key: "endpoint",
          label: "Endpoint",
          type: "text",
        },
      ],
      tools: [],
      onConfigChanged: () => {
        configChangedCalls += 1;
      },
    };

    const service = new PluginService(store, [...BUILTIN_PLUGINS, customPlugin]);

    // Save a password field that omitted `secret: true`
    const saved = service.update("custom_pw_test", {
      config: { apiToken: "super-secret-value-123", endpoint: "https://example.com" },
    });
    assert.ok(saved);
    const tokenField = saved.fields.find((f) => f.key === "apiToken");
    assert.equal(tokenField?.hasValue, true);
    assert.equal(tokenField?.value, undefined, "password field must never leak plaintext value in listViews()");
    assert.equal(saved.canTest, false, "plugin without test hook must advertise canTest=false");

    // Empty/whitespace PATCH must NOT wipe existing password field
    const kept = service.update("custom_pw_test", {
      config: { apiToken: "   ", endpoint: "https://example.org" },
    });
    assert.ok(kept);
    assert.equal(service.config("custom_pw_test").apiToken, "super-secret-value-123");
    assert.equal(service.config("custom_pw_test").endpoint, "https://example.org");

    // Explicit clearSecrets must remove it
    const cleared = service.update("custom_pw_test", { clearSecrets: ["apiToken"] });
    assert.ok(cleared);
    assert.equal(service.config("custom_pw_test").apiToken, undefined);
    assert.equal(cleared.fields.find((f) => f.key === "apiToken")?.hasValue, false);

    // Built-in canTest accuracy
    const views = service.listViews();
    assert.equal(views.find((p) => p.id === "core")?.canTest, false);
    assert.equal(views.find((p) => p.id === "rss")?.canTest, false);
    assert.equal(views.find((p) => p.id === "webhook")?.canTest, false);
    assert.equal(views.find((p) => p.id === "obsidian")?.canTest, true);
    assert.equal(views.find((p) => p.id === "feishu")?.canTest, true);

    // Runtime.updatePlugin must invoke manifest.onConfigChanged for non-Feishu plugins
    runtime = new Runtime(store);
    let runtimeHookCalled = 0;
    const origNotify = runtime.plugins.notifyChanged.bind(runtime.plugins);
    runtime.plugins.notifyChanged = async (id: string) => {
      if (id === "obsidian") runtimeHookCalled += 1;
      await origNotify(id);
    };
    runtime.updatePlugin("obsidian", { enabled: true });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(runtimeHookCalled, 1, "Runtime.updatePlugin must call plugins.notifyChanged for non-feishu plugins");
    await service.notifyChanged("custom_pw_test");
    assert.equal(configChangedCalls, 1);
  } finally {
    await runtime?.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("p0-r14: PluginsView auto-saves dirty config before testing, hides test button when canTest=false, syncs drafts, and guards NaN", () => {
  const source = fs.readFileSync(path.resolve("web/src/PluginsView.tsx"), "utf8");
  // Password fields treated as write-only in draftFor
  assert.match(source, /else if \(field\.secret \|\| field\.type === "password"\)/);
  // NaN guard in buildConfigPatch and buildSourceBody
  assert.match(source, /const parsed = Number\(text\);\s*if \(!Number\.isFinite\(parsed\)\) continue;/);
  assert.match(source, /const parsed = Number\(text\);\s*if \(Number\.isFinite\(parsed\)\) body\[field\.key\] = parsed;/);
  // External refresh draft synchronization
  assert.match(source, /lastSyncedRef\.current === fieldsSignature/);
  assert.match(source, /if \(dirtyCountRef\.current === 0\)/);
  // Auto-save dirty config before testPlugin
  assert.match(source, /if \(dirty\.length > 0\)[\s\S]*?updatePlugin\(plugin\.id, \{ config: patch \}\)[\s\S]*?testPlugin\(plugin\.id\)/);
  // Only show test button when plugin supports testing
  assert.match(source, /plugin\.canTest !== false/);
  assert.match(source, /保存并测试/);
});

test("p0-r14: local path containment allows legitimate ..* filenames while strictly blocking parent traversal & sibling prefix escapes", () => {
  const base = makeTempDir("heron-p0-r14-path-");
  const vaultDir = path.join(base, "vault");
  const siblingDir = path.join(base, "vault-evil");
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  try {
    const dotDotNote = path.join(vaultDir, "...thoughts.md");
    const twoDotNote = path.join(vaultDir, "..inbox.md");
    const outsideNote = path.join(base, "outside.md");
    const siblingNote = path.join(siblingDir, "secret.md");

    fs.writeFileSync(dotDotNote, "# Deep Thoughts\n\nLegitimate Obsidian note.\n", "utf8");
    fs.writeFileSync(twoDotNote, "# Inbox\n\nTwo-dot prefix filename.\n", "utf8");
    fs.writeFileSync(outsideNote, "# Outside\n\nMust stay blocked.\n", "utf8");
    fs.writeFileSync(siblingNote, "# Sibling\n\nMust stay blocked.\n", "utf8");

    // Legitimate `..*` filenames inside root MUST be accepted
    assert.equal(resolveContainedPath(vaultDir, dotDotNote), fs.realpathSync(dotDotNote));
    assert.equal(resolveContainedPath(vaultDir, twoDotNote), fs.realpathSync(twoDotNote));
    const readTriple = readVaultNote(vaultDir, "...thoughts.md");
    assert.equal(readTriple.note.title, "Deep Thoughts");
    const readDouble = readVaultNote(vaultDir, "..inbox.md");
    assert.equal(readDouble.note.title, "Inbox");

    // True escapes MUST remain blocked
    assert.equal(resolveContainedPath(vaultDir, outsideNote), undefined);
    assert.equal(resolveContainedPath(vaultDir, siblingNote), undefined);
    assert.equal(resolveContainedPath(vaultDir, path.join(vaultDir, "..")), undefined);
    assert.equal(isRealPathContained(fs.realpathSync(vaultDir), fs.realpathSync(base)), false);
    assert.equal(isRealPathContained(fs.realpathSync(vaultDir), fs.realpathSync(siblingNote)), false);
    assert.throws(() => readVaultNote(vaultDir, "../outside.md"), /不允许/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
