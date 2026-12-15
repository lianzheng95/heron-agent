# 信息源与插件总览（当前实现）

> 状态：与插件化之后的代码一致（2026-12-14）。这份文档回答两件事：**现在有哪些信息源**、**每个来源与它配套的工具是什么**。
> 插件系统本身怎么工作见 [`plugins.md`](./plugins.md)；自进化见 [`evolution.md`](./evolution.md)；定时询问见 [`profile-probe.md`](./profile-probe.md)。

## 0. 一句话

Heron 的每一个能力都是一个**插件**：一个来源、一个通道、一组工具，或一个常驻循环。插件在左侧「插件」页开关和配置，热插拔、不需要重启；**每个 worker 只拿到自己那条任务所属插件的工具和提示词片段**，不会看到其它插件的系统指令。

## 1. 统计（当前共 60 个插件、57 种来源类型、230 个插件工具）

| # | 插件 | 分类 | 默认 | 提供的来源类型 | 工具 | 说明 |
|---|---|---|---|---|---|---|
| 1 | 核心能力 `core` | core（锁定） | 开 | — | `remember` `notify_user` `read_file` `list_files` `list_activities` | 长期记忆、即时通知、授权目录内文本与 `.pdf / .docx` 简历文档读取、全系统与本机外部文件 Diff 足迹检索；不可关闭 |
| 2 | arXiv `arxiv` | source | 开 | `arxiv` | `arxiv_search` | 按分类/关键词轮询新论文 |
| 3 | RSS / Atom `rss` | source | 开 | `rss` | — | 任意公开 feed；读正文用 `web_fetch` |
| 4 | 日历（ICS）`calendar` | source | 开 | `calendar` | `calendar_upcoming` `calendar_search` | ICS 订阅；问答「接下来有什么安排」 |
| 5 | GitHub 仓库动态 `github` | source | 开 | `github` | `github_repo_releases` `github_repo_issues` | 轮询公开/私有仓库 Releases、Issues 与 PR（支持可选 Token 与重试/限流保护） |
| 6 | Hacker News `hackernews` | source | 开 | `hackernews` | `hn_top_stories` `hn_search` | 免 Key 追踪 HN 首页热门、Show HN / Ask HN 与关键词讨论 |
| 7 | Hugging Face 论文与模型 `huggingface` | source | 开 | `huggingface` | `hf_daily_papers` `hf_search_models` | 追踪 HF 每日精选论文、热门开源模型与数据集（支持可选 Token 与镜像地址） |
| 8 | 本地知识库（Obsidian）`obsidian` | source | 关 | `obsidian` | `notes_recent` `notes_search` `notes_read` | 离线监听本地 Obsidian/Markdown 目录增量变更，支持标签与双链检索（`realpathSync` 隔离） |
| 9 | YouTube 频道更新 `youtube` | source | 开 | `youtube` | `youtube_channel_videos` | 免 API Key 订阅 YouTube 频道（`UC...` / `@handle`）与播放列表公开 Atom Feed |
| 10 | Reddit 社区动态 `reddit` | source | 开 | `reddit` | `reddit_subreddit` `reddit_search` | 订阅指定 Subreddit 热门/最新/高分帖与关键词检索（支持可选 OAuth Token） |
| 11 | Notion 页面与数据库 `notion` | source | 关 | `notion` | `notion_search` `notion_read_page` `notion_query_database` | 通过 Integration Token 追踪 Notion 页面/数据库编辑更新与正文阅读 |
| 12 | 本地邮件归档 `mail_archive` | source | 关 | `mail_archive` | `mail_recent` `mail_search` | 离线解析本地 `.eml` / `.mbox` 归档（RFC 2047 解码、MIME 正文与附件提取） |
| 13 | 本地天气与气象提醒 `weather` | source | 开 | `weather` | `weather_forecast` | 免 Key 接入 Open-Meteo，支持每日预报与高低温/强降水/雷暴预警 |
| 14 | V2EX 技术社区 `v2ex` | source | 开 | `v2ex` | `v2ex_topics` | 追踪 V2EX 热门/最新/指定节点讨论，支持可选 API v2 Token |
| 15 | Todoist 待办事项 `todoist` | source | 关 | `todoist` | `todoist_tasks` `todoist_add_task` | 通过个人 API Token 追踪到期/逾期与项目待办，支持幂等重试新建任务 |
| 16 | 汇率与行情提醒 `finance_fx` | source | 开 | `finance_fx` | `fx_rates` `crypto_quote` | 免 Key 接入 Frankfurter 法币汇率与 CoinGecko 加密行情，支持阈值预警与换算 |
| 16b | A股行情与量化盯盘 `ashare` | source | 开 | `ashare` | `ashare_quote` `ashare_quant_analyze` `ashare_screen` | 免 Key 双源实时盘口（腾讯/东财主备）与前复权日K/60分K（腾讯/新浪主备），内置多因子量化打分、买卖区间/止盈止损价与波动率建议仓位提醒；严禁代客交易 |
| 17 | 高德地图 `amap` | source | 关 | `amap` | `amap_route` `amap_search_poi` `amap_geocode` | 官方 Web 服务 API：通勤路况拥堵预警、驾车/公交/步行路线、POI 检索与地理编码 |
| 18 | IMAP 实时邮箱 `imap_mail` | source | 关 | `imap_mail` | `imap_recent` `imap_search` | 原生 TLS IMAP 实时邮箱轮询，内置网易 163/126/Yeah/企业邮（含 `IMAP ID` 握手）、QQ、Gmail、Outlook 预设 |
| 19 | 滴答清单 `ticktick` | source | 关 | `ticktick` | `ticktick_tasks` `ticktick_add_task` | 官方 Open API（支持国内版 `dida365.com` 与国际版 `ticktick.com`），到期/逾期追踪与建任务 |
| 20 | 语雀知识库 `yuque` | source | 关 | `yuque` | `yuque_search` `yuque_read_doc` `yuque_repo_docs` | 语雀 REST API v2：知识库文档增量追踪、全文检索与 Markdown 正文阅读 |
| 21 | Linear 项目追踪 `linear` | source | 关 | `linear` | `linear_issues` `linear_create_issue` | Linear GraphQL API：指派/团队 Issue 追踪与新建 Issue |
| 22 | Raindrop.io 书签 `raindrop` | source | 关 | `raindrop` | `raindrop_bookmarks` `raindrop_add_bookmark` | Raindrop.io REST API：书签收藏轮询、标签/关键词检索与快速收藏 |
| 23 | Readwise 阅读与划线 `readwise` | source | 关 | `readwise` | `readwise_highlights` `readwise_reader_list` | Readwise REST API：同步划线笔记与 Reader 稍后阅读列表 |
| 24 | CalDAV 双向日历 `caldav` | source | 关 | `caldav` | `caldav_events` `caldav_create_event` | 标准 RFC 4791 CalDAV（兼容 iCloud / Nextcloud / Fastmail），支持日程轮询与写入 |
| 25 | 开源包与漏洞追踪 `npm_pypi` | source | 开 | `npm_pypi` | `package_info` `package_vulns` | 免 Key 追踪 npm / PyPI 新版本发布与 Google OSV.dev 已知 CVE/GHSA 漏洞 |
| 26 | 站点可用性与证书巡检 `uptime` | source | 开 | `uptime` | `uptime_check` | 免 Key 巡检公开站点 HTTP 存活、延迟、关键词与 HTTPS TLS 证书到期天数 |
| 27 | GitLab 仓库与流水线 `gitlab` | source | 关 | `gitlab` | `gitlab_merge_requests` `gitlab_issues` `gitlab_pipelines` | GitLab REST API v4（兼容自建实例）：追踪 MR、Issue、Release 与 CI 流水线 |
| 28 | Sentry 线上异常 `sentry` | source | 关 | `sentry` | `sentry_issues` `sentry_issue_detail` | Sentry REST API：监控项目未解决报错、按级别/事件数筛选与详情查询 |
| 29 | Jira 工单追踪 `jira` | source | 关 | `jira` | `jira_search` `jira_issue` | 兼容 Atlassian Cloud 与 Server/DC：JQL 工单轮询、检索与 ADF 正文解析 |
| 30 | 播客订阅 `podcast` | source | 开 | `podcast` | `podcast_search` `podcast_episodes` | 免 Key Apple Podcasts 搜索 + 标准 Podcast RSS 解析（时长、音频、Shownotes） |
| 31 | 学术前沿 `scholar_feeds` | source | 开 | `scholar_feeds` | `openreview_papers` `pubmed_search` | 免 Key 追踪 OpenReview 顶会论文（ICLR/NeurIPS/ICML）与 NCBI PubMed 文献 |
| 32 | 微信支付账单与 Beancount `personal_finance` | source | 关 | `personal_finance` | `finance_transactions` `finance_summary` | 离线解析微信支付导出 CSV 账单与 `.beancount` 复式记账本，支持大额告警与月度汇总 |
| 33 | Apple Health 健康归档 `apple_health` | source | 关 | `apple_health` | `health_summary` `health_metrics` | 离线流式解析 iOS 官方 `export.xml`，追踪步数、睡眠、静息心率与体重趋势 |
| 34 | Steam 游戏与特惠 `steam` | source | 开 | `steam` | `steam_app_details` `steam_news` `steam_recent_games` | 免 Key 追踪 Steam 折扣特惠与官方更新公告，可选 Key 查近期游玩时长 |
| 35 | 公开网页变更监控 `webpage_diff` | source | 开 | `webpage_diff` | `webpage_snapshot` | 标准 HTTP `ETag`/`Last-Modified` + 正文 SHA-256 指纹与差异比对（严格 SSRF 护栏） |
| 36 | 微信 / 企业微信 `wechat` | source | 关 | `wechat` | `wechat_recent` `wechat_search` | 本地聊天记录归档目录；个人微信无官方 API |
| 37 | 支付宝账单 `alipay` | source | 关 | `alipay` | `alipay_transactions` `alipay_summary` | 支付宝 CSV 账单；大额支出进收件箱 |
| 38 | Webhook 消息入口 `webhook` | channel | 开 | `webhook` `slack` `email` `wecom` `dingtalk` `ruliu` | — | 通用 JSON 推送 + 平台事件格式，每个实例独立 token |
| 39 | 飞书 / Lark `feishu` | channel | 开（需配置） | `feishu` | `feishu_list_chats` `feishu_read_messages` `feishu_send_message` `feishu_doc` `feishu_bitable` `feishu_sheet` | 长连接/轮询监听、发送、文档/多维表格/电子表格 |
| 40 | 钉钉开放平台 `dingtalk_app` | channel | 关 | `dingtalk_app` | `dingtalk_send` `dingtalk_todos` `dingtalk_create_todo` | 钉钉 OAuth2 待办追踪/创建 + HMAC-SHA256 加签群机器人消息 |
| 41 | 企业微信应用 `wecom_app` | channel | 关 | `wecom_app` | `wecom_send_message` `wecom_schedules` `wecom_robot_send` | 企业微信自建应用消息、日历日程轮询与群机器人通知 |
| 42 | Telegram Bot `telegram` | channel | 关 | `telegram` | `telegram_updates` `telegram_send_message` | 官方 Bot API：私聊/群组/频道消息轮询（支持白名单）与消息发送 |
| 43 | Slack 应用 `slack_app` | channel | 关 | `slack_app` | `slack_history` `slack_search` `slack_post_message` | 官方 Slack Web API：频道历史监听、工作区搜索与线程发消息 |
| 44 | 网页抓取与搜索 `web` | capability | 开 | — | `web_fetch` `web_search` | 抓正文、Tavily/Brave 搜索（需 key） |
| 45 | 引用与代码检索 `research` | capability | 开 | — | `citations_lookup` `github_search_code` | Semantic Scholar + GitHub（需 `GITHUB_TOKEN`） |
| 46 | 自进化（RSI）`evolution` | always-on | 开 | — | —（内部循环） | 调研 training-free RSI 方法，隔离 git 实验，产出待确认提案 |
| 47 | 铁路 12306 `rail12306` | source | 开 | `rail12306` | `rail_train_search` | 12306 公开余票查询与按席别订阅；购票跳官方 |
| 48 | 机票/酒店 `travel` | source | 开 | `flight_hotel` | `travel_search_links` `travel_price_feed_status` | 每日查价提醒 + 携程/Trip.com/美团直达；可选自建价格接口 |
| 49 | 美团外卖 `meituan` | source | 开 | `meituan` | `meituan_search_links` | 餐次提醒 + 美团外卖/搜索直达；不代下单 |
| 50 | 大众点评 `dianping` | source | 开 | `dianping` | `dianping_search_links` | 探店提醒 + 点评/美团搜索直达；不抓取点评 |
| 51 | 京东 `jd` | source | 开 | `jd` | `jd_browser_login` `jd_search` `jd_purchase_handoff` `jd_rush_cart` | 一键弹出本机浏览器扫码登录、免联盟密钥搜旗舰店单品、30 秒高频盯无货加货（`mode: "rush"`，加货自动加购并提醒付款，严禁代付款） |
| 52 | 淘宝 `taobao` | source | 开 | `taobao` | `taobao_browser_login` `taobao_search` `taobao_purchase_handoff` `taobao_rush_cart` | 一键弹出本机浏览器扫码登录、免淘宝客密钥搜旗舰店单品、30 秒高频盯无货加货（`mode: "rush"`，加货自动加入购物车并提醒付款，严禁代结算） |
| 53 | BOSS直聘 `boss` | source | 开 | `boss` | `boss_search` `boss_resume_match` `boss_apply_handoff` | 简历前置交互五维岗位匹配、定制打招呼语与职位搜索/投递接力；不自动海投 |
| 54 | 脉脉 `maimai` | source | 开 | `maimai` | `maimai_search` `maimai_resume_match` `maimai_outreach_handoff` | 简历前置交互五维机会匹配、内推破冰语生成与搜索接力；不自动群发 |
| 55 | 公开职位源 `jobs_feed` | source | 开 | `jobs_feed` | `jobs_public_search` `jobs_resume_match` `resume_status` `resume_save` | Remotive/Arbeitnow 免 Key 职位订阅、本地简历（PDF/Word/Markdown）解析存档与五维岗位匹配 |
| 56 | 在线文档 `office_docs` | capability | 开 | — | 35 个文档工具 | 块级在线文档读写、评论、大纲、版本与 Markdown/Word 导入导出 |
| 57 | 在线表格 `office_sheets` | capability | 开 | — | 37 个表格工具 | 多工作表、116 函数公式计算、条件格式、透视表、图表与 Excel/CSV 导入导出 |
| 58 | 在线演示 `office_slides` | capability | 开 | — | 28 个演示工具 | 幻灯片版式、形状/图表/动画编排与原生 `.pptx` 导入导出 |
| 59 | 办公云空间 `office_core` | capability | 开 | — | 7 个云空间工具 | 跨应用云空间目录树、全局检索、工作台产物转存与回收站管理 |

> 生活服务的 API 可行性、凭据与边界见 [`integrations.md`](./integrations.md)。

另有两个 **worker 内置**能力不计入插件：`finish_task`（交付/取消，必需）与任务预算护栏。
系统内部还有三种**合成来源**，用户不能直接创建：`digest`（每日摘要）、`manual`（一次性/定时任务）、`demo`（演示模式）。

来源观测方式：

- **轮询（poll）**：`arxiv`、`rss`、`calendar`、`github`、`hackernews`、`huggingface`、`obsidian`、`youtube`、`reddit`、`notion`、`mail_archive`、`weather`、`v2ex`、`todoist`、`finance_fx`、`ashare`、`amap`、`imap_mail`、`ticktick`、`yuque`、`linear`、`raindrop`、`readwise`、`caldav`、`npm_pypi`、`uptime`、`gitlab`、`sentry`、`jira`、`podcast`、`scholar_feeds`、`personal_finance`、`apple_health`、`steam`、`webpage_diff`、`wechat`、`alipay`、`dingtalk_app`、`wecom_app`、`telegram`、`slack_app`、`rail12306`、`flight_hotel`、`meituan`、`dianping`、`jd`、`taobao`、`boss`、`maimai`、`jobs_feed`。由 `timers` 表按固定间隔 + 抖动调度（其中 `ashare` 盯盘支持 60 秒轮询，`taobao / jd` 抢购 `mode: "rush"` 默认 30 秒、支持 15–600 秒高频盯加货轮询）；普通生活服务来源有 10–60 分钟的礼貌下限，避免对 12306/公开职位源高频请求。插件被停用后立即停止观测，数据与已收条目保留。
- **推送（push）**：`webhook`、`slack`、`email`、`wecom`、`dingtalk`、`ruliu`、`feishu`。每个来源实例有独立本地回调地址与 token，写入同一个收件箱。

## 2. 按场景看

| 你想让 Heron 做什么 | 需要开启的插件 | 典型来源配置 |
|---|---|---|
| 早晚通勤拥堵预警与路线查询 | 高德地图 | 免费 Web 服务 Key + 起点/终点 + 耗时预警阈值 |
| 实时收网易邮箱大师 / QQ / Gmail 新邮件 | IMAP 实时邮箱 | 选预设（如网易 163）+ 邮箱账号与 IMAP 授权码 |
| 钉钉 / 企业微信 / Telegram / Slack 双向收发 | 钉钉开放平台 / 企业微信应用 / Telegram Bot / Slack 应用 | 官方自建应用凭据或 Bot Token |
| 管每日待办、逾期提醒与随手建任务 | Todoist / 滴答清单 | 个人 API Token + 到期/逾期范围 |
| 追踪个人与团队文档知识库 | 本地知识库（Obsidian）/ Notion / 语雀 / Readwise / Raindrop | 本地 Vault 目录或官方 API Token |
| 双向同步苹果 iCloud / Nextcloud 日程 | CalDAV 双向日历 | CalDAV 日历地址 + 账号与应用专用密码 |
| 盯 AI 论文与生物医学文献 | arXiv + 学术前沿（OpenReview / PubMed）+ Hugging Face | 主题关键词 / 顶会 Venue |
| 追开源生态、CI 流水线与线上异常 | GitHub / GitLab / 开源包与漏洞（npm/PyPI+OSV）/ Sentry / Jira / Linear | 仓库或项目标识 + 可选 Token |
| 监控个人站点宕机、SSL 证书到期与网页变化 | 站点可用性与证书巡检 / 公开网页变更监控 | 公开网页 URL + 证书临期天数或关注关键词 |
| 追科技社区、播客、视频与游戏特惠 | Hacker News / Reddit / V2EX / YouTube / 播客 / Steam / RSS | 频道 / Subreddit / 节点 / 播客 RSS / AppID |
| 每日天气、换汇窗口与收支/健康复盘 | 本地天气 / 汇率与行情 / 支付宝账单 / 微信支付+Beancount / Apple Health | 城市 / 货币对 / 本地导出账单或 `export.xml` |
| A 股自选股与核心龙头多因子量化盯盘 | A股行情与量化盯盘 `ashare` | 免 Key 开箱即用；支持核心池或指定代码 + 信号评分阈值（只做买点/买卖价/仓位提醒，绝不代下单） |
| 旗舰店稀缺商品常驻抢购盯加货与自动加购提醒 | 淘宝 `taobao` / 京东 `jd`（`mode: "rush"`） | 本机浏览器扫码登录一次（免联盟 Key）+ 店铺名/商品关键词或直达链接 + 30 秒无货蹲守加货（放货瞬间自动加购并弹窗提醒，绝不自动付款） |
| 上传简历后常驻盯 BOSS 直聘与脉脉新岗 | BOSS直聘 `boss` + 脉脉 `maimai` + 公开职位源 `jobs_feed` | 先在对话中上传/粘贴简历生成 `RESUME.md`，再按匹配分阈值常驻盯岗与生成定制招呼语 |
| 让助理自己研究并改进自己 | 自进化（RSI） | 无需额外配置（需要 git 仓库） |

## 3. 新增插件如何接入

1. 在 `server/plugins/builtin/<id>.ts` 写一个 `PluginManifest`：`fields`（凭据配置）、可选 `source`（来源类型 + `fetch`）、`tools`（JSON Schema + `execute`）、`workerInstructions`（只注入使用该插件的 worker）、`chatHint`。可复用 `server/plugins/http-kit.ts` 获取统一的 SSRF、超时、退避重试与错误格式化能力。
2. 在 `server/plugins/registry.ts` 的 `BUILTIN_PLUGINS` 里注册，并同步更新 `server/types.ts`、`web/src/types.ts`、`server/connectors.ts`、`server/weekly.ts`、`web/src/monitor-config.ts` 与 `web/src/MonitorEditor.tsx`。
3. 需要常驻循环的插件实现 `onTick`；需要联动的配置变更实现 `onConfigChanged`。
4. 工具执行在控制面完成（凭据不出控制面），worker 只拿工具清单，调用经同一网关审计与预算护栏。


## 4. 已知边界（诚实说明）

- **个人微信**没有官方机器人 API：本插件只读本地导出的聊天记录，或通过**企业微信应用**（原生支持微信插件互通）与 Webhook 合规接入；不登录个人号、不逆向协议。
- **支付宝 / 微信支付 / Apple Health** 均无个人开放直连 API：只解析官方导出的 CSV 账单、Beancount 账本与 `export.xml` 健康归档，全程离线、不读取账户密码。
- **没有**：shell 执行、绕过验证码/反爬的封闭 App 抓包、浏览器自动化。
- 检索仍是 `LIKE`/关键词级；多词语义检索未实现。
