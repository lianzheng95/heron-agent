import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { uploadWorkspaceFile } from "./api";
import { HeronGlyph } from "./HeronGlyph";
import { Markdown } from "./Markdown";
import { ProfileProbeCard, ProfileProbeResolved } from "./ProfileProbeCard";
import { formatTokens, statusWord, toolMeta } from "./shared/format";
import type {
  ApiConnectionView,
  ChatEntityRef,
  ChatMessage,
  ChatToolTrace,
  CustomSkill,
  ProfileProbeAction,
  ProfileProbeQuestion,
} from "./types";
import { WorkspacePickerBar } from "./WorkspacePickerBar";

export interface SlashCommandSpec {
  name: string;
  description: string;
}

const ENTITY_KIND_BADGE: Record<ChatEntityRef["kind"], string> = {
  task: "结果",
  monitor: "盯盘",
  schedule: "定时",
  source: "来源",
  session: "会话",
  workbench: "工作台",
  file: "文件",
};

function durationLabel(tool: ChatToolTrace): string {
  if (typeof tool.durationMs !== "number") return "";
  return tool.durationMs < 1000 ? `${Math.round(tool.durationMs)}ms` : `${(tool.durationMs / 1000).toFixed(1)}s`;
}

/** Tooltip text for the small fork-lineage strip above the message list. */
function forkLineageTitle(lineage: { title: string; at?: string }): string {
  const base = `分支自「${lineage.title}」`;
  if (!lineage.at) return base;
  const at = new Date(lineage.at);
  if (Number.isNaN(at.getTime())) return base;
  return `${base} · 创建于 ${at.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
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

function ProcessTrace({
  message,
  contextStats,
}: {
  message: ChatMessage;
  contextStats?: { monitors: number; sources: number };
}) {
  const tools = message.tools ?? [];
  const running = tools.some((tool) => tool.status === "running");
  const labels: string[] = [];
  for (const tool of tools) {
    const label = toolMeta(tool).label;
    if (!labels.includes(label)) labels.push(label);
    if (labels.length === 3) break;
  }
  const title = [message.thinking ? "深度思考" : "", ...labels].filter(Boolean).join(" · ");
  const context = message.context;
  const time = new Date(context?.at ?? message.createdAt).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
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
      {context && (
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
              {monitors.length || contextStats?.monitors || 0} 个任务、
              {sources.length || contextStats?.sources || 0} 个来源
            </span>
            <span className="trace-chevron" aria-hidden />
          </summary>
          <div className="trace-context-body">
            {(context.apiConnectionName || context.model) && (
              <p>
                模型：{context.apiConnectionName ? `${context.apiConnectionName}（${context.model}）` : context.model}
              </p>
            )}
            {monitors.length > 0 && <p>任务：{monitors.join("、")}</p>}
            {sources.length > 0 && <p>来源：{sources.join("、")}</p>}
            {memoryFiles.length > 0 ? (
              <p>记忆：{memoryFiles.join("、")}</p>
            ) : (
              <p>记忆：按需混合检索长期记忆</p>
            )}
          </div>
        </details>
      )}
      <details className="trace-group" open={running || undefined}>
        <summary>
          <span className="trace-ico" aria-hidden>{tools.length ? toolMeta(tools[0]).icon : "◌"}</span>
          <span className={`trace-title ${running ? "is-running" : ""}`}>{title || "思考过程"}</span>
          <span className="trace-chevron" aria-hidden />
        </summary>
        <div className="trace-body trace-group-body">
          {message.thinking && (
            <details className="trace-row trace-thinking">
              <summary>
                <span className="trace-line" aria-hidden />
                <span className="trace-ico" aria-hidden>◌</span>
                <span className="trace-label">推理链</span>
                <span className="trace-detail">{message.thinking.replace(/\s+/g, " ").slice(0, 56)}</span>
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

export interface ConversationSurfaceProps {
  messages: ChatMessage[];
  streaming: boolean;
  loading?: boolean;
  sessionId?: string;
  placeholder?: string;
  suggestion?: string;
  dayBanner?: string;
  headerSlot?: ReactNode;
  emptySlot?: ReactNode;
  beforeComposerSlot?: ReactNode;
  afterComposerSlot?: ReactNode;
  composerFooterLeft?: ReactNode;
  workspaceDir: string;
  defaultWorkspace: string;
  recentWorkspaces?: string[];
  onWorkspaceChange: (nextDir: string) => Promise<void> | void;
  mentions?: ChatEntityRef[];
  slashCommands?: SlashCommandSpec[];
  customSkills?: CustomSkill[];
  contextStats?: { monitors: number; sources: number };
  probeEnabled?: boolean;
  probeOutcomes?: Record<string, ProfileProbeAction>;
  onProbeResolved?: (question: ProfileProbeQuestion, action: ProfileProbeAction) => void;
  onOpenTask?: (taskId: string) => void;
  onToggleBookmark?: (message: ChatMessage) => void;
  /** Branch the conversation at any message; omit to hide every fork entry point. */
  onForkMessage?: (message: ChatMessage) => void | Promise<void>;
  /** Where this conversation was branched from (title of the source session). */
  forkLineage?: { title: string; at?: string };
  /** Registered model APIs for the compact in-composer switcher. */
  apiConnections?: ApiConnectionView[];
  activeConnectionId?: string;
  onSwitchConnection?: (id: string) => void | Promise<void>;
  /** Opens the API connections section in user settings (single-connection case). */
  onManageConnections?: () => void;
  renderMessageActions?: (message: ChatMessage) => ReactNode;
  externalDraft?: { text: string; nonce: number };
  onSend: (text: string, references?: ChatEntityRef[]) => void;
  onSlash?: (command: string) => void;
}

export function ConversationSurface({
  messages,
  streaming,
  loading = false,
  sessionId,
  placeholder = "让我盯什么、写什么，或者直接问…",
  suggestion = "",
  dayBanner,
  headerSlot,
  emptySlot,
  beforeComposerSlot,
  afterComposerSlot,
  composerFooterLeft,
  workspaceDir,
  defaultWorkspace,
  recentWorkspaces,
  onWorkspaceChange,
  mentions = [],
  slashCommands = [],
  customSkills = [],
  contextStats,
  probeEnabled = false,
  probeOutcomes = {},
  onProbeResolved,
  onOpenTask,
  onToggleBookmark,
  onForkMessage,
  forkLineage,
  apiConnections = [],
  activeConnectionId,
  onSwitchConnection,
  onManageConnections,
  renderMessageActions,
  externalDraft,
  onSend,
  onSlash,
}: ConversationSurfaceProps) {
  const [input, setInput] = useState("");
  const [selectedRefs, setSelectedRefs] = useState<ChatEntityRef[]>([]);
  const [showJump, setShowJump] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [forkingMessageId, setForkingMessageId] = useState("");
  const [pendingConnectionId, setPendingConnectionId] = useState("");
  const [apiMenuOpen, setApiMenuOpen] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadNotice, setUploadNotice] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);
  const apiSwitcherRef = useRef<HTMLDivElement>(null);
  const apiTriggerRef = useRef<HTMLButtonElement>(null);
  const apiMenuRef = useRef<HTMLDivElement>(null);

  const activeConnection =
    apiConnections.find((connection) => connection.id === activeConnectionId) ?? apiConnections[0];
  const canSwitchConnection = apiConnections.length > 1 && Boolean(onSwitchConnection);
  /** The menu always opens: with one connection it still offers "管理 API 连接". */
  const canOpenApiMenu = apiConnections.length > 0 || Boolean(onManageConnections);
  const switchingConnection = pendingConnectionId !== "";

  useEffect(() => {
    if (!apiMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!apiSwitcherRef.current?.contains(event.target as Node)) setApiMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setApiMenuOpen(false);
      apiTriggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [apiMenuOpen]);

  useEffect(() => {
    if (!apiMenuOpen) return;
    const options = apiMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
    if (!options || options.length === 0) return;
    const selected = apiMenuRef.current?.querySelector<HTMLButtonElement>(
      '[role="option"][aria-selected="true"]',
    );
    (selected ?? options[0]).focus();
  }, [apiMenuOpen]);

  // A void-returning switch handler (fire-and-forget parent) has no completion
  // signal, so the busy flag is released when the controlled active id catches
  // up. The timer is a last-resort guard so a swallowed failure cannot leave the
  // switcher stuck in "切换中…" forever.
  useEffect(() => {
    if (!pendingConnectionId) return;
    if (activeConnectionId === pendingConnectionId) {
      setPendingConnectionId("");
      return;
    }
    if (!apiConnections.some((connection) => connection.id === pendingConnectionId)) {
      setPendingConnectionId("");
      return;
    }
    const timer = window.setTimeout(() => setPendingConnectionId(""), 6000);
    return () => window.clearTimeout(timer);
  }, [pendingConnectionId, activeConnectionId, apiConnections]);

  const forkMessage = async (message: ChatMessage) => {
    if (!onForkMessage || streaming || forkingMessageId) return;
    setForkingMessageId(message.id);
    try {
      await onForkMessage(message);
    } catch {
      // The app reports failures with a toast; only reset the local busy flag here.
    } finally {
      setForkingMessageId("");
    }
  };

  const chooseConnection = async (id: string) => {
    setApiMenuOpen(false);
    if (!onSwitchConnection || switchingConnection || id === activeConnection?.id) {
      apiTriggerRef.current?.focus();
      return;
    }
    setPendingConnectionId(id);
    let pending: void | Promise<void>;
    try {
      pending = onSwitchConnection(id);
    } catch {
      // Keep the controlled value untouched on failure; the app raises the toast.
      setPendingConnectionId("");
      apiTriggerRef.current?.focus();
      return;
    }
    if (!pending || typeof (pending as Promise<void>).then !== "function") {
      // Fire-and-forget parent: the effect above clears the busy flag.
      return;
    }
    try {
      await pending;
    } catch {
      // Keep the controlled value untouched on failure; the app raises the toast.
    } finally {
      setPendingConnectionId("");
      apiTriggerRef.current?.focus();
    }
  };

  useEffect(() => {
    if (!externalDraft) return;
    setInput(externalDraft.text);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [externalDraft?.nonce]);

  const handleFilePicked = async (file: File) => {
    if (uploadingFile) return;
    setUploadingFile(true);
    setUploadNotice("");
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
      const uploaded = await uploadWorkspaceFile({
        filename: file.name,
        base64,
        workspaceDir: workspaceDir || defaultWorkspace || undefined,
      });
      const tag = uploaded.resumeParsed
        ? `我已上传简历文件「${uploaded.filename}」（已解析画像：${uploaded.resumeHeadline}），请基于这份简历继续匹配并开启盯岗。`
        : `我已上传文件「${uploaded.filename}」到当前工作区，请用 read_file 读取「${uploaded.relativePath}」并继续。`;
      setInput((prev) => (prev.trim() ? `${prev.trim()}\n${tag}` : tag));
      setUploadNotice(uploaded.resumeParsed ? `✓ 已解析简历：${uploaded.filename}` : `✓ 已上传：${uploaded.filename}`);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    } catch (err) {
      setUploadNotice(err instanceof Error ? `上传失败：${err.message}` : "上传失败");
    } finally {
      setUploadingFile(false);
    }
  };

  const handleScroll = () => {
    const list = listRef.current;
    if (!list) return;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 88;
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

  const visibleMessages = useMemo(
    () => messages.filter((message) => message.role !== "system"),
    [messages],
  );
  const isEmpty = !loading && visibleMessages.length === 0;

  const lastUserIndex = useMemo(() => {
    for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
      if (visibleMessages[index].role === "user") return index;
    }
    return -1;
  }, [visibleMessages]);

  const stats = useMemo(() => {
    let turns = 0;
    let toolCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    for (const message of visibleMessages) {
      if (message.role === "user") turns += 1;
      toolCalls += message.tools?.length ?? 0;
      inputTokens += message.usage?.inputTokens ?? 0;
      outputTokens += message.usage?.outputTokens ?? 0;
      costUsd += message.usage?.costUsd ?? 0;
    }
    return { turns, toolCalls, tokens: inputTokens + outputTokens, inputTokens, outputTokens, costUsd };
  }, [visibleMessages]);

  const trimmedStart = input.trimStart();
  const slashToken =
    slashCommands.length > 0 && trimmedStart.startsWith("/") && !/\s/.test(trimmedStart) ? trimmedStart : "";
  const slashMatches =
    !menuDismissed && slashToken
      ? slashCommands.filter((command) => command.name.startsWith(slashToken))
      : [];
  const mentionMatch = !menuDismissed && mentions.length > 0 ? input.match(/(^|\s)@([^\s@]*)$/) : null;
  const mentionQuery = mentionMatch ? mentionMatch[2] : "";
  const mentionMatches = mentionMatch
    ? mentions
        .filter((item) => item.label.toLowerCase().includes(mentionQuery.toLowerCase()))
        .slice(0, 8)
    : [];
  const menuLength = mentionMatches.length > 0 ? mentionMatches.length : slashMatches.length;
  const activeMenuIndex = Math.min(menuIndex, Math.max(0, menuLength - 1));

  const chooseSlash = (name: string) => {
    setInput(`${name.split(" ")[0]} `);
    setMenuIndex(0);
    inputRef.current?.focus();
  };

  const chooseMention = (entity: ChatEntityRef) => {
    setSelectedRefs((prev) =>
      prev.some((r) => r.kind === entity.kind && r.id === entity.id) ? prev : [...prev, entity],
    );
    setInput((previous) =>
      previous.replace(/(^|\s)@([^\s@]*)$/, (_match, prefix: string) => `${prefix}@${entity.label} `),
    );
    setMenuIndex(0);
    inputRef.current?.focus();
  };

  const removeRef = (entity: ChatEntityRef) => {
    setSelectedRefs((prev) => prev.filter((item) => !(item.kind === entity.kind && item.id === entity.id)));
  };

  const submit = () => {
    const text = input.trim();
    if (!text || streaming) return;
    const refsToSend = selectedRefs.length > 0 ? [...selectedRefs] : undefined;
    setInput("");
    setSelectedRefs([]);
    stickToBottomRef.current = true;
    setShowJump(false);
    if (onSlash && text.startsWith("/")) {
      onSlash(text);
      return;
    }
    onSend(text, refsToSend);
  };

  const lastMessage = visibleMessages[visibleMessages.length - 1];
  const showCaret = streaming && lastMessage?.role === "assistant" && Boolean(lastMessage.text);
  const activeSkills = customSkills.filter((skill) => skill.enabled).slice(0, 6);

  return (
    <div className={`conv-surface ${isEmpty ? "is-empty" : ""}`}>
      {headerSlot}
      {forkLineage && (
        <div className="chat-fork-lineage" title={forkLineageTitle(forkLineage)}>
          <span className="chat-fork-lineage-ico" aria-hidden>⑂</span>
          <span className="chat-fork-lineage-text">分支自「{forkLineage.title}」</span>
        </div>
      )}
      <div className="chat-scroll" ref={listRef} onScroll={handleScroll}>
        <div className="chat-inner">
          {loading && <div className="view-muted" style={{ padding: "24px 0" }}>正在加载会话历史…</div>}
          {isEmpty && emptySlot}
          {!isEmpty && dayBanner && <div className="chat-day">{dayBanner}</div>}
          {visibleMessages.map((message, index) => {
            const isUser = message.role === "user";
            const probe = message.probe;
            const outcome = probe ? probeOutcomes[probe.id] : undefined;
            const showProbe =
              Boolean(probe) && probeEnabled && Boolean(onProbeResolved) && index > lastUserIndex;
            const emptyAssistant = !isUser && !message.text.trim() && !message.taskCard;
            const streamingLast = streaming && index === visibleMessages.length - 1;
            const showActionBar =
              (Boolean(onToggleBookmark) || Boolean(onForkMessage)) &&
              Boolean(message.text.trim()) &&
              !streamingLast;

            return (
              <div key={message.id} className={`message ${isUser ? "message-user" : "message-agent"}`}>
                {!isUser && (
                  <div className="message-mark" aria-label="Heron">
                    <HeronGlyph />
                  </div>
                )}
                <div className="message-body">
                  {isUser && message.references && message.references.length > 0 && (
                    <div className="msg-ref-row">
                      {message.references.map((ref) => (
                        <span key={`${ref.kind}:${ref.id}`} className="msg-ref-chip">
                          <em>{ENTITY_KIND_BADGE[ref.kind] ?? ref.kind}</em>
                          {ref.label}
                        </span>
                      ))}
                    </div>
                  )}
                  {!isUser && (message.thinking || (message.tools && message.tools.length > 0)) && (
                    <ProcessTrace message={message} contextStats={contextStats} />
                  )}
                  {isUser ? (
                    message.text.split("\n").map((line, lineIdx) => <p key={lineIdx}>{line || " "}</p>)
                  ) : emptyAssistant && streaming && index === visibleMessages.length - 1 ? (
                    <div className="wb-typing" aria-label="Heron 正在生成回复">
                      <span />
                      <span />
                      <span />
                    </div>
                  ) : (
                    message.text && <Markdown text={message.text} />
                  )}
                  {!isUser && message.taskCard && (
                    <div className={`chat-task-card status-${message.taskCard.status}`}>
                      <div className="chat-task-card-top">
                        <span className={`thread-status ${message.taskCard.status}`}>
                          {statusWord(message.taskCard.status)}
                        </span>
                        <strong>{message.taskCard.title}</strong>
                        {message.taskCard.sourceName && (
                          <span className="prov-chip prov-source">{message.taskCard.sourceName}</span>
                        )}
                      </div>
                      {message.taskCard.summaryPreview && (
                        <p className="chat-task-card-preview">{message.taskCard.summaryPreview}</p>
                      )}
                      <div className="chat-task-card-actions">
                        {onOpenTask && (
                          <button
                            type="button"
                            className="text-btn"
                            onClick={() => onOpenTask(message.taskCard!.taskId)}
                          >
                            查看执行详情 →
                          </button>
                        )}
                        {message.taskCard.url && /^https?:\/\//i.test(message.taskCard.url) && (
                          <a
                            href={message.taskCard.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-btn"
                          >
                            原文链接 ↗
                          </a>
                        )}
                      </div>
                    </div>
                  )}
                  {showActionBar && (
                    <div className="msg-action-bar">
                      {!isUser && (message.context?.apiConnectionName || message.context?.model) && (
                        <span
                          className="msg-node-model"
                          title={`该节点由 ${message.context?.apiConnectionName ?? message.context?.provider ?? ""} · ${message.context?.model ?? ""} 生成`}
                        >
                          {message.context?.apiConnectionName
                            ? `${message.context.apiConnectionName} · ${message.context.model}`
                            : message.context?.model}
                        </span>
                      )}
                      {onToggleBookmark && (
                        <button
                          type="button"
                          className={`msg-action-btn ${message.bookmarked ? "bookmarked" : ""}`}
                          onClick={() => onToggleBookmark(message)}
                          title={message.bookmarked ? "取消收藏这条消息" : "收藏到左侧「收藏」栏"}
                        >
                          {message.bookmarked ? "★ 已收藏" : "☆ 收藏"}
                        </button>
                      )}
                      {onForkMessage && (
                        <button
                          type="button"
                          className="msg-action-btn msg-fork-btn"
                          onClick={() => void forkMessage(message)}
                          disabled={streaming || forkingMessageId !== ""}
                          title={
                            streaming
                              ? "等待当前回复结束"
                              : forkingMessageId !== ""
                                ? "正在创建分支…"
                                : "从这条消息创建分支，原对话内容保持不变"
                          }
                          aria-label="从这条消息创建分支"
                        >
                          <span className="msg-fork-ico" aria-hidden>⑂</span>
                          {forkingMessageId === message.id ? "分支中…" : "分支"}
                        </button>
                      )}
                    </div>
                  )}
                  {!isUser && !streaming && renderMessageActions?.(message)}
                  {showProbe && probe && onProbeResolved && (
                    outcome ? (
                      <ProfileProbeResolved action={outcome} />
                    ) : (
                      <ProfileProbeCard question={probe} sessionId={sessionId} onResolved={onProbeResolved} />
                    )
                  )}
                </div>
              </div>
            );
          })}
          {showCaret && <div className="stream-caret" aria-hidden />}
        </div>
      </div>

      {showJump && (
        <button className="scroll-bottom" type="button" onClick={jumpToBottom}>
          ↓ 回到底部
        </button>
      )}

      <div className={`composer-wrap ${isEmpty ? "is-home" : ""}`}>
        {beforeComposerSlot}

        {(selectedRefs.length > 0 || activeSkills.length > 0) && (
          <div className="composer-chips-row">
            {selectedRefs.map((ref) => (
              <span key={`${ref.kind}:${ref.id}`} className="composer-ref-chip">
                <em>{ENTITY_KIND_BADGE[ref.kind]}</em>
                <span>{ref.label}</span>
                <button type="button" onClick={() => removeRef(ref)} aria-label="移除引用">
                  ✕
                </button>
              </span>
            ))}
            {activeSkills.map((skill) => (
              <button
                key={skill.id}
                type="button"
                className="composer-skill-chip"
                title={skill.description || skill.prompt}
                onClick={() => {
                  setInput((prev) =>
                    prev ? `${prev}\n[按专属技能「${skill.name}」执行]` : `请按专属技能「${skill.name}」帮我处理：`,
                  );
                  inputRef.current?.focus();
                }}
              >
                <span>{skill.icon || "⚡"}</span>
                <span>{skill.name}</span>
              </button>
            ))}
          </div>
        )}

        {mentionMatches.length > 0 && (
          <div className="mention-menu" role="listbox" aria-label="引用实体">
            <div className="mention-menu-head">引用系统实体（携带精准 ID）</div>
            {mentionMatches.map((item, index) => (
              <button
                type="button"
                key={`${item.kind}:${item.id}`}
                className={`mention-item ${index === activeMenuIndex ? "active" : ""}`}
                role="option"
                aria-selected={index === activeMenuIndex}
                onMouseEnter={() => setMenuIndex(index)}
                onClick={() => chooseMention(item)}
              >
                <span className="mention-kind">{ENTITY_KIND_BADGE[item.kind] ?? item.kind}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        )}

        {mentionMatches.length === 0 && slashMatches.length > 0 && (
          <div className="slash-hints" role="listbox" aria-label="快捷指令">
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

        {/* The workspace picker is its own thin row above the message box: it is
            a directory switch, not part of the conversation input. */}
        <div className="composer-workspace-line">
          <WorkspacePickerBar
            value={workspaceDir}
            defaultWorkspace={defaultWorkspace}
            recentWorkspaces={recentWorkspaces}
            onChange={onWorkspaceChange}
          />
          {suggestion && !input && (
            <button
              type="button"
              className="composer-suggest"
              data-testid="composer-suggest"
              title="按 Tab 接受这条建议"
              onClick={() => {
                setInput(suggestion);
                inputRef.current?.focus();
              }}
            >
              Tab · {suggestion}
            </button>
          )}
        </div>

        <div className={`composer ${streaming ? "is-busy" : ""}`}>
          <textarea
            ref={inputRef}
            value={input}
            maxLength={32_000}
            title="Enter 发送 · Shift+Enter 换行 · @ 引用任务/结果/来源 · / 快捷指令"
            onChange={(event) => {
              setInput(event.target.value);
              setMenuIndex(0);
              setMenuDismissed(false);
            }}
            onKeyDown={(event) => {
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
                if (mentionMatches.length > 0) chooseMention(mentionMatches[activeMenuIndex]);
                else chooseSlash(slashMatches[activeMenuIndex].name);
                return;
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !event.shiftKey)) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={input ? "" : suggestion || placeholder}
            rows={2}
            disabled={streaming}
          />
          <div className="composer-tool-line">
            <div className="composer-tool-left">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.md,.markdown,.txt,.csv,.tsv,.json"
                style={{ display: "none" }}
                data-testid="composer-upload-input"
                onChange={(event) => {
                  const picked = event.target.files?.[0];
                  event.currentTarget.value = "";
                  if (picked) void handleFilePicked(picked);
                }}
              />
              <button
                type="button"
                className="ghost-btn small"
                data-testid="composer-upload-btn"
                disabled={streaming || uploadingFile}
                title="上传简历或本地文档（支持 PDF / Word .docx / Markdown / TXT / CSV / JSON）"
                aria-label="上传简历或本地文档"
                onClick={() => fileInputRef.current?.click()}
                style={{ padding: "2px 8px", fontSize: 12 }}
              >
                {uploadingFile ? "上传中…" : "📎 上传文件/简历"}
              </button>
              {uploadNotice && (
                <span className="view-muted" data-testid="composer-upload-notice" style={{ fontSize: 11.5 }}>
                  {uploadNotice}
                </span>
              )}
              {composerFooterLeft}
              {input.length > 2000 && <span className="composer-count">{input.length}/32000</span>}
            </div>
            <div className="composer-tool-right">
              {canOpenApiMenu && (
                <div className="api-switcher" ref={apiSwitcherRef}>
                  {switchingConnection ? (
                    <button
                      type="button"
                      className="api-switcher-btn is-busy"
                      disabled
                      aria-busy="true"
                      aria-label="正在切换 API 连接"
                      title="正在切换 API 连接…"
                    >
                      <span className="api-switcher-prefix">API:</span>
                      <span className="api-switcher-name">切换中…</span>
                    </button>
                  ) : (
                    <button
                      ref={apiTriggerRef}
                      type="button"
                      className="api-switcher-btn"
                      aria-haspopup="menu"
                      aria-expanded={apiMenuOpen}
                      aria-label={`API 连接：${activeConnection?.name ?? "未配置"}${
                        activeConnection?.hasKey ? "" : "（无 API Key）"
                      }`}
                      title={canSwitchConnection ? "切换 API 连接" : "查看或管理 API 连接"}
                      onClick={() => setApiMenuOpen((open) => !open)}
                    >
                      <span className="api-switcher-prefix">API:</span>
                      <span className="api-switcher-name">{activeConnection?.name ?? "未配置"}</span>
                      {activeConnection && !activeConnection.hasKey && (
                        <span className="api-switcher-warn" aria-hidden title="当前连接未配置 API Key">⚠</span>
                      )}
                      <span className="api-switcher-caret" aria-hidden />
                    </button>
                  )}
                  {apiMenuOpen && (
                    <div className="api-switcher-menu" role="menu" aria-label="API 连接" ref={apiMenuRef}>
                      {apiConnections.map((connection) => {
                        const isActive = connection.id === activeConnection?.id;
                        return (
                          <button
                            key={connection.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={isActive}
                            className={`api-switcher-option ${isActive ? "is-active" : ""}`}
                            onClick={() => void chooseConnection(connection.id)}
                            title={`${connection.name} · ${connection.providerLabel} · ${connection.model}${
                              connection.hasKey ? "" : "（无 API Key，切换后可能无法回复）"
                            }`}
                          >
                            <span className="api-switcher-option-main">
                              <span className="api-switcher-option-name">{connection.name}</span>
                              {isActive && <span className="api-switcher-option-current">已选</span>}
                            </span>
                            {connection.name !== `${connection.providerLabel} · ${connection.model}` && (
                              <span className="api-switcher-option-meta">
                                {connection.providerLabel} · {connection.model}
                              </span>
                            )}
                            {!connection.hasKey && <span className="api-switcher-option-warn">⚠ 无 Key</span>}
                          </button>
                        );
                      })}
                      {onManageConnections && (
                        <>
                          <div className="api-switcher-sep" role="separator" />
                          <button
                            type="button"
                            role="menuitem"
                            className="api-switcher-manage"
                            onClick={() => {
                              setApiMenuOpen(false);
                              onManageConnections();
                            }}
                          >
                            ＋ 管理 API 连接
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
              <button
                type="button"
                className="send-btn"
                onClick={submit}
                disabled={streaming || !input.trim()}
                aria-label="发送"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.7}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M4 12l16-7-4.5 14-3.5-5.5z" />
                  <path d="M12 13.5L20 5" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {!isEmpty && stats.turns > 0 && (
          <div className="composer-stats" data-testid="composer-stats" aria-label="对话统计">
            <span>第 {stats.turns} 轮</span>
            <span className="stat-sep" aria-hidden>·</span>
            <span title="本会话工具调用总次数">调用 {stats.toolCalls} 次</span>
            <span className="stat-sep" aria-hidden>·</span>
            <span title={`输入 ${stats.inputTokens} / 输出 ${stats.outputTokens}`}>
              {formatTokens(stats.tokens)} tokens
            </span>
            <span className="stat-sep" aria-hidden>·</span>
            <span>≈${stats.costUsd.toFixed(4)}</span>
          </div>
        )}

        {afterComposerSlot}
      </div>
    </div>
  );
}
