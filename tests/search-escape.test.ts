import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { searchAll } from "../server/search.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-search-"));
  return { store: new Store(dir), dir };
}

test("LIKE metacharacters in a search query are literal, not wildcards", () => {
  const { store, dir } = fixture();
  try {
    const source = store.addSource({ name: "Search source", type: "rss", config: { url: "https://example.com/feed.xml" } });
    const addTask = (title: string, summary?: string) => {
      const task = store.insertTask({ sourceId: source.id, sourceName: source.name, externalId: `search-${title}`, title, url: "" });
      assert.ok(task);
      store.updateTask(task.id, { status: "done", summary, finishedAt: new Date().toISOString() });
    };
    addTask("税后 100% 完成");
    addTask("普通任务");
    addTask("下划线 a_b 任务");
    store.db.run(
      "INSERT INTO events (id, source_id, dedupe_key, title, url, abstract, published_at, received_at, status, routed_count) VALUES (?,?,?,?,?,?,?,?,?,?)",
      "evt_pct", source.id, "evt_pct", "事件 50% 折扣", "", "正文 50% 折扣", null, new Date().toISOString(), "ignored", 0,
    );
    store.db.run(
      "INSERT INTO events (id, source_id, dedupe_key, title, url, abstract, published_at, received_at, status, routed_count) VALUES (?,?,?,?,?,?,?,?,?,?)",
      "evt_plain", source.id, "evt_plain", "普通事件", "", null, null, new Date().toISOString(), "ignored", 0,
    );
    const session = store.createChatSession("search chat");
    store.addChat({ id: "msg_pct", sessionId: session.id, role: "assistant", text: "聊天里 100% 确认", createdAt: new Date().toISOString() });

    const percent = searchAll(store, "%");
    assert.equal(percent.tasks.length, 1, "only the literal-percent task matches");
    assert.equal(percent.events.length, 1, "only the literal-percent event matches");
    assert.equal(percent.messages.length, 1, "only the literal-percent message matches");
    assert.match(percent.tasks[0].title, /100%/);

    const underscore = searchAll(store, "_");
    assert.equal(underscore.tasks.length, 1, "only the literal underscore task matches");
    assert.match(underscore.tasks[0].title, /a_b/);

    assert.equal(searchAll(store, "普通").tasks.length, 1, "normal substring search still works");
    assert.equal(searchAll(store, "普通").events.length, 1);
    assert.equal(searchAll(store, "完全不存在").tasks.length, 0);
    assert.equal(searchAll(store, "100%").tasks.length, 1);
    assert.equal(searchAll(store, "50%").events.length, 1);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the events list search also treats % and _ literally", async () => {
  const { store, dir } = fixture();
  try {
    const { queryEvents } = await import("../server/events.js");
    const source = store.addSource({ name: "Events search", type: "rss", config: { url: "https://example.com/feed.xml" } });
    const addEvent = (id: string, title: string) =>
      store.db.run(
        "INSERT INTO events (id, source_id, dedupe_key, title, url, abstract, published_at, received_at, status, routed_count) VALUES (?,?,?,?,?,?,?,?,?,?)",
        id, source.id, id, title, "", null, null, new Date().toISOString(), "ignored", 0,
      );
    addEvent("evt_pct", "事件 50% 折扣");
    addEvent("evt_us", "事件 a_b");
    addEvent("evt_plain", "普通事件");

    const percent = queryEvents(store, { q: "%" });
    assert.equal(percent.total, 1);
    assert.equal(percent.events[0].title, "事件 50% 折扣");
    const underscore = queryEvents(store, { q: "_" });
    assert.equal(underscore.total, 1);
    assert.equal(underscore.events[0].title, "事件 a_b");
    assert.equal(queryEvents(store, { q: "普通" }).total, 1);
    assert.equal(queryEvents(store, { q: "50%" }).total, 1);
    assert.equal(queryEvents(store, { q: "不存在" }).total, 0);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
