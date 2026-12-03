import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { ALL_TOOLS, executeTool, GATEWAY_TOOLS, resolveAllowedTools } from "../server/gateway.js";
import { listOutbox } from "../server/outbox.js";
import { readProfile } from "../server/memory.js";

const ALL = [...GATEWAY_TOOLS];

function fixture(): { store: Store; dir: string; files: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-tools-"));
  const files = path.join(dir, "files");
  fs.mkdirSync(files, { recursive: true });
  process.env.FILES_ROOT = files;
  return { store: new Store(dir), dir, files };
}

function close(store: Store, dir: string, previousRoot: string | undefined): void {
  store.close();
  if (previousRoot === undefined) delete process.env.FILES_ROOT;
  else process.env.FILES_ROOT = previousRoot;
  fs.rmSync(dir, { recursive: true, force: true });
}

const context = { allowedTools: ALL, taskId: "task_1", monitorId: "mon_1" };

test("read_file reads inside the allowed folder", async () => {
  const previousRoot = process.env.FILES_ROOT;
  const { store, dir, files } = fixture();
  try {
    fs.writeFileSync(path.join(files, "notes.md"), "# 计划\n今晚写完总结\n", "utf8");
    const result = await executeTool(store, context, "read_file", { path: "notes.md" });
    assert.equal(result.isError, false);
    const body = result.content.map((block) => block.text).join("\n");
    assert.match(body, /今晚写完总结/);
    assert.match(body, /notes\.md/);
  } finally {
    close(store, dir, previousRoot);
  }
});

test("read_file refuses traversal, absolute paths and non-text files", async () => {
  const previousRoot = process.env.FILES_ROOT;
  const { store, dir, files } = fixture();
  try {
    fs.writeFileSync(path.join(dir, "outside.md"), "secret", "utf8");
    fs.writeFileSync(path.join(files, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(files, "binary.txt"), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    const traversal = await executeTool(store, context, "read_file", { path: "../outside.md" });
    assert.equal(traversal.isError, true);
    assert.match(traversal.content[0].text, /超出|不存在/);

    const absolute = await executeTool(store, context, "read_file", { path: path.join(dir, "outside.md") });
    assert.equal(absolute.isError, true);
    assert.match(absolute.content[0].text, /相对路径/);

    const binary = await executeTool(store, context, "read_file", { path: "binary.txt" });
    assert.equal(binary.isError, true);
    assert.match(binary.content[0].text, /二进制/);

    const png = await executeTool(store, context, "read_file", { path: "image.png" });
    assert.equal(png.isError, true);
    assert.match(png.content[0].text, /文本文件/);
  } finally {
    close(store, dir, previousRoot);
  }
});

test("list_files shows the folder without leaking absolute paths", async () => {
  const previousRoot = process.env.FILES_ROOT;
  const { store, dir, files } = fixture();
  try {
    fs.mkdirSync(path.join(files, "notes"));
    fs.writeFileSync(path.join(files, "notes", "todo.md"), "- 一件事", "utf8");

    const top = await executeTool(store, context, "list_files", { path: "." });
    assert.equal(top.isError, false);
    const topBody = top.content[0].text;
    assert.match(topBody, /notes/);
    assert.doesNotMatch(topBody, new RegExp(files.replace(/\\/g, "\\\\")));

    const nested = await executeTool(store, context, "list_files", { path: "notes" });
    assert.equal(nested.isError, false);
    assert.match(nested.content[0].text, /notes\/todo\.md/);
  } finally {
    close(store, dir, previousRoot);
  }
});

test("remember writes a durable fact and supersedes a correction", async () => {
  const previousRoot = process.env.FILES_ROOT;
  const { store, dir } = fixture();
  try {
    const first = await executeTool(store, context, "remember", {
      dimension: "output",
      content: "每周五发日报",
    });
    assert.equal(first.isError, false);
    assert.match(readProfile(store), /每周五发日报/);

    const second = await executeTool(store, context, "remember", {
      dimension: "output",
      content: "不要每周五发日报",
    });
    assert.equal(second.isError, false);
    assert.match(second.content[0].text, /替换/);
    const profile = readProfile(store);
    assert.match(profile, /不要每周五发日报/);
    assert.equal(profile.split("每周五发日报").length - 1, 1, "only the corrected fact remains");
  } finally {
    close(store, dir, previousRoot);
  }
});

test("remember rejects an unknown dimension instead of guessing", async () => {
  const previousRoot = process.env.FILES_ROOT;
  const { store, dir } = fixture();
  try {
    const result = await executeTool(store, context, "remember", { dimension: "misc", content: "随便" });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /identity/);
  } finally {
    close(store, dir, previousRoot);
  }
});

test("notify_user queues a message immediately, before the task finishes", async () => {
  const previousRoot = process.env.FILES_ROOT;
  const { store, dir } = fixture();
  try {
    const result = await executeTool(store, context, "notify_user", {
      title: "来源异常",
      body: "arXiv 连续三次 500，先停一下。",
    });
    assert.equal(result.isError, false);
    const messages = listOutbox(store);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].title, "来源异常");
    assert.equal(messages[0].status, "draft");
    assert.equal(messages[0].taskId, "task_1");
  } finally {
    close(store, dir, previousRoot);
  }
});

test("web_search explains how to configure a provider instead of failing silently", async () => {
  const previousRoot = process.env.FILES_ROOT;
  const savedTavily = process.env.TAVILY_API_KEY;
  const savedBrave = process.env.BRAVE_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.BRAVE_API_KEY;
  const { store, dir } = fixture();
  try {
    const result = await executeTool(store, context, "web_search", { query: "agent memory" });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /TAVILY_API_KEY|BRAVE_API_KEY/);
  } finally {
    close(store, dir, previousRoot);
    if (savedTavily !== undefined) process.env.TAVILY_API_KEY = savedTavily;
    if (savedBrave !== undefined) process.env.BRAVE_API_KEY = savedBrave;
  }
});

test("a tool outside the capability bundle is denied and audited", async () => {  const previousRoot = process.env.FILES_ROOT;
  const { store, dir } = fixture();
  try {
    const result = await executeTool(store, { allowedTools: ["web_fetch"], taskId: "task_2" }, "read_file", {
      path: "anything.md",
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /不在当前 Monitor/);
    const denied = store.db.all<{ name: string; status: string }>("SELECT name, status FROM tool_calls");
    assert.ok(denied.some((row) => row.name === "read_file" && row.status === "denied"));
  } finally {
    close(store, dir, previousRoot);
  }
});

test("a task without an explicit bundle gets every gateway tool", () => {
  // "Full permissions by default" is a product decision: a Monitor that never
  // narrowed its list must not silently lose half the capabilities.
  assert.deepEqual(resolveAllowedTools(undefined), [...GATEWAY_TOOLS]);
  assert.deepEqual(resolveAllowedTools({}), [...GATEWAY_TOOLS]);
  assert.deepEqual(resolveAllowedTools({ tools: [] }), [...GATEWAY_TOOLS]);
  assert.deepEqual(resolveAllowedTools({ tools: ["web_fetch"] }), ["web_fetch"]);
  assert.deepEqual([...ALL_TOOLS], [...GATEWAY_TOOLS]);
});
