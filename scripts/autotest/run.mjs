#!/usr/bin/env node
/**
 * Automated end-to-end test runner.
 *
 * For each iteration it starts a private AlwaysOn instance on `--port` with
 * `--data` (a clone of the live data directory), sends the scenario's real
 * user messages through /api/chat using the configured model, waits for the
 * background queue, captures DB/trace artifacts, runs detectors, and restores
 * the monitor/memory baseline. Nothing is simulated: every reply and trace
 * comes from the running app.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildScenarios } from "./scenarios.mjs";
import { detect, summarize } from "./detectors.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).map((item) => {
    const [key, value] = item.replace(/^--/, "").split("=");
    return [key, value ?? "true"];
  }),
);

const PORT = Number(args.port ?? 8788);
const DATA_DIR = path.resolve(args.data ?? "data-autotest");
const OUT_DIR = path.resolve(args.out ?? "logs/autotest");
const START = Number(args.start ?? 1);
const COUNT = Number(args.count ?? 1);
const BASE = `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(pathname, init) {
  const response = await fetch(`${BASE}${pathname}`, init);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  if (!response.ok) throw new Error(`${pathname} ${response.status}: ${body.error ?? text.slice(0, 200)}`);
  return body;
}

async function waitHealth(timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return await response.json();
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error(`server did not become healthy on ${BASE}`);
}

async function startServer(logFile) {
  const out = fs.openSync(logFile, "a");
  const child = spawn(process.execPath, ["dist/server/index.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(PORT), DATA_DIR, LOG_LEVEL: "info" },
    stdio: ["ignore", out, out],
  });
  child.on("exit", () => fs.closeSync(out));
  await waitHealth();
  return child;
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  const started = Date.now();
  while (child.exitCode === null && Date.now() - started < 8_000) await sleep(200);
  if (child.exitCode === null) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  }
  await sleep(400);
}

async function chatTurn(message) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  const events = [];
  let reply = "";
  let thinking = "";
  const tools = [];
  let usage = null;
  let error = null;
  try {
    const response = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const line = chunk.split("\n").find((item) => item.startsWith("data: "));
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line.slice(6));
        } catch {
          continue;
        }
        events.push(event);
        if (event.type === "delta") reply += event.text ?? "";
        else if (event.type === "thinking_delta") thinking += event.text ?? "";
        else if (event.type === "usage") usage = event;
        else if (event.type === "error") error = event.message ?? "error";
        else if (event.type === "tool" && event.phase === "start") {
          tools.push({ id: event.id, name: event.name, input: event.input, status: "running" });
        } else if (event.type === "tool" && event.phase === "end") {
          const tool = tools.find((item) => item.id === event.id);
          if (tool) Object.assign(tool, { status: event.isError ? "error" : "done", output: event.output, durationMs: event.durationMs });
          else tools.push({ id: event.id, name: event.name, status: event.isError ? "error" : "done", output: event.output });
        }
      }
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    clearTimeout(timer);
  }
  return {
    reply,
    thinking,
    tools,
    usage,
    error,
    latencyMs: Date.now() - started,
    events: events.filter((event) => event.type !== "delta" && event.type !== "thinking_delta"),
  };
}

async function drainQueue(timeoutMs = 120_000) {
  const started = Date.now();
  let stable = 0;
  while (Date.now() - started < timeoutMs) {
    const { system } = await api("/api/system");
    const busy = system.queue.queued + system.queue.running;
    if (busy === 0) {
      stable += 1;
      if (stable >= 3) return true;
    } else {
      stable = 0;
    }
    await sleep(1_000);
  }
  return false;
}

function snapshotMemory(target) {
  const source = path.join(DATA_DIR, "memory");
  if (!fs.existsSync(source)) return;
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });
}

function restoreMemory(snapshot) {
  const target = path.join(DATA_DIR, "memory");
  if (!fs.existsSync(snapshot)) return;
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(snapshot, target, { recursive: true });
}

async function restoreState(before) {
  const current = (await api("/api/bootstrap")).state;
  for (const monitor of current.monitors) {
    if (!before.monitors.some((item) => item.id === monitor.id)) {
      try {
        await api(`/api/monitors/${monitor.id}`, { method: "DELETE" });
      } catch {
        // already gone
      }
    }
  }
  for (const monitor of before.monitors) {
    const body = {
      name: monitor.name,
      enabled: monitor.enabled,
      sourceIds: monitor.sourceIds,
      intent: monitor.intent,
      volume: monitor.volume,
      maxSummaryChars: monitor.maxSummaryChars ?? null,
      tools: monitor.tools ?? [],
      output: monitor.output ?? { channel: "local", notify: "always" },
      group: monitor.group ?? "",
    };
    const existing = current.monitors.find((item) => item.id === monitor.id);
    try {
      if (existing) {
        await api(`/api/monitors/${monitor.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      } else {
        const created = await api("/api/monitors", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: monitor.name, intent: monitor.intent, sourceIds: monitor.sourceIds }),
        });
        await api(`/api/monitors/${created.monitor.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      }
    } catch (error) {
      console.error(`[restore] ${monitor.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function runIteration(index, baselineMemory) {
  const dir = path.join(OUT_DIR, `iter-${String(index).padStart(2, "0")}`);
  fs.mkdirSync(dir, { recursive: true });
  const startedAt = new Date().toISOString();
  const server = await startServer(path.join(dir, "server.log"));
  let before = null;
  try {
    const bootstrap = await api("/api/bootstrap");
    if (!bootstrap.settings.hasKey) throw new Error("test instance has no API key");
    before = bootstrap.state;
    const scenarios = buildScenarios({ monitors: before.monitors, sources: before.sources, tasks: before.tasks });
    const scenario = scenarios[(index - 1) % scenarios.length];

    const beforeTaskIds = new Set(before.tasks.map((task) => task.id));
    const beforeSessionIds = new Set(before.sessions.map((session) => session.id));
    const beforeRunIds = new Set((await api("/api/runs?limit=100")).runs.map((run) => run.id));

    const turns = [];
    for (let t = 0; t < scenario.turns.length; t += 1) {
      const spec = scenario.turns[t];
      const result = await chatTurn(spec.text);
      turns.push({
        index: t + 1,
        text: spec.text,
        expectsTool: spec.expectsTool,
        reply: result.reply,
        thinking: result.thinking,
        tools: result.tools,
        usage: result.usage,
        error: result.error,
        latencyMs: result.latencyMs,
      });
      fs.writeFileSync(path.join(dir, `turn-${t + 1}.json`), JSON.stringify(result, null, 2), "utf8");
      await sleep(400);
    }

    const drained = await drainQueue();
    const after = (await api("/api/bootstrap")).state;
    const runs = (await api("/api/runs?limit=100")).runs;
    const newTasks = after.tasks.filter((task) => !beforeTaskIds.has(task.id));
    const newSessions = after.sessions.filter((session) => !beforeSessionIds.has(session.id));
    const newRuns = runs.filter((run) => !beforeRunIds.has(run.id) && run.startedAt >= startedAt);
    const traces = [];
    for (const run of newRuns.filter((item) => item.tracePath).slice(0, 8)) {
      try {
        const { trace } = await api(`/api/runs/${run.id}/trace`);
        traces.push(trace);
        fs.writeFileSync(path.join(dir, `trace-${run.id}.json`), JSON.stringify(trace, null, 2), "utf8");
      } catch {
        // missing trace is reported by detectors
      }
    }

    const iteration = {
      index,
      scenario,
      startedAt,
      endedAt: new Date().toISOString(),
      turns,
      before: { monitors: before.monitors, sources: before.sources },
      after: { monitors: after.monitors, sources: after.sources, tasks: after.tasks },
      newTasks,
      newSessions,
      newRuns,
      traces,
      drained,
    };
    const { flags, stats } = detect(iteration);
    const report = { ...iteration, flags, stats, drained };
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2), "utf8");
    fs.writeFileSync(path.join(dir, "summary.md"), summarize(iteration, flags, stats), "utf8");
    return { index, scenario: scenario.id, flags, stats, drained };
  } finally {
    if (before) {
      try {
        await restoreState(before);
      } catch {
        // best effort: the next iteration verifies the baseline again
      }
    }
    await stopServer(server);
    restoreMemory(baselineMemory);
  }
}

const baselineMemory = path.join(OUT_DIR, "baseline-memory");
fs.mkdirSync(OUT_DIR, { recursive: true });
snapshotMemory(baselineMemory);

const results = [];
for (let index = START; index < START + COUNT; index += 1) {
  process.stdout.write(`[autotest] iteration ${index} ... `);
  try {
    const result = await runIteration(index, baselineMemory);
    const high = result.flags.filter((flag) => flag.severity === "high").length;
    const medium = result.flags.filter((flag) => flag.severity === "medium").length;
    results.push(result);
    console.log(`${result.scenario} turns=${result.stats.turns} high=${high} medium=${medium} drained=${result.drained}`);
  } catch (error) {
    console.log(`FAILED ${error instanceof Error ? error.message : String(error)}`);
    results.push({ index, error: error instanceof Error ? error.message : String(error) });
  }
}
fs.writeFileSync(
  path.join(OUT_DIR, `batch-${START}-${START + COUNT - 1}.json`),
  JSON.stringify(results, null, 2),
  "utf8",
);
