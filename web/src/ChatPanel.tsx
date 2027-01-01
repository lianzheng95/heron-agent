import { useMemo, useState } from "react";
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
import { chatExamples } from "../../server/chat-examples.js";

/** Deterministic shortcuts: no model call, no tokens, always available. */
export const SLASH_COMMANDS: Array<{ name: string; description: string }> = [
  { name: "/status", description: "系统状态：队列、待审批、成本、来源健康" },
  { name: "/monitors", description: "列出所有自动化任务及投递通道" },
  { name: "/pause <名称>", description: "暂停某个自动化任务" },
  { name: "/resume <名称>", description: "重新启用某个自动化任务" },
  { name: "/last", description: "最近 5 条处理结果" },
  { name: "/help", description: "查看全部快捷指令" },
];

const IGNORED_QUOTED_ENTITIES = new Set([
  "RESUME.md",
  "USER.md",
  "PROGRESS.md",
  "create_monitor",
  "schedule_task",
  "read_file",
  "write_file",
  "list_files",
  "list_activities",
  "daily_digest",
  "weekly_report",
  "核心结论",
  "执行摘要",
  "下一步",
  "注意事项",
  "总结",
  "建议",
]);

function extractQuotedEntities(text: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const pattern = /《([^》\n]{2,24})》|「([^」\n]{2,24})」|“([^”\n]{2,24})”/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const raw = (match[1] || match[2] || match[3] || "").replace(/[`*_#]/g, "").trim();
    if (!raw || raw.length < 2 || raw.length > 22) continue;
    if (IGNORED_QUOTED_ENTITIES.has(raw)) continue;
    if (/^(?:📎|📡|⏱|▶|📊|💻)/.test(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    results.push(raw);
  }
  return results;
}

function extractStockEntity(text: string): string | null {
  const namedWithCode = /([\u4e00-\u9fa5A-Za-z]{2,8})\s*[（(]((?:sh|sz|bj)?\d{6})[)）]/i.exec(text);
  if (namedWithCode?.[1]) return namedWithCode[1].trim();
  const known =
    /(贵州茅台|宁德时代|比亚迪|招商银行|五粮液|中国平安|紫金矿业|寒武纪|中际旭创|东方财富|美的集团|长江电力|恒瑞医药|迈瑞医疗|立讯精密|海康威视|中信证券|工商银行|科大讯飞|北方华创)/.exec(
      text,
    );
  if (known?.[1]) return known[1];
  const bareCode = /\b((?:sh|sz|bj)\d{6})\b/i.exec(text);
  if (bareCode?.[1]) return bareCode[1].toLowerCase();
  return null;
}

function extractFileEntity(text: string, tools: ChatMessage["tools"] = []): string | null {
  for (const tool of tools) {
    if ((tool.name === "read_file" || tool.name === "write_file") && tool.input) {
      const m = /"path"\s*:\s*"([^"]+)"/.exec(tool.input);
      if (m?.[1]) {
        const base = basenameOfPath(m[1]);
        if (base) return base;
      }
    }
  }
  const fileMatch =
    /([\w\u4e00-\u9fa5.-]+\.(?:pptx|docx|xlsx|pdf|md|tsx|ts|jsx|js|py|go|rs|java|sql|json|csv|yaml|yml))/i.exec(
      text,
    );
  return fileMatch?.[1] ?? null;
}

function extractClosingOfferOrQuestion(assistantText: string): string | null {
  const lines = assistantText
    .split(/\r?\n/)
    .map((line) => line.replace(/[`*_>#]/g, "").trim())
    .filter(Boolean);
  if (!lines.length) return null;
  const tail = lines.slice(-2).join(" ");

  const normalizeOffer = (raw: string): string | null => {
    let clause = raw.split(/还是|或者/)[0]?.trim() ?? "";
    clause = clause
      .replace(/^(?:继续)?(?:帮你|替你|为你|给你)/, "帮我")
      .replace(/(?:吗|呢|吧|么)+$/, "")
      .replace(/^[，,、：\s]+|[，,、：\s]+$/g, "")
      .trim();
    if (clause.length < 5 || clause.length > 38) return null;
    if (!/^(?:帮我|把|将|顺便|继续|生成|导出|保存|开启|整理|补充|创建|展开|提供)/.test(clause)) {
      clause = `帮我${clause}`;
    }
    return clause;
  };

  const offerQuestion =
    /(?:需要我|要不要我|是否需要我|需不需要我|要不要顺便|需要顺便)([^？?\n。！!]{5,44})[？?]/.exec(tail);
  if (offerQuestion?.[1]) {
    const built = normalizeOffer(offerQuestion[1]);
    if (built) return built;
  }

  const nextStepOffer =
    /(?:如果你需要|如有需要|接下来我可以|下一步我可以)[，,\s]*(?:我可以)?([^。？?\n；;!！]{6,40})/.exec(tail);
  if (nextStepOffer?.[1]) {
    const built = normalizeOffer(nextStepOffer[1]);
    if (built) return built;
  }

  return null;
}

function extractCoreTopic(userText: string, assistantText: string): string {
  const quotedFromUser = extractQuotedEntities(userText)[0];
  if (quotedFromUser) return quotedFromUser.slice(0, 18);

  const cleanedUser = userText
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_#>]/g, " ")
    .trim();

  const clauses = cleanedUser
    .split(/[。！？!?\n；;：:]/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 3);

  const stripFiller = (clause: string): string =>
    clause
      .replace(
        /^(?:你好[，,\s]*|嗨[，,\s]*|请问(?:一下)?[，,\s]*|麻烦(?:你)?[，,\s]*|请你?|帮我|能帮我|可以帮我|能不能|可不可以|我想让你|我想了解|我想知道|我想问(?:一下)?)+/,
        "",
      )
      .replace(
        /^(?:详细|简单|深入|仔细|快速|继续|再|系统地|全面)?(?:解释一下|解释|讲一下|讲讲|说一下|说说|分析一下|分析|介绍一下|介绍|看一下|看看|查一下|查询|对比一下|对比|比较一下|比较|总结一下|总结|梳理一下|梳理|写一个|写一份|写一段|生成一份|生成一个|聊聊|谈谈|评估一下|评估|设计一个|设计|优化一下|优化|排查一下|排查|实现一个|实现|用中文说说|什么是|为什么|如何|怎么|怎样)\s*/,
        "",
      )
      .replace(/(?:是什么|有哪些|怎么写|怎么做|是什么原因|的常见原因|的优缺点|的区别|好不好|可以吗|行不行|对吧|呢|吗|吧|啊)+$/, "")
      .replace(/^[，,、\s]+|[，,、\s]+$/g, "")
      .trim();

  for (const rawClause of clauses) {
    const subClauses = rawClause.split(/[，,]/).map((s) => stripFiller(s)).filter((s) => s.length >= 2);
    const best = subClauses.find((s) => s.length >= 3 && s.length <= 20) ?? subClauses[0];
    if (best && best.length >= 2) {
      return best.length > 18 ? best.slice(0, 18).trim() : best;
    }
  }

  const headingMatch = /(?:^|\n)#{1,3}\s+([^\n#*`]{3,20})/m.exec(assistantText);
  if (headingMatch?.[1]) {
    const h = headingMatch[1].trim();
    if (!IGNORED_QUOTED_ENTITIES.has(h)) return h;
  }

  return "";
}

/**
 * Generates a context-aware next-input suggestion strictly anchored to the
 * active session's conversation history (recent user intent, assistant reply,
 * closing questions/offers, domain entities, and executed tools).
 */
export function nextTurnSuggestion(
  messages: ChatMessage[],
  _monitorCount = 0,
  streaming = false,
): string {
  if (streaming) return "";
  const visible = messages.filter((m) => m.role !== "system" && m.text.trim().length > 0);
  const userMessages = visible.filter((m) => m.role === "user");
  if (userMessages.length < 1) return "";

  const lastMessage = visible[visible.length - 1];
  // Do not show a stale suggestion while waiting for the assistant's reply to the latest user turn.
  if (!lastMessage || lastMessage.role !== "assistant") return "";

  const lastUser = userMessages[userMessages.length - 1]!;
  const lastAssistant = lastMessage;
  const tools = lastAssistant.tools ?? [];
  const toolNames = new Set(tools.map((tool) => tool.name));
  const turnCorpus = `${lastUser.text}\n${lastAssistant.text}`;
  const turnParity = userMessages.length % 2;

  let text = "";

  // 0. Cross-task switch confirmation prompt (confirming new task + whether old task keeps running)
  if (
    /(?:是否(?:确认)?\s*(?:开启|启动|创建|新建|执行)[^。！？\n]{0,28}(?:新任务|这项任务|另一项任务|新盯盘|加购任务))/.test(
      lastAssistant.text,
    ) &&
    /(?:原有?任务|旧任务|当前任务|原任务)[^。！？\n]{0,40}(?:继续|保持|后台|暂停|停止)/.test(lastAssistant.text)
  ) {
    text = "确认开启这项新任务，原有任务继续在后台保持执行";
  }
  // 1. Recruiting / Resume prerequisite & job matching
  else if (
    /(?:尚未录入.*简历|还没有.*简历|先提供.*简历|上传.*简历|粘贴.*简历)/.test(lastAssistant.text) &&
    !toolNames.has("resume_save")
  ) {
    text = "我期望在一线城市看相关岗位，下面直接粘贴我的简历：";
  } else if (
    toolNames.has("resume_save") ||
    toolNames.has("boss_resume_match") ||
    toolNames.has("maimai_resume_match") ||
    toolNames.has("jobs_resume_match") ||
    /(?:BOSS直聘|脉脉|五维匹配|打招呼话术|简历画像)/i.test(turnCorpus)
  ) {
    text =
      turnParity === 1
        ? "针对匹配度最高的那条岗位，结合我的项目亮点再细化一版打招呼话术"
        : "按更聚焦的目标城市与薪资区间重新筛选一轮高匹配岗位";
  }
  // 2. A-share real-time market stream & quantitative analysis
  else if (
    toolNames.has("ashare_quant_analyze") ||
    toolNames.has("ashare_screen") ||
    toolNames.has("ashare_quote") ||
    /(?:A股|沪深300|前复权|量化盯盘|持仓比例|止损卖出)/i.test(turnCorpus)
  ) {
    const stock = extractStockEntity(turnCorpus);
    if (stock && stock !== "沪深300") {
      text =
        turnParity === 1
          ? `细看${stock}的60分钟K线支撑阻力位与分批买入/止损价`
          : `对比${stock}与同板块龙头的量比、MACD及相对沪深300强弱`;
    } else {
      text = "挑出当前量化评分最高的一只标的，拆解60分钟K线买点与仓位计划";
    }
  }
  // 3. Flash-sale / Shopping / Cart watch
  else if (
    toolNames.has("taobao_browser_login") ||
    toolNames.has("jd_browser_login") ||
    toolNames.has("taobao_rush_cart") ||
    toolNames.has("jd_rush_cart") ||
    toolNames.has("taobao_search") ||
    toolNames.has("jd_search") ||
    /(?:抢购|官方旗舰店|荔枝冰酒|加入购物车|补货盯盘|盯加货)/i.test(turnCorpus)
  ) {
    const product = /荔枝冰酒/.test(turnCorpus)
      ? "荔枝冰酒"
      : extractQuotedEntities(turnCorpus)[0] || "目标商品";
    if (
      /(?:未连接.*登录态|尚未扫码|扫码登录|主用淘宝.*还是京东|弹出.*扫码窗口)/.test(lastAssistant.text) &&
      !toolNames.has("jd_browser_login") &&
      !toolNames.has("taobao_browser_login")
    ) {
      text = `请说明跟踪「${product}」需要哪些平台和商品信息，暂不登录或加购`;
    } else if (
      (toolNames.has("jd_browser_login") || toolNames.has("taobao_browser_login")) &&
      /(?:超时|未完成|需要重新扫码)/.test(lastAssistant.text)
    ) {
      text = `重新弹出扫码窗口，我马上用手机扫码完成登录并锁定「${product}」`;
    } else if (/(?:单品链接|productUrl|skuId|锁定精确规格)/i.test(lastAssistant.text)) {
      text = `补充「${product}」的具体单品链接与规格：`;
    } else {
      text = `帮我核对「${product}」到货提醒的准备情况，不登录、不加购`;
    }
  }
  // 4. Daily / Weekly Briefings, Local PPT / Office diff & Activity rollups
  else if (
    toolNames.has("list_activities") ||
    toolNames.has("daily_digest") ||
    toolNames.has("weekly_digest") ||
    /(?:日报|周报|工作足迹|本地新建.*PPT|类\s*git\s*diff)/i.test(turnCorpus)
  ) {
    const doc = extractQuotedEntities(turnCorpus)[0] || extractFileEntity(turnCorpus, tools);
    text = doc
      ? `结合《${doc}》的变更明细，提炼成可直接发给团队的周报要点`
      : "把这份工作足迹与变更汇总保存为一篇在线文档，方便继续编辑导出";
  }
  // 5. Explicit closing offer / actionable follow-up proposed by the assistant
  else {
    const closingOffer = extractClosingOfferOrQuestion(lastAssistant.text);
    if (closingOffer) {
      text = closingOffer;
    }
    // 6. Heron Online Office Suite (Docs / Sheets / Slides)
    else if ([...toolNames].some((n) => n.startsWith("office_doc"))) {
      const title = extractQuotedEntities(turnCorpus)[0];
      text = title ? `继续扩写《${title}》的下一章节并补充关键细节` : "继续扩写这篇在线文档的下一章节并润色措辞";
    } else if ([...toolNames].some((n) => n.startsWith("office_sheet"))) {
      const title = extractQuotedEntities(turnCorpus)[0];
      text = title ? `在《${title}》中补充汇总统计公式与关键指标解读` : "为当前在线表格补充汇总统计行与关键数据解读";
    } else if ([...toolNames].some((n) => n.startsWith("office_slide"))) {
      const title = extractQuotedEntities(turnCorpus)[0];
      text = title ? `为《${title}》补充一页核心结论与行动计划幻灯片` : "给这套在线演示再补充一页关键数据对比与结论页";
    }
    // 7. Workspace files, coding, debugging & architecture
    else {
      const file = extractFileEntity(turnCorpus, tools);
      const topic = extractCoreTopic(lastUser.text, lastAssistant.text);
      if (toolNames.has("write_file") && file) {
        text = `检查刚写入的 ${file} 是否有边界遗漏，并补充验证用例`;
      } else if ((toolNames.has("read_file") || toolNames.has("list_files")) && file) {
        text = `围绕 ${file} 的核心逻辑，梳理潜在边界问题与改进方案`;
      } else if (/```/.test(lastAssistant.text)) {
        text = topic
          ? `针对上面「${topic}」的代码补充异常边界处理与单元测试`
          : "解释这段代码在异常与边界情况下的表现，并补充测试用例";
      } else if (toolNames.has("create_monitor") || toolNames.has("schedule_task")) {
        const monName = extractQuotedEntities(lastAssistant.text)[0] || topic;
        text = monName ? `调整「${monName}」的过滤标准与提醒频率` : "调整刚才创建的自动化任务的过滤条件与提醒频率";
      } else if (toolNames.has("arxiv_search") || toolNames.has("web_fetch") || toolNames.has("fetch_url")) {
        text = topic
          ? `提炼上面关于「${topic}」最核心的3个结论与可落地做法`
          : "提炼以上资料最核心的3个结论，并指出可落地的方向";
      } else if (/(?:对比|区别|差异|优缺点|选型|哪个好)/.test(lastUser.text)) {
        text = topic
          ? `结合实际场景给出「${topic}」的对比结论与最终选型建议`
          : "整理成一张清晰的优缺点对比表，并给出最终选型建议";
      } else if (/(?:写一|起草|润色|改写|翻译|文案|邮件|报告|提纲)/.test(lastUser.text)) {
        text = topic
          ? `把上面这份「${topic}」再精简润色一版，突出核心结论`
          : "把上面的内容再精简润色一版，让表达更干练有力";
      } else if (/(?:^|\n)\s*(?:1\.|①|-\s+\*\*|###\s+)/m.test(lastAssistant.text)) {
        text = topic
          ? `深入展开上面「${topic}」里最关键的一项并给出实操例子`
          : "挑出上面最关键的一项深入展开，并给一个具体实操例子";
      } else if (/(?:为什么|原理|怎么|如何|机制)/.test(lastUser.text)) {
        text = topic
          ? `结合具体场景举个例子，演示「${topic}」实际怎么落地`
          : "结合一个具体实际场景举个例子，说明具体该怎么落地";
      } else {
        text = topic
          ? `围绕「${topic}」继续展开具体落地步骤与注意事项`
          : "把上面的核心结论整理成一份可直接执行的分步清单";
      }
    }
  }

  return text.replace(/\s+/g, " ").trim().slice(0, 64);
}

export interface HomeContext {
  recent: Array<{ id: string; title: string; status: string; monitor?: string; at: string }>;
  onOpenResults: () => void;
  onOpenTask?: (taskId: string) => void;
}

function basenameOfPath(dir: string): string {
  const cleaned = dir.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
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

            <div className="home-starters" aria-label="只用题中材料作答，不调用工具" data-testid="home-starters">
              {chatExamples.map(({ request, material, message }, idx) => (
                <button
                  type="button"
                  key={request}
                  data-testid={`home-starter-${idx}`}
                  className="home-starter"
                  onClick={() => onSend(message)}
                  disabled={streaming}
                >
                  <strong>{request}</strong>{" "}
                  <span>{material}</span>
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
