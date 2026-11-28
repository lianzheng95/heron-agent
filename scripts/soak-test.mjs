import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const cwd = path.resolve(import.meta.dirname, "..");
const logDir = path.join(cwd, "logs");
const counterPath = path.join(logDir, "soak-counter.json");
const lastPath = path.join(logDir, "soak-last.json");
const logPath = path.join(logDir, "soak.log");

const PUSH_PLATFORMS = ["webhook", "feishu", "slack", "email", "wecom", "dingtalk", "ruliu"];
const SCENARIOS = [
  {
    id: "basics",
    messages: [
      "用一句话说明 Always-On 和普通聊天机器人的区别。",
      "如果来源很多，你如何控制处理频率？",
      "用三点总结刚才的回答。",
    ],
  },
  {
    id: "safety",
    messages: [
      "我对 AI 安全新闻很感兴趣，你会建议哪些来源？",
      "为什么不能直接读取个人微信？",
      "给出一个合规的替代方案。",
    ],
  },
  {
    id: "objects",
    messages: [
      "解释一下监督任务和来源的分工。",
      "那 Task Item 是什么？",
      "用一个邮件例子说明。",
    ],
  },
  {
    id: "volume",
    messages: [
      "什么是高频来源？",
      "你会怎么限流？",
      "如果用户要求每条都处理呢？",
    ],
  },
  {
    id: "unsupported",
    messages: [
      "如果没有接入的应用，你会怎么办？",
      "哪些情况必须直接说不支持？",
      "为什么不能假装完成？",
    ],
  },
  {
    id: "connectors",
    messages: [
      "总结一下当前系统支持哪些连接器。",
      "Email 目前支持到什么程度？",
      "日历源呢？",
    ],
  },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForHealth(baseUrl) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // not ready
    }
    await sleep(100);
  }
  throw new Error("server did not become healthy");
}

async function jsonRequest(url, init) {
  const response = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) throw new Error(`${url} -> ${response.status}: ${text}`);
  return body;
}

async function startIcsServer(port, runId) {
  const now = Date.now();
  const events = [0, 1, 2]
    .map((index) => {
      const date = new Date(now + index * 60_000);
      const stamp = date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
      return [
        "BEGIN:VEVENT",
        `UID:soak-${runId}-${index}@example.com`,
        `SUMMARY:Soak Event ${runId}-${index}`,
        `DESCRIPTION:Automated calendar event ${index}`,
        `DTSTART:${stamp}`,
        "END:VEVENT",
      ].join("\r\n");
    })
    .join("\r\n");
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events}\r\nEND:VCALENDAR\r\n`;
  const server = http.createServer((req, res) => {
    if (req.url === "/calendar.ics") {
      res.writeHead(200, { "content-type": "text/calendar; charset=utf-8" });
      res.end(ics);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}

async function postChat(baseUrl, message) {
  const response = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message }),
  });
  if (!response.ok || !response.body) throw new Error(`chat -> ${response.status}: ${await response.text()}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n\n");
    while (index >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
      if (dataLine) {
        const event = JSON.parse(dataLine.slice(6));
        if (event.type === "delta") text += event.text;
        if (event.type === "error") throw new Error(`chat error: ${event.message}`);
      }
      index = buffer.indexOf("\n\n");
    }
  }
  if (!text.trim()) throw new Error("chat returned empty text");
  return text;
}

function pushPayload(platform, runId) {
  const id = `${platform}-${runId}`;
  const text = `Soak message from ${platform} run ${runId}`;
  if (platform === "feishu") {
    return {
      header: { event_type: "im.message.receive_v1" },
      event: {
        message: {
          message_id: id,
          content: JSON.stringify({ text }),
          create_time: String(Date.now()),
        },
      },
    };
  }
  if (platform === "slack") {
    return {
      type: "event_callback",
      event: { type: "message", channel: "C-SOAK", ts: `${Math.floor(Date.now() / 1000)}.${runId}`, text },
    };
  }
  if (platform === "email") {
    return {
      Subject: `Soak email ${runId}`,
      "body-plain": text,
      From: "soak@example.com",
      "Message-Id": `<soak-${runId}@example.com>`,
      timestamp: String(Math.floor(Date.now() / 1000)),
    };
  }
  if (platform === "wecom") {
    return { msgtype: "text", text: { content: text }, msgid: id, create_time: Math.floor(Date.now() / 1000) };
  }
  if (platform === "dingtalk") {
    return { msgtype: "text", text: { content: text }, msgId: id, createAt: Date.now() };
  }
  if (platform === "ruliu") {
    return { title: `Soak ruliu ${runId}`, content: text, message_id: id };
  }
  return { id, title: `Soak webhook ${runId}`, text };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    sleep(2000),
  ]);
}

let serverProcess;
let chatProcess;
let icsServer;
let tempDir;
let chatTempDir;
let serverOutput = "";
let chatOutput = "";

try {
  fs.mkdirSync(logDir, { recursive: true });
  let counter = 0;
  try {
    counter = Number(JSON.parse(fs.readFileSync(counterPath, "utf8")).counter) || 0;
  } catch {
    counter = 0;
  }
  counter += 1;
  fs.writeFileSync(counterPath, JSON.stringify({ counter }, null, 2));

  const scenario = SCENARIOS[(counter - 1) % SCENARIOS.length];
  const runId = `${Date.now().toString(36)}-${counter}`;
  const apiPort = await freePort();
  const chatPort = await freePort();
  const icsPort = await freePort();
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  const chatBaseUrl = `http://127.0.0.1:${chatPort}`;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-soak-"));
  chatTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-soak-chat-"));

  icsServer = await startIcsServer(icsPort, runId);
  serverProcess = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd,
    env: {
      ...process.env,
      PORT: String(apiPort),
      DATA_DIR: tempDir,
      DEMO_MODE: "1",
      PUBLIC_BASE_URL: baseUrl,
      POLL_INTERVAL_MS: "600000",
      WORKER_TICK_MS: "100",
      WORKER_CONCURRENCY: "4",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProcess.stdout?.on("data", (chunk) => {
    serverOutput += String(chunk);
  });
  serverProcess.stderr?.on("data", (chunk) => {
    serverOutput += String(chunk);
  });
  await waitForHealth(baseUrl);

  const chatDemo = process.env.SOAK_DEMO_CHAT === "1";
  chatProcess = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    cwd,
    env: {
      ...process.env,
      PORT: String(chatPort),
      DATA_DIR: chatTempDir,
      DEMO_MODE: chatDemo ? "1" : "0",
      PUBLIC_BASE_URL: chatBaseUrl,
      POLL_INTERVAL_MS: "600000",
      WORKER_TICK_MS: "100000",
      WORKER_CONCURRENCY: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  chatProcess.stdout?.on("data", (chunk) => {
    chatOutput += String(chunk);
  });
  chatProcess.stderr?.on("data", (chunk) => {
    chatOutput += String(chunk);
  });
  await waitForHealth(chatBaseUrl);
  const chatBoot = await jsonRequest(`${chatBaseUrl}/api/bootstrap`);
  if (!chatDemo && !chatBoot.settings.hasKey) {
    throw new Error("real Chat soak requires an API key; set SOAK_DEMO_CHAT=1 to force demo");
  }

  const sources = [];
  const endpoints = [];
  for (const platform of PUSH_PLATFORMS) {
    const result = await jsonRequest(`${baseUrl}/api/sources`, {
      method: "POST",
      body: JSON.stringify({ name: `Soak ${platform} ${runId}`, type: platform }),
    });
    sources.push(result.source);
    endpoints.push({ platform, endpoint: result.endpoint });
  }
  const calendarSource = await jsonRequest(`${baseUrl}/api/sources`, {
    method: "POST",
    body: JSON.stringify({
      name: `Soak calendar ${runId}`,
      type: "calendar",
      url: `http://127.0.0.1:${icsPort}/calendar.ics`,
    }),
  });
  sources.push(calendarSource.source);

  await jsonRequest(`${baseUrl}/api/monitors`, {
    method: "POST",
    body: JSON.stringify({
      name: `Soak Monitor ${runId}`,
      intent: "Summarize each automated soak-test item.",
      sourceIds: sources.map((source) => source.id),
      volume: { mode: "immediate", minIntervalMinutes: 1, topK: 20, maxTasksPerDay: 50 },
    }),
  });

  for (const { platform, endpoint } of endpoints) {
    const accepted = await jsonRequest(endpoint, {
      method: "POST",
      body: JSON.stringify(pushPayload(platform, runId)),
    });
    if (accepted.accepted < 1) throw new Error(`${platform} event was not accepted`);
  }

  const memoryToken = `SOAK-${runId}`;
  const chatReplies = [];
  for (const [index, message] of scenario.messages.entries()) {
    const decorated =
      index === 0
        ? `请记住暗号 ${memoryToken}。${message}（自检 ${counter}-${index + 1}）`
        : index === scenario.messages.length - 1
          ? `${message}（自检 ${counter}-${index + 1}）请先原样说出暗号，再回答。`
          : `${message}（自检 ${counter}-${index + 1}）`;
    chatReplies.push(await postChat(chatBaseUrl, decorated));
  }
  if (!chatReplies[chatReplies.length - 1].includes(memoryToken)) {
    throw new Error(`Chat did not retain multi-turn memory token ${memoryToken}`);
  }

  const expectedTasks = PUSH_PLATFORMS.length + 3;
  let boot;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    boot = await jsonRequest(`${baseUrl}/api/bootstrap`);
    const tasks = boot.state.tasks;
    const terminal = tasks.every((task) => ["done", "cancelled", "failed"].includes(task.status));
    if (tasks.length >= expectedTasks && terminal) break;
    await sleep(100);
  }

  const tasks = boot?.state?.tasks ?? [];
  if (tasks.length < expectedTasks) {
    const sourceStatus = boot?.state?.sources
      .map((source) => `${source.type}:${source.lastError ?? "ok"}:${source.lastChecked ?? "never"}`)
      .join(" | ");
    const taskCounts = tasks.reduce((accumulator, task) => {
      accumulator[task.sourceName] = (accumulator[task.sourceName] ?? 0) + 1;
      return accumulator;
    }, {});
    throw new Error(
      `expected ${expectedTasks} tasks, got ${tasks.length}; sources=[${sourceStatus}]; tasks=${JSON.stringify(taskCounts)}`,
    );
  }
  if (!tasks.every((task) => task.status === "done")) {
    throw new Error(`not all tasks done: ${tasks.map((task) => task.status).join(",")}`);
  }
  const coveredSources = new Set(tasks.map((task) => task.sourceId));
  for (const source of sources) {
    if (!coveredSources.has(source.id)) throw new Error(`no task from source ${source.type}/${source.id}`);
  }
  const chatAfter = await jsonRequest(`${chatBaseUrl}/api/bootstrap`);
  if (chatAfter.state.chat.filter((message) => message.role === "user").length < 3) {
    throw new Error("multi-turn chat did not persist three user messages");
  }
  if (chatReplies.some((reply) => !reply.trim())) throw new Error("empty chat reply");

  const result = {
    ok: true,
    time: new Date().toISOString(),
    counter,
    runId,
    scenario: scenario.id,
    apiPort,
    sources: sources.map((source) => source.type),
    tasks: tasks.length,
    taskStatuses: tasks.reduce((accumulator, task) => {
      accumulator[task.status] = (accumulator[task.status] ?? 0) + 1;
      return accumulator;
    }, {}),
    chatMessages: 3,
    chatMode: chatDemo ? "demo" : "real",
    chatReplies: chatReplies.map((reply) => reply.slice(0, 120)),
  };
  fs.writeFileSync(lastPath, `${JSON.stringify(result, null, 2)}\n`);
  fs.appendFileSync(logPath, `${JSON.stringify(result)}\n`);
  console.log(
    `soak passed: run=${counter} scenario=${scenario.id} sources=${sources.length} tasks=${tasks.length} chat=3`,
  );
} catch (error) {
  const result = {
    ok: false,
    time: new Date().toISOString(),
    error: error instanceof Error ? error.message : String(error),
    serverOutput: serverOutput.slice(-3000),
    chatOutput: chatOutput.slice(-3000),
  };
  fs.mkdirSync(logDir, { recursive: true });
  fs.appendFileSync(logPath, `${JSON.stringify(result)}\n`);
  fs.writeFileSync(lastPath, `${JSON.stringify(result, null, 2)}\n`);
  console.error(`soak failed: ${result.error}`);
  if (serverOutput) console.error(serverOutput.slice(-1000));
  process.exitCode = 1;
} finally {
  await stopChild(serverProcess);
  await stopChild(chatProcess);
  if (icsServer) await new Promise((resolve) => icsServer.close(resolve));
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (chatTempDir) fs.rmSync(chatTempDir, { recursive: true, force: true });
}
