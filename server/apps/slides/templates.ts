/**
 * 在线演示——内置演示模板（新建演示时可一键生成多页示例内容）。
 *
 * 模板只描述「版式 + 文案 + 少量示例图表/表格/形状元素」，实际元素由 layouts.ts 的
 * 版式引擎展开，主题由模板指定。前端列表页与 Agent 的 slides_create 共用这份
 * 定义（HTTP 路由 `/api/office/slides/templates` 也由它提供）。
 *
 * Batch 3：模板库从 6 套扩充到 18 套，并按「商务 / 科技 / 教育 / 创意 / 极简 /
 * 数据汇报」六个分类提供元数据（`TEMPLATE_CATEGORIES`）。分类只用于列表页分组
 * 展示与说明，**模板内容本身不进入 Agent 工具 spec**：工具里只出现 template id
 * 枚举（`TEMPLATE_IDS`），因此 prompt 预算只随 id 数量小幅增长。
 */
import { LAYOUT_LABELS, findTheme, type SlideSpec } from "./layouts.js";
import type { ChartType, DeckTheme } from "./model.js";

// ------------------------------------------------------------------ 分类元数据

export type TemplateCategoryId = "business" | "tech" | "education" | "creative" | "minimal" | "data";

export interface TemplateCategory {
  id: TemplateCategoryId;
  /** 分类中文名（列表页分组标题）。 */
  label: string;
  /** 一句话说明（列表页副标题）。 */
  description: string;
}

/** 六个模板分类（顺序即列表页展示顺序）。 */
export const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  { id: "business", label: "商务", description: "汇报、提案与经营分析" },
  { id: "tech", label: "科技", description: "技术路线、架构与产品发布" },
  { id: "education", label: "教育", description: "课程、培训与复习冲刺" },
  { id: "creative", label: "创意", description: "品牌故事、活动与团队" },
  { id: "minimal", label: "极简", description: "结论先行，少即是多" },
  { id: "data", label: "数据汇报", description: "核心指标、增长与看板" },
] as const;

const CATEGORY_SET = new Set<string>(TEMPLATE_CATEGORIES.map((category) => category.id));

export function isTemplateCategory(value: unknown): value is TemplateCategoryId {
  return typeof value === "string" && CATEGORY_SET.has(value);
}

/** 分类元数据（未知 id 回退到「商务」分类，旧模板数据不会因此丢失）。 */
export function findTemplateCategory(value: unknown): TemplateCategory {
  return TEMPLATE_CATEGORIES.find((category) => category.id === value) ?? TEMPLATE_CATEGORIES[0];
}

// ------------------------------------------------------------------ 模板定义

export interface SlideTemplate {
  id: string;
  name: string;
  description: string;
  /** 分类（Batch 3）：列表页按分类分组展示。 */
  category: TemplateCategoryId;
  /** 默认主题名（六套内置主题之一）。 */
  theme: string;
  /** 一句推荐场景。 */
  tagline: string;
  slides: SlideSpec[];
}

function heading(text: string, color: string, size = 34, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "text",
    x: 72,
    y: 48,
    w: 816,
    h: 80,
    paragraphs: [{ runs: [{ text, bold: true, size, color }] }],
    ...extra,
  };
}

function tableElement(rows: string[][], y = 168, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "table", x: 72, y, w: 816, h: 320, header: true, rows, ...extra };
}

function chartElement(
  chartType: ChartType,
  labels: string[],
  series: Array<{ name: string; values: number[] }>,
  title: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "chart",
    x: 72,
    y: 156,
    w: 816,
    h: 330,
    chartType,
    title,
    data: { labels, series },
    ...extra,
  };
}

/** 简单形状卡片（Batch 3 模板示例内容：形状 + 文案）。 */
function shapeElement(
  shape: string,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { type: "shape", shape, x, y, w, h, fill, strokeWidth: 0, ...extra };
}

/** 单个元素的淡入动画（模板示例：新建后可直接预览动画时间轴）。 */
function fadeIn(order = 0, durationMs = 600): Record<string, unknown> {
  return { animation: { type: "fade", durationMs, delayMs: 0, order } };
}

function projectReport(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "项目汇报", subtitle: "2026 年度重点项目 · 阶段性进展", notes: "开场用一句话说明汇报目的：同步进展、暴露风险、对齐下一步。" },
    {
      layout: "title_content",
      title: "项目概览",
      bullets: ["目标：用一套工作流串起周报、评审与交付", "范围：核心链路 + 数据看板 + 权限体系", "周期：2026 Q1–Q2，当前整体进度 62%"],
    },
    {
      layout: "comparison",
      title: "进展对比",
      leftTitle: "本季度完成",
      rightTitle: "下季度计划",
      leftBullets: ["核心链路内测上线", "数据看板完成 4 个指标", "权限模型评审通过"],
      rightBullets: ["数据看板全量开放", "性能压测与优化", "移动端适配"],
    },
    { layout: "section", title: "关键里程碑", bullets: ["3 月：核心链路内测上线", "4 月：数据看板全量开放", "5 月：性能与权限专项"] },
    {
      layout: "blank",
      elements: [
        heading("指标趋势", theme.textColor),
        chartElement(
          "line",
          ["第 1 周", "第 2 周", "第 3 周", "第 4 周", "第 5 周", "第 6 周"],
          [
            { name: "周活跃", values: [320, 460, 540, 610, 720, 860] },
            { name: "交付数", values: [12, 18, 21, 26, 30, 38] },
          ],
          "周活跃与交付数",
        ),
      ],
      notes: "图表建议讲趋势而不是逐个数值：活跃稳步上升，交付节奏在第四周后加快。",
    },
    {
      layout: "title_content",
      title: "风险与应对",
      bullets: ["依赖方接口延期：已并行准备降级方案", "数据口径不一致：本周内统一指标定义", "人力紧张：优先保障 P0 需求"],
    },
    { layout: "quote", title: "把复杂留给自己，把简单交给用户", subtitle: "—— 项目组" },
    { layout: "title_content", title: "下一步计划", bullets: ["本周：完成压测方案评审", "下周：数据看板全量开放", "本月底：输出项目复盘"] },
  ];
}

function quarterlyReview(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "季度总结", subtitle: "2026 Q2 · 业务复盘与下季度重点", notes: "先给结论：收入增长、效率提升、成本可控。" },
    {
      layout: "title_content",
      title: "核心数据",
      bullets: ["营收 1,560 万，环比 +21.9%", "交付效率提升 34%，人均产出创新高", "客户满意度 96 分，续约率 91%"],
    },
    {
      layout: "blank",
      elements: [
        heading("营收走势", theme.textColor),
        chartElement(
          "bar",
          ["1 月", "2 月", "3 月", "4 月", "5 月", "6 月"],
          [{ name: "营收（万元）", values: [380, 420, 480, 560, 720, 780] }],
          "上半年营收（万元）",
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        heading("分业务表现", theme.textColor),
        tableElement([
          ["业务线", "Q1", "Q2", "环比"],
          ["企业服务", "1,280", "1,560", "+21.9%"],
          ["订阅收入", "620", "760", "+22.6%"],
          ["增值服务", "180", "240", "+33.3%"],
        ]),
      ],
    },
    {
      layout: "comparison",
      title: "做得好 / 待改进",
      leftTitle: "继续保持",
      rightTitle: "需要改进",
      leftBullets: ["大客户续约稳定", "交付流程标准化", "数据驱动决策"],
      rightBullets: ["线索转化周期偏长", "跨部门协同成本高", "海外市场投入不足"],
    },
    { layout: "quote", title: "增长不是目标，健康增长才是", subtitle: "—— 季度复盘会" },
    { layout: "title_content", title: "下季度重点", bullets: ["把线索转化周期压缩到 7 天内", "搭建跨部门协作看板", "启动海外市场试点"] },
  ];
}

function productLaunch(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "产品发布", subtitle: "Heron Office · 让协作回到内容本身", notes: "发布会的开场：用一个用户痛点切入。", transition: "fade" },
    { layout: "section", title: "一个被低估的问题", bullets: ["每天的协作被切碎在十几个工具里", "内容在工具间搬运时不断丢失上下文"] },
    {
      layout: "title_content",
      title: "三大亮点",
      bullets: ["文档、表格、演示在同一个工作空间里", "Agent 能直接读写你的内容", "所有能力都可被编排与导出"],
    },
    {
      layout: "comparison",
      title: "发布前后",
      leftTitle: "以前",
      rightTitle: "现在",
      leftBullets: ["内容散落在多个工具", "复制粘贴丢失格式", "AI 只能聊天不能干活"],
      rightBullets: ["一个工作空间统一承载", "结构化内容无损导出", "Agent 直接修改真实文档"],
    },
    {
      layout: "blank",
      elements: [
        heading("上线 6 周数据", theme.textColor),
        chartElement(
          "area",
          ["第 1 周", "第 2 周", "第 3 周", "第 4 周", "第 5 周", "第 6 周"],
          [{ name: "周活跃用户", values: [120, 340, 620, 980, 1400, 1960] }],
          "周活跃用户增长",
        ),
      ],
    },
    { layout: "quote", title: "好的工具应该让人忘记工具的存在", subtitle: "—— 产品团队" },
    { layout: "section", title: "现在就能开始用", bullets: ["打开 Heron → 办公套件 → 新建演示", "或者直接告诉 Agent 你想要什么"] },
    { layout: "title_content", title: "如何开始", bullets: ["新建一份演示，选择模板", "用版式快速搭出结构", "随时导出 PPTX 带走"] },
  ];
}

function teamIntro(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "认识我们的团队", subtitle: "小团队 · 大目标", notes: "介绍团队时多讲人和协作方式，少讲头衔。" },
    { layout: "section", title: "我们的使命", bullets: ["把重复工作交给机器", "把判断与创造留给人"] },
    {
      layout: "title_content",
      title: "核心成员",
      bullets: ["林知远 · 产品与方向", "陈一鸣 · 架构与平台", "苏晚晴 · 设计与体验", "周行 · 交付与客户成功"],
    },
    {
      layout: "two_column",
      title: "我们如何协作",
      leftBullets: ["每周一次目标对齐", "所有决策留痕可追溯", "默认公开，减少信息差"],
      rightBullets: ["小步交付、快速反馈", "文档优先于会议", "复盘比追责更重要"],
    },
    { layout: "image_title", title: "团队文化", bullets: ["诚实、好奇、长期主义", "把问题暴露在最早的时候"], notes: "可以在这里替换成团队合影。" },
    { layout: "quote", title: "一个人走得快，一群人走得远", subtitle: "—— 团队共识" },
  ];
}

function trainingDeck(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "新人培训", subtitle: "第一周必读 · 工作方式与工具", notes: "培训的目标不是讲完所有内容，而是让新人知道去哪里找答案。" },
    { layout: "title_content", title: "本次培训目标", bullets: ["理解团队的目标与节奏", "掌握三件日常工具", "知道遇到问题找谁"] },
    { layout: "section", title: "第一章：工作方式", bullets: ["目标先行，过程留痕", "默认公开，异步协作"] },
    {
      layout: "title_content",
      title: "核心概念",
      bullets: ["内容（Content）：可编辑的结构化文档", "工具（Tool）：Agent 可调用的能力", "任务（Task）：一次可追踪的执行"],
    },
    {
      layout: "comparison",
      title: "两个常见误区",
      leftTitle: "误区",
      rightTitle: "建议",
      leftBullets: ["等所有信息齐了再开始", "会议开了但没有结论"],
      rightBullets: ["先跑通最小闭环再迭代", "每个会议都产出明确动作项"],
    },
    {
      layout: "blank",
      elements: [
        heading("练习：读一张图", theme.textColor),
        chartElement(
          "line",
          ["周一", "周二", "周三", "周四", "周五"],
          [{ name: "专注时长（小时）", values: [5.2, 4.8, 6.1, 5.6, 3.9] }],
          "一周专注时长",
        ),
      ],
      notes: "现场提问：哪一天效率最高？为什么？",
    },
    { layout: "title_content", title: "本周作业", bullets: ["完成一次真实的文档交付", "在办公套件里新建一份演示", "把问题记录到团队空间"] },
    { layout: "quote", title: "学会提问，比背下答案更重要", subtitle: "—— 培训结束语" },
  ];
}

function minimalReport(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "一页纸汇报", subtitle: "结论 · 依据 · 下一步" },
    { layout: "title_content", title: "结论", bullets: ["核心业务保持增长", "成本结构健康", "下季度聚焦效率"] },
    { layout: "title_content", title: "三个依据", bullets: ["营收环比增长 21.9%", "交付效率提升 34%", "客户续约率 91%"] },
    { layout: "blank", elements: [heading("关键数据", theme.textColor), chartElement("bar", ["Q1", "Q2"], [{ name: "营收", values: [1280, 1560] }], "营收对比（万元）")] },
    { layout: "quote", title: "少即是多", subtitle: "—— 极简主义" },
    { layout: "section", title: "谢谢", bullets: ["欢迎提问"] },
  ];
}

// ------------------------------------------------------------ Batch 3 新增模板

function annualReport(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    {
      layout: "title",
      title: "年度经营汇报",
      subtitle: "2026 财年 · 经营结果与明年规划",
      notes: "先讲结论：收入、利润、效率三条线全部向好；再讲明年的三个抓手。",
      transition: "fade",
    },
    {
      layout: "title_content",
      title: "年度概览",
      bullets: ["全年营收 1.82 亿，同比增长 24.6%", "经营利润率提升到 18.3%", "客户数突破 2,600 家，续约率 92%"],
    },
    {
      layout: "blank",
      elements: [
        heading("营收与利润", theme.textColor, 34, fadeIn(0)),
        chartElement(
          "combo",
          ["Q1", "Q2", "Q3", "Q4"],
          [
            { name: "营收（百万元）", values: [32, 41, 49, 60] },
            { name: "经营利润率（%）", values: [12, 15, 17, 19] },
          ],
          "营收与经营利润率",
          { legend: true, dataLabels: true, yAxisTitle: "金额 / 比率" },
        ),
      ],
      notes: "组合图第一组柱形是营收，折线是利润率；用「营收涨、利润率也涨」强调健康增长。",
    },
    {
      layout: "blank",
      elements: [
        heading("分业务收入", theme.textColor),
        tableElement(
          [
            ["业务线", "2025", "2026", "同比"],
            ["企业服务", "8,200", "10,500", "+28.0%"],
            ["订阅收入", "3,600", "4,800", "+33.3%"],
            ["增值服务", "1,200", "1,700", "+41.7%"],
            ["其他", "480", "1,200", "+150%"],
          ],
          168,
          { style: { align: "right", headerBg: theme.accent, cellBg: theme.surface } },
        ),
      ],
    },
    {
      layout: "comparison",
      title: "年度亮点与挑战",
      leftTitle: "三个亮点",
      rightTitle: "三个挑战",
      leftBullets: ["大客户续约率创历史新高", "交付周期从 21 天缩短到 12 天", "海外试点跑通首个付费客户"],
      rightBullets: ["线索转化周期仍偏长", "跨部门协同成本高", "海外市场本地化投入不足"],
    },
    { layout: "section", title: "明年的三个抓手", bullets: ["提升线索转化效率", "把交付标准化复制到新行业", "海外市场从试点走向规模"] },
    { layout: "quote", title: "把增长建立在可复用的能力上", subtitle: "—— 年度经营会" },
    {
      layout: "title_content",
      title: "明年行动项",
      bullets: ["Q1：线索转化周期压缩到 7 天", "Q2：交付标准化手册 2.0 发布", "Q3：海外团队扩编与本地化", "Q4：完成下一轮经营复盘"],
    },
  ];
}

function salesProposal(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "客户合作提案", subtitle: "为「星河零售」定制的效率提升方案", notes: "开场先感谢客户，用一句话说明提案能带来的结果。", transition: "slide" },
    {
      layout: "title_content",
      title: "我们理解的痛点",
      bullets: ["门店数据分散在 6 套系统，日报靠人工汇总", "总部与区域的信息同步延迟 1–2 天", "会员运营缺少统一视图，复购策略难落地"],
    },
    {
      layout: "two_column",
      title: "方案总览",
      leftTitle: "痛点",
      rightTitle: "方案",
      leftBullets: ["数据分散", "同步滞后", "运营割裂"],
      rightBullets: ["统一数据接入层", "T+0 实时看板", "会员 360° 视图"],
    },
    {
      layout: "blank",
      elements: [
        heading("预期收益", theme.textColor),
        chartElement(
          "bar",
          ["人工成本", "缺货损失", "会员复购"],
          [
            { name: "现状", values: [100, 100, 100] },
            { name: "目标", values: [62, 48, 128] },
          ],
          "上线 6 个月后的目标改善（相对值）",
          { legend: true, dataLabels: true },
        ),
      ],
    },
    { layout: "section", title: "同类客户的成功经验", bullets: ["某连锁品牌：日报制作从 3 小时降到 10 分钟", "某区域零售商：缺货率下降 21%"] },
    { layout: "quote", title: "先让数据可信，再让决策变快", subtitle: "—— 项目组共识" },
    {
      layout: "title_content",
      title: "实施计划与报价",
      bullets: ["第 1–2 周：数据源梳理与接入", "第 3–6 周：看板与会员视图上线", "第 7–8 周：门店试点与培训", "报价：按门店规模分档，首年含实施与运维"],
    },
    { layout: "section", title: "下一步", bullets: ["确认试点门店范围", "安排数据接口对接会", "输出正式商务合同"] },
  ];
}

function techRoadmap(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "技术路线图", subtitle: "平台演进 · 2026–2027", notes: "讲清楚为什么现在做、先做什么、不做什么。", transition: "fade" },
    { layout: "section", title: "现状与判断", bullets: ["单体服务已经触达维护成本上限", "团队从 12 人增长到 34 人", "业务要求从月级发布转向周级发布"] },
    {
      layout: "title_content",
      title: "三个主要技术债",
      bullets: ["核心库表耦合，任何改动都要全量回归", "发布流程手工步骤多，回滚耗时长", "可观测性缺口大，故障定位靠经验"],
    },
    {
      layout: "blank",
      elements: [
        heading("里程碑", theme.textColor),
        chartElement(
          "line",
          ["Q1", "Q2", "Q3", "Q4"],
          [
            { name: "自动化发布覆盖率", values: [20, 55, 78, 95] },
            { name: "故障平均定位时长（分钟）", values: [48, 30, 16, 8] },
          ],
          "发布自动化与故障定位时长",
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        shapeElement("roundRect", 96, 196, 210, 96, theme.surface, { stroke: theme.accent, strokeWidth: 2 }),
        shapeElement("roundRect", 375, 196, 210, 96, theme.surface, { stroke: theme.accent2, strokeWidth: 2 }),
        shapeElement("roundRect", 654, 196, 210, 96, theme.surface, { stroke: theme.accent, strokeWidth: 2 }),
        {
          type: "text",
          x: 96,
          y: 320,
          w: 768,
          h: 120,
          paragraphs: [
            {
              runs: [
                { text: "单体应用 → 模块化服务 → 数据平台 → 智能调度", bold: true, size: 28, color: theme.textColor },
              ],
            },
          ],
        },
      ],
      notes: "架构演进分四步走，每一步都能独立产生业务价值，不做「大爆炸式」重写。",
    },
    {
      layout: "title_content",
      title: "版本计划",
      bullets: ["v2.1：核心链路拆分与灰度能力", "v2.2：发布流水线全自动化", "v2.3：可观测性平台统一接入", "v3.0：数据平台与智能调度"],
    },
    { layout: "quote", title: "架构不是画出来的，是演进出来的", subtitle: "—— 平台组" },
    { layout: "section", title: "需要什么支持", bullets: ["一个专项小组（4 人 × 2 季度）", "灰度环境与压测资源", "业务方参与联合验收"] },
  ];
}

function aiProduct(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "AI 助手产品介绍", subtitle: "让每个团队都拥有自己的智能同事", notes: "演示优先：先展示一个真实任务，再讲能力边界。", transition: "zoom" },
    {
      layout: "title_content",
      title: "它解决什么问题",
      bullets: ["信息在文档、表格、聊天记录里，找一次要很久", "重复性的整理与汇总占掉大量时间", "新人上手依赖口口相传，知识难沉淀"],
    },
    {
      layout: "comparison",
      title: "工作方式对比",
      leftTitle: "以前",
      rightTitle: "用了 AI 助手之后",
      leftBullets: ["手工整理会议纪要", "逐个表格核对数据", "写周报靠回忆"],
      rightBullets: ["会议结束即出结构化纪要", "一句话生成数据摘要", "周报自动汇总并标注风险"],
    },
    {
      layout: "blank",
      elements: [
        heading("能力雷达", theme.textColor),
        chartElement(
          "radar",
          ["检索", "总结", "写作", "数据", "编排", "安全"],
          [
            { name: "当前版本", values: [88, 86, 82, 74, 70, 90] },
            { name: "下个版本目标", values: [95, 92, 90, 86, 82, 95] },
          ],
          "能力覆盖（自评）",
          { legend: true },
        ),
      ],
    },
    { layout: "section", title: "三个真实场景", bullets: ["会议纪要与行动项", "周报与经营摘要", "知识库问答"] },
    { layout: "quote", title: "AI 的价值不在替代人，而在把人从重复里解放出来", subtitle: "—— 产品团队" },
    {
      layout: "title_content",
      title: "上线计划",
      bullets: ["内测：20 个种子团队，2 周", "公测：全员开放，收集反馈", "正式版：按团队开通权限与数据边界", "下一步：支持自定义工作流"],
    },
  ];
}

function systemArchitecture(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "系统架构说明", subtitle: "从请求到数据的完整链路" },
    {
      layout: "title_content",
      title: "系统全景",
      bullets: ["接入层：网关负责鉴权、限流与路由", "应用层：按领域拆分的无状态服务", "数据层：OLTP + 缓存 + 检索 + 对象存储", "异步层：消息队列承接削峰与解耦"],
    },
    {
      layout: "blank",
      elements: [
        heading("请求链路", theme.textColor),
        shapeElement("roundRect", 80, 200, 160, 88, theme.surface, { stroke: theme.accent, strokeWidth: 2 }),
        shapeElement("chevron", 260, 216, 90, 56, theme.accent2),
        shapeElement("roundRect", 370, 200, 170, 88, theme.surface, { stroke: theme.accent2, strokeWidth: 2 }),
        shapeElement("chevron", 560, 216, 90, 56, theme.accent2),
        shapeElement("roundRect", 670, 200, 190, 88, theme.surface, { stroke: theme.accent, strokeWidth: 2 }),
        {
          type: "text",
          x: 80,
          y: 320,
          w: 780,
          h: 100,
          paragraphs: [
            {
              runs: [
                { text: "客户端 → 网关 → 业务服务 → 数据/缓存；写操作通过消息队列异步落库，保证削峰与最终一致。", size: 22, color: theme.textColor },
              ],
            },
          ],
        },
      ],
      notes: "强调「网关统一入口」与「异步解耦」两个设计点。",
    },
    {
      layout: "two_column",
      title: "关键设计",
      leftTitle: "可用性",
      rightTitle: "扩展性",
      leftBullets: ["多副本 + 健康检查", "降级开关与只读模式", "跨可用区部署"],
      rightBullets: ["无状态服务水平扩容", "按领域拆库", "插件化接入新数据源"],
    },
    {
      layout: "blank",
      elements: [
        heading("组件清单", theme.textColor),
        tableElement(
          [
            ["组件", "职责", "技术选型"],
            ["网关", "鉴权 / 限流 / 路由", "Node.js"],
            ["业务服务", "领域逻辑", "Node.js / TS"],
            ["缓存", "热点数据", "Redis"],
            ["消息队列", "异步解耦", "Kafka"],
          ],
          168,
          { style: { align: "left" } },
        ),
      ],
    },
    { layout: "quote", title: "好的架构让变更变便宜", subtitle: "—— 架构评审结论" },
    {
      layout: "title_content",
      title: "演进与风险",
      bullets: ["逐步把单体拆成模块化服务", "补充全链路压测与容量预案", "把可观测性作为上线前置条件"],
    },
  ];
}

function courseLecture(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "课程讲义：结构化表达", subtitle: "第三讲 · 结论先行与逻辑分组", notes: "开场用一个真实汇报案例说明「表达结构」有多重要。", transition: "fade" },
    { layout: "title_content", title: "本节学习目标", bullets: ["理解金字塔原理的三个基本规则", "能用一个案例搭出汇报结构", "识别并修正常见的表达问题"] },
    { layout: "section", title: "第一章：结论先行", bullets: ["先给答案，再给论据", "每一层都独立成立"] },
    {
      layout: "title_content",
      title: "核心概念",
      bullets: ["结论：一句话说清主张", "论据：3–5 条相互独立、完全穷尽（MECE）", "行动：明确下一步与负责人"],
    },
    {
      layout: "comparison",
      title: "两个常见误区",
      leftTitle: "错误示范",
      rightTitle: "修正方式",
      leftBullets: ["按时间顺序罗列所有细节", "结论藏在最后一页"],
      rightBullets: ["先给结论，再补充必要的背景", "按「结论—论据—行动」组织"],
    },
    {
      layout: "blank",
      elements: [
        heading("练习：给这段汇报重排结构", theme.textColor),
        chartElement(
          "pie",
          ["背景", "问题", "结论", "行动"],
          [{ name: "建议篇幅占比", values: [15, 20, 30, 35] }],
          "结构化汇报的篇幅分配建议",
          { dataLabels: true },
        ),
      ],
      notes: "课堂练习：把一段流水账汇报改写成「结论—论据—行动」。",
    },
    { layout: "title_content", title: "本节小结", bullets: ["结论先行，让听众知道重点", "论据分组，让逻辑可被验证", "行动明确，让会议有产出"] },
    { layout: "quote", title: "表达的结构，就是思考的结构", subtitle: "—— 课程结语" },
  ];
}

function examReview(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "期末冲刺复习", subtitle: "高频考点 · 错题分布 · 三天计划", notes: "先讲考试结构，再讲复习策略，最后给到可执行的三天计划。" },
    { layout: "title_content", title: "考试结构与分值", bullets: ["选择题 30%：概念与辨析", "计算题 40%：公式与推导", "综合题 30%：跨章节应用"] },
    {
      layout: "blank",
      elements: [
        heading("错题分布", theme.textColor),
        tableElement(
          [
            ["章节", "错题数", "主要问题", "复习优先级"],
            ["函数与极限", "7", "等价无穷小替换", "高"],
            ["导数与微分", "5", "复合函数求导", "高"],
            ["积分", "9", "换元与分部积分", "最高"],
            ["级数", "4", "收敛判别", "中"],
          ],
          168,
          { style: { align: "left" } },
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        heading("三天复习投入", theme.textColor),
        chartElement(
          "bar",
          ["第一天", "第二天", "第三天"],
          [
            { name: "知识梳理（小时）", values: [2, 1, 0.5] },
            { name: "刷题（小时）", values: [2, 4, 3] },
            { name: "错题回顾（小时）", values: [1, 1, 2.5] },
          ],
          "三天时间分配建议",
          { legend: true },
        ),
      ],
    },
    { layout: "section", title: "冲刺策略", bullets: ["先保高频考点，再补冷门", "错题只做第二遍仍然错的", "每天留 30 分钟回顾公式"] },
    { layout: "quote", title: "复习不是重复，而是找出不会的地方", subtitle: "—— 任课教师" },
    { layout: "title_content", title: "考前 checklist", bullets: ["公式表默写一遍", "近三年真题限时完成", "错题本过第二遍", "考试用品与证件提前准备"] },
    { layout: "section", title: "祝考试顺利", bullets: ["保持节奏，先易后难"] },
  ];
}

function brandStory(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "品牌故事", subtitle: "从一间小工作室开始", notes: "品牌故事讲「为什么」而不是「我们有多厉害」。", transition: "cover" },
    { layout: "section", title: "起点", bullets: ["2019 年，三个人、一张桌子", "我们想做一个「不打扰人」的工具"] },
    {
      layout: "title_content",
      title: "我们相信什么",
      bullets: ["内容比形式更重要", "工具应该让人专注而不是分心", "长期主义：做十年后还在用的东西"],
    },
    {
      layout: "image_title",
      title: "视觉语言",
      bullets: ["留白是我们最重要的设计元素", "颜色只用来强调，不用来装饰"],
      notes: "这一页可以替换成品牌视觉稿或产品截图。",
    },
    { layout: "quote", title: "少一点噪音，多一点内容", subtitle: "—— 品牌主张" },
    {
      layout: "blank",
      elements: [
        heading("传播节奏", theme.textColor),
        chartElement(
          "area",
          ["1 月", "2 月", "3 月", "4 月", "5 月", "6 月"],
          [{ name: "品牌搜索指数", values: [120, 180, 260, 310, 420, 520] }],
          "品牌搜索指数（半年）",
        ),
      ],
    },
    {
      layout: "title_content",
      title: "接下来要做的三件事",
      bullets: ["把品牌故事讲给更多真实用户听", "产品视觉全面更新", "建立用户共创机制"],
    },
  ];
}

function eventPlan(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "年度用户大会策划", subtitle: "12 月 18 日 · 500 人 · 线上同步直播", notes: "先讲目标，再讲流程与预算，最后讲风险预案。", transition: "push" },
    { layout: "title_content", title: "活动目标", bullets: ["发布年度产品路线图", "沉淀 100+ 高质量用户反馈", "品牌曝光与社区活跃度提升"] },
    {
      layout: "blank",
      elements: [
        heading("当天流程", theme.textColor),
        tableElement(
          [
            ["时间", "环节", "负责人"],
            ["09:30", "签到与展区体验", "运营组"],
            ["10:00", "主题演讲与产品发布", "产品组"],
            ["13:30", "分论坛：用户实践", "内容组"],
            ["16:30", "圆桌与闭幕", "品牌组"],
          ],
          168,
          { style: { align: "left", headerBg: theme.accent } },
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        heading("预算分配", theme.textColor),
        chartElement(
          "pie",
          ["场地", "搭建与设备", "传播", "物料", "其他"],
          [{ name: "预算（万元）", values: [18, 22, 15, 8, 7] }],
          "预算结构（合计 70 万元）",
          { dataLabels: true },
        ),
      ],
    },
    {
      layout: "two_column",
      title: "团队分工",
      leftTitle: "前方",
      rightTitle: "后方",
      leftBullets: ["签到与动线", "主持与串场", "现场物料"],
      rightBullets: ["直播与录播", "媒体接待", "用户反馈收集"],
    },
    { layout: "quote", title: "一场好活动，是让用户带走可以复述的故事", subtitle: "—— 活动组" },
    { layout: "title_content", title: "风险与预案", bullets: ["设备故障：准备备用投影与麦克风", "直播中断：双线路 + 本地录制", "场地超员：提前实名预约与分流"] },
  ];
}

function minimalPitch(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "极简路演", subtitle: "一个问题 · 一个方案 · 一个邀请" },
    { layout: "title_content", title: "问题", bullets: ["团队每天要花 2 小时在信息搬运上", "现有工具越用越多，效率却没变高"] },
    { layout: "title_content", title: "方案", bullets: ["一个工作空间承载文档、表格与演示", "Agent 直接读写内容，减少搬运"] },
    { layout: "title_content", title: "为什么是我们", bullets: ["自研办公内核，数据完全本地可控", "三端一致的内容模型", "从第一天就为 Agent 设计"] },
    {
      layout: "blank",
      elements: [
        heading("数据", theme.textColor),
        chartElement("bar", ["内测团队", "活跃度", "周留存"], [{ name: "相对基准", values: [128, 156, 132] }], "内测表现（基准=100）", { dataLabels: true }),
      ],
    },
    { layout: "quote", title: "把时间还给内容本身", subtitle: "—— Heron" },
    { layout: "section", title: "邀请你一起试用", bullets: ["扫码加入内测", "或预约一次 30 分钟演示"] },
  ];
}

function growthReview(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "增长复盘", subtitle: "2026 Q3 · 指标、归因与下一步", notes: "先给结论：增长主要来自渠道结构优化，不是单点活动。", transition: "wipe" },
    {
      layout: "title_content",
      title: "核心指标",
      bullets: ["新增注册 12.4 万，环比 +18%", "激活率 46%，环比 +5pt", "90 天留存 38%，环比 +3pt"],
    },
    {
      layout: "blank",
      elements: [
        heading("增长曲线", theme.textColor, 34, fadeIn(0)),
        chartElement(
          "line",
          ["7 月", "8 月", "9 月"],
          [
            { name: "新增注册（千）", values: [98, 106, 124] },
            { name: "激活率（%）", values: [41, 43, 46] },
          ],
          "新增与激活趋势",
          { dataLabels: true, yAxisTitle: "注册 / 激活" },
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        heading("渠道结构", theme.textColor),
        tableElement(
          [
            ["渠道", "新增占比", "激活率", "90 天留存"],
            ["自然搜索", "32%", "52%", "42%"],
            ["内容社区", "28%", "46%", "38%"],
            ["付费投放", "24%", "38%", "31%"],
            ["合作导流", "16%", "44%", "36%"],
          ],
          168,
          { style: { align: "left" } },
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        heading("渠道质量对比", theme.textColor),
        chartElement(
          "scatter",
          ["A", "B", "C", "D", "E"],
          [
            { name: "渠道 A", values: [32, 42] },
            { name: "渠道 B", values: [28, 38] },
            { name: "渠道 C", values: [24, 31] },
            { name: "渠道 D", values: [16, 36] },
            { name: "渠道 E", values: [12, 40] },
          ],
          "新增占比 vs 留存",
        ),
      ],
    },
    { layout: "section", title: "归因结论", bullets: ["自然搜索与内容社区是高质量渠道", "付费投放需要优化定向与落地页", "合作导流仍有提升空间"] },
    { layout: "quote", title: "增长的质量，藏在留存里", subtitle: "—— 增长团队" },
    { layout: "title_content", title: "下一步", bullets: ["把内容社区预算提高 30%", "付费投放按渠道质量重排", "为高留存渠道做专属落地页"] },
  ];
}

function kpiDashboard(theme: DeckTheme): SlideSpec[] {
  void theme;
  return [
    { layout: "title", title: "经营看板汇报", subtitle: "月度 KPI · 异动归因 · 行动项", notes: "看板汇报只讲三件事：达成、异动、行动。" },
    {
      layout: "title_content",
      title: "北极星指标",
      bullets: ["月活跃团队 8,620，达成率 108%", "周活跃用户 41.2 万，环比 +6.4%", "人均使用时长 26 分钟，环比 +2 分钟"],
    },
    {
      layout: "blank",
      elements: [
        heading("KPI 达成", theme.textColor),
        tableElement(
          [
            ["指标", "目标", "实际", "达成率", "趋势"],
            ["月活跃团队", "8,000", "8,620", "108%", "↑"],
            ["周活跃用户", "40 万", "41.2 万", "103%", "↑"],
            ["付费转化率", "3.2%", "2.9%", "91%", "↓"],
            ["服务可用性", "99.9%", "99.95%", "100%", "→"],
          ],
          168,
          { style: { align: "center", headerBg: theme.accent } },
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        heading("趋势与结构", theme.textColor),
        chartElement(
          "combo",
          ["4 月", "5 月", "6 月", "7 月", "8 月", "9 月"],
          [
            { name: "月活跃团队", values: [6800, 7100, 7400, 7800, 8200, 8620] },
            { name: "付费转化率（%）", values: [3.4, 3.3, 3.1, 3.2, 3.0, 2.9] },
          ],
          "活跃与转化",
          { legend: true },
        ),
      ],
    },
    {
      layout: "blank",
      elements: [
        heading("能力均衡度", theme.textColor),
        chartElement(
          "radar",
          ["获客", "激活", "留存", "变现", "推荐"],
          [{ name: "本月", values: [86, 78, 74, 62, 70] }],
          "增长漏斗能力评分",
        ),
      ],
    },
    { layout: "quote", title: "看板不是为了好看，是为了让问题更早被看见", subtitle: "—— 数据组" },
    {
      layout: "title_content",
      title: "本月行动项",
      bullets: ["转化率专项：拆解注册到付费的关键流失点", "服务稳定性：完成跨可用区演练", "下月看板增加分行业对比"],
    },
  ];
}

const BUILDERS: Record<string, (theme: DeckTheme) => SlideSpec[]> = {
  "project-report": projectReport,
  "quarterly-review": quarterlyReview,
  "product-launch": productLaunch,
  "team-intro": teamIntro,
  training: trainingDeck,
  "minimal-report": minimalReport,
  // Batch 3
  "annual-report": annualReport,
  "sales-proposal": salesProposal,
  "tech-roadmap": techRoadmap,
  "ai-product": aiProduct,
  "system-architecture": systemArchitecture,
  "course-lecture": courseLecture,
  "exam-review": examReview,
  "brand-story": brandStory,
  "event-plan": eventPlan,
  "minimal-pitch": minimalPitch,
  "growth-review": growthReview,
  "kpi-dashboard": kpiDashboard,
};

interface TemplateDef {
  id: string;
  name: string;
  description: string;
  category: TemplateCategoryId;
  tagline: string;
  theme: string;
}

const DEFINITIONS: TemplateDef[] = [
  // 商务
  { id: "project-report", name: "项目汇报", description: "项目概览、进展对比、里程碑、风险与下一步，适合周会/评审。", category: "business", tagline: "汇报项目进展", theme: "商务蓝" },
  { id: "annual-report", name: "年度经营汇报", description: "年度概览、营收利润、分业务收入、亮点挑战与明年行动项。", category: "business", tagline: "做年度经营复盘", theme: "墨黑" },
  { id: "sales-proposal", name: "客户合作提案", description: "客户痛点、方案总览、预期收益、实施计划与报价，适合售前提案。", category: "business", tagline: "向客户提案", theme: "商务蓝" },
  // 科技
  { id: "product-launch", name: "产品发布", description: "问题、亮点、上线数据与行动号召，适合发布会。", category: "tech", tagline: "发布新产品", theme: "墨黑" },
  { id: "tech-roadmap", name: "技术路线图", description: "技术债、里程碑、架构演进与版本计划，适合平台团队规划。", category: "tech", tagline: "规划技术演进", theme: "森林" },
  { id: "ai-product", name: "AI 产品介绍", description: "问题、能力对比、真实场景与上线计划，适合 AI 产品介绍。", category: "tech", tagline: "介绍 AI 产品", theme: "墨黑" },
  { id: "system-architecture", name: "系统架构说明", description: "系统全景、请求链路、关键设计、组件清单与演进风险。", category: "tech", tagline: "讲清系统架构", theme: "晴空" },
  // 教育
  { id: "training", name: "培训课件", description: "目标、概念、对比、练习与作业，适合新人培训。", category: "education", tagline: "做一份课件", theme: "晴空" },
  { id: "course-lecture", name: "课程讲义", description: "学习目标、章节、核心概念、案例练习与小结，适合课堂讲义。", category: "education", tagline: "准备一堂课", theme: "暖橙" },
  { id: "exam-review", name: "期末冲刺复习", description: "考试结构、考点清单、错题分布与三天复习计划。", category: "education", tagline: "组织复习冲刺", theme: "极简" },
  // 创意
  { id: "team-intro", name: "团队介绍", description: "使命、成员、协作方式与文化，适合对外介绍团队。", category: "creative", tagline: "介绍团队", theme: "森林" },
  { id: "brand-story", name: "品牌故事", description: "起源、信念、视觉语言、传播节奏与下一步，适合品牌宣讲。", category: "creative", tagline: "讲品牌故事", theme: "暖橙" },
  { id: "event-plan", name: "活动策划", description: "活动目标、当天流程、预算结构、团队分工与风险预案。", category: "creative", tagline: "策划一场活动", theme: "暖橙" },
  // 极简
  { id: "minimal-report", name: "极简汇报", description: "结论先行、三点依据、关键数据，一页纸也能讲清楚。", category: "minimal", tagline: "快速讲清结论", theme: "极简" },
  { id: "minimal-pitch", name: "极简路演", description: "问题、方案、为什么是我们、数据与邀请，一页一句。", category: "minimal", tagline: "做极简路演", theme: "极简" },
  // 数据汇报
  { id: "quarterly-review", name: "季度总结", description: "核心数据、营收走势、分业务表现与下季度重点。", category: "data", tagline: "复盘季度表现", theme: "暖橙" },
  { id: "growth-review", name: "增长复盘", description: "核心指标、增长曲线、渠道结构、质量对比与下一步。", category: "data", tagline: "复盘用户增长", theme: "商务蓝" },
  { id: "kpi-dashboard", name: "经营看板汇报", description: "北极星指标、KPI 达成、趋势结构、能力雷达与行动项。", category: "data", tagline: "汇报 KPI 达成", theme: "晴空" },
];

export const SLIDE_TEMPLATES: SlideTemplate[] = DEFINITIONS.map((definition) => {
  const theme = findTheme(definition.theme);
  return {
    ...definition,
    slides: BUILDERS[definition.id](theme),
  };
});

/** 模板 id 白名单（Agent 工具的 enum 与 HTTP 校验共用）。 */
export const TEMPLATE_IDS: readonly string[] = SLIDE_TEMPLATES.map((template) => template.id);

export function findTemplate(id: unknown): SlideTemplate | undefined {
  return typeof id === "string" ? SLIDE_TEMPLATES.find((template) => template.id === id.trim()) : undefined;
}

/** 分类元数据 + 该分类下的模板数量（列表页分组标题/计数用）。 */
export function templateCategories(): Array<TemplateCategory & { templateCount: number }> {
  return TEMPLATE_CATEGORIES.map((category) => ({
    ...category,
    templateCount: SLIDE_TEMPLATES.filter((template) => template.category === category.id).length,
  }));
}

/** 给前端/能力目录用的轻量摘要（不含整份幻灯片内容）。 */
export function templateSummaries(): Array<{
  id: string;
  name: string;
  description: string;
  tagline: string;
  theme: string;
  category: TemplateCategoryId;
  categoryLabel: string;
  slideCount: number;
  layouts: string[];
}> {
  return SLIDE_TEMPLATES.map((template) => {
    const category = findTemplateCategory(template.category);
    return {
      id: template.id,
      name: template.name,
      description: template.description,
      tagline: template.tagline,
      theme: template.theme,
      category: category.id,
      categoryLabel: category.label,
      slideCount: template.slides.length,
      layouts: template.slides.map((slide) => LAYOUT_LABELS[resolveLayoutName(slide.layout)]),
    };
  });
}

function resolveLayoutName(value: unknown): keyof typeof LAYOUT_LABELS {
  const text = typeof value === "string" ? value : "";
  return (Object.keys(LAYOUT_LABELS) as Array<keyof typeof LAYOUT_LABELS>).includes(text as never)
    ? (text as keyof typeof LAYOUT_LABELS)
    : "title_content";
}
