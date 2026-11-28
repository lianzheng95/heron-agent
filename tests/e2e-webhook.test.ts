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
      // server not ready yet
    }
    await sleep(100);
  }
  throw new Error("server did not start");
}

test("end-to-end: Feishu webhook -> inbox -> Monitor -> Task Worker -> outbox", { timeout: 45_000 }, async () => {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-e2e-"));
  const baseUrl = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  const logPath = path.join(dir, "server.log");
  const readLog = (): string => {
    try {
      return fs.readFileSync(logPath, "utf8");
    } catch {
      return "";
    }
  };

  try {
    // The sandbox used by some CI runners rejects piped stdio, so the server's
    // output goes to a log file instead of a pipe.
    const logFd = fs.openSync(logPath, "a");
    child = spawn(process.execPath, [path.resolve("dist-test/server/index.js")], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dir,
        DEMO_MODE: "1",
        PUBLIC_BASE_URL: baseUrl,
        POLL_INTERVAL_MS: "60000",
        WORKER_TICK_MS: "100",
        DEMO_RUN_MS: "20",
        OUTBOX_AGGREGATE_MS: "0",
        // Multi-user server: legacy calls without x-user map to the test-only
        // `local` user. Production never sets this.
        ALLOW_ANONYMOUS: "1",
      },
      stdio: ["ignore", logFd, logFd],
    });
    fs.closeSync(logFd);

    await waitForServer(baseUrl);

    const sourceResponse = await fetch(`${baseUrl}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Feishu E2E", type: "feishu" }),
    });
    assert.equal(sourceResponse.status, 200);
    const sourceBody = (await sourceResponse.json()) as {
      source: { id: string; type: string };
      endpoint: string;
    };
    assert.equal(sourceBody.source.type, "feishu");

    const challenge = await fetch(sourceBody.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "challenge-1" }),
    });
    assert.equal(challenge.status, 200);
    assert.deepEqual(await challenge.json(), { challenge: "challenge-1" });

    const monitorResponse = await fetch(`${baseUrl}/api/monitors`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Incident Monitor",
        intent: "总结重要事故消息",
        sourceIds: [sourceBody.source.id],
        volume: { mode: "immediate", minIntervalMinutes: 1, topK: 5, maxTasksPerDay: 20 },
      }),
    });
    assert.equal(monitorResponse.status, 200);
    const monitorBody = (await monitorResponse.json()) as { monitor: { id: string } };

    // The form editor sends the whole config back through PUT.
    const replaceResponse = await fetch(`${baseUrl}/api/monitors/${monitorBody.monitor.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Incident Monitor",
        enabled: true,
        sourceIds: [sourceBody.source.id],
        intent: "总结重要事故消息，一句话说清影响面",
        volume: { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 },
        tools: ["web_fetch"],
        output: { channel: "local", notify: "always" },
      }),
    });
    assert.equal(replaceResponse.status, 200);
    const replaced = (await replaceResponse.json()) as {
      monitor: { intent: string; tools: string[]; output: { channel: string; notify: string } };
    };
    assert.match(replaced.monitor.intent, /影响面/);
    assert.deepEqual(replaced.monitor.tools, ["web_fetch"]);
    assert.equal(replaced.monitor.output.channel, "local");
    assert.equal(replaced.monitor.output.notify, "always");

    const hook = await fetch(sourceBody.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        header: { event_type: "im.message.receive_v1" },
        event: {
          message: {
            message_id: "om_e2e_1",
            content: JSON.stringify({ text: "Production incident: checkout failing" }),
            create_time: String(Date.now()),
          },
        },
      }),
    });
    assert.equal(hook.status, 200);
    assert.deepEqual(await hook.json(), { ok: true, accepted: 1, created: 1, buffered: 0, skipped: 0 });

    let task: { title: string; status: string; summary?: string } | undefined;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const boot = (await (await fetch(`${baseUrl}/api/bootstrap`)).json()) as {
        state: { tasks: Array<{ title: string; status: string; summary?: string }> };
      };
      task = boot.state.tasks[0];
      if (task?.status === "done") break;
      await sleep(100);
    }

    assert.ok(task, `task created; server output:\n${readLog()}`);
    assert.equal(task.title, "Production incident: checkout failing");
    assert.equal(task.status, "done");
    assert.match(task.summary ?? "", /演示摘要/);

    const events = (await (await fetch(`${baseUrl}/api/events`)).json()) as {
      events: Array<{ id: string; status: string; title: string }>;
    };
    assert.equal(events.events.length, 1, "the inbound message is recorded in the inbox");
    assert.equal(events.events[0].status, "routed");
    assert.equal(events.events[0].title, "Production incident: checkout failing");

    // Manual hand-off from the inbox: the same item already has a task, so it
    // must be skipped rather than duplicated.
    const manualRoute = await fetch(`${baseUrl}/api/events/route`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventIds: [events.events[0].id], monitorId: monitorBody.monitor.id }),
    });
    assert.equal(manualRoute.status, 200);
    assert.deepEqual(await manualRoute.json(), { ok: true, created: 0, skipped: 1, missing: 0 });

    let outbox: Array<{ status: string; body: string }> = [];
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const body = (await (await fetch(`${baseUrl}/api/outbox`)).json()) as {
        outbox: Array<{ status: string; body: string }>;
      };
      outbox = body.outbox;
      if (outbox.some((message) => message.status === "sent")) break;
      await sleep(100);
    }
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].status, "sent");
    assert.match(outbox[0].body, /checkout failing/);

    const system = (await (await fetch(`${baseUrl}/api/system`)).json()) as {
      system: { events: { total: number }; queue: { queued: number; running: number } };
    };
    assert.equal(system.system.events.total, 1);
    assert.equal(system.system.queue.queued, 0);
    assert.equal(system.system.queue.running, 0);

    const ready = await fetch(`${baseUrl}/api/ready`);
    assert.equal(ready.status, 200);
    assert.equal(((await ready.json()) as { ok: boolean }).ok, true);

    const metrics = await (await fetch(`${baseUrl}/api/metrics`)).text();
    assert.match(metrics, /alwayson_build_info\{version="[^"]+",schema="\d+"\} 1/);
    assert.match(metrics, /alwayson_events_total 1/);

    const foreignOrigin = await fetch(`${baseUrl}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ name: "evil", type: "rss", url: "https://example.com/feed" }),
    });
    assert.equal(foreignOrigin.status, 403, "foreign browser origins cannot drive the API");

    const localOrigin = await fetch(`${baseUrl}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ name: "Second feed", type: "rss", url: "https://example.com/feed" }),
    });
    assert.equal(localOrigin.status, 200);

    const backup = await fetch(`${baseUrl}/api/admin/backup`, { method: "POST" });
    assert.equal(backup.status, 200);
    const backupBody = (await backup.json()) as { backup: { path: string; bytes: number } };
    assert.ok(fs.existsSync(backupBody.backup.path));
    assert.ok(backupBody.backup.bytes > 0);

    const toolCalls = (await (await fetch(`${baseUrl}/api/tool-calls`)).json()) as { ok: boolean };
    assert.equal(toolCalls.ok, true);
  } finally {
    await stopChild(child);
    await removeDir(dir);
  }
});

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise<void>((resolve) => child.once("exit", () => resolve())),
    sleep(3_000),
  ]);
}

/** Windows keeps the SQLite files locked for a moment after the process exits. */
async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(100);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
