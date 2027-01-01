# 信息源与插件总览（当前实现）

> 2026-12-29 按内置注册表核对。每个来源的测试范围和证据见[能力与测试矩阵](./capability-matrix.md)。
> 插件系统本身怎么工作见 [`plugins.md`](./plugins.md)；自进化见 [`evolution.md`](./evolution.md)；定时询问见 [`profile-probe.md`](./profile-probe.md)。

## 0. 一句话

Heron 的每一个能力都是一个**插件**：一个来源、一个通道、一组工具，或一个常驻循环。插件在左侧「插件」页开关和配置，热插拔、不需要重启；**每个 worker 只拿到自己那条任务所属插件的工具和提示词片段**，不会看到其它插件的系统指令。

## 1. 共 45 个插件、40 种来源类型、193 个插件工具

| # | 插件 | 分类 | 默认 | 提供的来源类型 | 工具 | 说明 |
|---|---|---|---|---|---|---|
| 1 | 核心能力 `core` | core | 开 | — | `remember` `notify_user` `read_file` `list_files` `write_file` `list_activities` | 长期记忆写入、本地文件读取、即时通知。所有任务都依赖这一组基础能力。 |
| 2 | arXiv `arxiv` | source | 开 | `arxiv` | `arxiv_search` | 按分类、关键词或作者监控 arXiv 新论文，支持代码检索等配套工具。 |
| 3 | RSS / Atom `rss` | source | 开 | `rss` | — | 订阅任意公开 RSS/Atom 信息源：博客、新闻、播客、更新日志。 |
| 4 | 日历（ICS） `calendar` | source | 开 | `calendar` | `calendar_upcoming` `calendar_search` | 接入 Google/Outlook/Apple/飞书日历的 ICS 订阅，问「今天/接下来有什么安排」或盯会议变更。 |
| 5 | GitHub 仓库动态 `github` | source | 开 | `github` | `github_repo_releases` `github_repo_issues` | 关注公开或私有 GitHub 仓库的 Releases、Issues 与 Pull Requests，掌握上游版本发布与重要改动。 |
| 6 | Hacker News `hackernews` | source | 开 | `hackernews` | `hn_top_stories` `hn_search` | 接入 Hacker News 官方检索接口，追踪首页热门、Show HN / Ask HN 与关键词讨论。 |
| 7 | Hugging Face 论文与模型 `huggingface` | source | 开 | `huggingface` | `hf_daily_papers` `hf_search_models` | 追踪 Hugging Face 每日精选论文（Daily Papers）及热门开源模型/数据集动态。 |
| 8 | 本地知识库（Obsidian） `obsidian` | source | 关 | `obsidian` | `notes_recent` `notes_search` `notes_read` | 监听本地 Obsidian / Markdown 笔记目录的增量变更，支持按标签、全文与双向链接检索和阅读。 |
| 9 | 本地邮件归档（EML / MBOX） `mail_archive` | source | 关 | `mail_archive` | `mail_recent` `mail_search` | 离线解析本地导出的 .eml 与 .mbox 邮件归档（支持 RFC 2047 中文主题解码、MIME 正文提取与发件人过滤）。 |
| 10 | 本地天气与气象提醒 `weather` | source | 开 | `weather` | `weather_forecast` | 接入免 Key 的 Open-Meteo 气象接口，支持任意城市/经纬度的每日天气预报与高温、低温、强降水、雷暴预警。 |
| 11 | V2EX 技术社区 `v2ex` | source | 开 | `v2ex` | `v2ex_topics` | 追踪 V2EX 热门主题、最新帖或指定节点（如 programmer / create / jobs）的技术与产品讨论。 |
| 12 | 汇率与行情提醒 `finance_fx` | source | 开 | `finance_fx` | `fx_rates` `crypto_quote` | 免 Key 接入 Frankfurter 法币汇率与 CoinGecko 加密行情，支持阈值突破告警、每日播报与实时换算。 |
| 13 | A股行情与量化盯盘 `ashare` | source | 开 | `ashare` | `ashare_quote` `ashare_quant_analyze` `ashare_screen` | 免 Key 双源直连沪深北 A股实时盘口与前复权 K 线流，内置多因子量化评分（MA/MACD/RSI/KDJ/BOLL/ATR/量比/相对强弱）与波动率仓位风控测算（仅提醒，不代客交易）。 |
| 14 | 高德地图 `amap` | source | 关 | `amap` | `amap_route` `amap_search_poi` `amap_geocode` | 通过高德 Web 服务 API 监测日常通勤路况预警，并支持在对话中查询路线规划、POI 地点与地理编码。 |
| 15 | 开源包与漏洞追踪（npm / PyPI） `npm_pypi` | source | 开 | `npm_pypi` | `package_info` `package_vulns` | 追踪 npm 与 PyPI 关键依赖包的最新版本号，并自动对照 OSV.dev 漏洞库预警已知 CVE / GHSA 安全风险。 |
| 16 | 站点可用性与证书巡检 `uptime` | source | 开 | `uptime` | `uptime_check` | 定时巡检网站与接口的 HTTP 可用性、响应延迟、页面关键词及 HTTPS TLS 证书到期天数，异常时即时告警。 |
| 17 | 播客订阅 `podcast` | source | 开 | `podcast` | `podcast_search` `podcast_episodes` | 通过 Apple Podcasts 搜索节目并订阅标准 Podcast RSS，自动解析单集音频、时长与 Shownotes 笔记（免 API Key）。 |
| 18 | 学术前沿（OpenReview / PubMed） `scholar_feeds` | source | 开 | `scholar_feeds` | `openreview_papers` `pubmed_search` | 追踪 OpenReview（ICLR / NeurIPS / ICML 等顶会投稿与录用论文）与 NCBI PubMed 生物医学文献前沿，免必填 Key 即可使用。 |
| 19 | 微信支付账单与 Beancount 记账 `personal_finance` | source | 关 | `personal_finance` | `finance_transactions` `finance_summary` | 本地解析微信支付导出的 CSV 账单与 Beancount 复式记账文件（.beancount/.bean），自动提醒大额支出并支持按月查询与收支汇总。 |
| 20 | Apple Health 健康归档 `apple_health` | source | 关 | `apple_health` | `health_summary` `health_metrics` | 流式解析 iOS 健康 App 导出的 export.xml，按日汇总步数、睡眠时长、静息心率与体重，并支持异常阈值预警与趋势查询。 |
| 21 | Steam 游戏与特惠 `steam` | source | 开 | `steam` | `steam_app_details` `steam_news` | 按 AppID 或商店链接查询 Steam 游戏价格、折扣和官方更新公告。 |
| 22 | 公开网页变更监控 `webpage_diff` | source | 开 | `webpage_diff` | `webpage_snapshot` | 对任意公网网页做定时正文抽取与 SHA-256 内容指纹比对（支持 ETag / Last-Modified、关键词区域聚焦、忽略动态数字及 SSRF 防护），只在内容真正变化时通知。 |
| 23 | 微信 / 企业微信 `wechat` | source | 关 | `wechat` | `wechat_recent` `wechat_search` | 读取本地导出的微信聊天记录归档（.txt/.csv/.json/.md），支持检索最近消息；个人微信没有官方机器人 API，企业微信/公众号推送请用「Webhook 消息入口」来源接收。 |
| 24 | 支付宝账单 `alipay` | source | 关 | `alipay` | `alipay_transactions` `alipay_summary` | 读取本地导出的支付宝 CSV 账单：大额支出进入收件箱，并支持按时间/关键词查交易、按月汇总消费分类。支付宝没有个人账单 API，只能读本地导出文件。 |
| 25 | Webhook 消息入口 `webhook` | channel | 开 | `webhook`、`slack`、`email`、`wecom`、`dingtalk`、`ruliu` | — | 通用 JSON webhook，以及 Slack / 邮件入站 / 企业微信 / 钉钉 / 如流的回调格式。 |
| 26 | 飞书 / Lark `feishu` | channel | 开 | `feishu` | `feishu_list_chats` `feishu_read_messages` `feishu_send_message` `feishu_doc` `feishu_bitable` `feishu_sheet` | 接入飞书企业自建应用：监听群消息、回复、读写文档/多维表格/电子表格，也能作为结果投递通道。 |
| 27 | 钉钉开放平台 `dingtalk_app` | channel | 关 | `dingtalk_app` | `dingtalk_send` `dingtalk_todos` `dingtalk_create_todo` | 接入钉钉开放平台 OAuth2 待办任务轮询与创建，以及带 HMAC 加签校验的钉钉群机器人消息推送。 |
| 28 | 企业微信应用 `wecom_app` | channel | 关 | — | `wecom_send_message` `wecom_robot_send` | 通过企业微信自建应用或群机器人发送通知。 |
| 29 | 网页抓取 `web` | capability | 开 | — | `web_fetch` | 按指定的公开网页链接提取正文。 |
| 30 | GitHub 代码检索 `research` | capability | 开 | — | `github_search_code` | 搜索 GitHub 代码，查找论文或项目的开源实现。 |
| 31 | 自进化（RSI） `evolution` | always-on | 开 | — | — | 常驻的自我改进循环：从互联网调研 training-free 的 RSI 方法，在本仓库隔离的 git 分支上实验验证，产出可审阅的改进提案；只有你批准才会应用改动。 |
| 32 | 铁路 12306 余票与车票订阅 `rail12306` | source | 开 | `rail12306` | `rail_train_search` | 用 12306 公开余票查询接口订阅车次：指定出发站、到达站、日期和席别，有票时进入任务中心并提醒。购票仍跳转官方 12306。 |
| 33 | 机票与酒店订阅 `travel` | source | 开 | `flight_hotel` | `travel_search_links` `travel_price_feed_status` | 订阅机票/酒店行程：每天固定时间提醒查价，或接入你自己的价格接口做真实降价提醒；给出携程/Trip.com/美团的直达搜索链接，不伪造价格、不代下单。 |
| 34 | 美团外卖与到店 `meituan` | source | 开 | `meituan` | `meituan_search_links` | 按用餐时间订阅外卖提醒：每天午餐/晚餐/夜宵到点提醒，带上美团外卖与搜索直达链接；可选接自建优惠接口。不代下单、不伪造配送费。 |
| 35 | 大众点评探店订阅 `dianping` | source | 开 | `dianping` | `dianping_search_links` | 按关键词/城市订阅探店提醒：每天固定时间给出大众点评与美团搜索直达链接；可接自建优惠接口。不抓取点评、不伪造评分。 |
| 36 | 京东商品搜索与常驻抢购盯货 `jd` | source | 开 | `jd` | `jd_browser_login` `jd_search` `jd_rush_cart` `jd_purchase_handoff` | 通过本机京东网页登录会话搜索商品、监控补货。可按授权加购并提醒，绝不自动下单或支付。 |
| 37 | 淘宝/天猫商品搜索与常驻抢购盯货 `taobao` | source | 开 | `taobao` | `taobao_browser_login` `taobao_search` `taobao_rush_cart` `taobao_purchase_handoff` | 通过本机淘宝/天猫网页登录会话搜索商品、监控补货。可按授权加购并提醒，绝不自动下单或支付。 |
| 38 | BOSS直聘智能盯岗与简历匹配投递 `boss` | source | 开 | `boss` | `boss_search` `boss_resume_match` `boss_apply_handoff` | 结合用户求职简历（RESUME.md）常驻收集匹配 BOSS直聘岗位，输出 5 维契合度评分、定制化 BOSS 打招呼话术与官方一键投递接力。 |
| 39 | 脉脉智能盯岗与内推匹配接力 `maimai` | source | 开 | `maimai` | `maimai_search` `maimai_resume_match` `maimai_outreach_handoff` | 结合用户求职简历（RESUME.md）常驻追踪脉脉职位与同行内推机会，输出 5 维匹配度评分、定制内推破冰私信与官方沟通接力。 |
| 40 | 求职简历档案与公开职位订阅 `jobs_feed` | source | 开 | `jobs_feed` | `resume_status` `resume_save` `jobs_public_search` `jobs_resume_match` | 管理本地求职简历档案（支持 PDF / Word / Markdown / 文本录入与 5 维岗位匹配），并订阅 Remotive / Arbeitnow 公开职位源；与 BOSS直聘、脉脉共享简历画像。 |
| 41 | 在线文档 `office_docs` | capability | 开 | — | `docs_list` `docs_search` `docs_create` `docs_read` `docs_update_meta` `docs_replace_content` `docs_append_blocks` `docs_insert_blocks` `docs_update_block` `docs_delete_block` `docs_move_block` `docs_duplicate_block` `docs_replace_text` `docs_add_comment` `docs_list_comments` `docs_resolve_comment` `docs_delete_comment` `docs_get_outline` `docs_list_versions` `docs_restore_version` `docs_export` `docs_duplicate` `docs_trash` `docs_restore` `docs_delete` `docs_get_stats` `docs_upload_image` `docs_translate` `docs_compare_versions` `docs_import_docx` | Heron 在线文档：块级富文本编辑（标题/列表/待办/引用/代码块语法高亮与复制、表格/图片/文件附件/视频内嵌/折叠块/目录/分栏/公式/子页面列表）、目录导航组件设置（标题层级/隐藏标题/页码/样式）、智能排版（合并空行/删除空标题/清理空格/修正列表缩进/可选裁剪表格）、块多选批量操作（删除/复制/剪切/粘贴/缩进/转换）、行内样式与颜色、行内公式与 @文档/@用户 提及、图片宽高对齐与说明（含裁剪/蒙版、图片区域评论标注）、评论富文本（粗/斜/删除线/行内代码/http(s) 链接）与评论编辑、评论图片附件与 @所有人、封面与 emoji 图标、20 套模板库、评论回复串与评论 @提及、版本历史与版本对比、页面树/子页面（拖拽移动/同级排序）、Word(.docx) 导入、格式刷、文档锁定只读、大纲、AI 写作助手（总结/续写/润色/翻译/生成大纲/改写）、与文档对话（Ask AI：确定性关键词检索 ≤5 个引用块后由模型基于引用回答，引用可点击定位）、整篇 AI 翻译生成副本（保留结构，列表显示「译文」徽标）、表格表头/列宽/单元格底色/合并、文件上传、页面设置（纸张/方向/页边距/页眉页脚）、文档内查找替换、快捷键帮助、回收站与云空间文件夹，支持 Markdown / HTML / Word / 长图(PNG) 导出与打印 / 另存为 PDF。 |
| 42 | 在线表格 `office_sheets` | capability | 开 | — | `sheets_list` `sheets_search` `sheets_create` `sheets_import` `sheets_get_workbook` `sheets_read_range` `sheets_write_range` `sheets_write_formulas` `sheets_format_range` `sheets_clear_range` `sheets_add_sheet` `sheets_update_sheet` `sheets_delete_sheet` `sheets_insert_rows` `sheets_delete_rows` `sheets_insert_cols` `sheets_delete_cols` `sheets_merge_cells` `sheets_sort_range` `sheets_find` `sheets_replace` `sheets_add_chart` `sheets_export` `sheets_duplicate` `sheets_trash` `sheets_restore` `sheets_delete` `sheets_conditional_format` `sheets_set_validation` `sheets_cell_note` `sheets_pivot_table` `sheets_sparkline` `sheets_filter_view` `sheets_update_chart` `sheets_protect` `sheets_sheet_copy` `sheets_image` `sheets_transform` `sheets_history` `sheets_formula_audit` `sheets_comment` `sheets_clean` `sheets_ai_format` | 创建和编辑 Heron 在线表格：工作表（复制/隐藏）、单元格与公式（动态数组）、条件格式（数据条/色阶/图标集/排名/公式 + AI 建议一键应用）、迷你图、筛选（多列 AND/OR 条件叠加/筛选视图）、隐藏行列与分组、数据验证、单元格备注、单元格/区域评论线程（回复/解决）、行列/合并/排序、图表（条形/柱状/散点/雷达/组合/漏斗/仪表盘/树状 + 数据表/趋势线）、AI 助手（数据摘要/公式解释/公式生成/清洗建议/图表推荐/条件格式建议）与确定性清洗、表头筛选按钮、单元格图片与浮动图片、带密码的工作表保护、分列与删除重复项，支持 XLSX / CSV 导入导出。 |
| 43 | 在线演示 `office_slides` | capability | 开 | — | `slides_list` `slides_search` `slides_create` `slides_import_pptx` `slides_get_deck` `slides_add_slide` `slides_update_slide` `slides_update_layout` `slides_manage_layout` `slides_delete_slide` `slides_reorder_slides` `slides_add_elements` `slides_update_element` `slides_set_animation` `slides_group_elements` `slides_ungroup_elements` `slides_delete_element` `slides_set_theme` `slides_set_notes` `slides_replace_text` `slides_comment` `slides_export` `slides_duplicate` `slides_duplicate_slide` `slides_trash` `slides_restore` `slides_delete` | 创建和编辑 Heron 在线演示文稿：16:9 / 4:3 / 16:10 / 自定义画布、8 种内置版式 + 自定义版式（从内置版式克隆并独立编辑样式/占位符）、6 套主题、文本/形状/图片（裁剪/蒙版）/表格/图表元素、元素组合、进入/强调/退出动画、演讲者备注与演讲者视图（计时重置、备注字号/折叠、打印备注页字号）、页面切换（fade/slide/zoom/push/wipe/cover）与放映（自动放映可调停留秒数/循环）、幻灯片编号（起始页码可自定义、页脚 {page} 变量）、AI 演示助手（大纲/演讲备注/设计建议/整稿摘要）、幻灯片/元素评论线程（发表/回复/解决/删除，独立表不占 revision）、屏幕录制（纯前端 WebM，可选摄像头画中画），PPTX 导入（还原切换/动画/分节）、讲义打印与写入动画/切换/分节的 PPTX / HTML 导出。 |
| 44 | 办公套件 `office_core` | capability | 开 | — | `office_search` `office_list_folders` `office_create_folder` `office_move_to_folder` `office_import_workbench` `office_trash` `office_capabilities` | Heron 办公套件的共享能力：跨应用搜索、云空间文件夹、把文档/表格/演示移入文件夹、跨应用回收站，以及套件能力目录。 |
| 45 | [Open Skydive · 桌面活动](skydive.md) `skydive` | always-on | 关 | — | skydive_activity、skydive_patterns | 仅在桌面端本人授权后记录所选应用。汇总读取另行开启。 |

> 生活服务的 API 可行性、凭据与边界见 [`integrations.md`](./integrations.md)。

另有两个 **worker 内置**能力不计入插件：`finish_task`（交付/取消，必需）与任务预算护栏。
系统内部还有三种**合成来源**，用户不能直接创建：`digest`（每日摘要）、`manual`（一次性/定时任务）、`demo`（演示模式）。

来源观测方式：

- **轮询（poll）**包括 `arxiv`、`rss`、`calendar`、`github`、`hackernews`、`huggingface`、`obsidian`、`mail_archive`、`weather`、`v2ex`、`finance_fx`、`ashare`、`amap`、`npm_pypi`、`uptime`、`podcast`、`scholar_feeds`、`personal_finance`、`apple_health`、`steam`、`webpage_diff`、`wechat`、`alipay`、`dingtalk_app`、`rail12306`、`flight_hotel`、`meituan`、`dianping`、`jd`、`taobao`、`boss`、`maimai`、`jobs_feed`。
- **推送（push）**：`webhook`、`slack`、`email`、`wecom`、`dingtalk`、`ruliu`、`feishu`。每个来源实例有独立本地回调地址与 token，写入同一个收件箱。

## 2. 按场景看

| 你想让 Heron 做什么 | 需要开启的插件 | 典型来源配置 |
|---|---|---|
| 早晚通勤拥堵预警与路线查询 | 高德地图 | 免费 Web 服务 Key + 起点/终点 + 耗时预警阈值 |
| 读取本地邮件 | 邮件归档 | 指定本地导出的邮件文件或归档目录 |
| 待办与团队通知 | 钉钉待办、企业微信应用和群机器人 | 配置对应应用或机器人 |
| 追踪文档 | Obsidian、飞书 | 本地知识库或获授权的飞书文档 |
| 盯 AI 论文与生物医学文献 | arXiv + 学术前沿（OpenReview / PubMed）+ Hugging Face | 主题关键词 / 顶会 Venue |
| 跟踪开源项目和依赖风险 | GitHub / 开源包与漏洞（npm/PyPI+OSV） | 仓库或项目标识 + 可选 Token |
| 监控个人站点宕机、SSL 证书到期与网页变化 | 站点可用性与证书巡检 / 公开网页变更监控 | 公开网页 URL + 证书临期天数或关注关键词 |
| 追科技社区、播客与游戏特惠 | Hacker News / V2EX / 播客 / Steam / RSS | 节点 / 播客 RSS / AppID |
| 每日天气、换汇窗口与收支/健康复盘 | 本地天气 / 汇率与行情 / 支付宝账单 / 微信支付+Beancount / Apple Health | 城市 / 货币对 / 本地导出账单或 `export.xml` |
| A 股自选股与核心龙头多因子量化盯盘 | A股行情与量化盯盘 `ashare` | 免 Key 开箱即用；支持核心池或指定代码 + 信号评分阈值（只做买点/买卖价/仓位提醒，绝不代下单） |
| 旗舰店商品提醒 | 淘宝 `taobao` / 京东 `jd` | 扫码登录后按店铺和商品监控补货，按授权加购，绝不自动付款 |
| 上传简历后常驻盯 BOSS 直聘与脉脉新岗 | BOSS直聘 `boss` + 脉脉 `maimai` + 公开职位源 `jobs_feed` | 先在对话中上传/粘贴简历生成 `RESUME.md`，再按匹配分阈值常驻盯岗与生成定制招呼语 |
| 让助理自己研究并改进自己 | 自进化（RSI） | 无需额外配置（需要 git 仓库） |

## 3. 新增插件如何接入

1. 在 `server/plugins/builtin/<id>.ts` 写一个 `PluginManifest`：`fields`（凭据配置）、可选 `source`（来源类型 + `fetch`）、`tools`（JSON Schema + `execute`）、`workerInstructions`（只注入使用该插件的 worker）、`chatHint`。可复用 `server/plugins/http-kit.ts` 获取统一的 SSRF、超时、退避重试与错误格式化能力。
2. 在 `server/plugins/registry.ts` 的 `BUILTIN_PLUGINS` 里注册，并同步更新 `server/types.ts`、`web/src/types.ts`、`server/connectors.ts`、`server/weekly.ts`、`web/src/monitor-config.ts` 与 `web/src/MonitorEditor.tsx`。
3. 需要常驻循环的插件实现 `onTick`；需要联动的配置变更实现 `onConfigChanged`。
4. 工具执行在控制面完成（凭据不出控制面），worker 只拿工具清单，调用经同一网关审计与预算护栏。


## 4. 已知边界（诚实说明）

### 如何核实接入状态

可以直接说“先检查是否已配置高德，缺少授权就停”。高德路线、地点和地理编码、GitHub 代码检索、钉钉待办和飞书会话列表支持本地接入检查。传入 `accessOnly=true` 时只检查配置项，不连接外部服务，不返回密钥或业务记录。Skydive 的同名参数只检查对话共享权限，不读取活动。

本地配置齐全也可能遇到凭据过期、接口限流或账号无权访问。需要实际数据时，仍须在授权范围内执行查询。若要求遇到浏览器或登录即停止，京东和淘宝的浏览器检索、登录、加购和购买交接都会被禁用。

### 接入限制

- **个人微信**没有官方机器人 API：本插件只读本地导出的聊天记录，或通过**企业微信应用**（原生支持微信插件互通）与 Webhook 合规接入；不登录个人号、不逆向协议。
- **支付宝 / 微信支付 / Apple Health** 均无个人开放直连 API：只解析官方导出的 CSV 账单、Beancount 账本与 `export.xml` 健康归档，全程离线、不读取账户密码。
- **没有**：shell 执行、绕过验证码/反爬的封闭 App 抓包、浏览器自动化。
- 检索仍是 `LIKE`/关键词级；多词语义检索未实现。
