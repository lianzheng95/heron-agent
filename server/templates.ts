import type { Monitor, MonitorOutput, Source, SourceType, VolumePolicy } from "./types.js";
import type { Store } from "./store.js";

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
    volume: { mode: "continuous", minIntervalMinutes: 30, topK: 6, maxTasksPerDay: 24 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch", "citations_lookup", "github_search_code"],
  },
  {
    id: "shop-lychee-icewine",
    title: "悦荔旗舰店荔枝冰酒盯货",
    description:
      "从淘宝、京东的悦荔官方旗舰店持续盯货荔枝冰酒，发现补货上架立即备好下单接力链接并第一时间通知你付款。",
    tags: ["电商盯货", "淘宝京东", "补货提醒"],
    intent:
      "紧盯淘宝与京东「悦荔官方旗舰店」的荔枝冰酒上架、补货与到手价变动；一旦发现有货或补货信号，立即核对规格与券后价格，生成官方直达下单/购物车接力链接，并发送通知提醒我确认付款。",
    source: {
      type: "taobao",
      name: "淘宝 · 悦荔官方旗舰店荔枝冰酒",
      config: {
        keyword: "悦荔官方旗舰店 荔枝冰酒",
        mode: "handoff",
        remindTime: "10:00",
      },
    },
    sources: [
      {
        type: "taobao",
        name: "淘宝 · 悦荔官方旗舰店荔枝冰酒",
        config: {
          keyword: "悦荔官方旗舰店 荔枝冰酒",
          mode: "handoff",
          remindTime: "10:00",
        },
      },
      {
        type: "jd",
        name: "京东 · 悦荔官方旗舰店荔枝冰酒",
        config: {
          keyword: "悦荔官方旗舰店 荔枝冰酒",
          mode: "handoff",
          remindTime: "10:00",
        },
      },
    ],
    volume: { mode: "immediate", minIntervalMinutes: 15, topK: 4, maxTasksPerDay: 16 },
    output: { channel: "local", notify: "always" },
    tools: ["taobao_search", "taobao_purchase_handoff", "jd_search", "jd_purchase_handoff", "web_fetch"],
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
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 4, maxTasksPerDay: 12 },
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
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 4, maxTasksPerDay: 10 },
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
    volume: { mode: "continuous", minIntervalMinutes: 30, topK: 5, maxTasksPerDay: 20 },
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
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch", "citations_lookup", "github_search_code"],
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
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 30 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch", "citations_lookup", "github_search_code"],
  },
  {
    id: "hn-frontpage",
    title: "Hacker News 头条",
    description: "关注 HN 首页，只留下 AI / agent / 开发者工具相关的讨论，中文一句话说明看点。",
    tags: ["RSS", "HN", "资讯"],
    intent: "只看 AI、agent、开发者工具、基础设施相关的头条或高讨论度帖子；用中文一句话说明它是什么、为什么值得看；其余忽略。",
    source: { type: "rss", name: "Hacker News 首页", url: "https://hnrss.org/frontpage" },
    volume: { mode: "continuous", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 20 },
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
    volume: { mode: "continuous", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 10 },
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
    volume: { mode: "continuous", minIntervalMinutes: 5, topK: 5, maxTasksPerDay: 10 },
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
    volume: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 30 },
    output: { channel: "local", notify: "always" },
    tools: ["web_fetch", "citations_lookup"],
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
export function applyTemplate(store: Store, id: string): { monitor: Monitor; source: Source; sources: Source[] } {
  const template = templateById(id);
  if (!template) throw new Error("模板不存在");

  const specs = template.sources?.length ? template.sources : [template.source];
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
    originType: "template",
    intentSource: "template",
    provenanceTags: [`template:${template.id}`],
  });
  return { monitor, source: createdOrReused[0], sources: createdOrReused };
}
