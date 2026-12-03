import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { CORE_STEPS, answerOnboarding, readOnboarding, startOnboarding } from "../server/onboarding.js";
import { parseTurn } from "../server/onboarding-llm.js";
import { readProfileEntries } from "../server/memory.js";

function fixture(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alwayson-onboarding-"));
  return { store: new Store(dir), dir };
}

function close(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("the interview only asks two fixed questions", () => {
  assert.deepEqual(
    CORE_STEPS.map((step) => step.key),
    ["name", "identity"],
  );
  const { store, dir } = fixture();
  try {
    const started = startOnboarding(store);
    assert.match(started.question?.prompt ?? "", /怎么称呼你/);
    assert.equal(started.history.length, 1);
  } finally {
    close(store, dir);
  }
});

test("an answer is persisted before the next question is asked", async () => {
  const { store, dir } = fixture();
  try {
    startOnboarding(store);
    const afterName = await answerOnboarding(store, "老王");
    assert.equal(store.owner.name, "老王");
    assert.match((afterName.question as { prompt: string }).prompt, /做什么/);

    const afterWork = await answerOnboarding(store, "我是程序员，做后端服务");
    assert.ok(readProfileEntries(store).some((entry) => entry.text.includes("程序员")));
    // No model in tests: one optional question, then done.
    assert.match((afterWork.question as { prompt: string }).prompt, /先盯着点什么/);
    assert.equal(afterWork.finished, false);
  } finally {
    close(store, dir);
  }
});

test("with a model, the follow-up digs into what the user said", async () => {
  const { store, dir } = fixture();
  try {
    const asked: Array<{ lastAnswer: string; asked: number }> = [];
    const ask = async (input: { lastAnswer: string; asked: number }) => {
      asked.push({ lastAnswer: input.lastAnswer, asked: input.asked });
      if (input.asked === 0) {
        return { dimension: "identity" as const, note: "后端工程师，主用 Go 和 Kubernetes", nextQuestion: "你现在主用哪些技术栈？" };
      }
      return { dimension: "interests" as const, note: "关注分布式系统和可观测性", nextQuestion: null };
    };

    startOnboarding(store);
    await answerOnboarding(store, "老王", { ask });
    const afterWork = await answerOnboarding(store, "我是程序员，做后端服务", { ask });
    assert.equal(afterWork.question?.key, "followup");
    assert.match((afterWork.question as { prompt: string }).prompt, /技术栈/);

    const done = await answerOnboarding(store, "Go、Kubernetes，也看分布式系统和可观测性", { ask });
    assert.equal(done.finished, true);
    assert.equal(asked.length, 2, "one model call per answer, no more");
    assert.equal(asked[1].asked, 1);

    const entries = readProfileEntries(store);
    assert.ok(entries.some((entry) => entry.text.includes("后端工程师")));
    assert.ok(entries.some((entry) => entry.text.includes("分布式系统")));

    const summary = done.summary ?? "";
    assert.match(summary, /老王/);
    assert.match(summary, /分布式系统/);
  } finally {
    close(store, dir);
  }
});

test("follow-ups stop at the cap even if the model keeps asking", async () => {
  const { store, dir } = fixture();
  try {
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return { dimension: "none" as const, note: "", nextQuestion: `问题 ${calls}` };
    };
    startOnboarding(store);
    await answerOnboarding(store, "老王", { ask });
    let result = await answerOnboarding(store, "做产品", { ask });
    for (let index = 0; index < 5 && !result.finished; index += 1) {
      result = await answerOnboarding(store, `回答 ${index}`, { ask });
    }
    assert.equal(result.finished, true, "the interview ends even with an eager model");
    assert.equal(calls, 3, "at most three adaptive questions");
  } finally {
    close(store, dir);
  }
});

test("a model failure degrades to the script instead of blocking", async () => {
  const { store, dir } = fixture();
  try {
    const ask = async () => undefined;
    startOnboarding(store);
    await answerOnboarding(store, "老王", { ask });
    const afterWork = await answerOnboarding(store, "做产品", { ask });
    assert.match((afterWork.question as { prompt: string }).prompt, /先盯着点什么/);
    const done = await answerOnboarding(store, "跳过", { ask });
    assert.equal(done.finished, true);
    assert.ok(store.owner.onboardedAt);
  } finally {
    close(store, dir);
  }
});

test("a URL in the conversation becomes the first watch", async () => {
  const { store, dir } = fixture();
  try {
    const woken: string[][] = [];
    startOnboarding(store);
    await answerOnboarding(store, "老王");
    await answerOnboarding(store, "做后端", { wake: (ids) => woken.push(ids) });
    await answerOnboarding(store, "随便看看 https://example.com/feed.xml 就行", { wake: (ids) => woken.push(ids) });
    const urls = store
      .listSources()
      .filter((source) => source.type === "rss")
      .map((source) => source.config.url);
    assert.ok(urls.includes("https://example.com/feed.xml"));
    assert.equal(store.listMonitors().length, 1);
    assert.equal(woken.length, 1);
  } finally {
    close(store, dir);
  }
});

test("the model contract is parsed strictly", () => {
  assert.deepEqual(parseTurn('{"dimension":"goals","note":"想跑通付费","nextQuestion":"你的用户是谁？"}'), {
    dimension: "goals",
    note: "想跑通付费",
    nextQuestion: "你的用户是谁？",
  });
  assert.deepEqual(parseTurn('noise {"dimension":"none","note":"","nextQuestion":null} tail'), {
    dimension: "none",
    note: "",
    nextQuestion: null,
  });
  assert.equal(parseTurn("not json"), undefined);
  assert.equal(parseTurn('{"dimension":"bogus","note":"x","nextQuestion":"q"}')?.dimension, "none");
});
