import type express from "express";
import fs from "node:fs";
import type { Runtime } from "../runtime.js";
import type { Store } from "../store.js";
import { findArtifactKind, findScenario, normalizeSkillIds } from "../workbench/catalog.js";
import { buildWorkbenchInstruction } from "../workbench/prompt.js";
import { scenarioFor, WorkbenchService } from "../workbench/service.js";
import { scopedTags, workbenchScope } from "../workbench/scope.js";
import { emitActivityEvent, recordActivity } from "../activity-journal.js";
import { recordMemoryItem } from "../memory-rsi.js";
import { validateWorkspaceDir } from "../workspace.js";
import type { WorkbenchArtifactKind } from "../workbench/types.js";

const MAX_PROMPT = 8_000;

type Fail = (res: express.Response, status: number, code: string, error: string) => void;

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\u0000/g, "").trim().slice(0, max) : "";
}

function artifactKind(value: unknown): WorkbenchArtifactKind | undefined {
  return findArtifactKind(String(value ?? ""))?.id;
}

function safeDownloadName(name: string, ext: string): string {
  const base = name.replace(/[\\/:*?"<>|\r\n]/g, "_").trim().slice(0, 80) || "artifact";
  return `${base}.${ext}`;
}

/** Register CRUD, agent runs and artifact endpoints for the workbench surface. */
export function registerWorkbenchRoutes(
  app: express.Router,
  { store, runtime, fail }: { store: Store; runtime: Runtime; fail: Fail },
): void {
  const workbenches = new WorkbenchService(store);

  app.get("/api/workbench/catalog", (_req, res) => {
    const plugins = runtime.plugins.all().map(({id,name})=>({id,name,enabled:runtime.plugins.enabled(id)}));
    res.json({ ok: true, catalog: {...workbenches.catalog(),plugins} });
  });

  app.get("/api/workbench", (_req, res) => {
    res.json({ ok: true, workbenches: workbenches.list() });
  });

  app.post("/api/workbench", (req, res) => {
    const scenarioId = clean(req.body?.scenarioId, 80);
    if (!scenarioId) return fail(res, 400, "bad_request", "需要 scenarioId");
    const name = clean(req.body?.name, 80);
    const instructions = clean(req.body?.instructions, 8_000);
    const skillIds = req.body?.skillIds;
    let workspaceDir: string | undefined;
    if (typeof req.body?.workspaceDir === "string" && req.body.workspaceDir.trim()) {
      const check = validateWorkspaceDir(req.body.workspaceDir, Boolean(req.body?.createWorkspace));
      if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
      workspaceDir = check.path;
      store.rememberWorkspace(workspaceDir);
    }
    try {
      const workbench = workbenches.create({
        scenarioId,
        name: name || undefined,
        instructions: instructions || undefined,
        skillIds: Array.isArray(skillIds) ? skillIds.map(String) : undefined,
        pluginIds: req.body?.pluginIds,
        workspaceDir,
      });
      const scenarioInfo = findScenario(scenarioId);
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "workbench",
          source: scenarioInfo ? `工作台 · ${scenarioInfo.name}` : "专业工作台",
          title: `新建工作台「${workbench.name}」`,
          summary: instructions ? `工作要求：${instructions.replace(/\s+/g, " ").slice(0, 140)}` : `创建了「${scenarioInfo?.name ?? scenarioId}」专业工作台。`,
          targetRef: `workbench:${workbench.id}`,
          url: `#/workbench/${encodeURIComponent(workbench.id)}`,
          dedupeKey: `wb_create:${workbench.id}`,
          metadata: { actor: "user", workbenchId: workbench.id, scenarioId },
        }),
      );
      res.status(201).json({ ok: true, workbench });
    } catch (error) {
      fail(res, 400, "workbench_create_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.get("/api/workbench/:id", (req, res) => {
    const detail = workbenches.detail(req.params.id);
    if (!detail) return fail(res, 404, "not_found", "工作台不存在");
    const scope = workbenchScope(detail.scenario, runtime.plugins);
    const plugins = scope.pluginIds.map(id => ({
      id, name: runtime.plugins.get(id)?.name ?? id,
      tools: scope.tools.filter(tool => runtime.plugins.toolOwner(tool)?.id === id),
    }));
    res.json({ ok: true, ...detail, scope: { ...scope, plugins } });
  });

  app.patch("/api/workbench/:id", (req, res) => {
    const patch: Record<string, unknown> = {};
    if (req.body?.name !== undefined) patch.name = req.body.name;
    if (req.body?.instructions !== undefined) patch.instructions = req.body.instructions;
    if (req.body?.skillIds !== undefined) patch.skillIds = req.body.skillIds;
    if (req.body?.pluginIds !== undefined) patch.pluginIds = req.body.pluginIds;
    if (req.body?.pinned !== undefined) patch.pinned = Boolean(req.body.pinned);
    if (req.body?.workspaceDir !== undefined) {
      if (req.body.workspaceDir === null || req.body.workspaceDir === "") {
        patch.workspaceDir = "";
      } else {
        const check = validateWorkspaceDir(req.body.workspaceDir, Boolean(req.body?.createWorkspace));
        if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
        patch.workspaceDir = check.path;
        store.rememberWorkspace(check.path);
      }
    }
    if (!Object.keys(patch).length) return fail(res, 400, "bad_request", "没有需要更新的字段");
    try {
      const workbench = workbenches.update(req.params.id, patch);
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "workbench",
          source: `工作台 · ${workbench.name}`,
          title: `更新工作台配置「${workbench.name}」`,
          summary: workbench.instructions ? workbench.instructions.replace(/\s+/g, " ").slice(0, 140) : undefined,
          targetRef: `workbench:${workbench.id}`,
          url: `#/workbench/${encodeURIComponent(workbench.id)}`,
          dedupeKey: `wb_edit:${workbench.id}`,
          coalesceWindowMs: 20 * 60_000,
          metadata: { actor: "user", workbenchId: workbench.id },
        }),
      );
      res.json({ ok: true, workbench });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(res, message.includes("不存在") ? 404 : 400, "workbench_update_failed", message);
    }
  });

  app.delete("/api/workbench/:id", (req, res) => {
    const detail = workbenches.detail(req.params.id);
    if (!detail) return fail(res, 404, "not_found", "工作台不存在");
    for (const run of detail.runs) {
      if (run.status === "queued" || run.status === "running" || run.status === "waiting_user") {
        runtime.cancelTask(run.taskId);
      }
    }
    workbenches.remove(req.params.id);
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "workbench",
        source: "专业工作台",
        title: `删除工作台「${detail.workbench.name}」`,
        targetRef: `workbench:${req.params.id}`,
        url: "#/workbench",
        dedupeKey: `wb_delete:${req.params.id}:${Math.floor(Date.now() / 5_000)}`,
        metadata: { actor: "user", workbenchId: req.params.id },
      }),
    );
    res.json({ ok: true });
  });

  app.post("/api/workbench/:id/duplicate", (req, res) => {
    try {
      const workbench = workbenches.duplicate(req.params.id);
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "workbench",
          source: "专业工作台",
          title: `复制生成工作台「${workbench.name}」`,
          targetRef: `workbench:${workbench.id}`,
          url: `#/workbench/${encodeURIComponent(workbench.id)}`,
          dedupeKey: `wb_dup:${workbench.id}`,
          metadata: { actor: "user", workbenchId: workbench.id, clonedFrom: req.params.id },
        }),
      );
      res.status(201).json({ ok: true, workbench });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(res, message.includes("不存在") ? 404 : 400, "workbench_duplicate_failed", message);
    }
  });

  app.post("/api/workbench/:id/runs", (req, res) => {
    const workbench = workbenches.get(req.params.id);
    if (!workbench) return fail(res, 404, "not_found", "工作台不存在");
    const scenario = scenarioFor(workbench);
    if (!scenario) return fail(res, 400, "bad_scenario", "工作台场景不存在");
    const prompt = clean(req.body?.prompt, MAX_PROMPT);
    if (!prompt) return fail(res, 400, "bad_request", "请先写下要完成的任务");
    if (workbenches.activeRunCount(workbench.id) >= 5) {
      return fail(res, 429, "too_many_runs", "这个工作台同时最多运行 5 个任务，请等待或取消一个");
    }
    const extraSkills = workbenches.customSkillsAsWorkbenchSkills();
    const rawSkillIds = Array.isArray(req.body?.skillIds) ? req.body.skillIds.map(String) : workbench.skillIds;
    const customSet = new Set(extraSkills.map((s) => s.id));
    const skillIds = [
      ...rawSkillIds.filter((id: string) => customSet.has(id)),
      ...normalizeSkillIds(rawSkillIds, []),
    ];
    for (const sid of skillIds) {
      if (customSet.has(sid)) store.incrementSkillUsage(sid);
    }
    const instruction = buildWorkbenchInstruction({ workbench, scenario, prompt, skillIds, extraSkills });
    try {
      const task = store.createManualTask({
        instruction,
        title: `${scenario.name} · ${prompt.replace(/\s+/g, " ").slice(0, 40)}`,
        triggerKind: "manual",
        workspaceDir: workbench.workspaceDir,
        provenanceTags: instruction === prompt ? [...scopedTags(workbench), "workbench:request"] : scopedTags(workbench),
      });
      const run = workbenches.createRun(workbench.id, { prompt, skillIds, taskId: task.id });
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "workbench",
          source: `工作台 · ${scenario.name}`,
          title: `在工作台「${workbench.name}」发起交付任务`,
          summary: prompt.replace(/\s+/g, " ").slice(0, 180),
          targetRef: `workbench_run:${run.id}`,
          url: `#/workbench/${encodeURIComponent(workbench.id)}`,
          dedupeKey: `wb_run:${run.id}`,
          metadata: { actor: "user", workbenchId: workbench.id, runId: run.id, scenarioId: scenario.id },
        }),
      );
      runtime.wake();
      res.status(201).json({ ok: true, run, task });
    } catch (error) {
      fail(res, 500, "run_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/workbench/:id/runs/:runId/cancel", (req, res) => {
    const run = workbenches.getRun(req.params.id, req.params.runId);
    if (!run) return fail(res, 404, "not_found", "任务不存在");
    const task = store.getTask(run.taskId);
    if (!task) return fail(res, 404, "not_found", "任务记录不存在");
    if (task.status === "done" || task.status === "cancelled" || task.status === "failed") {
      return fail(res, 400, "already_terminal", "任务已经结束");
    }
    runtime.cancelTask(task.id);
    res.json({ ok: true });
  });

  app.post("/api/workbench/:id/runs/:runId/artifacts", async (req, res) => {
    const run = workbenches.getRun(req.params.id, req.params.runId);
    if (!run) return fail(res, 404, "not_found", "任务不存在");
    const task = store.getTask(run.taskId);
    if (!task) return fail(res, 404, "not_found", "任务记录不存在");
    if (task.status !== "done") return fail(res, 400, "not_done", "任务完成并产出结果后才能保存为产物");
    const kind = artifactKind(req.body?.kind);
    if (!kind) return fail(res, 400, "bad_kind", "不支持的产物类型");
    try {
      const artifact = await workbenches.saveRunArtifact({
        workbenchId: req.params.id,
        run,
        task,
        kind,
        title: clean(req.body?.title, 120) || undefined,
      });
      const wb = workbenches.get(req.params.id);
      try {
        recordMemoryItem(store, {
          content: `用户在工作台「${wb?.name ?? req.params.id}」将运行结果保存为交付产物《${artifact.name}》（格式：${artifact.kind}）`,
          dimension: "output",
          layer: "episodic",
          sourceKind: "artifact_saved",
          originChatSessionId: wb?.chatSessionId,
          taskId: task.id,
          entityKeys: [`workbench:${req.params.id}:${artifact.id}`],
          provenanceTags: ["workbench", req.params.id, `artifact:${artifact.kind}`],
          salience: 0.8,
          confidence: 0.82,
        });
      } catch {
        // non-fatal
      }
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "workbench",
          source: wb ? `工作台 · ${wb.name}` : "专业工作台",
          title: `保存工作台交付产物《${artifact.name}》`,
          summary: `格式：${artifact.kind.toUpperCase()} · 来自工作台任务产出`,
          targetRef: `workbench_artifact:${artifact.id}`,
          url: `#/workbench/${encodeURIComponent(req.params.id)}`,
          dedupeKey: `wb_artifact:${artifact.id}`,
          metadata: { actor: "user", workbenchId: req.params.id, artifactId: artifact.id, kind: artifact.kind },
        }),
      );
      res.status(201).json({ ok: true, artifact });
    } catch (error) {
      fail(res, 400, "artifact_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/workbench/:id/artifacts", async (req, res) => {
    const workbench = workbenches.get(req.params.id);
    if (!workbench) return fail(res, 404, "not_found", "工作台不存在");
    const scenario = findScenario(workbench.scenarioId);
    const kind = artifactKind(req.body?.kind);
    if (!kind) return fail(res, 400, "bad_kind", "不支持的产物类型");
    const title = clean(req.body?.title, 120) || `${scenario?.name ?? "工作台"}产物`;
    const spec = typeof req.body?.markdown === "string" ? clean(req.body.markdown, 400_000) : req.body?.spec;
    if (typeof spec !== "string" && (typeof spec !== "object" || spec === null)) {
      return fail(res, 400, "bad_spec", "缺少产物内容 spec 或 markdown");
    }
    if (typeof spec === "string" && !spec.trim()) {
      return fail(res, 400, "bad_spec", "Markdown 内容为空");
    }
    try {
      const artifact = await workbenches.saveArtifact({
        workbenchId: workbench.id,
        kind,
        title,
        spec,
        source: "manual",
      });
      try {
        recordMemoryItem(store, {
          content: `用户在工作台「${workbench.name}」沉淀了高质量交付产物《${artifact.name}》（格式：${artifact.kind}）`,
          dimension: "output",
          layer: "episodic",
          sourceKind: "artifact_saved",
          originChatSessionId: workbench.chatSessionId,
          provenanceTags: ["workbench", workbench.id, `artifact:${artifact.kind}`],
          salience: 0.8,
          confidence: 0.82,
        });
      } catch {
        // non-fatal implicit feedback
      }
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "workbench",
          source: `工作台 · ${workbench.name}`,
          title: `沉淀工作台产物《${artifact.name}》`,
          summary: `在「${scenario?.name ?? workbench.name}」工作台生成并保存 ${artifact.kind.toUpperCase()} 交付物。`,
          targetRef: `workbench_artifact:${artifact.id}`,
          url: `#/workbench/${encodeURIComponent(workbench.id)}`,
          dedupeKey: `wb_artifact:${artifact.id}`,
          metadata: { actor: "user", workbenchId: workbench.id, artifactId: artifact.id, kind: artifact.kind },
        }),
      );
      res.status(201).json({ ok: true, artifact });
    } catch (error) {
      fail(res, 400, "artifact_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.get("/api/workbench/:id/artifacts/:artifactId", async (req, res) => {
    const artifact = workbenches.getArtifact(req.params.id, req.params.artifactId);
    if (!artifact) return fail(res, 404, "not_found", "产物不存在");
    try {
      const preview = await workbenches.previewArtifact(artifact);
      res.json({ ok: true, artifact, preview });
    } catch (error) {
      res.json({ ok: true, artifact, preview: {}, previewError: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/workbench/:id/artifacts/:artifactId/download", (req, res) => {
    const artifact = workbenches.getArtifact(req.params.id, req.params.artifactId);
    if (!artifact) return fail(res, 404, "not_found", "产物不存在");
    const info = findArtifactKind(artifact.kind);
    if (!info) return fail(res, 400, "bad_kind", "产物类型无效");
    try {
      const file = workbenches.artifactPath(artifact);
      const filename = safeDownloadName(artifact.name, info.ext);
      // A Chinese filename cannot go verbatim in the legacy `filename=` slot;
      // provide an ASCII fallback plus RFC 5987 filename* so browsers keep the
      // readable name while every HTTP client can parse the header.
      const ascii = filename.replace(/[^\x20-\x7E]/g, "_");
      res.setHeader("Content-Type", info.mime);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      // Read the generated file directly instead of relying on sendFile's
      // absolute-path resolution: the workbench can be relocated with DATA_DIR
      // and this keeps the download path identical in dev, packaged and tests.
      const body = fs.readFileSync(file);
      res.setHeader("Content-Length", String(body.length));
      res.status(200).end(body);
    } catch (error) {
      fail(res, 500, "download_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.delete("/api/workbench/:id/artifacts/:artifactId", (req, res) => {
    const existing = workbenches.getArtifact(req.params.id, req.params.artifactId);
    if (!workbenches.deleteArtifact(req.params.id, req.params.artifactId)) {
      return fail(res, 404, "not_found", "产物不存在");
    }
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "workbench",
        source: "专业工作台",
        title: `移除工作台产物《${existing?.name ?? req.params.artifactId}》`,
        targetRef: `workbench_artifact:${req.params.artifactId}`,
        url: `#/workbench/${encodeURIComponent(req.params.id)}`,
        dedupeKey: `wb_artifact_del:${req.params.artifactId}:${Math.floor(Date.now() / 5_000)}`,
        metadata: { actor: "user", workbenchId: req.params.id, artifactId: req.params.artifactId },
      }),
    );
    res.json({ ok: true });
  });
}
