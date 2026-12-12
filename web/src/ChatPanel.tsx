import { useState } from "react";
import { ConversationSurface } from "./ConversationSurface";
import { HeronGlyph } from "./HeronGlyph";
import { relativeTime } from "./shared/format";
import type { MonitorSubTab } from "./Sidebar";
import type {
  ApiConnectionView,
  ChatEntityRef,
  ChatMessage,
  CustomSkill,
  Monitor,
  ProfileProbeAction,
  ProfileProbeQuestion,
  Schedule,
  Task,
} from "./types";

/** Deterministic shortcuts: no model call, no tokens, always available. */
export const SLASH_COMMANDS: Array<{ name: string; description: string }> = [
  { name: "/status", description: "系统状态：队列、待审批、成本、来源健康" },
  { name: "/monitors", description: "列出所有自动化任务及投递通道" },
  { name: "/pause <名称>", description: "暂停某个自动化任务" },
  { name: "/resume <名称>", description: "重新启用某个自动化任务" },
  { name: "/last", description: "最近 5 条处理结果" },
  { name: "/help", description: "查看全部快捷指令" },
];

export function nextTurnSuggestion(messages: ChatMessage[], monitorCount: number): string {
  const userTurns = messages.filter((message) => message.role === "user").length;
  if (userTurns < 1) return "";
  const last = [...messages].reverse().find((message) => message.role === "assistant");
  const tools = last?.tools?.map((tool) => tool.name) ?? [];
  let text = "继续，说说下一步怎么做";
  if (tools.includes("create_monitor")) text = "看看这个自动化任务最近处理了哪些内容";
  else if (tools.includes("list_monitors")) text = "暂停暂时不需要的那个任务";
  else if (tools.includes("list_tasks") || tools.includes("get_task")) text = "把最近跳过的原因再解释一下";
  else if (tools.includes("list_inbox")) text = "把没匹配上的内容分派一下";
  else if (tools.includes("update_profile")) text = "看看画像里现在有哪些偏好";
  else if (monitorCount === 0) text = "帮我创建一个持续盯盘或定时执行的自动化任务";
  return text.replace(/\s+/g, " ").slice(0, 50);
}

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
  onOpenTask?: (taskId: string) => void;
}

const HOME_STARTERS = [
  "盯 arXiv 上的最新 Agent 自进化论文，总结核心方法与实验收益",
  "每天早上 9:00 汇总昨日高价值结果并生成重点简报",
  "读取当前工作区目录结构，帮我梳理文件与待办",
];

/** The monitor/schedule this conversation belongs to (its results conversation). */
export interface BoundAutomation {
  id: string;
  kind: "monitor" | "schedule";
  name: string;
  enabled: boolean;
}

export function ChatPanel({
  messages,
  streaming,
  pendingApprovals,
  contextStats,
  mentions,
  customSkills = [],
  suggestion,
  home,
  sessionId,
  workspaceDir,
  defaultWorkspace,
  recentWorkspaces,
  workspaceInheritedLabel,
  onWorkspaceChange,
  createdMonitors = [],
  createdStandaloneTasks = [],
  createdSchedules = [],
  onOpenMonitor,
  onOpenStandalone,
  onOpenTask,
  onToggleBookmark,
  onForkMessage,
  forkLineage,
  apiConnections,
  activeConnectionId,
  onSwitchConnection,
  probeEnabled,
  probeOutcomes,
  externalDraft,
  onSend,
  onSlash,
  onProbeResolved,
  onApproveAll,
  onRejectAll,
  onOpenApprovals,
  boundAutomation,
  onOpenBoundAutomation,
}: {
  messages: ChatMessage[];
  streaming: boolean;
  pendingApprovals: number;
  contextStats: { monitors: number; sources: number };
  mentions: ChatEntityRef[];
  customSkills?: CustomSkill[];
  suggestion: string;
  home: HomeContext;
  sessionId?: string;
  workspaceDir: string;
  defaultWorkspace: string;
  recentWorkspaces?: string[];
  workspaceInheritedLabel?: string;
  onWorkspaceChange: (nextDir: string) => Promise<void> | void;
  createdMonitors?: Monitor[];
  createdStandaloneTasks?: Task[];
  createdSchedules?: Schedule[];
  onOpenMonitor?: (id: string, tab?: MonitorSubTab) => void;
  onOpenStandalone?: () => void;
  onOpenTask?: (taskId: string) => void;
  onToggleBookmark?: (message: ChatMessage) => void;
  /** Branch the current conversation at any message (optional: hidden when omitted). */
  onForkMessage?: (message: ChatMessage) => void | Promise<void>;
  forkLineage?: { title: string; at?: string };
  /** Registered model APIs for the compact composer switcher. */
  apiConnections?: ApiConnectionView[];
  activeConnectionId?: string;
  onSwitchConnection?: (id: string) => void | Promise<void>;
  probeEnabled: boolean;
  probeOutcomes: Record<string, ProfileProbeAction>;
  externalDraft?: { text: string; nonce: number };
  onSend: (text: string, references?: ChatEntityRef[]) => void;
  onSlash: (command: string) => void;
  onProbeResolved: (question: ProfileProbeQuestion, action: ProfileProbeAction) => void;
  onApproveAll?: () => Promise<void> | void;
  onRejectAll?: () => Promise<void> | void;
  onOpenApprovals?: () => void;
  /** When this conversation belongs to a task, show a permanent link back to it. */
  boundAutomation?: BoundAutomation;
  onOpenBoundAutomation?: (automation: BoundAutomation) => void;
}) {
  const [pendingAction, setPendingAction] = useState<"approve" | "reject" | null>(null);
  const isEmpty = messages.filter((m) => m.role !== "system").length === 0;
  const hasDownstream =
    createdMonitors.length > 0 || createdStandaloneTasks.length > 0 || createdSchedules.length > 0;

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

  return (
    <section className={`chat-panel ${isEmpty ? "is-empty" : ""}`}>
      <ConversationSurface
        messages={messages}
        streaming={streaming}
        sessionId={sessionId}
        suggestion={suggestion}
        dayBanner="你的全天候个人智能体编排中枢"
        workspaceDir={workspaceDir}
        defaultWorkspace={defaultWorkspace}
        recentWorkspaces={recentWorkspaces}
        workspaceInheritedLabel={workspaceInheritedLabel}
        onWorkspaceChange={onWorkspaceChange}
        mentions={mentions}
        slashCommands={SLASH_COMMANDS}
        customSkills={customSkills}
        contextStats={contextStats}
        probeEnabled={probeEnabled}
        probeOutcomes={probeOutcomes}
        onProbeResolved={onProbeResolved}
        onOpenTask={onOpenTask}
        onToggleBookmark={onToggleBookmark}
        onForkMessage={onForkMessage}
        forkLineage={forkLineage}
        apiConnections={apiConnections}
        activeConnectionId={activeConnectionId}
        onSwitchConnection={onSwitchConnection}
        externalDraft={externalDraft}
        onSend={onSend}
        onSlash={onSlash}
        headerSlot={
          boundAutomation || (!isEmpty && hasDownstream) ? (
            <>
              {boundAutomation && (
                <div className="chat-task-binding" aria-label="当前对话所属任务">
                  <span className="chat-task-binding-dot" data-on={boundAutomation.enabled ? "1" : "0"} aria-hidden />
                  <span className="chat-task-binding-kind">
                    {boundAutomation.kind === "monitor" ? "📡 持续盯盘" : "⏱ 定时计划"}
                  </span>
                  <strong className="chat-task-binding-name" title={boundAutomation.name}>
                    {boundAutomation.name}
                  </strong>
                  <span className="chat-task-binding-state">{boundAutomation.enabled ? "运行中" : "已暂停"}</span>
                  <button
                    type="button"
                    className="chat-task-binding-open"
                    onClick={() => onOpenBoundAutomation?.(boundAutomation)}
                    title="打开这个任务的设置与执行详情"
                  >
                    打开任务界面 →
                  </button>
                </div>
              )}
              {!isEmpty && hasDownstream && (
                <div className="chat-lineage-bar" aria-label="本对话产生的自动化与任务">
                  <span className="chat-lineage-label">本对话已派发</span>
                  <div className="provenance-bar">
                    {createdMonitors.map((monitor) => (
                      <button
                        key={monitor.id}
                        type="button"
                        className="prov-chip prov-monitor"
                        onClick={() => onOpenMonitor?.(monitor.id, "results")}
                      >
                        📡 盯盘：{monitor.name} ↗
                      </button>
                    ))}
                    {createdSchedules.map((schedule) => (
                      <button
                        key={schedule.id}
                        type="button"
                        className="prov-chip prov-schedule"
                        onClick={() => onOpenMonitor?.(schedule.id, "results")}
                        title={schedule.instruction}
                      >
                        ⏱ 定时：{schedule.name || schedule.instruction.slice(0, 18)}（{schedule.timeOfDay}）↗
                      </button>
                    ))}
                    {createdStandaloneTasks.slice(0, 4).map((task) => (
                      <button
                        key={task.id}
                        type="button"
                        className="prov-chip prov-trigger"
                        onClick={() => (onOpenTask ? onOpenTask(task.id) : onOpenStandalone?.())}
                        title={task.title}
                      >
                        ▶ 任务：{task.title.slice(0, 20)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : undefined
        }
        emptySlot={
          <div className="home-hero">
            <div className="brand-glyph large home-brand">
              <HeronGlyph />
            </div>
            <h1 className="home-wordmark">Heron</h1>
            <p className="home-lede">
              免登录直达你的本地智能工作区。持续盯信息源、定时主动交付、沉淀个人专属技能与框架自进化。
            </p>
          </div>
        }
        beforeComposerSlot={
          pendingApprovals > 0 ? (
            <div className="chat-pending">
              <span>有 {pendingApprovals} 条外发消息等待你审批</span>
              {onOpenApprovals && (
                <button
                  type="button"
                  className="text-btn"
                  disabled={pendingAction !== null}
                  onClick={onOpenApprovals}
                >
                  查看详情
                </button>
              )}
              <button
                type="button"
                className="primary-btn small"
                disabled={pendingAction !== null}
                onClick={() => void runPendingDecision("approve")}
              >
                {pendingAction === "approve" ? "批准中…" : "全部批准"}
              </button>
              <button
                type="button"
                className="ghost-btn small"
                disabled={pendingAction !== null}
                onClick={() => void runPendingDecision("reject")}
              >
                {pendingAction === "reject" ? "处理中…" : "全部拒绝"}
              </button>
            </div>
          ) : undefined
        }
        afterComposerSlot={
          isEmpty ? (
            <>
              <div className="home-starters" aria-label="快速开始示例">
                {HOME_STARTERS.map((starter) => (
                  <button
                    type="button"
                    key={starter}
                    className="home-starter"
                    onClick={() => onSend(starter)}
                    disabled={streaming}
                  >
                    {starter}
                  </button>
                ))}
              </div>
              {home.recent.length > 0 && (
                <section className="home-recent" aria-label="最近交付结果">
                  <div className="home-recent-head">
                    <span>最近交付结果</span>
                    <button type="button" className="text-btn" onClick={home.onOpenResults}>
                      查看全部 →
                    </button>
                  </div>
                  {home.recent.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      className="home-recent-row"
                      onClick={() => (home.onOpenTask ? home.onOpenTask(item.id) : home.onOpenResults())}
                    >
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
          ) : undefined
        }
      />
    </section>
  );
}
