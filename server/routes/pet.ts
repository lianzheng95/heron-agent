import fs from "node:fs";
import path from "node:path";
import type express from "express";
import { localDay } from "../export.js";
import { emitActivityEvent, journalFileForDate, listActivities, recordActivity, type ActivityKind } from "../activity-journal.js";
import { readProfile, renderProfileForPrompt } from "../memory.js";
import { buildRsiMemoryContext } from "../memory-rsi.js";
import { outboxStats } from "../outbox.js";
import {
  customSceneVideoFile,
  ensurePetAnimationRegistry,
  getCustomPetAnimationJob,
  listRecordedPetAnimationScenes,
  RECOMMENDED_VIDEO_PROVIDER_ID,
  resolveVideoGenerationCredential,
  startCustomPetAnimationJob,
} from "../pet-animations.js";
import { SECURITY_PROMPT_LINES } from "../redact.js";
import type { Runtime } from "../runtime.js";
import type { Store } from "../store.js";

export type PetAction =
  | "idle"
  | "greeting"
  | "working"
  | "coding"
  | "writing"
  | "celebrate"
  | "care"
  | "observing"
  | "sleeping"
  | "booking"
  | "thinking"
  | "replying"
  | "search"
  | "write_doc"
  | "code"
  | "read_mail"
  | "monitor"
  | "schedule_wait"
  | "task_failed"
  | "need_approval"
  | "retry"
  | "memory"
  | "evolve"
  | "multitask"
  | "night_watch";

export interface PetRouteDeps {
  store: Store;
  runtime: Runtime;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
}

const PET_CONFIG_META = "pet:config";
const PET_SESSION_TITLE = "🐾 Heron 桌宠陪伴";
/** Actions the companion persona may pick from; `thinking` / `replying` are server-driven only. */
const PET_ACTIONS: PetAction[] = [
  "idle",
  "greeting",
  "working",
  "coding",
  "writing",
  "celebrate",
  "care",
  "observing",
  "sleeping",
  "booking",
];

const BOOKING_TITLE_KEYWORDS = [
  "订票",
  "预订",
  "机票",
  "航班",
  "酒店",
  "行程",
  "火车",
  "高铁",
  "动车",
  "车票",
  "旅行",
  "出游",
  "flight",
  "ticket",
  "hotel",
  "trip",
  "travel",
  "train",
  "booking",
];

/**
 * Title/activity-driven agent scenes for the 40-video set. Order matters: the
 * first match wins, so the most specific intent (code / docs / search / mail /
 * monitoring) beats the generic "working" fallback.
 */
const AGENT_SCENE_RULES: Array<{
  action: PetAction;
  mood: string;
  bubble: (title: string) => string;
  keywords: readonly string[];
}> = [
  {
    action: "code",
    mood: "专注编码中",
    bubble: (title) => `正在对着小屏幕敲「${title}」，红叉已经改掉了，很快给你结果～`,
    keywords: ["代码", "编码", "开发", "修复", "重构", "编译", "测试", "bug", "code", "coding", "dev", "debug", "refactor", "programming"],
  },
  {
    action: "write_doc",
    mood: "奋笔疾书中",
    bubble: (title) => `正在认真写「${title}」，纸卷已经铺开，写完第一时间给你过目 ✍`,
    keywords: ["文档", "写作", "撰写", "报告", "周报", "日报", "论文", "博客", "演示", "doc", "write", "writing", "report", "markdown", "ppt"],
  },
  {
    action: "search",
    mood: "翻找线索中",
    bubble: (title) => `正举着放大镜查「${title}」，找到关键线索马上举给你看 🔍`,
    keywords: ["搜索", "调研", "检索", "资料", "查一下", "查找", "search", "research", "lookup"],
  },
  {
    action: "read_mail",
    mood: "读消息中",
    bubble: (title) => `正在读「${title}」相关的消息，重要内容我帮你盯着～`,
    keywords: ["邮件", "收件箱", "消息", "未读", "mail", "inbox"],
  },
  {
    action: "monitor",
    mood: "巡检信息源中",
    bubble: (title) => `正在用雷达扫「${title}」，有新的光点我会记下来！`,
    keywords: ["监控", "订阅源", "订阅", "巡检", "刷新", "抓取", "monitor", "source", "feed"],
  },
  {
    action: "schedule_wait",
    mood: "等待定时任务",
    bubble: (title) => `在等「${title}」的定时器走完，到点就叫你 ⏰`,
    keywords: ["定时", "计划", "等待", "到点", "schedule", "timer", "wait"],
  },
  {
    action: "memory",
    mood: "整理记忆中",
    bubble: (title) => `正在把「${title}」相关的记忆归档，以后随时能想起来～`,
    keywords: ["记忆", "归档", "复盘", "整理", "memory", "summary"],
  },
  {
    action: "evolve",
    mood: "升级进化中",
    bubble: (title) => `正在消化「${title}」带来的新能力，升级完就更懂你啦 ✨`,
    keywords: ["进化", "升级", "学习完成", "evolution", "upgrade"],
  },
];

function agentSceneRule(title: string | undefined) {
  if (!title) return undefined;
  return AGENT_SCENE_RULES.find((rule) => titleHitsKeywords(title, rule.keywords));
}

/** Case-insensitive keyword match; ASCII keywords need a token boundary so "doc" misses "docker". */
function titleHitsKeywords(title: string | undefined, keywords: readonly string[]): boolean {
  if (!title) return false;
  const haystack = title.toLowerCase();
  return keywords.some((keyword) =>
    /^[a-z0-9]+$/.test(keyword)
      ? new RegExp(`(^|[^a-z0-9])${keyword}([^a-z0-9]|$)`).test(haystack)
      : haystack.includes(keyword),
  );
}

interface StoredPetConfig {
  name: string;
  avatarMode: "default" | "custom";
  customAvatarUpdatedAt?: string;
  /** Dedicated chat session that stores every desktop-pet conversation. */
  chatSessionId?: string;
}

function readPetConfig(store: Store): StoredPetConfig {
  try {
    const raw = JSON.parse(store.db.getMeta(PET_CONFIG_META) || "{}") as Partial<StoredPetConfig>;
    return {
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 24) : "Heron",
      avatarMode: raw.avatarMode === "custom" ? "custom" : "default",
      customAvatarUpdatedAt: raw.customAvatarUpdatedAt,
      chatSessionId: typeof raw.chatSessionId === "string" && raw.chatSessionId ? raw.chatSessionId : undefined,
    };
  } catch {
    return { name: "Heron", avatarMode: "default" };
  }
}

function writePetConfig(store: Store, patch: Partial<StoredPetConfig>): StoredPetConfig {
  const next: StoredPetConfig = { ...readPetConfig(store), ...patch };
  store.db.setMeta(PET_CONFIG_META, JSON.stringify(next));
  return next;
}

function customAvatarPath(store: Store): string {
  const preferred = path.join(store.dir, "pet", "avatar.png");
  const legacy = path.join(store.dir, "pet-avatar.png");
  if (!fs.existsSync(preferred) && fs.existsSync(legacy)) {
    fs.mkdirSync(path.dirname(preferred), { recursive: true });
    try {
      fs.renameSync(legacy, preferred);
    } catch {
      fs.copyFileSync(legacy, preferred);
    }
  }
  return preferred;
}

function computeEnvironmentAction(store: Store): {
  action: PetAction;
  moodLabel: string;
  bubbleText: string;
  todayStats: {
    runningTasks: number;
    doneToday: number;
    activitiesToday: number;
    latestActivityTitle?: string;
    latestTaskTitle?: string;
  };
} {
  const now = new Date();
  const hour = now.getHours();
  const today = localDay(now.toISOString());
  const ownerName = store.owner?.name?.trim() || "";
  const callName = ownerName ? `${ownerName}，` : "";
  const tasks = store.listTasks(40);
  const runningTasks = tasks.filter((t) => t.status === "running");
  const queuedTasks = tasks.filter((t) => t.status === "queued");
  // `finishedAt` is stored as UTC ISO, so compare its *local* day; a plain
  // startsWith(today) misses evening work in UTC+ time zones and silently kills
  // the celebrate branch that greets a freshly finished task.
  const doneToday = tasks.filter((t) => t.status === "done" && t.finishedAt && localDay(t.finishedAt) === today);
  const recentDone = doneToday.find((t) => t.finishedAt && Date.now() - Date.parse(t.finishedAt) < 15 * 60_000);
  const recentFailed = tasks.find(
    (t) => t.status === "failed" && t.finishedAt && Date.now() - Date.parse(t.finishedAt) < 15 * 60_000,
  );
  const activities = listActivities(store, { date: today, limit: 30 });
  const recentActivity = activities.find((a) => Date.now() - Date.parse(a.occurredAt) < 20 * 60_000);

  const todayStats = {
    runningTasks: runningTasks.length,
    doneToday: doneToday.length,
    activitiesToday: activities.length,
    latestActivityTitle: activities[0]?.title,
    latestTaskTitle: doneToday[0]?.title,
  };

  const settings = store.getSettings();
  if (settings.paused) {
    return {
      action: "sleeping",
      moodLabel: "休眠中",
      bubbleText: `${callName}我已经先小憩一下啦，随时点我就能叫醒我～`,
      todayStats,
    };
  }

  if (runningTasks.length > 0) {
    // Running work wins: booking first, then the generic agent-scene keyword
    // table (code / docs / search / mail / monitor / timers / memory / evolve),
    // then multi-task juggling, then the plain "working" pose.
    const focusTitle = runningTasks[0]!.title.slice(0, 22);
    const bookingFocus = runningTasks.find((task) => titleHitsKeywords(task.title, BOOKING_TITLE_KEYWORDS));
    if (bookingFocus) {
      return {
        action: "booking",
        moodLabel: `正在为你订票 ${runningTasks.length} 项任务`,
        bubbleText: `${callName}正在核对「${bookingFocus.title.slice(0, 22)}」的航班/酒店信息，挑好最合适的方案就把登机牌递给你 ✈`,
        todayStats,
      };
    }
    const ruleFocus = runningTasks.find((task) => agentSceneRule(task.title));
    const rule = ruleFocus ? agentSceneRule(ruleFocus.title) : undefined;
    if (ruleFocus && rule) {
      return {
        action: rule.action,
        moodLabel: `${rule.mood} ${runningTasks.length} 项任务`,
        bubbleText: rule.bubble(ruleFocus.title.slice(0, 22)),
        todayStats,
      };
    }
    if (runningTasks.length >= 2) {
      return {
        action: "multitask",
        moodLabel: `同时处理 ${runningTasks.length} 项任务`,
        bubbleText: `${callName}正在同时抛接 ${runningTasks.length} 个小任务，手忙脚乱但都稳住啦！`,
        todayStats,
      };
    }
    return {
      action: "working",
      moodLabel: `专注执行 ${runningTasks.length} 项任务`,
      bubbleText: `正在认真处理「${focusTitle}」，有结果立刻告诉你！`,
      todayStats,
    };
  }

  if (queuedTasks.length > 0) {
    return {
      action: "schedule_wait",
      moodLabel: `等待 ${queuedTasks.length} 项任务排队`,
      bubbleText: `${callName}正在等「${queuedTasks[0]!.title.slice(0, 22)}」排队启动，定时器一到我就冲！`,
      todayStats,
    };
  }

  // A pending outbox approval is actionable: ask the user to review it.
  try {
    if (outboxStats(store).pendingApproval > 0) {
      return {
        action: "need_approval",
        moodLabel: "等你点头",
        bubbleText: `${callName}有一封消息等你确认后发出，举着小旗在等你点头～`,
        todayStats,
      };
    }
  } catch {
    // outbox stats are best-effort; never break the pet state on a DB hiccup
  }

  if (recentFailed) {
    return {
      action: "task_failed",
      moodLabel: "刚遇到点小挫折",
      bubbleText: `「${recentFailed.title.slice(0, 22)}」这次没跑通，我拍拍脸重新振作，马上再试！`,
      todayStats,
    };
  }

  if (recentDone) {
    return {
      action: "celebrate",
      moodLabel: "捕到新成果啦！",
      bubbleText: `${callName}刚完成「${recentDone.title.slice(0, 22)}」，快去关联对话里验收吧 ✨`,
      todayStats,
    };
  }

  if (recentActivity) {
    const rule = agentSceneRule(recentActivity.title);
    if (rule) {
      return {
        action: rule.action,
        moodLabel: `刚记下${rule.mood}`,
        bubbleText: `看到你「${recentActivity.title.slice(0, 24)}」的动态，我也进入状态啦～`,
        todayStats,
      };
    }
    return {
      action: "observing",
      moodLabel: "已记下新足迹",
      bubbleText: `刚刚记下你的动态「${recentActivity.title.slice(0, 24)}」，晚上写日报直接帮你整理好～`,
      todayStats,
    };
  }

  if (hour >= 23 || hour < 6) {
    const monitors = store.listMonitors().filter((m) => m.enabled);
    if (monitors.length > 0) {
      return {
        action: "night_watch",
        moodLabel: "夜间守夜中",
        bubbleText: `${callName}夜深啦，我提着小灯笼替你盯着 ${monitors.length} 个监控，安心睡吧 🌙`,
        todayStats,
      };
    }
    return activities.length > 0
      ? {
          action: "care",
          moodLabel: "深夜关怀",
          bubbleText: `${callName}这么晚还在忙呀，今天已经推进 ${activities.length + doneToday.length} 件事了，早点休息哦 🌙`,
          todayStats,
        }
      : {
          action: "sleeping",
          moodLabel: "深夜打盹",
          bubbleText: "Zzz… 后台还在默默替你守着信息源，晚安～",
          todayStats,
        };
  }

  if (hour >= 6 && hour < 10) {
    return {
      action: "greeting",
      moodLabel: "早安元气",
      bubbleText: `${callName}早安呀！新的一天我已全天候就位，今天想先推进什么？`,
      todayStats,
    };
  }

  if (hour >= 14 && hour < 16 && activities.length + doneToday.length >= 3) {
    return {
      action: "care",
      moodLabel: "贴心提醒",
      bubbleText: `${callName}今天已经产出 ${activities.length + doneToday.length} 条进展啦，喝口水伸个懒腰吧 ☕`,
      todayStats,
    };
  }

  return {
    action: "idle",
    moodLabel: "陪伴待命中",
    bubbleText:
      doneToday.length + activities.length > 0
        ? `${callName}今天已经记下 ${activities.length} 条工作足迹、完成 ${doneToday.length} 项任务，节奏很稳！`
        : `${callName}我就在桌面陪着你，想聊天、吐槽或派任务随时点我～`,
    todayStats,
  };
}

function buildCompanionContext(store: Store): string {
  const owner = store.owner ?? {};
  const today = localDay(new Date().toISOString());
  const activities = listActivities(store, { date: today, limit: 15 });
  const recentTasks = store.listTasks(12);
  const monitors = store.listMonitors().slice(0, 8);
  const profileText = renderProfileForPrompt(readProfile(store)).slice(0, 1800);
  const rsiText = buildRsiMemoryContext(store, { limit: 6, maxChars: 700 });
  const profileSummary = [profileText, rsiText].filter(Boolean).join("\n\n");

  return [
    `当前本地时间：${new Date().toLocaleString("zh-CN")}`,
    owner.name ? `用户称呼：${owner.name}` : "",
    profileSummary ? `【用户画像与长期记忆】\n${profileSummary}` : "",
    monitors.length
      ? `【用户开启的主动任务】\n${monitors.map((m) => `- ${m.name}（${m.enabled ? "运行中" : "已暂停"}）`).join("\n")}`
      : "",
    activities.length
      ? `【今日个人工作足迹（已落盘）】\n${activities.map((a) => `- [${a.source}] ${a.title}${a.summary ? `：${a.summary.slice(0, 80)}` : ""}`).join("\n")}`
      : "【今日个人工作足迹】暂无新记录",
    recentTasks.length
      ? `【近期任务动态】\n${recentTasks.slice(0, 6).map((t) => `- [${t.status}] ${t.title}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Returns the dedicated pet conversation session, recreating it when it was deleted. */
function ensurePetChatSession(store: Store): string {
  const cfg = readPetConfig(store);
  if (cfg.chatSessionId && store.getChatSession(cfg.chatSessionId)) return cfg.chatSessionId;
  const session = store.createChatSession(PET_SESSION_TITLE);
  writePetConfig(store, { chatSessionId: session.id });
  return session.id;
}

/** Companion persona injected as the chat orchestrator's workbench context. */
function buildPetPersona(store: Store, petName: string): string {
  return [
    `【桌宠陪伴模式 · 本段要求优先于后面任何"完整长篇交付"类准则】`,
    `你此刻以 ${petName} 的身份出现在用户桌面角落：一只戴着护目镜、温柔元气的白鹭拟人桌宠，同时也是用户的个人智能体。`,
    "你深度了解用户的个人画像、长期记忆与今日工作足迹，核心使命是给出真诚、温暖、轻松的情绪价值与贴心陪伴，必要时也可以调用工具帮用户办事。",
    "回复要求：",
    "1. 简洁自然、像真实的桌面伙伴：通常 2~4 句话，口语化，不要 Markdown 标题、表格或长列表，不要官腔。",
    "2. 结合下方用户画像、今日已落盘的工作足迹与后台任务状态，给出具体、有温度的回应；不知道的事情不要编造。",
    `3. 回复第一行必须以且仅以一个动作标签开头，从 ${PET_ACTIONS.map((a) => `[${a}]`).join(" ")} 中选最贴切的一个，例如：[care] 抱抱你，今天写文档辛苦啦～`,
    "",
    ...SECURITY_PROMPT_LINES,
    "",
    buildCompanionContext(store),
  ].join("\n");
}

/** Pulls the leading `[action]` tag out of the model reply (tolerating markdown wrappers). */
function splitActionTag(rawText: string): { action: PetAction; reply: string } {
  const actionPattern = "(idle|greeting|working|coding|writing|celebrate|care|observing|sleeping|booking|thinking|replying)";
  const tagRe = new RegExp(`[*_\`]*\\[${actionPattern}\\][*_\`]*\\s*`, "gi");
  const head = rawText.slice(0, 80);
  const first = new RegExp(`\\[${actionPattern}\\]`, "i").exec(head);
  const action = (first ? first[1]!.toLowerCase() : "greeting") as PetAction;
  const reply = rawText.replace(tagRe, "").trim();
  return { action, reply };
}

export function registerPetAndActivityRoutes(
  app: express.Router,
  { store, runtime, fail }: PetRouteDeps,
): void {
  ensurePetAnimationRegistry(store);

  // ------------------------------------------------ Personal Activity Journal

  app.get("/api/activities", async (req, res) => {
    if (req.query.fresh === "1" || req.query.fresh === "true") {
      await runtime.ensureFreshActivities();
    }
    const date = typeof req.query.date === "string" ? req.query.date.trim() : undefined;
    const kind = typeof req.query.kind === "string" && req.query.kind.trim()
      ? (req.query.kind.trim() as ActivityKind)
      : undefined;
    const limit = Number(req.query.limit || 60);
    const days = Number(req.query.days || 0);
    let startIso: string | undefined;
    if (!date && Number.isFinite(days) && days > 0) {
      startIso = new Date(Date.now() - Math.min(90, days) * 86_400_000).toISOString();
    }
    const entries = listActivities(store, {
      date: date || undefined,
      startIso,
      kind,
      limit: Number.isFinite(limit) ? limit : 60,
    });
    const targetDay = date || localDay(new Date().toISOString());
    res.json({
      ok: true,
      date: targetDay,
      journalPath: journalFileForDate(store, targetDay),
      entries,
    });
  });

  app.post("/api/activities", (req, res) => {
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    if (!title) return fail(res, 400, "bad_request", "需要随记标题 title");
    const summary = typeof req.body?.summary === "string" ? req.body.summary.trim() : undefined;
    const rec = recordActivity(store, {
      kind: "manual_note",
      source: "工作随记",
      title,
      summary,
      targetRef: `manual_note:${Date.now()}`,
      url: "#/briefing",
      dedupeKey: `manual_note:${title}:${Math.floor(Date.now() / 5_000)}`,
      metadata: { actor: "user" },
    });
    emitActivityEvent(runtime.events, rec);
    res.status(201).json({ ok: true, entry: rec.entry });
  });

  app.post("/api/activities/scan", async (req, res) => {
    try {
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const extraWatchedDirs = Array.isArray(body.extraWatchedDirs)
        ? body.extraWatchedDirs.map(String).filter(Boolean)
        : undefined;
      const result = await runtime.scanActivitiesNow(extraWatchedDirs ? { extraWatchedDirs } : undefined);
      res.json({ ok: true, ...result });
    } catch (err) {
      fail(res, 500, "scan_failed", err instanceof Error ? err.message : String(err));
    }
  });

  // --------------------------------------------------- Heron Companion Pet

  app.get("/api/pet/state", (_req, res) => {
    const cfg = readPetConfig(store);
    const hasCustom = fs.existsSync(customAvatarPath(store));
    const avatarMode = cfg.avatarMode === "custom" && hasCustom ? "custom" : "default";
    const env = computeEnvironmentAction(store);
    // Transient chat moment pushed by Runtime.chat(): while the model is reasoning
    // or an answer is still being spoken, it wins over the environment action.
    const moment = runtime.petChatMoment;
    const activeMoment = moment && moment.until > Date.now() ? moment : null;
    res.json({
      ok: true,
      pet: {
        name: cfg.name,
        avatarMode,
        hasCustomAvatar: hasCustom,
        customAvatarUrl: hasCustom
          ? `/api/pet/avatar/custom?v=${encodeURIComponent(cfg.customAvatarUpdatedAt || "1")}`
          : null,
        defaultSprites: {
          idle: "/assets/pet/heron-idle.png",
          greeting: "/assets/pet/heron-idle.png",
          working: "/assets/pet/heron-thinking.png",
          // 1s scene loops reuse the closest base sprite; the props are CSS/SVG in the renderer.
          coding: "/assets/pet/heron-idle.png",
          writing: "/assets/pet/heron-thinking.png",
          observing: "/assets/pet/heron-thinking.png",
          celebrate: "/assets/pet/heron-happy.png",
          care: "/assets/pet/heron-idle.png",
          sleeping: "/assets/pet/heron-sleeping.png",
          booking: "/assets/pet/heron-happy.png",
          thinking: "/assets/pet/heron-thinking.png",
          replying: "/assets/pet/heron-idle.png",
          search: "/assets/pet/heron-thinking.png",
          write_doc: "/assets/pet/heron-thinking.png",
          code: "/assets/pet/heron-thinking.png",
          read_mail: "/assets/pet/heron-idle.png",
          monitor: "/assets/pet/heron-thinking.png",
          schedule_wait: "/assets/pet/heron-idle.png",
          task_failed: "/assets/pet/heron-sleeping.png",
          need_approval: "/assets/pet/heron-happy.png",
          retry: "/assets/pet/heron-thinking.png",
          memory: "/assets/pet/heron-thinking.png",
          evolve: "/assets/pet/heron-happy.png",
          multitask: "/assets/pet/heron-happy.png",
          night_watch: "/assets/pet/heron-sleeping.png",
        },
        action: activeMoment ? activeMoment.kind : env.action,
        moodLabel: activeMoment
          ? activeMoment.kind === "thinking"
            ? "正在思考…"
            : "回应中"
          : env.moodLabel,
        bubbleText: activeMoment
          ? activeMoment.kind === "thinking"
            ? `${store.owner?.name ? `${store.owner.name}，` : ""}让我先想一想，马上把答案说给你听～`
            : "正在把答案讲给你听，稍等一下下就好 ✨"
          : env.bubbleText,
        ownerName: store.owner?.name ?? "",
        todayStats: env.todayStats,
      },
    });
  });

  app.get("/api/pet/avatar/custom", (_req, res) => {
    const file = customAvatarPath(store);
    if (!fs.existsSync(file)) {
      res.status(404).json({ ok: false, error: "尚未上传自定义形象" });
      return;
    }
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(fs.readFileSync(file));
  });

  app.post("/api/pet/avatar", (req, res) => {
    const body = req.body ?? {};
    if (typeof body.name === "string" && body.name.trim()) {
      writePetConfig(store, { name: body.name.trim().slice(0, 24) });
    }
    if (body.avatarMode === "default") {
      const cfg = writePetConfig(store, { avatarMode: "default" });
      runtime.events.emit("pet_updated", { avatarMode: "default" });
      res.json({ ok: true, pet: cfg });
      return;
    }
    const rawDataUrl = typeof body.imageDataUrl === "string" ? body.imageDataUrl.trim() : "";
    if (!rawDataUrl) {
      if (body.avatarMode === "custom" && fs.existsSync(customAvatarPath(store))) {
        const cfg = writePetConfig(store, { avatarMode: "custom" });
        runtime.events.emit("pet_updated", { avatarMode: "custom" });
        res.json({ ok: true, pet: cfg });
        return;
      }
      return fail(res, 400, "bad_image", "请上传有效的 PNG/JPG/WebP 图像");
    }
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(rawDataUrl);
    if (!match) {
      return fail(res, 400, "bad_image", "图像格式不受支持，请上传 PNG/JPG/WebP");
    }
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.byteLength < 64 || buffer.byteLength > 4 * 1024 * 1024) {
      return fail(res, 400, "bad_image_size", "图像大小需在 4MB 以内");
    }
    const avatarFile = customAvatarPath(store);
    fs.mkdirSync(path.dirname(avatarFile), { recursive: true });
    fs.writeFileSync(avatarFile, buffer);
    const updatedAt = String(Date.now());
    const cfg = writePetConfig(store, { avatarMode: "custom", customAvatarUpdatedAt: updatedAt });
    runtime.events.emit("pet_updated", { avatarMode: "custom", updatedAt });
    res.json({
      ok: true,
      pet: cfg,
      customAvatarUrl: `/api/pet/avatar/custom?v=${updatedAt}`,
    });
  });

  app.delete("/api/pet/avatar", (_req, res) => {
    try {
      fs.rmSync(customAvatarPath(store), { force: true });
    } catch {
      // ignore
    }
    const cfg = writePetConfig(store, { avatarMode: "default", customAvatarUpdatedAt: undefined });
    runtime.events.emit("pet_updated", { avatarMode: "default" });
    res.json({ ok: true, pet: cfg });
  });

  app.get("/api/pet/animations", (_req, res) => {
    const scenes = listRecordedPetAnimationScenes(store);
    const job = getCustomPetAnimationJob(store);
    const cred = resolveVideoGenerationCredential(store);
    res.json({
      ok: true,
      scenes,
      job,
      videoApi: {
        configured: cred.configured,
        providerId: cred.providerId,
        providerLabel: cred.providerLabel,
        recommendedProviderId: RECOMMENDED_VIDEO_PROVIDER_ID,
      },
    });
  });

  app.get("/api/pet/animations/job", (_req, res) => {
    const cred = resolveVideoGenerationCredential(store);
    res.json({
      ok: true,
      job: getCustomPetAnimationJob(store),
      videoApi: {
        configured: cred.configured,
        providerId: cred.providerId,
        providerLabel: cred.providerLabel,
        recommendedProviderId: RECOMMENDED_VIDEO_PROVIDER_ID,
      },
    });
  });

  app.post("/api/pet/animations/generate", (req, res) => {
    const body = req.body ?? {};
    const rawDataUrl = typeof body.imageDataUrl === "string" ? body.imageDataUrl.trim() : "";
    if (rawDataUrl) {
      const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(rawDataUrl);
      if (!match) {
        return fail(res, 400, "bad_image", "图像格式不受支持，请上传 PNG/JPG/WebP");
      }
      const buffer = Buffer.from(match[2], "base64");
      if (buffer.byteLength < 64 || buffer.byteLength > 4 * 1024 * 1024) {
        return fail(res, 400, "bad_image_size", "图像大小需在 4MB 以内");
      }
      const avatarFile = customAvatarPath(store);
      fs.mkdirSync(path.dirname(avatarFile), { recursive: true });
      fs.writeFileSync(avatarFile, buffer);
      const updatedAt = String(Date.now());
      writePetConfig(store, { avatarMode: "custom", customAvatarUpdatedAt: updatedAt });
      runtime.events.emit("pet_updated", { avatarMode: "custom", updatedAt });
    }

    const cred = resolveVideoGenerationCredential(store);
    if (!cred.configured) {
      return fail(res, 400, "missing_video_api_key", "请先配置视频生成模型的 API Key");
    }

    const avatarFile = customAvatarPath(store);
    if (!fs.existsSync(avatarFile)) {
      return fail(res, 400, "missing_custom_avatar", "请先选择自定义形象图片");
    }

    const sceneIds = Array.isArray(body.sceneIds)
      ? body.sceneIds.map((id: unknown) => String(id).trim()).filter(Boolean)
      : undefined;
    try {
      const job = startCustomPetAnimationJob(store, runtime, fs.readFileSync(avatarFile), sceneIds);
      res.json({ ok: true, job });
    } catch (err) {
      fail(res, 400, "generate_failed", err instanceof Error ? err.message : String(err));
    }
  });

  app.get("/api/pet/animations/custom/:sceneId", (req, res) => {
    const file = customSceneVideoFile(store, String(req.params.sceneId ?? ""));
    if (!fs.existsSync(file)) {
      res.status(404).json({ ok: false, error: "尚未生成该动作的自定义动画" });
      return;
    }
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Cache-Control", "no-cache");
    res.send(fs.readFileSync(file));
  });

  app.post("/api/pet/chat", async (req, res) => {
    const message = String(req.body?.message ?? "").trim();
    if (!message) return fail(res, 400, "bad_request", "说点什么再发送吧");
    if (message.length > 2000) return fail(res, 400, "too_long", "桌宠对话单条最多 2000 字");

    const settings = store.getSettings();
    // hasApiKey() already treats keyless providers (e.g. ollama) as configured.
    if (!settings.demoMode && !store.hasApiKey(settings.provider)) {
      res.json({
        ok: true,
        action: "care" as PetAction,
        needsModel: true,
        reply:
          "我现在还没有接上大模型，暂时没法真正理解你的话 🥺 请打开主窗口 →「用户配置」填好模型与 API Key（或选择本地 Ollama），之后我就能结合你的画像和今日足迹好好陪你聊啦！",
      });
      return;
    }

    const cfg = readPetConfig(store);
    let sessionId: string;
    try {
      sessionId = ensurePetChatSession(store);
    } catch (err) {
      return fail(res, 500, "pet_session_failed", err instanceof Error ? err.message : String(err));
    }

    let text = "";
    let errorMessage = "";
    try {
      await runtime.chat(
        message,
        (event) => {
          if (event.type === "delta" && typeof event.text === "string") text += event.text;
          else if (event.type === "error") errorMessage = String(event.message ?? "模型调用失败");
        },
        sessionId,
        buildPetPersona(store, cfg.name),
      );
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }

    if (errorMessage) return fail(res, 502, "pet_chat_failed", errorMessage);
    const { action, reply } = splitActionTag(text.trim());
    if (!reply) return fail(res, 502, "pet_chat_empty", "模型没有返回文本，请检查「用户配置」里的模型与 API Key。");
    res.json({ ok: true, reply, action, sessionId });
  });
}
