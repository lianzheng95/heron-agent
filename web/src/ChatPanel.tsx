import { useMemo, useState } from "react";
import { ConversationSurface } from "./ConversationSurface";
import { HeronGlyph } from "./HeronGlyph";
import { relativeTime } from "./shared/format";
import type { MonitorSubTab } from "./Sidebar";
import type {
  ApiConnectionView,
  ChatEntityRef,
  ChatMessage,
  ChatSession,
  CustomSkill,
  Monitor,
  ProfileProbeAction,
  ProfileProbeQuestion,
  Schedule,
  Task,
} from "./types";
import type { WorkbenchSummary } from "./workbench-types";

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
  ownerName?: string;
  workspace: string;
  defaultWorkspace?: string;
  providerLabel: string;
  model: string;
  runningTasks: number;
  activeMonitors: number;
  sources: number;
  profileHints?: Array<{ dimension: string; text: string }>;
  recentActivities?: Array<{ kind: string; title: string; source?: string; url?: string; summary?: string }>;
  monitors?: Monitor[];
  schedules?: Schedule[];
  workbenches?: WorkbenchSummary[];
  chatSessions?: ChatSession[];
  recent: Array<{ id: string; title: string; status: string; monitor?: string; at: string }>;
  onOpenResults: () => void;
  onOpenTask?: (taskId: string) => void;
}

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function cleanHintPhrase(raw: string): string {
  return raw
    .replace(/^[-*•\d.)\s]+/, "")
    .replace(/^(关注方向|关注领域|核心关注|偏好|兴趣|职业|身份|角色|目标|近期重点|正在做)[:：]\s*/i, "")
    .replace(/[`*_#]/g, "")
    .trim();
}

function basenameOfPath(dir: string): string {
  const cleaned = dir.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/**
 * Generates contextual starter tips tailored to the current user's profile
 * (`USER.md`), historical tasks (`monitors` / `schedules` / delivered results),
 * and historical actions (`chatSessions`, `workbenches`, `HistoryJournal`,
 * active workspace directory), with time-and-user-aware cross-domain fallbacks.
 */
export function buildPersonalizedHomeTips(home: HomeContext): string[] {
  const tips: string[] = [];
  const seen = new Set<string>();
  const pushTip = (text: string) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    tips.push(clean);
  };

  // 1. User profile signals (USER.md / owner preferences)
  const profileHints = (home.profileHints ?? [])
    .map((item) => ({ dimension: item.dimension, text: cleanHintPhrase(item.text) }))
    .filter((item) => item.text.length >= 3);
  for (const item of profileHints) {
    const snippet = item.text.length > 16 ? `${item.text.slice(0, 16)}…` : item.text;
    if (/习惯|简洁|结论|格式|风格|语言/.test(`${item.dimension} ${item.text}`)) {
      pushTip(`按我偏好的「${snippet}」风格，梳理今天最值得优先推进的事项`);
    } else {
      pushTip(`围绕我关注的「${snippet}」，筛选近期关键进展并给出行动建议`);
    }
    if (tips.length >= 1) break;
  }

  // 2. Historical tasks (delivered results, active monitors, paused tasks, schedules)
  if (home.recent.length > 0) {
    const latest = home.recent[0];
    const targetName = latest.monitor || latest.title.slice(0, 14);
    pushTip(`复盘「${targetName}」最近的交付结果，提炼关键变化与下一步动作`);
  }

  const monitors = home.monitors ?? [];
  const schedules = home.schedules ?? [];
  const activeMonitors = monitors.filter((m) => m.enabled);
  const pausedMonitors = monitors.filter((m) => !m.enabled);

  for (const monitor of activeMonitors) {
    const label = monitor.name.length > 14 ? `${monitor.name.slice(0, 14)}…` : monitor.name;
    const corpus = `${monitor.name} ${monitor.intent}`;
    if (/旗舰店|盯货|补货|库存|下单|淘宝|京东|电商|好物/.test(corpus)) {
      pushTip(`检查「${label}」的盯货条件，补充目标价位或同款备选渠道`);
    } else if (/换汇|汇率|日元|美元|盯盘|行情|金价|理财|股票|基金/.test(corpus)) {
      pushTip(`结合「${label}」分析近期价格波动区间，微调触发提醒阈值`);
    } else if (/机票|酒店|假期|出行|航线|特价|旅行/.test(corpus)) {
      pushTip(`在「${label}」基础上补充备选出行日期或住宿预算条件`);
    } else if (/实验室|论文|arXiv|AI|大模型|Agent|开源|科研/i.test(corpus)) {
      pushTip(`汇总「${label}」追踪方向的核心进展，挑出最值得细读的一项`);
    } else {
      pushTip(`优化「${label}」的判断标准，让后续推送更贴合我当前的需求`);
    }
    if (tips.length >= 3) break;
  }

  if (tips.length < 3 && schedules.length > 0) {
    const sched = schedules.find((s) => s.enabled) ?? schedules[0];
    const label = (sched.name || sched.instruction).slice(0, 14);
    pushTip(`预览定时任务「${label}」的输出结构，并按我的阅读习惯微调`);
  }

  if (tips.length < 3 && pausedMonitors.length > 0) {
    const paused = pausedMonitors[0];
    const label = paused.name.length > 14 ? `${paused.name.slice(0, 14)}…` : paused.name;
    pushTip(`查看已暂停任务「${label}」，评估调整条件后是否重新开启`);
  }

  // 3. Historical user operations (Heron Office docs/sheets/slides, workbenches, prior conversations, workspace, journal)
  const officeActivity = (home.recentActivities ?? []).find((a) =>
    a.kind === "office_doc" || a.kind === "office_sheet" || a.kind === "office_slide",
  );
  if (tips.length < 4 && officeActivity) {
    const quoted = /《([^》]+)》/.exec(officeActivity.title)?.[1] ?? officeActivity.title.slice(0, 16);
    const shortName = quoted.length > 15 ? `${quoted.slice(0, 15)}…` : quoted;
    if (officeActivity.kind === "office_doc") {
      pushTip(`继续完善我刚编辑的在线文档《${shortName}》，审阅结构并补充行动要点`);
    } else if (officeActivity.kind === "office_sheet") {
      pushTip(`分析我最近更新的在线表格《${shortName}》，提炼关键指标与异常变化`);
    } else {
      pushTip(`围绕我刚编辑的在线演示《${shortName}》，润色各页核心观点与演讲备注`);
    }
  }

  const priorUserChats = (home.chatSessions ?? []).filter(
    (s) =>
      !s.automationId &&
      s.title &&
      s.title !== "新会话" &&
      s.title !== "新对话" &&
      s.title !== "默认对话" &&
      !s.title.startsWith("桌宠"),
  );
  if (tips.length < 4 && priorUserChats.length > 0) {
    const lastTopic = priorUserChats[0].title.slice(0, 15);
    pushTip(`接着上次「${lastTopic}」的讨论，继续推进未完成的细节`);
  }

  if (tips.length < 4 && (home.workbenches ?? []).length > 0) {
    const wb = home.workbenches![0];
    pushTip(`结合专业工作台「${wb.name}」的近期内容，整理下一步执行清单`);
  }

  const wsBase = basenameOfPath(home.workspace || "");
  const defaultBase = basenameOfPath(home.defaultWorkspace || "");
  if (tips.length < 4 && wsBase && wsBase !== "workspace" && wsBase !== defaultBase) {
    pushTip(`梳理当前工作目录「${wsBase}」中的文件结构与待处理事项`);
  }

  if (tips.length < 4 && (home.recentActivities ?? []).length >= 2) {
    pushTip("结合我今天在 Heron 应用与工作区的操作记录，整理一份今日工作进展摘要");
  }

  const recentActs = (home.recentActivities ?? []).map((a) => `${a.kind} ${a.title}`).join(" ");
  if (tips.length < 4 && /evolution|技能|skill/i.test(recentActs)) {
    pushTip("查看我最近沉淀的个人技能与长期记忆，合并冗余偏好");
  }

  // 4. Scenario & user-differentiated cross-domain fallbacks (time of day + user hash)
  const hour = new Date().getHours();
  const timeScenarioTip =
    hour < 11
      ? "制定今日重点待办，并设置今天需要替我紧盯的事项"
      : hour < 18
        ? "帮我盯一件商品补货、汇率好价或出行特价，达标立刻提醒我"
        : "汇总今天值得留意的重点动态，顺便安排明早的定时简报";

  const crossDomainPool = [
    timeScenarioTip,
    "帮我盯淘宝或京东某款商品补货与降价，到好价时第一时间通知我",
    "持续盯美元、日元等目标汇率区间，出现合适换汇点位时提醒我",
    "关注近期意向航线机票与酒店价格回落，有特价余票时告诉我",
    "每天固定时间替我汇总关注领域的重要动态，浓缩成一页简报",
    "聊聊我的工作方向与日常偏好，让我把你的习惯记进长期记忆",
    wsBase ? `查看本地工作目录「${wsBase}」里有哪些文件，帮我做个结构梳理` : "梳理当前本地工作区中的文件与近期任务进展",
  ];

  const offset = hashSeed(`${home.user}:${home.ownerName ?? ""}:${monitors.length}:${schedules.length}`) % crossDomainPool.length;
  for (let i = 0; i < crossDomainPool.length && tips.length < 4; i += 1) {
    pushTip(crossDomainPool[(offset + i) % crossDomainPool.length]);
  }

  return tips.slice(0, 4);
}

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
  onManageConnections,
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
  onManageConnections?: () => void;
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
  const nonSystemMessages = useMemo(
    () => messages.filter((m) => m.role !== "system"),
    [messages],
  );
  const isSeededWelcomeOnly =
    nonSystemMessages.length === 1 &&
    nonSystemMessages[0].role === "assistant" &&
    !nonSystemMessages[0].taskCard &&
    nonSystemMessages[0].text.startsWith("我是 Heron，住在这台电脑上的助理");
  const effectiveMessages = isSeededWelcomeOnly ? [] : messages;
  const isEmpty = effectiveMessages.filter((m) => m.role !== "system").length === 0;
  const personalizedTips = useMemo(
    () => buildPersonalizedHomeTips(home),
    [
      home.user,
      home.ownerName,
      home.workspace,
      home.defaultWorkspace,
      home.profileHints,
      home.recentActivities,
      home.monitors,
      home.schedules,
      home.workbenches,
      home.chatSessions,
      home.recent,
    ],
  );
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
        messages={effectiveMessages}
        streaming={streaming}
        sessionId={sessionId}
        suggestion={suggestion}
        workspaceDir={workspaceDir}
        defaultWorkspace={defaultWorkspace}
        recentWorkspaces={recentWorkspaces}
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
        onManageConnections={onManageConnections}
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
          <div className="home-empty-stack">
            <div className="home-hero">
              <div className="brand-glyph large home-brand">
                <HeronGlyph />
              </div>
              <h1 className="home-wordmark">我能为你做些什么？</h1>
            </div>

            <div className="home-starters" aria-label="个性化推荐提示">
              {personalizedTips.map((starter) => (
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
          ) : undefined
        }
      />
    </section>
  );
}
