import type { Monitor, MonitorOutput, Source, SourceType, VolumePolicy } from "./types.js";
import type { Store } from "./store.js";

export interface MonitorTemplate {
  id: string;
  title: string;
  description: string;
  tags: string[];
  intent: string;
  source: { type: SourceType; name: string; query?: string; url?: string };
  volume: VolumePolicy;
  output: MonitorOutput;
  tools?: string[];
}

/** Curated starting points: "one click, it starts watching". */
export const TEMPLATES: MonitorTemplate[] = [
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
    source: { type: "rss", name: "OpenAI Blog", url: "https://openai.com/blog/rss.xml" },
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
    source: { type: "rss", name: "Hugging Face Blog", url: "https://huggingface.co/blog/feed.xml" },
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

/**
 * Create the template's source (reusing an identical one) and its monitor.
 * No model call is involved: templates are plain data.
 */
export function applyTemplate(store: Store, id: string): { monitor: Monitor; source: Source } {
  const template = templateById(id);
  if (!template) throw new Error("模板不存在");

  const existing = store
    .listSources()
    .find((source) => source.type === template.source.type && source.name === template.source.name);
  const source =
    existing ??
    store.addSource({
      name: template.source.name,
      type: template.source.type,
      config: {
        ...(template.source.query ? { query: template.source.query } : {}),
        ...(template.source.url ? { url: template.source.url } : {}),
      },
    });

  const monitor = store.addMonitor({
    name: template.title,
    intent: template.intent,
    sourceIds: [source.id],
    volume: template.volume,
    output: template.output,
    tools: template.tools,
    originType: "template",
    intentSource: "template",
    provenanceTags: [`template:${template.id}`],
  });
  return { monitor, source };
}
