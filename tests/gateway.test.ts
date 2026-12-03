import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { DEFAULT_TOOLS, executeTool } from "../server/gateway.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-gateway-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function context(allowed: string[]) {
  return { taskId: "task-1", runId: "run-1", monitorId: "mon-1", taskUrl: "https://arxiv.org/abs/2611.00001", allowedTools: allowed };
}

test("a tool outside the capability bundle is denied and audited", async () => {
  const { store, dir } = fixture();
  try {
    const result = await executeTool(store, context(["citations_lookup"]), "web_fetch", { url: "https://example.com" });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /CapabilityBundle/);

    const calls = store.listToolCalls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "web_fetch");
    assert.equal(calls[0].status, "denied");
    assert.equal(calls[0].monitorId, "mon-1");
  } finally {
    close(store, dir);
  }
});

test("web_fetch refuses private and loopback targets", async () => {
  const { store, dir } = fixture();
  try {
    for (const url of ["http://127.0.0.1:8080/admin", "http://localhost/x", "http://10.0.0.5/", "file:///etc/passwd"]) {
      const result = await executeTool(store, context([...DEFAULT_TOOLS]), "web_fetch", { url });
      assert.equal(result.isError, true, `expected ${url} to be rejected`);
    }
    assert.ok(store.listToolCalls().length >= 4);
    assert.ok(store.listToolCalls().every((call) => call.status !== "ok"));
  } finally {
    close(store, dir);
  }
});

test("citations_lookup falls back to the task URL and rejects a missing id", async () => {
  const { store, dir } = fixture();
  try {
    const noId = await executeTool(store, { ...context(["citations_lookup"]), taskUrl: "https://example.com/paper" }, "citations_lookup", {});
    assert.equal(noId.isError, true);
    assert.match(noId.content[0].text, /arXiv id/);
  } finally {
    close(store, dir);
  }
});

test("github_search_code reports a missing token instead of leaking one", async () => {
  const { store, dir } = fixture();
  const previous = process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_TOKEN;
  try {
    const result = await executeTool(store, context([...DEFAULT_TOOLS]), "github_search_code", { query: "agent memory" });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /GITHUB_TOKEN/);
  } finally {
    if (previous !== undefined) process.env.GITHUB_TOKEN = previous;
    close(store, dir);
  }
});

test("unknown tools fail closed", async () => {
  const { store, dir } = fixture();
  try {
    const result = await executeTool(store, context(["citations_lookup"]), "rm_rf", {});
    assert.equal(result.isError, true);
    assert.equal(store.listToolCalls()[0].status, "denied");
  } finally {
    close(store, dir);
  }
});
