import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  approveAllOutboxMessages,
  createChatSession,
  deleteChatSession,
  deleteUser,
  ensureAutomationChat,
  forkChatSession,
  getAuthProfiles,
  getBookmarks,
  getBootstrap,
  getChatMessages,
  getPersonalEvolution,
  getSystem,
  pinChatSession,
  recordChatSlashTurn,
  registerUser,
  rejectAllOutboxMessages,
  renameChatSession,
  searchAll,
  setChatMessageBookmark,
  setCurrentUser,
  streamChat,
  switchAuthProfile,
  updateAutomation,
  updateChatSessionApiConnection,
  updateChatSessionWorkspace,
} from "./api";
import { AutomationCreatorModal } from "./AutomationCreatorModal";
import { AutomationWorkspace, type AutomationTab } from "./AutomationWorkspace";
import { BriefingWorkspace } from "./BriefingWorkspace";
import { ChatPanel, nextTurnSuggestion, SLASH_COMMANDS, type BoundAutomation } from "./ChatPanel";
import { CommandPalette, type CommandItem } from "./CommandPalette";
import { EvolutionView } from "./EvolutionView";
import { HeronGlyph } from "./HeronGlyph";
import { InboxWorkspace } from "./InboxWorkspace";
import { formatVolumePolicy } from "./monitor-config";
import { NotificationBell } from "./NotificationBell";
import { OpsModal } from "./OpsModal";
import { notifyPetChatSentiment } from "./pet-chat-signals";
import { PluginsView } from "./PluginsView";
import { SettingsModal } from "./SettingsModal";
import { SetupWizard } from "./SetupWizard";
import { statusWord } from "./shared/format";
import { useEventStream } from "./shared/useEventStream";
import { useHashRoute, type AppView } from "./shared/useHashRoute";
import { Sidebar, type BriefingPeriod, type MonitorSubTab, type OfficeRailApp, type WorkspaceView } from "./Sidebar";
import type { OfficeAppId } from "./apps/office/types";
import { TaskDetailDrawer } from "./TaskDetailDrawer";
import { TasksWorkspace, type TasksHubTab } from "./TasksWorkspace";
import { buildChatNotes, discussedTaskIds, discussedTaskSessions, shouldSyncBootstrapChat } from "./thread-model";
import { LifeWorkspace } from "./LifeWorkspace";
import { AboutModal } from "./AboutModal";
import { TitleBar } from "./TitleBar";
import { UpdateModal } from "./UpdateModal";
import { UPDATE_AVAILABLE_EVENT, UpdateReminder } from "./UpdateReminder";
import type {
  Bootstrap,
  ChatEntityRef,
  ChatMessage,
  ChatToolTrace,
  CustomSkill,
  ProfileProbeAction,
  ProfileProbeQuestion,
  SearchResults,
  Task,
  TaskStatus,
  UserProfileSummary,
} from "./types";
import { listWorkbenches } from "./workbench-api";
import type { WorkbenchSummary } from "./workbench-types";
import { ResultsWorkspace, SavedWorkspace, SearchWorkspace, officeSearchTarget } from "./WorkspaceViews";
import { UsersView } from "./UsersView";

const WorkbenchWorkspace = lazy(() =>
  import("./WorkbenchWorkspace").then((module) => ({ default: module.WorkbenchWorkspace })),
);

const OfficeWorkspace = lazy(() =>
  import("./apps/office/OfficeWorkspace").then((module) => ({ default: module.OfficeWorkspace })),
);

function uid(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

const PROBE_OUTCOMES_KEY = "alwayson:probe:outcomes";
const WIZARD_DISMISSED_KEY = "heron:setup_dismissed";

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

export function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [user, setUser] = useState<string | null>(null);
  useEffect(() => {
    void window.heronDesktop?.skydive?.({action:"bind",user}).catch(()=>{});
    return () => { void window.heronDesktop?.skydive?.({action:"bind",user:null}).catch(()=>{}); };
  }, [user]);
  const [needsRegistration, setNeedsRegistration] = useState(false);
  const [creatingNewUser, setCreatingNewUser] = useState(false);
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [userDir, setUserDir] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<UserProfileSummary[]>([]);
  const [authDefaultWorkspace, setAuthDefaultWorkspace] = useState("");
  const [customSkills, setCustomSkills] = useState<CustomSkill[]>([]);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [probeOutcomes, setProbeOutcomes] = useState<Record<string, ProfileProbeAction>>(loadProbeOutcomes);
  const [chatSessionId, setChatSessionId] = useState<string | undefined>(undefined);
  const chatSessionRef = useRef<string | undefined>(undefined);
  // Until the user picks a conversation, the main area is the blank "新会话" page
  // — never an auto-restored old thread.
  const pendingNewChatRef = useRef(true);
  const slashOverlayRef = useRef(false);
  const [streaming, setStreaming] = useState(false);
  const streamingRef = useRef(false);
  const sendVersion = useRef(0);

  // Per-session workspace & API connection state
  const [pendingWorkspaceDir, setPendingWorkspaceDir] = useState("");
  const [pendingApiConnectionId, setPendingApiConnectionId] = useState<string | undefined>(undefined);
  const [pendingAutomationId, setPendingAutomationId] = useState<string | undefined>(undefined);
  const [pendingAutomationLabel, setPendingAutomationLabel] = useState<string | undefined>(undefined);
  const [chatExternalDraft, setChatExternalDraft] = useState<{ text: string; nonce: number } | undefined>(undefined);

  // Views & overlays
  const [view, setView] = useState<WorkspaceView>("chat");
  // The frameless title bar owns the rail fold; keep it across restarts so the
  // workspace comes back exactly as wide as the user left it.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("heron:sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [updateOpen, setUpdateOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [officeApp, setOfficeApp] = useState<OfficeAppId>("docs");
  const [officeItemId, setOfficeItemId] = useState<string | undefined>(undefined);
  const [tasksHubTab, setTasksHubTab] = useState<TasksHubTab>("list");
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);
  const [wizardDismissed, setWizardDismissed] = useState<boolean>(
    () => localStorage.getItem(WIZARD_DISMISSED_KEY) === "1",
  );
  const [wizardOpen, setWizardOpen] = useState(false);
  /** Which step a newly opened wizard should land on (never re-shows step 1 by accident). */
  const [wizardStartStep, setWizardStartStep] = useState<1 | 2 | 3>(1);
  const wizardAutoOpenedRef = useRef(false);
  const [savedTotalCount, setSavedTotalCount] = useState(0);

  const [workbenches, setWorkbenches] = useState<WorkbenchSummary[]>([]);
  const [activeWorkbenchId, setActiveWorkbenchId] = useState<string | undefined>(undefined);
  const [activeAutomationId, setActiveAutomationId] = useState<string | undefined>(undefined);
  const [activeAutomationTab, setActiveAutomationTab] = useState<AutomationTab>("results");
  const [opsInitialTab, setOpsInitialTab] = useState<"overview" | "approvals">("overview");
  const [resultStatus, setResultStatus] = useState<TaskStatus | "all">("all");
  const [resultMonitorFilter, setResultMonitorFilter] = useState<string>("all");
  const [briefingPeriod, setBriefingPeriod] = useState<BriefingPeriod>("day");
  const [inboxHighlightEventId, setInboxHighlightEventId] = useState<string | undefined>(undefined);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ title: string; body: string; error: boolean } | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const sseRefreshTimerRef = useRef<number | undefined>(undefined);

  const [seen, setSeen] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem("alwayson:seen") ?? "{}") as Record<string, string>;
    } catch {
      return {};
    }
  });

  const [theme, setTheme] = useState<"system" | "light" | "dark">(() => {
    try {
      const saved = localStorage.getItem("heron:theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      // ignore
    }
    return "system";
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") {
      root.removeAttribute("data-theme");
      localStorage.removeItem("heron:theme");
    } else {
      root.dataset.theme = theme;
      localStorage.setItem("heron:theme", theme);
    }
  }, [theme]);

  // The desktop shell owns the companion-pet window; mirror its visibility here
  // so user settings can offer the same show/hide control the title bar used to.
  const [petVisible, setPetVisible] = useState<boolean>(false);
  useEffect(() => {
    let active = true;
    void Promise.resolve(window.heronDesktop?.getPetVisible?.())
      .then((visible) => {
        if (active && typeof visible === "boolean") setPetVisible(visible);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const togglePetWindow = useCallback((visible: boolean) => {
    setPetVisible(visible);
    void window.heronDesktop?.togglePetWindow?.(visible).catch(() => setPetVisible((current) => !current));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("heron:sidebar-collapsed", sidebarCollapsed ? "1" : "0");
    } catch {
      // localStorage can be unavailable (private mode / quota); layout still works this session.
    }
  }, [sidebarCollapsed]);

  // The Heron title-bar menu opens the release centre; other surfaces (for
  // example future settings shortcuts) can reuse the same DOM event.
  useEffect(() => {
    const openUpdates = () => setUpdateOpen(true);
    window.addEventListener("heron:check-updates", openUpdates);
    return () => window.removeEventListener("heron:check-updates", openUpdates);
  }, []);

  const showToast = useCallback((title: string, body: string, isError = false) => {
    setToast({ title, body, error: isError });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  // 1. Boot: open the user that was active when Heron last closed (`primary`),
  //    or enter the registration wizard if the workspace has no users yet.
  useEffect(() => {
    let cancelled = false;
    // Keep the identity already persisted in localStorage while we resolve the
    // primary profile: clearing it here made a deep-linked chat issue its first
    // /messages request as the anonymous instance (spurious 404s on boot).
    void getAuthProfiles()
      .then((res) => {
        if (cancelled) return;
        setProfiles(res.profiles);
        setWorkspaceRoot(res.workspaceRoot);
        setUserDir(res.userDir);
        setAuthDefaultWorkspace(res.defaultWorkspace);
        if (res.needsRegistration || !res.primary) {
          setNeedsRegistration(true);
          setCurrentUser(null);
          setUser(null);
          setLoading(false);
          return;
        }
        setNeedsRegistration(false);
        setCurrentUser(res.primary);
        setUser(res.primary);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshWorkbenches = useCallback(async () => {
    try {
      setWorkbenches(await listWorkbenches());
    } catch {
      // ignore
    }
  }, []);

  const refreshSkills = useCallback(async () => {
    try {
      const snap = await getPersonalEvolution();
      setCustomSkills(snap.skills);
    } catch {
      // ignore
    }
  }, []);

  const refresh = useCallback(async () => {
    const version = sendVersion.current;
    try {
      const next = await getBootstrap();
      setBootstrap(next);
      const bootstrapSessionId =
        next.state.chat[next.state.chat.length - 1]?.sessionId ?? next.state.chatSessions[0]?.id;
      if (
        version === sendVersion.current && shouldSyncBootstrapChat({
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshBookmarksCount = useCallback(async () => {
    try {
      const res = await getBookmarks();
      const msgTaskIds = new Set(res.messages.map((m) => m.taskCard?.taskId).filter(Boolean));
      const standalone = res.tasks.filter((t) => !msgTaskIds.has(t.id)).length;
      setSavedTotalCount(res.messages.length + standalone);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    void refresh();
    void refreshWorkbenches();
    void refreshSkills();
    void refreshBookmarksCount();
    // Calm 30s fallback heartbeat (real-time updates arrive via SSE below)
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(timer);
  }, [user, refresh, refreshWorkbenches, refreshSkills, refreshBookmarksCount]);

  // Latch the 4-step SetupWizard open once when model is not yet configured so saving Step 2 never unmounts Step 3/4
  useEffect(() => {
    if (!bootstrap || wizardAutoOpenedRef.current) return;
    const ready = Boolean(bootstrap.settings.hasKey);
    if (!ready && !wizardDismissed) {
      wizardAutoOpenedRef.current = true;
      // The user space already exists here — only the model is missing, so skip
      // the "认识 Heron / 创建用户" steps and land directly on "连接模型".
      setWizardStartStep(3);
      setWizardOpen(true);
    }
  }, [bootstrap, wizardDismissed]);

  // 2. Real-time Control-Plane SSE Stream
  useEventStream({
    enabled: Boolean(user),
    user,
    onEvent: (event) => {
      if (event.type === "ping") return;
      if (
        event.type === "chat" &&
        event.id &&
        event.id === chatSessionRef.current &&
        !streamingRef.current && !slashOverlayRef.current
      ) {
        const version = sendVersion.current;
        void getChatMessages(event.id)
          .then((list) => {
            if (version === sendVersion.current && event.id === chatSessionRef.current &&
                !streamingRef.current && !slashOverlayRef.current && !pendingNewChatRef.current) {
              setMessages(list);
            }
          })
          .catch(() => undefined);
      }
      if (event.type === "notification" && event.title) {
        // Release notices get the dedicated update reminder card instead.
        if (!/^Heron v?\d+\.\d+\.\d+\S* 已发布$/.test(event.title)) {
          const bodyText = event.body ?? "收到一条新的主动投递结果";
          showToast(event.title, bodyText, false);
          void window.heronDesktop?.notify?.(event.title, bodyText);
        }
      }
      if (event.type === "system_updated" && event.data?.kind === "update_available") {
        window.dispatchEvent(new CustomEvent(UPDATE_AVAILABLE_EVENT));
      }
      if (sseRefreshTimerRef.current) window.clearTimeout(sseRefreshTimerRef.current);
      sseRefreshTimerRef.current = window.setTimeout(() => {
        void refresh();
        if (event.type === "evolution") void refreshSkills();
      }, 250);
    },
  });

  // 3. Cmd+K / Ctrl+K shortcut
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

  // 4. Global search debounce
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

  const defaultWorkspace = bootstrap?.settings.defaultWorkspace || authDefaultWorkspace || "";

  const activeSessionObj = useMemo(
    () => bootstrap?.state.chatSessions.find((s) => s.id === chatSessionId),
    [bootstrap?.state.chatSessions, chatSessionId],
  );

  const composerModelChoices = useMemo(() => {
    const conns = bootstrap?.settings.apiConnections ?? [];
    const providers = bootstrap?.settings.providers ?? [];
    const configured = conns.filter((c) => c.hasKey);
    const providerCounts = new Map<string, number>();
    for (const conn of configured) {
      providerCounts.set(conn.provider, (providerCounts.get(conn.provider) ?? 0) + 1);
    }
    const choices: typeof conns = [];
    for (const conn of configured) {
      const pInfo = providers.find((p) => p.id === conn.provider);
      const models = pInfo?.models?.length ? pInfo.models : [conn.model];
      const hasMultipleSameProvider = (providerCounts.get(conn.provider) ?? 0) > 1;
      const providerPrefix =
        hasMultipleSameProvider && conn.maskedKey
          ? `${conn.providerLabel} (${conn.maskedKey})`
          : conn.providerLabel;
      for (const modelId of models) {
        choices.push({
          id: `${conn.id}::${modelId}`,
          name: `${providerPrefix} · ${modelId}`,
          provider: conn.provider,
          providerLabel: conn.providerLabel,
          model: modelId,
          hasKey: true,
          maskedKey: conn.maskedKey,
          active:
            conn.id === bootstrap?.settings.activeConnectionId &&
            modelId === bootstrap?.settings.model,
        });
      }
    }
    return choices;
  }, [
    bootstrap?.settings.apiConnections,
    bootstrap?.settings.providers,
    bootstrap?.settings.activeConnectionId,
    bootstrap?.settings.model,
  ]);

  const activeSessionConnectionId = useMemo(() => {
    const resolveSpec = (rawId?: string, rawModel?: string) => {
      if (!rawId) return undefined;
      if (composerModelChoices.some((c) => c.id === rawId)) return rawId;
      if (rawModel) {
        const withModel = `${rawId}::${rawModel}`;
        if (composerModelChoices.some((c) => c.id === withModel)) return withModel;
      }
      const firstForConn = composerModelChoices.find((c) => c.id.startsWith(`${rawId}::`));
      return firstForConn?.id;
    };
    const defaultOrchestrator =
      resolveSpec(bootstrap?.settings.activeConnectionId, bootstrap?.settings.model) ??
      composerModelChoices[0]?.id ??
      "";
    if (!chatSessionId) {
      return resolveSpec(pendingApiConnectionId) ?? defaultOrchestrator;
    }
    const fromSession = resolveSpec(activeSessionObj?.apiConnectionId);
    if (fromSession) return fromSession;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const ctx = messages[i]?.context;
      const fromNode = resolveSpec(ctx?.apiConnectionId, ctx?.model);
      if (fromNode) return fromNode;
    }
    return defaultOrchestrator;
  }, [
    composerModelChoices,
    bootstrap?.settings.activeConnectionId,
    bootstrap?.settings.model,
    chatSessionId,
    pendingApiConnectionId,
    activeSessionObj?.apiConnectionId,
    messages,
  ]);

  const activeSessionConnection = useMemo(
    () => composerModelChoices.find((c) => c.id === activeSessionConnectionId),
    [composerModelChoices, activeSessionConnectionId],
  );

  const activeWorkspaceDir =
    (chatSessionId ? activeSessionObj?.workspaceDir : pendingWorkspaceDir) ||
    pendingWorkspaceDir ||
    defaultWorkspace;

  /**
   * The monitor/schedule this conversation belongs to. Used for a permanent
   * "返回任务" strip so a task conversation is never a one-way door.
   */
  const boundAutomation = useMemo<BoundAutomation | undefined>(() => {
    const autoId = chatSessionId ? activeSessionObj?.automationId : pendingAutomationId;
    if (!autoId) return undefined;
    const monitor = bootstrap?.state.monitors.find((m) => m.id === autoId);
    if (monitor) {
      return { id: monitor.id, kind: "monitor", name: monitor.name, enabled: monitor.enabled };
    }
    const schedule = bootstrap?.state.schedules.find((s) => s.id === autoId);
    if (schedule) {
      return {
        id: schedule.id,
        kind: "schedule",
        name: schedule.name || schedule.instruction.slice(0, 24),
        enabled: schedule.enabled,
      };
    }
    return undefined;
  }, [
    chatSessionId,
    activeSessionObj?.automationId,
    pendingAutomationId,
    bootstrap?.state.monitors,
    bootstrap?.state.schedules,
  ]);

  const handleWorkspaceChange = async (nextDir: string) => {
    setPendingWorkspaceDir(nextDir);
    if (chatSessionRef.current) {
      await updateChatSessionWorkspace(chatSessionRef.current, nextDir);
      await refresh();
    }
  };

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

  const openChat = useCallback(
    async (id: string) => {
      const workbench = workbenchByChatSession.get(id);
      if (workbench) {
        setActiveWorkbenchId(workbench.id);
        setView("workbench");
        return;
      }
      pendingNewChatRef.current = false;
      slashOverlayRef.current = false;
      setPendingAutomationId(undefined);
      setPendingAutomationLabel(undefined);
      setPendingApiConnectionId(undefined);
      chatSessionRef.current = id;
      setChatSessionId(id);
      setView("chat");
      if (!bootstrap?.state.chatSessions.some((s) => s.id === id)) {
        void refresh();
      }
      try {
        const version = sendVersion.current;
        const list = await getChatMessages(id);
        if (version === sendVersion.current && chatSessionRef.current === id && !pendingNewChatRef.current) {
          setMessages(list);
        }
      } catch {
        // keep current messages on transient failure
      }
    },
    [workbenchByChatSession, bootstrap?.state.chatSessions, refresh],
  );

  const newChat = useCallback(
    (opts?: { workspaceDir?: string; automationId?: string; automationName?: string }) => {
      slashOverlayRef.current = false;
      chatSessionRef.current = undefined;
      setChatSessionId(undefined);
      pendingNewChatRef.current = true;
      setPendingWorkspaceDir(opts?.workspaceDir || defaultWorkspace);
      setPendingApiConnectionId(undefined);
      setPendingAutomationId(opts?.automationId);
      setPendingAutomationLabel(opts?.automationName ? `继承自任务 · ${opts.automationName}` : undefined);
      setMessages([]);
      setView("chat");
    },
    [defaultWorkspace],
  );

  const markMonitorSeen = (id: string) => {
    setSeen((current) => {
      const next = { ...current, [id]: new Date().toISOString() };
      localStorage.setItem("alwayson:seen", JSON.stringify(next));
      return next;
    });
  };

  const openTasksHub = useCallback((tab: TasksHubTab = "list") => {
    setTasksHubTab(tab);
    setView("tasks");
  }, []);

  const openAutomationChat = useCallback(
    async (automationId: string) => {
      try {
        const session = await ensureAutomationChat(automationId);
        await refresh();
        await openChat(session.id);
      } catch (err) {
        showToast("打开任务关联对话失败", err instanceof Error ? err.message : String(err), true);
      }
    },
    [openChat, refresh, showToast],
  );

  const handleToggleMessageBookmark = useCallback(
    async (message: ChatMessage) => {
      const nextValue = !message.bookmarked;
      setMessages((prev) =>
        prev.map((item) =>
          item.id === message.id
            ? { ...item, bookmarked: nextValue, bookmarkedAt: nextValue ? new Date().toISOString() : undefined }
            : item,
        ),
      );
      try {
        await setChatMessageBookmark(message.id, nextValue);
        await refreshBookmarksCount();
        showToast(nextValue ? "已加入收藏" : "已取消收藏", nextValue ? "可在左侧「★ 收藏」随时查看" : "已从收藏夹移除", false);
      } catch (err) {
        setMessages((prev) =>
          prev.map((item) => (item.id === message.id ? { ...item, bookmarked: message.bookmarked } : item)),
        );
        showToast("收藏操作失败", err instanceof Error ? err.message : String(err), true);
      }
    },
    [refreshBookmarksCount, showToast],
  );

  /** Branch the open conversation at an arbitrary message and open the copy. */
  const handleForkMessage = useCallback(
    async (message: ChatMessage) => {
      const sourceSessionId = chatSessionRef.current;
      if (!sourceSessionId) {
        showToast("暂时无法创建分支", "当前还没有已保存的会话", true);
        return;
      }
      try {
        const result = await forkChatSession(sourceSessionId, message.id);
        await refresh();
        await openChat(result.session.id);
        showToast(
          "已从这条消息创建分支",
          `新会话「${result.session.title}」已打开，原对话内容保持不变`,
          false,
        );
      } catch (err) {
        showToast("创建分支失败", err instanceof Error ? err.message : String(err), true);
      }
    },
    [openChat, refresh, showToast],
  );

  /**
   * Bind an API connection to the current session/next node only (never mutates
   * global settings or any other conversation).
   */
  const handleSwitchConnection = useCallback(
    async (id: string) => {
      const connection = composerModelChoices.find((item) => item.id === id);
      try {
        const currentSessionId = chatSessionRef.current;
        if (currentSessionId && !pendingNewChatRef.current) {
          await updateChatSessionApiConnection(currentSessionId, id);
          await refresh();
        } else {
          setPendingApiConnectionId(id);
        }
        showToast(
          "已切换本会话模型",
          `当前会话后续消息将使用「${connection?.name ?? "所选模型"}」`,
          false,
        );
      } catch (err) {
        showToast("切换模型失败", err instanceof Error ? err.message : String(err), true);
      }
    },
    [composerModelChoices, refresh, showToast],
  );

  const openAutomation = (id: string, tab: AutomationTab = "settings", eventId?: string) => {
    setActiveAutomationId(id);
    setActiveAutomationTab(tab);
    setInboxHighlightEventId(eventId);
    markMonitorSeen(id);
    setView("automation");
  };

  const openInboxFor = (monitorId?: string, eventId?: string) => {
    if (monitorId) {
      openAutomation(monitorId, "inbox", eventId);
      return;
    }
    setInboxHighlightEventId(eventId);
    setView("inbox");
  };

  const openOps = (tab: "overview" | "approvals" = "overview") => {
    setOpsInitialTab(tab);
    setView("ops");
  };

  // Close the right-hand task result drawer automatically whenever the user
  // switches views (e.g. entering user settings) or navigates to another task/chat.
  useEffect(() => {
    setDrawerTaskId(null);
  }, [view, activeAutomationId, chatSessionId, activeWorkbenchId, briefingPeriod, officeApp]);

  // 5. Bidirectional URL Hash Routing
  useHashRoute(
    {
      view: (view === "monitor" ? "automation" : view) as AppView,
      chatSessionId,
      activeAutomationId,
      activeWorkbenchId,
      briefingPeriod,
      officeApp,
      officeItemId,
    },
    (route) => {
      setView(route.view);
      if (route.view === "chat" && route.chatSessionId && route.chatSessionId !== chatSessionRef.current) {
        void openChat(route.chatSessionId);
      } else if (route.view === "automation" && route.activeAutomationId) {
        setActiveAutomationId(route.activeAutomationId);
      } else if (route.view === "workbench") {
        setActiveWorkbenchId(route.activeWorkbenchId);
      } else if (route.view === "briefing" && route.briefingPeriod) {
        setBriefingPeriod(route.briefingPeriod);
      } else if (route.view === "office") {
        setOfficeApp((route.officeApp ?? "docs") as OfficeAppId);
        setOfficeItemId(route.officeItemId);
      }
    },
  );

  const resetSessionView = () => {
    chatSessionRef.current = undefined;
    pendingNewChatRef.current = true;
    setChatSessionId(undefined);
    setPendingApiConnectionId(undefined);
    setMessages([]);
    setBootstrap(null);
    wizardAutoOpenedRef.current = false;
  };

  const handleSwitchProfile = async (nextUsername: string) => {
    try {
      const res = await switchAuthProfile(nextUsername);
      setProfiles(res.profiles);
      setWorkspaceRoot(res.workspaceRoot);
      setUserDir(res.userDir);
      setAuthDefaultWorkspace(res.defaultWorkspace);
      resetSessionView();
      setUser(res.username);
      setView("chat");
      setLoading(true);
    } catch (err) {
      showToast("切换用户失败", err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleRegisterUser = async (username: string) => {
    const res = await registerUser(username);
    // Load the new user's bootstrap BEFORE swapping any state, so the app never
    // renders a bootstrap-less frame (which used to unmount and reset the wizard
    // back to step 2).
    const next = await getBootstrap();
    localStorage.removeItem(WIZARD_DISMISSED_KEY);
    setWizardDismissed(false);
    setProfiles(res.profiles);
    setWorkspaceRoot(res.workspaceRoot);
    setUserDir(res.userDir);
    setAuthDefaultWorkspace(res.defaultWorkspace);
    chatSessionRef.current = undefined;
    pendingNewChatRef.current = true;
    setChatSessionId(undefined);
    setMessages([]);
    // The wizard is already open and continues to step 3 for the new user.
    wizardAutoOpenedRef.current = true;
    setCreatingNewUser(true);
    setWizardOpen(true);
    setNeedsRegistration(false);
    setBootstrap(next);
    setUser(res.username);
    setView("chat");
    setLoading(false);
  };

  const handleDeleteUser = async (target: string) => {
    try {
      const res = await deleteUser(target);
      setProfiles(res.profiles);
      setWorkspaceRoot(res.workspaceRoot);
      showToast("用户已移入回收站", `数据已移至 ${res.trashPath}，可手动恢复。`);
      if (res.needsRegistration || !res.primary) {
        setCurrentUser(null);
        resetSessionView();
        setUser(null);
        setNeedsRegistration(true);
        setCreatingNewUser(false);
        return;
      }
      if (target === user) {
        setCurrentUser(res.primary);
        setUserDir(res.userDir);
        setAuthDefaultWorkspace(res.defaultWorkspace);
        resetSessionView();
        setUser(res.primary);
        setLoading(true);
      }
    } catch (err) {
      showToast("删除用户失败", err instanceof Error ? err.message : String(err), true);
    }
  };

  const markProbeResolved = useCallback(
    (question: ProfileProbeQuestion, action: ProfileProbeAction) => {
      setProbeOutcomes((current) => {
        const next = { ...current, [question.id]: action };
        localStorage.setItem(PROBE_OUTCOMES_KEY, JSON.stringify(next));
        return next;
      });
      void refresh();
    },
    [refresh],
  );

  const send = async (text: string, references?: ChatEntityRef[]) => {
    if (!text.trim() || streamingRef.current) return;
    streamingRef.current = true;
    const turn = ++sendVersion.current;
    setStreaming(true);
    let stopped = false;
    const stopStreaming = () => {
      if (stopped) return;
      stopped = true;
      streamingRef.current = false;
      setStreaming(false);
    };
    let sentSessionId = chatSessionRef.current;
    const isCurrent = () => turn === sendVersion.current && !pendingNewChatRef.current &&
      chatSessionRef.current === sentSessionId;
    // 主窗口聊天中的表扬/批评词会跨窗口推送到桌宠窗口播放 praise / scold 场景。
    notifyPetChatSentiment(text);
    slashOverlayRef.current = false;
    const turnConnectionId = activeSessionConnectionId || undefined;
    const isBrandNewSession = Boolean(pendingNewChatRef.current || !chatSessionRef.current);
    if (isBrandNewSession) {
      pendingNewChatRef.current = false;
      try {
        const session = await createChatSession({
          workspaceDir: activeWorkspaceDir || undefined,
          automationId: pendingAutomationId,
          apiConnectionId: turnConnectionId,
        });
        if (!isCurrent()) return stopStreaming();
        sentSessionId = session.id;
        chatSessionRef.current = session.id;
        setChatSessionId(session.id);
        setPendingApiConnectionId(undefined);
      } catch {
        if (!isCurrent()) return stopStreaming();
        // server creates session automatically if needed
      }
    }
    const userMessage: ChatMessage = {
      id: uid("msg"),
      role: "user",
      text,
      references,
      createdAt: new Date().toISOString(),
    };
    const assistantId = uid("msg");
    setMessages((current) => [
      ...current,
      userMessage,
      { id: assistantId, role: "assistant", text: "", createdAt: new Date().toISOString(), thinking: "", tools: [] },
    ]);
    const updateAssistant = (updater: (message: ChatMessage) => ChatMessage) => {
      setMessages((current) =>
        current.map((message) => (message.id === assistantId ? updater(message) : message)),
      );
    };
    const syncActiveSession = () => {
      const activeId = sentSessionId;
      if (activeId && isCurrent()) {
        void getChatMessages(activeId)
          .then((list) => {
            if (isCurrent() && !streamingRef.current && !slashOverlayRef.current) {
              setMessages(list);
            }
          })
          .catch(() => undefined);
      }
      void refresh();
    };
    try {
      await streamChat(
        text,
        {
          onSession: (id) => {
            if (id && !stopped && isCurrent() && sentSessionId !== id) {
              sentSessionId = id;
              chatSessionRef.current = id;
              setChatSessionId(id);
            }
          },
          onDelta: (delta) => updateAssistant((m) => ({ ...m, text: m.text + delta })),
          onReplace: (text) => updateAssistant((m) => ({ ...m, text })),
          onThinking: (delta) =>
            updateAssistant((m) => ({ ...m, thinking: (m.thinking ?? "") + delta })),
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
            if (!isCurrent()) return;
            setMessages((current) => {
              if (current.some((message) => message.probe?.id === question.id)) return current;
              const index = current.findIndex((message) => message.id === assistantId);
              if (index >= 0) {
                const next = [...current];
                next[index] = { ...next[index], probe: question };
                return next;
              }
              for (let i = current.length - 1; i >= 0; i -= 1) {
                if (current[i]!.role === "assistant") {
                  const next = [...current];
                  next[i] = { ...next[i]!, probe: question };
                  return next;
                }
              }
              return current;
            });
          },
          onDone: () => {
            if (stopped) return;
            stopStreaming();
            syncActiveSession();
          },
          onError: (message) => {
            if (stopped || !isCurrent()) return stopStreaming();
            slashOverlayRef.current = true;
            updateAssistant((item) => ({ ...item, text: `${item.text}\n\n[错误] ${message}` }));
            stopStreaming();
            void refresh();
          },
        },
        sentSessionId,
        {
          workspaceDir: isBrandNewSession ? activeWorkspaceDir || undefined : undefined,
          references,
          apiConnectionId: turnConnectionId,
        },
      );
    } catch (err) {
      if (stopped || !isCurrent()) return;
      slashOverlayRef.current = true;
      updateAssistant((item) => ({
        ...item,
        text: `${item.text}\n\n[错误] ${err instanceof Error ? err.message : String(err)}`,
      }));
    } finally {
      stopStreaming();
    }
  };

  const discussTask = (task: Task) => {
    setView("chat");
    void send(
      `请结合这条结果《${task.title}》深入分析核心要点，并给出下一步行动建议。`,
      [{ kind: "task", id: task.id, label: task.title }],
    );
  };

  const runSlash = async (raw: string) => {
    const [command, ...rest] = raw.trim().split(/\s+/);
    const argument = rest.join(" ").trim();
    const push = (text: string) => {
      const localUser: ChatMessage = { id: uid("msg"), role: "user", text: raw, createdAt: new Date().toISOString() };
      const localAssistant: ChatMessage = { id: uid("msg"), role: "assistant", text, createdAt: new Date().toISOString() };
      setMessages((current) => [...current, localUser, localAssistant]);
      void recordChatSlashTurn(chatSessionRef.current, raw, text, activeWorkspaceDir || undefined)
        .then((saved) => {
          if (saved.sessionId && chatSessionRef.current !== saved.sessionId) {
            chatSessionRef.current = saved.sessionId;
            setChatSessionId(saved.sessionId);
          }
          pendingNewChatRef.current = false;
        })
        .catch(() => {
          slashOverlayRef.current = true;
        });
    };
    const monitors = bootstrap?.state.monitors ?? [];
    const schedules = bootstrap?.state.schedules ?? [];
    try {
      switch (command) {
        case "/help":
          push(
            [
              "可用快捷指令（本地瞬时执行，零 Token 消耗）：",
              ...SLASH_COMMANDS.map((item) => `- \`${item.name}\`：${item.description}`),
            ].join("\n"),
          );
          return;
        case "/status": {
          const system = await getSystem();
          push(
            [
              `- 队列：${system.queue.queued} 排队 · ${system.queue.running} 执行中`,
              `- 待审批外发：${system.outbox.pendingApproval} 条`,
              `- 近一小时开销：${system.runs.lastHour} 次运行 · $${system.runs.costLastHourUsd.toFixed(4)}`,
              `- 收件箱事件：${system.events.total} 条`,
              `- 当前会话工作区：\`${activeWorkspaceDir}\``,
            ].join("\n"),
          );
          return;
        }
        case "/monitors": {
          const lines = [
            ...monitors.map(
              (m) => `- 📡 [盯盘] **${m.name}**｜${m.enabled ? "运行中" : "已暂停"}｜${formatVolumePolicy(m.volume)}`,
            ),
            ...schedules.map(
              (s) => `- ⏱ [定时] **${s.name || s.instruction.slice(0, 24)}**｜${s.enabled ? "运行中" : "已暂停"}｜${s.timeOfDay}`,
            ),
          ];
          push(lines.length ? lines.join("\n") : "当前还没有自动化任务。");
          return;
        }
        case "/pause":
        case "/resume": {
          const target =
            monitors.find((m) => m.name.includes(argument) || m.id === argument) ??
            schedules.find((s) => (s.name ?? s.instruction).includes(argument) || s.id === argument);
          if (!argument || !target) {
            push(`未找到匹配的自动化任务「${argument}」。`);
            return;
          }
          await updateAutomation(target.id, { enabled: command === "/resume" });
          await refresh();
          push(`已${command === "/resume" ? "恢复启用" : "暂停"}自动化任务。`);
          return;
        }
        case "/last": {
          const recent = [...(bootstrap?.state.tasks ?? [])].reverse().slice(0, 5);
          push(
            recent.length
              ? recent
                  .map((t) => `- [${statusWord(t.status)}] **${t.title}**\n  ${shortText(t.summary ?? t.cancelReason ?? "", 120)}`)
                  .join("\n")
              : "暂无处理结果。",
          );
          return;
        }
        default:
          push(`未知指令 \`${command}\`，输入 \`/help\` 查看全部可用指令。`);
      }
    } catch (err) {
      push(`执行指令失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleBatchOutbox = async (approve: boolean) => {
    try {
      const result = approve ? await approveAllOutboxMessages() : await rejectAllOutboxMessages();
      await refresh();
      showToast(
        approve ? "已全部批准" : "已全部拒绝",
        `${result.count} 条待审批消息已处理。`,
        false,
      );
    } catch (err) {
      showToast("操作失败", err instanceof Error ? err.message : String(err), true);
    }
  };

  const allKnownMessages = useMemo(
    () => [...(bootstrap?.state.chat ?? []), ...messages],
    [bootstrap?.state.chat, messages],
  );
  const discussed = useMemo(() => discussedTaskIds(allKnownMessages), [allKnownMessages]);
  const discussedSessions = useMemo(() => discussedTaskSessions(allKnownMessages), [allKnownMessages]);
  const chatNotes = useMemo(() => buildChatNotes(allKnownMessages), [allKnownMessages]);

  const tasks = bootstrap?.state.tasks ?? [];
  const resultCounts = useMemo(() => {
    const counts: Record<string, number> = { all: tasks.length };
    for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1;
    return counts;
  }, [tasks]);

  const entityMentions = useMemo<ChatEntityRef[]>(() => {
    if (!bootstrap) return [];
    return [
      ...bootstrap.state.monitors.map((m) => ({ kind: "monitor" as const, id: m.id, label: m.name })),
      ...bootstrap.state.schedules.map((s) => ({
        kind: "schedule" as const,
        id: s.id,
        label: s.name || s.instruction.slice(0, 32),
      })),
      ...bootstrap.state.sources.map((src) => ({ kind: "source" as const, id: src.id, label: src.name })),
      ...workbenches.map((wb) => ({ kind: "workbench" as const, id: wb.id, label: wb.name })),
      ...bootstrap.state.chatSessions.slice(0, 12).map((cs) => ({
        kind: "session" as const,
        id: cs.id,
        label: cs.title,
      })),
      ...tasks.slice(-15).reverse().map((t) => ({
        kind: "task" as const,
        id: t.id,
        label: t.title.slice(0, 40),
      })),
    ];
  }, [bootstrap, workbenches, tasks]);

  // One SetupWizard instance rendered at the same tree position in every app state
  // (first run / booting / main shell), so registering a user never remounts it.
  const wizardVisible = needsRegistration || wizardOpen;
  const wizardNode = wizardVisible ? (
    <SetupWizard
      key="setup-wizard"
      registration={needsRegistration || creatingNewUser}
      canCancel={!needsRegistration}
      initialStep={needsRegistration || creatingNewUser ? 1 : wizardStartStep}
      bootstrap={bootstrap}
      currentUser={user}
      userDir={userDir}
      onRegister={handleRegisterUser}
      onComplete={async () => {
        localStorage.setItem(WIZARD_DISMISSED_KEY, "1");
        setWizardDismissed(true);
        setCreatingNewUser(false);
        setWizardOpen(false);
        await refresh();
      }}
      onDismiss={() => {
        if (needsRegistration) return;
        localStorage.setItem(WIZARD_DISMISSED_KEY, "1");
        setWizardDismissed(true);
        setCreatingNewUser(false);
        setWizardOpen(false);
      }}
    />
  ) : null;

  if (needsRegistration) {
    return (
      <>
        <div className="first-run-shell" />
        {wizardNode}
      </>
    );
  }

  if (loading && !bootstrap) {
    return (
      <>
        <div className="boot-screen">
          <div className="brand-glyph large"><HeronGlyph /></div>
          <div>正在直达 Heron 本地工作区…</div>
        </div>
        {wizardNode}
      </>
    );
  }

  if (!bootstrap) {
    return (
      <>
        <div className="boot-screen">
          <div className="brand-glyph large"><HeronGlyph /></div>
          <h1>无法连接本地 Heron 桌面引擎</h1>
          <p>本地核心引擎尚未就绪，请点击重试，或通过系统托盘重启 Heron 桌面端。</p>
          <button
            className="primary-btn"
            onClick={() => {
              setError("");
              setLoading(true);
              void refresh();
            }}
          >
            重试连接
          </button>
        </div>
        {wizardNode}
      </>
    );
  }

  const activeAutomationsCount =
    bootstrap.state.monitors.filter((m) => m.enabled).length +
    bootstrap.state.schedules.filter((s) => s.enabled).length;
  const queueCount = tasks.filter((t) => t.status === "queued" || t.status === "running").length;
  const isModelReady = Boolean(bootstrap.settings.hasKey);
  const sourceErrors = bootstrap.state.sources.filter((s) => s.lastError);
  const pendingApprovals = bootstrap.system?.outbox.pendingApproval ?? 0;
  const unreadNotifs = bootstrap.system?.outbox.unread ?? 0;

  const activeMonitor = bootstrap.state.monitors.find((m) => m.id === activeAutomationId);
  const activeSchedule = bootstrap.state.schedules.find((s) => s.id === activeAutomationId);
  const drawerFallbackTask = drawerTaskId ? tasks.find((t) => t.id === drawerTaskId) : undefined;

  return (
    <>
    <div className={`app-shell ${sidebarCollapsed ? "rail-collapsed" : "rail-open"}`}>
      <TitleBar
        running={activeAutomationsCount > 0 && !bootstrap.settings.paused}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((collapsed) => !collapsed)}
        onNewChat={() => newChat()}
        onNewTask={() => setCreatorOpen(true)}
        onOpenAbout={() => setAboutOpen(true)}
        center={
          <input
            className="topbar-search"
            value={searchQuery}
            onChange={(event) => {
              const val = event.target.value;
              setSearchQuery(val);
              if (val.trim()) setView("search");
            }}
            placeholder="搜索"
            aria-label="搜索"
          />
        }
      >
        <NotificationBell
          unreadHint={unreadNotifs}
          pendingApprovalHint={pendingApprovals}
          onOpenTask={(id) => setDrawerTaskId(id)}
          onOpenApprovals={() => openOps("approvals")}
          onChanged={() => void refresh()}
        />
      </TitleBar>

      <div className="app-body">
        <Sidebar
          view={view}
          collapsed={sidebarCollapsed}
          activeAutomationId={activeAutomationId}
          briefingPeriod={briefingPeriod}
          briefingDailyEnabled={Boolean(bootstrap.settings.briefingDailyEnabled)}
          briefingWeeklyEnabled={Boolean(bootstrap.settings.briefingWeeklyEnabled)}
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
          savedCount={savedTotalCount}
          currentProfile={user ?? ""}
          profiles={profiles}
          officeApp={officeApp as OfficeRailApp}
          onOpenOffice={(app) => {
            setOfficeApp(app);
            setOfficeItemId(undefined);
            setView("office");
          }}
          onSelectChat={(id) => void openChat(id)}
          onRenameChat={(id, title) =>
            void renameChatSession(id, title).then(() => refresh())
          }
          onDeleteChat={(id) =>
            void deleteChatSession(id).then(() => {
              if (chatSessionRef.current === id) newChat();
              void refresh();
            })
          }
          onOpenWorkbenchCatalog={() => {
            setActiveWorkbenchId(undefined);
            setView("workbench");
          }}
          onNewChat={() => newChat()}
          onPinChat={(id, pinned) => void pinChatSession(id, pinned).then(() => refresh())}
          onSelectAutomation={(id) => openAutomation(id, "results")}
          onSelectBriefing={(period) => {
            setBriefingPeriod(period);
            setView("briefing");
          }}
          onSelectSaved={() => {
            void refreshBookmarksCount();
            setView("saved");
          }}
          onNewAutomation={() => setCreatorOpen(true)}
          onOpenEvolution={() => setView("evolution")}
          onOpenOps={() => openOps("overview")}
          onOpenPlugins={() => setView("plugins")}
          onOpenSettings={() => setView("settings")}
          onOpenUsers={() => setView("users")}
        />

        <div className={`workspace-main view-${view}`}>
          {!isModelReady && (
            <div className="banner warn">
              <span>尚未配置模型 API Key。填写你自己的 API Key 后即可开始。</span>
              <div className="banner-actions">
                <button
                  onClick={() => {
                    localStorage.removeItem(WIZARD_DISMISSED_KEY);
                    setWizardDismissed(false);
                    setWizardStartStep(3);
                    setWizardOpen(true);
                  }}
                >
                  打开 3 分钟欢迎引导
                </button>
                <button onClick={() => setView("settings")}>前往用户配置</button>
              </div>
            </div>
          )}

          {sourceErrors.length > 0 && (
            <div className="banner warn">
              <span>信息源连接异常：{sourceErrors.map((s) => s.name).join("、")}</span>
              <button onClick={() => openTasksHub("plugins")}>前往任务中心排查信息源</button>
            </div>
          )}

          {error && <div className="banner error">{error}</div>}

          {view === "chat" && (
            <main className="main-single">
              <ChatPanel
                messages={messages}
                streaming={streaming}
                pendingApprovals={pendingApprovals}
                contextStats={{
                  monitors: bootstrap.state.monitors.length + bootstrap.state.schedules.length,
                  sources: bootstrap.state.sources.length,
                }}
                mentions={entityMentions}
                customSkills={customSkills}
                suggestion={nextTurnSuggestion(messages, activeAutomationsCount, streaming)}
                sessionId={chatSessionId}
                workspaceDir={activeWorkspaceDir}
                defaultWorkspace={defaultWorkspace}
                recentWorkspaces={bootstrap.settings.recentWorkspaces}
                onWorkspaceChange={handleWorkspaceChange}
                createdMonitors={
                  chatSessionId
                    ? bootstrap.state.monitors.filter((m) => m.originChatSessionId === chatSessionId)
                    : []
                }
                createdStandaloneTasks={
                  chatSessionId
                    ? tasks.filter((t) => !t.monitorId && t.originChatSessionId === chatSessionId)
                    : []
                }
                createdSchedules={
                  chatSessionId
                    ? bootstrap.state.schedules.filter((s) => s.originChatSessionId === chatSessionId)
                    : []
                }
                onOpenMonitor={(id, tab) => openAutomation(id, tab ?? "results")}
                onOpenStandalone={() => {
                  setResultStatus("all");
                  setResultMonitorFilter("__standalone__");
                  setView("results");
                }}
                onOpenTask={(taskId) => setDrawerTaskId(taskId)}
                onToggleBookmark={(msg) => void handleToggleMessageBookmark(msg)}
                onForkMessage={(msg) => void handleForkMessage(msg)}
                apiConnections={composerModelChoices}
                activeConnectionId={activeSessionConnectionId}
                onSwitchConnection={handleSwitchConnection}
                onManageConnections={() => setView("settings")}
                forkLineage={
                  activeSessionObj?.forkedFromTitle
                    ? { title: activeSessionObj.forkedFromTitle, at: activeSessionObj.forkedAt }
                    : undefined
                }
                probeEnabled={bootstrap.settings.profileProbe?.enabled !== false}
                probeOutcomes={probeOutcomes}
                onProbeResolved={markProbeResolved}
                externalDraft={chatExternalDraft}
                home={{
                  user: user ?? "default",
                  ownerName: bootstrap.settings.owner?.name,
                  workspace: activeWorkspaceDir,
                  defaultWorkspace,
                  providerLabel: bootstrap.settings.providerLabel,
                  model: bootstrap.settings.model,
                  runningTasks: queueCount,
                  activeMonitors: activeAutomationsCount,
                  sources: bootstrap.state.sources.length,
                  profileHints: bootstrap.settings.profileHints,
                  recentActivities: bootstrap.settings.recentActivities,
                  monitors: bootstrap.state.monitors,
                  schedules: bootstrap.state.schedules,
                  workbenches,
                  chatSessions: bootstrap.state.chatSessions,
                  recent: [...tasks]
                    .filter((t) => t.status === "done" || t.status === "cancelled")
                    .sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt))
                    .slice(0, 3)
                    .map((t) => ({
                      id: t.id,
                      title: t.title,
                      status: t.status,
                      monitor: bootstrap.state.monitors.find((m) => m.id === t.monitorId)?.name,
                      at: t.finishedAt ?? t.createdAt,
                    })),
                  onOpenResults: () => {
                    setResultStatus("all");
                    setView("results");
                  },
                  onOpenTask: (id) => setDrawerTaskId(id),
                }}
                onSend={(text, refs) => void send(text, refs)}
                onSlash={(cmd) => void runSlash(cmd)}
                onApproveAll={() => handleBatchOutbox(true)}
                onRejectAll={() => handleBatchOutbox(false)}
                onOpenApprovals={() => openOps("approvals")}
                boundAutomation={boundAutomation}
                onOpenBoundAutomation={(automation) => openAutomation(automation.id, "results")}
              />
            </main>
          )}

          {view === "tasks" && (
            <TasksWorkspace
              bootstrap={bootstrap}
              initialTab={tasksHubTab}
              monitors={bootstrap.state.monitors}
              schedules={bootstrap.state.schedules}
              sources={bootstrap.state.sources}
              chatSessions={bootstrap.state.chatSessions}
              onTabChange={setTasksHubTab}
              onNewAutomation={() => setCreatorOpen(true)}
              onOpenTask={(id) => openAutomation(id, "results")}
              onOpenConfig={(id) => openAutomation(id, "settings")}
              onOpenChat={(id) => void openChat(id)}
              onOpenBriefing={(period) => {
                setBriefingPeriod(period);
                setView("briefing");
              }}
              onChanged={refresh}
            />
          )}

          {(view === "automation" || view === "monitor") && (
            <AutomationWorkspace
              key={activeAutomationId}
              monitor={activeMonitor}
              schedule={activeSchedule}
              tasks={tasks}
              sessions={bootstrap.state.sessions}
              monitors={bootstrap.state.monitors}
              schedules={bootstrap.state.schedules}
              sources={bootstrap.state.sources}
              chatSessions={bootstrap.state.chatSessions}
              defaultWorkspace={defaultWorkspace}
              recentWorkspaces={bootstrap.settings.recentWorkspaces}
              initialTab={activeAutomationTab}
              highlightEventId={inboxHighlightEventId}
              discussed={discussed}
              discussedSessions={discussedSessions}
              onTabChange={setActiveAutomationTab}
              onSelectTask={(task) => setDrawerTaskId(task.id)}
              onDiscuss={discussTask}
              onStartTaskChat={(autoId, autoName, wsDir) =>
                newChat({
                  automationId: autoId,
                  automationName: autoName,
                  workspaceDir: wsDir || defaultWorkspace,
                })
              }
              onOpenChat={(id) => void openChat(id)}
              onOpenAutomation={(id, tab) => openAutomation(id, tab ?? "results")}
              onDeleted={() => newChat()}
              onChanged={refresh}
            />
          )}

          {view === "inbox" && (
            <InboxWorkspace
              monitors={bootstrap.state.monitors}
              sources={bootstrap.state.sources}
              initialEventId={inboxHighlightEventId}
              onOpenMonitor={(id, tab) => openAutomation(id, tab ?? "results")}
              onChanged={() => void refresh()}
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
              onOpenMonitor={(id, tab) => openAutomation(id, tab ?? "results")}
              onOpenChat={(id) => void openChat(id)}
              onOpenInbox={openInboxFor}
              onChanged={() => void refresh()}
              onDiscuss={discussTask}
              onSelectTask={(task) => setDrawerTaskId(task.id)}
            />
          )}

          {view === "briefing" && (
            <BriefingWorkspace
              period={briefingPeriod}
              onPeriodChange={setBriefingPeriod}
              dailyEnabled={Boolean(bootstrap.settings.briefingDailyEnabled)}
              dailyTime={bootstrap.settings.briefingDailyTime || "09:00"}
              weeklyEnabled={Boolean(bootstrap.settings.briefingWeeklyEnabled)}
              weeklyDay={typeof bootstrap.settings.briefingWeeklyDay === "number" ? bootstrap.settings.briefingWeeklyDay : 0}
              weeklyTime={bootstrap.settings.briefingWeeklyTime || "20:00"}
              monitors={bootstrap.state.monitors}
              chatSessions={bootstrap.state.chatSessions}
              schedules={bootstrap.state.schedules}
              tasks={tasks}
              discussed={discussed}
              discussedSessions={discussedSessions}
              onOpenMonitor={(id, tab) => openAutomation(id, tab ?? "settings")}
              onOpenChat={(id) => void openChat(id)}
              onOpenInbox={openInboxFor}
              onDiscuss={discussTask}
              onOpenTaskBriefingConfig={() => openTasksHub("briefing")}
              onSettingsChanged={refresh}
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
              onOpenMonitor={(id, tab) => openAutomation(id, tab ?? "settings")}
              onOpenChat={(id) => void openChat(id)}
              onOpenInbox={openInboxFor}
              onChanged={() => {
                void refresh();
                void refreshBookmarksCount();
              }}
              onDiscuss={discussTask}
              onSelectTask={(task) => setDrawerTaskId(task.id)}
            />
          )}

          {view === "life" && (
            <LifeWorkspace
              sources={bootstrap.state.sources}
              tasks={tasks}
              onOpenTask={(taskId) => setDrawerTaskId(taskId)}
              onOpenPlugins={() => setView("plugins")}
              onChanged={() => void refresh()}
            />
          )}

          {view === "plugins" && <PluginsView refresh={() => void refresh()} />}

          {view === "workbench" && (
            <Suspense fallback={<div className="wb-view-loading">正在打开专业工作台…</div>}>
              <WorkbenchWorkspace
                activeWorkbenchId={activeWorkbenchId}
                defaultWorkspace={defaultWorkspace}
                recentWorkspaces={bootstrap.settings.recentWorkspaces}
                mentions={entityMentions}
                customSkills={customSkills}
                onOpenWorkbench={(id) => setActiveWorkbenchId(id)}
                onOpenCatalog={() => setActiveWorkbenchId(undefined)}
                onOpenLife={() => setView("life")}
                onWorkbenchesChanged={() => {
                  void refreshWorkbenches();
                  void refresh();
                }}
              />
            </Suspense>
          )}

          {view === "office" && (
            <Suspense fallback={<div className="wb-view-loading">正在打开办公套件…</div>}>
              <OfficeWorkspace
                app={officeApp}
                itemId={officeItemId}
                onNavigate={(app, itemId) => {
                  setOfficeApp(app);
                  setOfficeItemId(itemId);
                }}
              />
            </Suspense>
          )}

          {view === "evolution" && <EvolutionView onOpenPlugins={() => openTasksHub("plugins")} />}          {view === "ops" && (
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
              username={user ?? ""}
              userDir={userDir ?? undefined}
              onClose={() => setView("chat")}
              onOpenEvolutionMemory={() => setView("evolution")}
              onOpenWelcomeWizard={() => {
                setWizardStartStep(1);
                setWizardOpen(true);
              }}
              theme={theme}
              onThemeChange={setTheme}
              petVisible={petVisible}
              onTogglePet={window.heronDesktop?.togglePetWindow ? togglePetWindow : undefined}
              refresh={() => void refresh()}
            />
          )}

          {view === "users" && (
            <UsersView
              current={user}
              profiles={profiles}
              workspaceRoot={workspaceRoot}
              onSwitch={handleSwitchProfile}
              onCreate={() => {
                setCreatingNewUser(true);
                setWizardStartStep(1);
                setWizardOpen(true);
              }}
              onDelete={handleDeleteUser}
            />
          )}

          {view === "search" && (
            <SearchWorkspace
              results={searchResults ?? { query: "", tasks: [], events: [], messages: [] }}
              monitors={bootstrap.state.monitors}
              chatSessions={bootstrap.state.chatSessions}
              schedules={bootstrap.state.schedules}
              loading={searchLoading}
              onOpenMonitor={(id, tab) => openAutomation(id, tab ?? "results")}
              onOpenInbox={openInboxFor}
              onOpenChat={(id) => void openChat(id)}
              onOpenResults={(status, monitorFilter) => {
                setResultStatus(status ?? "all");
                setResultMonitorFilter(monitorFilter ?? "all");
                setView("results");
              }}
              onSelectTask={(task) => setDrawerTaskId(task.id)}
              onOpenOffice={(row) => {
                // 复用既有 office 打开路径：状态变化后 hash 路由自动写入
                // #/office/<app>/<id>，搜索页随视图切换关闭。
                const target = officeSearchTarget(row);
                setOfficeApp(target.officeApp);
                setOfficeItemId(target.officeItemId);
                setView("office");
              }}
            />
          )}

          <footer className="statusbar">
            <div className={`status-left ${activeAutomationsCount > 0 && !bootstrap.settings.paused ? "online" : ""}`}>
              <span className="status-orb" />
              {bootstrap.settings.paused
                ? "已全局暂停后台调度"
                : `${activeAutomationsCount} 个自动化常驻就绪`}
            </div>
            <div className="status-mid">
              {queueCount ? `${queueCount} 条执行中` : "队列空闲"}
              <span className="dot-sep">·</span>
              {pendingApprovals > 0 ? `${pendingApprovals} 条待审批` : "无待审批"}
              <span className="dot-sep">·</span>
              ${(bootstrap.system?.runs.costLastHourUsd ?? 0).toFixed(4)} / 小时
            </div>
            <div className="status-right">
              {view === "chat" && activeSessionConnection
                ? `${activeSessionConnection.providerLabel} · ${activeSessionConnection.model}`
                : isModelReady
                  ? `${bootstrap.settings.providerLabel} · ${bootstrap.settings.model}`
                  : "未配置模型"}
            </div>
          </footer>
        </div>

        <TaskDetailDrawer
          taskId={drawerTaskId}
          fallbackTask={drawerFallbackTask}
          monitors={bootstrap.state.monitors}
          schedules={bootstrap.state.schedules}
          chatSessions={bootstrap.state.chatSessions}
          workbenches={workbenches}
          onClose={() => setDrawerTaskId(null)}
          onSelectTask={(id) => setDrawerTaskId(id)}
          onDiscuss={discussTask}
          onOpenAutomation={(id) => openAutomation(id, "results")}
          onOpenChat={(id) => void openChat(id)}
          onOpenInbox={openInboxFor}
          onChanged={() => void refresh()}
        />
      </div>

      {toast && (
        <div className={`toast ${toast.error ? "toast-error" : ""}`} role="status" aria-live="polite">
          <div className="toast-copy">
            <div className="toast-title">{toast.title}</div>
            <div className="toast-body">{toast.body}</div>
          </div>
          <button className="icon-btn" onClick={() => setToast(null)} aria-label="关闭提示">
            ✕
          </button>
        </div>
      )}

      {creatorOpen && (
        <AutomationCreatorModal
          sources={bootstrap.state.sources}
          defaultWorkspace={defaultWorkspace}
          recentWorkspaces={bootstrap.settings.recentWorkspaces}
          onClose={() => setCreatorOpen(false)}
          onCreated={(id) => openAutomation(id, "results")}
          onChanged={refresh}
        />
      )}

      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        items={
          [
            {
              id: "nav-chat",
              group: "导航",
              label: "回到对话编排中枢",
              hint: "多轮记忆对话与工作区操作",
              keywords: "chat 对话",
              action: () => setView("chat"),
            },
            {
              id: "act-new-chat",
              group: "操作",
              label: "新建默认工作区对话",
              hint: defaultWorkspace,
              keywords: "new chat workspace 新建",
              action: () => newChat(),
            },
            {
              id: "act-new-auto",
              group: "操作",
              label: "新建自动化任务（盯盘或定时）",
              hint: "统一创建常驻监控与定时计划",
              keywords: "automation monitor schedule 自动化 监控 定时",
              action: () => setCreatorOpen(true),
            },
            {
              id: "nav-workbench",
              group: "导航",
              label: "打开专业工作台目录（34 个场景）",
              hint: "专属专家提示词与右侧交付画布",
              keywords: "workbench 工作台",
              action: () => {
                setActiveWorkbenchId(undefined);
                setView("workbench");
              },
            },
            {
              id: "nav-office-docs",
              group: "创作",
              label: "打开在线文档",
              hint: "块级写作、富文本、评论与版本，可导出 Markdown / Word",
              keywords: "docs document 文档 在线文档",
              action: () => {
                setOfficeApp("docs");
                setOfficeItemId(undefined);
                setView("office");
              },
            },
            {
              id: "nav-office-sheets",
              group: "创作",
              label: "打开在线表格",
              hint: "多工作表、公式、格式与图表，兼容 Excel / CSV",
              keywords: "sheets spreadsheet 表格 excel",
              action: () => {
                setOfficeApp("sheets");
                setOfficeItemId(undefined);
                setView("office");
              },
            },
            {
              id: "nav-office-slides",
              group: "创作",
              label: "打开在线演示",
              hint: "版式化幻灯片、主题与放映，可导出 PPTX",
              keywords: "slides deck ppt 演示 pptx",
              action: () => {
                setOfficeApp("slides");
                setOfficeItemId(undefined);
                setView("office");
              },
            },
            {
              id: "nav-evo",
              group: "Agent 进化",
              label: "双引擎自进化中心（外源 SOTA + 内源个人）",
              hint: "论文雷达、Worktree 实验、一键编译 APP、专属技能与回测",
              keywords: "evolution sota skill 自进化 技能 记忆",
              action: () => setView("evolution"),
            },
            {
              id: "nav-tasks",
              group: "导航",
              label: "打开任务中心（条目 / 简报开关 / 插件与信息源）",
              hint: "管理所有后台任务、日报周报开关与 46+ 插件",
              keywords: "tasks automation 任务 简报 插件",
              action: () => openTasksHub("list"),
            },
            {
              id: "nav-plugins",
              group: "任务",
              label: "插件与信息源配置（位于任务中心）",
              hint: "管理 46+ 插件、信息源 CRUD 与动态插件",
              keywords: "plugin source 插件 来源",
              action: () => openTasksHub("plugins"),
            },
            {
              id: "act-welcome-wizard",
              group: "引导",
              label: "重看 3 分钟欢迎引导（Welcome to Heron）",
              hint: "重新浏览 Heron 定位介绍与模型接入向导",
              keywords: "welcome wizard onboarding 欢迎 引导",
              action: () => {
                setWizardStartStep(1);
                setWizardOpen(true);
              },
            },
            {
              id: "nav-daily",
              group: "简报",
              label: "每日摘要简报",
              hint: "按天汇总与导出",
              keywords: "daily digest 日报",
              action: () => {
                setBriefingPeriod("day");
                setView("briefing");
              },
            },
            {
              id: "nav-weekly",
              group: "简报",
              label: "每周汇总周报",
              hint: "趋势与精选收藏",
              keywords: "weekly 周报",
              action: () => {
                setBriefingPeriod("week");
                setView("briefing");
              },
            },
            {
              id: "nav-saved",
              group: "导航",
              label: "收藏（对话消息与任务结果）",
              hint: "查看所有标 ★ 的对话消息与任务产出",
              keywords: "saved bookmark 收藏",
              action: () => setView("saved"),
            },
            {
              id: "nav-life",
              group: "导航",
              label: "生活订阅（机酒 / 外卖 / 购物 / 求职）",
              hint: "管理四类订阅：有 API 的走 API，没有的走官方接力",
              keywords: "life travel food shopping jobs 机酒 外卖 购物 求职 订阅",
              action: () => setView("life"),
            },
            {
              id: "nav-ops",
              group: "系统",
              label: "运行监控台（Ops）",
              hint: "队列、Outbox 审批、Trace 与审计",
              keywords: "ops trace 运行台",
              action: () => openOps("overview"),
            },
            {
              id: "sys-update",
              group: "系统",
              label: "检查 Heron 版本更新",
              hint: `当前 v${bootstrap.server.version}；每天 ${"09:00"} 自动检查，可备份后安装`,
              keywords: "update upgrade version 更新 升级 版本",
              action: () => setUpdateOpen(true),
            },
            {
              id: "nav-settings",
              group: "系统",
              label: "模型、工作区与系统设置",
              hint: "API Key、自定义端点与默认工作区",
              keywords: "settings model api 设置",
              action: () => setView("settings"),
            },
            ...bootstrap.state.monitors.map((m) => ({
              id: `mon-${m.id}`,
              group: "任务 · 持续盯盘",
              label: `📡 ${m.name}`,
              hint: m.enabled ? "点击进入结果对话" : "已暂停",
              keywords: m.intent,
              action: () => void openAutomationChat(m.id),
            })),
            ...bootstrap.state.schedules.map((s) => ({
              id: `sch-${s.id}`,
              group: "任务 · 定时计划",
              label: `⏱ ${s.name || s.instruction.slice(0, 32)}`,
              hint: `${s.timeOfDay} · 点击进入结果对话`,
              keywords: s.instruction,
              action: () => void openAutomationChat(s.id),
            })),
          ] satisfies CommandItem[]
        }
      />
    </div>
    <UpdateModal open={updateOpen} onClose={() => setUpdateOpen(false)} />
    <UpdateReminder enabled={Boolean(user)} suppressed={updateOpen} onOpen={() => setUpdateOpen(true)} />
    <AboutModal
      open={aboutOpen}
      onClose={() => setAboutOpen(false)}
      version={bootstrap.server.version}
      platform={window.heronDesktop?.platform}
    />
    {wizardNode}
    </>
  );
}

export default App;
