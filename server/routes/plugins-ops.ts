import type express from "express";
import type { Store } from "../store.js";
import type { Runtime } from "../runtime.js";
import type { Monitor, Source, SourceType } from "../types.js";
import { CONNECTORS } from "../connectors.js";
import { EvolutionService } from "../evolution.js";
import { PersonalEvolutionService } from "../evolution-personal.js";
import { buildPluginSourceConfig } from "../plugins/source-config.js";
import { createWebhookSecret, webhookEndpoint } from "../webhook.js";
import { answerOnboarding, ensureOnboarding, skipOnboarding, startOnboarding } from "../onboarding.js";
import { askOnboardingModel } from "../onboarding-llm.js";
import { appendProfileEntry, type ProfileDimension } from "../memory.js";
import { recordMemoryItem } from "../memory-rsi.js";
import { emitActivityEvent, recordActivity } from "../activity-journal.js";
import { buildArxivSearchQuery } from "../gateway.js";
import { assertPublicUrlSyntax } from "../net.js";
import {
  assertNotCheckoutOrPaymentUrl,
  clearShoppingSession,
  getShoppingSessionStatus,
  openShoppingPlatformLogin,
  type ShoppingPlatform,
} from "../plugins/builtin/life/shopping-rush.js";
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

  function shoppingSessionsSnapshot() {
    const jdCfg = runtime.plugins.config("jd");
    const tbCfg = runtime.plugins.config("taobao");
    const jdCookie =
      typeof jdCfg.cookieHeader === "string"
        ? jdCfg.cookieHeader
        : typeof jdCfg.cookie === "string"
          ? jdCfg.cookie
          : undefined;
    const tbCookie =
      typeof tbCfg.cookieHeader === "string"
        ? tbCfg.cookieHeader
        : typeof tbCfg.cookie === "string"
          ? tbCfg.cookie
          : undefined;
    return {
      jd: getShoppingSessionStatus(store.dir, "jd", jdCookie),
      taobao: getShoppingSessionStatus(store.dir, "taobao", tbCookie),
    };
  }

  function parseShoppingPlatform(raw: string): ShoppingPlatform | null {
    const clean = raw.trim().toLowerCase();
    return clean === "jd" || clean === "taobao" ? clean : null;
  }

  /** Local browser session status for JD / Taobao flash-sale & keyless search. */
  app.get("/api/shopping/sessions", (_req, res) => {
    res.json({ ok: true, sessions: shoppingSessionsSnapshot() });
  });

  /** Pop open a visible local browser window for the user to scan QR code and persist login state. */
  app.post("/api/shopping/sessions/:platform/login", async (req, res) => {
    const platform = parseShoppingPlatform(req.params.platform);
    if (!platform) return fail(res, 400, "bad_platform", "仅支持 jd（京东）或 taobao（淘宝/天猫）");
    const rawWait = Number(req.body?.waitForLoginMs);
    const waitForLoginMs = Number.isFinite(rawWait)
      ? Math.max(5_000, Math.min(180_000, Math.trunc(rawWait)))
      : 120_000;
    const rawTargetUrl = typeof req.body?.targetUrl === "string" ? req.body.targetUrl.trim() : "";
    if (rawTargetUrl) {
      try {
        assertPublicUrlSyntax(rawTargetUrl);
        assertNotCheckoutOrPaymentUrl(rawTargetUrl);
      } catch (err) {
        return fail(res, 400, "invalid_target_url", err instanceof Error ? err.message : String(err));
      }
    }
    try {
      const result = await openShoppingPlatformLogin({
        platform,
        userDir: store.dir,
        targetUrl: rawTargetUrl || undefined,
        waitForLoginMs,
      });
      if (result.connected) {
        const label = platform === "jd" ? "京东" : "淘宝/天猫";
        emitActivityEvent(
          runtime.events,
          recordActivity(store, {
            kind: "plugin",
            source: `抢购连接 · ${label}`,
            title: `扫码连接${label}本机抢购会话${result.accountHint ? `（${result.accountHint}）` : ""}`,
            summary: result.message,
            targetRef: `shopping_session:${platform}`,
            url: "#/plugins",
            dedupeKey: `shopping_login:${platform}`,
            coalesceWindowMs: 10 * 60_000,
            metadata: { actor: "user", platform, connected: true, accountHint: result.accountHint },
          }),
        );
        const matchingSources = store
          .listSources()
          .filter((source) => source.type === platform)
          .map((source) => {
            store.updateSource(source.id, {
              config: { consecutiveRateLimits: 0, rateLimitCooldownMs: 0 },
              resetHealth: false,
            });
            return source.id;
          });
        if (matchingSources.length) runtime.wake(matchingSources);
      }
      runtime.events.emit("bootstrap_dirty", { reason: "shopping_session_login", platform });
      res.json({
        ok: result.ok,
        connected: result.connected,
        status: result.connected ? "connected" : result.ok ? "timeout" : "error",
        accountHint: result.accountHint,
        message: result.message,
        sessions: shoppingSessionsSnapshot(),
      });
    } catch (error) {
      fail(res, 500, "shopping_login_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.delete("/api/shopping/sessions/:platform", async (req, res) => {
    const platform = parseShoppingPlatform(req.params.platform);
    if (!platform) return fail(res, 400, "bad_platform", "仅支持 jd（京东）或 taobao（淘宝/天猫）");
    await clearShoppingSession(store.dir, platform);
    runtime.events.emit("bootstrap_dirty", { reason: "shopping_session_logout", platform });
    res.json({ ok: true, sessions: shoppingSessionsSnapshot() });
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
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: "插件中心",
        title:
          typeof patch.enabled === "boolean"
            ? `${patch.enabled ? "启用" : "停用"}插件「${view.name}」`
            : `更新插件配置「${view.name}」`,
        summary: view.description?.slice(0, 140),
        targetRef: `plugin:${view.id}`,
        url: "#/plugins",
        dedupeKey: `plugin_cfg:${view.id}`,
        coalesceWindowMs: 15 * 60_000,
        metadata: { actor: "user", pluginId: view.id, enabled: view.enabled },
      }),
    );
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
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: `插件订阅 · ${plugin.name}`,
        title: `创建「${plugin.name}」数据源《${source.name}》`,
        summary: `类型：${source.type}`,
        targetRef: `source:${source.id}`,
        url: "#/plugins",
        dedupeKey: `plugin_source_add:${source.id}`,
        metadata: { actor: "user", pluginId: plugin.id, sourceId: source.id, sourceType: source.type },
      }),
    );
    res.json({
      ok: true,
      source,
      endpoint: plugin.source.observe === "push" ? webhookEndpoint(source) : undefined,
    });
  });

  // ------------------------------------------------------------- self evolution

  const personalEvolution = new PersonalEvolutionService(store, runtime);

  function evolutionStatus() {
    const service = EvolutionService.forStore(store);
    const pluginEnabled = runtime.plugins.enabled("evolution");
    const repoBound = Boolean(service.status().repo);
    return { ...service.status(), pluginEnabled, repoBound, enabled: pluginEnabled && repoBound };
  }

  app.get("/api/evolution", (_req, res) => {
    const service = EvolutionService.forStore(store);
    res.json({
      ok: true,
      status: evolutionStatus(),
      proposals: service.listProposals(),
      radar: service.listRadar(),
      commits: store.listEvolutionCommits(),
    });
  });

  const handleRadarRefresh = async (_req: express.Request, res: express.Response) => {
    try {
      const result = await EvolutionService.forStore(store).refreshRadarNow();
      runtime.events.emit("evolution_updated", { engine: "external", kind: "radar" });
      res.json({ ok: true, radar: result.items, errors: result.errors, status: evolutionStatus() });
    } catch (error) {
      fail(res, 500, "radar_failed", error instanceof Error ? error.message : String(error));
    }
  };
  app.post("/api/evolution/radar", handleRadarRefresh);
  app.post("/api/evolution/radar/refresh", handleRadarRefresh);

  app.post("/api/evolution/repo", (req, res) => {
    const rawPath =
      typeof req.body?.sourceRepoPath === "string"
        ? req.body.sourceRepoPath.trim()
        : typeof req.body?.repoPath === "string"
          ? req.body.repoPath.trim()
          : "";
    runtime.updateSettings({ sourceRepoPath: rawPath });
    const rebound = EvolutionService.forStore(store).rebindRepo(rawPath || undefined);
    if (!rebound.ok) return fail(res, 400, "bad_repo", rebound.error ?? "不是有效的 Git 仓库");
    res.json({ ok: true, repo: rebound.repoRoot, repoRoot: rebound.repoRoot, status: evolutionStatus() });
  });

  app.post("/api/evolution/run", (_req, res) => {
    if (!runtime.plugins.enabled("evolution")) {
      return fail(res, 409, "plugin_disabled", "自进化插件已停用：先在「插件」里打开");
    }
    const service = EvolutionService.forStore(store);
    void service
      .runNow("手动触发")
      .then(() => runtime.events.emit("evolution_updated", { engine: "external", kind: "run_finished" }))
      .catch((error) => {
        log.warn("evolution_run_failed", { error: error instanceof Error ? error.message : String(error) });
      });
    res.json({ ok: true, status: evolutionStatus() });
  });

  app.post("/api/evolution/proposals/:id/approve", async (req, res) => {
    try {
      const autoCommit = req.body?.autoCommit !== false;
      const result = await EvolutionService.forStore(store).approve(req.params.id, { autoCommit });
      if (!result.ok) return fail(res, 400, "approve_failed", result.error ?? "合入失败");
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "plugin",
          source: "自进化引擎",
          title: `批准并合入自进化提案（${req.params.id}）`,
          targetRef: `evo_proposal:${req.params.id}`,
          url: "#/evolution",
          dedupeKey: `evo_approve:${req.params.id}`,
          metadata: { actor: "user", proposalId: req.params.id },
        }),
      );
      runtime.events.emit("evolution_updated", { engine: "external", proposalId: req.params.id });
      res.json({ ...result, ok: true, commits: store.listEvolutionCommits() });
    } catch (error) {
      fail(res, 400, "approve_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/evolution/proposals/:id/rebase", async (req, res) => {
    try {
      const result = await EvolutionService.forStore(store).rebaseProposal(req.params.id);
      if (!result.ok) return fail(res, 400, "rebase_failed", result.error ?? "消解冲突失败");
      runtime.events.emit("evolution_updated", { engine: "external", proposalId: req.params.id });
      res.json({ ...result, ok: true });
    } catch (error) {
      fail(res, 400, "rebase_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/evolution/proposals/:id/reject", (req, res) => {
    const result = EvolutionService.forStore(store).reject(req.params.id);
    if (!result.ok) return fail(res, 400, "reject_failed", result.error ?? "拒绝失败");
    runtime.events.emit("evolution_updated", { engine: "external", proposalId: req.params.id });
    res.json({ ...result, ok: true });
  });

  app.post("/api/evolution/commits/:id/rollback", (req, res) => {
    const result = EvolutionService.forStore(store).rollbackCommit(req.params.id);
    if (!result.ok) return fail(res, 400, "rollback_failed", result.error ?? "回滚失败");
    runtime.events.emit("evolution_updated", { engine: "external", commitId: req.params.id });
    res.json({ ok: true, revertSha: result.revertSha, commits: store.listEvolutionCommits() });
  });

  app.get("/api/evolution/build", (_req, res) => {
    res.json({ ok: true, build: EvolutionService.forStore(store).getBuildStatus() });
  });

  app.post("/api/evolution/build", (req, res) => {
    const mode = req.body?.mode === "web_server" ? "web_server" : "desktop_pack";
    const result = EvolutionService.forStore(store).startBuild(mode);
    if (!result.ok) return fail(res, 409, "build_busy", result.error ?? "无法启动构建");
    res.json({ ok: true, build: result.status });
  });

  app.post("/api/evolution/merge", async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (!ids.length) return fail(res, 400, "bad_request", "需要 ids");
    if (ids.length > 20) return fail(res, 400, "bad_request", "一次最多合入 20 条");
    try {
      const result = await EvolutionService.forStore(store).merge(ids);
      res.json({ ...result, ok: true, commits: store.listEvolutionCommits() });
    } catch (error) {
      fail(res, 400, "merge_failed", error instanceof Error ? error.message : String(error));
    }
  });

  // -------------------------------------- Engine B: Personal & Skill Evolution

  app.get("/api/evolution/personal", (_req, res) => {
    const dynamicPlugins = runtime
      .pluginViews()
      .filter((p) => p.dynamic)
      .map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        enabled: p.enabled,
        tools: p.tools.map((t) => t.name),
      }));
    res.json({
      ok: true,
      telemetry: personalEvolution.diagnoseTelemetry(),
      proposals: store.listInternalProposals(),
      skills: store.listCustomSkills(),
      playbooks: store.listPlaybooks(),
      dynamicPlugins,
    });
  });

  app.post("/api/evolution/personal/analyze", async (_req, res) => {
    try {
      const result = await personalEvolution.analyzeNow();
      res.json({
        ...result,
        proposals: store.listInternalProposals(),
        skills: store.listCustomSkills(),
        playbooks: store.listPlaybooks(),
      });
    } catch (error) {
      fail(res, 500, "personal_evolution_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/evolution/personal/proposals/:id/approve", async (req, res) => {
    const result = await personalEvolution.approveProposal(req.params.id);
    if (!result.ok) return fail(res, 400, "approve_failed", result.error ?? "激活失败");
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: "个人技能进化",
        title: `激活个人自进化提案《${result.proposal?.title ?? req.params.id}》`,
        summary: result.proposal?.summary?.slice(0, 140),
        targetRef: `personal_evo:${req.params.id}`,
        url: "#/evolution",
        dedupeKey: `personal_evo_approve:${req.params.id}`,
        metadata: { actor: "user", proposalId: req.params.id },
      }),
    );
    res.json({
      ok: true,
      proposal: result.proposal,
      resource: result.resource,
      skills: store.listCustomSkills(),
      playbooks: store.listPlaybooks(),
    });
  });

  app.post("/api/evolution/personal/proposals/:id/reject", (req, res) => {
    const result = personalEvolution.rejectProposal(req.params.id);
    if (!result.ok) return fail(res, 400, "reject_failed", result.error ?? "忽略失败");
    res.json({ ok: true, proposal: result.proposal });
  });

  app.post("/api/evolution/personal/proposals/:id/rollback", async (req, res) => {
    const result = await personalEvolution.rollbackProposal(req.params.id);
    if (!result.ok) return fail(res, 400, "rollback_failed", result.error ?? "回滚失败");
    res.json({
      ok: true,
      proposal: result.proposal,
      skills: store.listCustomSkills(),
      playbooks: store.listPlaybooks(),
    });
  });

  app.post("/api/evolution/personal/skills", (req, res) => {
    const name = String(req.body?.name ?? "").trim();
    const instructions = String(req.body?.instructions ?? req.body?.prompt ?? "").trim();
    if (!name || !instructions) return fail(res, 400, "bad_request", "需要技能名称 name 和执行规则 instructions");
    const skill = store.upsertCustomSkill({
      id: typeof req.body?.id === "string" ? req.body.id : undefined,
      name,
      summary: String(req.body?.summary ?? req.body?.description ?? name).trim(),
      instructions,
      promptTemplate: typeof req.body?.promptTemplate === "string" ? req.body.promptTemplate : undefined,
      enabled: typeof req.body?.enabled === "boolean" ? req.body.enabled : true,
      origin: "manual",
    });
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: "自定义技能",
        title: `新建自定义技能「${skill.name}」`,
        summary: skill.summary.slice(0, 140),
        targetRef: `skill:${skill.id}`,
        url: "#/evolution",
        dedupeKey: `skill_create:${skill.id}`,
        coalesceWindowMs: 15 * 60_000,
        metadata: { actor: "user", skillId: skill.id },
      }),
    );
    res.json({ ok: true, skill, skills: store.listCustomSkills() });
  });

  app.patch("/api/evolution/personal/skills/:id", (req, res) => {
    const existing = store.getCustomSkill(req.params.id);
    if (!existing) return fail(res, 404, "not_found", "技能不存在");
    const nextSummary = req.body?.summary ?? req.body?.description;
    const nextInstructions = req.body?.instructions ?? req.body?.prompt;
    const skill = store.upsertCustomSkill({
      id: existing.id,
      name: typeof req.body?.name === "string" ? req.body.name : existing.name,
      summary: typeof nextSummary === "string" ? nextSummary : existing.summary,
      instructions: typeof nextInstructions === "string" ? nextInstructions : existing.instructions,
      promptTemplate: typeof req.body?.promptTemplate === "string" ? req.body.promptTemplate : existing.promptTemplate,
      enabled: typeof req.body?.enabled === "boolean" ? req.body.enabled : existing.enabled,
      origin: existing.origin,
    });
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: "自定义技能",
        title: `编辑自定义技能「${skill.name}」`,
        summary: skill.summary.slice(0, 140),
        targetRef: `skill:${skill.id}`,
        url: "#/evolution",
        dedupeKey: `skill_edit:${skill.id}`,
        coalesceWindowMs: 15 * 60_000,
        metadata: { actor: "user", skillId: skill.id, enabled: skill.enabled },
      }),
    );
    res.json({ ok: true, skill, skills: store.listCustomSkills() });
  });

  app.delete("/api/evolution/personal/skills/:id", (req, res) => {
    const existing = store.getCustomSkill(req.params.id);
    if (!store.deleteCustomSkill(req.params.id)) return fail(res, 404, "not_found", "技能不存在");
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: "自定义技能",
        title: `删除自定义技能「${existing?.name ?? req.params.id}」`,
        targetRef: `skill:${req.params.id}`,
        url: "#/evolution",
        dedupeKey: `skill_delete:${req.params.id}:${Math.floor(Date.now() / 5_000)}`,
        metadata: { actor: "user", skillId: req.params.id },
      }),
    );
    res.json({ ok: true, skills: store.listCustomSkills() });
  });

  app.post("/api/evolution/personal/playbooks", (req, res) => {
    const title = String(req.body?.title ?? "").trim();
    const guidance = String(req.body?.guidance ?? req.body?.rule ?? "").trim();
    if (!title || !guidance) return fail(res, 400, "bad_request", "需要标题 title 和应对策略 guidance");
    const playbook = store.upsertPlaybook({
      id: typeof req.body?.id === "string" ? req.body.id : undefined,
      pluginId: String(req.body?.pluginId ?? "core").trim(),
      title,
      symptom: String(req.body?.symptom ?? req.body?.failurePattern ?? title).trim(),
      guidance,
      enabled: typeof req.body?.enabled === "boolean" ? req.body.enabled : true,
    });
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "plugin",
        source: "容错经验手册",
        title: `新建容错手册「${playbook.title}」`,
        summary: guidance.replace(/\s+/g, " ").slice(0, 140),
        targetRef: `playbook:${playbook.id}`,
        url: "#/evolution",
        dedupeKey: `playbook_create:${playbook.id}`,
        coalesceWindowMs: 15 * 60_000,
        metadata: { actor: "user", playbookId: playbook.id },
      }),
    );
    res.json({ ok: true, playbook, playbooks: store.listPlaybooks() });
  });

  app.patch("/api/evolution/personal/playbooks/:id", (req, res) => {
    const existing = store.listPlaybooks().find((p) => p.id === req.params.id);
    if (!existing) return fail(res, 404, "not_found", "手册不存在");
    const nextSymptom = req.body?.symptom ?? req.body?.failurePattern;
    const nextGuidance = req.body?.guidance ?? req.body?.rule;
    const playbook = store.upsertPlaybook({
      id: existing.id,
      pluginId: typeof req.body?.pluginId === "string" ? req.body.pluginId : existing.pluginId,
      title: typeof req.body?.title === "string" ? req.body.title : existing.title,
      symptom: typeof nextSymptom === "string" ? nextSymptom : existing.symptom,
      guidance: typeof nextGuidance === "string" ? nextGuidance : existing.guidance,
      enabled: typeof req.body?.enabled === "boolean" ? req.body.enabled : existing.enabled,
    });
    res.json({ ok: true, playbook, playbooks: store.listPlaybooks() });
  });

  app.delete("/api/evolution/personal/playbooks/:id", (req, res) => {
    if (!store.deletePlaybook(req.params.id)) return fail(res, 404, "not_found", "手册不存在");
    res.json({ ok: true, playbooks: store.listPlaybooks() });
  });

  app.post("/api/evolution/personal/dynamic-plugin", async (req, res) => {
    const result = await personalEvolution.createDynamicPluginProposal({
      pluginId: String(req.body?.pluginId ?? ""),
      name: String(req.body?.name ?? ""),
      description: String(req.body?.description ?? ""),
      code: String(req.body?.code ?? ""),
      autoApprove: Boolean(req.body?.autoApprove),
    });
    if (!result.ok) return fail(res, 400, "bad_dynamic_plugin", result.error ?? "创建动态插件失败");
    res.json({ ...result, ok: true, plugins: runtime.pluginViews() });
  });

  app.post("/api/plugins/reload-dynamic", async (_req, res) => {
    const reloaded = await runtime.plugins.reloadDynamicPlugins();
    res.json({ ok: true, ...reloaded, plugins: runtime.pluginViews() });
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
    if (action === "answer" && result.entry) {
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "memory",
          source: "画像探针",
          title: "回答渐进画像询问并完善偏好",
          summary: result.entry.text.replace(/\s+/g, " ").slice(0, 140),
          targetRef: "profile:probe",
          url: "#/settings",
          dedupeKey: `probe_answer:${questionId}`,
          metadata: { actor: "user", questionId, dimension: result.entry.dimension },
        }),
      );
    }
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
