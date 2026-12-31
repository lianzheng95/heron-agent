import type express from "express";
import type { Store } from "../store.js";
import type { Runtime } from "../runtime.js";
import type { MonitorOutput, ScheduleFrequency } from "../types.js";
import { appendHistoryJournal } from "../memory.js";
import { emitActivityEvent, recordActivity } from "../activity-journal.js";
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
        emitActivityEvent(
          runtime.events,
          recordActivity(store, {
            kind: "automation",
            source: "定时任务",
            title: `创建定时任务「${schedule.name || schedule.instruction.slice(0, 40)}」`,
            summary: `执行时间：${schedule.timeOfDay}（${schedule.frequency}）`,
            targetRef: `schedule:${schedule.id}`,
            url: `#/automation/${encodeURIComponent(schedule.id)}`,
            dedupeKey: `auto_create:${schedule.id}`,
            metadata: { actor: "user", kind: "schedule", id: schedule.id },
          }),
        );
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
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "automation",
        source: "持续盯盘",
        title: `创建盯盘任务「${monitor.name}」`,
        summary: monitor.intent.replace(/\s+/g, " ").slice(0, 160),
        targetRef: `monitor:${monitor.id}`,
        url: `#/automation/${encodeURIComponent(monitor.id)}`,
        dedupeKey: `auto_create:${monitor.id}`,
        metadata: { actor: "user", kind: "monitor", id: monitor.id },
      }),
    );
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
        const beforeSnap = JSON.stringify(store.scheduleToConfigSnapshot(schedule));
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
        if (updated) {
          const nextSnap = store.scheduleToConfigSnapshot(updated);
          if (JSON.stringify(nextSnap) !== beforeSnap) {
            store.recordConfigSnapshot(updated.id, updated.instruction, "manual", nextSnap);
          }
          emitActivityEvent(
            runtime.events,
            recordActivity(store, {
              kind: "automation",
              source: "定时任务",
              title:
                typeof body.enabled === "boolean" && Object.keys(body).length === 1
                  ? `${updated.enabled ? "启动" : "暂停"}定时任务「${updated.name || updated.instruction.slice(0, 32)}」`
                  : `更新定时任务「${updated.name || updated.instruction.slice(0, 32)}」`,
              summary: `执行时间：${updated.timeOfDay} · 状态：${updated.enabled ? "进行中" : "已停止"}`,
              targetRef: `schedule:${updated.id}`,
              url: `#/automation/${encodeURIComponent(updated.id)}`,
              dedupeKey: `auto_edit:${updated.id}`,
              coalesceWindowMs: 15 * 60_000,
              metadata: { actor: "user", kind: "schedule", id: updated.id, enabled: updated.enabled },
            }),
          );
        }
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

    const beforeSnap = JSON.stringify(store.monitorToConfigSnapshot(monitor));
    const updated = store.updateMonitor(id, patch);
    if (updated) {
      const nextSnap = store.monitorToConfigSnapshot(updated);
      if (JSON.stringify(nextSnap) !== beforeSnap) {
        store.recordConfigSnapshot(updated.id, updated.intent, "manual", nextSnap);
      }
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "automation",
          source: "持续盯盘",
          title:
            typeof body.enabled === "boolean" && Object.keys(body).length === 1
              ? `${updated.enabled ? "启动" : "暂停"}盯盘任务「${updated.name}」`
              : `更新盯盘任务「${updated.name}」`,
          summary: `状态：${updated.enabled ? "进行中" : "已停止"} · ${updated.intent.replace(/\s+/g, " ").slice(0, 120)}`,
          targetRef: `monitor:${updated.id}`,
          url: `#/automation/${encodeURIComponent(updated.id)}`,
          dedupeKey: `auto_edit:${updated.id}`,
          coalesceWindowMs: 15 * 60_000,
          metadata: { actor: "user", kind: "monitor", id: updated.id, enabled: updated.enabled },
        }),
      );
    }
    if (updated?.enabled) runtime.wake(updated.sourceIds);
    const item = store.listAutomations().find((a) => a.id === id);
    res.json({ ok: true, automation: item, monitor: updated });
  });

  app.delete("/api/automations/:id", (req, res) => {
    const id = req.params.id;
    const schedule = store.getSchedule(id);
    if (schedule) {
      store.removeSchedule(id);
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "automation",
          source: "定时任务",
          title: `删除定时任务「${schedule.name || schedule.instruction.slice(0, 32)}」`,
          targetRef: `schedule:${id}`,
          url: "#/tasks",
          dedupeKey: `auto_delete:${id}:${Math.floor(Date.now() / 5_000)}`,
          metadata: { actor: "user", kind: "schedule", id },
        }),
      );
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
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "automation",
        source: "持续盯盘",
        title: `删除盯盘任务「${monitor.name}」`,
        targetRef: `monitor:${id}`,
        url: "#/tasks",
        dedupeKey: `auto_delete:${id}:${Math.floor(Date.now() / 5_000)}`,
        metadata: { actor: "user", kind: "monitor", id },
      }),
    );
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
        originChatSessionId: schedule.originChatSessionId,
        provenanceTags: ["manual_run_now", ...(schedule.provenanceTags ?? [])],
      });
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "automation",
          source: "定时任务",
          title: `手动立即触发定时任务「${schedule.name || schedule.instruction.slice(0, 32)}」`,
          targetRef: `schedule:${schedule.id}`,
          url: `#/automation/${encodeURIComponent(schedule.id)}`,
          dedupeKey: `auto_run_now:${schedule.id}`,
          coalesceWindowMs: 10 * 60_000,
          metadata: { actor: "user", kind: "schedule", id: schedule.id, taskId: task.id },
        }),
      );
      runtime.wake();
      res.json({ ok: true, kind: "schedule", task });
      return;
    }
    const monitor = store.getMonitor(id);
    if (!monitor) return fail(res, 404, "not_found", "自动化任务不存在");
    runtime.wake(monitor.sourceIds);
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "automation",
        source: "持续盯盘",
        title: `手动立即巡检盯盘任务「${monitor.name}」`,
        targetRef: `monitor:${monitor.id}`,
        url: `#/automation/${encodeURIComponent(monitor.id)}`,
        dedupeKey: `auto_run_now:${monitor.id}`,
        coalesceWindowMs: 10 * 60_000,
        metadata: { actor: "user", kind: "monitor", id: monitor.id },
      }),
    );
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

  /**
   * Clone any automation (Monitor or Schedule). Clones always start paused
   * (`enabled: false`) so the user can adjust parameters before starting them.
   */
  app.post("/api/automations/:id/clone", (req, res) => {
    const id = String(req.params.id ?? "");
    const suffix = "（副本）";
    const schedule = store.getSchedule(id);
    if (schedule) {
      try {
        const baseName = schedule.name || schedule.instruction.slice(0, 32) || "定时任务";
        const existingNames = new Set(
          store.listSchedules().map((item) => item.name || item.instruction.slice(0, 32)),
        );
        let nextName = `${baseName}${suffix}`;
        let counter = 2;
        while (existingNames.has(nextName)) {
          nextName = `${baseName}${suffix} ${counter}`;
          counter += 1;
        }
        const cloned = store.addSchedule({
          name: nextName,
          group: schedule.group,
          instruction: schedule.instruction,
          timeOfDay: schedule.timeOfDay,
          frequency: schedule.frequency,
          weekday: schedule.weekday,
          enabled: false,
          tools: schedule.tools,
          output: schedule.output,
          workspaceDir: schedule.workspaceDir,
          originType: "manual",
          provenanceTags: [`clone:${schedule.id}`],
        });
        try {
          appendHistoryJournal(store, {
            kind: "schedule_created",
            title: `克隆定时任务「${cloned.name || nextName}」`,
            detail: `${cloned.timeOfDay} (${cloned.frequency}) · 默认已暂停`,
            scheduleId: cloned.id,
            provenanceTags: cloned.provenanceTags,
          });
        } catch {
          // non-fatal
        }
        emitActivityEvent(
          runtime.events,
          recordActivity(store, {
            kind: "automation",
            source: "定时任务",
            title: `克隆定时任务「${cloned.name || nextName}」`,
            summary: `默认处于已暂停状态，可调整参数后启用`,
            targetRef: `schedule:${cloned.id}`,
            url: `#/automation/${encodeURIComponent(cloned.id)}`,
            dedupeKey: `auto_clone:${cloned.id}`,
            metadata: { actor: "user", kind: "schedule", id: cloned.id, clonedFrom: schedule.id },
          }),
        );
        runtime.events.emit("automation_updated", { id: cloned.id, kind: "schedule" });
        res.json({ ok: true, id: cloned.id, kind: "schedule", schedule: cloned });
      } catch (error) {
        fail(res, 400, "clone_failed", error instanceof Error ? error.message : String(error));
      }
      return;
    }

    const monitor = store.getMonitor(id);
    if (!monitor) return fail(res, 404, "not_found", "自动化任务不存在");
    try {
      const existingNames = new Set(store.listMonitors().map((item) => item.name));
      let nextName = `${monitor.name}${suffix}`;
      let counter = 2;
      while (existingNames.has(nextName)) {
        nextName = `${monitor.name}${suffix} ${counter}`;
        counter += 1;
      }
      const cloned = store.addMonitor({
        name: nextName,
        intent: monitor.intent,
        sourceIds: monitor.sourceIds.filter((sid) => Boolean(store.getSource(sid))),
        enabled: false,
        volume: monitor.volume,
        output: monitor.output ?? { channel: "local", notify: "always" },
        tools: monitor.tools,
        ...(monitor.group ? { group: monitor.group } : {}),
        ...(monitor.workspaceDir ? { workspaceDir: monitor.workspaceDir } : {}),
        ...(monitor.maxSummaryChars ? { maxSummaryChars: monitor.maxSummaryChars } : {}),
        originType: "clone",
        provenanceTags: [`clone:${monitor.id}`],
        intentSource: "clone",
      });
      try {
        appendHistoryJournal(store, {
          kind: "monitor_created",
          title: `克隆任务「${cloned.name}」`,
          detail: `${cloned.intent.slice(0, 140)} · 默认已暂停`,
          monitorId: cloned.id,
          provenanceTags: cloned.provenanceTags,
        });
      } catch {
        // non-fatal
      }
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "automation",
          source: "持续盯盘",
          title: `克隆盯盘任务「${cloned.name}」`,
          summary: `默认处于已暂停状态，可调整参数后启用`,
          targetRef: `monitor:${cloned.id}`,
          url: `#/automation/${encodeURIComponent(cloned.id)}`,
          dedupeKey: `auto_clone:${cloned.id}`,
          metadata: { actor: "user", kind: "monitor", id: cloned.id, clonedFrom: monitor.id },
        }),
      );
      runtime.events.emit("automation_updated", { id: cloned.id, kind: "event" });
      res.json({ ok: true, id: cloned.id, kind: "monitor", monitor: cloned });
    } catch (error) {
      fail(res, 400, "clone_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.get("/api/automations/:id/history", (req, res) => {
    const id = String(req.params.id ?? "");
    const schedule = store.getSchedule(id);
    if (schedule) {
      let raw = store.listIntentHistory(schedule.id, 20);
      const currentSnap = store.scheduleToConfigSnapshot(schedule);
      if (raw.length === 0) {
        store.recordConfigSnapshot(
          schedule.id,
          schedule.instruction,
          schedule.originType ?? "manual",
          currentSnap,
        );
        raw = store.listIntentHistory(schedule.id, 20);
      }
      const history = raw.map((entry) => ({
        ...entry,
        snapshot: entry.snapshot ?? { ...currentSnap, instruction: entry.intent },
      }));
      res.json({ ok: true, history });
      return;
    }
    const monitor = store.getMonitor(id);
    if (!monitor) return fail(res, 404, "not_found", "自动化任务不存在");
    let raw = store.listIntentHistory(monitor.id, 20);
    const currentSnap = store.monitorToConfigSnapshot(monitor);
    if (raw.length === 0) {
      store.recordConfigSnapshot(
        monitor.id,
        monitor.intent,
        monitor.originType ?? "manual",
        currentSnap,
      );
      raw = store.listIntentHistory(monitor.id, 20);
    }
    const history = raw.map((entry) => ({
      ...entry,
      snapshot: entry.snapshot ?? { ...currentSnap, intent: entry.intent },
    }));
    res.json({ ok: true, history });
  });

  app.post("/api/automations/:id/history/:entryId/restore", (req, res) => {
    const id = String(req.params.id ?? "");
    const entryId = String(req.params.entryId ?? "");
    const schedule = store.getSchedule(id);
    if (schedule) {
      const entry = store.listIntentHistory(schedule.id, 50).find((item) => item.id === entryId);
      if (!entry) return fail(res, 404, "not_found", "历史配置版本不存在");
      const snap = entry.snapshot;
      try {
        const updated = store.updateSchedule(schedule.id, {
          name: snap?.name !== undefined ? snap.name : undefined,
          instruction: snap?.instruction ?? entry.intent,
          workspaceDir: snap ? (snap.workspaceDir ?? null) : undefined,
          frequency: snap?.frequency,
          timeOfDay: snap?.timeOfDay,
          weekday: snap?.frequency === "weekly" ? (snap.weekday ?? 1) : null,
          tools: snap?.tools,
          output: snap?.output,
        });
        if (updated) {
          store.recordConfigSnapshot(
            updated.id,
            updated.instruction,
            "restore",
            store.scheduleToConfigSnapshot(updated),
          );
        }
        const item = store.listAutomations().find((a) => a.id === schedule.id);
        runtime.events.emit("automation_updated", { id: schedule.id, kind: "schedule" });
        res.json({ ok: true, automation: item, schedule: updated });
      } catch (error) {
        fail(res, 400, "restore_failed", error instanceof Error ? error.message : String(error));
      }
      return;
    }

    const monitor = store.getMonitor(id);
    if (!monitor) return fail(res, 404, "not_found", "自动化任务不存在");
    const entry = store.listIntentHistory(monitor.id, 50).find((item) => item.id === entryId);
    if (!entry) return fail(res, 404, "not_found", "历史配置版本不存在");
    const snap = entry.snapshot;
    const validSources = snap?.sourceIds?.filter((sid) => Boolean(store.getSource(sid))) ?? [];
    const updated = store.updateMonitor(monitor.id, {
      name: snap?.name || monitor.name,
      intent: snap?.intent || entry.intent,
      ...(validSources.length > 0 ? { sourceIds: validSources } : {}),
      ...(snap ? { workspaceDir: snap.workspaceDir ?? null } : {}),
      ...(snap?.volume ? { volume: snap.volume } : {}),
      ...(snap?.tools ? { tools: snap.tools } : {}),
      ...(snap?.output ? { output: snap.output } : {}),
      intentSource: "restore",
      clearPending: true,
      lastBatchAt: null,
    });
    if (updated) {
      store.recordConfigSnapshot(
        updated.id,
        updated.intent,
        "restore",
        store.monitorToConfigSnapshot(updated),
      );
      if (updated.enabled) runtime.wake(updated.sourceIds);
    }
    const item = store.listAutomations().find((a) => a.id === monitor.id);
    runtime.events.emit("automation_updated", { id: monitor.id, kind: "event" });
    res.json({ ok: true, automation: item, monitor: updated });
  });
}
