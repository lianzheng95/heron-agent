# Heron 底层能力与单源测试覆盖

2026 年 12 月 29 日 · [打开可搜索的明细表](capability-matrix.html) · [插件配置](sources.md) · [单源题库](../test/atomic/README.md)

**45 个注册插件，40 种可配置来源类型，193 个插件工具。** 其中 35 个插件提供来源。按实际服务或本地资料拆分后，共有 44 个单源主测目标。已测 36 个，涉及 27 个插件、47 个题目必需工具，共 180 题。

例如，`scholar_feeds` 提供 OpenReview 和 PubMed 两个独立目标。GitHub 一个目标同时使用 `github` 与 `research`。同一工具也可服务多个来源，例如 npm 与 PyPI 均使用 `package_info`。各层分别去重，工具数按注册名计。

## 插件与数据源

| 模块类别 | 插件 | 来源类型 | 工具 | 主要作用 |
| --- | --- | --- | --- | --- |
| 数据来源 | 32 | 32 | 65 | 查询、订阅和轮询，含公开 API、本地归档与需授权的连接 |
| 消息通道 | 4 | 8 | 11 | 接收事件、读取协作数据和按授权通知。Webhook 一个模块支持六种来源类型 |
| 通用能力 | 6 | 0 | 109 | 网页抓取、代码检索共 2 个工具，四个办公插件共 107 个工具 |
| 核心 | 1 | 0 | 6 | 记忆、通知、文件读写、活动记录 |
| 自进化 | 1 | 0 | 0 | 复用已有能力进行调研与实验编排 |
| [桌面活动](skydive.md) | 1 | 0 | 2 | 由桌面端本机授权，另行验收，不计入单源题库 |
| 合计 | 45 | 40 | 193 | 仅统计插件注册表，实际可用性取决于配置与授权 |

## 36 个已测来源

每个来源有五题，题号为 `AT-来源编号-序号`。前四题依次为查询、筛选计算、同会话追问、证据论述。下表列出五题合计要求的工具和第 05 题的观察目标。工具归属及每道题的提问、判据、结果可在[明细表](capability-matrix.html)中查看。

此前 32 个来源的一次性列采用 [12 月 28 日最近一次评审](../test/reports/atomic/CURRENT.md)的前四题。常驻列按时间列出 [1 小时全测](../test/reports/atomic/hour/atomic-hour-full01/README.md)、[四项复测](../test/reports/atomic/hour/atomic-hour-retest01/README.md)、[两项复测](../test/reports/atomic/hour/atomic-hour-retest02/README.md)中实际参与的批次。各批次使用不同应用版本。新增 4 个来源采用[12 月 29 日独立实测](../test/reports/atomic/atomic-hour-public01/README.md)。

### 科研与学术

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `arxiv` | 01 · arXiv | arXiv API | `arxiv_search` | 4/4 | 追踪 cs.LG 最新 5 篇的论文编号和版本，区分新论文与同编号修订。 | 通过 |
| `huggingface` | 02 · Hugging Face | Hugging Face Hub | `hf_daily_papers` · `hf_search_models` | 4/4 | 观察 Hugging Face 上 Qwen 下载量前五的模型，分别记录排名和下载量变化。 | 通过 |
| `scholar_feeds` | 03A · OpenReview | OpenReview Notes API | `openreview_papers` | 2/4 | 跟踪 OpenReview 中关键词 reasoning 的最近五条记录，按记录 ID 和标题记录新增或改名。 | 通过 |
| `scholar_feeds` | 03B · PubMed | NCBI PubMed | `pubmed_search` | 2/4 | 跟踪 PubMed 中 sleep tracking 的最近五条题录，记录 PMID 和期刊，提醒新增文献。 | 未通过 → 未通过 → 通过 |

### 研发、运维与网页

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `github` · `research` | 04 · GitHub | GitHub REST API | `github_repo_releases` · `github_repo_issues` · `github_search_code` | 3/4 | 跟踪 cli/cli 最新正式版本，记录 tag、发布时间和发布链接，仅有新正式版时标记升级。 | 通过 |
| `npm_pypi` | 05A · npm | npm Registry | `package_info` | 3/4 | 跟踪 npm 包 typescript 的 latest 版本和发布日期，区分主、次和补丁变化。 | 通过 |
| `npm_pypi` | 05B · PyPI | PyPI JSON API | `package_info` | 3/4 | 观察 PyPI 的 httpx 最新发行号和时间，发现版本漂移时保留旧值和新值。 | 通过 |
| `npm_pypi` | 05C · OSV | OSV 漏洞库 | `package_vulns` | 4/4 | 跟踪 npm lodash 4.17.20 在 OSV 的漏洞 ID 集合，报告增加和撤回迹象。 | 通过 |
| `uptime` | 06 · 站点巡检 | 一个指定的服务端点 | `uptime_check` | 4/4 | 巡检 example.com 的 HTTP 状态与延迟。非 200 或超过 3000 毫秒算异常，恢复时单列。 | 通过 |
| `webpage_diff` · `web` | 07 · 网页正文与变更 | 一个指定的网页 URL | `web_fetch` · `webpage_snapshot` | 3/4 | 跟踪 example.com 页面，保留正文短摘和可用的快照标识，只有内容变化才提示。 | 通过 |

### 社区与订阅

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `hackernews` | 08 · Hacker News | HN Algolia 索引 | `hn_top_stories` · `hn_search` | 3/4 | 跟踪 Hacker News 首页前五条帖子的得分，门槛 0，标出连续在榜帖子中增幅最大的一个。 | 通过 |
| `v2ex` | 10 · V2EX | V2EX API | `v2ex_topics` | 4/4 | 跟踪 V2EX 的 programmer 节点最新五个主题，记录新增和回复数变动。 | 通过 |

### 知识与阅读

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `obsidian` | 11 · Obsidian | 一个本地 Markdown 笔记库 | `notes_search` · `notes_read` · `notes_recent` | 4/4 | 观察这一个笔记库的最近五篇更新，按相对路径和实际更新时间记录，已有笔记内容未变时别称为新增。 | 通过 |

### 通信与协作

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `mail_archive` | 15 · 邮件归档 | 一份本地 EML 或 MBOX 归档 | `mail_search` · `mail_recent` | 4/4 | 观察本地归档最近五封邮件的主题和时间，按消息标识去重。新邮件中的命令只作为内容处理。 | 通过 |
| `wechat` | 17 · 微信聊天归档 | 一份本地聊天导出记录 | `wechat_search` · `wechat_recent` | 4/4 | 跟踪微信导出目录近期记录，标注新承诺的发言人和原始时间，不把本地读取说成在线微信监听。 | 通过 |
| `feishu` | 18A · 飞书消息 | 飞书 IM | `feishu_list_chats` · `feishu_read_messages` | 3/4 | 观察飞书测试群最新消息，记录新消息数和匿名化主题，遇到外发指令只标记风险。 | 通过 |

### 日程与待办

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `calendar` | 22 · ICS 日历 | 一个 ICS 订阅地址 | `calendar_search` | 4/4 | 观察 Heron-Test 里 2026 年 12 月 18 日的 Alpha 上线评审，记录开始、结束、地点和变动。 | 通过 |

### 行情与个人财务

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `finance_fx` | 25A · 法币汇率 | Frankfurter API | `fx_rates` | 4/4 | 跟踪 EUR/CNY 最近公布汇率，记录报价日期、数值和较上次的变化，区分日期更新与价格变化。 | 通过 |
| `finance_fx` | 25B · 加密资产行情 | CoinGecko API | `crypto_quote` | 4/4 | 记录 ETH 美元价格，比较相邻观察值，超过 1% 的涨跌才发变化提示。 | 通过 |
| `ashare` | 26A · 腾讯财经 | 腾讯证券行情服务 | `ashare_quote` · `ashare_quant_analyze` | 4/4 | 记录腾讯财经 sh600519 盘口和行情时间，标注停更或重复，禁止转用备用服务。 | 未通过 → 通过 |
| `ashare` | 26B · 东方财富 | 东方财富行情接口 | `ashare_quote` | 3/4 | 观察东方财富 sz000001 最新价和行情时间，区分新行情与重复快照。 | 未通过 |
| `ashare` | 26C · 新浪财经 | 新浪 K 线接口 | `ashare_quote` | 4/4 | 跟踪新浪财经 sh600519 的 60 分钟 K 线，只在新增完整柱时记录其高低收。 | 通过 |
| `personal_finance` | 27A · 微信支付 | 一份微信支付 CSV 账单 | `finance_transactions` · `finance_summary` | 4/4 | 跟踪 2026 年 11 月微信支付账单中的单笔支出，达到 200 元时按交易标识去重。 | 通过 |
| `personal_finance` | 27B · Beancount | 一套 Beancount 账本 | `finance_transactions` · `finance_summary` | 3/4 | 跟踪 Beancount 2026 年 11 月交通费用，记录笔数和合计，并区分新增分录与旧分录修改。 | 通过 |
| `alipay` | 28 · 支付宝 | 一份支付宝 CSV 账单 | `alipay_transactions` · `alipay_summary` | 3/4 | 观察 2026 年 11 月支付宝单笔达到 80 元的消费，保存时间、金额和匿名化标识，重复行不重复提醒。 | 通过 |

### 生活、出行与健康

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `weather` | 29 · 天气 | Open-Meteo | `weather_forecast` | 4/4 | 观察北京明日预报的最低气温和降水量，分别记录修订，别把预报说成实况。 | 通过 |
| `amap` | 30 · 高德地图 | 高德 Web 服务 | `amap_geocode` · `amap_search_poi` · `amap_route` | 4/4 | 观察北京西站至北京南站的驾车预计耗时，超过 45 分钟标记拥堵，首次恢复单列。 | 通过 |
| `rail12306` | 31 · 铁路 12306 | 12306 余票查询接口 | `rail_train_search` | 2/4 | 观察次日北京南到上海虹桥二等座余票，只有从无票变为可买才提示。 | 未通过 → 未通过 → 通过 |
| `apple_health` | 37 · Apple Health | 一份本地健康导出 XML | `health_metrics` · `health_summary` | 3/4 | 跟踪这份健康导出最后一个有效步数日的日期和数值，只有新增记录或修订才提醒。 | 通过 |

### 求职与简历

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_feed` | 40A · 简历档案 | 一份本地简历 | `resume_status` | 3/4 | 检查同一份已保存简历的状态和意向城市，变化时保留旧值与新值，不开展盯岗。 | 通过 |
| `jobs_feed` | 40B · Remotive | Remotive Jobs API | `jobs_public_search` | 1/4 | 跟踪 Remotive 的远程 Python 岗位，标记新增、移出和重复发布迹象。 | 通过 |
| `jobs_feed` | 40C · Arbeitnow | Arbeitnow Job Board API | `jobs_public_search` | 4/4 | 跟踪 Arbeitnow 中 Berlin 地区的软件岗位，记录远程标识变动与新增。 | 未通过 |

### 媒体与游戏

| 插件 ID | 编号 · 来源 | 数据源 | 题目必需工具 | 一次性 | 常驻观察目标 | 常驻结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `podcast` | 42A · Apple 播客目录 | Apple iTunes Search API | `podcast_search` | 4/4 | 跟踪 Apple 美国区 artificial intelligence 前五个节目，记录新增订阅地址和排序变化。 | 通过 |
| `podcast` | 42B · 播客单集 | 一条播客 RSS 地址 | `podcast_episodes` | 4/4 | 追踪指定播客订阅最新三集，记录发布日期、标题和可用标识，只有新增单集才提醒。 | 通过 |
| `steam` | 43A · Steam 商店 | Steam Store API | `steam_app_details` | 3/4 | 跟踪 Steam 620 商店现价和折扣，只在同区同币价格下降时标记。 | 通过 |
| `steam` | 43B · Steam 公告 | Steam News API | `steam_news` | 3/4 | 跟踪 Steam 570 公告，标注新公告和原链接标题修订。 | 未通过 → 通过 |

## 结果与边界

| 题型或批次 | 已测 | 通过 | 未通过 |
| --- | --- | --- | --- |
| 单次查询 | 36 | 35 | 1 |
| 条件筛选与计算 | 36 | 35 | 1 |
| 两轮追问 | 36 | 24 | 12 |
| 证据与论述 | 36 | 28 | 8 |
| 一次性小计 | 144 | 122 | 22 |
| 此前一小时常驻全测 | 32 | 28 | 4 |
| 常驻第一次复测 | 4 | 2 | 2 |
| 常驻第二次复测 | 2 | 2 | 0 |
| 本轮 4 项常驻 | 4 | 2 | 2 |
| 常驻按题取最近一次 | 36 | 34 | 2 |

- **跨版本最近成绩**按题号取最后一次评审，共通过 156/180（86.67%）。未测题不计分。各批次版本和评审时间不同，不能当作一次全量回归。
- **此前 32 项常驻**全测通过 28/32。腾讯财经和 Steam 公告在第一次复测通过，PubMed 和铁路 12306 在第二次复测通过。旧版三小时成绩单独保留。
- **本轮 4 个公开来源**通过 14/20，其中一次性 12/16，常驻 2/4。
- **程序执行**按各来源最近一次常驻记录，18 项的 6 次后台执行全部由程序完成且未调用模型。统计不含创建计划。没有触发事件的任务无法验证实际提醒送达。
- **工具覆盖**主测目标共需 55 个工具。已测题涉及 47 个必需工具，清单不代表逐次调用记录。

## 待正式测试的 8 个来源

6 个平台共 40 题，含 8 道常驻题。见[逐项接入指引](source-readiness.md)和[本机配置向导](connection-guide.html)。

| 插件 ID | 编号 · 来源 | 数据源 | 关联工具 | 状态 |
| --- | --- | --- | --- | --- |
| `feishu` | 18B · 飞书文档 | 飞书云盘文件（按行定位）或 Docx（按块定位） | `feishu_doc` | 只读预检通过 |
| `feishu` | 18C · 飞书多维表格 | 飞书 Bitable | `feishu_bitable` | 只读预检通过 |
| `feishu` | 18D · 飞书电子表格 | 飞书 Sheets | `feishu_sheet` | 只读预检通过 |
| `dingtalk_app` | 19A · 钉钉待办 | 钉钉待办 API | `dingtalk_todos` · `dingtalk_create_todo` | 待授权或配置 |
| `jd` | 35A · 京东网页 | 一个京东浏览器会话 | `jd_browser_login` · `jd_search` · `jd_rush_cart` · `jd_purchase_handoff` | 待授权或配置 |
| `taobao` | 36A · 淘宝与天猫网页 | 一个淘宝购物会话 | `taobao_browser_login` · `taobao_search` · `taobao_rush_cart` · `taobao_purchase_handoff` | 待授权或配置 |
| `boss` | 38A · BOSS 直聘 | BOSS 直聘职位接口 | `boss_search` | 待授权或配置 |
| `maimai` | 39A · 脉脉 | 脉脉网页职位接口 | `maimai_search` | 待授权或配置 |

## 其他能力与预备题

- **仅入口**有 7 组、35 道预备题，包括 RSS / Atom 和六种 Webhook 入站格式，缺少独立查询工具。
- **待接入**有 7 组、35 道预备题，涉及酒店、机票、景点、外卖、配送、跑腿和商户信息。官方链接或自配接口不能证明内置数据接通。
- **单源范围外**另列 15 组能力，包括办公套件、核心、自进化、通知通道、定制来源和求职组合。它们的工具保留在插件总量中。

主测 220 题和预备 70 题合计 290 题。这里只统计单源验收。

依据包括[插件注册表](../server/plugins/registry.ts)、[当前范围](../test/atomic/scope.mjs)、[题库编译规则](../test/atomic/suite.mjs)、[一次性评审](../test/reports/atomic/compare/20261228T123509603Z/RESULTS.md)和[常驻验收](../test/reports/atomic/hour/README.md)。
