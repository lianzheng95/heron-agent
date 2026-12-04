import type express from "express";
import type { Store } from "../store.js";
import type { Runtime } from "../runtime.js";
import type { AppSettings, ScheduleFrequency, Task } from "../types.js";
import { appendHistoryJournal } from "../memory.js";
import { assertPublicUrlSyntax } from "../net.js";
import { parseTimeOfDay } from "../schedules.js";
import { WorkbenchService } from "../workbench/service.js";

const MAX_CHAT_MESSAGE_CHARS = 32_000;

export interface ChatTaskRouteDeps {
  store: Store;
  runtime: Runtime;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
  publicSettings: () => Record<string, unknown>;
}

/** Register bookmarks reorder, one-off tasks, schedules, global controls, and chat session/SSE routes. */
export function registerChatTaskRoutes(
  app: express.Router,
  { store, runtime, fail, publicSettings }: ChatTaskRouteDeps,
): void {
  app.post("/api/bookmarks/reorder", (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).filter(Boolean) : [];
    if (!ids.length) return fail(res, 400, "bad_request", "需要 ids");
    if (ids.length > 500) return fail(res, 400, "bad_request", "一次最多 500 条");
    const missing = ids.filter((id: string) => !store.getTask(id));
    if (missing.length) return fail(res, 400, "not_found", `任务不存在：${missing.slice(0, 3).join(", ")}`);
    const updated = store.reorderBookmarks(ids);
    res.json({ ok: true, updated });
  });

  app.post("/api/tasks/:id/cancel", (req, res) => {
    const task = store.getTask(req.params.id);
    if (!task) return fail(res, 404, "not_found", "task not found");
    if (task.status === "done" || task.status === "cancelled" || task.status === "failed") {
      return fail(res, 400, "already_terminal", "task is already terminal");
    }
    runtime.cancelTask(task.id);
    res.json({ ok: true, task: store.getTask(task.id) });
  });

  // ------------------------------------------------------- one-off and scheduled work

  /** Queue one piece of work with its own instruction, without creating a Monitor. */
  app.post("/api/tasks", (req, res) => {
    const instruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
    if (!instruction) return fail(res, 400, "bad_request", "需要 instruction");
    if (instruction.length > 4_000) return fail(res, 400, "bad_request", "instruction 最多 4000 字");
    const url = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    if (url) {
      if (!/^https?:\/\//i.test(url)) {
        return fail(res, 400, "bad_url", "url 必须是 http:// 或 https:// 链接");
      }
      try {
        assertPublicUrlSyntax(url);
      } catch (error) {
        return fail(res, 400, "bad_url", error instanceof Error ? error.message : "url 必须是公网可访问链接");
      }
    }
    try {
      const task = store.createManualTask({
        instruction,
        url,
        title: typeof req.body?.title === "string" ? req.body.title : undefined,
        triggerKind: "manual",
      });
      try {
        appendHistoryJournal(store, {
          kind: "task_created",
          title: `手动创建一次性任务：${task.title}`,
          detail: instruction.slice(0, 160),
          taskId: task.id,
          provenanceTags: task.provenanceTags,
        });
      } catch {
        // non-fatal
      }
      runtime.wake();
      res.json({ ok: true, task });
    } catch (error) {
      fail(res, 400, "task_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.get("/api/schedules", (_req, res) => {
    res.json({ ok: true, schedules: store.listSchedules() });
  });

  app.post("/api/schedules", (req, res) => {
    const instruction = typeof req.body?.instruction === "string" ? req.body.instruction : "";
    try {
      const schedule = store.addSchedule({
        instruction,
        timeOfDay: String(req.body?.timeOfDay ?? req.body?.time ?? ""),
        frequency: String(req.body?.frequency ?? "daily") as ScheduleFrequency,
        weekday:
          req.body?.weekday === undefined || req.body?.weekday === null || req.body?.weekday === ""
            ? undefined
            : Number(req.body.weekday),
        originType: "manual",
      });
      try {
        appendHistoryJournal(store, {
          kind: "schedule_created",
          title: `手动创建定时计划：${schedule.instruction.slice(0, 80)}`,
          detail: `${schedule.timeOfDay} (${schedule.frequency})`,
          scheduleId: schedule.id,
          provenanceTags: schedule.provenanceTags,
        });
      } catch {
        // non-fatal
      }
      res.json({ ok: true, schedule });
    } catch (error) {
      fail(res, 400, "schedule_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.patch("/api/schedules/:id", (req, res) => {
    if (typeof req.body?.enabled !== "boolean") return fail(res, 400, "bad_request", "需要 enabled");
    const schedule = store.setScheduleEnabled(req.params.id, req.body.enabled);
    if (!schedule) return fail(res, 404, "not_found", "没有这个计划");
    res.json({ ok: true, schedule });
  });

  app.delete("/api/schedules/:id", (req, res) => {
    if (!store.removeSchedule(req.params.id)) return fail(res, 404, "not_found", "没有这个计划");
    res.json({ ok: true });
  });

  /** Global pause, quiet hours and the daily spend ceiling. */
  app.post("/api/controls", (req, res) => {
    const patch: Partial<AppSettings> = {};
    if (typeof req.body?.paused === "boolean") patch.paused = req.body.paused;
    if (typeof req.body?.quietStart === "string") {
      const raw = req.body.quietStart.trim();
      if (raw) {
        const parsed = parseTimeOfDay(raw);
        if (!parsed.ok) return fail(res, 400, "bad_quiet_hours", `quietStart ${parsed.error}`);
        patch.quietStart = parsed.value!;
      } else {
        patch.quietStart = "";
      }
    }
    if (typeof req.body?.quietEnd === "string") {
      const raw = req.body.quietEnd.trim();
      if (raw) {
        const parsed = parseTimeOfDay(raw);
        if (!parsed.ok) return fail(res, 400, "bad_quiet_hours", `quietEnd ${parsed.error}`);
        patch.quietEnd = parsed.value!;
      } else {
        patch.quietEnd = "";
      }
    }
    if (req.body?.dailyCostCapUsd !== undefined) {
      if (
        typeof req.body.dailyCostCapUsd === "boolean" ||
        req.body.dailyCostCapUsd === null ||
        req.body.dailyCostCapUsd === ""
      ) {
        return fail(res, 400, "bad_request", "dailyCostCapUsd 必须是非负数");
      }
      const cap = Number(req.body.dailyCostCapUsd);
      if (!Number.isFinite(cap) || cap < 0) return fail(res, 400, "bad_request", "dailyCostCapUsd 必须是非负数");
      patch.dailyCostCapUsd = cap === 0 ? 0 : Math.ceil(cap * 100) / 100;
    }
    const settings = store.updateSettings(patch);
    if (patch.paused === false) runtime.wake();
    res.json({ ok: true, settings: publicSettings(), paused: settings.paused });
  });

  app.post("/api/tasks/:id/retry", (req, res) => {
    const task: Task | undefined = store.getTask(req.params.id);
    if (!task) return fail(res, 404, "not_found", "task not found");
    if (!["failed", "cancelled"].includes(task.status)) {
      return fail(res, 400, "not_retryable", "only failed/cancelled tasks can be retried");
    }
    const updated = store.updateTask(task.id, {
      status: "queued",
      summary: undefined,
      error: undefined,
      cancelReason: undefined,
      startedAt: undefined,
      finishedAt: undefined,
      attempts: 0,
      leaseOwner: undefined,
      leaseExpiresAt: undefined,
    });
    if (task.sessionId) store.refreshSession(task.sessionId);
    runtime.wake();
    res.json({ ok: true, task: updated });
  });

  // -------------------------------------------------------------------- chat

  app.get("/api/chat/sessions", (_req, res) => {
    res.json({ ok: true, sessions: store.listChatSessions() });
  });

  app.post("/api/chat/sessions", (req, res) => {
    const title = typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 60) : "新对话";
    res.json({ ok: true, session: store.createChatSession(title) });
  });

  app.patch("/api/chat/sessions/:id", (req, res) => {
    let session = store.getChatSession(req.params.id);
    if (!session) return fail(res, 404, "session_not_found", "对话不存在");
    const hasPinned = typeof req.body?.pinned === "boolean";
    const hasTitle = typeof req.body?.title === "string";
    if (!hasPinned && !hasTitle) return fail(res, 400, "bad_request", "需要 pinned 或 title");
    if (hasTitle && !req.body.title.replace(/\s+/g, " ").trim()) {
      return fail(res, 400, "bad_title", "对话标题不能为空");
    }
    if (hasPinned) session = store.setChatSessionPinned(req.params.id, req.body.pinned) ?? session;
    if (hasTitle) session = store.renameChatSession(req.params.id, req.body.title) ?? session;
    res.json({ ok: true, session });
  });

  app.delete("/api/chat/sessions/:id", (req, res) => {
    store.deleteChatSession(req.params.id);
    if (store.listChatSessions().length === 0) store.createChatSession();
    res.json({ ok: true });
  });

  app.get("/api/chat/sessions/:id/messages", (req, res) => {
    if (!store.getChatSession(req.params.id)) return fail(res, 404, "session_not_found", "对话不存在");
    res.json({ ok: true, messages: store.listChat(200, req.params.id) });
  });

  app.post("/api/chat", async (req, res) => {
    const message = String(req.body?.message ?? "").trim();
    if (!message) return fail(res, 400, "bad_request", "message required");
    if (message.length > MAX_CHAT_MESSAGE_CHARS) {
      return fail(res, 400, "message_too_long", `单条消息最多 ${MAX_CHAT_MESSAGE_CHARS} 字`);
    }
    const workbenchId = typeof req.body?.workbenchId === "string" ? req.body.workbenchId.trim() : "";
    const workbenchChat = workbenchId ? new WorkbenchService(store).chatContext(workbenchId) : undefined;
    if (workbenchId && !workbenchChat) return fail(res, 404, "workbench_not_found", "工作台不存在");

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    let closed = false;
    const keepAlive = setInterval(() => {
      if (!closed) res.write(": ping\n\n");
    }, 15_000);
    const emit = (event: Record<string, unknown>) => {
      if (closed) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    res.on("close", () => {
      closed = true;
      clearInterval(keepAlive);
    });

    try {
      const sessionId =
        workbenchChat?.sessionId ??
        (typeof req.body?.sessionId === "string" ? req.body.sessionId : undefined);
      await runtime.chat(message, emit, sessionId, workbenchChat?.context);
    } catch (error) {
      emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      clearInterval(keepAlive);
      if (!closed) res.end();
    }
  });
}
