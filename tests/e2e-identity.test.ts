import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function waitForServer(baseUrl: string): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // not ready yet
    }
    await sleep(100);
  }
  throw new Error("server did not start");
}

test("end-to-end: onboarding registers the owner, then a card carries it", { timeout: 45_000 }, async () => {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-identity-e2e-"));
  const baseUrl = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  const logPath = path.join(dir, "server.log");

  try {
    const logFd = fs.openSync(logPath, "a");
    child = spawn(process.execPath, [path.resolve("dist-test/server/index.js")], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dir,
        DEMO_MODE: "1",
        POLL_INTERVAL_MS: "60000",
        WORKER_TICK_MS: "200",
        LOG_LEVEL: "error",
        // Keep the onboarding interview on the scripted path: no provider key
        // means no model call, which also makes this test deterministic offline.
        DEEPSEEK_API_KEY: "",
        ANTHROPIC_API_KEY: "",
      },
      stdio: ["ignore", logFd, logFd],
    });
    fs.closeSync(logFd);
    await waitForServer(baseUrl);

    const headers = { "content-type": "application/json", "x-user": encodeURIComponent("owner_test") };

    // 1. A fresh account has no account id exposed until it logs in.
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner_test" }),
    });
    assert.equal(login.status, 200);

    const ownerBefore = (await (await fetch(`${baseUrl}/api/owner`, { headers })).json()) as {
      owner: { onboardedAt?: string };
      account: { userId: string; username: string };
    };
    assert.match(ownerBefore.account.userId, /^usr_/, "every account gets an immutable id");
    assert.equal(ownerBefore.owner.onboardedAt, undefined, "a new account still needs onboarding");

    // 2. The onboarding interview writes identity + profile + first monitor.
    const onboard = await fetch(`${baseUrl}/api/onboarding`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "老王",
        timezone: "Asia/Shanghai",
        identity: "在做个人助理产品",
        goals: "三个月内跑通付费用户",
        interests: "AI agent 工程",
        output: "中文、先给结论",
        boundaries: "不要替我答应别人的请求",
        watch: { kind: "arxiv", target: "agent memory" },
      }),
    });
    assert.equal(onboard.status, 200);
    const onboarded = (await onboard.json()) as {
      owner: { name: string; timezone: string; onboardedAt: string };
      profileEntries: number;
      monitor: { id: string; name: string } | null;
    };
    assert.equal(onboarded.owner.name, "老王");
    assert.equal(onboarded.owner.timezone, "Asia/Shanghai");
    assert.ok(onboarded.owner.onboardedAt);
    assert.equal(onboarded.profileEntries, 5, "every answered dimension is written");
    assert.ok(onboarded.monitor, "the optional first watch creates a monitor");

    const state = (await (await fetch(`${baseUrl}/api/bootstrap`, { headers })).json()) as {
      state: { monitors: Array<{ name: string; sourceIds: string[] }>; sources: Array<{ id: string; type: string }> };
      settings: { owner: { name: string }; account: { userId: string } };
    };
    assert.equal(state.settings.owner.name, "老王");
    assert.equal(state.state.monitors.length, 1);
    const first = state.state.monitors[0];
    const source = state.state.sources.find((item) => item.id === first.sourceIds[0]);
    assert.equal(source?.type, "arxiv");

    // 3. Export the identity card, change the name, then import it back.
    const exported = (await (await fetch(`${baseUrl}/api/identity/export`, { headers })).json()) as {
      card: { version: number; owner: { name: string }; profile: string };
    };
    assert.equal(exported.card.version, 1);
    assert.equal(exported.card.owner.name, "老王");
    assert.match(exported.card.profile, /个人助理产品/);

    await fetch(`${baseUrl}/api/owner`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "临时改名" }),
    });

    const imported = await fetch(`${baseUrl}/api/identity/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card: exported.card, includeProfile: true }),
    });
    assert.equal(imported.status, 200);
    const afterImport = (await imported.json()) as { owner: { name: string } };
    assert.equal(afterImport.owner.name, "老王", "the card wins");

    // 4. Verification codes are issued with a six-digit code and can be cancelled.
    const started = (await (
      await fetch(`${baseUrl}/api/owner/verify`, { method: "POST", headers })
    ).json()) as { pending: { code: string } };
    assert.match(started.pending.code, /^\d{6}$/);
    const bootstrapVerify = (await (await fetch(`${baseUrl}/api/bootstrap`, { headers })).json()) as {
      settings: { pendingVerify: { code: string } | null };
    };
    assert.equal(bootstrapVerify.settings.pendingVerify?.code, started.pending.code);
    await fetch(`${baseUrl}/api/owner/verify`, { method: "DELETE", headers });
    const cleared = (await (await fetch(`${baseUrl}/api/bootstrap`, { headers })).json()) as {
      settings: { pendingVerify: unknown };
    };
    assert.equal(cleared.settings.pendingVerify, null);

    // 5. The conversational interview, on a second account.
    const chatHeaders = { ...headers, "x-user": encodeURIComponent("chat_owner") };
    await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "chat_owner" }),
    });
    const firstQuestion = (await (await fetch(`${baseUrl}/api/onboarding`, { headers: chatHeaders })).json()) as {
      onboarding: { active: boolean; question?: { prompt: string }; history: unknown[] };
    };
    assert.equal(firstQuestion.onboarding.active, true);
    assert.match(firstQuestion.onboarding.question?.prompt ?? "", /怎么称呼你/);

    const answers = ["阿宝", "做人形机器人", "跳过"];
    let last:
      | { onboarding: { done: boolean; summary?: string; history: Array<{ role: string; text: string }> } }
      | undefined;
    for (const text of answers) {
      last = (await (
        await fetch(`${baseUrl}/api/onboarding/answer`, {
          method: "POST",
          headers: chatHeaders,
          body: JSON.stringify({ text }),
        })
      ).json()) as typeof last;
    }
    assert.equal(last?.onboarding.done, true);
    assert.match(last?.onboarding.summary ?? "", /阿宝/);
    assert.equal(
      last?.onboarding.history.filter((message) => message.role === "user").length,
      3,
      "two core answers plus the optional watch question",
    );

    const chatOwner = (await (await fetch(`${baseUrl}/api/owner`, { headers: chatHeaders })).json()) as {
      owner: { name: string; onboardedAt?: string };
    };
    assert.equal(chatOwner.owner.name, "阿宝");
    assert.ok(chatOwner.owner.onboardedAt);

    const chatProfile = (await (await fetch(`${baseUrl}/api/memory`, { headers: chatHeaders })).json()) as {
      memory: { entries: Array<{ text: string }> };
    };
    assert.ok(
      chatProfile.memory.entries.some((entry) => entry.text.includes("人形机器人")),
      "the conversation writes the same USER.md the form does",
    );

    // Editing a recorded answer goes through the memory API the UI uses.
    const entry = chatProfile.memory.entries.find((item) => (item as { text: string }).text.includes("人形机器人")) as unknown as {
      dimension: string;
      line: number;
    };
    const edited = await fetch(`${baseUrl}/api/memory/entry`, {
      method: "PATCH",
      headers: chatHeaders,
      body: JSON.stringify({ dimension: entry.dimension, line: entry.line, text: "做人形机器人（改）" }),
    });
    assert.equal(edited.status, 200);
    const afterEdit = (await (await fetch(`${baseUrl}/api/memory`, { headers: chatHeaders })).json()) as {
      memory: { entries: Array<{ text: string }> };
    };
    assert.ok(afterEdit.memory.entries.some((item) => item.text.includes("（改）")));
  } finally {
    child?.kill();
    await sleep(200);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
