/**
 * 文档模板库（Batch 4）：20 套模板 / 6 个分类。
 *
 * 模板只保存「初始 Markdown 内容 + 展示元数据」，新建文档时由现有
 * `POST /api/office/docs {markdown}` 解析成块（`markdownToBlocks`），
 * 因此不需要单独的模板表，也不会引入新的块类型。
 *
 * 这里的 `DOC_TEMPLATE_CATEGORIES` / `DOC_TEMPLATES` 同时被
 * `GET /api/office/docs/templates` 返回，并作为前端「新建文档」弹窗
 * 按分类分组的权威数据（前端 `templates.ts` 只镜像分类顺序与接口类型）。
 */

export interface DocTemplateCategory {
  /** 稳定 id（前端分组 / 排序用）。 */
  id: string;
  label: string;
  description: string;
}

export interface DocTemplateDef {
  id: string;
  name: string;
  description: string;
  icon: string;
  /** 新建文档的默认标题。 */
  title: string;
  /** 分类 id（必须是 DOC_TEMPLATE_CATEGORIES 之一）。 */
  category: string;
  /** Markdown 初始内容（标题/章节/表格/待办/引用等）。 */
  markdown: string;
}

export const DOC_TEMPLATE_CATEGORIES: readonly DocTemplateCategory[] = [
  { id: "business", label: "商务", description: "会议、周报、提案与目标管理" },
  { id: "project", label: "项目管理", description: "计划、复盘与风险跟踪" },
  { id: "product", label: "产品", description: "需求、竞品与发布说明" },
  { id: "writing", label: "写作", description: "读书、长文、演讲与新闻稿" },
  { id: "education", label: "教育", description: "教案、学习计划与培训手册" },
  { id: "personal", label: "个人", description: "每日计划、旅行与习惯养成" },
];

const BUSINESS_MEETING = `## 会议信息

- 时间：2026-01-01 10:00
- 地点 / 链接：
- 主持人：
- 参会人：

> 💡 会议目标：对齐本周进展与下一步决策。

## 议题

### 1. 上周回顾

### 2. 本周计划

### 3. 风险与阻塞

## 关键结论

| 结论 | 负责人 | 截止时间 |
| --- | --- | --- |
|  |  |  |
|  |  |  |

## 行动项

- [ ] 负责人 / 事项 / 截止时间
- [ ] 负责人 / 事项 / 截止时间

## 下次会议

- 时间：
- 议题：`;

const BUSINESS_WEEKLY = `本周期：2026 第 1 周 · 负责人：

## 本周完成

- 

## 进行中

- 

## 下周计划

- 

## 数据与亮点

| 指标 | 本周 | 上周 | 变化 |
| --- | --- | --- | --- |
|  |  |  |  |
|  |  |  |  |

## 风险与需要的支持

> 需要协调的资源 / 阻塞点写在这里，方便上级快速决策。

- [ ] 跟进风险一
- [ ] 跟进风险二`;

const BUSINESS_PROPOSAL = `## 提案摘要

用一段话说清：为谁、解决什么问题、预期收益。

## 背景与机会

- 现状：
- 痛点：
- 机会：

## 方案

### 方案一

### 方案二

## 成本与收益

| 项目 | 成本 | 收益 | 说明 |
| --- | --- | --- | --- |
|  |  |  |  |

## 时间计划

| 阶段 | 交付物 | 时间 |
| --- | --- | --- |
|  |  |  |

## 风险与对策

- [ ] 风险一：对策
- [ ] 风险二：对策

> 决策请求：请在 月 日 前确认是否推进。`;

const BUSINESS_OKR = `周期：2026 Q1 · 负责人：

## O1：让团队交付更快、更稳

### KR1（0.0 → 1.0）

- 从：  → 到：

### KR2

- 从：  → 到：

### KR3

- 从：  → 到：

## 关键举措

- [ ] 举措一
- [ ] 举措二
- [ ] 举措三

## 周度检查

| 周次 | KR1 | KR2 | KR3 | 备注 |
| --- | --- | --- | --- | --- |
| W1 |  |  |  |  |
| W2 |  |  |  |  |

## 复盘记录

> 月底复盘：哪些有效、哪些需要调整。`;

const PROJECT_PLAN = `## 项目目标

## 范围

- 包含：
- 不包含：

## 里程碑

| 里程碑 | 交付物 | 负责人 | 日期 |
| --- | --- | --- | --- |
| M1 |  |  |  |
| M2 |  |  |  |
| M3 |  |  |  |

## 团队与分工

- 产品：
- 设计：
- 研发：
- 测试：

## 风险与依赖

- [ ] 风险一：
- [ ] 依赖一：

> 变更记录：范围 / 时间调整请在此记录并通知相关方。`;

const PROJECT_RETRO = `周期：

## 做得好的

- 

## 需要改进的

- 

## 下次尝试

- [ ] 行动一
- [ ] 行动二

## 数据复盘

| 指标 | 目标 | 实际 | 说明 |
| --- | --- | --- | --- |
|  |  |  |  |

## 团队反馈

> 匿名 / 实名反馈都可以写在这里，复盘对事不对人。`;

const PROJECT_RISK = `## 风险总览

| 风险 | 等级 | 概率 | 影响 | 负责人 | 状态 |
| --- | --- | --- | --- | --- | --- |
|  | 高 / 中 / 低 |  |  |  |  |
|  |  |  |  |  |  |

## 风险详情

### 风险一

- 描述：
- 触发条件：
- 缓解措施：
- 兜底方案：

## 跟踪记录

- [ ] 每周更新风险状态
- [ ] 高等级风险同步给项目群

> 等级定义：高 = 影响上线或关键指标；中 = 影响体验但有绕过方案；低 = 可延后处理。`;

const PRODUCT_PRD = `## 背景与问题

当前用户 / 业务遇到的痛点是什么？为什么现在做？

## 目标

- 目标指标：
- 衡量方式：

## 用户故事

作为 <角色>，我希望 <能力>，以便 <价值>。

## 方案概述

## 功能清单

| 功能 | 优先级 | 说明 |
| --- | --- | --- |
|  | P0 / P1 / P2 |  |

## 验收标准

- [ ] 场景一：
- [ ] 场景二：

## 非目标

明确本期不做什么，避免范围蔓延。

## 风险

> 需求文档：说清楚「为谁解决什么问题」，再讨论方案。`;

const PRODUCT_COMPETITOR = `## 竞品概览

| 产品 | 定位 | 目标用户 | 价格 | 优势 |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |
|  |  |  |  |  |

## 功能对比

| 能力 | 我们 | 竞品 A | 竞品 B |
| --- | --- | --- | --- |
|  |  |  |  |

## 差距与机会

- 我们的优势：
- 我们的短板：
- 可以借鉴的设计：

## 结论

- [ ] 跟进项一
- [ ] 跟进项二

> 数据来源与调研时间写清楚，避免用过期信息做决策。`;

const PRODUCT_RELEASE = `## 版本信息

- 版本号：v1.0.0
- 发布日期：
- 负责人：

## 本次更新

### 新功能

- 

### 体验优化

- 

### 问题修复

- 

## 升级说明

- [ ] 需要迁移的数据：
- [ ] 需要通知的用户群体：

## 已知问题

| 问题 | 影响范围 | 计划修复版本 |
| --- | --- | --- |
|  |  |  |

> 发布前请完成回归测试与灰度验证。`;

const WRITING_READING = `书名 / 文章：

作者：

> 一句话推荐：

## 核心观点

- 

- 

## 金句摘录

> 

> 

## 我的思考

## 行动清单

- [ ] 读完后的第一个行动
- [ ] 可以分享给谁

## 延伸阅读

- `;

const WRITING_ARTICLE = `## 一句话主题

## 目标读者

- 读者是谁：
- 他们关心什么：

## 大纲

1. 开头：用一个场景 / 数据抓住注意力
2. 主体：三个论点，每个配一个例子
3. 结尾：行动建议

## 素材与引用

| 素材 | 来源 | 用在哪里 |
| --- | --- | --- |
|  |  |  |

## 待办

- [ ] 补充数据
- [ ] 找两位读者试读
- [ ] 配图与排版

> 写作提示：先写完再修改，第一稿允许不完美。`;

const WRITING_SPEECH = `## 演讲主题

## 受众与场合

- 听众：
- 时长：
- 场合：

## 结构

### 开场（30 秒）

### 核心观点（3 个）

1. 
2. 
3. 

### 结尾（行动号召）

## 关键数据

| 数据 | 含义 | 来源 |
| --- | --- | --- |
|  |  |  |

## 彩排清单

- [ ] 全文控制在 分钟内
- [ ] 准备备用故事
- [ ] 检查设备与翻页器

> 演讲提示：每 3–5 分钟设计一次互动或停顿。`;

const WRITING_PRESS = `## 标题

## 导语

时间 + 地点 + 主体 + 事件 + 意义，一段话讲清。

## 正文

### 背景

### 核心信息

### 行业意义

## 引语

> “……” —— 发言人，职位

## 媒体资源

- 新闻图片：
- 联系方式：

## 发布检查

- [ ] 事实核对（数字 / 人名 / 日期）
- [ ] 法务与品牌审核
- [ ] 准备 FAQ

> 新闻稿原则：标题有信息量，导语回答 5W1H。`;

const EDUCATION_LESSON = `## 课程信息

- 课程：
- 学段 / 年级：
- 课时：
- 授课教师：

## 教学目标

- 知识目标：
- 能力目标：
- 素养目标：

## 重点与难点

- 重点：
- 难点：

## 教学流程

| 环节 | 时间 | 教师活动 | 学生活动 |
| --- | --- | --- | --- |
| 导入 | 5 分钟 |  |  |
| 新授 | 20 分钟 |  |  |
| 练习 | 10 分钟 |  |  |
| 总结 | 5 分钟 |  |  |

## 作业与延伸

- [ ] 基础作业：
- [ ] 拓展任务：

> 课后反思：记录本节课的实际效果与改进点。`;

const EDUCATION_STUDY = `## 学习目标

- 

## 当前水平

## 学习资源

| 资源 | 类型 | 预计时长 | 进度 |
| --- | --- | --- | --- |
|  | 课程 / 书 / 练习 |  |  |

## 每周计划

- [ ] 第 1 周：
- [ ] 第 2 周：
- [ ] 第 3 周：
- [ ] 第 4 周：

## 复习与检验

- 每周自测：
- 阶段项目：

> 学习提示：用「教别人」的方式检验是否真正掌握。`;

const EDUCATION_TRAINING = `## 培训概览

- 培训主题：
- 目标学员：
- 时长：
- 形式：线上 / 线下

## 学习目标

培训结束后，学员能够：

1. 
2. 
3. 

## 课程大纲

| 模块 | 内容 | 时长 | 讲师 |
| --- | --- | --- | --- |
|  |  |  |  |

## 练习与考核

- [ ] 课堂练习：
- [ ] 课后作业：
- [ ] 考核方式：

## 材料清单

- [ ] 讲义
- [ ] 案例
- [ ] 反馈问卷

> 培训结束后收集满意度与改进建议。`;

const PERSONAL_DAILY = `## 今日三件事

- [ ] 最重要的一件事：
- [ ] 第二件事：
- [ ] 第三件事：

## 时间安排

| 时间 | 安排 | 状态 |
| --- | --- | --- |
| 09:00 |  |  |
| 14:00 |  |  |
| 20:00 |  |  |

## 今日感恩

> 

## 复盘

- 完成情况：
- 明天改进：

> 每天只安排三件真正重要的事，其余都是加分项。`;

const PERSONAL_TRAVEL = `## 行程概览

- 目的地：
- 日期：
- 同行人：
- 预算：

## 交通与住宿

| 项目 | 时间 | 预订信息 | 备注 |
| --- | --- | --- | --- |
| 去程 |  |  |  |
| 住宿 |  |  |  |
| 返程 |  |  |  |

## 每日行程

### Day 1

### Day 2

### Day 3

## 行李清单

- [ ] 证件与钱包
- [ ] 充电器 / 转换头
- [ ] 常用药品

> 出发前 24 小时确认天气与交通状态。`;

const PERSONAL_HABIT = `## 我的习惯

| 习惯 | 频率 | 目标 | 当前连续天数 |
| --- | --- | --- | --- |
|  | 每天 / 每周 |  |  |

## 打卡记录

| 日期 | 习惯一 | 习惯二 | 习惯三 |
| --- | --- | --- | --- |
| 周一 |  |  |  |
| 周二 |  |  |  |
| 周三 |  |  |  |

## 触发条件

- 时间：
- 地点：
- 关联动作：

## 复盘

- [ ] 本周完成率：
- [ ] 下周调整：

> 习惯养成的关键：降低启动成本，记录可见进度。`;

export const DOC_TEMPLATES: readonly DocTemplateDef[] = [
  // 商务
  {
    id: "meeting",
    name: "会议纪要",
    description: "议题、结论与行动项",
    icon: "🗓️",
    title: "会议纪要",
    category: "business",
    markdown: BUSINESS_MEETING,
  },
  {
    id: "weekly",
    name: "工作周报",
    description: "完成、计划与风险",
    icon: "📊",
    title: "工作周报",
    category: "business",
    markdown: BUSINESS_WEEKLY,
  },
  {
    id: "proposal",
    name: "商务提案",
    description: "背景、方案与成本收益",
    icon: "💼",
    title: "商务提案",
    category: "business",
    markdown: BUSINESS_PROPOSAL,
  },
  {
    id: "okr",
    name: "OKR",
    description: "目标与关键结果",
    icon: "🏆",
    title: "季度 OKR",
    category: "business",
    markdown: BUSINESS_OKR,
  },
  // 项目管理
  {
    id: "project",
    name: "项目计划",
    description: "里程碑与分工",
    icon: "🚀",
    title: "项目计划",
    category: "project",
    markdown: PROJECT_PLAN,
  },
  {
    id: "retro",
    name: "项目复盘",
    description: "好的、坏的、下次",
    icon: "🔁",
    title: "项目复盘",
    category: "project",
    markdown: PROJECT_RETRO,
  },
  {
    id: "risk",
    name: "风险登记册",
    description: "风险等级与跟踪",
    icon: "⚠️",
    title: "风险登记册",
    category: "project",
    markdown: PROJECT_RISK,
  },
  // 产品
  {
    id: "prd",
    name: "需求文档",
    description: "背景、目标与验收标准",
    icon: "🎯",
    title: "需求文档",
    category: "product",
    markdown: PRODUCT_PRD,
  },
  {
    id: "competitor",
    name: "竞品分析",
    description: "功能对比与机会",
    icon: "🔍",
    title: "竞品分析",
    category: "product",
    markdown: PRODUCT_COMPETITOR,
  },
  {
    id: "release",
    name: "发布说明",
    description: "新功能、修复与升级",
    icon: "📦",
    title: "发布说明",
    category: "product",
    markdown: PRODUCT_RELEASE,
  },
  // 写作
  {
    id: "reading",
    name: "读书笔记",
    description: "观点、摘录与行动",
    icon: "📚",
    title: "阅读笔记",
    category: "writing",
    markdown: WRITING_READING,
  },
  {
    id: "article",
    name: "文章大纲",
    description: "主题、结构与素材",
    icon: "✍️",
    title: "文章大纲",
    category: "writing",
    markdown: WRITING_ARTICLE,
  },
  {
    id: "speech",
    name: "演讲稿",
    description: "结构、数据与彩排",
    icon: "🎤",
    title: "演讲稿",
    category: "writing",
    markdown: WRITING_SPEECH,
  },
  {
    id: "press",
    name: "新闻稿",
    description: "导语、正文与引语",
    icon: "📰",
    title: "新闻稿",
    category: "writing",
    markdown: WRITING_PRESS,
  },
  // 教育
  {
    id: "lesson",
    name: "课程教案",
    description: "目标、流程与作业",
    icon: "🧑‍🏫",
    title: "课程教案",
    category: "education",
    markdown: EDUCATION_LESSON,
  },
  {
    id: "study",
    name: "学习计划",
    description: "目标、资源与周计划",
    icon: "🌱",
    title: "学习计划",
    category: "education",
    markdown: EDUCATION_STUDY,
  },
  {
    id: "training",
    name: "培训手册",
    description: "大纲、练习与材料",
    icon: "📖",
    title: "培训手册",
    category: "education",
    markdown: EDUCATION_TRAINING,
  },
  // 个人
  {
    id: "daily",
    name: "每日计划",
    description: "三件事与时间安排",
    icon: "☀️",
    title: "每日计划",
    category: "personal",
    markdown: PERSONAL_DAILY,
  },
  {
    id: "travel",
    name: "旅行计划",
    description: "行程、清单与预算",
    icon: "✈️",
    title: "旅行计划",
    category: "personal",
    markdown: PERSONAL_TRAVEL,
  },
  {
    id: "habit",
    name: "习惯打卡",
    description: "习惯、打卡与复盘",
    icon: "🔥",
    title: "习惯打卡",
    category: "personal",
    markdown: PERSONAL_HABIT,
  },
];

/** 分类 id 合法集合（接口与前端校验用）。 */
export const DOC_TEMPLATE_CATEGORY_IDS: readonly string[] = DOC_TEMPLATE_CATEGORIES.map((category) => category.id);

export function isDocTemplateCategory(id: unknown): boolean {
  return typeof id === "string" && DOC_TEMPLATE_CATEGORY_IDS.includes(id);
}

export function findDocTemplate(id: unknown): DocTemplateDef | undefined {
  return DOC_TEMPLATES.find((template) => template.id === id);
}

/** 每个分类下的模板（保持 DOC_TEMPLATES 内的声明顺序）。 */
export function templatesByCategory(): Array<DocTemplateCategory & { templates: DocTemplateDef[] }> {
  return DOC_TEMPLATE_CATEGORIES.map((category) => ({
    ...category,
    templates: DOC_TEMPLATES.filter((template) => template.category === category.id),
  }));
}
