import type express from "express";
import type { Store } from "../store.js";
import type { Runtime } from "../runtime.js";
import type { Monitor, Source, SourceType } from "../types.js";
import { CONNECTORS } from "../connectors.js";
import { EvolutionService } from "../evolution.js";
import { buildPluginSourceConfig } from "../plugins/source-config.js";
import { createWebhookSecret, webhookEndpoint } from "../webhook.js";
import { answerOnboarding, ensureOnboarding, skipOnboarding, startOnboarding } from "../onboarding.js";
import { askOnboardingModel } from "../onboarding-llm.js";
import { appendProfileEntry, type ProfileDimension } from "../memory.js";
import { recordMemoryItem } from "../memory-rsi.js";
import { buildArxivSearchQuery } from "../gateway.js";
import { assertPublicUrlSyntax } from "../net.js";
import { log } from "../logger.js";

export interface PluginOpsRouteDeps {
  store: Store;
  runtime: Runtime;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
  publicSettings: () => Record<string, unknown>;
}

/** Register plugins, connectors, self-evolution, periodic profile probe, and onboarding routes. */
export function registerPluginOpsRoutes(
  app: express.Router,
  { store, runtime, fail, publicSettings }: PluginOpsRouteDeps,
): void {
  app.get("/api/connectors", (_req, res) => {
    // Only connectors whose plugin is enabled can be created from here.
    res.json({ ok: true, connectors: CONNECTORS.filter((connector) => runtime.plugins.enabled(connector.pluginId)) });
  });

  // ---------------------------------------------------------------- plugins

  /** The plugin catalog with the user's enable/config/permission state. */
  app.get("/api/plugins", (_req, res) => {
    res.json({ ok: true, plugins: runtime.pluginViews() });
  });

  app.patch("/api/plugins/:id", (req, res) => {
    const body = req.body ?? {};
    const patch: {
      enabled?: boolean;
      config?: Record<string, unknown>;
      clearSecrets?: string[];
      tools?: Record<string, boolean>;
    } = {};
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (body.config && typeof body.config === "object" && !Array.isArray(body.config)) {
      patch.config = body.config as Record<string, unknown>;
    }
    if (Array.isArray(body.clearSecrets)) {
      const keys = body.clearSecrets.filter((item: unknown): item is string => typeof item === "string" && item.trim() !== "");
      if (keys.length) patch.clearSecrets = keys;
    }
    if (body.tools && typeof body.tools === "object" && !Array.isArray(body.tools)) {
      patch.tools = body.tools as Record<string, boolean>;
    }
    if (!Object.keys(patch).length) return fail(res, 400, "bad_request", "没有可保存的字段");
    const view = runtime.updatePlugin(req.params.id, patch);
    if (!view) return fail(res, 404, "plugin_not_found", "没有这个插件");
    res.json({ ok: true, plugin: view });
  });

  app.post("/api/plugins/:id/test", async (req, res) => {
    if (!runtime.plugins.get(req.params.id)) return fail(res, 404, "plugin_not_found", "没有这个插件");
    try {
      res.json({ ok: true, result: await runtime.testPlugin(req.params.id) });
    } catch (error) {
      fail(res, 400, "plugin_test_failed", error instanceof Error ? error.message : String(error));
    }
  });

  /** Add one source instance of a plugin (Feishu, WeChat, Alipay, calendar, GitHub …). */
  app.post("/api/plugins/:id/sources", (req, res) => {
    const plugin = runtime.plugins.get(req.params.id);
    if (!plugin) return fail(res, 404, "plugin_not_found", "没有这个插件");
    if (!plugin.source) return fail(res, 400, "no_source", "这个插件不提供来源");
    if (!runtime.plugins.enabled(plugin.id)) return fail(res, 409, "plugin_disabled", `插件「${plugin.name}」还没启用`);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const name = String(body.name ?? "").trim() || plugin.source.label;
    const requestedType =
      typeof body.type === "string" && body.type.trim()
        ? body.type.trim()
        : typeof body.platform === "string" && body.platform.trim()
          ? body.platform.trim()
          : undefined;
    if (requestedType && !plugin.source.types.includes(requestedType as SourceType)) {
      return fail(res, 400, "bad_source_type", `插件「${plugin.name}」不支持来源类型：${requestedType}`);
    }
    const type = (requestedType as SourceType | undefined) ?? plugin.source.types[0];
    const built = buildPluginSourceConfig(plugin.source.sourceFields, body);
    if (!built.ok) return fail(res, 400, built.code, built.error);
    const config = built.config;
    if (plugin.source.observe === "push") {
      config.secret = String(body.secret ?? "").trim() || createWebhookSecret();
    }
    const source: Source = store.addSource({ name, type, config: config as Source["config"] });
    if (plugin.source.observe !== "push") runtime.wake([source.id]);
    res.json({
      ok: true,
      source,
      endpoint: plugin.source.observe === "push" ? webhookEndpoint(source) : undefined,
    });
  });

  // ------------------------------------------------------------- self evolution

  function evolutionStatus() {
    const service = EvolutionService.forStore(store);
    const pluginEnabled = runtime.plugins.enabled("evolution");
    return { ...service.status(), enabled: pluginEnabled };
  }

  app.get("/api/evolution", (_req, res) => {
    const service = EvolutionService.forStore(store);
    res.json({ ok: true, status: evolutionStatus(), proposals: service.listProposals() });
  });

  app.post("/api/evolution/run", (_req, res) => {
    if (!runtime.plugins.enabled("evolution")) {
      return fail(res, 409, "plugin_disabled", "自进化插件已停用：先在「插件」里打开");
    }
    const service = EvolutionService.forStore(store);
    void service.runNow("手动触发").catch((error) => {
      log.warn("evolution_run_failed", { error: error instanceof Error ? error.message : String(error) });
    });
    res.json({ ok: true, status: evolutionStatus() });
  });

  app.post("/api/evolution/proposals/:id/approve", async (req, res) => {
    try {
      const result = await EvolutionService.forStore(store).approve(req.params.id);
      if (!result.ok) return fail(res, 400, "approve_failed", result.error ?? "合入失败");
      res.json({ ...result, ok: true });
    } catch (error) {
      fail(res, 400, "approve_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/evolution/proposals/:id/reject", (req, res) => {
    const result = EvolutionService.forStore(store).reject(req.params.id);
    if (!result.ok) return fail(res, 400, "reject_failed", result.error ?? "拒绝失败");
    res.json({ ...result, ok: true });
  });

  app.post("/api/evolution/merge", async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (!ids.length) return fail(res, 400, "bad_request", "需要 ids");
    if (ids.length > 20) return fail(res, 400, "bad_request", "一次最多合入 20 条");
    try {
      const result = await EvolutionService.forStore(store).merge(ids);
      res.json({ ...result, ok: true });
    } catch (error) {
      fail(res, 400, "merge_failed", error instanceof Error ? error.message : String(error));
    }
  });

  // ------------------------------------------------- periodic profile questions

  app.get("/api/profile-probe", (_req, res) => {
    res.json({ ok: true, profileProbe: runtime.profileProbeStatus() });
  });

  app.post("/api/profile-probe/config", (req, res) => {
    const patch: { enabled?: boolean; everyK?: number } = {};
    if (typeof req.body?.enabled === "boolean") patch.enabled = req.body.enabled;
    if (req.body?.everyK !== undefined) {
      if (typeof req.body.everyK === "boolean" || req.body.everyK === null || req.body.everyK === "") {
        return fail(res, 400, "bad_request", "everyK 必须是数字");
      }
      const everyK = Number(req.body.everyK);
      if (!Number.isFinite(everyK)) return fail(res, 400, "bad_request", "everyK 必须是数字");
      patch.everyK = everyK;
    }
    if (!Object.keys(patch).length) return fail(res, 400, "bad_request", "没有可保存的字段");
    res.json({ ok: true, profileProbe: runtime.updateProfileProbe(patch) });
  });

  app.post("/api/profile-probe/answer", (req, res) => {
    const questionId = typeof req.body?.questionId === "string" ? req.body.questionId.trim() : "";
    if (!questionId) return fail(res, 400, "bad_request", "需要 questionId");
    const action = req.body?.action;
    if (action !== "answer" && action !== "skip" && action !== "dismiss") {
      return fail(res, 400, "bad_request", "action 必须是 answer / skip / dismiss");
    }
    const result = runtime.answerProfileProbe({
      questionId,
      sessionId: typeof req.body?.sessionId === "string" ? req.body.sessionId : undefined,
      action,
      answerId: typeof req.body?.answerId === "string" ? req.body.answerId : undefined,
    });
    if (!result.ok) return fail(res, 400, "probe_not_found", result.error ?? "问题已过期");
    res.json({ ok: true, profileProbe: result.profileProbe, entry: result.entry });
  });

  // --------------------------------------------------------------- onboarding

  app.get("/api/onboarding", (_req, res) => {
    res.json({ ok: true, onboarding: ensureOnboarding(store) });
  });

  app.post("/api/onboarding/start", (_req, res) => {
    res.json({ ok: true, onboarding: startOnboarding(store) });
  });

  app.post("/api/onboarding/answer", async (req, res) => {
    const text = String(req.body?.text ?? "");
    const result = await answerOnboarding(store, text, {
      wake: (sourceIds) => runtime.wake(sourceIds),
      ask: (input) => askOnboardingModel(store, input),
    });
    res.json({ ok: true, onboarding: result, settings: publicSettings() });
  });

  app.post("/api/onboarding/skip", (_req, res) => {
    const onboarding = skipOnboarding(store);
    res.json({ ok: true, onboarding, owner: store.owner, settings: publicSettings() });
  });

  app.post("/api/onboarding", (req, res) => {
    const body = req.body ?? {};
    const name = String(body.name ?? "").trim().slice(0, 40);
    const timezone = String(body.timezone ?? "").trim().slice(0, 60);
    const answers: Array<{ dimension: ProfileDimension; text: string }> = [
      { dimension: "identity", text: String(body.identity ?? "").trim() },
      { dimension: "goals", text: String(body.goals ?? "").trim() },
      { dimension: "interests", text: String(body.interests ?? "").trim() },
      { dimension: "output", text: String(body.output ?? "").trim() },
      { dimension: "boundaries", text: String(body.boundaries ?? "").trim() },
    ];
    const profile = answers.filter((entry) => entry.text);
    if (!name && !profile.length && body.skip !== true) {
      fail(res, 400, "bad_request", "至少告诉 Heron 怎么称呼你，或者显式跳过");
      return;
    }

    const watch = body.watch && typeof body.watch === "object" ? (body.watch as Record<string, unknown>) : undefined;
    if (watch && String(watch.kind ?? "") === "rss") {
      const target = String(watch.target ?? "").trim();
      if (target) {
        try {
          assertPublicUrlSyntax(target);
        } catch (error) {
          fail(res, 400, "bad_url", error instanceof Error ? error.message : "RSS 链接必须是公网 http(s) 地址");
          return;
        }
      }
    }

    if (name || timezone) {
      store.setOwner({ ...(name ? { name } : {}), ...(timezone ? { timezone } : {}) });
    }
    let written = 0;
    for (const entry of profile) {
      try {
        const text = entry.text.slice(0, 300);
        appendProfileEntry(store, entry.dimension, text);
        written += 1;
        try {
          recordMemoryItem(store, {
            content: text,
            dimension: entry.dimension,
            layer: "core",
            sourceKind: "profile_sync",
            confidence: 0.92,
            salience: entry.dimension === "boundaries" ? 0.96 : 0.85,
          });
        } catch {
          // Memory RSI seeding is best-effort.
        }
      } catch (error) {
        log.warn("onboarding_profile_write_failed", {
          dimension: entry.dimension,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let createdMonitor: Monitor | undefined;
    if (watch) {
      const kind = String(watch.kind ?? "");
      const target = String(watch.target ?? "").trim();
      let source: Source | undefined;
      if (kind === "arxiv" && target) {
        source = store.addSource({
          name: `arXiv · ${target.slice(0, 40)}`,
          type: "arxiv",
          config: { query: buildArxivSearchQuery(target), maxItems: 5 },
        });
      } else if (kind === "rss" && /^https?:\/\//i.test(target)) {
        source = store.addSource({ name: "RSS 订阅", type: "rss", config: { url: target, maxItems: 4 } });
      }
      if (source) {
        createdMonitor = store.addMonitor({
          name: "第一件要盯的事",
          intent: String(watch.intent ?? "").trim() || `关注「${target}」里值得我看的内容，用中文简要说明它是什么、为什么值得看。`,
          sourceIds: [source.id],
          volume: { mode: "continuous", topK: 5, maxTasksPerDay: 50 },
          originType: "onboarding",
          intentSource: "onboarding",
        });
        runtime.wake([source.id]);
      }
    }

    skipOnboarding(store);
    const owner = store.owner;
    res.json({
      ok: true,
      owner,
      account: store.account,
      profileEntries: written,
      monitor: createdMonitor ? { id: createdMonitor.id, name: createdMonitor.name } : null,
      settings: publicSettings(),
    });
  });
}
