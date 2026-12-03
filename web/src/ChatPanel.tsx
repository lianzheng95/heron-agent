import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type {
  ChatMessage,
  ChatToolTrace,
  Monitor,
  ProfileProbeAction,
  ProfileProbeQuestion,
  Task,
} from "./types";
import type { MonitorSubTab } from "./Sidebar";
import { HeronGlyph } from "./HeronGlyph";
import { Markdown } from "./Markdown";
import { ProfileProbeCard, ProfileProbeResolved } from "./ProfileProbeCard";

const COMPOSER_HINT = "让我盯什么，或者直接问…";

/** Deterministic shortcuts: no model call, no tokens, always available. */
export const SLASH_COMMANDS: Array<{ name: string; description: string }> = [
  { name: "/status", description: "系统状态：队列、待审批、成本、来源健康" },
  { name: "/monitors", description: "列出所有监督任务和它们的投递方式" },
  { name: "/pause <名称>", description: "暂停某个监督任务" },
  { name: "/resume <名称>", description: "重新启用某个监督任务" },
  { name: "/last", description: "最近 5 条结果" },
  { name: "/help", description: "查看全部指令" },
];

export function nextTurnSuggestion(messages: ChatMessage[], monitorCount: number): string {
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

function relativeTime(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

function ChatIcon({ name }: { name: "send" | "folder" }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (name === "folder") {
    return (
      <svg viewBox="0 0 24 24" {...common}>
        <path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h3.6c.4 0 .8.16 1.06.44l1.1 1.12c.28.28.66.44 1.06.44h6.18A1.5 1.5 0 0 1 20 9.5v8A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" {...common}>
      <path d="M4 12l16-7-4.5 14-3.5-5.5z" />
      <path d="M12 13.5L20 5" />
    </svg>
  );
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

export function ChatPanel({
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
  onApproveAll,
  onRejectAll,
  onOpenApprovals,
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
  onApproveAll?: () => Promise<void> | void;
  onRejectAll?: () => Promise<void> | void;
  onOpenApprovals?: () => void;
}) {
  const [input, setInput] = useState("");
  const [showJump, setShowJump] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [pendingAction, setPendingAction] = useState<"approve" | "reject" | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Follow streaming output only while the user is already at the bottom.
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

  const runPendingDecision = async (kind: "approve" | "reject") => {
    if (pendingAction) return;
    const handler = kind === "approve" ? onApproveAll : onRejectAll;
    if (handler) {
      setPendingAction(kind);
      try {
        await handler();
      } finally {
        setPendingAction(null);
      }
      return;
    }
    onSend(kind === "approve" ? "把待发送的消息都批准，然后告诉我结果" : "把待发送的消息都拒绝");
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
            <span>有 {pendingApprovals} 条消息等你决定是否发送</span>
            {onOpenApprovals && (
              <button
                type="button"
                className="text-btn"
                disabled={pendingAction !== null}
                onClick={onOpenApprovals}
              >
                查看
              </button>
            )}
            <button
              type="button"
              className="primary-btn small"
              disabled={pendingAction !== null || (!onApproveAll && streaming)}
              onClick={() => void runPendingDecision("approve")}
            >
              {pendingAction === "approve" ? "批准中…" : "全部批准"}
            </button>
            <button
              type="button"
              className="ghost-btn small"
              disabled={pendingAction !== null || (!onRejectAll && streaming)}
              onClick={() => void runPendingDecision("reject")}
            >
              {pendingAction === "reject" ? "处理中…" : "全部拒绝"}
            </button>
          </div>
        )}
        {mentionMatches.length > 0 && (
          <div className="mention-menu" role="listbox" aria-label="引用会话、任务或来源">
            <div className="mention-menu-head">引用</div>
            {mentionMatches.map((item, index) => (
              <button
                type="button"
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
                type="button"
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
          <button type="button" className="send-btn" onClick={submit} disabled={streaming || !input.trim()} aria-label="发送">
            <ChatIcon name="send" />
          </button>
        </div>
        {isEmpty && (
          <>
            <div className="home-context" aria-label="工作区与运行状态">
              <span className="ctx-chip" title={home.workspace}>
                <ChatIcon name="folder" />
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
                <button type="button" key={starter} className="home-starter" onClick={() => onSend(starter)} disabled={streaming}>
                  {starter}
                </button>
              ))}
            </div>
            {home.recent.length > 0 && (
              <section className="home-recent" aria-label="最近结果">
                <div className="home-recent-head">
                  <span>最近结果</span>
                  <button type="button" className="text-btn" onClick={home.onOpenResults}>
                    全部 →
                  </button>
                </div>
                {home.recent.map((item) => (
                  <button type="button" key={item.id} className="home-recent-row" onClick={home.onOpenResults}>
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
