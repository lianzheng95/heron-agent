import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { TEMPLATES, applyTemplate, templateById } from "../server/templates.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-templates-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("every template is well formed", () => {
  assert.ok(TEMPLATES.length >= 5);
  for (const template of TEMPLATES) {
    assert.ok(template.id && template.title && template.description && template.intent);
    assert.ok(template.source.name);
    assert.ok(template.source.type === "arxiv" || template.source.type === "rss");
    assert.ok(["continuous", "immediate", "rate_limited"].includes(template.volume.mode));
    assert.equal(templateById(template.id)?.title, template.title);
  }
});

test("applying a template creates its source and an enabled monitor", () => {
  const { store, dir } = fixture();
  try {
    const { monitor, source } = applyTemplate(store, "hn-frontpage");
    assert.equal(monitor.name, "Hacker News 头条");
    assert.equal(monitor.enabled, true);
    assert.deepEqual(monitor.sourceIds, [source.id]);
    assert.equal(source.type, "rss");
    assert.equal(source.config.url, "https://hnrss.org/frontpage");
    assert.equal(monitor.volume.mode, "continuous");
    assert.ok(monitor.tools?.includes("web_fetch"));
  } finally {
    close(store, dir);
  }
});

test("applying the same template twice reuses the source but adds a monitor", () => {
  const { store, dir } = fixture();
  try {
    const sourcesBefore = store.listSources().length;
    const monitorsBefore = store.listMonitors().length;
    const first = applyTemplate(store, "agent-papers");
    const second = applyTemplate(store, "agent-papers");
    assert.equal(first.source.id, second.source.id, "the source is reused");
    assert.notEqual(first.monitor.id, second.monitor.id);
    assert.equal(store.listSources().length, sourcesBefore + 1, "only one source was added");
    assert.equal(store.listMonitors().length, monitorsBefore + 2);
    assert.equal(second.source.type, "arxiv");
  } finally {
    close(store, dir);
  }
});

test("an unknown template is rejected", () => {
  const { store, dir } = fixture();
  try {
    const before = store.listMonitors().length;
    assert.throws(() => applyTemplate(store, "nope"), /模板不存在/);
    assert.equal(store.listMonitors().length, before, "no monitor is created");
  } finally {
    close(store, dir);
  }
});
