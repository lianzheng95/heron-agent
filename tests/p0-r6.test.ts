import test from "node:test";
import assert from "node:assert/strict";
import { SafeFetchError } from "../server/net.js";
import { githubRequestJson } from "../server/plugins/builtin/github.js";
import { hnRequestJson } from "../server/plugins/builtin/hackernews.js";
import { notionRequestJson } from "../server/plugins/builtin/notion.js";
import { todoistRequestJson } from "../server/plugins/builtin/todoist.js";
import { marketRequestJson } from "../server/plugins/builtin/finance-fx.js";
import { weatherRequestJson } from "../server/plugins/builtin/weather.js";
import { youtubeFetchText } from "../server/plugins/builtin/youtube.js";
import { buildFailedResult } from "../server/task-worker.js";
import { RunBudget } from "../server/budget.js";

test("P0-R6-01a: all earlier API plugins block 302 SSRF redirects to loopback/metadata IPs before hop 2", async () => {
  const seenUrls: string[] = [];
  const redirectToMetadata: typeof fetch = async (input) => {
    const u = String(input);
    seenUrls.push(u);
    if (u.startsWith("https://93.184.216.34")) {
      return new Response("", {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      });
    }
    return new Response(JSON.stringify({ secret: true }), { status: 200 });
  };

  const cases: Array<{ name: string; run: () => Promise<unknown> }> = [
    {
      name: "github",
      run: () =>
        githubRequestJson("/repos/a/b", {
          apiBaseUrl: "https://93.184.216.34",
          token: "ghp_test",
          fetchImpl: redirectToMetadata,
        }),
    },
    {
      name: "hackernews",
      run: () =>
        hnRequestJson("/search", {
          apiBaseUrl: "https://93.184.216.34",
          fetchImpl: redirectToMetadata,
        }),
    },
    {
      name: "notion",
      run: () =>
        notionRequestJson("GET", "/v1/users/me", {
          apiBaseUrl: "https://93.184.216.34",
          token: "secret_test",
          fetchImpl: redirectToMetadata,
        }),
    },
    {
      name: "todoist",
      run: () =>
        todoistRequestJson("/projects", {
          apiBaseUrl: "https://93.184.216.34",
          token: "todoist_test",
          fetchImpl: redirectToMetadata,
        }),
    },
    {
      name: "finance-fx",
      run: () =>
        marketRequestJson("https://93.184.216.34/latest", {
          providerLabel: "Frankfurter",
          fetchImpl: redirectToMetadata,
        }),
    },
    {
      name: "weather",
      run: () =>
        weatherRequestJson("https://93.184.216.34/forecast", {
          fetchImpl: redirectToMetadata,
        }),
    },
    {
      name: "youtube",
      run: () =>
        youtubeFetchText("https://93.184.216.34/feeds/videos.xml", {
          fetchImpl: redirectToMetadata,
        }),
    },
  ];

  for (const tc of cases) {
    seenUrls.length = 0;
    await assert.rejects(
      tc.run,
      (err: unknown) => err instanceof SafeFetchError,
      `${tc.name} must reject 302 redirect to metadata IP with SafeFetchError`,
    );
    assert.equal(seenUrls.length, 1, `${tc.name} must not issue hop 2 to metadata IP`);
  }
});

test("P0-R6-01b: GitHub & Notion strip Authorization header on cross-origin 302 redirect", async () => {
  const authHeaders: Array<string | undefined> = [];
  const crossOriginMock: typeof fetch = async (input, init) => {
    const u = String(input);
    const hdrs = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
    );
    authHeaders.push(hdrs["authorization"]);
    if (u.startsWith("https://origin-a.example")) {
      return new Response("", { status: 302, headers: { location: "https://origin-b.example/final" } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  await githubRequestJson("/repos/x/y", {
    apiBaseUrl: "https://origin-a.example",
    token: "ghp_super_secret",
    fetchImpl: crossOriginMock,
    skipPublicUrlCheck: true,
  });
  assert.deepEqual(authHeaders, ["Bearer ghp_super_secret", undefined]);

  authHeaders.length = 0;
  await notionRequestJson("GET", "/v1/users/me", {
    apiBaseUrl: "https://origin-a.example",
    token: "ntn_super_secret",
    fetchImpl: crossOriginMock,
    skipPublicUrlCheck: true,
  });
  assert.deepEqual(authHeaders, ["Bearer ntn_super_secret", undefined]);
});

test("P0-R6-04: buildFailedResult preserves worker steps, tokens, and USD cost on unhandled crash", () => {
  const budget = new RunBudget({ maxSteps: 10, maxCostUsd: 1, maxRuntimeMs: 60_000 });
  budget.addUsage({ inputTokens: 1200, outputTokens: 350, model: "deepseek-chat", costUsd: 0.0042 });
  budget.addStep();
  budget.addStep();

  const failed = buildFailedResult(new Error("provider stream reset"), budget);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "provider stream reset");
  assert.equal(failed.steps, 2);
  assert.equal(failed.inputTokens, 1200);
  assert.equal(failed.outputTokens, 350);
  assert.equal(failed.costUsd, 0.0042);
});
