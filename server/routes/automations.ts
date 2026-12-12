import type express from "express";
import type { Store } from "../store.js";
import type { Runtime } from "../runtime.js";
import type { MonitorOutput, ScheduleFrequency } from "../types.js";
import { appendHistoryJournal } from "../memory.js";
import { validateWorkspaceDir } from "../workspace.js";

export interface AutomationRouteDeps {
  store: Store;
  runtime: Runtime;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
  parseTools: (input: unknown) => { ok: true; tools?: string[] } | { ok: false; error: string };
  parseOutput: (input: unknown) => { ok: true; output?: MonitorOutput } | { ok: false; error: string };
}

/**
 * Unified Automation API (`/api/automations`) merging event-driven Monitors
 * and time-driven Schedules behind one clean resource surface, while preserving
 * `/api/monitors` and `/api/schedules` for backward compatibility.
 */
export function registerAutomationRoutes(
  app: express.Router,
  { store, runtime, fail, parseTools, parseOutput }: AutomationRouteDeps,
): void {
  app.get("/api/automations", (_req, res) => {
    res.json({ ok: true, automations: store.listAutomations() });
  });

  app.post("/api/automations", (req, res) => {
    const body = req.body ?? {};
    const kind = body.kind === "schedule" ? "schedule" : "event";

    let workspaceDir: string | undefined;
    if (typeof body.workspaceDir === "string" && body.workspaceDir.trim()) {
      const check = validateWorkspaceDir(body.workspaceDir, Boolean(body.createWorkspace));
      if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
      workspaceDir = check.path;
      store.rememberWorkspace(workspaceDir);
    }

    const tools = parseTools(body.tools);
    if (!tools.ok) return fail(res, 400, "bad_tools", tools.error);
    const output = parseOutput(body.output);
    if (!output.ok) return fail(res, 400, "bad_output", output.error);

    let group: string | undefined;
    if (typeof body.group === "string" && body.group.trim()) {
      group = body.group.trim().slice(0, 40);
    }

    if (kind === "schedule") {
      try {
        const instruction = String(body.instruction ?? body.intent ?? "").trim();
        const schedule = store.addSchedule({
          name: typeof body.name === "string" ? body.name.trim() : undefined,
          group,
          instruction,
          timeOfDay: String(body.timeOfDay ?? body.time ?? "09:00"),
          frequency: String(body.frequency ?? "daily") as ScheduleFrequency,
          weekday:
            body.weekday === undefined || body.weekday === null || body.weekday === ""
              ? undefined
              : Number(body.weekday),
          enabled: typeof body.enabled === "boolean" ? body.enabled : true,
          tools: tools.tools,
          output: output.output,
          workspaceDir,
          originType: "manual",
        });
        try {
          appendHistoryJournal(store, {
            kind: "schedule_created",
            title: `创建定时自动化「${schedule.name || schedule.instruction.slice(0, 40)}」`,
            detail: `${schedule.timeOfDay} (${schedule.frequency})`,
            scheduleId: schedule.id,
            provenanceTags: schedule.provenanceTags,
          });
        } catch {
          // non-fatal
        }
        const linkedChat = store.ensureAutomationChatSession(schedule.id, { backfill: false });
        const item = store.listAutomations().find((a) => a.id === schedule.id);
        runtime.events.emit("automation_updated", { id: schedule.id, kind: "schedule" });
        res.json({ ok: true, automation: item, schedule: store.getSchedule(schedule.id) ?? schedule, chatSession: linkedChat });
      } catch (error) {
        fail(res, 400, "schedule_failed", error instanceof Error ? error.message : String(error));
      }
      return;
    }

    const name = String(body.name ?? "").trim();
    const intent = String(body.intent ?? "").trim();
    const sourceIds: string[] = Array.isArray(body.sourceIds)
      ? [...new Set<string>((body.sourceIds as unknown[]).map((id) => String(id).trim()).filter(Boolean))]
      : [];
    if (!name || !intent || !sourceIds.length) {
      return fail(res, 400, "bad_request", "事件型自动化任务需要 name / intent / sourceIds");
    }
    const missing = sourceIds.filter((id) => !store.getSource(id));
    if (missing.length) return fail(res, 400, "bad_source", `未知信息源：${missing.join(", ")}`);

    let maxSummaryChars: number | undefined;
    if (body.maxSummaryChars !== undefined && body.maxSummaryChars !== null && body.maxSummaryChars !== "") {
      const chars = Number(body.maxSummaryChars);
      if (!Number.isFinite(chars) || chars < 1 || chars > 4_000) {
        return fail(res, 400, "bad_limit", "摘要上限必须在 1-4000 字之间");
      }
      maxSummaryChars = Math.round(chars);
    }

    const monitor = store.addMonitor({
      name,
      intent,
      sourceIds,
      enabled: typeof body.enabled === "boolean" ? body.enabled : true,
      volume: body.volume,
      maxSummaryChars,
      tools: tools.tools,
      output: output.output,
      group,
      workspaceDir,
      originType: "manual",
    });
    try {
      appendHistoryJournal(store, {
        kind: "monitor_created",
        title: `创建事件自动化「${monitor.name}」`,
        detail: monitor.intent.slice(0, 160),
        monitorId: monitor.id,
        provenanceTags: monitor.provenanceTags,
      });
    } catch {
      // non-fatal
    }
    const linkedChat = store.ensureAutomationChatSession(monitor.id, { backfill: false });
    if (monitor.enabled) runtime.wake(sourceIds);
    const item = store.listAutomations().find((a) => a.id === monitor.id);
    runtime.events.emit("automation_updated", { id: monitor.id, kind: "event" });
    res.json({ ok: true, automation: item, monitor: store.getMonitor(monitor.id) ?? monitor, chatSession: linkedChat });
  });

  app.patch("/api/automations/:id", (req, res) => {
    const id = req.params.id;
    const body = req.body ?? {};

    let workspaceDir: string | null | undefined;
    if (body.workspaceDir !== undefined) {
      if (body.workspaceDir === null || body.workspaceDir === "") {
        workspaceDir = null;
      } else {
        const check = validateWorkspaceDir(body.workspaceDir, Boolean(body.createWorkspace));
        if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
        workspaceDir = check.path;
        store.rememberWorkspace(workspaceDir);
      }
    }

    if (body.tools !== undefined) {
      const toolsCheck = parseTools(body.tools);
      if (!toolsCheck.ok) return fail(res, 400, "bad_tools", toolsCheck.error);
      body.tools = toolsCheck.tools ?? [];
    }
    if (body.output !== undefined) {
      const outputCheck = parseOutput(body.output);
      if (!outputCheck.ok) return fail(res, 400, "bad_output", outputCheck.error);
      body.output = outputCheck.output;
    }

    const schedule = store.getSchedule(id);
    if (schedule) {
      try {
        const updated = store.updateSchedule(id, {
          name: typeof body.name === "string" ? body.name : undefined,
          group: typeof body.group === "string" ? body.group : undefined,
          instruction: typeof body.instruction === "string" ? body.instruction : (typeof body.intent === "string" ? body.intent : undefined),
          timeOfDay: typeof body.timeOfDay === "string" ? body.timeOfDay : undefined,
          frequency: typeof body.frequency === "string" ? (body.frequency as ScheduleFrequency) : undefined,
          weekday: body.weekday === null ? null : body.weekday !== undefined ? Number(body.weekday) : undefined,
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          tools: Array.isArray(body.tools) ? body.tools : undefined,
          output: body.output,
          workspaceDir,
        });
        const item = store.listAutomations().find((a) => a.id === id);
        res.json({ ok: true, automation: item, schedule: updated });
      } catch (error) {
        fail(res, 400, "schedule_update_failed", error instanceof Error ? error.message : String(error));
      }
      return;
    }

    const monitor = store.getMonitor(id);
    if (!monitor) return fail(res, 404, "not_found", "自动化任务不存在");

    const patch: Parameters<Store["updateMonitor"]>[1] = {};
    if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim();
    if (typeof body.intent === "string" && body.intent.trim()) patch.intent = body.intent.trim();
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (typeof body.group === "string") patch.group = body.group.trim().slice(0, 40);
    if (workspaceDir !== undefined) patch.workspaceDir = workspaceDir;
    if (Array.isArray(body.tools)) patch.tools = body.tools;
    if (body.output !== undefined) patch.output = body.output;
    if (body.volume !== undefined) patch.volume = body.volume;
    if (body.maxSummaryChars !== undefined) {
      patch.maxSummaryChars =
        body.maxSummaryChars === null || body.maxSummaryChars === ""
          ? null
          : Math.max(1, Math.min(4_000, Math.round(Number(body.maxSummaryChars) || 500)));
    }
    if (Array.isArray(body.sourceIds)) {
      const ids = [...new Set<string>(body.sourceIds.map((s: unknown) => String(s).trim()).filter(Boolean))];
      if (!ids.length) return fail(res, 400, "bad_source", "sourceIds 不能为空");
      const missing = ids.filter((sid) => !store.getSource(sid));
      if (missing.length) return fail(res, 400, "bad_source", `未知信息源：${missing.join(", ")}`);
      patch.sourceIds = ids;
    }

    const intentChanged = patch.intent !== undefined && patch.intent !== monitor.intent;
    const sourcesChanged =
      patch.sourceIds !== undefined && JSON.stringify(patch.sourceIds) !== JSON.stringify(monitor.sourceIds);
    if (intentChanged || sourcesChanged) {
      patch.clearPending = true;
      patch.lastBatchAt = null;
    }

    const updated = store.updateMonitor(id, patch);
    if (updated?.enabled) runtime.wake(updated.sourceIds);
    const item = store.listAutomations().find((a) => a.id === id);
    res.json({ ok: true, automation: item, monitor: updated });
  });

  app.delete("/api/automations/:id", (req, res) => {
    const id = req.params.id;
    if (store.getSchedule(id)) {
      store.removeSchedule(id);
      res.json({ ok: true });
      return;
    }
    const monitor = store.getMonitor(id);
    if (!monitor) return fail(res, 404, "not_found", "自动化任务不存在");
    for (const task of store.listTasks(10_000)) {
      if (task.monitorId !== monitor.id) continue;
      if (!["queued", "running", "waiting_user"].includes(task.status)) continue;
      runtime.cancelTask(task.id, "monitor_deleted");
    }
    store.removeMonitor(monitor.id);
    res.json({ ok: true });
  });

  const handleRunNow: express.RequestHandler = (req, res) => {
    const id = String(req.params.id ?? "");
    const schedule = store.getSchedule(id);
    if (schedule) {
      const task = store.createManualTask({
        instruction: schedule.instruction,
        title: schedule.name || schedule.instruction.slice(0, 60),
        triggerKind: "schedule",
        scheduleId: schedule.id,
        workspaceDir: schedule.workspaceDir,
        provenanceTags: ["manual_run_now"],
      });
      runtime.wake();
      res.json({ ok: true, kind: "schedule", task });
      return;
    }
    const monitor = store.getMonitor(id);
    if (!monitor) return fail(res, 404, "not_found", "自动化任务不存在");
    runtime.wake(monitor.sourceIds);
    res.json({
      ok: true,
      kind: "monitor",
      monitorId: monitor.id,
      polled: monitor.sourceIds.length,
      newEvents: 0,
      sourcesPolled: monitor.sourceIds,
    });
  };
  app.post("/api/automations/:id/run", handleRunNow);
  app.post("/api/automations/:id/run-now", handleRunNow);

  app.post("/api/automations/:id/ensure-chat", (req, res) => {
    const id = String(req.params.id ?? "");
    const session = store.ensureAutomationChatSession(id, { backfill: true });
    if (!session) return fail(res, 404, "not_found", "自动化任务不存在");
    runtime.events.emit("chat_updated", { sessionId: session.id });
    res.json({ ok: true, session });
  });
}
