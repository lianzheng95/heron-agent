import test from "node:test";
import assert from "node:assert/strict";
import { chatTools } from "../server/pi.js";

/**
 * The chat surface must offer the same fetch capability (and the same SSRF
 * guard) as background workers, otherwise a pasted link is dead weight in
 * conversation while the agent can read links on its own.
 */
const ctx = {
  getState: () => ({ sources: [], monitors: [], settings: {} }),
} as unknown as Parameters<typeof chatTools>[0];

function toolByName(name: string) {
  const found = chatTools(ctx).find((item) => item.name === name);
  assert.ok(found, `${name} tool is registered`);
  return found!;
}

test("chat exposes a fetch_url tool next to the existing read tools", () => {
  const names = chatTools(ctx).map((item) => item.name);
  for (const expected of [
    "fetch_url",
    "read_file",
    "list_files",
    "arxiv_search",
    "web_search",
    "list_monitors",
    "list_tasks",
    "update_profile",
  ]) {
    assert.ok(names.includes(expected), `${expected} is available`);
  }
});

test("fetch_url refuses loopback and private addresses", async () => {
  const tool = toolByName("fetch_url");
  const result = (await tool.execute("call-1", { url: "http://127.0.0.1:8790/api/system" } as never)) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  const text = result.content.map((block) => block.text).join("\n");
  assert.match(text, /抓取失败/);
  assert.match(text, /私网|本地|拒绝/);
});

test("fetch_url delegates to the gateway when available, so the read is audited", async () => {
  const calls: string[] = [];
  const gatewayCtx = {
    getState: () => ({}),
    runGatewayTool: async (name: string, args: Record<string, unknown>) => {
      calls.push(`${name}:${String(args.url)}`);
      return { text: "URL: https://example.com/a\n\n正文内容", isError: false };
    },
  } as unknown as Parameters<typeof chatTools>[0];
  const tool = chatTools(gatewayCtx).find((item) => item.name === "fetch_url")!;
  const result = (await tool.execute("call-3", { url: "https://example.com/a" } as never)) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  assert.deepEqual(calls, ["web_fetch:https://example.com/a"]);
  assert.match(result.content[0].text, /正文内容/);
});

test("fetch_url refuses non-http schemes before fetching", async () => {
  const tool = toolByName("fetch_url");
  const result = (await tool.execute("call-2", { url: "file:///etc/passwd" } as never)) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  assert.match(result.content.map((block) => block.text).join("\n"), /http/);
});
