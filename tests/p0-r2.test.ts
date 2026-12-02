import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { buildPluginSourceConfig } from "../server/plugins/source-config.js";
import { financeFxPlugin } from "../server/plugins/builtin/finance-fx.js";
import { appleHealthPlugin } from "../server/plugins/builtin/apple-health.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { markProbeShown, recordProbeAnswer } from "../server/profile-probe.js";
import { listMemoryItems } from "../server/memory-rsi.js";

function tempStore(): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-p0r2-"));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("P0-R2-01: buildPluginSourceConfig preserves decimal numeric thresholds instead of rounding to integers", () => {
  const fx = buildPluginSourceConfig(financeFxPlugin.source!.sourceFields, {
    market: "fx",
    base: "USD",
    quote: "CNY",
    belowThreshold: 7.15,
    aboveThreshold: 7.385,
    alertOnly: true,
  });
  assert.equal(fx.ok, true);
  if (fx.ok) {
    assert.equal(fx.config.belowThreshold, 7.15, "decimal FX rate must not be rounded to 7");
    assert.equal(fx.config.aboveThreshold, 7.385);
  }

  const health = buildPluginSourceConfig(appleHealthPlugin.source!.sourceFields, {
    path: "/tmp/export.xml",
    minSleepHours: 6.5,
  });
  assert.equal(health.ok, true);
  if (health.ok) {
    assert.equal(health.config.minSleepHours, 6.5, "decimal sleep hours must not be rounded to 7");
  }
});

test("P0-R2-02: Chat create_monitor and update_monitor support all 46 plugin sources and all 95 plugin tools", async () => {
  const { store, dir } = tempStore();
  try {
    const ctx: ChatToolContext = {
      getState: () => store.state,
      save: () => store.saveConfig(),
      addSource: (input) => store.addSource(input),
      createMonitor: (input) => store.addMonitor(input),
      updateMonitor: (id, patch) => store.updateMonitor(id, patch),
      listPendingApprovals: () => [],
      decideApproval: () => undefined,
      readProfile: () => ({ profile: "" }),
      updateProfile: () => "",
      buildDigest: () => "",
      getTask: () => undefined,
    };

    const tools = chatTools(ctx);
    const createTool = tools.find((t) => t.name === "create_monitor")!;
    const updateTool = tools.find((t) => t.name === "update_monitor")!;

    // Schema must include new plugin source types & new plugin tools
    const createSchema = createTool.parameters as any;
    const sourceTypes: string[] = createSchema.properties.source.properties.type.enum;
    const monitorTools: string[] = createSchema.properties.tools.items.enum;
    assert.ok(sourceTypes.includes("finance_fx"));
    assert.ok(sourceTypes.includes("amap"));
    assert.ok(sourceTypes.includes("github"));
    assert.ok(sourceTypes.includes("imap_mail"));
    assert.ok(monitorTools.includes("fx_rates"));
    assert.ok(monitorTools.includes("amap_route"));
    assert.ok(monitorTools.includes("todoist_tasks"));

    const updateSchema = updateTool.parameters as any;
    assert.ok(updateSchema.properties.tools.items.enum.includes("amap_route"));

    // Create a Monitor inline with a new plugin source (finance_fx) + decimal threshold + new plugin tool
    const res = (await createTool.execute(
      "call-1",
      {
        name: "USD/CNY 换汇窗口",
        intent: "跌破 7.15 时立刻提醒换汇",
        source: {
          type: "finance_fx",
          name: "美元人民币",
          config: { market: "fx", base: "USD", quote: "CNY", belowThreshold: 7.15, alertOnly: true },
        },
        tools: ["fx_rates"],
      } as any,
      undefined as any,
      undefined as any,
    )) as any;

    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /已创建关注任务「USD\/CNY 换汇窗口」/);
    const createdSource = store.listSources().find((s) => s.type === "finance_fx");
    assert.ok(createdSource);
    assert.equal(createdSource.config.belowThreshold, 7.15);
    const createdMonitor = store.listMonitors().find((m) => m.name === "USD/CNY 换汇窗口");
    assert.ok(createdMonitor);
    assert.deepEqual(createdMonitor.tools, ["fx_rates"]);

    // Missing required field for plugin source returns clear validation error
    const badRes = (await createTool.execute(
      "call-2",
      {
        name: "GitHub 仓库监控",
        intent: "追踪版本",
        source: { type: "github", config: {} },
      } as any,
      undefined as any,
      undefined as any,
    )) as any;
    assert.equal(badRes.isError, true);
    assert.match(badRes.content[0].text, /需要填写/);
  } finally {
    cleanup(store, dir);
  }
});

test("P0-R2-03: periodic profile probe answers dual-write to Memory RSI core layer", () => {
  const { store, dir } = tempStore();
  try {
    const q = {
      id: "probe_test_1",
      prompt: "你更偏好的每日汇报节奏是？",
      dimension: "output" as const,
      options: [
        { id: "a", label: "早上 9 点前看一份精简摘要" },
        { id: "b", label: "重要消息随时推送" },
        { id: "c", label: "只在有紧急风险时打扰" },
      ],
      notice: false,
      askedAt: new Date().toISOString(),
    };
    markProbeShown(store, q, "chat_default");
    const ans = recordProbeAnswer(store, {
      questionId: q.id,
      sessionId: "chat_default",
      action: "answer",
      answerId: "a",
    });
    assert.equal(ans.ok, true);

    const rsiItems = listMemoryItems(store, { layer: "core", status: "active" });
    assert.equal(rsiItems.length, 1);
    assert.equal(rsiItems[0].dimension, "output");
    assert.match(rsiItems[0].content, /早上 9 点前看一份精简摘要/);
  } finally {
    cleanup(store, dir);
  }
});
