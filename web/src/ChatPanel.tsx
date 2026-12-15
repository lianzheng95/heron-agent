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
      text = `我主用京东，帮我直接弹出京东扫码窗口登录，随后自动锁定「${product}」盯紧加货`;
    } else if (
      (toolNames.has("jd_browser_login") || toolNames.has("taobao_browser_login")) &&
      /(?:超时|未完成|需要重新扫码)/.test(lastAssistant.text)
    ) {
      text = `重新弹出扫码窗口，我马上用手机扫码完成登录并锁定「${product}」`;
    } else if (/(?:单品链接|productUrl|skuId|锁定精确规格)/i.test(lastAssistant.text)) {
      text = `补充「${product}」的具体单品链接与规格：`;
    } else {
      text = `立即再巡检一次「${product}」最新加货库存，确认每30秒常驻蹲守状态`;
    }
  }
  // 4. Daily / Weekly Briefings, Local PPT / Office diff & Activity rollups
  else if (
    toolNames.has("list_activities") ||
    toolNames.has("daily_digest") ||
    toolNames.has("weekly_report") ||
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
      } else if (toolNames.has("arxiv_search") || toolNames.has("web_search") || toolNames.has("fetch_url")) {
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
 * Four flagship default recommended tips showcased on a fresh conversation:
 *   1. Always-on A-share quantitative market watch (real-time stream + buy/sell/stop-loss/position %, strictly no auto-trading)
 *   2. Always-on flash-sale sniping ("在悦荔官方旗舰店抢购一瓶荔枝冰酒" -> auto add-to-cart & notify user to pay)
 *   3. Always-on recruiting integration (Maimai & BOSS Zhipin -> interactive resume prerequisite first, then job matching & outreach)
 *   4. Full-system operation capture + `git diff`-style change rollup + zero-Feishu external local PPT/Office perception for Daily/Weekly Briefings
 */
export const DEFAULT_RECOMMENDED_TIPS: readonly [string, string, string, string] = [
  "帮我开启 A股常驻量化盯盘：实时获取沪深行情与 K 线数据流做多因子量化分析，当认为某只股票值得买入时提醒我，告知建议买入价格、目标与止损卖出价格及持仓比例（仅盯盘提醒，不代客买卖）",
  "在悦荔官方旗舰店抢购一瓶荔枝冰酒：作为常驻抢购任务持续紧盯放货动态，一旦上架有货自动加入购物车并立即提醒我确认付款",
  "接入脉脉与 BOSS直聘开启常驻求职盯岗与辅助投递：请先与我交互获取我的简历，再匹配合适岗位并生成定制打招呼话术",
  "抓取并汇总我在系统内外的全部操作（含未接入飞书时本地新建或编辑的 PPT、文档及类 git diff 变更差异），生成今日日报与周报素材",
];

/**
 * Generates contextual starter tips on `新会话`:
 * - Prioritizes unactivated flagship default tips (`DEFAULT_RECOMMENDED_TIPS`) so a user
 *   always sees the 4 core capabilities out of the box (and keeps remaining ones visible
 *   across consecutive new sessions),
 * - Fills any remaining slots (up to 4) with personalized follow-ups from the user's
 *   active monitors, Heron Office / local PPT activities, workbenches, and `USER.md`.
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

  const monitors = home.monitors ?? [];
  const schedules = home.schedules ?? [];
  const monitorCorpus = monitors.map((m) => `${m.name} ${m.intent}`).join(" ");

  const hasAshareMonitor = /(A股|沪深|股票|量化盯盘|买入价格|持仓比例)/i.test(monitorCorpus);
  const hasRushShopMonitor = /(悦荔|荔枝冰酒|抢购|自动加入购物车)/i.test(monitorCorpus);
  const hasRecruitingMonitor = /(BOSS|直聘|脉脉|招聘|求职|盯岗|投递简历)/i.test(monitorCorpus);

  // 1. Keep unactivated flagship default recommended tips front and center
  if (!hasAshareMonitor) pushTip(DEFAULT_RECOMMENDED_TIPS[0]);
  if (!hasRushShopMonitor) pushTip(DEFAULT_RECOMMENDED_TIPS[1]);
  if (!hasRecruitingMonitor) pushTip(DEFAULT_RECOMMENDED_TIPS[2]);

  // Enrich Tip 4 when a local PPT or Heron Office document was recently touched, otherwise show standard Tip 4
  const localPptOrOffice = (home.recentActivities ?? []).find(
    (a) =>
      /PPT|\.pptx/i.test(`${a.title} ${a.summary ?? ""}`) ||
      a.kind === "office_slide" ||
      a.kind === "office_doc" ||
      a.kind === "office_sheet",
  );
  if (localPptOrOffice && monitors.length > 0) {
    const quoted = /《([^》]+)》/.exec(localPptOrOffice.title)?.[1] ?? localPptOrOffice.title.slice(0, 16);
    const shortName = quoted.length > 16 ? `${quoted.slice(0, 16)}…` : quoted;
    pushTip(
      `抓取并汇总我今天在系统内外的全部操作（含刚感知到的《${shortName}》与代码类 git diff 变更差异），生成结构化日报`,
    );
  } else {
    pushTip(DEFAULT_RECOMMENDED_TIPS[3]);
  }

  if (tips.length >= 4) {
    return tips.slice(0, 4);
  }

  // 2. Active monitor contextual follow-ups (fills slots once flagship monitors are already running)
  const activeMonitors = monitors.filter((m) => m.enabled);
  const pausedMonitors = monitors.filter((m) => !m.enabled);

  for (const monitor of activeMonitors) {
    const label = monitor.name.length > 14 ? `${monitor.name.slice(0, 14)}…` : monitor.name;
    const corpus = `${monitor.name} ${monitor.intent}`;
    if (/A股|沪深|量化|股票|买入|持仓/.test(corpus)) {
      pushTip(`立即对「${label}」观察池执行一次盘中多因子量化扫描，更新最新买卖区间与仓位建议`);
    } else if (/旗舰店|抢购|荔枝冰酒|盯货|补货|库存|购物车|淘宝|京东/.test(corpus)) {
      pushTip(`检查「${label}」最新库存与加购状态，或补充具体单品链接以精准锁定规格`);
    } else if (/BOSS|直聘|脉脉|招聘|盯岗|简历/.test(corpus)) {
      pushTip(`根据我的最新简历画像刷新「${label}」高匹配岗位，并优化打招呼话术`);
    } else if (/换汇|汇率|日元|美元|金价|理财|基金/.test(corpus)) {
      pushTip(`结合「${label}」分析近期价格波动区间，微调触发提醒阈值`);
    } else if (/机票|酒店|假期|出行|航线|特价|旅行/.test(corpus)) {
      pushTip(`在「${label}」基础上补充备选出行日期或住宿预算条件`);
    } else if (/实验室|论文|arXiv|AI|大模型|Agent|开源|科研/i.test(corpus)) {
      pushTip(`汇总「${label}」追踪方向的核心进展，挑出最值得细读的一项`);
    } else {
      pushTip(`优化「${label}」的判断标准，让后续推送更贴合我当前的需求`);
    }
    if (tips.length >= 4) break;
  }

  // 3. User profile signals & recent results / schedules / workbenches
  if (tips.length < 4 && home.recent.length > 0) {
    const latest = home.recent[0];
    const targetName = latest.monitor || latest.title.slice(0, 14);
    pushTip(`复盘「${targetName}」最近的交付结果，提炼关键变化与下一步动作`);
  }

  const profileHints = (home.profileHints ?? [])
    .map((item) => ({ dimension: item.dimension, text: cleanHintPhrase(item.text) }))
    .filter((item) => item.text.length >= 3);
  for (const item of profileHints) {
    if (tips.length >= 4) break;
    const snippet = item.text.length > 16 ? `${item.text.slice(0, 16)}…` : item.text;
    pushTip(`围绕我关注的「${snippet}」，筛选近期关键进展并给出行动建议`);
  }

  if (tips.length < 4 && schedules.length > 0) {
    const sched = schedules.find((s) => s.enabled) ?? schedules[0];
    const label = (sched.name || sched.instruction).slice(0, 14);
    pushTip(`预览定时任务「${label}」的输出结构，并按我的阅读习惯微调`);
  }

  if (tips.length < 4 && pausedMonitors.length > 0) {
    const paused = pausedMonitors[0];
    const label = paused.name.length > 14 ? `${paused.name.slice(0, 14)}…` : paused.name;
    pushTip(`查看已暂停任务「${label}」，评估调整条件后是否重新开启`);
  }

  if (tips.length < 4 && (home.workbenches ?? []).length > 0) {
    const wb = home.workbenches![0];
    pushTip(`结合专业工作台「${wb.name}」的近期内容，整理下一步执行清单`);
  }

  const wsBase = basenameOfPath(home.workspace || "");
  const fallbackPool = [
    ...DEFAULT_RECOMMENDED_TIPS,
    wsBase ? `查看本地工作目录「${wsBase}」里有哪些文件，帮我做个变更与结构梳理` : "梳理当前本地工作区中的文件与近期任务进展",
  ];
  const offset = hashSeed(`${home.user}:${home.ownerName ?? ""}:${monitors.length}:${schedules.length}`) % fallbackPool.length;
  for (let i = 0; i < fallbackPool.length && tips.length < 4; i += 1) {
    pushTip(fallbackPool[(offset + i) % fallbackPool.length]);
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

            <div className="home-starters" aria-label="个性化推荐提示" data-testid="home-starters">
              {personalizedTips.map((starter, idx) => (
                <button
                  type="button"
                  key={starter}
                  data-testid={`home-starter-${idx}`}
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
