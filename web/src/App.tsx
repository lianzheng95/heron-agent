import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import type {
  Bootstrap,
  ChatMessage,
  ChatToolTrace,
  MemoryDoc,
  MemoryEntry,
  Monitor,
  ProfileProbeAction,
  ProfileProbeQuestion,
  ProfileProbeStatus,
  SearchResults,
  Source,
  Task,
  TaskStatus,
} from "./types";
import {
  addCalendarSource,
  addRssSource,
  addWebhookSource,
  ApiError,
  applyTemplate,
  bulkAppendIntent,
  cancelTask,
  createChatSession,
  createMonitor,
  deleteMonitor,
  getBootstrap,
  getChatMessages,
  getCurrentUser,
  getMe,
  getSystem,
  getTemplates,
  getFeishuChats,
  pollFeishu,
  importMonitor,
  login,
  logout,
  pinChatSession,
  retryTask,
  saveFeishuConfig,
  diagnoseFeishu,
  saveOnboarding,
  saveOwner,
  saveSettings,
  startFeishuVerification,
  cancelFeishuVerification,
  exportIdentity,
  importIdentity,
  getMemory,
  getOnboarding,
  updateMemoryEntry,
  deleteMemoryEntry,
  updateProfileProbeConfig,
  answerOnboarding,
  skipOnboarding,
  unbindOwnerIdentity,
  type OnboardingView,
  setCurrentUser,
  searchAll,
  setMonitorsEnabled,
  streamChat,
  testFeishu,
  updateMonitor,
  type WebhookPlatform,
} from "./api";
import type { MonitorTemplate } from "./types";
import { formatVolumePolicy } from "./monitor-config";
import { MonitorConfigCard } from "./MonitorConfigCard";
import { JsonView } from "./JsonView";
import { OpsModal } from "./OpsModal";
import { DigestModal } from "./DigestModal";
import { Markdown } from "./Markdown";
import { Sidebar, type BriefingPeriod, type MonitorSubTab, type WorkspaceView } from "./Sidebar";
import { HeronGlyph } from "./HeronGlyph";
import { BriefingWorkspace, InboxWorkspace, MonitorWorkspace, ResultsWorkspace, SavedWorkspace, SearchWorkspace } from "./WorkspaceViews";
import { buildChatNotes, discussedTaskIds, discussedTaskSessions, shouldSyncBootstrapChat } from "./thread-model";
import { ProfileProbeCard, ProfileProbeResolved } from "./ProfileProbeCard";
import { PluginsView } from "./PluginsView";
import { EvolutionView } from "./EvolutionView";
import { CommandPalette, type CommandItem } from "./CommandPalette";

const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: "排队中",
  running: "处理中",
  waiting_user: "需要你",
  done: "已完成",
  cancelled: "已跳过",
  failed: "失败",
};

const TASK_FILTERS: Array<{ id: TaskStatus | "all"; label: string }> = [
  { id: "all", label: "全部" },
  { id: "queued", label: "排队" },
  { id: "running", label: "处理中" },
  { id: "done", label: "已完成" },
  { id: "cancelled", label: "已跳过" },
  { id: "failed", label: "失败" },
];

/**
 * Every user-configurable push source has a callback URL, not only the generic
 * "webhook" type. Keep this list aligned with `isPushSourceType()` in
 * server/connectors.ts (digest/manual are internal and never listed here).
 */
const PUSH_SOURCE_OPTIONS: Array<{ id: Source["type"]; label: string }> = [
  { id: "webhook", label: "Generic" },
  { id: "feishu", label: "Feishu" },
  { id: "slack", label: "Slack" },
  { id: "email", label: "Email" },
  { id: "wecom", label: "WeCom" },
  { id: "dingtalk", label: "DingTalk" },
  { id: "ruliu", label: "Ruliu" },
];
const PUSH_SOURCE_TYPES = new Set<Source["type"]>(PUSH_SOURCE_OPTIONS.map((option) => option.id));
const pushSourceLabel = (type: Source["type"]): string =>
  PUSH_SOURCE_OPTIONS.find((option) => option.id === type)?.label ?? type;

/** Deterministic shortcuts: no model call, no tokens, always available. */
const COMPOSER_HINT = "让我盯什么，或者直接问…";

const SLASH_COMMANDS: Array<{ name: string; description: string }> = [
  { name: "/status", description: "系统状态：队列、待审批、成本、来源健康" },
  { name: "/monitors", description: "列出所有监督任务和它们的投递方式" },
  { name: "/pause <名称>", description: "暂停某个监督任务" },
  { name: "/resume <名称>", description: "重新启用某个监督任务" },
  { name: "/last", description: "最近 5 条结果" },
  { name: "/help", description: "查看全部指令" },
];

function nextTurnSuggestion(messages: ChatMessage[], monitorCount: number): string {
  const userTurns = messages.filter((message) => message.role === "user").length;
  if (userTurns < 1) return "";
  const last = [...messages].reverse().find((message) => message.role === "assistant");
  const tools = last?.tools?.map((tool) => tool.name) ?? [];
  let text = "继续，说说下一步怎么做";
  if (tools.includes("create_monitor")) text = "看看这个任务最近处理了哪些内容";
  else if (tools.includes("list_monitors")) text = "暂停暂时不需要的那个任务";
  else if (tools.includes("list_tasks") || tools.includes("get_task")) text = "把最近跳过的原因再解释一下";
  else if (tools.includes("list_inbox")) text = "把没匹配上的内容分派一下";
  else if (tools.includes("update_profile")) text = "看看画像里现在有哪些偏好";
  else if (monitorCount === 0) text = "帮我关注一个主题";
  return text.replace(/\s+/g, " ").slice(0, 50);
}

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

function timeLabel(iso?: string) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

const relativeTime = timeLabel;

function shortText(text: string, max = 120) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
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

interface ToolMeta {
  icon: string;
  label: string;
  detail?: string;
}

function toolArgs(tool: ChatToolTrace): Record<string, unknown> {
  try {
    return JSON.parse(tool.input ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

function toolMeta(tool: ChatToolTrace): ToolMeta {
  const args = toolArgs(tool);
  const text = (key: string) => (typeof args[key] === "string" ? String(args[key]) : "");
  switch (tool.name) {
    case "list_monitors":
      return { icon: "▤", label: "查看了关注任务" };
    case "list_sources":
      return { icon: "▤", label: "读取了来源列表" };
    case "create_monitor":
      return { icon: "＋", label: "创建了关注任务", detail: text("name") };
    case "update_monitor":
      return { icon: "✎", label: "修改了关注任务" };
    case "read_profile":
      return { icon: "▤", label: "读取了用户画像" };
    case "update_profile":
      return { icon: "✎", label: "写入了用户画像" };
    case "recall_memory":
      return { icon: "◎", label: "检索了长期记忆", detail: text("query") };
    case "list_tasks":
      return { icon: "▤", label: "查看了处理结果" };
    case "get_task":
      return { icon: "▤", label: "读取了一条结果" };
    case "list_inbox":
      return { icon: "▥", label: "查看了收件箱" };
    case "route_inbox_item":
      return { icon: "⇥", label: "分派了收件箱条目", detail: text("monitor") };
    case "usage_report":
      return { icon: "▦", label: "查询了运行记录" };
    case "daily_digest":
      return { icon: "☰", label: "生成了今日摘要" };
    case "weekly_digest":
      return { icon: "▦", label: "生成了本周周报" };
    case "web_fetch":
      return { icon: "↗", label: "访问了网页", detail: text("url").replace(/^https?:\/\//, "").slice(0, 48) };
    case "citations_lookup":
      return { icon: "⌕", label: "查询了引用数" };
    case "github_search_code":
      return { icon: "⌕", label: "搜索了 GitHub 代码", detail: text("query") };
    case "list_pending_messages":
      return { icon: "▤", label: "查看了待审批消息" };
    case "decide_message":
      return { icon: "✎", label: "处理了一条待审批消息" };
    case "add_webhook_source":
    case "add_source":
    case "add_calendar_source":
    case "add_rss_source":
      return { icon: "＋", label: "添加了来源", detail: text("name") };
    default:
      return { icon: "✦", label: tool.name.replaceAll("_", " ") };
  }
}

function durationLabel(tool: ChatToolTrace): string {
  if (typeof tool.durationMs !== "number") return "";
  return tool.durationMs < 1000 ? `${Math.round(tool.durationMs)}ms` : `${(tool.durationMs / 1000).toFixed(1)}s`;
}

function TraceRow({ tool }: { tool: ChatToolTrace }) {
  const meta = toolMeta(tool);
  const duration = durationLabel(tool);
  const hasBody = Boolean(tool.input || tool.output);
  return (
    <details className={`trace-row trace-row-${tool.status}`}>
      <summary>
        <span className="trace-line" aria-hidden />
        <span className="trace-ico" aria-hidden>{meta.icon}</span>
        <span className="trace-label">{meta.label}</span>
        {meta.detail && <span className="trace-detail">{meta.detail}</span>}
        <span className="trace-meta">
          {tool.status === "running" && <span className="trace-running">进行中</span>}
          {tool.status === "error" && <span className="trace-error">失败</span>}
          {duration && <span>{duration}</span>}
          {hasBody && <span className="trace-chevron" aria-hidden />}
        </span>
      </summary>
      {hasBody && (
        <div className="trace-body">
          {tool.input && <pre className="trace-pre">{tool.input}</pre>}
          {tool.output && <pre className="trace-pre trace-pre-out">{tool.output}</pre>}
        </div>
      )}
    </details>
  );
}

function ProcessTrace({ message, contextStats }: { message: ChatMessage; contextStats: { monitors: number; sources: number } }) {
  const tools = message.tools ?? [];
  const running = tools.some((tool) => tool.status === "running");
  const labels: string[] = [];
  for (const tool of tools) {
    const label = toolMeta(tool).label;
    if (!labels.includes(label)) labels.push(label);
    if (labels.length === 3) break;
  }
  const title = [message.thinking ? "思考" : "", ...labels].filter(Boolean).join(" · ");
  const context = message.context;
  const time = new Date(context?.at ?? message.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const monitors = context?.monitors ?? [];
  const sources = context?.sources ?? [];
  const memoryFiles = context?.memoryFiles ?? [];
  const gap = context?.sinceLastTurnMs;
  const gapLabel =
    typeof gap === "number" && gap > 0
      ? gap < 60_000
        ? "刚刚"
        : gap < 3_600_000
          ? `${Math.round(gap / 60_000)} 分钟前`
          : `${(gap / 3_600_000).toFixed(1)} 小时前`
      : "";
  return (
    <div className="trace">
      <details className="trace-context">
        <summary>
          <span aria-hidden>◷</span>
          <span>{time}</span>
          {gapLabel && <span className="trace-dot" aria-hidden>·</span>}
          {gapLabel && <span>{gapLabel}</span>}
          <span className="trace-dot" aria-hidden>·</span>
          <span>上下文注入</span>
          <span className="trace-dot" aria-hidden>·</span>
          <span>
            {monitors.length || contextStats.monitors} 个任务、{sources.length || contextStats.sources} 个来源
          </span>
          <span className="trace-chevron" aria-hidden />
        </summary>
        <div className="trace-context-body">
          {monitors.length > 0 && <p>任务：{monitors.join("、")}</p>}
          {sources.length > 0 && <p>来源：{sources.join("、")}</p>}
          {memoryFiles.length > 0 ? <p>记忆：{memoryFiles.join("、")}</p> : <p>记忆：本次没有注入长期记忆</p>}
        </div>
      </details>
      <details className="trace-group" open={running || undefined}>
        <summary>
          <span className="trace-ico" aria-hidden>{tools.length ? toolMeta(tools[0]).icon : "◌"}</span>
          <span className={`trace-title ${running ? "is-running" : ""}`}>{title || "思考"}</span>
          <span className="trace-chevron" aria-hidden />
        </summary>
        <div className="trace-body trace-group-body">
          {message.thinking && (
            <details className="trace-row trace-thinking">
              <summary>
                <span className="trace-line" aria-hidden />
                <span className="trace-ico" aria-hidden>◌</span>
                <span className="trace-label">思考</span>
                <span className="trace-detail">{message.thinking.replace(/\s+/g, " ").slice(0, 48)}</span>
                <span className="trace-meta"><span className="trace-chevron" aria-hidden /></span>
              </summary>
              <div className="trace-body">
                <div className="trace-thinking-text">{message.thinking}</div>
              </div>
            </details>
          )}
          {tools.map((tool) => (
            <TraceRow key={tool.id} tool={tool} />
          ))}
        </div>
      </details>
    </div>
  );
}

function MessageBubble({
  message,
  contextStats,
  probeNode,
}: {
  message: ChatMessage;
  contextStats: { monitors: number; sources: number };
  probeNode?: ReactNode;
}) {
  const isUser = message.role === "user";
  return (
    <div className={`message ${isUser ? "message-user" : "message-agent"}`}>
      {!isUser && <div className="message-mark" aria-label="Heron"><HeronGlyph /></div>}
      <div className="message-body">
        {!isUser && (message.thinking || (message.tools && message.tools.length > 0)) && (
          <ProcessTrace message={message} contextStats={contextStats} />
        )}
        {isUser ? (
          message.text.split("\n").map((line, index) => <p key={index}>{line || " "}</p>)
        ) : (
          <Markdown text={message.text} />
        )}
        {!isUser && probeNode}
      </div>
    </div>
  );
}

/**
 * What the empty conversation shows: where the data lives, which model is
 * answering, what is running, and what came in since the user last looked.
 * A blank panel with a tiny label is what makes an always-on agent feel dead.
 */
export interface HomeContext {
  user: string;
  workspace: string;
  providerLabel: string;
  model: string;
  runningTasks: number;
  activeMonitors: number;
  sources: number;
  recent: Array<{ id: string; title: string; status: string; monitor?: string; at: string }>;
  onOpenResults: () => void;
}

const HOME_STARTERS = [
  "盯 arXiv 上的新论文，讲清动机、方法和结果",
  "总结一下最近的关注任务结果",
  "现在有哪些任务在跑？用一句话说",
];

function ChatPanel({
  messages,
  streaming,
  pendingApprovals,
  contextStats,
  mentions,
  suggestion,
  home,
  sessionId,
  createdMonitors = [],
  createdStandaloneTasks = [],
  createdSchedules = [],
  onOpenMonitor,
  onOpenStandalone,
  probeEnabled,
  probeOutcomes,
  onSend,
  onSlash,
  onProbeResolved,
}: {
  messages: ChatMessage[];
  streaming: boolean;
  pendingApprovals: number;
  contextStats: { monitors: number; sources: number };
  mentions: Array<{ kind: string; label: string }>;
  suggestion: string;
  home: HomeContext;
  sessionId?: string;
  createdMonitors?: Monitor[];
  createdStandaloneTasks?: Task[];
  createdSchedules?: Array<{ id: string; instruction: string; timeOfDay: string }>;
  onOpenMonitor?: (id: string, tab?: MonitorSubTab) => void;
  onOpenStandalone?: () => void;
  /** False once the user dismissed profile probing, so old questions stay quiet. */
  probeEnabled: boolean;
  probeOutcomes: Record<string, ProfileProbeAction>;
  onSend: (text: string) => void;
  onSlash: (command: string) => void;
  onProbeResolved: (question: ProfileProbeQuestion, action: ProfileProbeAction) => void;
}) {
  const [input, setInput] = useState("");
  const [showJump, setShowJump] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Follow streaming output only while the user is already at the bottom.
  // Background bootstrap refreshes replace the message array, so scrolling
  // unconditionally would yank the user away from history every few seconds.
  const stickToBottomRef = useRef(true);

  const handleScroll = () => {
    const list = listRef.current;
    if (!list) return;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    stickToBottomRef.current = nearBottom;
    setShowJump((current) => (current === !nearBottom ? current : !nearBottom));
  };

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = list.scrollHeight;
  }, [messages, streaming]);

  const jumpToBottom = () => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
    stickToBottomRef.current = true;
    setShowJump(false);
  };

  const submit = () => {
    const text = input.trim();
    if (!text || streaming) return;
    setInput("");
    stickToBottomRef.current = true;
    setShowJump(false);
    if (text.startsWith("/")) {
      onSlash(text);
      return;
    }
    onSend(text);
  };
  const lastMessage = messages[messages.length - 1];
  const showCaret = streaming && lastMessage?.role === "assistant" && Boolean(lastMessage.text);
  // The probe only belongs to the current turn: once the user says something
  // newer, an unanswered old question stops being the active one.
  const lastUserIndex = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === "user") return index;
    }
    return -1;
  }, [messages]);
  const slashHint = input.trimStart().startsWith("/");
  const stats = useMemo(() => {
    let turns = 0;
    let toolCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    for (const message of messages) {
      if (message.role === "user") turns += 1;
      toolCalls += message.tools?.length ?? 0;
      inputTokens += message.usage?.inputTokens ?? 0;
      outputTokens += message.usage?.outputTokens ?? 0;
      costUsd += message.usage?.costUsd ?? 0;
    }
    return { turns, toolCalls, tokens: inputTokens + outputTokens, inputTokens, outputTokens, costUsd };
  }, [messages]);

  const trimmedStart = input.trimStart();
  // Only show slash autocomplete while still typing the command token (before the first space),
  // otherwise pressing Enter on `/pause MyMonitor` would overwrite the argument with `/pause `.
  const slashToken = trimmedStart.startsWith("/") && !/\s/.test(trimmedStart) ? trimmedStart : "";
  const slashMatches =
    !menuDismissed && slashToken ? SLASH_COMMANDS.filter((command) => command.name.startsWith(slashToken)) : [];
  const mentionMatch = !menuDismissed ? input.match(/(^|\s)@([^\s@]*)$/) : null;
  const mentionQuery = mentionMatch ? mentionMatch[2] : "";
  const mentionMatches = mentionMatch
    ? mentions.filter((item) => item.label.toLowerCase().includes(mentionQuery.toLowerCase())).slice(0, 8)
    : [];
  const menuLength = mentionMatches.length > 0 ? mentionMatches.length : slashMatches.length;
  const activeMenuIndex = Math.min(menuIndex, Math.max(0, menuLength - 1));

  const chooseSlash = (name: string) => {
    setInput(`${name.split(" ")[0]} `);
    setMenuIndex(0);
    inputRef.current?.focus();
  };

  const chooseMention = (label: string) => {
    setInput((previous) => previous.replace(/(^|\s)@([^\s@]*)$/, (_match, prefix: string) => `${prefix}@${label} `));
    setMenuIndex(0);
    inputRef.current?.focus();
  };

  const isEmpty = messages.length === 0;
  const hasDownstream =
    createdMonitors.length > 0 || createdStandaloneTasks.length > 0 || createdSchedules.length > 0;
  return (
    <section className={`chat-panel ${isEmpty ? "is-empty" : ""}`}>
      {!isEmpty && hasDownstream && (
        <div className="chat-lineage-bar" aria-label="本对话产生的任务">
          <span className="chat-lineage-label">本对话产生</span>
          <div className="provenance-bar">
            {createdMonitors.map((monitor) => (
              <button
                key={monitor.id}
                type="button"
                className="prov-chip prov-monitor"
                onClick={() => onOpenMonitor?.(monitor.id, "results")}
                title={`打开关注任务「${monitor.name}」`}
              >
                任务：{monitor.name} ↗
              </button>
            ))}
            {createdSchedules.map((schedule) => (
              <button
                key={schedule.id}
                type="button"
                className="prov-chip prov-schedule"
                onClick={() => onOpenStandalone?.()}
                title={schedule.instruction}
              >
                计划：{schedule.timeOfDay} {schedule.instruction.slice(0, 18)}
              </button>
            ))}
            {createdStandaloneTasks.slice(0, 4).map((task) => (
              <button
                key={task.id}
                type="button"
                className="prov-chip prov-trigger"
                onClick={() => onOpenStandalone?.()}
                title={task.title}
              >
                一次性：{task.title.slice(0, 18)}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="chat-scroll" ref={listRef} onScroll={handleScroll}>
        <div className="chat-inner">
          {!isEmpty && <div className="chat-day">你的 always-on workspace</div>}
          {messages.map((message, index) => {
            const probe = message.probe;
            const outcome = probe ? probeOutcomes[probe.id] : undefined;
            const showProbe = Boolean(probe) && probeEnabled && index > lastUserIndex;
            return (
              <MessageBubble
                key={message.id}
                message={message}
                contextStats={contextStats}
                probeNode={
                  showProbe && probe ? (
                    outcome ? (
                      <ProfileProbeResolved action={outcome} />
                    ) : (
                      <ProfileProbeCard question={probe} sessionId={sessionId} onResolved={onProbeResolved} />
                    )
                  ) : undefined
                }
              />
            );
          })}
          {showCaret && <div className="stream-caret" aria-hidden />}
        </div>
      </div>
      {showJump && (
        <button className="scroll-bottom" type="button" onClick={jumpToBottom}>
          回到底部
        </button>
      )}
      <div className={`composer-wrap ${isEmpty ? "is-home" : ""}`}>
        {isEmpty && (
          <div className="home-hero">
            <div className="brand-glyph large home-brand"><HeronGlyph /></div>
            <h1 className="home-wordmark">Heron</h1>
            <p className="home-lede">一直在，只关于你。盯着你关心的来源，挑出值得看的，把结果讲清楚。</p>
          </div>
        )}
        {!isEmpty && (
          <div className="composer-stats" aria-label="对话统计">
            <span>第 {stats.turns} 轮</span>
            <span className="stat-sep" aria-hidden>·</span>
            <span>工具 {stats.toolCalls} 次</span>
            <span className="stat-sep" aria-hidden>·</span>
            <span title={`输入 ${stats.inputTokens} / 输出 ${stats.outputTokens}`}>
              {formatTokens(stats.tokens)} tokens
            </span>
            {stats.costUsd > 0 && (
              <>
                <span className="stat-sep" aria-hidden>·</span>
                <span>≈${stats.costUsd.toFixed(4)}</span>
              </>
            )}
          </div>
        )}
        {pendingApprovals > 0 && (
          <div className="chat-pending">
            <span>
              有 {pendingApprovals} 条消息等你决定是否发送
            </span>
            <button
              className="primary-btn small"
              disabled={streaming}
              onClick={() => onSend("把待发送的消息都批准，然后告诉我结果")}
            >
              全部批准
            </button>
            <button
              className="ghost-btn small"
              disabled={streaming}
              onClick={() => onSend("把待发送的消息都拒绝")}
            >
              全部拒绝
            </button>
          </div>
        )}
        {mentionMatches.length > 0 && (
          <div className="mention-menu" role="listbox" aria-label="引用会话、任务或来源">
            <div className="mention-menu-head">引用</div>
            {mentionMatches.map((item, index) => (
              <button
                key={`${item.kind}:${item.label}`}
                className={`mention-item ${index === activeMenuIndex ? "active" : ""}`}
                role="option"
                aria-selected={index === activeMenuIndex}
                onMouseEnter={() => setMenuIndex(index)}
                onClick={() => chooseMention(item.label)}
              >
                <span className="mention-kind">{item.kind}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        )}
        {mentionMatches.length === 0 && slashMatches.length > 0 && (
          <div className="slash-hints" role="listbox" aria-label="可用指令">
            {slashMatches.map((command, index) => (
              <button
                key={command.name}
                className={`slash-hint ${index === activeMenuIndex ? "active" : ""}`}
                role="option"
                aria-selected={index === activeMenuIndex}
                onMouseEnter={() => setMenuIndex(index)}
                onClick={() => chooseSlash(command.name)}
              >
                <code>{command.name}</code>
                <span>{command.description}</span>
              </button>
            ))}
          </div>
        )}
        <div className={`composer ${streaming ? "is-busy" : ""}`}>
          <textarea
            ref={inputRef}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setMenuIndex(0);
              setMenuDismissed(false);
            }}
            onKeyDown={(event) => {
              // Never intercept Enter/Tab/Arrow while a CJK IME composition session is active.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (menuLength > 0 && event.key === "Escape") {
                event.preventDefault();
                setMenuDismissed(true);
                return;
              }
              if (event.key === "Tab" && !input && suggestion && menuLength === 0) {
                event.preventDefault();
                setInput(suggestion);
                return;
              }
              if (menuLength > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault();
                setMenuIndex((current) => {
                  const next = event.key === "ArrowDown" ? current + 1 : current - 1;
                  return (next + menuLength) % menuLength;
                });
                return;
              }
              if (menuLength > 0 && (event.key === "Enter" || event.key === "Tab")) {
                event.preventDefault();
                if (mentionMatches.length > 0) chooseMention(mentionMatches[activeMenuIndex].label);
                else chooseSlash(slashMatches[activeMenuIndex].name);
                return;
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !event.shiftKey)) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={input ? "" : suggestion || COMPOSER_HINT}
            rows={1}
            disabled={streaming}
          />
          <button className="send-btn" onClick={submit} disabled={streaming || !input.trim()} aria-label="发送">
            <Icon name="send" />
          </button>
        </div>
        {isEmpty && (
          <>
            <div className="home-context" aria-label="工作区与运行状态">
              <span className="ctx-chip" title={home.workspace}>
                <Icon name="folder" />
                {home.user}
              </span>
              <span className="ctx-chip">
                {home.providerLabel} · {home.model}
              </span>
              <span className={`ctx-chip ${home.runningTasks > 0 ? "is-live" : ""}`}>
                <span className="ctx-dot" aria-hidden />
                {home.runningTasks > 0 ? `${home.runningTasks} 个任务运行中` : "此刻空闲"}
              </span>
              <span className="ctx-chip muted">{home.sources} 个来源</span>
            </div>
            <div className="home-starters" aria-label="试试这些">
              {HOME_STARTERS.map((starter) => (
                <button key={starter} className="home-starter" onClick={() => onSend(starter)} disabled={streaming}>
                  {starter}
                </button>
              ))}
            </div>
            {home.recent.length > 0 && (
              <section className="home-recent" aria-label="最近结果">
                <div className="home-recent-head">
                  <span>最近结果</span>
                  <button className="text-btn" onClick={home.onOpenResults}>
                    全部 →
                  </button>
                </div>
                {home.recent.map((item) => (
                  <button key={item.id} className="home-recent-row" onClick={home.onOpenResults}>
                    <span className={`home-recent-dot ${item.status}`} aria-hidden />
                    <span className="home-recent-title">{item.title}</span>
                    <span className="home-recent-meta">
                      {item.monitor ? `${item.monitor} · ` : ""}
                      {relativeTime(item.at)}
                    </span>
                  </button>
                ))}
              </section>
            )}
          </>
        )}
        <div className="composer-hint">
          {suggestion && !input ? <>Tab 接受建议 · </> : null}
          Enter 发送 · Shift+Enter 换行 · / 调用指令 · @ 引用会话/任务/来源
        </div>
      </div>
    </section>
  );
}

function MonitorsModal({
  bootstrap,
  onClose,
  refresh,
  onOpenChat,
  onOpenFeishu,
}: {
  bootstrap: Bootstrap;
  onClose: () => void;
  refresh: () => void;
  onOpenChat: () => void;
  onOpenFeishu: () => void;
}) {
  const selectableSources = useMemo(
    () => bootstrap.state.sources.filter((source) => source.type !== "digest"),
    [bootstrap.state.sources],
  );
  const [monitorName, setMonitorName] = useState("");
  const [monitorIntent, setMonitorIntent] = useState("");
  const [monitorSources, setMonitorSources] = useState<string[]>(() =>
    selectableSources[0] ? [selectableSources[0].id] : [],
  );
  const validMonitorSources = useMemo(
    () => monitorSources.filter((id) => Boolean(id) && selectableSources.some((source) => source.id === id)),
    [monitorSources, selectableSources],
  );
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [webhookName, setWebhookName] = useState("");
  const [createError, setCreateError] = useState("");
  const [sourceError, setSourceError] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [webhookPlatform, setWebhookPlatform] = useState<WebhookPlatform>("webhook");
  const [webhookError, setWebhookError] = useState("");
  const [calendarName, setCalendarName] = useState("");
  const [calendarUrl, setCalendarUrl] = useState("");
  const [calendarError, setCalendarError] = useState("");
  const [templates, setTemplates] = useState<MonitorTemplate[]>([]);
  const [templateNotice, setTemplateNotice] = useState("");
  const [importNotice, setImportNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const webhookSources = bootstrap.state.sources.filter(
    (source) => PUSH_SOURCE_TYPES.has(source.type) && !source.config?.watch,
  );
  const previewVolume = validMonitorSources.some(
    (id) => bootstrap.state.sources.find((source) => source.id === id)?.type === "arxiv",
  )
    ? { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 }
    : { mode: "immediate", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 50 };

  const create = async () => {
    if (!monitorName.trim() || !monitorIntent.trim() || !validMonitorSources.length) return;
    setBusy(true);
    setCreateError("");
    try {
      await createMonitor(monitorName.trim(), monitorIntent.trim(), validMonitorSources);
      setMonitorName("");
      setMonitorIntent("");
      refresh();
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const addSource = async () => {
    if (!sourceName.trim()) {
      setSourceError("请填写来源名称。");
      return;
    }
    if (!/^https?:\/\//i.test(sourceUrl.trim())) {
      setSourceError("请填写合法的 http(s):// 订阅地址。");
      return;
    }
    setBusy(true);
    setSourceError("");
    try {
      await addRssSource(sourceName.trim(), sourceUrl.trim());
      setSourceName("");
      setSourceUrl("");
      refresh();
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const webhookUrl = (source: Source) => {
    const base = `${bootstrap.server.webhookBaseUrl}/api/hooks/${encodeURIComponent(source.id)}`;
    return source.config.secret ? `${base}?token=${encodeURIComponent(source.config.secret)}` : base;
  };

  const addWebhook = async () => {
    if (!webhookName.trim()) return;
    setBusy(true);
    setWebhookError("");
    try {
      await addWebhookSource(webhookName.trim(), webhookSecret.trim() || undefined, webhookPlatform);
      setWebhookName("");
      setWebhookSecret("");
      refresh();
    } catch (error) {
      setWebhookError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const addCalendar = async () => {
    if (!calendarName.trim()) {
      setCalendarError("请填写日历来源名称。");
      return;
    }
    if (!/^https?:\/\//i.test(calendarUrl.trim())) {
      setCalendarError("请填写合法的 http(s):// ICS 订阅地址。");
      return;
    }
    setBusy(true);
    setCalendarError("");
    try {
      await addCalendarSource(calendarName.trim(), calendarUrl.trim());
      setCalendarName("");
      setCalendarUrl("");
      refresh();
    } catch (error) {
      setCalendarError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void getTemplates()
      .then(setTemplates)
      .catch(() => setTemplates([]));
  }, []);

  const useTemplate = async (id: string) => {
    setBusy(true);
    setTemplateNotice("");
    try {
      const result = await applyTemplate(id);
      setTemplateNotice(`已创建「${result.monitor.name}」，现在开始关注了。`);
      refresh();
    } catch (error) {
      setTemplateNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 256 * 1024) {
      setImportNotice("文件太大（上限 256 KB）。");
      return;
    }
    setBusy(true);
    setImportNotice("");
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      const result = await importMonitor(parsed.bundle ?? parsed);
      setImportNotice(`已导入「${result.monitor.name}」，可在列表里查看或编辑。`);
      refresh();
    } catch (error) {
      setImportNotice(`导入失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal monitors-modal">
        <div className="modal-head">
          <div>
            <div className="modal-kicker">关注任务</div>
            <h2>关注任务</h2>
            <p className="modal-sub">每个任务独立启停，状态会保留；来源只是底层连接，不需要单独维护。</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </div>

        <div className="modal-body">
          <div className="config-note">
            每个关注任务都有自己的开关和状态，修改会保留到下次打开应用。先用一句话说明它在做什么；需要改细节点「编辑」，习惯直接改配置的展开「原始配置」。
          </div>
          <div className="monitor-list">
            {bootstrap.state.monitors.length === 0 ? (
              <div className="monitor-empty">还没有关注任务。用下面的表单，或在对话里说一句你要关注什么。</div>
            ) : (
              bootstrap.state.monitors.map((monitor) => (
                <MonitorConfigCard
                  key={monitor.id}
                  monitor={monitor}
                  sources={bootstrap.state.sources}
                  refresh={refresh}
                  onOpenChat={onOpenChat}
                />
              ))
            )}
          </div>
          {templates.length > 0 && (
            <div className="template-section">
              <div className="form-title">快速开始</div>
              <p className="form-hint">常用任务已经配好来源和判断标准，一键创建后还可以再编辑。</p>
              {templateNotice && <div className="view-notice">{templateNotice}</div>}
              <div className="template-grid" id="template-grid">
                {templates.map((template) => (
                  <article key={template.id} className="template-card">
                    <header>
                      <strong>{template.title}</strong>
                      <span className="template-tags">{template.tags.join(" · ")}</span>
                    </header>
                    <p>{template.description}</p>
                    <footer>
                      <span className="view-muted">{template.source.type === "arxiv" ? "arXiv" : "RSS"} · {template.source.name}</span>
                      <button className="ghost-btn small" disabled={busy} onClick={() => void useTemplate(template.id)}>
                        一键创建
                      </button>
                    </footer>
                  </article>
                ))}
              </div>
            </div>
          )}

          <div className="form-card import-card">
            <div className="form-title">导入分享的配置</div>
            <p className="form-hint">
              别人用「分享」导出的 JSON 文件，选进来就能复刻一个关注任务（只带配置，不带历史结果）。
            </p>
            <div className="form-row">
              <input type="file" accept="application/json,.json" onChange={(event) => void importFile(event)} disabled={busy} />
            </div>
            {importNotice && <div className="view-notice">{importNotice}</div>}
          </div>

          <div className="form-card">
            <div className="form-title">新建监督任务</div>
            <div className="form-hint">
              写清楚“关注什么、怎么判断、结果要什么样子”。默认有新内容就分析，每次最多 5 条；每条结果约 $0.003，每次条数随时可以改。
            </div>
            <div className="form-grid">
              <input placeholder="名称，例如 高引 + 开源代码" value={monitorName} onChange={(event) => setMonitorName(event.target.value)} />
              <textarea
                placeholder="你要什么？例如：只关注办公场景的 agent 论文，讲清动机/方法/结果；不相关就跳过。"
                value={monitorIntent}
                onChange={(event) => setMonitorIntent(event.target.value)}
                rows={3}
              />
              <div className="check-list">
                {bootstrap.state.sources.length === 0 ? (
                  <div className="check-empty">还没有来源。展开下方「添加 RSS / Atom 来源」先接入一个。</div>
                ) : (
                  bootstrap.state.sources
                    .filter((source) => source.type !== "digest")
                    .map((source) => (
                    <label
                      key={source.id}
                      className={`check-item source-check ${source.lastError ? "has-error" : ""}`}
                      title={source.lastError ? shortText(source.lastError, 160) : `上次检查：${source.lastChecked ? timeLabel(source.lastChecked) : "尚未检查"}`}
                    >
                      <input
                        type="checkbox"
                        checked={monitorSources.includes(source.id)}
                        onChange={(event) => {
                          setMonitorSources((current) =>
                            event.target.checked ? [...current, source.id] : current.filter((id) => id !== source.id),
                          );
                        }}
                      />
                      <span className={`source-health ${source.lastError ? "error" : "ok"}`} />
                      {source.name}
                      {source.lastError && <span className="source-error-chip">异常</span>}
                    </label>
                  ))
                )}
              </div>
              {bootstrap.state.sources.some((source) => source.type === "feishu" && source.config.watch) ? (
                <div className="form-hint">
                  飞书已接入：来源「飞书（实时监听）」在上面的勾选里，勾上就能盯着群里新消息。
                </div>
              ) : (
                <div className="form-hint">
                  想让 Heron 盯着飞书群的消息？
                  <button type="button" className="link-btn" onClick={onOpenFeishu}>
                    接入飞书机器人
                  </button>
                  （填 App ID / Secret 就行，长连接收事件，不需要公网地址）
                </div>
              )}
              <details className="config-preview">
                <summary>预览 config</summary>
                <JsonView
                  value={{
                    id: "<created automatically>",
                    name: monitorName.trim() || "<name>",
                    enabled: true,
                    sourceIds: validMonitorSources,
                    intent: monitorIntent.trim() || "<intent>",
                    createdAt: "<created automatically>",
                    volume: previewVolume,
                  }}
                  className="monitor-config"
                />
              </details>
              <button
                className="primary-btn"
                onClick={create}
                disabled={busy || !monitorName.trim() || !monitorIntent.trim() || !validMonitorSources.length}
              >
                <Icon name="plus" /> 创建关注任务
              </button>
              {createError && <div className="config-error" role="alert">{createError}</div>}
            </div>
            <details className="source-add">
              <summary>添加 RSS / Atom 来源</summary>
              <div className="source-add-body">
                <div className="form-row">
                  <input placeholder="名称，例如 Hugging Face Blog" value={sourceName} onChange={(event) => setSourceName(event.target.value)} />
                  <input placeholder="https://…/feed.xml" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} />
                  <button className="primary-btn" onClick={addSource} disabled={busy}>
                    <Icon name="plus" /> 添加
                  </button>
                </div>
                <div className="form-hint">来源是底层连接；更多信息源（高德、IMAP 邮箱、GitHub、Todoist、汇率、Steam 等 46 个插件）可在左侧「插件」页一键接入。</div>
                {sourceError && <div className="config-error" role="alert">{sourceError}</div>}
              </div>
            </details>
            <details className="source-add">
              <summary>添加 Calendar（ICS）来源</summary>
              <div className="source-add-body">
                <div className="form-row">
                  <input placeholder="名称，例如 团队日历" value={calendarName} onChange={(event) => setCalendarName(event.target.value)} />
                  <input placeholder="https://…/calendar.ics" value={calendarUrl} onChange={(event) => setCalendarUrl(event.target.value)} />
                  <button className="primary-btn" onClick={addCalendar} disabled={busy}>
                    <Icon name="plus" /> 添加
                  </button>
                </div>
                <div className="form-hint">公开或私密 ICS 订阅地址；事件会自动进入关注任务的处理流程。</div>
                {calendarError && <div className="config-error" role="alert">{calendarError}</div>}
              </div>
            </details>
            <details className="source-add">
              <summary>添加 Webhook / 应用事件来源</summary>
              <div className="source-add-body">
                <div className="form-row">
                  <input placeholder="名称，例如 飞书机器人事件" value={webhookName} onChange={(event) => setWebhookName(event.target.value)} />
                  <select
                    className="webhook-platform"
                    value={webhookPlatform}
                    onChange={(event) => setWebhookPlatform(event.target.value as WebhookPlatform)}
                    aria-label="Webhook 平台格式"
                  >
                    <option value="webhook">Generic</option>
                    <option value="feishu">Feishu</option>
                    <option value="slack">Slack</option>
                    <option value="email">Email</option>
                    <option value="wecom">WeCom</option>
                    <option value="dingtalk">DingTalk</option>
                    <option value="ruliu">Ruliu</option>
                  </select>
                  <input
                    placeholder="Token（可选；飞书验证 token 可填这里，留空自动生成）"
                    value={webhookSecret}
                    onChange={(event) => setWebhookSecret(event.target.value)}
                  />
                  <button className="primary-btn" onClick={addWebhook} disabled={busy || !webhookName.trim()}>
                    <Icon name="plus" /> 生成 Webhook 地址
                  </button>
                </div>
                <div className="form-hint">
                  JSON POST。预设支持飞书/Slack/Email/WeCom/DingTalk/Ruliu；实时 IMAP 邮箱、高德、钉钉/企业微信/Telegram/Slack 双向应用等可在左侧「插件」页直接接入。外部服务推送需配置 PUBLIC_BASE_URL。
                </div>
                {webhookError && <div className="config-error" role="alert">{webhookError}</div>}
                {webhookSources.length > 0 && (
                  <div className="webhook-list">
                    {webhookSources.map((source) => (
                      <div className="webhook-row" key={source.id}>
                        <div className="webhook-name">
                          {source.name}
                          <span className="webhook-kind">{pushSourceLabel(source.type)}</span>
                        </div>
                        <code className="webhook-url">{webhookUrl(source)}</code>
                        <button
                          className="text-btn"
                          onClick={() => void navigator.clipboard?.writeText(webhookUrl(source))}
                        >
                          复制
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {webhookSources.some((source) => source.type !== "webhook") && (
                  <div className="form-hint">
                     平台型来源（Feishu / Slack / WeCom / DingTalk / Ruliu / Email）同样使用上面的地址：填到对应开放平台的事件订阅里。
                    地址默认是本机 127.0.0.1，外部服务访问需要配置 PUBLIC_BASE_URL 或隧道。
                  </div>
                )}
              </div>
            </details>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * First-run interview.
 *
 * A personal agent that knows nothing about you is just a chat box. These
 * answers go to two different places on purpose: the name/timezone become the
 * Heron-level identity (the fallback when an app has no name for you), the rest
 * becomes USER.md, which is what actually shapes its judgement.
 */
/**
 * The first-run interview, as a conversation instead of a form.
 *
 * Scripted server-side (so it works without a model, never wanders, and saves
 * each answer as it is given); rendered here with the same bubbles and composer
 * as the normal chat, so it feels like talking to Heron rather than filling in a
 * profile. Everything recorded is editable afterwards in Settings → 我的资料.
 */
function OnboardingChat({ onDone }: { onDone: () => void }) {
  const [view, setView] = useState<OnboardingView | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    getOnboarding()
      .then((next) => {
        if (alive) setView(next);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [view]);

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    setInput("");
    try {
      const next = await answerOnboarding(text);
      setView(next);
    } catch (err) {
      setInput(text);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const skipAll = async () => {
    setBusy(true);
    try {
      await skipOnboarding();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const history = view?.history ?? [];

  return (
    <main className="main-single">
      <div className="chat-panel">
        <div className="chat-scroll" ref={listRef}>
          <div className="chat-inner">
            <div className="chat-day">第一次见面</div>
            {history.map((message, index) => (
              <div key={index} className={`message ${message.role === "user" ? "message-user" : "message-agent"}`}>
                {message.role === "agent" && <div className="message-mark" aria-label="Heron"><HeronGlyph /></div>}
                <div className="message-body">
                  {message.role === "agent" ? <Markdown text={message.text} /> : <p>{message.text}</p>}
                </div>
              </div>
            ))}
            {busy && <div className="stream-caret" aria-hidden />}
          </div>
        </div>
        {error && <div className="banner error">{error}</div>}
        <div className="composer-wrap">
          {view?.done ? (
            <div className="composer-hint" style={{ pointerEvents: "auto", textAlign: "center" }}>
              <button className="primary-btn" onClick={onDone} disabled={busy}>
                开始使用
              </button>
            </div>
          ) : (
            <>
              <div className="composer">
                <textarea
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  placeholder={view?.question?.optional ? "回答，或者回「跳过」" : "回答后按 Enter"}
                  rows={1}
                  disabled={busy}
                />
                <button className="send-btn" onClick={() => void send()} disabled={busy || !input.trim()} aria-label="发送">
                  <Icon name="send" />
                </button>
              </div>
              <button className="text-btn" style={{ pointerEvents: "auto" }} onClick={() => void skipAll()} disabled={busy}>
                整个先跳过
              </button>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

/**
 * "我的资料": everything the agent believes about its owner, editable.
 *
 * The interview records as it goes; this is the review surface. It reads the
 * same USER.md the prompts use, so editing here changes behaviour on the next
 * turn — and each change is versioned by the memory layer.
 */
/**
 * "我的资料": everything the agent believes about its owner, editable.
 *
 * The interview records as it goes; this is the review surface. It reads the
 * same USER.md the prompts use, so editing here changes behaviour on the next
 * turn — and each change is versioned by the memory layer.
 */
function ProfileEditor({ refresh, reloadKey = 0 }: { refresh: () => void; reloadKey?: number }) {
  const [memory, setMemory] = useState<MemoryDoc | null>(null);
  const [editing, setEditing] = useState<{ dimension: string; line: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    try {
      setMemory(await getMemory());
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void load();
  }, [reloadKey]);

  const save = async () => {
    if (!editing || !editing.text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await updateMemoryEntry(editing.dimension, editing.line, editing.text.trim());
      setEditing(null);
      await load();
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (entry: MemoryEntry) => {
    setBusy(true);
    setError("");
    try {
      await deleteMemoryEntry(entry.dimension, entry.line);
      await load();
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-block" id="profile-settings">
      <div className="settings-block-head">
        <strong>我的资料</strong>
        <small>Heron 记下的、关于你的事。改完下一条消息就生效；也可以在对话里说「记一下……」。</small>
      </div>
      {!memory && <div className="settings-note">读取中…</div>}
      {memory?.entries.length === 0 && <div className="settings-note">还没有任何记录。</div>}
      {memory?.dimensions.map((dimension) => {
        const entries = (memory.entries ?? []).filter((entry) => entry.dimension === dimension.id);
        if (!entries.length) return null;
        return (
          <div key={dimension.id} className="settings-subblock">
            <div className="settings-block-head">
              <strong>{dimension.title}</strong>
            </div>
            {entries.map((entry) => {
              const isEditing = editing?.dimension === entry.dimension && editing.line === entry.line;
              return isEditing ? (
                <div key={`${entry.dimension}:${entry.line}`} className="settings-entry">
                  <input
                    value={editing.text}
                    onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void save();
                      if (event.key === "Escape") setEditing(null);
                    }}
                    autoFocus
                  />
                  <div className="settings-actions">
                    <button className="text-btn" disabled={busy || !editing.text.trim()} onClick={() => void save()}>
                      保存
                    </button>
                    <button className="text-btn" onClick={() => setEditing(null)}>
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div key={`${entry.dimension}:${entry.line}`} className="settings-entry">
                  <p>{entry.text}</p>
                  <div className="settings-actions">
                    <button
                      className="text-btn"
                      onClick={() => setEditing({ dimension: entry.dimension, line: entry.line, text: entry.text })}
                    >
                      编辑
                    </button>
                    <button className="text-btn danger" disabled={busy} onClick={() => void remove(entry)}>
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
      {error && <div className="config-error" role="alert">{error}</div>}
    </section>
  );
}

/** The agent has to know who it works for; this is the one place that says so. */
/**
 * Heron-level identity: what to call the owner and their timezone.
 *
 * App-specific names (what Feishu shows, how to prove that account is theirs)
 * live in that app's own block — this one deliberately says nothing about Feishu
 * so the two sections cannot restate each other.
 */
function OwnerSettings({
  bootstrap,
  refresh,
  onProfileChanged,
}: {
  bootstrap: Bootstrap;
  refresh: () => void;
  onProfileChanged?: () => void;
}) {
  const owner = bootstrap.settings.owner;
  const account = bootstrap.settings.account;
  const [name, setName] = useState(owner?.name ?? "");
  const [timezone, setTimezone] = useState(owner?.timezone ?? "");
  const [busy, setBusy] = useState<"" | "save" | "card" | "unbind">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const save = async () => {
    setBusy("save");
    setError("");
    try {
      await saveOwner({ name: name.trim(), timezone: timezone.trim() });
      setNote("已保存，之后的对话和任务都会按这个来。");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const exportCard = async () => {
    setBusy("card");
    setError("");
    try {
      const card = await exportIdentity();
      const blob = new Blob([JSON.stringify(card, null, 2)], { type: "application/json" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `heron-identity-${card.account.username}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(href);
      setNote("身份卡已导出（不含 API Key 与应用 Secret）。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const importCard = async (file: File) => {
    setBusy("card");
    setError("");
    try {
      const card = JSON.parse(await file.text()) as unknown;
      const imported = await importIdentity(card, true);
      setName(imported.name ?? "");
      setTimezone(imported.timezone ?? "");
      setNote("身份卡已导入：称呼、时区、绑定与画像都已覆盖。");
      onProfileChanged?.();
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const removeBinding = async (kind: Parameters<typeof unbindOwnerIdentity>[0], id: string) => {
    if (busy) return;
    setBusy("unbind");
    setError("");
    try {
      await unbindOwnerIdentity(kind, id);
      setNote("已移除该外部身份绑定。");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const bindings = owner?.bindings ?? [];

  return (
    <section className="settings-block" id="owner-settings">
      <div className="settings-block-head">
        <strong>我是谁</strong>
        <small>Heron 层面的身份。飞书里的名字和验证在下面「飞书 / Lark」里。</small>
      </div>

      <div className="settings-row">
        <label htmlFor="owner-name">称呼</label>
        <input id="owner-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 老王" autoComplete="off" />
      </div>
      <div className="settings-row">
        <label htmlFor="owner-timezone">时区</label>
        <input
          id="owner-timezone"
          value={timezone}
          onChange={(event) => setTimezone(event.target.value)}
          placeholder="Asia/Shanghai（可留空，按本机时区）"
          autoComplete="off"
        />
      </div>
      <div className="settings-row">
        <label>本地账号</label>
        <span className="settings-value">
          {account ? `${account.username} · ${account.userId.slice(0, 12)}…` : "本地账号"}
        </span>
      </div>
      <div className="settings-row">
        <label>已绑定</label>
        <div className="settings-chips">
          {bindings.length === 0 && <span className="settings-note">还没有绑定外部身份</span>}
          {bindings.map((binding) => (
            <span key={`${binding.kind}:${binding.id}`} className="settings-chip">
              {binding.kind === "feishu" ? "飞书" : binding.kind === "email" ? "邮箱" : binding.kind}·
              {binding.displayName || binding.label || binding.id}
              <em>{binding.verified ? "已验证" : "未验证"}</em>
              <button
                className="text-btn"
                disabled={busy !== ""}
                onClick={() => void removeBinding(binding.kind, binding.id)}
              >
                移除
              </button>
            </span>
          ))}
        </div>
      </div>

      <div className="settings-actions">
        <button className="primary-btn" disabled={busy !== ""} onClick={() => void save()}>
          {busy === "save" ? "保存中…" : "保存"}
        </button>
        <button className="secondary-btn" disabled={busy !== ""} onClick={() => void exportCard()}>
          导出身份卡
        </button>
        <label className="secondary-btn settings-file">
            导入身份卡
          <input
            type="file"
            accept="application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importCard(file);
              event.target.value = "";
            }}
          />
        </label>
      </div>
      {note && <div className="settings-note">{note}</div>}
      {error && <div className="config-error" role="alert">{error}</div>}
    </section>
  );
}

/** Feishu is configured once and then runs as a standing capability. */
/**
 * Feishu connection + this person's Feishu identity, in one block.
 *
 * Credentials configure the app; the sub-block below binds the human behind it
 * (claim, then prove with a code) so Heron knows who "@me" is in a group.
 */
function FeishuSettings({ bootstrap, refresh }: { bootstrap: Bootstrap; refresh: () => void }) {
  const status = bootstrap.settings.feishu;
  const owner = bootstrap.settings.owner;
  const recent = bootstrap.settings.recentSender;
  const pending = bootstrap.settings.pendingVerify;
  const binding = owner?.bindings?.find((item) => item.kind === "feishu");

  const [appId, setAppId] = useState(status?.appId ?? "");
  const [secret, setSecret] = useState("");
  const [chatId, setChatId] = useState(status?.defaultChatId ?? "");
  const [mode, setMode] = useState<"auto" | "ws" | "poll">(status?.mode ?? "auto");
  const [chats, setChats] = useState<Array<{ chatId: string; name: string }> | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | "chats" | "poll" | "diagnose" | "identity" | "">("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const run = async (kind: "save" | "test" | "chats" | "poll" | "diagnose" | "identity", work: () => Promise<string>) => {
    setBusy(kind);
    setError("");
    try {
      setMessage(await work());
    } catch (err) {
      setMessage("");
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const transport =
    status?.transport === "ws"
      ? status.connected
        ? "长连接已连接"
        : "长连接连接中"
      : status?.transport === "poll"
        ? `轮询中（${status.chats} 个会话）`
         : "监听已关闭";

  return (
    <section className="settings-block" id="feishu-settings">
      <div className="settings-block-head">
        <strong>飞书 / Lark</strong>
        <small>
          {status?.configured ? `已配置 ${status.appId ?? ""} · ${transport}` : "未配置：填开放平台「凭证与基础信息」里的 App ID / App Secret"}
        </small>
      </div>

      <div className="settings-row">
        <label htmlFor="feishu-app-id">App ID</label>
        <input id="feishu-app-id" value={appId} onChange={(event) => setAppId(event.target.value)} placeholder="cli_..." autoComplete="off" />
      </div>
      <div className="settings-row">
        <label htmlFor="feishu-secret">App Secret</label>
        <input
          id="feishu-secret"
          type="password"
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          placeholder={status?.hasSecret ? "已保存；留空则不修改" : "App Secret"}
          autoComplete="off"
        />
      </div>
      <div className="settings-row">
        <label htmlFor="feishu-chat">默认会话</label>
        {chats && chats.length > 0 ? (
          <select id="feishu-chat" value={chatId} onChange={(event) => setChatId(event.target.value)}>
            <option value="">不设默认会话</option>
            {chats.map((chat) => (
              <option key={chat.chatId} value={chat.chatId}>
                {chat.name || chat.chatId}
              </option>
            ))}
          </select>
        ) : (
          <input
            id="feishu-chat"
            value={chatId}
            onChange={(event) => setChatId(event.target.value)}
            placeholder="oc_...（留空则用第一个会话）"
            autoComplete="off"
          />
        )}
      </div>
      <div className="settings-row">
        <label htmlFor="feishu-mode">事件传输</label>
        <select id="feishu-mode" value={mode} onChange={(event) => setMode(event.target.value as "auto" | "ws" | "poll")}>
          <option value="auto">自动（优先长连接，失败回退轮询）</option>
          <option value="ws">只用长连接</option>
          <option value="poll">只用轮询</option>
        </select>
      </div>

      <div className="settings-actions">
        <button
          className="primary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("save", async () => {
              const saved = await saveFeishuConfig({
                appId: appId.trim(),
                defaultChatId: chatId.trim(),
                mode,
                ...(secret.trim() ? { appSecret: secret.trim() } : {}),
              });
              setSecret("");
              refresh();
              return saved.configured ? "已保存，监听立即生效。" : "已保存；还需要 App ID 和 App Secret 才能连上。";
            })
          }
        >
          {busy === "save" ? "保存中…" : "保存配置"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("test", async () => {
              const result = await testFeishu();
              return result.ok
                 ? `连通：机器人「${result.bot ?? "?"}」，可见 ${result.chats ?? 0} 个会话。`
                 : `连接失败：${result.error ?? "未知错误"}`;
            })
          }
        >
          {busy === "test" ? "测试中…" : "测试连接"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("diagnose", async () => {
              const diagnosis = await diagnoseFeishu();
              return diagnosis.canReadMessages
                 ? `权限正常：机器人「${diagnosis.bot ?? "?"}」可以读消息（${diagnosis.chats} 个会话）。`
                 : `权限不足：${diagnosis.error ?? diagnosis.hint ?? "读不到消息"}`;
            })
          }
        >
          {busy === "diagnose" ? "检查中…" : "检查权限"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("chats", async () => {
              const list = await getFeishuChats();
              setChats(list);
              return list.length ? `读到 ${list.length} 个会话，选一个作为默认。` : "机器人还不在任何会话里。";
            })
          }
        >
          {busy === "chats" ? "读取中…" : "读取会话"}
        </button>
        <button
          className="secondary-btn"
          disabled={busy !== ""}
          onClick={() =>
            run("poll", async () => {
              const result = await pollFeishu();
              refresh();
              return `已拉取 ${result.chats} 个会话，新增 ${result.newMessages} 条消息。`;
            })
          }
        >
          {busy === "poll" ? "拉取中…" : "立即拉取"}
        </button>
      </div>
      {message && <div className="settings-note">{message}</div>}
      {error && <div className="config-error" role="alert">{error}</div>}
      {status?.lastError && <div className="settings-note">最近错误：{status.lastError}</div>}

      <div className="settings-subblock">
        <div className="settings-block-head">
          <strong>我的飞书身份</strong>
          <small>绑定后 Heron 才知道群里哪句话是你说的、谁在 @ 你。</small>
        </div>
        <div className="settings-row">
          <label>当前绑定</label>
          <span className="settings-value">
            {binding
              ? `${binding.displayName || binding.label || binding.id} · ${binding.verified ? "已验证" : "未验证（仅认领）"}`
              : "未绑定"}
          </span>
        </div>
        {pending ? (
          <div className="settings-row">
            <label>验证码</label>
            <div className="settings-verify">
              <span className="settings-code">{pending.code}</span>
              <span className="settings-note">在飞书里私聊机器人，把这 6 位数字发过去（10 分钟内有效）</span>
              <button
                className="text-btn"
                onClick={async () => {
                  await cancelFeishuVerification();
                  refresh();
                }}
              >
                取消验证
              </button>
            </div>
          </div>
        ) : (
          <div className="settings-actions">
            {recent?.openId && !binding && (
              <button
                className="secondary-btn"
                disabled={busy !== ""}
                onClick={() =>
                  run("identity", async () => {
                    await saveOwner({ feishuOpenId: recent.openId, displayName: recent.name });
                    refresh();
                    return `已认领「${recent.name ?? recent.openId}」，建议再点「验证飞书身份」确认是你本人。`;
                  })
                }
              >
                {busy === "identity" ? "认领中…" : `认领最近发言人（${recent.name ?? "未知"}）`}
              </button>
            )}
            <button
              className="secondary-btn"
              disabled={busy !== ""}
              onClick={() =>
                run("identity", async () => {
                  const created = await startFeishuVerification();
                  refresh();
                  return `验证码 ${created.code} 已生成，10 分钟内有效。`;
                })
              }
            >
              验证飞书身份
            </button>
          </div>
        )}
        {binding && (
          <button
            className="text-btn danger"
            disabled={busy !== ""}
            onClick={() =>
              void run("identity", async () => {
                await unbindOwnerIdentity("feishu", binding.id);
                refresh();
                return "已解除飞书身份绑定。";
              })
            }
          >
            解除飞书绑定
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * "定时询问": every K user turns Heron asks one multiple-choice question about
 * the owner and folds the answer into 我的资料. The switch lives here so the
 * in-chat 关闭询问 button always has a documented way back.
 */
function ProfileProbeSettings({ status, refresh }: { status?: ProfileProbeStatus; refresh: () => void }) {
  const enabled = status?.enabled ?? true;
  const currentK = status?.everyK ?? 5;
  const [enabledDraft, setEnabledDraft] = useState(enabled);
  const [kDraft, setKDraft] = useState(String(currentK));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setEnabledDraft(enabled);
    setKDraft(String(currentK));
  }, [enabled, currentK]);

  const save = async (patch: { enabled?: boolean; everyK?: number }, message: string) => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await updateProfileProbeConfig(patch);
      setNote(message);
      refresh();
    } catch (err) {
      setEnabledDraft(enabled);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const parsedK = Number(kDraft);
  const kValid = Number.isInteger(parsedK) && parsedK >= 2 && parsedK <= 50;
  const kDirty = kValid && parsedK !== currentK;

  return (
    <section className="settings-block" id="profile-probe-settings">
      <div className="settings-block-head">
        <strong>画像询问</strong>
        <small>每隔 K 轮对话问一个关于你的选择题，用来完善用户画像。答案只写进「我的资料」，也可以随时关掉。</small>
      </div>
      <div className="settings-row">
        <label>启用</label>
        <div className="settings-actions">
          <button
            type="button"
            className={`toggle ${enabledDraft ? "on" : ""}`}
            aria-pressed={enabledDraft}
            aria-label={enabledDraft ? "关闭画像询问" : "开启画像询问"}
            disabled={busy}
            onClick={() => {
              const next = !enabledDraft;
              setEnabledDraft(next);
              void save({ enabled: next }, next ? "已开启画像询问。" : "已关闭画像询问，之后可随时重新开启。");
            }}
          >
            <span />
          </button>
          <span className="settings-value">
            {enabledDraft ? "开启：合适的时候会问一个选择题" : "关闭：对话里不再出现询问"}
          </span>
          {!enabledDraft && (
            <button
              className="secondary-btn"
              disabled={busy}
              onClick={() => {
                setEnabledDraft(true);
                void save({ enabled: true }, "已重新开启画像询问。");
              }}
            >
              重新开启
            </button>
          )}
        </div>
      </div>
      <div className="settings-row">
        <label htmlFor="profile-probe-k">间隔 K</label>
        <div className="settings-actions">
          <input
            id="profile-probe-k"
            type="number"
            min={2}
            max={50}
            value={kDraft}
            onChange={(event) => setKDraft(event.target.value)}
            disabled={busy || !enabledDraft}
            style={{ width: 88 }}
          />
          <span className="settings-note">每隔 K 轮对话问一个关于你的选择题，用来完善用户画像（2–50，默认 5）。</span>
          {!kValid && kDraft.trim() !== "" && <span className="settings-note">K 需为 2–50 的整数。</span>}
          {kDirty && (
            <button
              className="secondary-btn"
              disabled={busy}
              onClick={() => void save({ everyK: parsedK }, `已改为每 ${parsedK} 轮询问一次。`)}
            >
              保存间隔
            </button>
          )}
        </div>
      </div>
      {status && status.enabled && !status.askable && (
        <div className="settings-note">
          当前没有可用模型，暂时无法生成问题{status.disabledReason ? `（${status.disabledReason}）` : ""}。
        </div>
      )}
      {status && !status.enabled && status.disabledReason && (
        <div className="settings-note">关闭原因：{status.disabledReason}</div>
      )}
      {status && (
        <div className="settings-note">
          已回答 {status.answered} · 已跳过 {status.skipped} · 已关闭 {status.dismissed}
          {status.lastAskedAt ? ` · 上次询问 ${relativeTime(status.lastAskedAt)}` : ""}
        </div>
      )}
      {note && <div className="settings-note">{note}</div>}
      {error && (
        <div className="config-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

function SettingsModal({
  bootstrap,
  username,
  onClose,
  onLogout,
  onSwitchAccount,
  refresh,
  embedded = false,
  focus,
}: {
  bootstrap: Bootstrap;
  username: string;
  onClose: () => void;
  onLogout: () => void;
  onSwitchAccount: () => void;
  refresh: () => void;
  embedded?: boolean;
  focus?: "feishu";
}) {
  useEffect(() => {
    if (focus !== "feishu") return;
    const target = document.getElementById("feishu-settings");
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focus]);
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState(bootstrap.settings.provider);
  const [model, setModel] = useState(bootstrap.settings.model);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [profileVersion, setProfileVersion] = useState(0);
  const lastSettingsRef = useRef({ provider: bootstrap.settings.provider, model: bootstrap.settings.model });
  useEffect(() => {
    const prev = lastSettingsRef.current;
    if (prev.provider === bootstrap.settings.provider && prev.model === bootstrap.settings.model) return;
    lastSettingsRef.current = { provider: bootstrap.settings.provider, model: bootstrap.settings.model };
    setProvider(bootstrap.settings.provider);
    setModel(bootstrap.settings.model);
  }, [bootstrap.settings.provider, bootstrap.settings.model]);
  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, onClose]);
  const providerInfo =
    bootstrap.settings.providers.find((item) => item.id === provider) ??
    bootstrap.settings.providers[0];
  const isCurrentProvider = provider === bootstrap.settings.provider;
  const hasSavedKey = isCurrentProvider && bootstrap.settings.hasKey;

  const save = async () => {
    setBusy(true);
    setSaveError("");
    try {
      await saveSettings({ apiKey: apiKey.trim() || undefined, provider, model });
      onClose();
      refresh();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const clearSavedKey = async () => {
    if (busy) return;
    setBusy(true);
    setSaveError("");
    try {
      await saveSettings({ clearKey: true, provider });
      setApiKey("");
      refresh();
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={embedded ? "embedded-view settings-embedded" : "modal-backdrop"}
      onMouseDown={embedded ? undefined : (event) => event.target === event.currentTarget && onClose()}
    >
      <div className={embedded ? "settings-shell" : "modal settings-modal"}>
        <div className="modal-head">
          <div>
            <div className="modal-kicker">Settings</div>
            <h2>模型与运行</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body form-grid">
          <section className="settings-block">
            <div className="settings-block-head">
              <strong>当前用户</strong>
              <small>数据保存在本地 data/users/{username}/ 目录；退出后回到登录页。</small>
            </div>
            <div className="settings-row">
              <label>账号</label>
              <div className="settings-actions">
                <strong>{username}</strong>
                <button className="text-btn" onClick={onSwitchAccount}>
                  切换账号
                </button>
                <button className="text-btn danger" onClick={onLogout}>
                  退出登录
                </button>
              </div>
            </div>
          </section>
          <section className="settings-block">
            <div className="settings-block-head">
              <strong>模型</strong>
              <small>对话和后台任务都用它。Key 存在本地 data/config.json（已 gitignore），后续改用 OS Keychain。</small>
            </div>
            <div className="settings-row">
              <label htmlFor="settings-provider">Provider</label>
              <select
                id="settings-provider"
                value={provider}
                onChange={(event) => {
                  const next = bootstrap.settings.providers.find((item) => item.id === event.target.value);
                  setProvider(event.target.value);
                  if (next) setModel(next.models[0]);
                }}
              >
                {bootstrap.settings.providers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="settings-row">
              <label htmlFor="settings-key">{providerInfo?.label ?? provider} Key</label>
              <input
                id="settings-key"
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={hasSavedKey ? "已配置；留空则不修改" : provider === "deepseek" ? "sk-..." : "sk-ant-..."}
                autoComplete="off"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="settings-model">模型</label>
              <select id="settings-model" value={model} onChange={(event) => setModel(event.target.value)}>
                {(providerInfo?.models ?? bootstrap.settings.models).map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </div>
          </section>
          <OwnerSettings
            bootstrap={bootstrap}
            refresh={refresh}
            onProfileChanged={() => setProfileVersion((version) => version + 1)}
          />
          <ProfileEditor refresh={refresh} reloadKey={profileVersion} />
          <ProfileProbeSettings status={bootstrap.settings.profileProbe} refresh={refresh} />
          <FeishuSettings bootstrap={bootstrap} refresh={refresh} />
          {saveError && <div className="config-error" role="alert">保存失败：{saveError}</div>}
          <div className="modal-foot">
            {hasSavedKey && (
              <button
                className="text-btn danger"
                disabled={busy}
                onClick={() => void clearSavedKey()}
              >
                清除 Key
              </button>
            )}
            <div className="spacer" />
            <button className="secondary-btn" onClick={onClose}>
              取消
            </button>
            <button className="primary-btn" onClick={save} disabled={busy}>
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Login = registration: no password, the username IS the local identity. */
function LoginScreen({ onDone, initial }: { onDone: (username: string) => void; initial?: string }) {
  const [value, setValue] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    const username = value.trim();
    if (!username || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await login(username);
      onDone(result.username);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="boot-screen login-screen">
      <div className="brand-glyph large"><HeronGlyph /></div>
      <h1>Heron</h1>
      <p>输入用户名即可，未注册会自动创建</p>
      <form
        className="login-card"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="用户名"
          aria-label="用户名"
          autoComplete="username"
          maxLength={32}
          autoFocus
        />
        <button className="primary-btn" type="submit" disabled={busy || !value.trim()}>
          {busy ? "进入中…" : "进入 / 注册"}
        </button>
      </form>
      {error && <p className="login-error">{error}</p>}
      <p className="login-hint">
        支持中文、字母、数字、下划线和短横线，1-32 个字符。数据只保存在本机，并按用户目录隔离。
      </p>
    </div>
  );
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
              : "目前还没有监督任务。",
          );
          return;
        case "/pause":
        case "/resume": {
          if (!argument) {
            push(`用法：${command} <监督任务名称>。可用：${monitors.map((monitor) => monitor.name).join("、") || "（没有）"}`);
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
  const failedLastHour = bootstrap?.system?.queue.failedLastHour ?? 0;
  const opsBadge = pendingApprovals + failedLastHour;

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
            onClick={() => setView("ops")}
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
          briefingPeriod={briefingPeriod}
          monitors={bootstrap.state.monitors}
          tasks={tasks}
          schedules={bootstrap.state.schedules}
          sessions={bootstrap.state.sessions}
          chatSessions={bootstrap.state.chatSessions}
          activeChatId={chatSessionId}
          resultCounts={resultCounts}
          inboxCount={bootstrap.system?.events.total ?? 0}
          seen={seen}
          onSelectChat={(id) => void openChat(id)}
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
          onOpenOps={() => setView("ops")}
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

          {view === "evolution" && <EvolutionView onOpenPlugins={() => setView("plugins")} />}

          {view === "ops" && (
            <OpsModal
              embedded
              bootstrap={bootstrap}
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
      {modal === "digest" && <DigestModal onClose={() => setModal(null)} />}
      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        items={
          [
            { id: "nav-chat", group: "导航", label: "回到对话编排器", hint: "实时问答与任务派发", keywords: "chat 对话", action: () => setView("chat") },
            { id: "act-new-chat", group: "操作", label: "新建对话", hint: "开启一段全新会话", keywords: "new chat", action: () => void newChat() },
            { id: "nav-daily", group: "简报", label: "打开日报（每日摘要）", hint: "按天查看结果汇总与导出", keywords: "digest daily 日报 摘要", action: () => { setBriefingPeriod("day"); setView("briefing"); } },
            { id: "nav-weekly", group: "简报", label: "打开周报（每周汇总）", hint: "查看本周趋势、分布与收藏精选", keywords: "weekly 周报 汇总 趋势", action: () => { setBriefingPeriod("week"); setView("briefing"); } },
            { id: "nav-saved", group: "导航", label: "收藏夹", hint: "查看已收藏的高价值结果", keywords: "saved bookmarks", action: () => setView("saved") },
            { id: "nav-plugins", group: "Agent 能力", label: "插件中心（46 个内置插件）", hint: "热插拔信息源与工具授权", keywords: "plugin 插件 amap imap todoist", action: () => setView("plugins") },
            { id: "nav-evolution", group: "Agent 能力", label: "自进化（RSI）", hint: "查看与合入实验提案", keywords: "evolution rsi", action: () => setView("evolution") },
            { id: "nav-ops", group: "系统", label: "运行台（Ops）", hint: "队列、定时器、审计与指标", keywords: "ops metrics", action: () => setView("ops") },
            { id: "nav-settings", group: "系统", label: "设置与记忆画像", hint: "API Key、USER.md 与偏好", keywords: "settings memory", action: () => openSettings() },
            { id: "nav-inbox", group: "任务", label: "全部收件箱", hint: "查看所有来源捕获的原始事件", keywords: "inbox events", action: () => setView("inbox") },
            { id: "nav-results", group: "任务", label: "全部结果", hint: "查看已完成的 Worker 交付报告", keywords: "results tasks", action: () => { setResultMonitorFilter("all"); setView("results"); } },
            { id: "act-theme", group: "外观", label: "切换浅色 / 深色 / 自动主题", hint: `当前：${theme}`, keywords: "theme dark light 主题", action: cycleTheme },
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
