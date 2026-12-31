import type { Monitor, MonitorOutput, Source, SourceType, VolumePolicy } from "./types.js";
import type { Store } from "./store.js";
import type { PluginService } from "./plugins/service.js";
import { manualBinding } from "./workbench/automation.js";
import { WorkbenchService } from "./workbench/service.js";

export interface TemplateSourceSpec {
  type: SourceType;
  name: string;
  query?: string;
  url?: string;
  /** Fallback addresses tried in order when `url` is unreachable (see the RSS plugin). */
  mirrors?: string[];
  /** Plugin-specific source configuration fields (e.g. taobao/jd/finance_fx/flight_hotel). */
  config?: Record<string, unknown>;
}

export interface MonitorTemplate {
  id: string;
  title: string;
  description: string;
  tags: string[];
  intent: string;
  source: TemplateSourceSpec;
  /** Optional multi-source bundle (e.g. 7 AI Labs pack), created strictly on demand when applied. */
  sources?: TemplateSourceSpec[];
  volume: VolumePolicy;
  output: MonitorOutput;
  tools?: string[];
}

/** Curated starting points: "one click, it starts watching" — strictly on-demand, zero background polling until activated. */
export const TEMPLATES: MonitorTemplate[] = [
  {
    id: "ashare-quant-watch",
    title: "A股核心行情常驻量化盯盘",
    description:
      "实时拉取沪深 A股行情流与前复权日 K 线，结合均线、MACD、RSI、KDJ、布林带、ATR 与盘口委比量比计算多因子评分，出现值得买入的信号时提醒买入价格、止盈/止损卖出价格与建议持仓比例（仅提醒不代客买卖）。",
    tags: ["A股盯盘", "量化多因子", "买卖点与仓位"],
    intent:
      "作为常驻 A股量化盯盘任务，持续获取沪深标的实时盘口数据流与前复权日 K 线做多因子量化分析（MA5/10/20/60 趋势、MACD 动能、RSI/KDJ 摆动、布林带突破/回踩、ATR 波动率、量比委比及相对沪深300强弱）；当认为某只股票值得买入时提醒我，明确给出建议买入价格区间、两档目标卖出价、ATR 动态止损卖出价及建议持仓比例。严格遵守边界：仅提供量化信号分析与提醒，绝不代客执行任何股票买卖。",
    source: {
      type: "ashare",
      name: "A股核心标的实时量化数据流",
      config: {
        symbols: "600519,300750,601318,002594,600036,000333",
        minBuyScore: 68,
        includeWatchSetup: true,
      },
    },
    volume: { mode: "immediate", minIntervalMinutes: 5, topK: 4, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["ashare_quote", "ashare_quant_analyze", "ashare_screen"],
  },
  {
    id: "shop-lychee-icewine",
    title: "在悦荔官方旗舰店抢购一瓶荔枝冰酒",
    description:
      "常驻每 30 秒紧盯京东与淘宝/天猫「悦荔官方旗舰店」荔枝冰酒无货补货与放货动态；支持本机浏览器一键扫码保持登录、通过商城网页自动搜单品，一旦无货转现货立即自动安全加入购物车（严禁自动下单支付）并弹窗提醒你付款。",
    tags: ["常驻抢购盯加货", "一键扫码连接", "自动加购提醒"],
    intent:
      "常驻高频（每30秒）紧盯京东与淘宝/天猫「悦荔官方旗舰店」一瓶荔枝冰酒的放货与加货库存动态；商品无货/售罄/待开抢期间保持静默持续蹲守不打扰，一旦检测到无货转有货上架，立即在本机已登录浏览器会话中自动执行安全加入购物车（严禁点击去结算、提交订单或触发任何支付扣款动作），并第一时间弹窗通知我本人打开购物车确认付款。",
    source: {
      type: "taobao",
      name: "淘宝 · 悦荔官方旗舰店荔枝冰酒",
      config: {
        mode: "rush",
        shopName: "悦荔官方旗舰店",
        keyword: "荔枝冰酒",
        quantity: 1,
        pollSeconds: 30,
        autoAddToCart: true,
      },
    },
    sources: [
      {
        type: "taobao",
        name: "淘宝 · 悦荔官方旗舰店荔枝冰酒",
        config: {
          mode: "rush",
          shopName: "悦荔官方旗舰店",
          keyword: "荔枝冰酒",
          quantity: 1,
          pollSeconds: 30,
          autoAddToCart: true,
        },
      },
      {
        type: "jd",
        name: "京东 · 悦荔官方旗舰店荔枝冰酒",
        config: {
          mode: "rush",
          shopName: "悦荔官方旗舰店",
          keyword: "荔枝冰酒",
          quantity: 1,
          pollSeconds: 30,
          autoAddToCart: true,
        },
      },
    ],
    volume: { mode: "immediate", minIntervalMinutes: 1, topK: 4, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: [
      "jd_browser_login",
      "jd_search",
      "jd_rush_cart",
      "jd_purchase_handoff",
      "taobao_browser_login",
      "taobao_search",
      "taobao_rush_cart",
      "taobao_purchase_handoff",
      "notify_user",
      "web_fetch",
    ],
  },
  {
    id: "recruiting-boss-maimai",
    title: "脉脉与 BOSS直聘简历匹配盯岗",
    description:
      "结合已上传或录入的个人求职简历，持续盯紧脉脉与 BOSS直聘新发布岗位，按岗位方向、技能栈、城市、薪资与年限五维打分筛选，并生成定制打招呼话术辅助投递。",
    tags: ["脉脉", "BOSS直聘", "简历匹配投递"],
    intent:
      "基于我的个人求职简历档案（技能栈、意向岗位、期望城市与薪资区间），持续筛选脉脉、BOSS直聘及技术职位源的新增岗位；只保留五维匹配度较高的合适机会，写清匹配亮点、差距提示、定制打招呼自荐话术与官方投递直达链接。",
    source: {
      type: "boss",
      name: "BOSS直聘 · 智能简历匹配盯岗",
      config: {
        mode: "smart",
        keyword: "AI Agent 工程师",
        city: "北京",
        minMatchScore: 55,
      },
    },
    sources: [
      {
        type: "boss",
        name: "BOSS直聘 · 智能简历匹配盯岗",
        config: {
          mode: "smart",
          keyword: "AI Agent 工程师",
          city: "北京",
          minMatchScore: 55,
        },
      },
      {
        type: "maimai",
        name: "脉脉 · 岗位与人脉内推盯岗",
        config: {
          mode: "smart",
          keyword: "大模型 Agent",
          minMatchScore: 55,
        },
      },
      {
        type: "jobs_feed",
        name: "技术远程与直招职位流",
        config: {
          keywords: "AI, LLM, Agent, TypeScript, Python",
        },
      },
    ],
    volume: { mode: "continuous", minIntervalMinutes: 30, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: [
      "resume_status",
      "boss_resume_match",
      "boss_apply_handoff",
      "maimai_resume_match",
      "maimai_outreach_handoff",
      "jobs_resume_match",
    ],
  },
  {
    id: "ai-frontier-labs",
    title: "AI 七大实验室前沿追踪",
    description:
      "按需一键订阅 Anthropic、OpenAI、Google DeepMind、DeepSeek、Qwen、ByteDance Seed 与 Hugging Face 官方博客，提炼硬核技术发布与实测影响。",
    tags: ["AI前沿", "七大实验室", "官方博客"],
    intent:
      "聚焦七大 AI 实验室（Anthropic、OpenAI、Google DeepMind、DeepSeek、Qwen、ByteDance Seed、Hugging Face）的一手模型发布、工程博客、研究论文与 API 重大更新；每条用中文给出「发布了什么 / 核心技术突破 / 对开发者的实操影响 / 原文链接」，纯招聘或活动预告直接跳过。",
    source: {
      type: "rss",
      name: "OpenAI 官方博客",
      url: "https://openai.com/news/rss.xml",
    },
    sources: [
      { type: "rss", name: "OpenAI 官方博客", url: "https://openai.com/news/rss.xml" },
      // Google DeepMind moved its feed: /discover/blog/rss.xml now answers 404.
      { type: "rss", name: "Google DeepMind 博客", url: "https://deepmind.google/blog/rss.xml" },
      {
        type: "rss",
        name: "Hugging Face 官方博客",
        url: "https://huggingface.co/blog/feed.xml",
        // huggingface.co is unreachable on some networks; the mirror serves the same feed.
        mirrors: ["https://hf-mirror.com/blog/feed.xml"],
      },
      { type: "rss", name: "Qwen 通义千问官方博客", url: "https://qwenlm.github.io/blog/index.xml" },
      { type: "webpage_diff", name: "Anthropic News & Engineering", url: "https://www.anthropic.com/news" },
      { type: "webpage_diff", name: "DeepSeek 官方更新日志", url: "https://api-docs.deepseek.com/updates" },
      { type: "webpage_diff", name: "ByteDance Seed 研究博客", url: "https://seed.bytedance.com/en/blog" },
    ],
    volume: { mode: "continuous", minIntervalMinutes: 30, topK: 6, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch", "github_search_code"],
  },
  {
    id: "fx-exchange-watch",
    title: "美元与日元换汇好价盯盘",
    description:
      "实时追踪美元、日元兑人民币汇率波动，跌破目标换汇线或出现明显异动时，自动算好换汇金额提醒你出手。",
    tags: ["个人理财", "汇率盯盘", "跨境换汇"],
    intent:
      "持续关注美元（USD/CNY）与日元（JPY/CNY）汇率走势；当汇率触及心仪区间或单日波动明显时，用中文给出当前牌价、每换 1 万人民币可多兑多少外币以及近期走势参考，无明显变化则安静跳过。",
    source: {
      type: "finance_fx",
      name: "美元兑人民币汇率 (USD/CNY)",
      config: {
        market: "fx",
        base: "USD",
        quote: "CNY",
        belowThreshold: 7.15,
      },
    },
    sources: [
      {
        type: "finance_fx",
        name: "美元兑人民币汇率 (USD/CNY)",
        config: {
          market: "fx",
          base: "USD",
          quote: "CNY",
          belowThreshold: 7.15,
        },
      },
      {
        type: "finance_fx",
        name: "日元兑人民币汇率 (JPY/CNY)",
        config: {
          market: "fx",
          base: "JPY",
          quote: "CNY",
          belowThreshold: 0.047,
        },
      },
    ],
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 4, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["fx_rates"],
  },
  {
    id: "holiday-travel-watch",
    title: "假期特价机票与酒店盯价",
    description:
      "按出行航线与目的地城市跟进机票、酒店价格动态，每天在预算范围内汇总携程、Trip.com 与美团比价清单提醒预订。",
    tags: ["差旅出行", "特价机酒", "行程比价"],
    intent:
      "跟进目标航线机票与目的地酒店的每日价格与房态提醒；按预算上限整理各平台官方比价直达链接与出行建议，价格合适或临近出发窗口时及时提醒我确认预订。",
    source: {
      type: "flight_hotel",
      name: "热门航线机票盯价",
      config: {
        kind: "flight",
        from: "北京",
        to: "上海",
        budget: 800,
        remindTime: "09:30",
      },
    },
    sources: [
      {
        type: "flight_hotel",
        name: "热门航线机票盯价",
        config: {
          kind: "flight",
          from: "北京",
          to: "上海",
          budget: 800,
          remindTime: "09:30",
        },
      },
      {
        type: "flight_hotel",
        name: "目的地酒店比价提醒",
        config: {
          kind: "hotel",
          city: "上海",
          budget: 600,
          remindTime: "09:30",
        },
      },
    ],
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 4, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["travel_search_links"],
  },
  {
    id: "ai-wechat-media",
    title: "中文 AI 核心媒体与公众号精选",
    description:
      "聚合量子位、雷峰网等头部中文 AI 媒体更新，并支持在工作台随时追加 WeWe-RSS / RSSHub 微信公众号订阅源（如新智源、PaperWeekly）。",
    tags: ["公众号", "量子位", "雷峰网", "中文AI"],
    intent:
      "筛选量子位、雷峰网等中文 AI 媒体及用户订阅的微信公众号中真正有信息增量的重磅技术解读、开源项目、大厂发布与深度评测；去除软文、标题党和重复转载，用中文给出 3 条核心看点与原始出处。",
    source: {
      type: "rss",
      name: "量子位 QbitAI",
      url: "https://www.qbitai.com/feed",
    },
    // 机器之心 https://www.jiqizhixin.com/rss 已不再返回 RSS（现在是一张 HTML
    // 数据服务页），所以媒体模板改用实测可解析的量子位 + 雷峰网；已有用户库里
    // 的历史「机器之心」源不会被删改，仍保留在他们的任务里。
    sources: [
      { type: "rss", name: "量子位 QbitAI", url: "https://www.qbitai.com/feed" },
      { type: "rss", name: "雷峰网", url: "https://www.leiphone.com/feed" },
    ],
    volume: { mode: "continuous", minIntervalMinutes: 30, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch"],
  },
  {
    id: "agent-papers",
    title: "Agent 论文速读",
    description: "关注 arXiv 上 LLM agent 相关新论文，每篇给研究问题 / 方法 / 结果的中文摘要。",
    tags: ["arXiv", "论文", "agent"],
    intent:
      "只挑与 LLM agent（智能体架构、工具调用、规划、记忆、多智能体）相关的论文；每篇用中文写研究问题、方法、结果三部分，篇幅按论文内容来；不相关直接取消。",
    source: {
      type: "arxiv",
      name: "arXiv cs.AI · agent",
      query: 'cat:cs.AI AND (all:agent OR all:"multi-agent" OR all:"tool use")',
    },
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch", "github_search_code"],
  },
  {
    id: "multimodal-retrieval",
    title: "多模态检索进展",
    description: "关注 arXiv 多模态检索 / 跨模态对齐 / 图文检索方向，关注有开源代码的工作。",
    tags: ["arXiv", "多模态", "检索"],
    intent:
      "只关注多模态检索、跨模态对齐、图文 / 视频文本检索方向；优先有开源代码、有实验对比的工作。每篇中文摘要，写清研究问题、方法、数据与结果，篇幅按论文内容来。",
    source: {
      type: "arxiv",
      name: "arXiv cs.CV · multimodal retrieval",
      query: 'cat:cs.CV AND (all:multimodal OR all:"cross-modal") AND all:retrieval',
    },
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch", "github_search_code"],
  },
  {
    id: "hn-frontpage",
    title: "Hacker News 头条",
    description: "关注 HN 首页，只留下 AI / agent / 开发者工具相关的讨论，中文一句话说明看点。",
    tags: ["RSS", "HN", "资讯"],
    intent: "只看 AI、agent、开发者工具、基础设施相关的头条或高讨论度帖子；用中文一句话说明它是什么、为什么值得看；其余忽略。",
    source: { type: "rss", name: "Hacker News 首页", url: "https://hnrss.org/frontpage" },
    volume: { mode: "continuous", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch"],
  },
  {
    id: "openai-blog",
    title: "OpenAI 官方博客",
    description: "关注 OpenAI 博客更新，产品与研究发布都会读，写 200 字中文要点。",
    tags: ["RSS", "博客", "模型"],
    intent: "OpenAI 博客有新文章时，用中文说明发布了什么、对开发者有什么影响；纯招聘或活动通知可跳过。",
    source: { type: "rss", name: "OpenAI Blog", url: "https://openai.com/news/rss.xml" },
    volume: { mode: "continuous", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch"],
  },
  {
    id: "hf-blog",
    title: "Hugging Face 博客",
    description: "关注 Hugging Face 博客，关注开源模型、数据集与工具链更新，写 200 字中文摘要。",
    tags: ["RSS", "开源", "工具"],
    intent: "Hugging Face 博客更新时，用中文说明内容与可复现资源（模型 / 数据集 / 代码）；纯营销内容忽略。",
    source: {
      type: "rss",
      name: "Hugging Face Blog",
      url: "https://huggingface.co/blog/feed.xml",
      mirrors: ["https://hf-mirror.com/blog/feed.xml"],
    },
    volume: { mode: "continuous", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch"],
  },
  {
    id: "safety-alignment",
    title: "安全与对齐论文",
    description: "关注 arXiv 上的安全 / 对齐 / 评测方向，只保留有实验或基准贡献的工作。",
    tags: ["arXiv", "安全", "评测"],
    intent: "只关注 LLM 安全、对齐、评测基准方向，且要有实验或新基准贡献；每篇中文摘要写清威胁模型 / 方法 / 结论，篇幅按论文内容来。",
    source: {
      type: "arxiv",
      name: "arXiv cs.CL · safety alignment",
      query: "(cat:cs.CL OR cat:cs.AI) AND (all:safety OR all:alignment OR all:benchmark)",
    },
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 0 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch"],
  },
];

export function templateById(id: string): MonitorTemplate | undefined {
  return TEMPLATES.find((template) => template.id === id);
}

/** Source config a template spec materialises; only fields the spec declares. */
function templateSourceConfig(spec: TemplateSourceSpec): Record<string, unknown> {
  return {
    ...(spec.config ? { ...spec.config } : {}),
    ...(spec.query ? { query: spec.query } : {}),
    ...(spec.url ? { url: spec.url } : {}),
    ...(spec.mirrors?.length ? { mirrors: [...spec.mirrors] } : {}),
  };
}

function sameStringList(value: unknown, expected: readonly string[]): boolean {
  return (
    Array.isArray(value) &&
    value.length === expected.length &&
    value.every((item, index) => item === expected[index])
  );
}

/**
 * Fields a template should re-apply when it reuses an existing source. A
 * template is the canonical definition of the source it creates, so an upgrade
 * (fixed DeepMind URL, newly added Hugging Face mirror) must reach sources an
 * older version already created instead of being silently ignored by the
 * "reuse by name/url" path.
 */
function templateSourceUpdates(spec: TemplateSourceSpec, existing: Source): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const config = existing.config ?? {};
  if (spec.query && String(config.query ?? "") !== spec.query) patch.query = spec.query;
  if (spec.url && String(config.url ?? "") !== spec.url) patch.url = spec.url;
  if (spec.mirrors?.length && !sameStringList(config.mirrors, spec.mirrors)) patch.mirrors = [...spec.mirrors];
  return patch;
}

/**
 * Create the template's source (reusing an identical one) and its monitor.
 * No model call is involved: templates are plain data.
 */
export function applyTemplate(store: Store, id: string, target?: { workbenchId: unknown; plugins: PluginService }):
  { monitor: Monitor; source: Source; sources: Source[] } {
  const template = templateById(id);
  if (!template) throw new Error("模板不存在");

  const specs = template.sources?.length ? template.sources : [template.source];
  // Resolve the workspace from persisted ownership and check the entire pack
  // before updating even one shared feed. No fallback on a stale selection.
  let binding: ReturnType<typeof manualBinding> = {};
  let workspaceDir: string | undefined;
  if (target) {
    if (typeof target.workbenchId !== "string" || !target.workbenchId.trim()) throw Error("工作台无效");
    workspaceDir = new WorkbenchService(store).get(target.workbenchId)?.workspaceDir;
    binding = manualBinding(store, target.plugins, target.workbenchId, {
      workspaceDir, sourceTypes: specs.map(s => s.type), tools: template.tools, output: template.output,
    });
  }
  return store.db.transaction(() => installTemplate(store, template, specs, binding, workspaceDir));
}

function installTemplate(store: Store, template: MonitorTemplate, specs: TemplateSourceSpec[],
  binding: ReturnType<typeof manualBinding>, workspaceDir?: string) {
  const existingSources = store.listSources();
  const createdOrReused: Source[] = [];

  for (const spec of specs) {
    const existing = existingSources.find(
      (s) =>
        s.type === spec.type &&
        (s.name === spec.name || (spec.url && String(s.config?.url ?? "") === spec.url)),
    );
    if (existing) {
      const updates = templateSourceUpdates(spec, existing);
      const synced = Object.keys(updates).length ? store.updateSource(existing.id, { config: updates }) : undefined;
      if (synced) {
        const index = existingSources.findIndex((item) => item.id === synced.id);
        if (index >= 0) existingSources[index] = synced;
      }
      createdOrReused.push(synced ?? existing);
      continue;
    }
    const added = store.addSource({
      name: spec.name,
      type: spec.type,
      config: templateSourceConfig(spec),
    });
    existingSources.push(added);
    createdOrReused.push(added);
  }

  const monitor = store.addMonitor({
    name: template.title,
    intent: template.intent,
    sourceIds: createdOrReused.map((s) => s.id),
    volume: template.volume,
    output: template.output,
    tools: template.tools,
    workspaceDir,
    originChatSessionId: binding.originChatSessionId,
    originType: "template",
    intentSource: "template",
    provenanceTags: [`template:${template.id}`, ...(binding.provenanceTags ?? [])],
  });
  return { monitor, source: createdOrReused[0], sources: createdOrReused };
}
