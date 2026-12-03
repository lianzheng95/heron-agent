import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { nowIso } from "../server/clock.js";
import { readProfile } from "../server/memory.js";
import type { ProfileProbeQuestion } from "../server/types.js";
import {
  PROFILE_PROBE_DEFAULTS,
  PROFILE_PROBE_META_KEYS,
  countUserTurns,
  generateProbeQuestion,
  getProbeQuestion,
  markProbeShown,
  parseProbeModelOutput,
  probeFallbackQuestion,
  probeStatus,
  readProbeConfig,
  recordProbeAnswer,
  registerProbeQuestion,
  shouldAskProbe,
  writeProbeConfig,
} from "../server/profile-probe.js";

const PROVIDER_ENV_VARS = [
  "DEEPSEEK_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
];

interface Fixture {
  store: Store;
  dir: string;
  restoreEnv: () => void;
}

/**
 * A temp-dir store with every provider key removed from the environment, so
 * `askable` does not depend on the developer machine. Tests grant a key in
 * memory when they need one.
 */
function fixture(): Fixture {
  const saved = new Map<string, string | undefined>();
  for (const name of PROVIDER_ENV_VARS) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-probe-"));
  const store = new Store(dir);
  store.updateSettings({ provider: "deepseek", model: "deepseek-flash" });
  return {
    store,
    dir,
    restoreEnv: () => {
      for (const name of PROVIDER_ENV_VARS) {
        const value = saved.get(name);
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  };
}

function close(target: Fixture): void {
  target.store.close();
  target.restoreEnv();
  fs.rmSync(target.dir, { recursive: true, force: true });
}

/** Pretend this install has a model configured (in-memory key, no network). */
function grantKey(store: Store): void {
  store.config.keys = { ...(store.config.keys ?? {}), deepseek: "test-key" };
}

function addUserTurn(store: Store, sessionId: string, text: string, index: number): void {
  store.addChat({
    id: `msg_user_${index}_${Math.random().toString(16).slice(2, 8)}`,
    sessionId,
    role: "user",
    text,
    createdAt: nowIso(),
  });
}

function readConfigFile(dir: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8")) as Record<string, any>;
}

function fakeQuestion(overrides: Partial<ProfileProbeQuestion> = {}): ProfileProbeQuestion {
  return {
    id: "probe_test_question",
    prompt: "你平时怎么安排一天的工作？",
    options: [
      { id: "a", label: "上午专注写代码" },
      { id: "b", label: "随时处理消息" },
      { id: "c", label: "晚上集中干活" },
    ],
    dimension: "identity",
    notice: true,
    askedAt: nowIso(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------- defaults

test("defaults are on with every 5 turns, and askable tracks the model key", () => {
  assert.deepEqual(PROFILE_PROBE_DEFAULTS, { enabled: true, everyK: 5 });
  const local = fixture();
  try {
    const config = readProbeConfig(local.store);
    assert.equal(config.enabled, true);
    assert.equal(config.everyK, 5);
    assert.equal(config.noticeSeenAt, undefined);
    assert.equal(config.disabledReason, undefined);

    const status = probeStatus(local.store);
    assert.equal(status.enabled, true);
    assert.equal(status.everyK, 5);
    assert.equal(status.askable, false, "no provider key means nothing can be generated");
    assert.equal(status.noticeSeen, false);
    assert.equal(status.answered, 0);
    assert.equal(status.skipped, 0);
    assert.equal(status.dismissed, 0);
    assert.equal(status.lastAskedAt, undefined);

    grantKey(local.store);
    assert.equal(probeStatus(local.store).askable, true);
  } finally {
    close(local);
  }
});

// ---------------------------------------------------------------------- everyK

test("countUserTurns and shouldAskProbe follow 'ask on every K-th user turn'", () => {
  const local = fixture();
  try {
    const session = local.store.createChatSession("测试对话");
    grantKey(local.store);
    assert.equal(countUserTurns(local.store, session.id), 0);
    assert.equal(shouldAskProbe(local.store, session.id), false, "the first turn must not be a probe turn");

    for (let index = 1; index <= 4; index += 1) {
      addUserTurn(local.store, session.id, `第 ${index} 条`, index);
      assert.equal(countUserTurns(local.store, session.id), index);
      assert.equal(shouldAskProbe(local.store, session.id), false, `turn ${index} is not a K-th turn`);
    }
    addUserTurn(local.store, session.id, "第 5 条", 5);
    assert.equal(countUserTurns(local.store, session.id), 5);
    assert.equal(shouldAskProbe(local.store, session.id), true);

    addUserTurn(local.store, session.id, "第 6 条", 6);
    assert.equal(shouldAskProbe(local.store, session.id), false);

    for (let index = 7; index <= 10; index += 1) addUserTurn(local.store, session.id, `第 ${index} 条`, index);
    assert.equal(countUserTurns(local.store, session.id), 10);
    assert.equal(shouldAskProbe(local.store, session.id), true);

    // Assistant replies do not count, and an unknown session has no turns.
    local.store.addChat({
      id: "msg_assistant_1",
      sessionId: session.id,
      role: "assistant",
      text: "好的",
      createdAt: nowIso(),
    });
    assert.equal(countUserTurns(local.store, session.id), 10);
    assert.equal(countUserTurns(local.store, "chat_missing"), 0);

    // Every 2 turns shifts the cadence.
    writeProbeConfig(local.store, { everyK: 2 });
    assert.equal(shouldAskProbe(local.store, session.id), true);
    writeProbeConfig(local.store, { everyK: 7 });
    assert.equal(shouldAskProbe(local.store, session.id), false);
  } finally {
    close(local);
  }
});

// ----------------------------------------------------------------------- config

test("everyK is clamped to 2..50 and config changes are persisted", () => {
  const local = fixture();
  try {
    assert.equal(writeProbeConfig(local.store, { everyK: 1 }).everyK, 2);
    assert.equal(writeProbeConfig(local.store, { everyK: -9 }).everyK, 2);
    assert.equal(writeProbeConfig(local.store, { everyK: 999 }).everyK, 50);
    assert.equal(writeProbeConfig(local.store, { everyK: 2.6 }).everyK, 3);
    assert.equal(writeProbeConfig(local.store, { everyK: Number.NaN }).everyK, 5);
    assert.equal(readProbeConfig(local.store).everyK, 5);

    const disabled = writeProbeConfig(local.store, { enabled: false, disabledReason: "  测试关闭  " });
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.disabledReason, "测试关闭");
    assert.equal(disabled.askable, false);

    const stored = readConfigFile(local.dir);
    assert.equal(stored.profileProbe.enabled, false);
    assert.equal(stored.profileProbe.everyK, 5);
    assert.equal(stored.profileProbe.disabledReason, "测试关闭");

    const enabled = writeProbeConfig(local.store, { enabled: true });
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.disabledReason, undefined);
    assert.equal(readProbeConfig(local.store).disabledReason, undefined);
    // Re-enabling clears the reason on disk too, so Settings never shows a stale one.
    assert.equal(readConfigFile(local.dir).profileProbe.disabledReason, undefined);
  } finally {
    close(local);
  }
});

// ----------------------------------------------------------------- model output

test("parseProbeModelOutput accepts strict JSON and code-fenced JSON", () => {
  const strict = parseProbeModelOutput(
    '{"prompt":"你更希望我怎么回复？","options":[{"id":"x","label":"先给结论"},{"id":"y","label":"给完整分析"},{"id":"z","label":"分条列点"}],"dimension":"output"}',
  );
  assert.ok(strict);
  assert.equal(strict!.prompt, "你更希望我怎么回复？");
  assert.deepEqual(
    strict!.options.map((option) => [option.id, option.label]),
    [
      ["a", "先给结论"],
      ["b", "给完整分析"],
      ["c", "分条列点"],
    ],
    "option ids are normalised to a/b/c for the UI",
  );
  assert.equal(strict!.dimension, "output");

  const fenced = parseProbeModelOutput(
    '```json\n{"prompt":"你主要在哪工作？","options":["在公司","在家","到处跑"],"dimension":"identity"}\n```',
  );
  assert.ok(fenced);
  assert.equal(fenced!.dimension, "identity");
  assert.equal(fenced!.options.length, 3);

  const withProse = parseProbeModelOutput(
    '好的，这是问题：{"prompt":"最近更关注什么？","options":[{"label":"技术"},{"label":"商业"},{"label":"工具"}],"dimension":"interests"} 希望有帮助。',
  );
  assert.ok(withProse);
  assert.equal(withProse!.dimension, "interests");

  // Unknown dimension falls back to interests instead of failing.
  const unknownDimension = parseProbeModelOutput(
    '{"prompt":"问题","options":[{"label":"A"},{"label":"B"},{"label":"C"}],"dimension":"mood"}',
  );
  assert.ok(unknownDimension);
  assert.equal(unknownDimension!.dimension, "interests");
});

test("parseProbeModelOutput rejects malformed replies and clips over-long text", () => {
  // Too few / too many options.
  assert.equal(
    parseProbeModelOutput('{"prompt":"问题","options":[{"label":"A"},{"label":"B"}],"dimension":"output"}'),
    undefined,
  );
  assert.equal(
    parseProbeModelOutput('{"prompt":"问题","options":[{"label":"A"},{"label":"B"},{"label":"C"},{"label":"D"}],"dimension":"output"}'),
    undefined,
  );
  // Duplicate labels.
  assert.equal(
    parseProbeModelOutput('{"prompt":"问题","options":[{"label":"A"},{"label":"A"},{"label":"B"}],"dimension":"output"}'),
    undefined,
  );
  // Empty labels / empty prompt.
  assert.equal(
    parseProbeModelOutput('{"prompt":"问题","options":[{"label":"A"},{"label":"  "},{"label":"B"}],"dimension":"output"}'),
    undefined,
  );
  assert.equal(
    parseProbeModelOutput('{"prompt":"   ","options":[{"label":"A"},{"label":"B"},{"label":"C"}],"dimension":"output"}'),
    undefined,
  );
  // Not JSON at all.
  assert.equal(parseProbeModelOutput("我不知道该怎么问。"), undefined);
  assert.equal(parseProbeModelOutput(""), undefined);

  // Over-long prompt and labels are clipped, never rejected.
  const long = parseProbeModelOutput(
    JSON.stringify({
      prompt: "问".repeat(300),
      options: [{ label: "选".repeat(100) }, { label: "B" }, { label: "C" }],
      dimension: "output",
    }),
  );
  assert.ok(long);
  assert.ok(Array.from(long!.prompt).length <= 120);
  assert.ok(Array.from(long!.options[0].label).length <= 60);
});

// ---------------------------------------------------------------------- fallback

test("every fallback question has three unique, short, rotatable options", () => {
  const dimensions = new Set(["identity", "goals", "interests", "output", "boundaries"]);
  for (let index = 0; index < 13; index += 1) {
    const question = probeFallbackQuestion(index);
    assert.ok(question.prompt.length > 0);
    assert.ok(Array.from(question.prompt).length <= 120);
    assert.equal(question.options.length, 3);
    assert.deepEqual(
      question.options.map((option) => option.id),
      ["a", "b", "c"],
    );
    assert.equal(new Set(question.options.map((option) => option.label)).size, 3);
    for (const option of question.options) {
      assert.ok(option.label.length > 0);
      assert.ok(Array.from(option.label).length <= 60);
    }
    assert.equal(dimensions.has(question.dimension), true);
  }
  // Deterministic rotation, including negative and non-integer indexes.
  assert.deepEqual(probeFallbackQuestion(0), probeFallbackQuestion(6));
  assert.deepEqual(probeFallbackQuestion(3), probeFallbackQuestion(9));
  assert.deepEqual(probeFallbackQuestion(-1), probeFallbackQuestion(5));
  assert.deepEqual(probeFallbackQuestion(2.9), probeFallbackQuestion(2));
});

// ------------------------------------------------------------------ skip/dismiss

test("skip counts without changing the config; dismiss turns the feature off", () => {
  const local = fixture();
  try {
    const skipped = recordProbeAnswer(local.store, { questionId: "probe_unknown", action: "skip" });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.profileProbe.skipped, 1);
    assert.equal(skipped.profileProbe.enabled, true);
    assert.equal(readProbeConfig(local.store).enabled, true);

    const dismissed = recordProbeAnswer(local.store, { questionId: "probe_unknown", action: "dismiss" });
    assert.equal(dismissed.ok, true);
    assert.equal(dismissed.profileProbe.dismissed, 1);
    assert.equal(dismissed.profileProbe.enabled, false);
    assert.match(dismissed.profileProbe.disabledReason ?? "", /关闭询问/);
    assert.equal(readProbeConfig(local.store).enabled, false);
    assert.equal(readConfigFile(local.dir).profileProbe.enabled, false);

    // Disabled means "should not ask", and Settings can switch it back on.
    assert.equal(shouldAskProbe(local.store, local.store.createChatSession("s").id), false);
    writeProbeConfig(local.store, { enabled: true });
    assert.equal(probeStatus(local.store).enabled, true);
    assert.equal(probeStatus(local.store).dismissed, 1);
  } finally {
    close(local);
  }
});

// ----------------------------------------------------------------------- answer

test("answering a registered question writes USER.md and consumes the question", () => {
  const local = fixture();
  try {
    const session = local.store.createChatSession("画像测试");
    const question = fakeQuestion();
    registerProbeQuestion(local.store, session.id, question);

    const registered = getProbeQuestion(local.store, question.id);
    assert.ok(registered);
    assert.equal(registered!.sessionId, session.id);
    assert.equal(registered!.prompt, question.prompt);
    assert.deepEqual(registered!.options, question.options);
    assert.equal(registered!.dimension, "identity");
    assert.ok(local.store.db.getMeta(PROFILE_PROBE_META_KEYS.question(question.id)), "registry row exists");

    const result = recordProbeAnswer(local.store, {
      questionId: question.id,
      sessionId: session.id,
      action: "answer",
      answerId: "a",
    });
    assert.equal(result.ok, true);
    assert.equal(result.profileProbe.answered, 1);
    assert.equal(result.profileProbe.skipped, 0);
    assert.equal(result.entry?.dimension, "identity");
    assert.match(result.entry?.text ?? "", /上午专注写代码/);
    assert.ok(Array.from(result.entry?.text ?? "").length <= 300);

    const profile = readProfile(local.store);
    assert.match(profile, /上午专注写代码/);
    assert.match(profile, /你平时怎么安排一天的工作？/);

    // The question is consumed: answering twice reports it expired.
    const again = recordProbeAnswer(local.store, { questionId: question.id, action: "answer", answerId: "a" });
    assert.equal(again.ok, false);
    assert.equal(again.error, "问题已过期，跳过这一次就好。");
    assert.equal(getProbeQuestion(local.store, question.id), undefined);
    assert.equal(again.profileProbe.answered, 1, "a stale answer must not double count");

    // Unknown question id and unknown option id are rejected without writing.
    const unknownQuestion = recordProbeAnswer(local.store, { questionId: "probe_nope", action: "answer", answerId: "a" });
    assert.equal(unknownQuestion.ok, false);
    assert.equal(unknownQuestion.error, "问题已过期，跳过这一次就好。");

    const second = fakeQuestion({ id: "probe_second" });
    registerProbeQuestion(local.store, session.id, second);
    const unknownOption = recordProbeAnswer(local.store, {
      questionId: second.id,
      action: "answer",
      answerId: "zzz",
    });
    assert.equal(unknownOption.ok, false);
    assert.match(unknownOption.error ?? "", /选项/);
    assert.doesNotMatch(readProfile(local.store), /晚上集中干活/);
  } finally {
    close(local);
  }
});

// ---------------------------------------------------------------- markProbeShown

test("markProbeShown records the first-time notice, lastAskedAt, and the registry", () => {
  const local = fixture();
  try {
    assert.equal(probeStatus(local.store).noticeSeen, false);
    assert.equal(probeStatus(local.store).lastAskedAt, undefined);

    const question = fakeQuestion({ id: "probe_shown" });
    markProbeShown(local.store, question, "chat_shown");

    const status = probeStatus(local.store);
    assert.equal(status.noticeSeen, true);
    assert.equal(status.lastAskedAt, question.askedAt);
    assert.equal(readProbeConfig(local.store).noticeSeenAt !== undefined, true);
    assert.equal(typeof readConfigFile(local.dir).profileProbe.noticeSeenAt, "string");
    assert.equal(getProbeQuestion(local.store, question.id)?.sessionId, "chat_shown");

    // A later question no longer carries the explanatory notice flag.
    const later = fakeQuestion({ id: "probe_later", askedAt: nowIso(), notice: false });
    markProbeShown(local.store, later);
    assert.equal(probeStatus(local.store).noticeSeen, true);
    assert.equal(probeStatus(local.store).lastAskedAt, later.askedAt);
  } finally {
    close(local);
  }
});

// -------------------------------------------------------------------- generation

test("generation is skipped when disabled, unconfigured, or off-cadence", async () => {
  const local = fixture();
  try {
    const session = local.store.createChatSession("生成测试");
    const input = { sessionId: session.id, userMessage: "帮我看看这篇论文", assistantText: "这篇论文讲的是……" };

    // No model key: nothing to generate and no UI to waste.
    for (let index = 1; index <= 4; index += 1) addUserTurn(local.store, session.id, `第 ${index} 条`, index);
    assert.equal(await generateProbeQuestion(local.store, input), undefined);

    grantKey(local.store);
    // Key present, but this is the 4th turn and K is 5: not due.
    assert.equal(await generateProbeQuestion(local.store, input), undefined);

    // 5th turn is due, but a disabled feature must not call the model.
    addUserTurn(local.store, session.id, "第 5 条", 5);
    writeProbeConfig(local.store, { enabled: false });
    assert.equal(await generateProbeQuestion(local.store, input), undefined);

    // Re-enabled but without a key: still nothing.
    writeProbeConfig(local.store, { enabled: true });
    local.store.config.keys = {};
    assert.equal(probeStatus(local.store).askable, false);
    assert.equal(await generateProbeQuestion(local.store, input), undefined);
  } finally {
    close(local);
  }
});

test("a model reply becomes the question, and the fallback kicks in on failure", async () => {
  const local = fixture();
  try {
    const session = local.store.createChatSession("生成测试");
    grantKey(local.store);
    for (let index = 1; index <= 5; index += 1) addUserTurn(local.store, session.id, `第 ${index} 条`, index);

    const modelReply = JSON.stringify({
      prompt: "你更希望我怎么整理这类结果？",
      options: [
        { id: "a", label: "先给结论" },
        { id: "b", label: "按主题分组" },
        { id: "c", label: "只列关键点" },
      ],
      dimension: "output",
    });
    const seen: Array<{ transcript: string; profile: string; turns: number; everyK: number }> = [];
    const fromModel = await generateProbeQuestion(
      local.store,
      { sessionId: session.id, userMessage: "帮我整理一下今天的消息", assistantText: "我分了三类。" },
      {
        askModel: async (context) => {
          seen.push(context);
          return modelReply;
        },
      },
    );
    assert.ok(fromModel);
    assert.equal(fromModel!.prompt, "你更希望我怎么整理这类结果？");
    assert.deepEqual(
      fromModel!.options.map((option) => option.label),
      ["先给结论", "按主题分组", "只列关键点"],
    );
    assert.equal(fromModel!.dimension, "output");
    assert.equal(fromModel!.notice, true);
    assert.match(fromModel!.id, /^probe_/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].turns, 5);
    assert.equal(seen[0].everyK, 5);
    assert.match(seen[0].transcript, /帮我整理一下今天的消息/);
    assert.match(seen[0].transcript, /最近|第 5 条/);

    // Registered immediately, so a click can be answered without extra wiring.
    assert.equal(getProbeQuestion(local.store, fromModel!.id)?.sessionId, session.id);
    const answered = recordProbeAnswer(local.store, {
      questionId: fromModel!.id,
      sessionId: session.id,
      action: "answer",
      answerId: "b",
    });
    assert.equal(answered.ok, true);
    assert.equal(answered.entry?.dimension, "output");
    assert.match(readProfile(local.store), /按主题分组/);

    // Once shown, later questions do not repeat the explanatory notice.
    markProbeShown(local.store, fakeQuestion({ id: "probe_first_seen" }), session.id);
    const afterNotice = await generateProbeQuestion(
      local.store,
      { sessionId: session.id, userMessage: "继续", assistantText: "好。" },
      { askModel: async () => modelReply },
    );
    assert.ok(afterNotice);
    assert.equal(afterNotice!.notice, false);

    // Model down / nonsense → deterministic template rotated by K-th turn.
    for (const failingAsk of [
      async (): Promise<string | undefined> => {
        throw new Error("provider down");
      },
      async (): Promise<string | undefined> => "这不是 JSON",
      async (): Promise<string | undefined> => undefined,
    ]) {
      const fallback = await generateProbeQuestion(
        local.store,
        { sessionId: session.id, userMessage: "继续", assistantText: "好。" },
        { askModel: failingAsk },
      );
      assert.ok(fallback, "the template keeps the feature working offline");
      const expected = probeFallbackQuestion(Math.floor(5 / 5));
      assert.equal(fallback!.prompt, expected.prompt);
      assert.deepEqual(fallback!.options, expected.options);
      assert.equal(fallback!.dimension, expected.dimension);
      assert.equal(getProbeQuestion(local.store, fallback!.id)?.prompt, expected.prompt);
    }
  } finally {
    close(local);
  }
});
