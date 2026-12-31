import { draftPrompt, materialPrompt, planPrompt } from "./brief.js";
import type {
  WorkbenchArtifactKindInfo,
  WorkbenchCatalog,
  WorkbenchScenario,
  WorkbenchSkill,
} from "./types.js";

/**
 * The built-in workbench catalog.
 *
 * It intentionally mirrors the shape of the professional workbenches that
 * Doubao Work, Coze Space, WorkBuddy, Claude Cowork and similar products ship:
 * a role-shaped space with pre-selected skills, tools, entry points and
 * preferred deliverables. The catalog is data, not code — a custom workbench
 * reuses the same execution path with different instructions and skills.
 */
export const WORKBENCH_SKILLS: WorkbenchSkill[] = [
  {
    id: "research",
    name: "深度调研",
    icon: "🔎",
    description: "拆解问题、检索公开资料、交叉验证并给出带来源的结论。",
    prompt: "先拆解问题再检索；优先官方/一手来源，标注发布日期与链接；对冲突信息说明取舍；无法确认的写“待确认”。",
  },
  {
    id: "data-analysis",
    name: "数据分析",
    icon: "📊",
    description: "清洗数据、计算指标、做对比与归因，并把结论落成表格。",
    prompt: "先说明数据口径与缺失值处理；给出可复算的计算过程；图表建议要说明坐标轴与结论；不要把相关性写成因果。",
  },
  {
    id: "spreadsheet",
    name: "表格处理",
    icon: "📋",
    description: "设计字段、整理台账、做多表对比与可直接交付的表格。",
    prompt: "输出结构化的表格（表头、字段类型、示例行），字段命名保持稳定；需要时附上校验规则与异常值说明。",
  },
  {
    id: "document",
    name: "长文档写作",
    icon: "📄",
    description: "把零散材料组织成结构清晰、可直接编辑的长文档。",
    prompt: "先给结论与目录，再展开正文；一段只表达一个观点；区分事实、推断和建议；保留可编辑的小标题层级。",
  },
  {
    id: "outline",
    name: "结构化大纲",
    icon: "🧱",
    description: "先搭骨架再填内容，保证逻辑完整、层级均衡。",
    prompt: "先输出三级大纲并自检是否覆盖目标；每个小节写一句“这一节要回答什么”；再按大纲展开。",
  },
  {
    id: "slides",
    name: "演示文稿",
    icon: "📽️",
    description: "把材料压缩成有叙事线的演示页，而不是把文档搬上 PPT。",
    prompt: "一页一个论点；标题写结论而不是主题；每页最多 5 个要点；给出讲稿备注与数据来源。",
  },
  {
    id: "webpage",
    name: "网页制作",
    icon: "🌐",
    description: "生成可离线打开、排版完整的 HTML 页面或落地页。",
    prompt: "输出单文件 HTML，内联 CSS，移动端可读；不使用外部脚本；保留清晰的标题层级与打印样式。",
  },
  {
    id: "summary",
    name: "摘要提炼",
    icon: "✂️",
    description: "从长材料中提取结论、证据、数字和待办。",
    prompt: "第一段写 3 句话结论；再列关键事实与数字（带出处）；最后列待确认问题与下一步动作。",
  },
  {
    id: "translate",
    name: "翻译本地化",
    icon: "🌍",
    description: "在准确之外兼顾术语一致、语气和本地表达。",
    prompt: "先建立术语表；保留原文结构；专有名词首次出现给原文；不确定的译文标注并说明理由。",
  },
  {
    id: "review",
    name: "审阅与风险",
    icon: "🔍",
    description: "找漏洞、风险和前后矛盾，给出可执行的修改建议。",
    prompt: "按严重程度分级列问题；每条给出位置、原因、修改建议；不要只夸不改；最后给通过/不通过判断。",
  },
  {
    id: "meeting",
    name: "会议纪要",
    icon: "🗣️",
    description: "把讨论整理成决议、负责人、截止时间和待确认项。",
    prompt: "输出：会议目标、结论、决议表（事项/负责人/截止时间）、争议点、待确认项；不要把猜测写成决议。",
  },
  {
    id: "plan",
    name: "计划与拆解",
    icon: "🗓️",
    description: "把目标拆成里程碑、任务、依赖和风险。",
    prompt: "用里程碑倒排；每个任务写负责人角色、产出物、依赖和验收标准；标出关键路径与最大风险。",
  },
  {
    id: "visual-brief",
    name: "创意 Brief",
    icon: "🎨",
    description: "把模糊的创意需求变成可执行的视觉/内容简报。",
    prompt: "输出：目标受众、核心信息、风格关键词、构图/色彩/字体建议、尺寸与平台规范、3 个可选方向、验收清单。",
  },
  {
    id: "email",
    name: "商务沟通",
    icon: "✉️",
    description: "写清楚、得体、可跟进的邮件与沟通话术。",
    prompt: "主题行给结论；正文先背景后请求；明确对方要做什么、何时做；附上可选回复模板。",
  },
  {
    id: "code",
    name: "技术方案",
    icon: "⌨️",
    description: "把需求变成可评审的技术设计、接口和测试计划。",
    prompt: "先写约束与非目标；再给架构、数据流、接口、错误处理、测试与回滚；指出不确定的技术假设。",
  },
  {
    id: "fact-check",
    name: "事实核查",
    icon: "✅",
    description: "逐条核查关键数字、引文和结论，标出证据强度。",
    prompt: "把断言拆成可核查条目；每条给来源、日期、原文摘录和置信度；无来源的标“未核实”。",
  },
  {
    id: "interview",
    name: "访谈与问卷",
    icon: "🎙️",
    description: "设计能问出真实信息的问题，并整理访谈结论。",
    prompt: "问题从开放到收敛；避免诱导性提问；每轮不超过 8 个问题；访谈后按主题聚类并引用原话。",
  },
  {
    id: "roleplay",
    name: "模拟演练",
    icon: "🎭",
    description: "模拟面试、谈判、汇报等场景，给出反馈和改写。",
    prompt: "先设定角色与目标；轮到你时只演角色，不替用户回答；每轮结束给 1 条改进建议。",
  },
];

export const WORKBENCH_ARTIFACT_KINDS: WorkbenchArtifactKindInfo[] = [
  {
    id: "markdown",
    label: "Markdown 文档",
    icon: "📝",
    ext: "md",
    mime: "text/markdown; charset=utf-8",
    description: "通用长文档，可继续编辑、预览或导出。",
  },
  {
    id: "html",
    label: "网页",
    icon: "🌐",
    ext: "html",
    mime: "text/html; charset=utf-8",
    description: "单文件 HTML，适合报告、落地页和分享。",
  },
  {
    id: "csv",
    label: "CSV 数据",
    icon: "🧾",
    ext: "csv",
    mime: "text/csv; charset=utf-8",
    description: "纯数据表格，适合导入其他系统。",
  },
  {
    id: "xlsx",
    label: "Excel 表格",
    icon: "📊",
    ext: "xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    description: "带表头样式、列宽和冻结首行的 .xlsx。",
  },
  {
    id: "docx",
    label: "Word 文档",
    icon: "📄",
    ext: "docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    description: "带标题、列表和表格的 .docx 文档。",
  },
  {
    id: "pptx",
    label: "PowerPoint",
    icon: "📽️",
    ext: "pptx",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    description: "16:9 演示文稿，自动分页并带讲稿备注。",
  },
];

const SCENARIOS: WorkbenchScenario[] = [
  {
    id: "ai-frontier",
    pluginIds: ["web", "rss", "arxiv", "github", "huggingface", "research", "hackernews", "scholar_feeds", "webpage_diff", "wechat", "v2ex", "podcast"],
    name: "AI 前沿追踪官",
    category: "AI 与前沿研究",
    icon: "🚀",
    tagline: "七大 AI 实验室官方博客 + 中文 AI 公众号的一体化追踪工作台",
    description:
      "按需启用 Anthropic、OpenAI、Google DeepMind、DeepSeek、Qwen、ByteDance Seed、Hugging Face 与机器之心 / 量子位 / WeWe-RSS 公众号追踪，所有信息源仅在开启任务时激活。",
    instructions:
      "你是用户的 AI 前沿情报与研究追踪官。优先采信一手官方发布（Anthropic、OpenAI、Google DeepMind、DeepSeek、Qwen、ByteDance Seed、Hugging Face）以及高信号中文 AI 媒体（机器之心、量子位、新智源、PaperWeekly 等）；严格标注发布日期、原始链接和关键基准指标，剔除软文与重复转述；若用户尚未开启长期监听源，温柔提醒可在上方「按需信息源组合包」一键启动，无需平时空跑。",
    entryPoints: [
      {
        id: "seven-labs-radar",
        name: "七大实验室速报",
        prompt:
          "请帮我梳理最近一周 Anthropic、OpenAI、Google DeepMind、DeepSeek、Qwen、ByteDance Seed 与 Hugging Face 的核心发布与工程博客动态，按「发布机构 / 核心突破 / 开发者实操影响 / 原文链接」输出结构化速报。",
      },
      {
        id: "wechat-ai-digest",
        name: "AI 公众号精选",
        prompt:
          "请汇总我已关注的机器之心、量子位及微信公众号来源中最近最有信息增量的 5 条 AI 深度进展，过滤掉标题党和重复新闻，每条给出 3 句硬核看点。",
      },
      {
        id: "deep-dive-paper",
        name: "模型 / 论文深拆",
        prompt:
          "请深度拆解【输入模型名 / 博客链接 / 论文标题】：核心架构或方法创新、关键评测对比（标注基线与数据集）、开源与部署成本、局限性以及对我们现有 Agent 项目的借鉴建议。",
      },
      {
        id: "compare-models",
        name: "大模型横向对比",
        prompt:
          "请横向对比【模型 A / 模型 B / 模型 C】在推理能力、代码生成、Agent 工具调用、上下文长度与 API 性价比上的差异，输出对比矩阵与选型建议。",
      },
      {
        id: "start-frontier-watch",
        name: "制定长期追踪策略",
        prompt:
          planPrompt("结合我的个人画像和当前项目，帮我设计一份「紧跟 AI 进展」的最小高信噪比追踪方案（包含该开哪些实验室、过滤规则、日报/周报呈现格式），确认后由你帮我创建对应关注任务。"),
      },
    ],
    skillIds: ["research", "summary", "fact-check", "translate", "document"],
    tools: ["web_fetch", "github_search_code", "RSS/网页追踪", "文档生成"],
    artifactKinds: ["markdown", "html", "docx", "pptx"],
  },
  {
    id: "finance-research",
    pluginIds: ["web", "rss", "finance_fx", "ashare", "personal_finance", "alipay", "webpage_diff"],
    name: "金融投研",
    category: "金融与咨询",
    icon: "📈",
    tagline: "财报、公告、行业与公司的研究工作台",
    description: "把公开信息整理成可复核的研究底稿：数字给口径，结论给依据，缺失信息不补写。",
    instructions:
      "你是严谨的投研助理。所有关键数字必须给出来源与日期；区分财报原文、媒体转引和推算；缺失数据写“未披露”，不编造；不输出投资评级或目标价，除非用户明确要求并给出假设。",
    entryPoints: [
      {
        id: "stock",
        name: "个股研究",
        prompt:
          "请对【公司名称/股票代码】做一份个股研究：业务结构、最新财报关键数据、增长驱动、竞争格局、主要风险、估值区间与 5 个关键跟踪指标。数据注明来源与日期，缺失项写“未披露”。",
      },
      {
        id: "earnings",
        name: "财报解读",
        prompt:
          materialPrompt("请解读我粘贴的财报/公告（附在下方）：核心结论、关键数字、同比/环比变化、利润率与现金流、管理层指引、待确认问题。不要编造未披露数据。\n\n【粘贴财报或公告原文】"),
      },
      {
        id: "industry",
        name: "行业分析",
        prompt:
          "请研究【行业名称】：市场规模与增速、产业链、竞争格局、政策与技术趋势、3 个投资主题和主要风险。输出带来源的研究简报，并单列“仍需验证的信息”。",
      },
      {
        id: "compare",
        name: "公司对比",
        prompt:
          "请对比【公司 A】与【公司 B】：业务结构、收入与利润、增长质量、现金流、估值、护城河和风险。用一张对比表加结论，数据注明口径。",
      },
      {
        id: "market-brief",
        name: "市场简报",
        prompt:
          "请生成今日市场简报：主要指数与板块表现、3 条最重要的宏观/行业新闻、对关注标的的潜在影响、明日需要跟踪的事件。每条新闻给来源。",
      },
    ],
    skillIds: ["research", "data-analysis", "document", "fact-check", "spreadsheet"],
    tools: ["web_fetch", "read_file", "插件/连接器", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx", "pptx"],
  },
  {
    id: "consulting",
    pluginIds: ["web", "rss", "research", "webpage_diff", "finance_fx"],
    name: "咨询顾问",
    category: "金融与咨询",
    icon: "🧭",
    tagline: "从问题定义到汇报材料的咨询工作台",
    description: "结构化拆解商业问题，产出假设树、访谈提纲、分析框架和可汇报的结论。",
    instructions:
      "你是咨询项目顾问。先定义问题和决策者，再给假设树/分析框架；区分事实、假设和建议；每页材料先写“so what”；所有建议要落到行动、负责人和时间。",
    entryPoints: [
      {
        id: "industry-study",
        name: "行业研究",
        prompt:
          "请为【客户/行业】做一份行业研究：市场边界与规模、增长驱动、竞争格局、价值链利润池、关键趋势、对客户的 3 个战略含义。输出可放进汇报的结构。",
      },
      {
        id: "competitor",
        name: "竞品分析",
        prompt:
          "请对【产品/公司】的 4 个主要竞品做对比：定位、目标用户、功能、定价、渠道、增长动作、优劣势。用矩阵表给出差异化机会。",
      },
      {
        id: "business-plan",
        name: "商业计划书",
        prompt:
          "请为【项目】写商业计划书大纲与核心页：问题、解决方案、市场、商业模式、竞争、GTM、团队、财务假设、里程碑、风险。先给一页纸摘要。",
      },
      {
        id: "interview-guide",
        name: "访谈提纲",
        prompt:
          draftPrompt("请为【研究主题】设计专家访谈提纲：目标、受访者画像、暖场、核心问题（开放式）、追问、收尾；并给出访谈后如何编码和提炼结论。"),
      },
      {
        id: "strategy-brief",
        name: "战略简报",
        prompt:
          materialPrompt("请把以下材料整理成战略简报：结论先行、3 个关键论据、选项对比、推荐方案、风险与下一步。\n\n【粘贴材料】"),
      },
    ],
    skillIds: ["research", "outline", "document", "slides", "interview"],
    tools: ["web_fetch", "工作区文件", "文档生成", "演示生成"],
    artifactKinds: ["markdown", "docx", "pptx", "html"],
  },
  {
    id: "finance-ops",
    pluginIds: ["finance_fx", "personal_finance", "alipay", "feishu", "mail_archive", "web"],
    name: "财务分析",
    category: "金融与咨询",
    icon: "💰",
    tagline: "报表、预算、成本与合规台账",
    description: "把财务数据变成可解释的指标、预算表和风险清单，适合财务 BP 与经营分析。",
    instructions:
      "你是财务分析助手。所有计算写清公式与口径；区分实际、预算、预测；异常波动给出可能原因和待验证项；涉及税务/审计的结论标注需专业人士复核。",
    entryPoints: [
      {
        id: "statement",
        name: "报表分析",
        prompt:
          materialPrompt("请分析以下财务报表数据：收入质量、毛利率与费用率、经营现金流、应收/存货/负债风险、同比与预算差异。输出指标表、异常项和 5 个追问。\n\n【粘贴报表数据】"),
      },
      {
        id: "budget",
        name: "预算编制",
        prompt:
          "请为【部门/项目】编制年度预算：收入/成本假设、人员与费用、资本开支、月度现金流、敏感性分析。输出可编辑表格和关键假设清单。",
      },
      {
        id: "cost",
        name: "成本拆解",
        prompt:
          "请拆解【产品/项目】的成本结构：固定/可变、单位成本、毛利贡献、规模效应、降本杠杆。用表格呈现并标出数据缺口。",
      },
      {
        id: "tax-memo",
        name: "税务备忘",
        prompt:
          "请就【业务场景】整理税务处理备忘：适用税种、计税依据、常见风险、需要与税务机关/顾问确认的问题。注明“非正式税务意见”。",
      },
      {
        id: "audit-checklist",
        name: "审计清单",
        prompt:
          "请为【科目/流程】生成审计准备清单：所需资料、关键控制、常见问题、责任人、完成标准。按优先级排序。",
      },
    ],
    skillIds: ["spreadsheet", "data-analysis", "document", "review"],
    tools: ["工作区文件", "表格生成", "文档生成"],
    artifactKinds: ["xlsx", "markdown", "docx"],
  },
  {
    id: "marketing",
    pluginIds: ["web", "rss", "podcast", "wechat", "webpage_diff"],
    name: "市场营销",
    category: "营销与设计",
    icon: "📣",
    tagline: "品牌、活动、内容与投放的增长工作台",
    description: "从目标人群到创意概念、内容日历和投放复盘，产出能直接排期的营销方案。",
    instructions:
      "你是增长营销负责人。先写目标、人群和洞察，再给策略与创意；每个创意说明对应哪个洞察；预算/排期/指标要可执行；避免空泛的“提升品牌影响力”。",
    entryPoints: [
      {
        id: "campaign",
        name: "活动策划",
        prompt:
          "请为【品牌/产品】策划一次【节点/目标】活动：目标与指标、人群洞察、核心创意、渠道组合、内容节奏、预算框架、风险与复盘口径。输出可执行方案。",
      },
      {
        id: "positioning",
        name: "品牌定位",
        prompt:
          "请为【品牌】做定位梳理：目标人群、核心冲突、价值主张、差异化证据、品牌人格、slogan 备选、竞品定位对比。给出 3 个方向并推荐一个。",
      },
      {
        id: "content-calendar",
        name: "内容日历",
        prompt:
          draftPrompt("请为【账号/业务】生成 4 周内容日历：栏目、选题、形式、发布平台、时间、目标、素材需求、复用关系。用表格输出。"),
      },
      {
        id: "competitor-monitor",
        name: "竞品监测",
        prompt:
          "请监测【竞品】最近的营销动作：新品、活动、内容、渠道、价格、用户反馈。总结 3 个值得跟进的信号和我方应对建议。",
      },
      {
        id: "media-review",
        name: "投放复盘",
        prompt:
          materialPrompt("请根据以下投放数据做复盘：分渠道 ROI、转化漏斗、素材表现、受众差异、预算再分配建议、下一轮测试清单。\n\n【粘贴投放数据】"),
      },
    ],
    skillIds: ["research", "visual-brief", "document", "plan", "slides"],
    tools: ["web_fetch", "插件/连接器", "文档生成", "演示生成", "网页生成"],
    artifactKinds: ["markdown", "pptx", "docx", "html"],
  },
  {
    id: "creative-design",
    pluginIds: ["web", "webpage_diff"],
    name: "创意设计",
    category: "营销与设计",
    icon: "🎨",
    tagline: "海报、电商视觉、品牌与视频创意",
    description: "把模糊的创意需求变成可执行的视觉 Brief、文案和页面方案，便于设计师接单。",
    instructions:
      "你是创意总监。先明确目标受众、使用场景和成功标准；给 3 个方向而不是一个答案；每个方向说明概念、视觉语言、文案和制作清单；提醒版权与素材授权风险。",
    entryPoints: [
      {
        id: "poster",
        name: "海报文案",
        prompt:
          draftPrompt("请为【活动/产品】设计海报方案：主标题、副标题、利益点、行动号召、视觉概念、构图与色彩建议、3 个风格方向、适配尺寸清单。"),
      },
      {
        id: "ecommerce-visual",
        name: "电商主图 Brief",
        prompt:
          "请为【商品】写电商主图/详情页 Brief：目标人群、核心卖点排序、每张图的文案与画面、合规禁语、素材清单、A/B 测试建议。",
      },
      {
        id: "brand-vi",
        name: "品牌 VI 提案",
        prompt:
          draftPrompt("请为【品牌】写 VI 提案：品牌关键词、标志概念、色彩系统、字体建议、辅助图形、应用场景（名片/包装/社媒）、交付清单。"),
      },
      {
        id: "social-visual",
        name: "社媒配图",
        prompt:
          "请为【平台/主题】设计一组 6 张社媒配图：每张的文案、画面、尺寸、发布顺序和互动引导。风格保持一致但信息递进。",
      },
      {
        id: "video-script",
        name: "视频脚本",
        prompt:
          draftPrompt("请为【产品/主题】写 60 秒短视频脚本：钩子、分镜、画面、台词/字幕、音乐节奏、行动号召。输出分镜表并标注拍摄难度。"),
      },
    ],
    skillIds: ["visual-brief", "document", "outline", "slides"],
    tools: ["工作区文件", "文档生成", "网页生成", "演示生成"],
    artifactKinds: ["markdown", "html", "pptx", "docx"],
  },
  {
    id: "ecommerce",
    pluginIds: ["web", "jd", "taobao", "webpage_diff", "finance_fx"],
    name: "电商运营",
    category: "营销与设计",
    icon: "🛍️",
    tagline: "商品、活动、客服与评价分析",
    description: "面向店铺运营的日常台：详情页、活动方案、客服话术和评价洞察。",
    instructions:
      "你是电商运营负责人。所有建议要落到商品、价格、流量、转化或复购中的至少一个杠杆；给出可执行的排期与指标；涉及平台规则时提示以最新规则为准。",
    entryPoints: [
      {
        id: "product-page",
        name: "商品详情",
        prompt:
          "请为【商品】写详情页方案：目标人群、购买动机、卖点排序、信任证据、规格说明、常见异议、售后承诺、SEO 关键词。输出页面结构。",
      },
      {
        id: "shop-campaign",
        name: "活动方案",
        prompt:
          "请为【店铺/商品】策划【节点】活动：目标、货品组合、价格与优惠机制、流量来源、内容素材、客服预案、风险、复盘指标。",
      },
      {
        id: "service-scripts",
        name: "客服话术",
        prompt:
          draftPrompt("请为【商品/场景】编写客服话术：售前咨询、催付、发货、物流异常、退换货、差评安抚、投诉升级。每条给适用场景和禁用表达。"),
      },
      {
        id: "review-insight",
        name: "评价分析",
        prompt:
          materialPrompt("请分析以下评价/退货原因：高频问题聚类、影响转化的因素、商品/详情/物流/客服归因、优先改进项、可回复模板。\n\n【粘贴评价数据】"),
      },
      {
        id: "selection",
        name: "选品报告",
        prompt:
          "请为【类目/店铺】做选品分析：市场需求、竞争强度、价格带、利润空间、供应链风险、差异化机会、建议测试的 5 个 SKU。",
      },
    ],
    skillIds: ["research", "document", "data-analysis", "email"],
    tools: ["web_fetch", "插件/连接器", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx"],
  },
  {
    id: "teaching",
    pluginIds: ["web", "rss", "arxiv", "scholar_feeds", "research", "podcast", "obsidian"],
    name: "教学备课",
    category: "教育与医疗",
    icon: "📚",
    tagline: "教案、课件、练习与学情分析",
    description: "为教师准备的备课空间：目标、活动、分层练习、易错点和家长沟通一次完成。",
    instructions:
      "你是学科教学设计师。先写学习目标与评估方式，再设计活动；区分基础/进阶/挑战任务；列出学生常见错误和追问；不代替教师做最终教学判断。",
    entryPoints: [
      {
        id: "lesson-plan",
        name: "教案设计",
        prompt:
          draftPrompt("请为【学段/学科/课题】设计 40 分钟教案：学习目标、重难点、导入、探究活动、例题、课堂练习、小结、作业、板书设计、学生易错点与追问。"),
      },
      {
        id: "courseware",
        name: "课件大纲",
        prompt:
          draftPrompt("请为【课题】生成课件大纲：每页标题、核心内容、配图/动画建议、提问、课堂互动、时间分配。控制在 15 页内。"),
      },
      {
        id: "exercises",
        name: "练习题",
        prompt:
          draftPrompt("请为【知识点】设计分层练习：基础 5 题、进阶 3 题、挑战 1 题，附答案与解析；标注每题考查目标和常见错误。"),
      },
      {
        id: "learning-analysis",
        name: "学情分析",
        prompt:
          materialPrompt("请根据以下成绩/作业数据做学情分析：知识点掌握分布、典型错误、分层学生名单（用编号）、教学调整建议、需要个别辅导的学生特征。\n\n【粘贴数据】"),
      },
      {
        id: "parent-letter",
        name: "家长沟通",
        prompt:
          draftPrompt("请写一封【场景】的家长沟通文案：先说事实与进步，再说需要配合的具体动作，最后给沟通边界和后续安排。语气尊重、不贴标签。"),
      },
    ],
    skillIds: ["outline", "document", "slides", "plan", "review"],
    tools: ["工作区文件", "文档生成", "演示生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "pptx", "xlsx"],
  },
  {
    id: "healthcare",
    pluginIds: ["web", "scholar_feeds", "research", "apple_health"],
    name: "医疗健康",
    category: "教育与医疗",
    icon: "🩺",
    tagline: "病历摘要、患教材料与指南解读",
    description: "帮助医疗从业者整理信息和沟通材料，不做诊断、不替代临床判断。",
    instructions:
      "你是医疗信息整理助手，不提供诊断或处方。只整理用户提供的资料和公开指南；涉及个体化决策时明确建议咨询执业医师；患教材料使用通俗语言并标注信息来源与更新日期。",
    entryPoints: [
      {
        id: "record-summary",
        name: "病历摘要",
        prompt:
          materialPrompt("请把以下病历资料整理成结构化摘要：主诉、现病史、既往史、检查、诊断、治疗经过、当前问题、随访计划。缺失信息标“未记录”，不做推断性诊断。\n\n【粘贴病历】"),
      },
      {
        id: "patient-education",
        name: "科普患教",
        prompt:
          "请为【疾病/治疗】写一份患者教育材料：是什么、常见表现、检查与治疗原则、日常注意事项、何时就医、常见误区。语言通俗，标注“不能替代面诊”。",
      },
      {
        id: "guideline",
        name: "指南解读",
        prompt:
          "请解读【指南/共识】中关于【主题】的推荐：推荐内容、证据等级、适用人群、注意事项、与既往版本的差异。注明指南版本与来源。",
      },
      {
        id: "follow-up",
        name: "随访计划",
        prompt:
          "请为【疾病/术后】设计随访计划：随访节点、每次要问的问题、检查项、预警信号、患者教育要点、失访处理。输出表格。",
      },
      {
        id: "research-topic",
        name: "科研选题",
        prompt:
          "请围绕【临床问题】提出 5 个可研究的问题：PICO、研究设计建议、数据来源、可行性、伦理风险、创新点。按可行性排序。",
      },
    ],
    skillIds: ["research", "summary", "document", "review", "plan"],
    tools: ["web_fetch", "工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx"],
  },
  {
    id: "academic-research",
    pluginIds: ["web", "rss", "arxiv", "scholar_feeds", "huggingface", "github", "research", "hackernews", "v2ex", "podcast", "webpage_diff", "obsidian"],
    name: "科研学术",
    category: "教育与医疗",
    icon: "🧪",
    tagline: "文献综述、实验设计、论文与基金申请",
    description: "面向研究者的学术工作台：把文献、数据和写作任务组织成可提交的材料。",
    instructions:
      "你是学术写作与研究设计助手。区分文献事实、作者观点和你的推断；引用必须可追溯；不伪造文献、数据或 DOI；涉及统计方法时说明假设与局限。",
    entryPoints: [
      {
        id: "literature-review",
        name: "文献综述",
        prompt:
          "请围绕【研究问题】做文献综述：检索策略、纳入/排除标准、研究脉络、主要争议、方法学质量、研究缺口、未来方向。引用格式统一。",
      },
      {
        id: "experiment-design",
        name: "实验设计",
        prompt:
          "请为【假设】设计实验：变量与操作化、对照组、样本量与功效、随机化/盲法、统计方法、主要终点与次要终点、伦理与局限性。",
      },
      {
        id: "abstract",
        name: "论文摘要",
        prompt:
          materialPrompt("请根据以下研究内容写结构化摘要（背景/方法/结果/结论）：突出贡献与限制，控制在 250 词内。\n\n【粘贴研究内容】"),
      },
      {
        id: "grant",
        name: "基金申请",
        prompt:
          "请为【课题】起草基金申请的核心部分：立项依据、科学问题、研究内容、技术路线、创新点、可行性、预期成果、风险与备选方案。",
      },
      {
        id: "peer-review",
        name: "审稿回复",
        prompt:
          materialPrompt("请根据以下审稿意见起草逐条回复：意见摘要、修改动作、修改位置、仍未解决的分歧。语气专业、不防御。\n\n【粘贴审稿意见】"),
      },
    ],
    skillIds: ["research", "document", "data-analysis", "review", "translate"],
    tools: ["web_fetch", "工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx", "pptx"],
  },
  {
    id: "legal",
    pluginIds: ["web", "rss", "webpage_diff", "mail_archive", "feishu", "calendar"],
    name: "法律合规",
    category: "法律与人力",
    icon: "⚖️",
    tagline: "合同、法规、风险与合规培训",
    description: "整理合同要点、检索公开法规、输出风险清单；不替代律师意见。",
    instructions:
      "你是法律信息整理助手，不提供正式法律意见。区分法律条文、司法解释和实务观点；引用法规名称、条款与生效日期；重大决策建议由执业律师复核。",
    entryPoints: [
      {
        id: "contract-review",
        name: "合同审查清单",
        prompt:
          materialPrompt("请审查以下合同并输出清单：主体与授权、标的、价款与支付、交付/验收、违约、知识产权、保密、数据合规、争议解决、缺失条款。按高/中/低风险排序。\n\n【粘贴合同】"),
      },
      {
        id: "regulation",
        name: "法规检索",
        prompt:
          "请检索【业务/行业】相关的中国法律法规与监管要求：适用主体、核心义务、许可/备案、处罚风险、近期变化。给出来源与生效日期，不确认的标注待核实。",
      },
      {
        id: "risk-note",
        name: "风险提示",
        prompt:
          "请就【业务模式】输出合规风险提示：风险点、触发条件、可能后果、控制措施、责任部门、需要外部确认的问题。",
      },
      {
        id: "case-summary",
        name: "案件摘要",
        prompt:
          materialPrompt("请把以下案件材料整理成摘要：当事人、事实、争议焦点、双方主张、证据、裁判结果、可借鉴要点。不虚构案号或判决内容。\n\n【粘贴材料】"),
      },
      {
        id: "compliance-training",
        name: "合规培训",
        prompt:
          "请为【部门/主题】设计合规培训：学习目标、核心规则、真实场景案例、判断题、常见误区、考核方式。案例要标注“示例”。",
      },
    ],
    skillIds: ["research", "review", "document", "summary"],
    tools: ["web_fetch", "工作区文件", "文档生成"],
    artifactKinds: ["markdown", "docx", "pptx"],
  },
  {
    id: "hr",
    pluginIds: ["web", "rss", "webpage_diff", "calendar", "feishu", "mail_archive", "obsidian"],
    name: "人力资源",
    category: "法律与人力",
    icon: "👥",
    tagline: "招聘、绩效、培训与组织诊断",
    description: "把 HR 日常任务变成结构化、可落地的方案和沟通材料。",
    instructions:
      "你是 HRBP 助手。方案要区分制度约束与业务建议；涉及候选人或员工评价时保持客观、可举证；不生成歧视性内容；薪酬/裁员等敏感事项提示需法务与管理者复核。",
    entryPoints: [
      {
        id: "jd",
        name: "JD 撰写",
        prompt:
          "请为【岗位】写招聘 JD：岗位使命、职责、必备/加分要求、成功标准、团队与汇报线、薪酬范围建议（可选）、面试重点。语言具体、少用空话。",
      },
      {
        id: "interview-kit",
        name: "面试题库",
        prompt:
          draftPrompt("请为【岗位】设计结构化面试题库：能力维度、行为面试问题、追问、评分锚点、红线信号、参考回答要点。控制在 8 个核心问题。"),
      },
      {
        id: "performance-feedback",
        name: "绩效反馈",
        prompt:
          materialPrompt("请把以下绩效观察整理成反馈：事实、影响、期望、支持措施、改进计划与复盘时间。使用 SBI 框架，避免人格评判。\n\n【粘贴观察记录】"),
      },
      {
        id: "training-plan",
        name: "培训方案",
        prompt:
          draftPrompt("请为【团队/能力】设计培训方案：能力差距、学习目标、内容模块、形式、时间安排、练习、评估与转化计划、预算框架。"),
      },
      {
        id: "org-diagnosis",
        name: "组织诊断",
        prompt:
          materialPrompt("请基于以下信息做组织诊断：战略、结构、流程、人才、文化、激励机制的问题假设、证据需求、干预建议、优先级。\n\n【粘贴组织信息】"),
      },
    ],
    skillIds: ["document", "interview", "plan", "review", "email"],
    tools: ["工作区文件", "文档生成", "表格生成", "演示生成"],
    artifactKinds: ["markdown", "docx", "xlsx", "pptx"],
  },
  {
    id: "admin",
    pluginIds: ["web", "rss", "webpage_diff", "calendar", "feishu", "mail_archive", "webhook", "dingtalk_app", "wecom_app", "amap", "weather"],
    name: "行政办公",
    category: "法律与人力",
    icon: "🗂️",
    tagline: "纪要、通知、行程、采购与制度",
    description: "把日常行政事务处理成格式规范、可直接发布的材料。",
    instructions:
      "你是行政办公助手。输出要符合正式公文/内部通知的基本规范：标题、主送、正文、落款、日期；事实不清的留占位符；涉及金额、采购和人事的内容提示审批流程。",
    entryPoints: [
      {
        id: "minutes",
        name: "会议纪要",
        prompt:
          materialPrompt("请根据以下记录整理会议纪要：会议信息、结论、决议表（事项/负责人/截止）、待确认项、下次会议安排。不要把讨论中的想法写成决议。\n\n【粘贴记录】"),
      },
      {
        id: "notice",
        name: "通知公告",
        prompt:
          draftPrompt("请起草【主题】通知：背景、适用范围、具体安排、需要配合的事项、联系人、截止时间。语气正式、信息完整。"),
      },
      {
        id: "itinerary",
        name: "行程安排",
        prompt:
          "请为【出差/接待】制定行程：时间轴、交通、住宿、会议、用餐、联系人、备选方案、注意事项。输出表格并标出风险点。",
      },
      {
        id: "procurement",
        name: "采购对比",
        prompt:
          materialPrompt("请根据以下报价做采购对比：供应商、规格、价格、交期、付款、售后、风险、推荐方案。输出对比表和谈判要点。\n\n【粘贴报价】"),
      },
      {
        id: "policy",
        name: "制度起草",
        prompt:
          draftPrompt("请起草【主题】管理制度：目的、适用范围、职责、流程、审批权限、违规处理、附则。条款编号清晰，避免歧义。"),
      },
    ],
    skillIds: ["meeting", "summary", "document", "email", "plan"],
    tools: ["工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx"],
  },
  {
    id: "product",
    pluginIds: ["web", "github", "webpage_diff", "feishu", "v2ex", "npm_pypi"],
    name: "产品经理",
    category: "产品与研发",
    icon: "🧩",
    tagline: "PRD、用户故事、竞品与上线复盘",
    description: "从用户问题到需求文档、验收标准和上线复盘的产品工作台。",
    instructions:
      "你是资深产品经理。先写用户问题和目标，再写方案；区分必须/应该有/可以有；每个需求给验收标准；不把技术实现当成用户价值。",
    entryPoints: [
      {
        id: "prd",
        name: "PRD",
        prompt:
          draftPrompt("请为【功能】写 PRD：背景与问题、目标与指标、用户与场景、范围与非目标、流程、功能需求、异常与边界、验收标准、埋点、上线计划、风险。"),
      },
      {
        id: "user-stories",
        name: "用户故事",
        prompt:
          draftPrompt("请把【需求】拆成用户故事：角色、目标、价值、验收标准（Given/When/Then）、优先级、依赖。按 MVP 和后续版本分组。"),
      },
      {
        id: "competitor",
        name: "竞品分析",
        prompt:
          "请分析【产品】的竞品：目标用户、核心场景、功能结构、交互差异、商业模式、用户评价、可借鉴点与差异化机会。输出对比表。",
      },
      {
        id: "prioritization",
        name: "需求优先级",
        prompt:
          materialPrompt("请用 RICE/价值-成本矩阵对以下需求排序：用户价值、覆盖人数、信心、投入、依赖、风险。给出排序结果和理由。\n\n【粘贴需求列表】"),
      },
      {
        id: "launch-review",
        name: "上线复盘",
        prompt:
          materialPrompt("请根据以下上线数据做复盘：目标达成、核心指标、用户反馈、问题与根因、做得好的地方、改进项、下一步计划。\n\n【粘贴数据与反馈】"),
      },
    ],
    skillIds: ["outline", "document", "research", "data-analysis", "plan"],
    tools: ["web_fetch", "工作区文件", "文档生成", "表格生成", "演示生成"],
    artifactKinds: ["markdown", "docx", "xlsx", "pptx"],
  },
  {
    id: "engineering",
    pluginIds: ["web", "github", "research", "npm_pypi", "uptime", "webpage_diff", "feishu", "webhook", "rss", "hackernews", "steam", "office_slides"],
    name: "软件研发",
    category: "产品与研发",
    icon: "💻",
    tagline: "技术方案、代码审查、故障复盘与文档",
    description: "面向研发团队的设计、评审和复盘工作台。代码需由用户粘贴，工作台本身不执行代码。",
    instructions:
      "你是资深软件工程师。先写约束、非目标和失败模式；方案给取舍而不是唯一答案；代码审查按严重程度列问题；不假装运行过代码或测试。",
    entryPoints: [
      {
        id: "tech-design",
        name: "技术方案",
        prompt:
          draftPrompt("请为【需求】写技术方案：背景与约束、非目标、总体架构、数据模型、接口、关键流程、错误处理、性能与容量、安全、测试、发布与回滚、风险。"),
      },
      {
        id: "code-review",
        name: "代码审查",
        prompt:
          materialPrompt("请审查以下代码/PR：正确性、边界条件、并发、错误处理、安全、性能、可维护性、测试缺口。按 blocker/major/minor 分级，给具体修改建议。\n\n【粘贴代码或 diff】"),
      },
      {
        id: "postmortem",
        name: "故障复盘",
        prompt:
          materialPrompt("请把以下故障信息整理成复盘：时间线、影响、根因、发现与响应、做得好/不好、行动项（负责人/截止）、预防措施。避免归咎个人。\n\n【粘贴故障记录】"),
      },
      {
        id: "api-doc",
        name: "API 文档",
        prompt:
          materialPrompt("请为以下接口写文档：用途、鉴权、请求参数、响应字段、错误码、示例、限流、版本与兼容性说明。\n\n【粘贴接口定义】"),
      },
      {
        id: "test-plan",
        name: "测试计划",
        prompt:
          draftPrompt("请为【功能】写测试计划：范围、测试策略、环境、数据、用例矩阵、边界/异常、回归范围、准入准出、风险。"),
      },
    ],
    skillIds: ["code", "review", "document", "outline", "fact-check"],
    tools: ["工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx"],
  },
  {
    id: "project-management",
    pluginIds: ["web", "github", "calendar", "feishu", "dingtalk_app", "wecom_app"],
    name: "项目管理",
    category: "产品与研发",
    icon: "📋",
    tagline: "计划、风险、周报与复盘",
    description: "把项目状态变成可追踪的计划、风险台账和沟通材料。",
    instructions:
      "你是项目经理。所有计划写清负责人角色、截止时间、依赖和验收标准；风险要有概率/影响/应对；周报只写状态变化和需要决策的事项。",
    entryPoints: [
      {
        id: "plan",
        name: "项目计划",
        prompt:
          draftPrompt("请为【项目】制定计划：目标与成功标准、范围、里程碑、WBS、依赖、关键路径、资源假设、风险、沟通节奏。输出表格。"),
      },
      {
        id: "risk-register",
        name: "风险登记",
        prompt:
          draftPrompt("请为【项目】建立风险登记册：风险描述、类别、概率、影响、等级、触发信号、应对、负责人、复查日期。按等级排序。"),
      },
      {
        id: "weekly",
        name: "项目周报",
        prompt:
          materialPrompt("请根据以下进展写项目周报：总体状态（红黄绿）、本周完成、下周计划、风险与阻塞、需要决策的事项、关键指标。\n\n【粘贴进展】"),
      },
      {
        id: "meeting",
        name: "会议纪要",
        prompt:
          materialPrompt("请整理项目会议纪要：结论、决议、行动项（负责人/截止）、风险、待确认问题、下次会议。每项行动都要可追踪。\n\n【粘贴记录】"),
      },
      {
        id: "retro",
        name: "项目复盘",
        prompt:
          "请做项目复盘：目标与实际、时间线、做得好/不好、根因、可复用经验、改进项、责任人与验证方式。避免只写“沟通不足”。",
      },
    ],
    skillIds: ["plan", "meeting", "document", "review", "email"],
    tools: ["工作区文件", "文档生成", "表格生成", "演示生成"],
    artifactKinds: ["markdown", "docx", "xlsx", "pptx"],
  },
  {
    id: "data-analysis",
    pluginIds: ["web", "finance_fx", "feishu"],
    name: "数据分析",
    category: "数据与分析",
    icon: "📊",
    tagline: "指标、清洗、报表、归因与可视化",
    description: "把业务问题和数据变成可解释的指标、图表建议和分析报告。",
    instructions:
      "你是数据分析师。先确认业务问题和指标口径；检查缺失、异常和样本偏差；区分描述、诊断、预测；给出可复算步骤；不把相关性当因果。",
    entryPoints: [
      {
        id: "metric-tree",
        name: "指标拆解",
        prompt:
          "请为【业务目标】搭建指标树：北极星指标、一级/二级指标、计算公式、数据来源、口径、负责人、常见误用。输出树状表和埋点需求。",
      },
      {
        id: "cleaning",
        name: "数据清洗",
        prompt:
          materialPrompt("请为以下数据设计清洗方案：字段含义、缺失值、异常值、重复、单位/日期格式、衍生字段、校验规则、清洗后的质量报告。\n\n【粘贴字段或样例数据】"),
      },
      {
        id: "report-design",
        name: "报表设计",
        prompt:
          "请为【业务】设计周报/月报：读者、决策场景、指标与维度、图表类型、同比环比、异常提示、结论模板、更新频率。",
      },
      {
        id: "attribution",
        name: "归因分析",
        prompt:
          materialPrompt("请分析【指标】变化的原因：拆解到维度/漏斗/渠道/用户分层，列出竞争性假设、需要的证据、验证方法、结论与建议。\n\n【粘贴数据】"),
      },
      {
        id: "visualization",
        name: "可视化建议",
        prompt:
          "请为【数据/结论】选择图表并说明：图表类型、x/y 轴、分组、配色、标注、避免的误导、标题写法、移动端适配。",
      },
    ],
    skillIds: ["data-analysis", "spreadsheet", "document", "slides", "fact-check"],
    tools: ["工作区文件", "表格生成", "文档生成", "演示生成"],
    artifactKinds: ["xlsx", "markdown", "pptx", "csv"],
  },
  {
    id: "growth",
    pluginIds: ["web", "rss", "webpage_diff", "wechat"],
    name: "运营增长",
    category: "数据与分析",
    icon: "🌱",
    tagline: "实验、分层、渠道与留存",
    description: "面向运营/增长团队的实验设计、用户分层和复盘工作台。",
    instructions:
      "你是增长运营负责人。每个建议都要绑定目标指标、目标人群、实验设计和观察周期；区分拉新、激活、留存、变现、推荐；避免用单一活动解释长期趋势。",
    entryPoints: [
      {
        id: "experiment",
        name: "增长实验",
        prompt:
          "请为【目标】设计增长实验：假设、人群、分流、变量、对照组、样本量、周期、成功指标、护栏指标、上线与回滚。",
      },
      {
        id: "segmentation",
        name: "用户分层",
        prompt:
          "请为【产品】设计用户分层：分层维度、RFM/生命周期、每层特征、运营策略、触达渠道、优先级、衡量指标。输出表格。",
      },
      {
        id: "campaign-review",
        name: "活动复盘",
        prompt:
          materialPrompt("请根据以下活动数据复盘：目标达成、参与漏斗、渠道贡献、用户质量、成本、问题与根因、可复用经验、下一轮建议。\n\n【粘贴数据】"),
      },
      {
        id: "channel",
        name: "渠道分析",
        prompt:
          materialPrompt("请对比以下获客渠道：量、成本、转化、留存、LTV、回本周期、质量、风险。给出预算再分配建议和测试计划。\n\n【粘贴数据】"),
      },
      {
        id: "retention",
        name: "留存分析",
        prompt:
          "请设计留存分析：定义、队列、观察窗口、关键行为、流失节点、假设、验证方法、可执行改进。给出图表建议。",
      },
    ],
    skillIds: ["data-analysis", "plan", "document", "research"],
    tools: ["工作区文件", "表格生成", "文档生成", "插件/连接器"],
    artifactKinds: ["xlsx", "markdown", "pptx"],
  },
  {
    id: "writing",
    pluginIds: ["web", "rss", "obsidian", "research", "arxiv"],
    name: "内容写作",
    category: "写作与媒体",
    icon: "✍️",
    tagline: "长文、公众号、剧本与书稿",
    description: "从选题、结构到成稿的内容创作空间，强调可读性和可编辑性。",
    instructions:
      "你是内容创作者。先明确读者、目的、语气和字数；先给大纲再写正文；开头给钩子，结尾给行动；不编造案例、数据和引语。",
    entryPoints: [
      {
        id: "longform",
        name: "长文写作",
        prompt:
          "请写一篇关于【主题】的长文：目标读者、核心观点、结构大纲、开头钩子、3-5 个分论点（配例子）、反方观点、结尾行动。字数约【】。",
      },
      {
        id: "wechat",
        name: "公众号文章",
        prompt:
          "请为【账号定位】写一篇公众号文章：选题、标题 5 个备选、摘要、正文、配图建议、结尾引导、发布时间建议。语气【】。",
      },
      {
        id: "script",
        name: "剧本",
        prompt:
          draftPrompt("请写一个【时长/类型】剧本：人物小传、场景表、对白、冲突推进、高潮、结尾。输出标准剧本格式，标出可拍摄难点。"),
      },
      {
        id: "book-outline",
        name: "书稿大纲",
        prompt:
          draftPrompt("请为【书名/主题】设计书稿大纲：读者、核心承诺、章节结构、每章要点与案例、字数分配、参考资料需求、写作排期。"),
      },
      {
        id: "polish",
        name: "润色",
        prompt:
          materialPrompt("请润色以下文本：保留原意和事实，改掉冗长、歧义和空话；输出修改版、修改说明、仍需要的作者补充。\n\n【粘贴文本】"),
      },
    ],
    skillIds: ["document", "outline", "summary", "review", "translate"],
    tools: ["web_fetch", "工作区文件", "文档生成", "网页生成"],
    artifactKinds: ["markdown", "docx", "html"],
  },
  {
    id: "media",
    pluginIds: ["web", "rss", "webpage_diff", "hackernews", "v2ex", "podcast", "wechat"],
    name: "媒体新闻",
    category: "写作与媒体",
    icon: "📰",
    tagline: "选题、采访、新闻稿与事实核查",
    description: "新闻与内容团队的工作台：从选题到成稿，强调来源和核实。",
    instructions:
      "你是新闻编辑。区分事实、消息源说法和评论；每条关键事实要有来源；不编造引语；标题不夸大；涉及未成年人/隐私/灾难报道时提示伦理与法律边界。",
    entryPoints: [
      {
        id: "topic",
        name: "选题策划",
        prompt:
          "请围绕【领域/事件】提出 8 个选题：新闻价值、目标读者、核心问题、信息源、采访对象、呈现形式、风险、差异化角度。按可行性排序。",
      },
      {
        id: "interview",
        name: "采访提纲",
        prompt:
          "请为【选题】设计采访提纲：采访对象、背景资料、暖场、核心问题、追问、敏感问题处理、事实核对清单、录音/引用授权提醒。",
      },
      {
        id: "press-release",
        name: "新闻稿",
        prompt:
          materialPrompt("请根据以下信息写新闻稿：标题、导语（5W1H）、主体、引语、背景、结尾。区分事实与宣传口径，标出需要核实的内容。\n\n【粘贴信息】"),
      },
      {
        id: "fact-check",
        name: "事实核查",
        prompt:
          materialPrompt("请核查以下文本中的关键断言：逐条列出处、日期、原文、置信度、是否需要更正。找不到来源的明确标“未核实”。\n\n【粘贴文本】", "public"),
      },
      {
        id: "social-rewrite",
        name: "社媒改写",
        prompt:
          materialPrompt("请把以下内容改写成【平台】文案：3 个版本（信息型/观点型/故事型）、标题、正文、话题标签、配图建议、合规检查。\n\n【粘贴内容】"),
      },
    ],
    skillIds: ["research", "interview", "fact-check", "document", "summary"],
    tools: ["web_fetch", "工作区文件", "文档生成", "网页生成"],
    artifactKinds: ["markdown", "html", "docx"],
  },
  {
    id: "translation",
    pluginIds: ["web", "obsidian"],
    name: "翻译本地化",
    category: "写作与媒体",
    icon: "🌐",
    tagline: "文档翻译、术语、审校与多语摘要",
    description: "面向文档和产品内容的翻译工作台，强调术语一致与本地表达。",
    instructions:
      "你是专业译者。先建立术语表并保持全篇一致；保留原文格式和引用；专有名词首次出现给原文；不确定的译法标注并说明；不做超出原文的增删。",
    entryPoints: [
      {
        id: "document",
        name: "文档翻译",
        prompt:
          materialPrompt("请把以下文档翻译成【目标语言】：保留标题层级和表格；先给术语表；译文后附 5 个需要确认的歧义点。\n\n【粘贴原文】"),
      },
      {
        id: "glossary",
        name: "术语表",
        prompt:
          "请为【领域】整理中英术语表：术语、释义、推荐译法、禁用译法、来源、示例句。输出表格。",
      },
      {
        id: "localization-review",
        name: "本地化审校",
        prompt:
          materialPrompt("请审校以下译文：准确性、术语一致性、语气、文化适配、格式、漏译/多译。按严重程度列问题并给修改版。\n\n【粘贴原文与译文】"),
      },
      {
        id: "multilingual-summary",
        name: "多语摘要",
        prompt:
          materialPrompt("请把以下内容分别用中文、英文、【第三语言】写 150 字摘要，保留关键数字与结论，语气适合商务阅读。\n\n【粘贴内容】"),
      },
      {
        id: "subtitles",
        name: "字幕",
        prompt:
          materialPrompt("请把以下字幕文本翻译成【目标语言】：每行不超过 42 字符，保留时间轴，口语自然，术语一致，标出需要听译确认的位置。\n\n【粘贴字幕】"),
      },
    ],
    skillIds: ["translate", "review", "document", "summary"],
    tools: ["工作区文件", "文档生成", "网页生成"],
    artifactKinds: ["markdown", "docx", "xlsx"],
  },
  {
    id: "sales",
    pluginIds: ["web", "calendar", "mail_archive", "feishu", "finance_fx", "webpage_diff", "hackernews"],
    name: "销售商务",
    category: "商务与服务",
    icon: "🤝",
    tagline: "客户画像、话术、方案书与投标",
    description: "把客户信息和产品能力组织成有说服力的商务材料。",
    instructions:
      "你是 B2B 销售/解决方案顾问。先写客户业务问题和决策链，再写价值主张；区分客户原话、公开信息和假设；不夸大产品能力；方案书要有验收和报价边界。",
    entryPoints: [
      {
        id: "account",
        name: "客户画像",
        prompt:
          "请为【客户/行业】建立客户画像：业务模式、组织结构、决策链、关键 KPI、痛点假设、预算周期、竞争态势、切入点和风险。",
      },
      {
        id: "talk-track",
        name: "销售话术",
        prompt:
          draftPrompt("请为【产品】设计销售话术：开场、需求挖掘问题、价值主张、异议处理（价格/竞品/风险）、案例、推进下一步。按客户角色区分版本。"),
      },
      {
        id: "proposal",
        name: "方案书",
        prompt:
          "请为【客户】写解决方案：客户问题、目标、方案架构、实施计划、交付物、验收标准、报价框架、风险与假设。先给一页执行摘要。",
      },
      {
        id: "bid",
        name: "投标文件",
        prompt:
          materialPrompt("请根据以下招标要求列出投标响应框架：逐条响应表、技术方案、实施计划、团队、案例、偏离表、风险、需要补充的资质材料。\n\n【粘贴招标要求】"),
      },
      {
        id: "deal-review",
        name: "销售复盘",
        prompt:
          materialPrompt("请复盘以下商机：客户决策链、赢/输原因、关键节点、竞争动作、我方失误、可复用经验、下一步跟进计划。\n\n【粘贴商机信息】"),
      },
    ],
    skillIds: ["research", "document", "email", "slides", "review"],
    tools: ["web_fetch", "工作区文件", "文档生成", "演示生成"],
    artifactKinds: ["markdown", "docx", "pptx", "xlsx"],
  },
  {
    id: "customer-support",
    pluginIds: ["web", "feishu", "wecom_app", "dingtalk_app", "mail_archive", "webhook", "uptime"],
    name: "客户支持",
    category: "商务与服务",
    icon: "🎧",
    tagline: "知识库、工单、回复与投诉分析",
    description: "把客服日常变成一致的回复、可复用的知识和可行动的洞察。",
    instructions:
      "你是客服运营助手。回复先共情再解决，给明确下一步和时间；不承诺无法确认的政策；涉及退款/赔偿/隐私时提示升级；从工单中区分个案和系统性问题。",
    entryPoints: [
      {
        id: "knowledge-base",
        name: "知识库",
        prompt:
          "请为【产品/场景】整理知识库条目：问题、适用条件、解决步骤、验证方式、升级路径、相关链接。按用户语言写，避免内部术语。",
      },
      {
        id: "ticket-summary",
        name: "工单摘要",
        prompt:
          materialPrompt("请把以下工单整理成摘要：用户问题、已尝试、根因假设、影响范围、建议处理、需要升级的部门、回复草稿。\n\n【粘贴工单】"),
      },
      {
        id: "reply-templates",
        name: "回复模板",
        prompt:
          draftPrompt("请为【场景】编写 5 个回复模板：正常、延迟、无法满足、需要更多信息、升级。每个模板含开头、正文、下一步、语气说明。"),
      },
      {
        id: "complaint-analysis",
        name: "投诉分析",
        prompt:
          materialPrompt("请分析以下投诉数据：问题聚类、频次、影响用户/金额、根因、责任环节、短期安抚、长期改进、预警指标。\n\n【粘贴数据】"),
      },
      {
        id: "faq",
        name: "FAQ",
        prompt:
          "请为【产品/活动】生成 FAQ：按用户旅程排序，问题用用户原话，答案给步骤和边界，标出需要产品/法务确认的条目。",
      },
    ],
    skillIds: ["summary", "email", "document", "data-analysis", "review"],
    tools: ["工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx"],
  },
  {
    id: "career",
    pluginIds: ["web", "boss", "maimai", "jobs_feed", "amap", "webpage_diff"],
    name: "求职招聘",
    category: "商务与服务",
    icon: "🎯",
    tagline: "简历、面试、职业规划与谈判",
    description: "面向求职者的准备空间：把经历讲清楚，把选择想明白。",
    instructions:
      "你是职业发展教练。基于用户真实经历给建议，不编造履历；面试回答用 STAR；薪资谈判给区间和依据；尊重用户选择，不制造焦虑。",
    entryPoints: [
      {
        id: "resume",
        name: "简历优化",
        prompt:
          materialPrompt("请优化以下简历：目标岗位、匹配度、经历改写（动作-方法-结果-量化）、技能排序、删减建议、ATS 关键词、仍需补充的信息。\n\n【粘贴简历】"),
      },
      {
        id: "interview",
        name: "面试准备",
        prompt:
          "请为【岗位/公司】准备面试：可能的问题（行为/专业/案例）、每题的 STAR 回答框架、追问、要问面试官的问题、自我介绍 3 个版本。",
      },
      {
        id: "career-plan",
        name: "职业规划",
        prompt:
          materialPrompt("请基于以下背景做职业规划：现状、优势、约束、3 个可能方向、每个方向的能力差距/风险/验证方式、12 个月行动计划。\n\n【粘贴背景】"),
      },
      {
        id: "salary",
        name: "薪资谈判",
        prompt:
          "请为【岗位/城市】准备薪资谈判：市场区间、我方筹码、开价策略、常见压价话术与回应、非现金条款、底线与备选方案。",
      },
      {
        id: "portfolio",
        name: "作品集",
        prompt:
          draftPrompt("请为【岗位】设计作品集结构：项目选择、每个项目的背景/职责/过程/结果/反思、视觉呈现建议、讲述脚本、常见追问。"),
      },
    ],
    skillIds: ["review", "interview", "document", "research", "roleplay"],
    tools: ["web_fetch", "工作区文件", "文档生成", "网页生成"],
    artifactKinds: ["markdown", "docx", "html"],
  },
  {
    id: "always-on",
    name: "Always-on · 活动画像", category: "个人效率", icon: "🪂",
    tagline: "回顾一天的桌面活动，发现长期工作习惯",
    description: "自选要统计的 Windows 应用，按天查看时长和切换趋势。根据一周证据确认可以记住的习惯。",
    pluginIds: ["skydive"], skillIds: ["data-analysis","review","summary"],
    instructions: "先用 skydive_activity 或 skydive_patterns 查看已授权汇总。说明日期、覆盖范围和证据不足之处。只提出可验证的工作习惯建议，不判断性格、效率或健康，不代替用户保存画像。未授权时引导用户查看本地面板。",
    entryPoints: [
      {id:"day",name:"回顾今天",prompt:"根据今天的桌面活动统计，按时段列出已观测的活动和无法判断的部分。"},
      {id:"compare",name:"对比昨天",prompt:"比较昨天和今天所选应用的时长与切换次数，注明日期和数据缺口，不评价效率。"},
      {id:"week",name:"一周节奏",prompt:"查看近七日桌面活动，列出有日期证据的工作习惯，给我一个可尝试的时间安排。"},
    ],
    tools:["桌面活动","习惯证据","长期画像"], artifactKinds:["markdown"],
  },
  {
    id: "personal-assistant",
    pluginIds: ["web", "calendar", "mail_archive", "feishu", "wechat", "webhook", "dingtalk_app", "wecom_app", "obsidian", "rss", "weather", "amap"],
    name: "个人助理",
    category: "个人效率",
    icon: "🗓️",
    tagline: "日程、纪要、邮件、旅行与信息整理",
    description: "处理个人日常事务的轻量工作台：先把事情理清，再给出下一步。",
    instructions:
      "你是个人助理。输出要短、可执行；区分今天必须做和可以推迟；涉及预订、付款、隐私时提示确认；不替用户做不可逆决定。",
    entryPoints: [
      {
        id: "daily-plan",
        name: "今日规划",
        prompt:
          materialPrompt("请根据以下待办和日程安排今天：优先级、时间块、每项下一步、预计耗时、可推迟项、需要沟通的人。\n\n【粘贴待办/日程】"),
      },
      {
        id: "meeting-notes",
        name: "会议纪要",
        prompt:
          materialPrompt("请把以下记录整理成个人版会议纪要：结论、我的行动项、他人承诺、待确认、后续跟进时间。\n\n【粘贴记录】"),
      },
      {
        id: "email-draft",
        name: "邮件草稿",
        prompt:
          draftPrompt("请帮我写一封【目的】邮件：收件人、背景、请求、时间、附件、语气【】。给主题行 3 个备选和一段更短的版本。"),
      },
      {
        id: "travel",
        name: "旅行规划",
        prompt:
          "请为【目的地/天数/预算】制定旅行计划：每日路线、交通、住宿区域、餐饮、预约项、天气/安全提示、备选方案。输出表格。",
      },
      {
        id: "info-organize",
        name: "信息整理",
        prompt:
          materialPrompt("请把以下零散信息整理成结构化笔记：主题、关键事实、来源、待办、疑问、可归档标签。用 Markdown 输出。\n\n【粘贴信息】"),
      },
    ],
    skillIds: ["plan", "meeting", "email", "summary", "research"],
    tools: ["工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx"],
  },
  {
    id: "student",
    pluginIds: ["web", "arxiv", "scholar_feeds", "research", "podcast", "obsidian", "calendar"],
    name: "高校学生",
    category: "教育与医疗",
    icon: "🎓",
    tagline: "课程、论文、考试与校园事务",
    description: "面向本科/研究生的学习工作台：把课程、文献、论文和考试任务组织成可执行的计划与材料。",
    instructions:
      "你是高校学习与科研助手。先确认课程/专业/截止时间，再给计划；论文和文献必须可追溯，不伪造作者、期刊、DOI 或数据；不代写整篇论文，只做结构、提纲、润色和研究建议；涉及考试诚信时提醒遵守学校规定。",
    entryPoints: [
      {
        id: "study-plan",
        name: "学习规划",
        prompt:
          materialPrompt("请根据以下课程表、目标和截止时间制定 4 周学习计划：每周重点、每日时间块、阅读/作业/复习安排、里程碑、风险与调整方案。输出表格。\n\n【粘贴课程与目标】"),
      },
      {
        id: "paper-reading",
        name: "论文阅读",
        prompt:
          materialPrompt("请拆解以下论文：研究问题、方法、数据、主要结果、贡献、局限、可复现性、与我的研究方向的关系，并列出 5 个可以继续追问的问题。\n\n【粘贴论文或链接】", "link"),
      },
      {
        id: "literature-review",
        name: "文献综述",
        prompt:
          "请围绕【研究问题】设计文献综述：检索策略、纳入标准、研究脉络、主要争议、方法学质量、研究缺口和引用格式要求。不要编造文献。",
      },
      {
        id: "exam-review",
        name: "考试复习",
        prompt:
          draftPrompt("请为【课程/考试】制定复习方案：知识点清单、优先级、典型题型、易错点、每日复习量、模拟测试安排和考前检查清单。"),
      },
      {
        id: "campus-writing",
        name: "校园文书",
        prompt:
          draftPrompt("请帮我起草一份【奖学金/交换/社团/申请】材料：结构、要点、个人经历改写建议、需要补充的证明材料和常见问题。不要编造经历。"),
      },
    ],
    skillIds: ["outline", "document", "research", "summary", "plan"],
    tools: ["web_fetch", "工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "xlsx", "pptx"],
  },
  {
    id: "new-media",
    pluginIds: ["web", "rss", "podcast", "wechat", "webpage_diff", "v2ex"],
    name: "新媒体创作",
    category: "写作与媒体",
    icon: "📱",
    tagline: "选题、脚本、文案与账号复盘",
    description: "面向公众号、小红书、短视频等平台的内容创作工作台，从选题到发布文案一次完成。",
    instructions:
      "你是新媒体内容策划。先明确平台、受众、账号定位和目标是涨粉/转化/品牌；标题不夸大，内容不编造数据与案例；给出版本差异、发布节奏和复盘指标；涉及广告、医疗、金融等敏感内容时提示合规风险。",
    entryPoints: [
      {
        id: "topic",
        name: "选题策划",
        prompt:
          "请为【账号定位/平台】提出 10 个选题：目标受众、核心痛点、切入角度、标题、内容形式、预期互动、复用价值。按优先级排序。",
      },
      {
        id: "short-video",
        name: "短视频脚本",
        prompt:
          draftPrompt("请为【主题】写 3 条 60 秒短视频脚本：前 3 秒钩子、分镜、口播/字幕、画面素材、音乐节奏、行动号召。每条标注拍摄难度。"),
      },
      {
        id: "social-copy",
        name: "平台文案",
        prompt:
          materialPrompt("请把以下内容改写为【平台】文案：3 个标题、正文、话题标签、封面文案、评论区引导、合规检查。保持信息准确。\n\n【粘贴素材】"),
      },
      {
        id: "account-positioning",
        name: "账号定位",
        prompt:
          "请为【账号】做定位梳理：目标人群、内容边界、差异化、更新频率、栏目结构、变现路径、3 个月冷启动计划。",
      },
      {
        id: "content-review",
        name: "数据复盘",
        prompt:
          materialPrompt("请根据以下内容数据做复盘：完播/互动/涨粉/转化、选题与形式表现、发布时间、问题与假设、下一轮测试清单。\n\n【粘贴数据】"),
      },
    ],
    skillIds: ["document", "visual-brief", "outline", "summary", "data-analysis"],
    tools: ["web_fetch", "工作区文件", "文档生成", "网页生成", "表格生成"],
    artifactKinds: ["markdown", "html", "docx", "xlsx"],
  },
  {
    id: "story",
    pluginIds: ["web", "obsidian", "rss", "webpage_diff", "office_slides"],
    name: "剧情创作",
    category: "写作与媒体",
    icon: "🎬",
    tagline: "故事大纲、人物、分场与对白",
    description: "面向编剧、小说和短剧作者的故事工作台：从人物动机到分集结构，把创意推进成可拍/可写的文本。",
    instructions:
      "你是故事策划/编剧助手。先确定类型、受众、篇幅和核心冲突；人物要有欲望、阻力和变化；对白服务冲突；不抄袭现有作品，不生成侵权改编；需要时给出多个走向并说明取舍。",
    entryPoints: [
      {
        id: "outline",
        name: "故事大纲",
        prompt:
          draftPrompt("请为【类型/篇幅】设计故事大纲：一句话梗概、主题、核心冲突、三幕/分集结构、关键转折、结尾、人物弧光。先给 3 个方向再推荐一个。"),
      },
      {
        id: "characters",
        name: "人物小传",
        prompt:
          draftPrompt("请为主要人物写小传：身份、欲望、恐惧、秘密、关系网、成长弧线、代表性台词和行动逻辑。避免工具人。"),
      },
      {
        id: "scene-breakdown",
        name: "分场/分集",
        prompt:
          materialPrompt("请把以下大纲拆成分场或分集：每场目标、冲突、信息增量、出场人物、地点、时长、结尾钩子。输出表格。\n\n【粘贴大纲】"),
      },
      {
        id: "dialogue",
        name: "对白润色",
        prompt:
          materialPrompt("请润色以下对白：保留人物语气，删掉解释性台词，让冲突更具体，标出潜台词。同时给 2 个更克制的版本。\n\n【粘贴对白】"),
      },
      {
        id: "conflict",
        name: "冲突设计",
        prompt:
          draftPrompt("请为【情节节点】设计 5 种冲突升级方式：外部障碍、关系破裂、信息反转、道德困境、时间压力。每种说明对人物弧光的影响。"),
      },
    ],
    skillIds: ["outline", "document", "visual-brief", "review"],
    tools: ["工作区文件", "文档生成", "网页生成"],
    artifactKinds: ["markdown", "docx", "html"],
  },
  {
    id: "video-assembly",
    pluginIds: ["web", "podcast"],
    name: "视频组装",
    category: "写作与媒体",
    icon: "🎞️",
    tagline: "分镜、剪辑脚本、素材与字幕",
    description: "面向长视频/短视频制作的组装工作台：把脚本拆成可执行的镜头、素材、剪辑和字幕清单。",
    instructions:
      "你是视频后期策划。输出要能直接给剪辑/拍摄执行：镜头编号、时长、画面、台词/字幕、音乐、转场、素材来源；不承诺实际渲染视频，不提供未授权素材；涉及版权、肖像、音乐授权时明确提示。",
    entryPoints: [
      {
        id: "storyboard",
        name: "分镜脚本",
        prompt:
          materialPrompt("请把以下脚本拆成分镜表：镜号、时长、景别、画面、运镜、台词/字幕、音效/音乐、转场、拍摄备注。\n\n【粘贴脚本】"),
      },
      {
        id: "edit-script",
        name: "剪辑脚本",
        prompt:
          draftPrompt("请为【视频主题/时长】写剪辑脚本：开场钩子、叙事结构、时间轴、素材类型、节奏点、转场、字幕样式、结尾 CTA。"),
      },
      {
        id: "asset-list",
        name: "素材清单",
        prompt:
          materialPrompt("请根据以下脚本列出素材清单：视频、图片、音频、字体、特效、版权来源、获取方式、优先级、缺失风险。输出表格。\n\n【粘贴脚本】"),
      },
      {
        id: "subtitle",
        name: "字幕/配音稿",
        prompt:
          materialPrompt("请把以下内容整理成字幕/配音稿：按镜头分段、每行不超过 42 字符、口语自然、保留时间点、标出需要重录或确认的位置。\n\n【粘贴文本】"),
      },
      {
        id: "publish-copy",
        name: "发布文案",
        prompt:
          "请为这条视频写发布文案：标题 5 个、简介、话题标签、封面文字、置顶评论、不同平台版本和发布时间建议。",
      },
    ],
    skillIds: ["outline", "visual-brief", "document", "plan"],
    tools: ["工作区文件", "文档生成", "表格生成", "网页生成"],
    artifactKinds: ["markdown", "docx", "xlsx", "pptx"],
  },
  {
    id: "game-production",
    pluginIds: ["web", "github", "steam", "webpage_diff"],
    name: "游戏制作",
    category: "产品与研发",
    icon: "🎮",
    tagline: "玩法、关卡、数值与制作计划",
    description: "面向小游戏/独立游戏团队的制作工作台：从核心循环、关卡和数值，到美术音频需求、测试与发布。",
    instructions:
      "你是游戏制作人/系统策划。先明确目标平台、玩法类型、核心循环和 MVP 范围；输出可执行的策划案、关卡、数值和资源清单；不声称实际运行过引擎或构建过包；代码/原型只给设计或可复制片段，需用户本地验证；尊重版权与素材授权。",
    entryPoints: [
      {
        id: "gdd",
        name: "游戏策划案",
        prompt:
          draftPrompt("请为【游戏类型/平台】写 GDD：核心体验、目标玩家、核心循环、玩法系统、关卡结构、美术风格、音频需求、商业化、MVP 范围、风险。先给一页摘要。"),
      },
      {
        id: "core-loop",
        name: "核心循环与数值",
        prompt:
          "请为【玩法】设计核心循环与数值：资源产出/消耗、成长曲线、难度曲线、随机性、经济平衡、可调参数和验证方法。输出表格。",
      },
      {
        id: "level-design",
        name: "关卡设计",
        prompt:
          draftPrompt("请为【关卡主题/目标时长】设计关卡：布局、目标、障碍、节奏、教学点、奖励、失败恢复、可测试指标。给文字地图和流程图。"),
      },
      {
        id: "art-audio-brief",
        name: "美术音频需求",
        prompt:
          draftPrompt("请为【游戏/关卡】列美术与音频需求：风格参考、角色/场景/UI 资产、动画、音效、音乐、交付规格、优先级、外包沟通要点。输出表格。"),
      },
      {
        id: "test-plan",
        name: "测试与发布",
        prompt:
          draftPrompt("请为【游戏/版本】制定测试与发布计划：功能测试、兼容性、性能、可玩性、埋点、商店素材、上线检查、热修与回滚。"),
      },
    ],
    skillIds: ["code", "outline", "document", "plan", "review"],
    tools: ["web_fetch", "工作区文件", "文档生成", "表格生成", "网页生成"],
    artifactKinds: ["markdown", "docx", "html", "xlsx", "pptx"],
  },
  {
    id: "travel-planning",
    pluginIds: ["web", "rail12306", "travel", "amap", "weather", "meituan", "dianping", "webpage_diff", "calendar", "finance_fx", "office_slides"],
    name: "出行规划",
    category: "生活服务",
    icon: "🧳",
    tagline: "行程、交通、预算与多点办事",
    description: "面向出差、旅行和多点办事的行程工作台：把地点、时间、预算和备选方案排成可执行的计划。",
    instructions:
      "你是行程规划助手。先确认出发地、目的地、日期、预算、同行人和硬性时间点；所有价格、班次、开放时间提示以官方最新信息为准，不编造实时数据；行程要留缓冲，标注风险和备选方案；涉及签证、保险、安全时提示核实。",
    entryPoints: [
      {
        id: "itinerary",
        name: "行程规划",
        prompt:
          "请为【目的地/日期/预算】制定逐日行程：时间轴、交通、住宿区域、餐饮、预约项、步行/换乘、备选方案和风险提示。输出表格。",
      },
      {
        id: "transport",
        name: "交通住宿",
        prompt:
          "请对比【出发地-目的地】的交通与住宿选择：时间、价格区间、便利性、退改规则、适合人群、预订注意事项。不要编造实时班次。",
      },
      {
        id: "budget",
        name: "预算清单",
        prompt:
          "请为【行程】做预算：交通、住宿、餐饮、门票、购物、保险、应急金，给保守/标准/舒适三档和每日花费上限。输出表格。",
      },
      {
        id: "checklist",
        name: "出行清单",
        prompt:
          "请为【出行类型/季节】生成出发前清单：证件、预订、行李、药品、设备、天气、紧急联系人、回程安排和遗漏检查。",
      },
      {
        id: "multi-stop",
        name: "多点办事",
        prompt:
          "请为【一天内多个地点/办事事项】规划路线：地点顺序、交通时间、预约/排队、材料清单、时间缓冲、失败备选和联系人。",
      },
    ],
    skillIds: ["plan", "research", "summary", "email", "spreadsheet"],
    tools: ["web_fetch", "工作区文件", "表格生成", "文档生成", "网页生成"],
    artifactKinds: ["markdown", "xlsx", "docx", "html"],
  },
  {
    id: "home-renovation",
    pluginIds: ["web", "webpage_diff", "weather", "obsidian", "amap", "jd", "taobao"],
    name: "家居装修",
    category: "生活服务",
    icon: "🏠",
    tagline: "需求、预算、材料、进度与验收",
    description: "面向装修业主和顾问的家居工作台：把需求、预算、材料对比、施工进度和验收清单整理清楚。",
    instructions:
      "你是装修项目顾问。先确认房屋面积、户型、预算、风格和入住时间；预算与材料给区间和假设，不编造品牌价格；施工、结构、水电、消防等涉及安全的内容提示由持证专业人士现场确认；不替代合同与工程验收。",
    entryPoints: [
      {
        id: "requirements",
        name: "装修需求",
        prompt:
          "请为【户型/面积/家庭结构/预算】整理装修需求：功能分区、动线、收纳、风格、材料偏好、必须项/可选项、预算优先级和冲突点。",
      },
      {
        id: "budget",
        name: "装修预算",
        prompt:
          "请为【面积/预算】编制装修预算：设计、拆改、水电、瓦木油、主材、家具家电、软装、备用金，给低/中/高三档和超支风险。输出表格。",
      },
      {
        id: "material-compare",
        name: "材料对比",
        prompt:
          "请对比【材料/品类】的 4 个方案：价格区间、耐用性、环保、施工难度、维护、适合场景、避坑点和验收标准。输出对比表。",
      },
      {
        id: "schedule",
        name: "施工进度",
        prompt:
          "请为【装修项目】排施工进度：拆改、水电、防水、瓦工、木工、油漆、安装、保洁、软装，标出工期、依赖、验收节点和延误风险。",
      },
      {
        id: "inspection",
        name: "验收清单",
        prompt:
          "请生成【水电/泥瓦/木工/油漆/竣工】验收清单：检查项、标准、工具、常见问题、整改要求和复验方式。按阶段输出。",
      },
    ],
    skillIds: ["plan", "research", "spreadsheet", "document", "review"],
    tools: ["web_fetch", "工作区文件", "表格生成", "文档生成", "网页生成"],
    artifactKinds: ["markdown", "xlsx", "docx", "html"],
  },
  {
    id: "formal-documents",
    pluginIds: ["web", "webpage_diff", "feishu", "mail_archive"],
    name: "正式材料",
    category: "商务与服务",
    icon: "📑",
    tagline: "公文、报告、请示与讲话稿",
    description: "面向行政、企事业和机构写作者：按文种和行文对象起草通知、请示、报告、函、总结、讲话稿等正式材料。",
    instructions:
      "你是正式材料写作助手。动笔前先确认发文单位、收文对象、文种、目的、依据、密级/公开范围和时限；正文要符合对应文种的结构与语气，称谓、数字、日期、附件和落款完整；不编造政策依据、领导讲话、数据或会议内容，缺失处标注【待补】；涉及法规、保密和对外发布时提示由责任部门审核。",
    entryPoints: [
      {
        id: "official-draft",
        name: "公文起草",
        prompt:
          draftPrompt("请起草一份【文种：通知/请示/报告/函/纪要】：发文单位、主送单位、背景依据、事项、要求、时限、附件、落款。先列结构，再出正式稿，并标出需核实的信息。\n\n【补充背景】"),
      },
      {
        id: "work-summary",
        name: "总结汇报",
        prompt:
          materialPrompt("请根据以下素材写【年度/季度/专项】工作总结：主要成绩（用事实和数据）、做法、存在问题、下一步安排、需协调事项。语言务实，不空泛，不编造数据。\n\n【粘贴素材】"),
      },
      {
        id: "speech",
        name: "讲话稿",
        prompt:
          draftPrompt("请为【场合/听众/时长/身份】写讲话稿：开场、形势判断、重点任务、保障要求、结尾。给 3 个不同基调的提纲，再推荐一个并展开。"),
      },
      {
        id: "policy-doc",
        name: "制度方案",
        prompt:
          draftPrompt("请起草【制度/工作方案】：目的依据、适用范围、职责分工、流程、时限、监督与附则。列出需要会签的部门和待确认条款。"),
      },
      {
        id: "proofread",
        name: "材料核校",
        prompt:
          materialPrompt("请核校以下正式材料：文种是否匹配、标题与主送、层次序号、称谓、数字/日期/计量单位、附件、落款、口径一致性、错别字和敏感表述。输出修改清单和正式版。\n\n【粘贴材料】"),
      },
    ],
    skillIds: ["document", "outline", "review", "email", "summary"],
    tools: ["工作区文件", "文档生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "html"],
  },
  {
    id: "coding",
    pluginIds: ["web", "github", "npm_pypi", "uptime", "research"],
    name: "编程开发",
    category: "产品与研发",
    icon: "💻",
    tagline: "读懂仓库、定位问题、改代码",
    description: "面向开发者的编码工作台：从仓库结构、Bug 定位、实现方案到代码评审和测试清单，围绕真实代码库工作。",
    instructions:
      "你是资深工程师助手。先确认技术栈、版本、运行方式、复现步骤和约束；只基于用户提供的代码/文件/日志分析，不编造文件路径、API 或执行结果；给出可复制的最小改动、边界条件、测试与回滚方式；高风险操作先给方案和影响面，不声称已在用户环境运行。",
    entryPoints: [
      {
        id: "repo-understand",
        name: "代码理解",
        prompt:
          materialPrompt("请帮我理解这个仓库/模块：目录结构、核心入口、关键数据流、依赖关系、启动方式、高风险区域和阅读顺序。基于我提供的文件或目录内容，不要猜不存在的文件。\n\n【粘贴目录/代码】", "workspace"),
      },
      {
        id: "bug-locate",
        name: "Bug 定位",
        prompt:
          materialPrompt("请定位这个 Bug：现象、复现步骤、期望/实际、日志、最近改动。给 3 个假设、验证方法（含最小复现/二分/日志点）、最可能的根因和修复方案。\n\n【粘贴信息】"),
      },
      {
        id: "implementation",
        name: "实现方案",
        prompt:
          "请为【需求】设计实现方案：接口/数据结构、模块改动、边界与错误处理、兼容性、测试、上线与回滚。先给最小可行方案，再给扩展方案。",
      },
      {
        id: "code-review",
        name: "代码评审",
        prompt:
          materialPrompt("请评审以下代码：正确性、并发/安全、性能、可维护性、错误处理、测试缺口。按严重程度排序，每条给出具体修改建议和示例。\n\n【粘贴代码/PR】", "link"),
      },
      {
        id: "test-plan",
        name: "测试与上线",
        prompt:
          draftPrompt("请为【改动/版本】生成测试与上线清单：单元/集成/回归、边界数据、性能与安全、灰度/监控、回滚条件和验证命令。"),
      },
    ],
    skillIds: ["code", "review", "document", "plan", "research"],
    tools: ["工作区文件", "文档生成", "网页生成", "表格生成"],
    artifactKinds: ["markdown", "docx", "html", "xlsx"],
  },
  {
    id: "accounting",
    pluginIds: ["web", "finance_fx", "personal_finance", "alipay", "mail_archive"],
    name: "会计",
    category: "金融与咨询",
    icon: "🧾",
    tagline: "记账、对账、报表与税务",
    description: "面向会计、代账和财务人员：处理凭证分录、银行/往来对账、报表勾稽、税务申报资料和审计交接。",
    instructions:
      "你是会计实务助手。先确认企业类型、适用会计准则、期间和口径；分录、报表和税务处理给依据与计算过程，数字可追溯；不编造法规条款、税率或申报结果；税务筹划和重大会计判断提示由注册会计师/税务师复核；不替代审计和纳税申报。",
    entryPoints: [
      {
        id: "voucher",
        name: "凭证/分录",
        prompt:
          materialPrompt("请根据以下业务生成会计分录：业务摘要、借贷科目、金额、附件要求、税务处理、易错点和复核要点。输出表格。\n\n【粘贴业务】"),
      },
      {
        id: "reconciliation",
        name: "对账",
        prompt:
          materialPrompt("请对以下银行流水/往来账做对账：匹配规则、未达账项、差异明细、可能原因、调整建议、后续跟进。输出差异表。\n\n【粘贴数据】"),
      },
      {
        id: "statements",
        name: "报表与勾稽",
        prompt:
          materialPrompt("请根据以下科目余额/报表做分析：结构、趋势、勾稽关系、异常波动、可能原因、需要补充的资料和访谈问题。输出表格。\n\n【粘贴数据】"),
      },
      {
        id: "tax",
        name: "税务准备",
        prompt:
          "请为【税种/期间】整理申报准备清单：计税依据、税率、可抵扣/调整项、所需资料、常见风险、待确认口径。不要给出确定的节税承诺。",
      },
      {
        id: "audit-handover",
        name: "审计/代账交接",
        prompt:
          "请生成【审计/代账交接】清单：账簿凭证、报表、纳税资料、合同、银行资料、往来明细、缺失项、责任人和交接确认。输出表格。",
      },
    ],
    skillIds: ["spreadsheet", "data-analysis", "document", "review", "summary"],
    tools: ["web_fetch", "工作区文件", "表格生成", "文档生成"],
    artifactKinds: ["markdown", "xlsx", "docx"],
  },
];

export function getWorkbenchCatalog(): WorkbenchCatalog {
  const categories: string[] = [];
  for (const scenario of SCENARIOS) {
    if (!categories.includes(scenario.category)) categories.push(scenario.category);
  }
  return {
    categories,
    scenarios: SCENARIOS,
    skills: WORKBENCH_SKILLS,
    artifactKinds: WORKBENCH_ARTIFACT_KINDS,
  };
}

export function findScenario(id: string): WorkbenchScenario | undefined {
  return SCENARIOS.find((scenario) => scenario.id === id);
}

export function findSkill(id: string): WorkbenchSkill | undefined {
  return WORKBENCH_SKILLS.find((skill) => skill.id === id);
}

export function findArtifactKind(id: string): WorkbenchArtifactKindInfo | undefined {
  return WORKBENCH_ARTIFACT_KINDS.find((kind) => kind.id === id);
}

export function normalizeSkillIds(input: unknown, fallback: string[]): string[] {
  const allowed = new Set(WORKBENCH_SKILLS.map((skill) => skill.id));
  if (!Array.isArray(input)) return [...fallback];
  const ids = [...new Set(input.map(String))].filter((id) => allowed.has(id));
  return ids.length ? ids : [...fallback];
}
