import test from "node:test";
import assert from "node:assert/strict";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";

test("Pi agent loop executes a scoped finish_task tool", async () => {
  const faux = fauxProvider({ tokensPerSecond: 1000 });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();

  let finished: { status: string; summary?: string } | undefined;
  const finishTask: AgentTool<any> = {
    name: "finish_task",
    label: "Finish task",
    description: "Finish the task with a summary or cancellation reason.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["done", "cancelled"] },
        summary: { type: "string" },
        reason: { type: "string" },
      },
      required: ["status"],
      additionalProperties: false,
    },
    execute: async (_id, params: any) => {
      finished = { status: String(params.status), summary: params.summary ? String(params.summary) : undefined };
      return {
        content: [{ type: "text" as const, text: "finished" }],
        details: {},
        terminate: true,
      };
    },
  };

  const agent = new Agent({
    initialState: {
      systemPrompt: "Process one item. Call finish_task when done.",
      model,
      tools: [finishTask],
      thinkingLevel: "off",
    },
    streamFn: models.streamSimple.bind(models),
  });

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("finish_task", { status: "done", summary: "这是一条测试摘要。" })], {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage([fauxText("done")]),
  ]);

  await agent.prompt("测试任务：总结这条内容。");
  assert.ok(finished, "finish_task was executed");
  assert.equal(finished.status, "done");
  assert.equal(finished.summary, "这是一条测试摘要。");
});

test("Pi model catalog exposes DeepSeek flash through provider-aware resolution", async () => {
  const { getModels, resolveModel } = await import("../server/pi.js");
  const models = getModels();
  const model = resolveModel(models, "deepseek", "deepseek-flash");
  assert.equal(model.id, "deepseek-flash");
  assert.equal(model.api, "openai-completions");
});
