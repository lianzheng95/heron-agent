import type express from "express";
import { pending, settleRequest, subjects, verifyRequest } from "../interactions.js";
import { getContract } from "../quality.js";
import { nowIso, uid, type Store } from "../store.js";
import type { Runtime } from "../runtime.js";
import type { AppSettings, ChatEntityRef, ScheduleFrequency, Task } from "../types.js";
import { appendHistoryJournal } from "../memory.js";
import { emitActivityEvent, recordActivity } from "../activity-journal.js";
import { assertPublicUrlSyntax } from "../net.js";
import { parseTimeOfDay } from "../schedules.js";
import { validateWorkspaceDir } from "../workspace.js";
import { WorkbenchService } from "../workbench/service.js";
import { manualBinding } from "../workbench/automation.js";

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
  app.get("/api/interactions",(_req,res)=>{
    res.json({requests:pending(store).map(q=>({id:q.id,category:q.category,subject:subjects[q.subject],createdAt:q.created_at,
      title:getContract(store,q.contract_id)?.goal.slice(0,240)}))});
  });
  app.post("/api/interactions/:id",async(req,res)=>{
    const q=pending(store).find(item=>item.id===req.params.id);
    if(!q)return fail(res,409,"closed","请求已处理或已过期");
    if(![q.category==="approval"?"approve_cart":"verify","decline"].includes(req.body?.action))return fail(res,400,"action","操作无效");
    const decline=req.body.action==="decline";
    if(!decline && q.category!=="approval"){
      const ready=await verifyRequest(runtime,store,q).catch(()=>false);
      if(!ready)return fail(res,409,"not_ready","连接未就绪。请先检查插件配置、权限或登录状态。");
    }
    const result=settleRequest(store,q.id,decline?"declined":"verified");
    if(!result)return fail(res,409,"stale","任务已取消、变更或恢复");
    if(result.resume){
      if(result.c.taskId)runtime.wake();
      else if(result.c.sessionId && store.getChatSession(result.c.sessionId)){
        await runtime.chat(result.c.goal,()=>{},result.c.sessionId);
        runtime.events.emit("chat_updated",{sessionId:result.c.sessionId});
      }
    }
    res.json({resumed:result.resume});
  });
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

  /** Paginated task query so the frontend is no longer capped at 200 items in memory. */
  app.get("/api/tasks", (req, res) => {
    const monitorId = typeof req.query.monitorId === "string" && req.query.monitorId.trim() ? req.query.monitorId.trim() : undefined;
    const scheduleId = typeof req.query.scheduleId === "string" && req.query.scheduleId.trim() ? req.query.scheduleId.trim() : undefined;
    const status = typeof req.query.status === "string" && req.query.status.trim() ? req.query.status.trim() : undefined;
    const triggerKind = typeof req.query.triggerKind === "string" && req.query.triggerKind.trim() ? req.query.triggerKind.trim() : undefined;
    const bookmarked =
      req.query.bookmarked === "1" || req.query.bookmarked === "true"
        ? true
        : req.query.bookmarked === "0" || req.query.bookmarked === "false"
          ? false
          : undefined;
    const q = typeof req.query.q === "string" ? req.query.q : undefined;
    const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const page = store.queryTasks({ monitorId, scheduleId, status, bookmarked, triggerKind, q, limit, offset });
    res.json({ ok: true, tasks: page.tasks, total: page.total, limit, offset });
  });

  app.get("/api/tasks/:id", (req, res) => {
    const task = store.getTask(req.params.id);
    if (!task) return fail(res, 404, "not_found", "任务不存在");
    const runRows = store.db.all<{
      id: string;
      task_id: string;
      status: string;
      provider: string | null;
      model: string | null;
      steps: number;
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      error: string | null;
      trace_path: string | null;
      started_at: string;
      ended_at: string | null;
    }>("SELECT * FROM runs WHERE task_id = ? ORDER BY started_at DESC LIMIT 20", task.id);
    const runs = runRows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      status: row.status,
      provider: row.provider ?? undefined,
      model: row.model ?? undefined,
      steps: row.steps,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      costUsd: row.cost_usd,
      error: row.error ?? undefined,
      tracePath: row.trace_path ?? undefined,
      startedAt: row.started_at,
      endedAt: row.ended_at ?? undefined,
    }));
    res.json({ ok: true, task, runs });
  });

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
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "automation",
          source: "手动任务",
          title: `派发一次性任务「${task.title}」`,
          summary: instruction.replace(/\s+/g, " ").slice(0, 160),
          targetRef: `task:${task.id}`,
          url: "#/tasks",
          dedupeKey: `manual_task:${task.id}`,
          metadata: { actor: "user", taskId: task.id },
        }),
      );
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
    let workspaceDir: string | undefined;
    if (typeof req.body?.workspaceDir === "string" && req.body.workspaceDir.trim()) {
      const check = validateWorkspaceDir(req.body.workspaceDir, Boolean(req.body?.createWorkspace));
      if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
      workspaceDir = check.path;
      store.rememberWorkspace(workspaceDir);
    }
    try {
      const schedule = store.addSchedule({
        ...manualBinding(store,runtime.plugins,req.body?.workbenchId,{workspaceDir,tools:req.body?.tools,output:req.body?.output}),
        name: typeof req.body?.name === "string" ? req.body.name : undefined,
        group: typeof req.body?.group === "string" ? req.body.group : undefined,
        instruction,
        timeOfDay: String(req.body?.timeOfDay ?? req.body?.time ?? ""),
        frequency: String(req.body?.frequency ?? "daily") as ScheduleFrequency,
        weekday:
          req.body?.weekday === undefined || req.body?.weekday === null || req.body?.weekday === ""
            ? undefined
            : Number(req.body.weekday),
        tools: Array.isArray(req.body?.tools) ? req.body.tools.map(String) : undefined,
        output: req.body?.output,
        workspaceDir,
        originType: "manual",
      });
      try {
        appendHistoryJournal(store, {
          kind: "schedule_created",
          title: `手动创建定时计划：${(schedule.name || schedule.instruction).slice(0, 80)}`,
          detail: `${schedule.timeOfDay} (${schedule.frequency})`,
          scheduleId: schedule.id,
          provenanceTags: schedule.provenanceTags,
        });
      } catch {
        // non-fatal
      }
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
      res.json({ ok: true, schedule });
    } catch (error) {
      fail(res, 400, "schedule_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.patch("/api/schedules/:id", (req, res) => {
    const current = store.getSchedule(req.params.id);
    if (!current) return fail(res, 404, "not_found", "没有这个计划");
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
    try {
      const schedule = store.updateSchedule(req.params.id, {
        name: typeof body.name === "string" ? body.name : undefined,
        group: typeof body.group === "string" ? body.group : undefined,
        instruction: typeof body.instruction === "string" ? body.instruction : undefined,
        timeOfDay: typeof body.timeOfDay === "string" ? body.timeOfDay : undefined,
        frequency: typeof body.frequency === "string" ? (body.frequency as ScheduleFrequency) : undefined,
        weekday: body.weekday === null ? null : body.weekday !== undefined ? Number(body.weekday) : undefined,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        tools: Array.isArray(body.tools) ? body.tools.map(String) : undefined,
        output: body.output,
        workspaceDir,
      });
      if (schedule) {
        emitActivityEvent(
          runtime.events,
          recordActivity(store, {
            kind: "automation",
            source: "定时任务",
            title: `更新定时任务「${schedule.name || schedule.instruction.slice(0, 32)}」`,
            summary: `执行时间：${schedule.timeOfDay}（${schedule.frequency}）`,
            targetRef: `schedule:${schedule.id}`,
            url: `#/automation/${encodeURIComponent(schedule.id)}`,
            dedupeKey: `auto_edit:${schedule.id}`,
            coalesceWindowMs: 15 * 60_000,
            metadata: { actor: "user", kind: "schedule", id: schedule.id, enabled: schedule.enabled },
          }),
        );
      }
      res.json({ ok: true, schedule });
    } catch (error) {
      fail(res, 400, "schedule_update_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.delete("/api/schedules/:id", (req, res) => {
    const existing = store.getSchedule(req.params.id);
    if (!store.removeSchedule(req.params.id)) return fail(res, 404, "not_found", "没有这个计划");
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "automation",
        source: "定时任务",
        title: `删除定时任务「${existing?.name || existing?.instruction.slice(0, 32) || req.params.id}」`,
        targetRef: `schedule:${req.params.id}`,
        url: "#/tasks",
        dedupeKey: `auto_delete:${req.params.id}:${Math.floor(Date.now() / 5_000)}`,
        metadata: { actor: "user", kind: "schedule", id: req.params.id },
      }),
    );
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
    const title = typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 60) : "新会话";
    const automationId = typeof req.body?.automationId === "string" && req.body.automationId.trim() ? req.body.automationId.trim() : undefined;
    const apiConnectionId =
      typeof req.body?.apiConnectionId === "string" && req.body.apiConnectionId.trim()
        ? req.body.apiConnectionId.trim()
        : undefined;
    let workspaceDir: string | undefined;
    if (typeof req.body?.workspaceDir === "string" && req.body.workspaceDir.trim()) {
      const check = validateWorkspaceDir(req.body.workspaceDir, Boolean(req.body?.createWorkspace));
      if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
      workspaceDir = check.path;
      store.rememberWorkspace(workspaceDir);
    }
    res.json({ ok: true, session: store.createChatSession(title, { workspaceDir, automationId, apiConnectionId }) });
  });

  app.patch("/api/chat/sessions/:id", (req, res) => {
    let session = store.getChatSession(req.params.id);
    if (!session) return fail(res, 404, "session_not_found", "对话不存在");
    const hasPinned = typeof req.body?.pinned === "boolean";
    const hasTitle = typeof req.body?.title === "string";
    const hasWorkspace = typeof req.body?.workspaceDir === "string";
    const hasApiConnection = req.body?.apiConnectionId === null || typeof req.body?.apiConnectionId === "string";
    if (!hasPinned && !hasTitle && !hasWorkspace && !hasApiConnection) {
      return fail(res, 400, "bad_request", "需要 pinned、title、workspaceDir 或 apiConnectionId");
    }
    if (hasTitle && !req.body.title.replace(/\s+/g, " ").trim()) {
      return fail(res, 400, "bad_title", "对话标题不能为空");
    }
    if (hasWorkspace) {
      const check = validateWorkspaceDir(req.body.workspaceDir, Boolean(req.body?.createWorkspace));
      if (!check.ok) return fail(res, 400, "bad_workspace", check.error);
      store.rememberWorkspace(check.path);
      session = store.setChatSessionWorkspace(req.params.id, check.path) ?? session;
    }
    if (hasApiConnection) {
      const rawConn = typeof req.body.apiConnectionId === "string" ? req.body.apiConnectionId.trim() : "";
      if (rawConn && !store.getApiConnection(rawConn)) {
        return fail(res, 404, "connection_not_found", "指定的 API 连接不存在");
      }
      session = store.setChatSessionApiConnection(req.params.id, rawConn || null) ?? session;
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

  /**
   * Branch a conversation at any message. The new session copies every message
   * up to and including `messageId`, so the user can continue from that point
   * without touching the original history.
   */
  app.post("/api/chat/sessions/:id/fork", (req, res) => {
    const messageId = typeof req.body?.messageId === "string" ? req.body.messageId.trim() : "";
    if (!messageId) return fail(res, 400, "bad_request", "需要 messageId");
    const title = typeof req.body?.title === "string" ? req.body.title : undefined;
    const result = store.forkChatSession(req.params.id, messageId, title ? { title } : undefined);
    if (!result) return fail(res, 404, "message_not_found", "源对话或消息不存在");
    emitActivityEvent(
      runtime.events,
      recordActivity(store, {
        kind: "chat_note",
        source: "对话分支",
        title: `从历史节点派生对话分支「${result.session.title}」`,
        targetRef: `chat_session:${result.session.id}`,
        url: `#/chat/${encodeURIComponent(result.session.id)}`,
        dedupeKey: `chat_fork:${result.session.id}`,
        metadata: { actor: "user", sessionId: result.session.id, fromSessionId: req.params.id },
      }),
    );
    runtime.events.emit("chat_updated", { sessionId: result.session.id });
    res.json({ ok: true, session: result.session, messages: result.messages });
  });

  app.post("/api/chat/messages/:id/bookmark", (req, res) => {
    const value = req.body?.bookmarked !== false;
    const updated = store.setChatMessageBookmarked(req.params.id, value);
    if (!updated) return fail(res, 404, "message_not_found", "对话消息不存在");
    if (value) {
      emitActivityEvent(
        runtime.events,
        recordActivity(store, {
          kind: "bookmark",
          source: "对话收藏",
          title: `收藏对话重点：${updated.text.replace(/\s+/g, " ").slice(0, 48)}`,
          summary: updated.text.replace(/\s+/g, " ").slice(0, 160),
          targetRef: `chat_msg:${updated.id}`,
          url: "#/saved",
          dedupeKey: `chat_bookmark:${updated.id}`,
          metadata: { actor: "user", sessionId: updated.sessionId, messageId: updated.id },
        }),
      );
    }
    runtime.events.emit("chat_updated", { sessionId: updated.sessionId, messageId: updated.id });
    res.json({ ok: true, message: updated });
  });

  app.get("/api/bookmarks", (_req, res) => {
    const messages = store.listBookmarkedChatMessages(200);
    const tasks = store.queryTasks({ bookmarked: true, limit: 200 }).tasks;
    res.json({ ok: true, messages, tasks });
  });

  /** Persist a zero-token local slash command Q&A so it never vanishes on refresh or next chat turn. */
  app.post("/api/chat/sessions/:id/slash", (req, res) => {
    const command = typeof req.body?.command === "string" ? req.body.command.trim().slice(0, 200) : "";
    const reply = typeof req.body?.reply === "string" ? req.body.reply.trim().slice(0, 8_000) : "";
    if (!command || !reply) return fail(res, 400, "bad_request", "需要 command 与 reply");
    let session = req.params.id && req.params.id !== "current" ? store.getChatSession(req.params.id) : undefined;
    if (!session) {
      let wsDir: string | undefined;
      if (typeof req.body?.workspaceDir === "string" && req.body.workspaceDir.trim()) {
        const check = validateWorkspaceDir(req.body.workspaceDir, false);
        if (check.ok) wsDir = check.path;
      }
      session = store.latestChatSession() ?? store.createChatSession("新会话", { workspaceDir: wsDir });
    }
    const userMsg = {
      id: uid("msg"),
      sessionId: session.id,
      role: "user" as const,
      text: command,
      createdAt: nowIso(),
      context: { localSlash: true } as any,
    };
    const assistantMsg = {
      id: uid("msg"),
      sessionId: session.id,
      role: "assistant" as const,
      text: reply,
      createdAt: nowIso(),
      context: { localSlash: true } as any,
    };
    store.addChat(userMsg);
    store.addChat(assistantMsg);
    res.json({ ok: true, sessionId: session.id, messages: [userMsg, assistantMsg] });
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
    res.setHeader("Cache-Control", "no-store, no-transform");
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

    let workspaceOverride: string | undefined;
    if (typeof req.body?.workspaceDir === "string" && req.body.workspaceDir.trim()) {
      const check = validateWorkspaceDir(req.body.workspaceDir, false);
      if (check.ok) workspaceOverride = check.path;
    }
    const references: ChatEntityRef[] | undefined = Array.isArray(req.body?.references)
      ? req.body.references
          .filter(
            (r: any) =>
              r &&
              typeof r.id === "string" &&
              typeof r.label === "string" &&
              ["session", "monitor", "schedule", "source", "task", "skill", "workbench", "file"].includes(String(r.kind)),
          )
          .slice(0, 12)
          .map((r: any) => ({
            kind: r.kind as ChatEntityRef["kind"],
            id: String(r.id),
            label: String(r.label).slice(0, 80),
          }))
      : undefined;

    try {
      const sessionId =
        workbenchChat?.sessionId ??
        (typeof req.body?.sessionId === "string" ? req.body.sessionId : undefined);
      const apiConnectionId =
        typeof req.body?.apiConnectionId === "string" && req.body.apiConnectionId.trim()
          ? req.body.apiConnectionId.trim()
          : undefined;
      await runtime.chat(message, emit, sessionId, workbenchChat?.context, {
        workspaceDir: workspaceOverride,
        references,
        apiConnectionId,
      });
    } catch (error) {
      emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      clearInterval(keepAlive);
      if (!closed) res.end();
    }
  });
}
