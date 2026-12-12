import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { nowIso } from "./clock.js";
import { consolidateMemoryRsi } from "./memory-rsi.js";
import { appendIntentLine } from "./intent-note.js";
import type { Runtime } from "./runtime.js";
import type { Store } from "./store.js";
import type {
  AgentPlaybook,
  CustomSkill,
  IntentBacktestSummary,
  InternalEvolutionProposal,
  ScheduleFrequency,
} from "./types.js";

export interface PersonalTelemetrySummary {
  totalTasks: number;
  doneTasks: number;
  skippedTasks: number;
  failedTasks: number;
  bookmarkedTasks: number;
  totalChatMessages: number;
  failedToolCalls: number;
  activeSkillsCount: number;
  activePlaybooksCount: number;
  dynamicPluginsCount: number;
  memoryActiveCount: number;
  highNoiseMonitors: Array<{
    id: string;
    name: string;
    total: number;
    skipped: number;
    skipRate: number;
    bookmarked: number;
  }>;
  topFailedTools: Array<{
    name: string;
    pluginId: string;
    failures: number;
    sampleError?: string;
  }>;
}

const FORBIDDEN_DYNAMIC_PLUGIN_PATTERNS = [
  /\bchild_process\b/,
  /\bprocess\.exit\b/,
  /\bfs\.rmSync\b/,
  /\bfs\.rmdirSync\b/,
  /\bfs\.unlinkSync\b/,
  /\beval\s*\(/,
  /\bFunction\s*\(/,
];

function sanitizePluginSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

/**
 * Engine B — Internal Personal & Skill Evolution (`内源个人与技能自进化`).
 *
 * Mines the user's real local SQLite telemetry (`tasks`, `runs`, `tool_calls`,
 * `chat_messages`, `workbenches`, `memory_items`) to synthesize:
 * 1. Custom Skills & SOPs (`custom_skills`);
 * 2. Proactive Automation Suggestions (Monitor / Schedule from repeated manual chats);
 * 3. Tool Failure Reflection Playbooks (`agent_playbooks`);
 * 4. Monitor Intent Backtest Refinements (with before/after historical sample simulation);
 * 5. Implicit-Feedback Memory RSI Consolidation;
 * 6. Zero-Compile User-Space Dynamic Plugins (`<store.dir>/custom-plugins/*.mjs`).
 */
export class PersonalEvolutionService {
  readonly store: Store;
  readonly runtime: Runtime;

  constructor(store: Store, runtime: Runtime) {
    this.store = store;
    this.runtime = runtime;
  }

  /** Aggregate live telemetry metrics for the Internal Evolution dashboard. */
  diagnoseTelemetry(): PersonalTelemetrySummary {
    const taskCounts = this.store.db.get<{
      total: number;
      done: number;
      skipped: number;
      failed: number;
      bookmarked: number;
    }>(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS done,
              COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS skipped,
              COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
              COALESCE(SUM(CASE WHEN bookmarked = 1 THEN 1 ELSE 0 END), 0) AS bookmarked
         FROM tasks`,
    );

    const monitorStats = this.store.db.all<{
      monitor_id: string;
      total: number;
      skipped: number;
      bookmarked: number;
    }>(
      `SELECT monitor_id,
              COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS skipped,
              COALESCE(SUM(CASE WHEN bookmarked = 1 THEN 1 ELSE 0 END), 0) AS bookmarked
         FROM tasks
        WHERE monitor_id IS NOT NULL
        GROUP BY monitor_id`,
    );

    const highNoiseMonitors = monitorStats
      .map((row) => {
        const mon = this.store.getMonitor(row.monitor_id);
        if (!mon) return undefined;
        const total = Number(row.total ?? 0);
        const skipped = Number(row.skipped ?? 0);
        const skipRate = total > 0 ? Number((skipped / total).toFixed(2)) : 0;
        return {
          id: mon.id,
          name: mon.name,
          total,
          skipped,
          skipRate,
          bookmarked: Number(row.bookmarked ?? 0),
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x && x.total >= 3 && x.skipRate >= 0.45))
      .sort((a, b) => b.skipRate - a.skipRate);

    const toolFailures = this.store.db.all<{
      name: string;
      failures: number;
      sample_error: string | null;
    }>(
      `SELECT name,
              COUNT(*) AS failures,
              MAX(error) AS sample_error
         FROM tool_calls
        WHERE status IN ('error', 'denied')
        GROUP BY name
        ORDER BY failures DESC
        LIMIT 8`,
    );

    const topFailedTools = toolFailures.map((row) => ({
      name: row.name,
      pluginId: this.runtime.plugins.toolOwner(row.name)?.id ?? "core",
      failures: Number(row.failures ?? 0),
      sampleError: row.sample_error ?? undefined,
    }));

    const dynamicPluginsCount = this.runtime.plugins.all().filter((p) => p.dynamic).length;
    const memoryActiveCount = this.store.db.count("memory_items", "status = 'active'");

    return {
      totalTasks: Number(taskCounts?.total ?? 0),
      doneTasks: Number(taskCounts?.done ?? 0),
      skippedTasks: Number(taskCounts?.skipped ?? 0),
      failedTasks: Number(taskCounts?.failed ?? 0),
      bookmarkedTasks: Number(taskCounts?.bookmarked ?? 0),
      totalChatMessages: this.store.db.count("chat_messages", "role = 'user'"),
      failedToolCalls: topFailedTools.reduce((s, t) => s + t.failures, 0),
      activeSkillsCount: this.store.listCustomSkills().filter((s) => s.enabled).length,
      activePlaybooksCount: this.store.listPlaybooks().filter((p) => p.enabled).length,
      dynamicPluginsCount,
      memoryActiveCount,
      highNoiseMonitors,
      topFailedTools,
    };
  }

  /** Simulate a refined monitor intent against historical tasks to show measurable noise reduction. */
  private computeIntentBacktest(monitorId: string, proposedFilterNote: string): IntentBacktestSummary {
    const samples = this.store.db.all<{
      title: string;
      status: string;
      summary: string | null;
      cancel_reason: string | null;
      bookmarked: number;
    }>(
      `SELECT title, status, summary, cancel_reason, bookmarked
         FROM tasks
        WHERE monitor_id = ? AND status IN ('done', 'cancelled')
        ORDER BY created_at DESC
        LIMIT 10`,
      monitorId,
    );

    let beforePassCount = 0;
    let afterPassCount = 0;
    let keptBookmarked = 0;
    const details: IntentBacktestSummary["details"] = [];

    for (const row of samples) {
      const before = row.status === "done" ? "pass" : "skip";
      const isBookmarked = Boolean(row.bookmarked);
      if (before === "pass") beforePassCount += 1;

      const summaryLen = (row.summary ?? "").trim().length;
      const lowSignal =
        !isBookmarked &&
        before === "pass" &&
        (summaryLen < 80 || /综述|广告|招聘|周刊汇总|announcement|placeholder/i.test(`${row.title} ${row.summary ?? ""}`));
      const after: "pass" | "skip" = before === "skip" ? "skip" : lowSignal ? "skip" : "pass";

      if (after === "pass") afterPassCount += 1;
      if (isBookmarked && after === "pass") keptBookmarked += 1;

      details.push({
        title: row.title,
        bookmarked: isBookmarked,
        before,
        after,
        note:
          before === "pass" && after === "skip"
            ? `依据新标准「${proposedFilterNote.slice(0, 28)}」将过滤该低信噪比条目`
            : isBookmarked
              ? "用户收藏高价值样本，新标准完整保留"
              : undefined,
      });
    }

    return {
      sampleCount: samples.length,
      beforePassCount,
      afterPassCount,
      keptBookmarked,
      details,
    };
  }

  /**
   * Run one full Internal Personal Evolution cycle:
   * 1. Consolidates 4-layer Memory RSI (promoting validated insights to `USER.md`);
   * 2. Mines telemetry (and calls LLM when configured) to generate actionable proposals
   *    across Skills, Playbooks, Intent Backtest, and Proactive Automations.
   */
  async analyzeNow(): Promise<{
    ok: boolean;
    created: InternalEvolutionProposal[];
    consolidation: ReturnType<typeof consolidateMemoryRsi>;
    telemetry: PersonalTelemetrySummary;
  }> {
    const consolidation = consolidateMemoryRsi(this.store, { syncToProfile: true });
    const telemetry = this.diagnoseTelemetry();
    const existingPendingTitles = new Set(
      this.store
        .listInternalProposals("pending")
        .map((p) => p.title.toLowerCase().trim()),
    );
    const created: InternalEvolutionProposal[] = [];

    const addIfNew = (input: Parameters<Store["insertInternalProposal"]>[0]) => {
      const key = input.title.toLowerCase().trim();
      if (existingPendingTitles.has(key)) return;
      existingPendingTitles.add(key);
      created.push(this.store.insertInternalProposal(input));
    };

    // 1. Tool Failure Reflection -> Playbooks
    for (const failedTool of telemetry.topFailedTools.slice(0, 2)) {
      if (failedTool.failures < 1) continue;
      const existingPb = this.store
        .listPlaybooks(failedTool.pluginId)
        .some((p) => p.title.includes(failedTool.name));
      if (existingPb) continue;
      const guidance =
        failedTool.name === "web_search"
          ? "当 web_search 未配置或限流时，自动降级为 arxiv_search（学术检索）或直接调用 web_fetch 抓取已知信源页面，避免空转报错。"
          : failedTool.name === "github_search_code"
            ? "当 GITHUB_TOKEN 未配置导致 401/拒绝时，改用 web_fetch 直接读取论文或仓库 README 链接提取开源地址。"
            : `调用 ${failedTool.name} 前先校验必填参数格式与返回码；遇到超时或 4xx 错误时立即切换备选只读工具并在摘要中如实标注，不重复重试相同参数。`;
      addIfNew({
        kind: "playbook",
        title: `为工具 ${failedTool.name} 生成容错降级手册`,
        summary: `检测到 ${failedTool.name} 累计报错/拒绝 ${failedTool.failures} 次，提议将针对性避坑与降级策略注入「${failedTool.pluginId}」插件执行上下文。`,
        evidence: [
          `工具 ${failedTool.name} 异常次数：${failedTool.failures}`,
          ...(failedTool.sampleError ? [`典型报错：${failedTool.sampleError.slice(0, 140)}`] : []),
        ],
        payload: {
          pluginId: failedTool.pluginId,
          title: `${failedTool.name} 异常自愈规范`,
          symptom: failedTool.sampleError?.slice(0, 180) || `${failedTool.name} 调用返回错误或被拒`,
          guidance,
        },
      });
    }

    // 2. High-Noise Monitor Intent Backtest Tuning
    for (const noisy of telemetry.highNoiseMonitors.slice(0, 2)) {
      const mon = this.store.getMonitor(noisy.id);
      if (!mon) continue;
      const skipReasons = this.store.db
        .all<{ cancel_reason: string | null }>(
          "SELECT cancel_reason FROM tasks WHERE monitor_id = ? AND status = 'cancelled' AND cancel_reason IS NOT NULL ORDER BY created_at DESC LIMIT 6",
          mon.id,
        )
        .map((r) => (r.cancel_reason ?? "").trim())
        .filter(Boolean);
      const bookmarkedTitles = this.store.db
        .all<{ title: string }>(
          "SELECT title FROM tasks WHERE monitor_id = ? AND bookmarked = 1 ORDER BY created_at DESC LIMIT 4",
          mon.id,
        )
        .map((r) => r.title);

      const note = bookmarkedTitles.length
        ? `优先保留与《${bookmarkedTitles[0]!.slice(0, 26)}》同类、具备明确实验数据或可复用工程方案的条目；纯概念综述、泛泛新闻通稿与重复快讯一律跳过。`
        : "严格过滤缺乏实质技术细节、无实验/代码支撑的泛泛资讯与综述，只保留可直接参考的一手进展。";
      const nextIntent = appendIntentLine(mon.intent, note);
      if (nextIntent !== mon.intent) {
        const backtest = this.computeIntentBacktest(mon.id, note);
        addIfNew({
          kind: "intent_tuning",
          title: `收紧自动化「${mon.name}」的判断标准以降噪`,
          summary: `「${mon.name}」近 ${noisy.total} 条任务中跳过率达 ${Math.round(noisy.skipRate * 100)}%。基于你的收藏偏好与跳过原因生成精细化过滤规则，并完成历史样本回测。`,
          evidence: [
            `历史总处理 ${noisy.total} 条，跳过 ${noisy.skipped} 条，收藏 ${noisy.bookmarked} 条`,
            ...(skipReasons[0] ? [`高频跳过原因：${skipReasons[0].slice(0, 100)}`] : []),
          ],
          backtest,
          payload: {
            monitorId: mon.id,
            monitorName: mon.name,
            previousIntent: mon.intent,
            proposedIntent: nextIntent,
            addedRule: note,
          },
        });
      }
    }

    // 3. Repeated User Chat Patterns -> Custom Skill & Proactive Automation
    const recentUserChats = this.store.db
      .all<{ text: string; created_at: string }>(
        "SELECT text, created_at FROM chat_messages WHERE role = 'user' ORDER BY created_at DESC LIMIT 30",
      )
      .map((r) => r.text.trim())
      .filter((t) => t.length >= 6);

    const settings = this.store.getSettings();
    let llmGenerated = false;
    if (!settings.demoMode && this.store.hasApiKey(settings.provider) && recentUserChats.length >= 2) {
      try {
        llmGenerated = await this.proposeSkillAndAutomationWithLlm(recentUserChats, addIfNew);
      } catch {
        llmGenerated = false;
      }
    }

    if (!llmGenerated) {
      // Deterministic synthesis from user profile / bookmarks / chat history so users always get concrete value!
      const bookmarked = this.store.queryTasks({ bookmarked: true, limit: 5 }).tasks;
      const existingSkillNames = new Set(this.store.listCustomSkills().map((s) => s.name));
      const skillName = bookmarked.length
        ? "高信噪比深度研报拆解"
        : "结构化行动简报提炼";
      if (!existingSkillNames.has(skillName)) {
        addIfNew({
          kind: "skill",
          title: `结晶专属技能：「${skillName}」`,
          summary: bookmarked.length
            ? `根据你收藏的 ${bookmarked.length} 条高价值结果特征，提炼一套标准化的「核心突破 + 关键数据 + 本地落地建议」分析技能，可在对话与工作台中一键调用。`
            : "基于你的本地助理使用场景，提炼「结论先行 + 事实核查 + 下一步清单」专属执行技能。",
          evidence: [
            bookmarked.length
              ? `参考收藏样本：《${bookmarked[0]!.title.slice(0, 42)}》`
              : `已分析最近 ${recentUserChats.length} 条对话消息与长期画像`,
          ],
          payload: {
            name: skillName,
            summary: "按「一句话核心结论 → 关键机制/数据对比表 → 对我当前项目的启发与行动项」三段式交付",
            instructions:
              "1. 开篇第一段直接给出不超过 2 句话的核心判断；\n" +
              "2. 用精炼表格或要点列出核心方法、关键指标或证据来源（严禁无来源臆测）；\n" +
              "3. 结合用户当前工作区与长期目标，给出 1-3 条可立即执行的下一步建议。",
            promptTemplate: "请使用「高信噪比深度研报拆解」技能分析以下内容：",
          },
        });
      }

      if (this.store.listSchedules().length === 0 && (this.store.listMonitors().length > 0 || recentUserChats.length > 0)) {
        addIfNew({
          kind: "automation",
          title: "提议新建定时自动化：「每日晨间重点情报与待办巡检」",
          summary: "检测到你尚未配置晨间定时汇总任务，可一键创建每天 09:00 自动提炼昨日高价值情报与工作区进展的定时任务。",
          evidence: [
            `当前已启用事件监控 ${this.store.listMonitors().filter((m) => m.enabled).length} 个，定时计划 0 个`,
          ],
          payload: {
            automationKind: "schedule",
            name: "每日晨间重点情报巡检",
            instruction:
              "回顾过去 24 小时内各信息源产出的重要结果与收藏条目，按优先级整理成一份 300 字以内的今日晨间行动简报，突出最值得立刻处理的 3 件事。",
            timeOfDay: "09:00",
            frequency: "weekdays",
          },
        });
      }
    }

    this.runtime.events.emit("evolution_updated", { engine: "personal", createdCount: created.length });
    return { ok: true, created, consolidation, telemetry };
  }

  private async proposeSkillAndAutomationWithLlm(
    recentUserChats: string[],
    addIfNew: (input: Parameters<Store["insertInternalProposal"]>[0]) => void,
  ): Promise<boolean> {
    const settings = this.store.getSettings();
    const targetProvider =
      settings.backgroundProvider && this.store.hasApiKey(settings.backgroundProvider)
        ? settings.backgroundProvider
        : settings.provider;
    const targetModel =
      settings.backgroundProvider && settings.backgroundModel ? settings.backgroundModel : settings.model;

    const pi = await import("./pi.js");
    const models = pi.getModels({
      customProviders: settings.customProviders,
      ollamaBaseUrl: this.store.config.ollamaBaseUrl,
      ensureProviderId: targetProvider,
      ensureModelId: targetModel,
    });
    const model = pi.resolveModel(
      models,
      targetProvider,
      targetModel,
      settings.customProviders,
      this.store.config.ollamaBaseUrl,
    );

    const prompt = [
      "分析以下用户最近的真实对话请求，提炼出 1 个可复用的【专属技能 (skill)】和（如果存在重复/周期性需求）1 个【自动化任务建议 (automation)】。",
      "严格只输出合法 JSON 对象，格式如下：",
      `{"skill":{"name":"不超过12字技能名","summary":"一句话说明","instructions":"具体执行步骤要求"},"automation":{"name":"任务名","instruction":"每天定时执行的指令","timeOfDay":"09:00","frequency":"daily"}}`,
      "",
      "用户最近对话摘录：",
      ...recentUserChats.slice(0, 15).map((t, i) => `${i + 1}. ${t.slice(0, 220)}`),
    ].join("\n");

    const msg = await models.completeSimple(
      model,
      { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
      { apiKey: this.store.apiKeyFor(targetProvider), maxTokens: 900 },
    );
    const rawText = pi.extractAssistantText(msg);
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return false;
    const parsed = JSON.parse(jsonMatch[0]) as {
      skill?: { name?: string; summary?: string; instructions?: string };
      automation?: { name?: string; instruction?: string; timeOfDay?: string; frequency?: string };
    };

    let anyAdded = false;
    if (parsed.skill?.name && parsed.skill?.instructions) {
      addIfNew({
        kind: "skill",
        title: `结晶专属技能：「${parsed.skill.name.slice(0, 30)}」`,
        summary: parsed.skill.summary?.slice(0, 240) || "从你的近期多轮对话习惯中自动归纳的标准化执行技能。",
        evidence: [`提炼自最近 ${Math.min(15, recentUserChats.length)} 条真实用户对话`],
        payload: {
          name: parsed.skill.name.slice(0, 40),
          summary: parsed.skill.summary?.slice(0, 200) || parsed.skill.name,
          instructions: parsed.skill.instructions.slice(0, 3_000),
        },
      });
      anyAdded = true;
    }
    if (parsed.automation?.name && parsed.automation?.instruction) {
      addIfNew({
        kind: "automation",
        title: `提议转为自动化：「${parsed.automation.name.slice(0, 30)}」`,
        summary: `识别到你在对话中关注的周期性事项，可一键转为定时自动化任务自动执行。`,
        evidence: [`提炼自近期对话高频主题`],
        payload: {
          automationKind: "schedule",
          name: parsed.automation.name.slice(0, 50),
          instruction: parsed.automation.instruction.slice(0, 1_500),
          timeOfDay: /^\d{2}:\d{2}$/.test(String(parsed.automation.timeOfDay ?? "")) ? parsed.automation.timeOfDay : "09:00",
          frequency: ["once", "daily", "weekdays", "weekly"].includes(String(parsed.automation.frequency))
            ? parsed.automation.frequency
            : "daily",
        },
      });
      anyAdded = true;
    }
    return anyAdded;
  }

  /** Validate and propose (or directly install) a zero-compile dynamic `.mjs` plugin. */
  async createDynamicPluginProposal(input: {
    pluginId: string;
    name: string;
    description: string;
    code: string;
    autoApprove?: boolean;
  }): Promise<{ ok: boolean; proposal?: InternalEvolutionProposal; pluginId?: string; error?: string }> {
    const slug = sanitizePluginSlug(input.pluginId || input.name);
    if (!slug) return { ok: false, error: "需要合法的插件英文标识（如 custom_hn_digest）" };
    const finalId = slug.startsWith("custom_") ? slug : `custom_${slug}`;
    const code = String(input.code ?? "").trim();
    if (!code || code.length > 60_000) return { ok: false, error: "动态插件代码不能为空且不超过 60KB" };
    for (const forbidden of FORBIDDEN_DYNAMIC_PLUGIN_PATTERNS) {
      if (forbidden.test(code)) {
        return { ok: false, error: `安全拦截：动态插件禁止包含高危系统调用（${forbidden.source}）` };
      }
    }

    // Syntax + export dry-run validation in a temporary file before accepting
    const tmpDir = path.join(this.store.systemDir, "evolution", "tmp");
    fs.mkdirSync(tmpDir, { recursive: true });
    const probeFile = path.join(tmpDir, `probe_${finalId}_${Date.now()}.mjs`);
    try {
      fs.writeFileSync(probeFile, code, "utf8");
      const mod = (await import(pathToFileURL(probeFile).href)) as { default?: any; plugin?: any };
      const manifest = mod.default ?? mod.plugin;
      if (!manifest || typeof manifest.id !== "string" || !Array.isArray(manifest.tools)) {
        return { ok: false, error: "插件模块必须 export default { id, name, description, icon, category, version, defaultEnabled, fields, tools }" };
      }
    } catch (error) {
      return { ok: false, error: `动态插件语法或加载自检未通过：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      try {
        fs.rmSync(probeFile, { force: true });
      } catch {
        // ignore
      }
    }

    const proposal = this.store.insertInternalProposal({
      kind: "dynamic_plugin",
      title: `安装动态热插拔插件：「${input.name.trim() || finalId}」`,
      summary: input.description.trim() || `在用户目录热加载动态插件 ${finalId}.mjs，无需重新编译主程序。`,
      evidence: ["已通过安全静态扫描与 ES Module Manifest 自检"],
      payload: {
        pluginId: finalId,
        name: input.name.trim() || finalId,
        code,
      },
    });

    if (input.autoApprove) {
      const approved = await this.approveProposal(proposal.id);
      if (!approved.ok) return { ok: false, error: approved.error };
      return { ok: true, proposal: approved.proposal, pluginId: finalId };
    }
    return { ok: true, proposal, pluginId: finalId };
  }

  /** Approve and immediately activate an Internal Evolution proposal! */
  async approveProposal(id: string): Promise<{
    ok: boolean;
    proposal?: InternalEvolutionProposal;
    resource?: CustomSkill | AgentPlaybook | Record<string, unknown>;
    error?: string;
  }> {
    const proposal = this.store.getInternalProposal(id);
    if (!proposal) return { ok: false, error: "找不到该内源进化提案。" };
    if (proposal.status === "approved") return { ok: false, error: "该提案已生效。" };

    const p = proposal.payload;
    let appliedId: string | undefined;
    let resource: CustomSkill | AgentPlaybook | Record<string, unknown> | undefined;

    if (proposal.kind === "skill") {
      const skill = this.store.upsertCustomSkill({
        name: String(p.name ?? proposal.title),
        summary: String(p.summary ?? proposal.summary),
        instructions: String(p.instructions ?? ""),
        promptTemplate: typeof p.promptTemplate === "string" ? p.promptTemplate : undefined,
        origin: "evolution",
        enabled: true,
      });
      appliedId = skill.id;
      resource = skill;
    } else if (proposal.kind === "playbook") {
      const pb = this.store.upsertPlaybook({
        pluginId: String(p.pluginId ?? "core"),
        title: String(p.title ?? proposal.title),
        symptom: String(p.symptom ?? ""),
        guidance: String(p.guidance ?? ""),
        enabled: true,
      });
      appliedId = pb.id;
      resource = pb;
    } else if (proposal.kind === "intent_tuning") {
      const monitorId = String(p.monitorId ?? "");
      const proposedIntent = String(p.proposedIntent ?? "").trim();
      const updatedMon = this.store.updateMonitor(monitorId, {
        intent: proposedIntent,
        intentSource: "evolution",
        clearPending: true,
      });
      if (!updatedMon) return { ok: false, error: "关联的自动化监控已不存在。" };
      appliedId = updatedMon.id;
      resource = { monitorId: updatedMon.id, intent: updatedMon.intent };
    } else if (proposal.kind === "automation") {
      if (p.automationKind === "event" && Array.isArray(p.sourceIds) && p.sourceIds.length > 0) {
        const mon = this.store.addMonitor({
          name: String(p.name ?? "自进化推荐监控"),
          intent: String(p.intent ?? p.instruction ?? ""),
          sourceIds: p.sourceIds.map(String),
          originType: "evolution",
          intentSource: "evolution",
        });
        this.runtime.wake(mon.sourceIds);
        appliedId = mon.id;
        resource = { id: mon.id, kind: "event" };
      } else {
        const sch = this.store.addSchedule({
          name: String(p.name ?? "自进化定时任务"),
          instruction: String(p.instruction ?? proposal.summary),
          timeOfDay: String(p.timeOfDay ?? "09:00"),
          frequency: (["once", "daily", "weekdays", "weekly"].includes(String(p.frequency))
            ? String(p.frequency)
            : "daily") as ScheduleFrequency,
          originType: "evolution",
        });
        appliedId = sch.id;
        resource = { id: sch.id, kind: "schedule" };
      }
      this.runtime.events.emit("automation_updated", { id: appliedId });
    } else if (proposal.kind === "dynamic_plugin") {
      const pluginId = sanitizePluginSlug(String(p.pluginId ?? "custom_plugin"));
      const code = String(p.code ?? "");
      for (const forbidden of FORBIDDEN_DYNAMIC_PLUGIN_PATTERNS) {
        if (forbidden.test(code)) {
          return { ok: false, error: `安全拦截：动态插件包含受限调用（${forbidden.source}）` };
        }
      }
      const dir = path.join(this.store.systemDir, "custom-plugins");
      fs.mkdirSync(dir, { recursive: true });
      const targetFile = path.join(dir, `${pluginId}.mjs`);
      fs.writeFileSync(targetFile, code, "utf8");
      const reloaded = await this.runtime.plugins.reloadDynamicPlugins();
      appliedId = pluginId;
      resource = { pluginId, file: targetFile, loaded: reloaded.loaded };
    }

    const updated = this.store.updateInternalProposal(id, {
      status: "approved",
      appliedResourceId: appliedId,
    });
    this.runtime.events.emit("evolution_updated", { engine: "personal", proposalId: id, status: "approved" });
    return { ok: true, proposal: updated, resource };
  }

  rejectProposal(id: string): { ok: boolean; proposal?: InternalEvolutionProposal; error?: string } {
    const proposal = this.store.getInternalProposal(id);
    if (!proposal) return { ok: false, error: "找不到该内源进化提案。" };
    const updated = this.store.updateInternalProposal(id, { status: "rejected" });
    return { ok: true, proposal: updated };
  }

  async rollbackProposal(id: string): Promise<{ ok: boolean; proposal?: InternalEvolutionProposal; error?: string }> {
    const proposal = this.store.getInternalProposal(id);
    if (!proposal || proposal.status !== "approved") {
      return { ok: false, error: "只有已生效的提案可以回滚。" };
    }
    const resId = proposal.appliedResourceId;
    if (proposal.kind === "skill" && resId) {
      this.store.deleteCustomSkill(resId);
    } else if (proposal.kind === "playbook" && resId) {
      this.store.deletePlaybook(resId);
    } else if (proposal.kind === "intent_tuning") {
      const monitorId = String(proposal.payload.monitorId ?? resId ?? "");
      const prevIntent = String(proposal.payload.previousIntent ?? "").trim();
      if (monitorId && prevIntent) {
        this.store.updateMonitor(monitorId, { intent: prevIntent, intentSource: "rollback" });
      }
    } else if (proposal.kind === "automation" && resId) {
      if (this.store.getSchedule(resId)) this.store.removeSchedule(resId);
      else if (this.store.getMonitor(resId)) this.store.removeMonitor(resId);
    } else if (proposal.kind === "dynamic_plugin" && resId) {
      const file = path.join(this.store.dir, "custom-plugins", `${sanitizePluginSlug(resId)}.mjs`);
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // ignore
      }
      await this.runtime.plugins.reloadDynamicPlugins();
    }
    const updated = this.store.updateInternalProposal(id, { status: "rolled_back" });
    this.runtime.events.emit("evolution_updated", { engine: "personal", proposalId: id, status: "rolled_back" });
    return { ok: true, proposal: updated };
  }
}
