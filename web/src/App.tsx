import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Bootstrap,
  ChatMessage,
  ChatToolTrace,
  ProfileProbeAction,
  ProfileProbeQuestion,
  SearchResults,
  Task,
  TaskStatus,
} from "./types";
import {
  ApiError,
  approveAllOutboxMessages,
  bulkAppendIntent,
  createChatSession,
  getBootstrap,
  getChatMessages,
  getCurrentUser,
  getMe,
  getSystem,
  logout,
  pinChatSession,
  rejectAllOutboxMessages,
  setCurrentUser,
  searchAll,
  setMonitorsEnabled,
  streamChat,
  updateMonitor,
} from "./api";
import { formatVolumePolicy } from "./monitor-config";
import { OpsModal } from "./OpsModal";
import { ChatPanel, nextTurnSuggestion, SLASH_COMMANDS } from "./ChatPanel";
import { MonitorsModal } from "./MonitorsModal";
import { SettingsModal } from "./SettingsModal";
import { LoginScreen } from "./LoginScreen";
import { OnboardingChat } from "./OnboardingChat";
import { Sidebar, type BriefingPeriod, type MonitorSubTab, type WorkspaceView } from "./Sidebar";
import { HeronGlyph } from "./HeronGlyph";
import { MonitorWorkspace } from "./MonitorWorkspace";
import { ResultsWorkspace, SavedWorkspace, SearchWorkspace } from "./WorkspaceViews";
import { BriefingWorkspace } from "./BriefingWorkspace";
import { InboxWorkspace } from "./InboxWorkspace";
import { buildChatNotes, discussedTaskIds, discussedTaskSessions, shouldSyncBootstrapChat } from "./thread-model";
import { PluginsView } from "./PluginsView";
import { EvolutionView } from "./EvolutionView";
import { CommandPalette, type CommandItem } from "./CommandPalette";
import { listWorkbenches } from "./workbench-api";
import type { WorkbenchSummary } from "./workbench-types";

const WorkbenchWorkspace = lazy(() =>
  import("./WorkbenchWorkspace").then((module) => ({ default: module.WorkbenchWorkspace })),
);

const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: "排队中",
  running: "处理中",
  waiting_user: "需要你",
  done: "已完成",
  cancelled: "已跳过",
  failed: "失败",
};

function uid(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

const PROBE_OUTCOMES_KEY = "alwayson:probe:outcomes";

/** Which questions this browser already resolved, so a reload doesn't re-ask them. */
function loadProbeOutcomes(): Record<string, ProfileProbeAction> {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROBE_OUTCOMES_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const outcomes: Record<string, ProfileProbeAction> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === "answer" || value === "skip" || value === "dismiss") outcomes[key] = value;
    }
    return outcomes;
  } catch {
    return {};
  }
}

function shortText(text: string, max = 120) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function Icon({ name }: { name: "play" | "stop" | "settings" | "sources" | "send" | "plus" | "close" | "link" | "refresh" | "pulse" | "digest" | "folder" }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (name) {
    case "play":
      return <svg viewBox="0 0 24 24" {...common}><path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" /></svg>;
    case "stop":
      return <svg viewBox="0 0 24 24" {...common}><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" /></svg>;
    case "settings":
      return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.5a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.35.36.66.64.91.3.26.68.4 1.07.4H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.69z" /></svg>;
    case "sources":
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 6h16M4 12h16M4 18h10" /><circle cx="19" cy="18" r="2" /></svg>;
    case "folder":
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h3.6c.4 0 .8.16 1.06.44l1.1 1.12c.28.28.66.44 1.06.44h6.18A1.5 1.5 0 0 1 20 9.5v8A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z" /></svg>;
    case "send":
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 12l16-7-4.5 14-3.5-5.5z" /><path d="M12 13.5L20 5" /></svg>;
    case "plus":
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 5v14M5 12h14" /></svg>;
    case "close":
      return <svg viewBox="0 0 24 24" {...common}><path d="M6 6l12 12M18 6L6 18" /></svg>;
    case "link":
      return <svg viewBox="0 0 24 24" {...common}><path d="M10 13a5 5 0 0 0 7.54.54l2-2a5 5 0 0 0-7.07-7.07l-1.15 1.15" /><path d="M14 11a5 5 0 0 0-7.54-.54l-2 2a5 5 0 0 0 7.07 7.07l1.15-1.15" /></svg>;
    case "refresh":
      return <svg viewBox="0 0 24 24" {...common}><path d="M20 11a8 8 0 1 0-2.34 5.66" /><path d="M20 4v7h-7" /></svg>;
    case "pulse":
      return <svg viewBox="0 0 24 24" {...common}><path d="M3 12h4l2.5-7 4 14 2.5-7H21" /></svg>;
    case "digest":
      return <svg viewBox="0 0 24 24" {...common}><rect x="5" y="4" width="14" height="16" rx="2" /><path d="M9 9h6M9 13h6M9 17h3" /></svg>;
  }
}

function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [user, setUser] = useState<string | null>(() => getCurrentUser());
  const [loginSeed, setLoginSeed] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  /** Questions this browser already answered/skipped/dismissed, keyed by question id. */
  const [probeOutcomes, setProbeOutcomes] = useState<Record<string, ProfileProbeAction>>(loadProbeOutcomes);
  const [chatSessionId, setChatSessionId] = useState<string | undefined>(undefined);
  const chatSessionRef = useRef<string | undefined>(undefined);
  const pendingNewChatRef = useRef(false);
  const slashOverlayRef = useRef(false);
  const [streaming, setStreaming] = useState(false);
  const [modal, setModal] = useState<"monitors" | "settings" | "ops" | "digest" | null>(null);
  const [view, setView] = useState<WorkspaceView>("chat");
  const [workbenches, setWorkbenches] = useState<WorkbenchSummary[]>([]);
  const [activeWorkbenchId, setActiveWorkbenchId] = useState<string | undefined>(undefined);
  const [opsInitialTab, setOpsInitialTab] = useState<"overview" | "approvals">("overview");
  /** Which settings block to scroll to when the user is sent there from elsewhere. */
  const [settingsFocus, setSettingsFocus] = useState<"feishu" | undefined>(undefined);
  /** First run: the interview takes over the chat surface until the user dismisses it. */
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);  const openSettings = (focus?: "feishu") => {
    setSettingsFocus(focus);
    setView("settings");
  };
  const [resultStatus, setResultStatus] = useState<TaskStatus | "all">("all");
  const [resultMonitorFilter, setResultMonitorFilter] = useState<string>("all");
  const [briefingPeriod, setBriefingPeriod] = useState<BriefingPeriod>("day");
  const [activeMonitorTab, setActiveMonitorTab] = useState<MonitorSubTab>("results");
  const [inboxHighlightEventId, setInboxHighlightEventId] = useState<string | undefined>(undefined);
  const allKnownMessages = useMemo(
    () => [...(bootstrap?.state.chat ?? []), ...messages],
    [bootstrap?.state.chat, messages],
  );
  const discussed = useMemo(() => discussedTaskIds(allKnownMessages), [allKnownMessages]);
  const discussedSessions = useMemo(() => discussedTaskSessions(allKnownMessages), [allKnownMessages]);
  const chatNotes = useMemo(() => buildChatNotes(allKnownMessages), [allKnownMessages]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const refreshWorkbenches = useCallback(async () => {
    try {
      setWorkbenches(await listWorkbenches());
    } catch {
      // The workbench surface shows its own error; the rail simply stays empty.
    }
  }, []);
  useEffect(() => {
    if (user) void refreshWorkbenches();
  }, [user, refreshWorkbenches]);
  const workbenchChats = useMemo(() => {
    const map: Record<string, { name: string; icon: string; scenarioName: string }> = {};
    for (const workbench of workbenches) {
      if (!workbench.chatSessionId) continue;
      map[workbench.chatSessionId] = {
        name: workbench.name,
        icon: workbench.scenarioIcon,
        scenarioName: workbench.scenarioName,
      };
    }
    return map;
  }, [workbenches]);
  const workbenchByChatSession = useMemo(() => {
    const map = new Map<string, WorkbenchSummary>();
    for (const workbench of workbenches) {
      if (workbench.chatSessionId) map.set(workbench.chatSessionId, workbench);
    }
    return map;
  }, [workbenches]);
  const activeWorkbenchSessionId = useMemo(
    () => workbenches.find((workbench) => workbench.id === activeWorkbenchId)?.chatSessionId,
    [workbenches, activeWorkbenchId],
  );
  const [theme, setTheme] = useState<"system" | "light" | "dark">(() => {
    try {
      const saved = localStorage.getItem("heron:theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      // ignore storage errors
    }
    return "system";
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      root.removeAttribute("data-theme");
      try {
        localStorage.removeItem("heron:theme");
      } catch {
        // ignore
      }
    } else {
      root.dataset.theme = theme;
      try {
        localStorage.setItem("heron:theme", theme);
      } catch {
        // ignore
      }
    }
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCmdkOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const cycleTheme = () =>
    setTheme((current) => (current === "dark" ? "light" : current === "light" ? "system" : "dark"));

  useEffect(() => {
    const query = searchQuery.trim();
    if (!query) {
      setSearchResults(null);
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      void searchAll(query)
        .then((results) => {
          if (!cancelled) setSearchResults(results);
        })
        .catch(() => {
          if (!cancelled) setSearchResults(null);
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);
  const [activeMonitorId, setActiveMonitorId] = useState<string | undefined>(undefined);
  const [seen, setSeen] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem("alwayson:seen") ?? "{}") as Record<string, string>;
    } catch {
      return {};
    }
  });
  // Last-seen snapshot taken at click time, before the visit marks the monitor
  // as read. "" means "never seen"; the child freezes this for focus mode.
  const [openBaseline, setOpenBaseline] = useState<Record<string, string>>({});

  const markMonitorSeen = (id: string) => {
    setSeen((current) => {
      const next = { ...current, [id]: new Date().toISOString() };
      localStorage.setItem("alwayson:seen", JSON.stringify(next));
      return next;
    });
  };

  const openMonitor = (id: string, tab: MonitorSubTab = "results", eventId?: string) => {
    setOpenBaseline((current) => ({ ...current, [id]: seen[id] ?? "" }));
    setActiveMonitorId(id);
    setActiveMonitorTab(tab);
    setInboxHighlightEventId(eventId);
    markMonitorSeen(id);
    setView("monitor");
  };

  const openInboxFor = (monitorId?: string, eventId?: string) => {
    if (monitorId) {
      openMonitor(monitorId, "inbox", eventId);
      return;
    }
    setInboxHighlightEventId(eventId);
    setView("inbox");
  };

  const openSavedTask = (task: Task) => {
    if (task.monitorId) {
      openMonitor(task.monitorId, "results");
      return;
    }
    if (task.originChatSessionId) {
      void openChat(task.originChatSessionId);
      return;
    }
    setView("saved");
  };

  const discussTask = (task: Task) => {
    setView("chat");
    void send(`关于这条结果：${task.title}（结果 ID：${task.id}），帮我解释关键点，并给出下一步建议。`);
  };

  const openOps = (tab: "overview" | "approvals" = "overview") => {
    setOpsInitialTab(tab);
    setView("ops");
  };

  const handleBatchOutbox = async (approve: boolean) => {
    try {
      const result = approve ? await approveAllOutboxMessages() : await rejectAllOutboxMessages();
      await refresh();
      showToast(
        approve ? "已全部批准" : "已全部拒绝",
        result.count > 0
          ? approve
            ? `${result.count} 条待审批消息已放行，正在发送。`
            : `已拒绝 ${result.count} 条待发送消息。`
          : "当前没有待审批消息。",
        false,
      );
    } catch (err) {
      showToast("审批操作失败", err instanceof Error ? err.message : String(err), true);
    }
  };

  const toggleMonitorGroup = async (ids: string[], enabled: boolean) => {
    try {
      await setMonitorsEnabled(ids, enabled);
      await refresh();
    } catch {
      // the next poll will reconcile
    }
  };

  const bulkAppendGroupIntent = async (ids: string[], text: string) => {
    await bulkAppendIntent(ids, text);
    await refresh();
  };
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ title: string; body: string; error: boolean } | null>(null);
  const streamingRef = useRef(false);
  const taskStatusRef = useRef<Map<string, TaskStatus>>(new Map());
  const initializedRef = useRef(false);
  const toastTimerRef = useRef<number | undefined>(undefined);

  const showToast = useCallback((title: string, body: string, isError = false) => {
    setToast({ title, body, error: isError });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 7000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await getBootstrap();
      const previous = taskStatusRef.current;
      if (initializedRef.current) {
        const changed = next.state.tasks.filter((task) => {
          const before = previous.get(task.id);
          return (task.status === "done" || task.status === "failed") && before && before !== task.status;
        });
        if (changed.length) {
          const first = changed[0];
          const allFailed = changed.every((task) => task.status === "failed");
          setToast({
            title: changed.length === 1 ? first.title : `${changed.length} 个任务更新`,
            body:
              changed.length === 1
                ? first.summary ?? first.error ?? "打开任务列表查看结果。"
                : allFailed
                  ? "有任务失败，请在任务列表查看错误。"
                  : "任务结果已更新，请在任务列表查看。",
            error: allFailed,
          });
          if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
          toastTimerRef.current = window.setTimeout(() => setToast(null), 7000);
          if (
            typeof Notification !== "undefined" &&
            Notification.permission === "granted" &&
            localStorage.getItem("alwayson:notify") === "1"
          ) {
            const done = changed.find((task) => task.status === "done");
            if (done) new Notification(done.title, { body: done.summary ?? "任务完成", tag: done.id });
          }
        }
      }
      taskStatusRef.current = new Map(next.state.tasks.map((task) => [task.id, task.status]));
      initializedRef.current = true;
      setBootstrap(next);
      const bootstrapSessionId =
        next.state.chat[next.state.chat.length - 1]?.sessionId ?? next.state.chatSessions[0]?.id;
      if (
        shouldSyncBootstrapChat({
          streaming: streamingRef.current,
          pendingNewChat: pendingNewChatRef.current,
          hasLocalSlash: slashOverlayRef.current,
          activeSessionId: chatSessionRef.current,
          bootstrapSessionId,
        })
      ) {
        setMessages(next.state.chat);
        if (!chatSessionRef.current && bootstrapSessionId) {
          chatSessionRef.current = bootstrapSessionId;
          setChatSessionId(bootstrapSessionId);
        }
      }
      setError("");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        // The session is gone (data reset or another browser cleared it).
        setCurrentUser(null);
        setBootstrap(null);
        setMessages([]);
        setUser(null);
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  /** Remember a resolved question so the card stays gone after a reload. */
  const markProbeResolved = useCallback(
    (question: ProfileProbeQuestion, action: ProfileProbeAction) => {
      setProbeOutcomes((current) => {
        const next = { ...current, [question.id]: action };
        try {
          localStorage.setItem(PROBE_OUTCOMES_KEY, JSON.stringify(next));
        } catch {
          // storage can be unavailable in private modes; in-memory state still works
        }
        return next;
      });
      void refresh();
    },
    [refresh],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => clearInterval(timer);
  }, [refresh, user]);

  // Open the interview once the owner record has no answers yet. It stays open
  // until the user dismisses it, so the summary is readable after the last
  // answer already flipped `onboardedAt` on the server.
  useEffect(() => {
    if (!bootstrap || onboardingDismissed) return;
    if (!bootstrap.settings.owner?.onboardedAt) setOnboardingOpen(true);
  }, [bootstrap, onboardingDismissed]);

  // A username saved in localStorage may point at a directory that no longer
  // exists (e.g. data was archived). Verify it once, then fall back to login.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void getMe()
      .then((name) => {
        if (cancelled) return;
        if (!name) {
          setBootstrap(null);
          setUser(null);
          setLoading(false);
        } else if (name !== user) {
          setCurrentUser(name);
          setUser(name);
        }
      })
      .catch(() => {
        // Server unreachable: the regular bootstrap poll will surface the error.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resetSessionState = () => {
    setUser(null);
    setBootstrap(null);
    setMessages([]);
    setChatSessionId(undefined);
    chatSessionRef.current = undefined;
    pendingNewChatRef.current = false;
    slashOverlayRef.current = false;
    setView("chat");
    setActiveMonitorId(undefined);
    setOnboardingOpen(false);
    setOnboardingDismissed(false);
    setSearchQuery("");
    setSearchResults(null);
    setSearchLoading(false);
    initializedRef.current = false;
    taskStatusRef.current = new Map();
    setError("");
    setLoading(true);
  };

  const handleLogout = async () => {
    setModal(null);
    try {
      await logout();
    } catch {
      setCurrentUser(null);
    } finally {
      resetSessionState();
    }
  };

  const handleSwitchAccount = async () => {
    setLoginSeed(user ?? "");
    setModal(null);
    try {
      await logout();
    } catch {
      setCurrentUser(null);
    } finally {
      resetSessionState();
    }
  };

  const handleLogin = (username: string) => {
    setCurrentUser(username);
    setUser(username);
    setError("");
    setLoading(true);
    initializedRef.current = false;
  };

  // Reading a monitor thread marks its results as seen, including ones that
  // arrive while the thread is open.
  useEffect(() => {
    if (view === "monitor" && activeMonitorId) markMonitorSeen(activeMonitorId);
  }, [view, activeMonitorId, bootstrap?.state.tasks.length]);

  /** Slash commands run locally: deterministic, free, and instant. */
  const runSlash = async (raw: string) => {
    const [command, ...rest] = raw.trim().split(/\s+/);
    const argument = rest.join(" ").trim();
    const push = (text: string, user?: string) => {
      slashOverlayRef.current = true;
      setMessages((current) => [
        ...current,
        ...(user ? [{ id: uid("msg"), role: "user" as const, text: user, createdAt: new Date().toISOString() }] : []),
        { id: uid("msg"), role: "assistant" as const, text, createdAt: new Date().toISOString() },
      ]);
    };
    const monitors = bootstrap?.state.monitors ?? [];
    const findMonitor = (name: string) =>
      monitors.find((monitor) => monitor.name === name) ??
      monitors.find((monitor) => monitor.name.includes(name)) ??
      monitors.find((monitor) => monitor.id === name);

    try {
      switch (command) {
        case "/help":
          push(
            [
              "可用指令（本地执行，不消耗模型）：",
              ...SLASH_COMMANDS.map((item) => `- \`${item.name}\`：${item.description}`),
              "",
              "其它问题直接用自然语言问我就行。",
            ].join("\n"),
          );
          return;
        case "/status": {
          const system = await getSystem();
          const healthy = (bootstrap?.state.sources ?? []).filter((source) => !source.lastError);
          push(
            [
              `队列：${system.queue.queued} 排队 · ${system.queue.running} 处理中`,
              `待审批消息：${system.outbox.pendingApproval} 条`,
              `最近一小时：${system.runs.lastHour} 次运行，$${system.runs.costLastHourUsd.toFixed(4)}`,
              `Inbox：${system.events.total} 条（${system.events.pending} 条待路由）`,
              `来源：${healthy.length}/${bootstrap?.state.sources.length ?? 0} 正常`,
              `数据库：${(system.db.sizeBytes / 1024).toFixed(0)} KB`,
            ].join("\n"),
          );
          return;
        }
        case "/monitors":
          push(
            monitors.length
              ? monitors
                  .map(
                    (monitor) =>
                      `- ${monitor.name}｜${monitor.enabled ? "运行中" : "已暂停"}｜${formatVolumePolicy(monitor.volume)}｜${
                        monitor.output?.notify === "approval" ? "发送前需审批" : "自动发布"
                      }`,
                  )
                  .join("\n")
              : "目前还没有关注任务。",
          );
          return;
        case "/pause":
        case "/resume": {
          if (!argument) {
            push(`用法：${command} <关注任务名称>。可用：${monitors.map((monitor) => monitor.name).join("、") || "（没有）"}`);
            return;
          }
          const monitor = findMonitor(argument);
          if (!monitor) {
            push(`没找到「${argument}」。现有：${monitors.map((item) => item.name).join("、") || "（没有）"}`);
            return;
          }
          await updateMonitor(monitor.id, { enabled: command === "/resume" });
          await refresh();
          push(`「${monitor.name}」已${command === "/resume" ? "重新启用" : "暂停"}`);
          return;
        }
        case "/last": {
          const recent = [...(bootstrap?.state.tasks ?? [])].reverse().slice(0, 5);
          push(
            recent.length
              ? recent
                  .map((task) => {
                    const body = task.status === "done" ? task.summary ?? "" : task.cancelReason ?? task.error ?? "";
                    return `- [${STATUS_LABEL[task.status]}] ${task.title}\n  ${shortText(body, 120)}`;
                  })
                  .join("\n")
              : "还没有任何结果。",
          );
          return;
        }
        default:
          push(`未知指令 ${command}。输入 /help 查看可用指令。`);
      }
    } catch (error) {
      push(`指令执行失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const send = async (text: string) => {
    if (!text.trim() || streamingRef.current) return;
    slashOverlayRef.current = false;
    if (pendingNewChatRef.current) {
      pendingNewChatRef.current = false;
      try {
        const session = await createChatSession();
        chatSessionRef.current = session.id;
        setChatSessionId(session.id);
      } catch {
        // The server falls back to the latest session if creation fails.
      }
    }
    const userMessage: ChatMessage = { id: uid("msg"), role: "user", text, createdAt: new Date().toISOString() };
    const assistantId = uid("msg");
    setMessages((current) => [
      ...current,
      userMessage,
      { id: assistantId, role: "assistant", text: "", createdAt: new Date().toISOString(), thinking: "", tools: [] },
    ]);
    setStreaming(true);
    streamingRef.current = true;
    const updateAssistant = (updater: (message: ChatMessage) => ChatMessage) => {
      setMessages((current) =>
        current.map((message) => (message.id === assistantId ? updater(message) : message)),
      );
    };
    const stopStreaming = () => {
      setStreaming(false);
      streamingRef.current = false;
    };
    const syncActiveSession = () => {
      const activeId = chatSessionRef.current;
      if (activeId) {
        void getChatMessages(activeId)
          .then((list) => {
            if (chatSessionRef.current === activeId && !streamingRef.current && !pendingNewChatRef.current && !slashOverlayRef.current) {
              setMessages(list);
            }
          })
          .catch(() => {
            // keep streamed messages on transient failure
          });
      }
      void refresh();
    };
    try {
      await streamChat(text, {
        onSession: (id) => {
          if (id && chatSessionRef.current !== id) {
            chatSessionRef.current = id;
            setChatSessionId(id);
          }
        },
        onDelta: (delta) => {
          updateAssistant((message) => ({ ...message, text: message.text + delta }));
        },
        onThinking: (delta) => {
          updateAssistant((message) => ({ ...message, thinking: (message.thinking ?? "") + delta }));
        },
        onTool: (event) => {
          updateAssistant((message) => {
            const tools = [...(message.tools ?? [])];
            const index = tools.findIndex((tool) => tool.id === event.id);
            if (event.phase === "start") {
              const next: ChatToolTrace = {
                id: event.id,
                name: event.name,
                status: "running",
                input: event.input,
              };
              if (index >= 0) tools[index] = next;
              else tools.push(next);
            } else if (index >= 0) {
              tools[index] = {
                ...tools[index],
                status: event.isError ? "error" : "done",
                output: event.output,
                durationMs: event.durationMs,
              };
            } else {
              tools.push({
                id: event.id,
                name: event.name,
                status: event.isError ? "error" : "done",
                output: event.output,
                durationMs: event.durationMs,
              });
            }
            return { ...message, tools };
          });
        },
        onProbe: (question) => {
          // Attach the question to the turn it belongs to so the card shows up
          // immediately after the streamed text, without another round-trip.
          setMessages((current) => {
            if (current.some((message) => message.probe?.id === question.id)) return current;
            const index = current.findIndex((message) => message.id === assistantId);
            if (index >= 0) {
              const next = [...current];
              next[index] = { ...next[index], probe: question };
              return next;
            }
            return [
              ...current,
              { id: uid("msg"), role: "assistant" as const, text: "", createdAt: new Date().toISOString(), probe: question },
            ];
          });
        },
        onDone: () => {
          stopStreaming();
          syncActiveSession();
        },
        onError: (message) => {
          slashOverlayRef.current = true;
          updateAssistant((item) => ({ ...item, text: `${item.text}\n\n[错误] ${message}` }));
          stopStreaming();
          void refresh();
        },
      }, chatSessionRef.current);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      slashOverlayRef.current = true;
      updateAssistant((item) => ({ ...item, text: `${item.text}\n\n[错误] ${message}` }));
    } finally {
      stopStreaming();
    }
  };

  const openChat = async (id: string) => {
    const workbench = workbenchByChatSession.get(id);
    if (workbench) {
      setActiveWorkbenchId(workbench.id);
      setView("workbench");
      return;
    }
    pendingNewChatRef.current = false;
    slashOverlayRef.current = false;
    chatSessionRef.current = id;
    setChatSessionId(id);
    setView("chat");
    try {
      const list = await getChatMessages(id);
      if (chatSessionRef.current === id && !pendingNewChatRef.current) {
        setMessages(list);
      }
    } catch {
      // keep the current messages if the fetch fails
    }
  };

  const pinChat = async (id: string, pinned: boolean) => {
    try {
      await pinChatSession(id, pinned);
      void refresh();
    } catch {
      // next poll reconciles
    }
  };

  const newChat = () => {
    // Do not create a server session yet: an empty conversation is created on
    // the first message, so clicking "+" repeatedly cannot litter the sidebar.
    slashOverlayRef.current = false;
    chatSessionRef.current = undefined;
    setChatSessionId(undefined);
    pendingNewChatRef.current = true;
    setMessages([]);
    setView("chat");
  };

  const tasks = bootstrap?.state.tasks ?? [];
  const resultCounts = useMemo(() => {
    const counts: Record<string, number> = { all: tasks.length };
    for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1;
    return counts;
  }, [tasks]);
  const activeMonitor = bootstrap?.state.monitors.find((monitor) => monitor.id === activeMonitorId);
  const activeMonitors = bootstrap?.state.monitors.filter((monitor) => monitor.enabled).length ?? 0;
  const queueCount = tasks.filter((task) => task.status === "queued" || task.status === "running").length;
  const needsSetup = bootstrap && !bootstrap.settings.hasKey;
  const sourceErrors = bootstrap?.state.sources.filter((source) => source.lastError) ?? [];
  const pendingApprovals = bootstrap?.system?.outbox.pendingApproval ?? 0;

  if (!user) {
    return <LoginScreen onDone={handleLogin} initial={loginSeed} />;
  }

  if (loading) {
    return (
      <div className="boot-screen">
        <div className="brand-glyph large"><HeronGlyph /></div>
        <div>正在唤醒 Heron…</div>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="boot-screen">
        <div className="brand-glyph large"><HeronGlyph /></div>
        <h1>连不上本地服务</h1>
        <p>请确认 Heron 服务已启动（npm run dev），然后点「重试」。如果仍失败，检查端口是否被占用或重启服务。</p>
        <button
          className="primary-btn"
          onClick={() => {
            setError("");
            setLoading(true);
            void refresh();
          }}
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className={`brand-glyph ${activeMonitors > 0 ? "running" : ""}`}><HeronGlyph /></div>
          <div>
            <div className="brand-name">Heron</div>
            <div className="brand-sub">personal agent · v{bootstrap.server.version}</div>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className={`topbar-status-pill ${activeMonitors > 0 ? "active" : ""}`}
            onClick={() => openOps("overview")}
            title="打开运行台查看实时状态"
          >
            <span className="topbar-status-dot" aria-hidden="true" />
            <span>{activeMonitors > 0 ? `监控中 · ${activeMonitors}` : "待命"}</span>
          </button>
          <input
            className="topbar-search"
            value={searchQuery}
            onChange={(event) => {
              const value = event.target.value;
              setSearchQuery(value);
              if (value.trim()) setView("search");
            }}
            placeholder="搜索"
            aria-label="全局搜索"
          />
          <button
            type="button"
            className="topbar-cmdk"
            onClick={() => setCmdkOpen(true)}
            title="打开快捷命令面板 (Ctrl+K)"
            aria-label="快捷命令"
          >
            <span>快捷跳转</span>
            <kbd>⌘K</kbd>
          </button>
          <button
            type="button"
            className="topbar-theme-btn"
            onClick={cycleTheme}
            title="切换主题（自动 / 浅色 / 深色）"
            aria-label="切换主题"
          >
            {theme === "dark" ? "🌙 深色" : theme === "light" ? "☀️ 浅色" : "◐ 自动"}
          </button>
        </div>
      </header>

      <div className="app-body">
        <Sidebar
          view={view}
          activeMonitorId={activeMonitorId}
          activeMonitorTab={activeMonitorTab}
          resultMonitorFilter={resultMonitorFilter}
          briefingPeriod={briefingPeriod}
          monitors={bootstrap.state.monitors}
          tasks={tasks}
          schedules={bootstrap.state.schedules}
          sessions={bootstrap.state.sessions}
          chatSessions={bootstrap.state.chatSessions}
          activeChatId={view === "workbench" ? activeWorkbenchSessionId : chatSessionId}
          workbenchChats={workbenchChats}
          resultCounts={resultCounts}
          inboxCount={bootstrap.system?.events.total ?? 0}
          seen={seen}
          onSelectChat={(id) => void openChat(id)}
          onOpenWorkbenchCatalog={() => {
            setActiveWorkbenchId(undefined);
            setView("workbench");
          }}
          onNewChat={() => void newChat()}
          onPinChat={(id, pinned) => void pinChat(id, pinned)}
          onSelectResults={(status, monitorFilter) => {
            setResultStatus(status ?? "all");
            setResultMonitorFilter(monitorFilter ?? "all");
            setView("results");
          }}
          onSelectBriefing={(period) => {
            setBriefingPeriod(period);
            setView("briefing");
          }}
          onSelectSaved={() => setView("saved")}
          onOpenSavedTask={openSavedTask}
          onToggleGroup={(ids, enabled) => void toggleMonitorGroup(ids, enabled)}
          onBulkIntent={bulkAppendGroupIntent}
          onSelectMonitor={(id) => openMonitor(id, "results")}
          onSelectMonitorTab={(id, tab) => openMonitor(id, tab)}
          onSelectInbox={(id) => openInboxFor(id)}
          onNewMonitor={() => setModal("monitors")}
          onOpenPlugins={() => setView("plugins")}
          onOpenEvolution={() => setView("evolution")}
          onOpenOps={() => openOps("overview")}
          onOpenSettings={() => openSettings()}
        />

        <div className="workspace-main">
          {needsSetup && (
            <div className="banner warn">
              <span>还没配置模型 API Key。对话和处理内容都需要模型。</span>
              <div className="banner-actions">
                <button onClick={() => openSettings()}>配置 Key</button>
              </div>
            </div>
          )}
          {sourceErrors.length > 0 && (
            <div className="banner warn">
              <span>来源暂时连不上：{sourceErrors.map((source) => source.name).join("、")}，相关关注任务可能收不到新内容。</span>
              <button onClick={() => setModal("monitors")}>查看来源</button>
            </div>
          )}
          {error && <div className="banner error">{error}</div>}

      {view === "chat" && onboardingOpen && (
        <OnboardingChat
          onDone={() => {
            setOnboardingDismissed(true);
            setOnboardingOpen(false);
            void refresh();
          }}
        />
      )}
      {view === "chat" && !onboardingOpen && (
        <main className="main-single">
              <ChatPanel
                messages={messages}
                streaming={streaming}
                pendingApprovals={pendingApprovals}
                contextStats={{
                  monitors: bootstrap.state.monitors.length,
                  sources: bootstrap.state.sources.length,
                }}
                mentions={[
                  ...bootstrap.state.chatSessions.map((session) => ({ kind: "会话", label: session.title })),
                  ...bootstrap.state.monitors.map((monitor) => ({ kind: "任务", label: monitor.name })),
                  ...bootstrap.state.sources.map((source) => ({ kind: "来源", label: source.name })),
                ]}
                suggestion={nextTurnSuggestion(messages, bootstrap.state.monitors.length)}
                sessionId={chatSessionId}
                createdMonitors={
                  chatSessionId
                    ? bootstrap.state.monitors.filter((monitor) => monitor.originChatSessionId === chatSessionId)
                    : []
                }
                createdStandaloneTasks={
                  chatSessionId
                    ? tasks.filter((task) => !task.monitorId && task.originChatSessionId === chatSessionId)
                    : []
                }
                createdSchedules={
                  chatSessionId
                    ? bootstrap.state.schedules.filter((schedule) => schedule.originChatSessionId === chatSessionId)
                    : []
                }
                onOpenMonitor={(id, tab) => openMonitor(id, tab ?? "results")}
                onOpenStandalone={() => {
                  setResultStatus("all");
                  setResultMonitorFilter("__standalone__");
                  setView("results");
                }}
                probeEnabled={bootstrap.settings.profileProbe?.enabled !== false}
                probeOutcomes={probeOutcomes}
                onProbeResolved={markProbeResolved}
                home={{
                  user: user ?? "local",
                  workspace: bootstrap.system?.db.path ?? "",
                  providerLabel: bootstrap.settings.providerLabel,
                  model: bootstrap.settings.model,
                  runningTasks: tasks.filter((task) => task.status === "running").length,
                  activeMonitors: bootstrap.state.monitors.filter((monitor) => monitor.enabled).length,
                  sources: bootstrap.state.sources.length,
                  recent: [...tasks]
                    .filter((task) => task.status === "done" || task.status === "cancelled")
                    .sort((left, right) => (right.finishedAt ?? right.createdAt).localeCompare(left.finishedAt ?? left.createdAt))
                    .slice(0, 3)
                    .map((task) => ({
                      id: task.id,
                      title: task.title,
                      status: task.status,
                      monitor: bootstrap.state.monitors.find((monitor) => monitor.id === task.monitorId)?.name,
                      at: task.finishedAt ?? task.createdAt,
                    })),
                  onOpenResults: () => {
                    setResultStatus("all");
                    setView("results");
                  },
                }}
                onSend={send}
                onSlash={(command) => void runSlash(command)}
                onApproveAll={() => handleBatchOutbox(true)}
                onRejectAll={() => handleBatchOutbox(false)}
                onOpenApprovals={() => openOps("approvals")}
              />
            </main>
          )}

          {view === "monitor" &&
            (activeMonitor ? (
              <MonitorWorkspace
                key={activeMonitor.id}
                monitor={activeMonitor}
                tasks={tasks}
                sessions={bootstrap.state.sessions}
                monitors={bootstrap.state.monitors}
                sources={bootstrap.state.sources}
                chatSessions={bootstrap.state.chatSessions}
                schedules={bootstrap.state.schedules}
                initialTab={activeMonitorTab}
                highlightEventId={inboxHighlightEventId}
                seenAt={openBaseline[activeMonitor.id] === "" ? undefined : openBaseline[activeMonitor.id]}
                discussed={discussed}
                discussedSessions={discussedSessions}
                chatNotes={chatNotes}
                onTabChange={setActiveMonitorTab}
                onOpenChat={(id) => void openChat(id)}
                onOpenMonitor={(id, tab) => openMonitor(id, tab ?? "results")}
                onDiscuss={discussTask}
                onToggle={async () => {
                  await updateMonitor(activeMonitor.id, { enabled: !activeMonitor.enabled });
                  void refresh();
                }}
                onOpenSettings={() => setModal("monitors")}
                onChanged={refresh}
              />
            ) : (
              <div className="workspace-view">
                <p className="view-muted">这个关注任务已经不在了，换一个看看。</p>
              </div>
            ))}

          {view === "inbox" && (
            <InboxWorkspace
              monitors={bootstrap.state.monitors}
              sources={bootstrap.state.sources}
              initialEventId={inboxHighlightEventId}
              onOpenMonitor={(id, tab) => openMonitor(id, tab ?? "results")}
              onChanged={refresh}
            />
          )}

          {view === "results" && (
            <ResultsWorkspace
              tasks={tasks}
              sessions={bootstrap.state.sessions}
              monitors={bootstrap.state.monitors}
              schedules={bootstrap.state.schedules}
              chatSessions={bootstrap.state.chatSessions}
              status={resultStatus}
              initialMonitorFilter={resultMonitorFilter}
              onStatusChange={setResultStatus}
              discussed={discussed}
              discussedSessions={discussedSessions}
              chatNotes={chatNotes}
              onOpenMonitor={(id, tab) => openMonitor(id, tab ?? "results")}
              onOpenChat={(id) => void openChat(id)}
              onOpenInbox={openInboxFor}
              onChanged={refresh}
              onDiscuss={discussTask}
            />
          )}

          {view === "briefing" && (
            <BriefingWorkspace
              period={briefingPeriod}
              onPeriodChange={setBriefingPeriod}
              monitors={bootstrap.state.monitors}
              chatSessions={bootstrap.state.chatSessions}
              schedules={bootstrap.state.schedules}
              tasks={tasks}
              discussed={discussed}
              discussedSessions={discussedSessions}
              onOpenMonitor={(id, tab) => openMonitor(id, tab ?? "results")}
              onOpenChat={(id) => void openChat(id)}
              onOpenInbox={openInboxFor}
              onDiscuss={discussTask}
            />
          )}

          {view === "saved" && (
            <SavedWorkspace
              tasks={tasks}
              monitors={bootstrap.state.monitors}
              chatSessions={bootstrap.state.chatSessions}
              schedules={bootstrap.state.schedules}
              discussed={discussed}
              discussedSessions={discussedSessions}
              chatNotes={chatNotes}
              onOpenMonitor={(id, tab) => openMonitor(id, tab ?? "results")}
              onOpenChat={(id) => void openChat(id)}
              onOpenInbox={openInboxFor}
              onChanged={refresh}
              onDiscuss={discussTask}
            />
          )}

          {view === "plugins" && <PluginsView refresh={refresh} />}

          {view === "workbench" && (
            <Suspense fallback={<div className="wb-view-loading">正在打开工作台…</div>}>
              <WorkbenchWorkspace
                activeWorkbenchId={activeWorkbenchId}
                onOpenWorkbench={(id) => setActiveWorkbenchId(id)}
                onOpenCatalog={() => setActiveWorkbenchId(undefined)}
                onWorkbenchesChanged={() => {
                  void refreshWorkbenches();
                  void refresh();
                }}
              />
            </Suspense>
          )}

          {view === "evolution" && <EvolutionView onOpenPlugins={() => setView("plugins")} />}

          {view === "ops" && (
            <OpsModal
              embedded
              bootstrap={bootstrap}
              initialTab={opsInitialTab}
              onClose={() => setView("chat")}
              refresh={refresh}
            />
          )}

          {view === "settings" && (
            <SettingsModal
              embedded
              bootstrap={bootstrap}
              username={user}
              focus={settingsFocus}
              onClose={() => {
                setSettingsFocus(undefined);
                setView("chat");
              }}
              onLogout={() => void handleLogout()}
              onSwitchAccount={() => void handleSwitchAccount()}
              refresh={refresh}
            />
          )}

          {view === "search" && (
            <SearchWorkspace
              results={searchResults ?? { query: "", tasks: [], events: [], messages: [] }}
              monitors={bootstrap.state.monitors}
              chatSessions={bootstrap.state.chatSessions}
              schedules={bootstrap.state.schedules}
              loading={searchLoading}
              onOpenMonitor={(id, tab) => openMonitor(id, tab ?? "results")}
              onOpenInbox={openInboxFor}
              onOpenChat={(id) => void openChat(id)}
              onOpenResults={(status, monitorFilter) => {
                setResultStatus(status ?? "all");
                setResultMonitorFilter(monitorFilter ?? "all");
                setView("results");
              }}
            />
          )}

          <footer className="statusbar">
            <div className={`status-left ${activeMonitors > 0 ? "online" : ""}`}>
              <span className="status-orb" />
              {activeMonitors > 0 ? `${activeMonitors} 个关注任务运行中` : "没有运行中的关注任务"}
            </div>
            <div className="status-mid">
              {queueCount ? `${queueCount} 条处理中` : "空闲"}
              <span className="dot-sep">·</span>
              {pendingApprovals > 0 ? `${pendingApprovals} 条待审批` : "无待审批"}
              <span className="dot-sep">·</span>
              ${(bootstrap.system?.runs.costLastHourUsd ?? 0).toFixed(3)} / 小时
            </div>
            <div className="status-right">
              {bootstrap.state.monitors.length} 个关注任务 · {bootstrap.settings.hasKey ? "正式" : "未配置 Key"}
            </div>
          </footer>
        </div>
      </div>

      {toast && (
        <div className={`toast ${toast.error ? "toast-error" : ""}`} role="status" aria-live="polite">
          <div className="toast-copy">
            <div className="toast-title">{toast.title}</div>
            <div className="toast-body">{toast.body}</div>
          </div>
          <button className="icon-btn" onClick={() => setToast(null)} aria-label="关闭提示">
            <Icon name="close" />
          </button>
        </div>
      )}

      {modal === "monitors" && (
        <MonitorsModal
          bootstrap={bootstrap}
          onClose={() => setModal(null)}
          refresh={refresh}
          onOpenFeishu={() => {
            setModal(null);
            openSettings("feishu");
          }}
          onOpenChat={() => {
            setModal(null);
            setView("chat");
          }}
        />
      )}
      {modal === "settings" && (
        <SettingsModal
          bootstrap={bootstrap}
          username={user}
          focus={settingsFocus}
          onClose={() => {
            setSettingsFocus(undefined);
            setModal(null);
          }}
          onLogout={() => void handleLogout()}
          onSwitchAccount={() => void handleSwitchAccount()}
          refresh={refresh}
        />
      )}
      {modal === "ops" && (
        <OpsModal bootstrap={bootstrap} onClose={() => setModal(null)} refresh={refresh} />
      )}
      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        items={
          [
            { id: "nav-chat", group: "导航", label: "回到对话编排器", hint: "实时问答与任务派发", keywords: "chat 对话", action: () => setView("chat") },
            { id: "nav-workbench", group: "导航", label: "打开工作台目录", hint: "34 个专业场景，每个工作台一段专属对话", keywords: "workbench 工作台 文档 表格 PPT 画布 产物", action: () => { setActiveWorkbenchId(undefined); setView("workbench"); } },
            { id: "act-new-chat", group: "操作", label: "新建对话", hint: "开启一段全新会话", keywords: "new chat", action: () => void newChat() },
            { id: "nav-daily", group: "简报", label: "打开日报（每日摘要）", hint: "按天查看结果汇总与导出", keywords: "digest daily 日报 摘要", action: () => { setBriefingPeriod("day"); setView("briefing"); } },
            { id: "nav-weekly", group: "简报", label: "打开周报（每周汇总）", hint: "查看本周趋势、分布与收藏精选", keywords: "weekly 周报 汇总 趋势", action: () => { setBriefingPeriod("week"); setView("briefing"); } },
            { id: "nav-saved", group: "导航", label: "收藏夹", hint: "查看已收藏的高价值结果", keywords: "saved bookmarks", action: () => setView("saved") },
            { id: "nav-plugins", group: "Agent 能力", label: "插件中心（46 个内置插件）", hint: "热插拔信息源与工具授权", keywords: "plugin 插件 amap imap todoist", action: () => setView("plugins") },
            { id: "nav-evolution", group: "Agent 能力", label: "自进化（RSI）", hint: "查看与合入实验提案", keywords: "evolution rsi", action: () => setView("evolution") },
            { id: "nav-ops", group: "系统", label: "运行台（Ops）", hint: "队列、定时器、审计与指标", keywords: "ops metrics", action: () => openOps("overview") },
            { id: "nav-settings", group: "系统", label: "设置与记忆画像", hint: "API Key、USER.md 与偏好", keywords: "settings memory", action: () => openSettings() },
            { id: "nav-inbox", group: "任务", label: "全部收件箱", hint: "查看所有来源捕获的原始事件", keywords: "inbox events", action: () => setView("inbox") },
            { id: "nav-results", group: "任务", label: "全部结果", hint: "查看已完成的 Worker 交付报告", keywords: "results tasks", action: () => { setResultMonitorFilter("all"); setView("results"); } },
            { id: "act-theme", group: "外观", label: "切换浅色 / 深色 / 自动主题", hint: `当前：${theme}`, keywords: "theme dark light 主题", action: cycleTheme },
            ...workbenches.map((workbench) => ({
              id: `wb-${workbench.id}`,
              group: "工作台",
              label: workbench.name,
              hint: `${workbench.scenarioName} · 专属对话`,
              keywords: `workbench 工作台 ${workbench.scenarioName} ${workbench.name}`,
              action: () => {
                setActiveWorkbenchId(workbench.id);
                setView("workbench");
              },
            })),
            ...bootstrap.state.monitors.map((m) => ({
              id: `mon-${m.id}`,
              group: "关注任务",
              label: m.name,
              hint: m.enabled ? "运行中" : "已暂停",
              keywords: m.intent,
              action: () => openMonitor(m.id),
            })),
          ] satisfies CommandItem[]
        }
      />
    </div>
  );
}

export default App;
