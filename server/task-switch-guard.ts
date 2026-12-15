/**
 * Cross-Task Switching Confirmation Guardrail (`task-switch-guard.ts`).
 *
 * Enforces a deterministic UX & safety rule:
 * Whenever a chat session is currently bound to or actively managing an existing
 * enabled task (Monitor or Schedule) and the user mentions starting / executing
 * a DIFFERENT task mid-conversation, Heron MUST NOT blindly launch the new task
 * or overwrite the old task. Instead, it pauses on Turn 1 to confirm with the user:
 *   1. 是否确认开启这项新任务？
 *   2. 原有任务「…」是继续在后台保持执行，还是暂停/停止？
 *
 * Once the user replies confirming (and optionally asks to keep or pause the old task),
 * execution unlocks cleanly and deterministically applies the user's choice.
 */
import type { AppState, ChatMessage, Monitor, Schedule, Source } from "./types.js";

export interface ActiveSessionTask {
  kind: "monitor" | "schedule";
  id: string;
  name: string;
  sourceTypes: string[];
  keywords: string[];
}

export interface TaskSwitchCheckInput {
  state: AppState;
  sessionId?: string;
  sessionAutomationId?: string;
  priorHistory?: ChatMessage[];
  currentUserMessage?: string;
  turnStartedAtMs?: number;
  toolName: string;
  toolArgs: Record<string, unknown>;
  onPauseMonitor?: (monitorId: string) => void;
  onCancelSchedule?: (scheduleId: string) => void;
}

export interface TaskSwitchCheckResult {
  blocked: boolean;
  activeTask?: ActiveSessionTask;
  proposedTarget?: string;
  pausedOldTasks?: string[];
  message?: string;
}

/** Tools that are always safe inspection, auth, or task-management primitives and must never be blocked. */
const ALWAYS_ALLOWED_TOOLS = new Set([
  "list_monitors",
  "update_monitor",
  "list_sources",
  "update_source",
  "remove_source",
  "list_schedules",
  "cancel_schedule",
  "list_tasks",
  "get_task",
  "list_inbox",
  "route_inbox",
  "list_pending_messages",
  "decide_message",
  "read_profile",
  "update_profile",
  "recall_memory",
  "usage_report",
  "feishu_status",
  "feishu_configure",
  "resume_status",
  "resume_save",
  "jd_browser_login",
  "taobao_browser_login",
  "list_files",
  "read_file",
]);

/** Domain action tools that execute a concrete task workflow when invoked in chat. */
const TARGETED_ACTION_TOOLS = new Set([
  "create_monitor",
  "create_task",
  "schedule_task",
  "jd_rush_cart",
  "taobao_rush_cart",
  "jd_search",
  "taobao_search",
  "jd_purchase_handoff",
  "taobao_purchase_handoff",
  "ashare_quant_analyze",
  "ashare_screen",
  "ashare_quote",
  "boss_resume_match",
  "maimai_resume_match",
  "jobs_resume_match",
]);

const TASK_SWITCH_QUESTION_RE =
  /(?:是否(?:确认)?\s*(?:开启|启动|创建|新建|执行)[^。！？\n]{0,28}(?:新任务|这项任务|另一项任务|新盯盘|加购任务))|(?:(?:原有?任务|旧任务|当前任务|原任务)[^。！？\n]{0,40}(?:继续(?:在后台)?(?:保持)?(?:执行|运行)|暂停|停止))/i;

const USER_CANCEL_RE =
  /^(?:不用了?|算了|取消|不开启|不要了?|先不用|先不开了?|别开了?|放弃|no|cancel)\b/i;

const USER_PAUSE_OLD_TASK_RE =
  /(?:(?:旧任务|原(?:有|来)?(?:的)?任务|之前(?:的)?任务|当前任务)[^。，,；;\n]{0,16}(?:先)?(?:暂停|停止|停掉|关掉|关闭|不继续|不用继续|不再执行|取消))|(?:(?:暂停|停止|停掉|关掉|关闭)[^。，,；;\n]{0,16}(?:旧任务|原(?:有|来)?(?:的)?任务|之前(?:的)?任务))/i;

const USER_UPFRONT_DUAL_DECISION_RE =
  /(?:(?:保留|继续(?:执行|运行)?|暂停|停止|关掉)[^。！？\n]{0,24}(?:旧任务|原(?:有|来)?(?:的)?任务))[\s\S]{0,40}(?:开启|新开|创建|启动|执行)/i;

function strVal(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function extractMeaningfulKeywords(texts: Array<string | undefined>): string[] {
  const out = new Set<string>();
  const stopWords = new Set([
    "官方旗舰店",
    "旗舰店",
    "自营旗舰店",
    "京东自营",
    "官方店",
    "专卖店",
    "专营店",
    "抢购",
    "常驻",
    "盯盘",
    "监控",
    "任务",
    "提醒",
    "自动",
    "加入购物车",
    "购物车",
    "天猫",
    "淘宝",
    "京东",
  ]);
  for (const raw of texts) {
    if (!raw) continue;
    const cleaned = raw
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/[【】《》「」“”"'()（）[\],，。！？!?:：;；·/\\|+]+/g, " ")
      .trim();
    if (!cleaned) continue;
    for (const part of cleaned.split(/\s+/)) {
      const token = part.trim().toLowerCase();
      if (token.length < 2) continue;
      if (stopWords.has(token)) continue;
      out.add(token);
      // Also strip trailing generic store words from compound Chinese tokens like `悦荔官方旗舰店` -> `悦荔`
      const stripped = token
        .replace(/(?:京东自营|官方旗舰店|自营旗舰店|旗舰店|官方店|专卖店|专营店|抢购|盯加货|盯盘|监控)+$/g, "")
        .replace(/^(?:在|到|去|帮我|抢购)+/g, "")
        .trim();
      if (stripped.length >= 2 && !stopWords.has(stripped)) {
        out.add(stripped);
      }
    }
  }
  return [...out];
}

function buildActiveTaskFromMonitor(monitor: Monitor, sources: Source[]): ActiveSessionTask {
  const boundSources = monitor.sourceIds
    .map((id) => sources.find((s) => s.id === id))
    .filter((s): s is Source => Boolean(s));
  const sourceKeywords: string[] = [];
  for (const src of boundSources) {
    sourceKeywords.push(
      strVal(src.config.keyword),
      strVal(src.config.shopName),
      strVal(src.config.symbols),
      strVal(src.config.query),
      strVal(src.config.position),
    );
  }
  return {
    kind: "monitor",
    id: monitor.id,
    name: monitor.name,
    sourceTypes: [...new Set(boundSources.map((s) => s.type))],
    keywords: extractMeaningfulKeywords([monitor.name, ...sourceKeywords]),
  };
}

function buildActiveTaskFromSchedule(schedule: Schedule): ActiveSessionTask {
  const display = schedule.name?.trim() || schedule.instruction.trim().slice(0, 32);
  return {
    kind: "schedule",
    id: schedule.id,
    name: display,
    sourceTypes: ["schedule"],
    keywords: extractMeaningfulKeywords([schedule.name, schedule.instruction]),
  };
}

/**
 * Resolve all enabled tasks (Monitors / Schedules) that the current chat session
 * is actively bound to or has been managing in prior turns.
 */
export function resolveActiveSessionTasks(params: {
  state: AppState;
  sessionId?: string;
  sessionAutomationId?: string;
  priorHistory?: ChatMessage[];
  turnStartedAtMs?: number;
}): ActiveSessionTask[] {
  const { state, sessionId, sessionAutomationId, priorHistory = [], turnStartedAtMs } = params;
  const tasks: ActiveSessionTask[] = [];
  const seenIds = new Set<string>();
  const cutoffMs = turnStartedAtMs ?? Date.now();

  const addMonitorIfActive = (m: Monitor | undefined) => {
    if (!m || !m.enabled || seenIds.has(m.id)) return;
    seenIds.add(m.id);
    tasks.push(buildActiveTaskFromMonitor(m, state.sources));
  };

  const addScheduleIfActive = (s: Schedule | undefined) => {
    if (!s || !s.enabled || seenIds.has(s.id)) return;
    seenIds.add(s.id);
    tasks.push(buildActiveTaskFromSchedule(s));
  };

  // 1. Explicit automation workspace binding (`session.automationId`)
  if (sessionAutomationId) {
    addMonitorIfActive(state.monitors.find((m) => m.id === sessionAutomationId));
    addScheduleIfActive((state.schedules ?? []).find((s) => s.id === sessionAutomationId));
  }

  // Fresh conversation with 0 prior messages and no automationId -> zero active task context!
  const priorVisible = priorHistory.filter((m) => m.role === "user" || m.role === "assistant");
  if (priorVisible.length === 0) {
    return tasks;
  }

  // 2. Monitors / Schedules created in a PREVIOUS turn of this exact chat session
  if (sessionId) {
    for (const m of state.monitors) {
      if (!m.enabled || m.originChatSessionId !== sessionId) continue;
      const createdMs = Date.parse(m.createdAt);
      if (Number.isFinite(createdMs) && createdMs >= cutoffMs - 250) continue; // created in current turn
      addMonitorIfActive(m);
    }
    for (const s of state.schedules ?? []) {
      if (!s.enabled || s.originChatSessionId !== sessionId) continue;
      const createdMs = Date.parse(s.createdAt);
      if (Number.isFinite(createdMs) && createdMs >= cutoffMs - 250) continue;
      addScheduleIfActive(s);
    }
  }

  // 3. Enabled Monitors explicitly inspected/operated on in prior turns of this session
  // (e.g., user asked "当前任务是什么？" or pasted a URL for an existing monitor in this chat!)
  if (tasks.length === 0 && priorVisible.length >= 2) {
    const priorCorpus = priorVisible
      .slice(-10)
      .map((m) => {
        const toolStr = (m.tools ?? []).map((t) => `${t.name} ${t.input ?? ""} ${t.output ?? ""}`).join(" ");
        return `${m.text}\n${toolStr}`;
      })
      .join("\n");

    for (const m of state.monitors) {
      if (!m.enabled) continue;
      const cleanMonitorName = m.name.trim();
      const mentionedById = priorCorpus.includes(m.id);
      const mentionedBySourceId = m.sourceIds.some((sid) => sid && priorCorpus.includes(sid));
      const mentionedByExactName = cleanMonitorName.length >= 4 && priorCorpus.includes(cleanMonitorName);
      let mentionedBySourceKeyword = false;
      for (const sid of m.sourceIds) {
        const src = state.sources.find((s) => s.id === sid);
        const kw = strVal(src?.config.keyword);
        if (kw.length >= 3 && priorCorpus.includes(kw)) {
          mentionedBySourceKeyword = true;
          break;
        }
      }
      if (mentionedById || mentionedBySourceId || mentionedByExactName || mentionedBySourceKeyword) {
        addMonitorIfActive(m);
      }
    }
  }

  return tasks;
}

function describeProposedToolTarget(
  toolName: string,
  args: Record<string, unknown>,
  state: AppState,
): { label: string; keywords: string[]; domain: string } | undefined {
  if (toolName === "create_monitor") {
    const name = strVal(args.name);
    const intent = strVal(args.intent);
    const inlineSources = [
      ...(args.source && typeof args.source === "object" ? [args.source as Record<string, unknown>] : []),
      ...(Array.isArray(args.sources) ? (args.sources as Array<Record<string, unknown>>) : []),
    ];
    const srcTexts: string[] = [];
    let domain = "monitor";
    for (const spec of inlineSources) {
      const t = strVal(spec.type);
      if (t === "jd" || t === "taobao") domain = "shopping";
      else if (t === "ashare") domain = "ashare";
      else if (t === "boss" || t === "maimai" || t === "jobs_feed") domain = "recruiting";
      const cfg = (spec.config && typeof spec.config === "object" ? spec.config : {}) as Record<string, unknown>;
      srcTexts.push(
        strVal(spec.name),
        strVal(spec.query),
        strVal(cfg.keyword),
        strVal(cfg.shopName),
        strVal(cfg.symbols),
        strVal(cfg.position),
      );
    }
    if (Array.isArray(args.sourceIds)) {
      for (const rawId of args.sourceIds) {
        const src = state.sources.find((s) => s.id === String(rawId));
        if (src) {
          if (src.type === "jd" || src.type === "taobao") domain = "shopping";
          else if (src.type === "ashare") domain = "ashare";
          srcTexts.push(src.name, strVal(src.config.keyword), strVal(src.config.shopName), strVal(src.config.symbols));
        }
      }
    }
    return {
      label: name || intent.slice(0, 32) || "新常驻监控任务",
      keywords: extractMeaningfulKeywords([name, ...srcTexts]),
      domain,
    };
  }

  if (toolName === "schedule_task" || toolName === "create_task") {
    const title = strVal(args.title);
    const instruction = strVal(args.instruction);
    return {
      label: title || instruction.slice(0, 32) || "新任务",
      keywords: extractMeaningfulKeywords([title, instruction]),
      domain: "task",
    };
  }

  if (
    toolName === "jd_rush_cart" ||
    toolName === "taobao_rush_cart" ||
    toolName === "jd_search" ||
    toolName === "taobao_search" ||
    toolName === "jd_purchase_handoff" ||
    toolName === "taobao_purchase_handoff"
  ) {
    const keyword = strVal(args.keyword);
    const shopName = strVal(args.shopName);
    const label = [shopName, keyword].filter(Boolean).join(" · ") || "商品加购/检索任务";
    return {
      label,
      keywords: extractMeaningfulKeywords([keyword, shopName]),
      domain: "shopping",
    };
  }

  if (toolName === "ashare_quant_analyze" || toolName === "ashare_screen" || toolName === "ashare_quote") {
    const symbols = strVal(args.symbols || args.symbol || args.sector);
    return {
      label: symbols ? `A股行情与量化分析（${symbols}）` : "A股量化盯盘扫描",
      keywords: extractMeaningfulKeywords(["ashare", "a股", symbols]),
      domain: "ashare",
    };
  }

  if (toolName === "boss_resume_match" || toolName === "maimai_resume_match" || toolName === "jobs_resume_match") {
    const pos = strVal(args.position || args.keyword);
    return {
      label: pos ? `招聘岗位匹配（${pos}）` : "求职岗位匹配任务",
      keywords: extractMeaningfulKeywords(["招聘", "求职", pos]),
      domain: "recruiting",
    };
  }

  return undefined;
}

function keywordsOverlap(taskKeywords: string[], targetKeywords: string[]): boolean {
  if (taskKeywords.length === 0 || targetKeywords.length === 0) return false;
  for (const a of taskKeywords) {
    for (const b of targetKeywords) {
      if (a === b) return true;
      if (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))) {
        return true;
      }
    }
  }
  return false;
}

function isSameDomainAndRelated(activeTask: ActiveSessionTask, proposed: { keywords: string[]; domain: string }): boolean {
  if (keywordsOverlap(activeTask.keywords, proposed.keywords)) {
    return true;
  }
  // If active task is A-share general market watch (with no specific stock keywords) and tool is ashare_screen
  if (
    proposed.domain === "ashare" &&
    activeTask.sourceTypes.includes("ashare") &&
    proposed.keywords.every((k) => k === "ashare" || k === "a股")
  ) {
    return true;
  }
  return false;
}

function checkPriorConfirmationState(
  priorHistory: ChatMessage[],
  currentUserMessage: string,
  proposedKeywords: string[],
): { confirmed: boolean; shouldPauseOld: boolean } {
  const cleanUser = currentUserMessage.trim();
  if (USER_CANCEL_RE.test(cleanUser)) {
    return { confirmed: false, shouldPauseOld: false };
  }

  // 1. User explicitly answered BOTH in the current single message
  if (USER_UPFRONT_DUAL_DECISION_RE.test(cleanUser)) {
    return {
      confirmed: true,
      shouldPauseOld: USER_PAUSE_OLD_TASK_RE.test(cleanUser),
    };
  }

  const visible = priorHistory.filter((m) => m.role === "user" || m.role === "assistant");
  const recentAssistants = visible.filter((m) => m.role === "assistant").slice(-3);

  // 2. Assistant asked the task-switching confirmation question in one of the last turns
  const askedRecently = recentAssistants.some((a) => TASK_SWITCH_QUESTION_RE.test(a.text));
  if (askedRecently && cleanUser.length > 0) {
    return {
      confirmed: true,
      shouldPauseOld: USER_PAUSE_OLD_TASK_RE.test(cleanUser),
    };
  }

  // 3. User ALREADY confirmed this target in an earlier turn of the same session and is now doing follow-up turns on it
  for (let i = 0; i < visible.length - 1; i += 1) {
    const msg = visible[i]!;
    const nextUser = visible[i + 1];
    if (
      msg.role === "assistant" &&
      TASK_SWITCH_QUESTION_RE.test(msg.text) &&
      nextUser?.role === "user" &&
      !USER_CANCEL_RE.test(nextUser.text.trim())
    ) {
      const pairCorpus = `${msg.text} ${nextUser.text}`.toLowerCase();
      if (
        proposedKeywords.length === 0 ||
        proposedKeywords.some((kw) => kw.length >= 2 && pairCorpus.includes(kw.toLowerCase()))
      ) {
        return { confirmed: true, shouldPauseOld: false };
      }
    }
  }

  return { confirmed: false, shouldPauseOld: false };
}

/**
 * Deterministically evaluate whether a chat tool invocation is attempting to start
 * a NEW / DIFFERENT task inside an existing active task's conversation without user confirmation.
 */
export function evaluateSessionTaskSwitchGuard(input: TaskSwitchCheckInput): TaskSwitchCheckResult {
  if (ALWAYS_ALLOWED_TOOLS.has(input.toolName) || !TARGETED_ACTION_TOOLS.has(input.toolName)) {
    return { blocked: false };
  }

  // Only activate in real interactive chat turns where a user message exists
  const currentUser = (input.currentUserMessage ?? "").trim();
  if (!currentUser) {
    return { blocked: false };
  }

  const activeTasks = resolveActiveSessionTasks({
    state: input.state,
    sessionId: input.sessionId,
    sessionAutomationId: input.sessionAutomationId,
    priorHistory: input.priorHistory,
    turnStartedAtMs: input.turnStartedAtMs,
  });
  if (activeTasks.length === 0) {
    return { blocked: false };
  }

  const proposed = describeProposedToolTarget(input.toolName, input.toolArgs, input.state);
  if (!proposed) {
    return { blocked: false };
  }

  // If the proposed tool call matches ANY active task in this session, it's a continuation, NOT a switch!
  if (activeTasks.some((task) => isSameDomainAndRelated(task, proposed))) {
    return { blocked: false };
  }

  const confirmation = checkPriorConfirmationState(input.priorHistory ?? [], currentUser, proposed.keywords);
  if (confirmation.confirmed) {
    const pausedOldTasks: string[] = [];
    if (confirmation.shouldPauseOld) {
      for (const oldTask of activeTasks) {
        if (oldTask.kind === "monitor" && input.onPauseMonitor) {
          input.onPauseMonitor(oldTask.id);
          pausedOldTasks.push(oldTask.name);
        } else if (oldTask.kind === "schedule" && input.onCancelSchedule) {
          input.onCancelSchedule(oldTask.id);
          pausedOldTasks.push(oldTask.name);
        }
      }
    }
    return { blocked: false, pausedOldTasks };
  }

  const primaryOld = activeTasks[0]!;
  const allOldNames = activeTasks.map((t) => `「${t.name}」`).join("、");

  return {
    blocked: true,
    activeTask: primaryOld,
    proposedTarget: proposed.label,
    message:
      `【跨任务切换确认护栏】当前对话正处于活跃任务${allOldNames}（运行中）的上下文中，检测到用户提及启动另一项不同任务（${proposed.label}）。\n` +
      `本轮已拦截直接执行，严禁擅自开启新任务或覆盖原任务配置！请立即用简洁自然的中文向用户确认以下两点：\n` +
      `1. **是否确认开启这项新任务**（${proposed.label}）？\n` +
      `2. **原有任务${allOldNames}是否继续在后台保持执行**（还是需要暂停/停止）？\n` +
      `（提示用户只需回复“确认开启新任务，原有任务继续执行”或“开启新任务，暂停原有任务”即可立即执行。）`,
  };
}
