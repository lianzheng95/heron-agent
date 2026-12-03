import test from "node:test";
import assert from "node:assert/strict";
import { chatSystemPrompt } from "../server/pi.js";
import type { AppState } from "../server/types.js";

const state = {
  version: 2,
  sources: [{ id: "src_1", name: "arXiv 办公智能体", type: "arxiv", config: {} }],
  monitors: [
    {
      id: "mon_1",
      name: "办公智能体论文",
      intent: "只看有代码的",
      sourceIds: ["src_1"],
      enabled: true,
      createdAt: "2026-11-01T00:00:00.000Z",
      volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
    },
  ],
  tasks: [],
  sessions: [],
  chatSessions: [],
  chat: [],
  settings: { provider: "deepseek", model: "deepseek-flash", demoMode: false },
} as unknown as AppState;

test("the chat prompt carries the long-term profile", () => {
  const prompt = chatSystemPrompt(state, {
    profile: "## 身份与场景\n- 在做办公智能体评测",
    recent: [],
    now: new Date("2026-11-28T09:30:00+08:00"),
  });
  assert.match(prompt, /在做办公智能体评测/);
  assert.match(prompt, /长期记忆/);
});

test("the chat prompt says when there is no profile instead of inventing one", () => {
  const prompt = chatSystemPrompt(state, { profile: "", recent: [] });
  assert.match(prompt, /还没有记录/);
});

test("a named owner is stated in the prompt; an unnamed one is a task to learn", () => {
  const named = chatSystemPrompt(state, { owner: { name: "老王", aliases: ["Leo"], timezone: "Asia/Shanghai" } });
  assert.match(named, /「老王」/);
  assert.match(named, /Leo/);
  assert.match(named, /Asia\/Shanghai/);

  const unnamed = chatSystemPrompt(state, {});
  assert.match(unnamed, /还不知道主人怎么称呼自己/);
});

test("the chat prompt tells the model what time it is", () => {
  const prompt = chatSystemPrompt(state, { now: new Date(2026, 10, 28, 15, 4) });
  assert.match(prompt, /2026-11-28 15:04/);
  assert.match(prompt, /周六/);
});

test("recent turns are replayed so a restart does not wipe the conversation", () => {
  const prompt = chatSystemPrompt(state, {
    recent: [
      { role: "user", text: "帮我把日报改成周报" },
      { role: "assistant", text: "改好了，每周五发。" },
    ],
  });
  assert.match(prompt, /他：帮我把日报改成周报/);
  assert.match(prompt, /你：改好了，每周五发。/);
});

test("precedence is explicit: boundaries beat intent", () => {
  const prompt = chatSystemPrompt(state);
  assert.match(prompt, /边界与约束 > 输出偏好 > 当前关注任务的 intent/);
});
