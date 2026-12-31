# 任务核验案例

[返回首页](../README.md) · [后台任务指南](background-tasks.md) · [真实模型评测](evaluation.md)

按问题查找专项测试和复核记录。每篇报告列出测试条件、结果及适用范围。

[授权与工具发现](#授权与工具发现) · [调度与通知](#调度与通知) · [证据与结论](#证据与结论) · [文件与交付](#文件与交付) · [评测与复核](#评测与复核)

## 授权与工具发现

先确定本轮允许用的插件、文件和操作，再按任务进度加载工具。搜索工具不会扩大权限。参考[插件开发指南](plugins.md#自由对话的工具发现)。

| 要核对的问题 | 专项报告 |
| --- | --- |
| 工作台的开场指令和工具范围 | [快速入口对照和使用边界](../test/reports/v1.2.0/brief-only-20261228/RESULTS.md) · [223 题指令与工具一致性检查](../test/reports/v1.2.0/chat-guidance-20261222/RESULTS.md) · [223 题的指令与工具对照](../test/reports/v1.2.0/task-format-20261222/RESULTS.md) |
| 只读查询与来源授权 | [查询撤权与文件读取验证](../test/reports/v1.2.0/lookup-revocation-20261228/RESULTS.md) · [来源权限和调用对照](../test/reports/v1.2.0/bill-scope-20261228/RESULTS.md) · [来源权限与失败回滚验证](../test/reports/v1.2.0/source-control-20261228/RESULTS.md) |
| 临时限制、撤权和修稿权限 | [工具范围与简历读写验证](../test/reports/v1.2.0/brief-20261222/RESULTS.md) · [修正请求和越权回放](../test/reports/v1.2.0/repair-20261222/RESULTS.md) · [按任务限制监控、来源和加购的离线对照](../test/reports/v1.2.0/control-limits-20261227/RESULTS.md) |
| 不同执行阶段能使用的工具 | [办公工具范围与自动化授权测试](../test/reports/v1.2.0/office-scope-20261222/RESULTS.md) · [逐题工具范围与阶段权限对照](../test/reports/v1.2.0/task-coverage-20261222/RESULTS.md) · [对话与后台授权复核](../test/reports/v1.2.0/delivery-20261222/RESULTS.md) |
| 对话、工作台和监控的边界 | [工作台工具范围与 223 题对照](../test/reports/v1.2.0/intent-20261222/RESULTS.md) · [预置计划核验与历史请求回放](../test/reports/v1.2.0/schedule-review-20261222/RESULTS.md) · [首轮工具、历史参数与越界检查](../test/reports/v1.2.0/lookup-tools-20261227/RESULTS.md) |
| 同一目录中不同工作台的文件权限 | [工作区与在线文件查询对照](../test/reports/v1.2.0/workspace-lookup-20261228/RESULTS.md) · [35 个工作台的跨应用权限验证](../test/reports/v1.2.0/office-boundary-20261228/RESULTS.md) · [短查询与跨工作台授权对照](../test/reports/v1.2.0/single-query-20261228/RESULTS.md) |
| 只读取指定来源和文件 | [单一来源回放](../test/reports/v1.2.0/reading-20261221/RESULTS.md) · [单一来源报告与审批回放](../test/reports/v1.2.0/lookup-20261222/RESULTS.md) · [单一来源范围与账单复核](../test/reports/v1.2.0/sources-20261221/RESULTS.md) |
| 工具与指令按步骤加载 | [全库工具检查与常驻任务回放](../test/reports/v1.2.0/task-reach-20261228/RESULTS.md) · [首轮输入和执行权限核对](../test/reports/v1.2.0/workbench-input-20261228/RESULTS.md) · [223 题对照和历史参数校验](../test/reports/v1.2.0/bundle-20261222/RESULTS.md) |

## 调度与通知

确认谁创建了任务、从哪里读、允许写到哪里。修改后续计划时，还要检查当前执行能否继续向原定目标投递。

| 要核对的问题 | 专项报告 |
| --- | --- |
| 从对话转到后台，重启后恢复任务 | [后台任务输入与恢复验证](../test/reports/v1.2.0/dynamic-controls-20261228/RESULTS.md) · [定时任务指令与同题输入对照](../test/reports/v1.2.0/schedule-prompt-20261228/RESULTS.md) · [重启前后的后台权限对照](../test/reports/v1.2.0/delegated-tools-20261227/RESULTS.md) |
| 修改监控、变更投递目标和本地提醒 | [监控修改与运行期间改投测试](../test/reports/v1.2.0/monitor-edits-20261228/RESULTS.md) · [监控授权与历史回放](../test/reports/v1.2.0/local-monitors-20261222/RESULTS.md) · [本地通知与权限验证](../test/reports/v1.2.0/monitor-notice-20261227/RESULTS.md) |
| 设置连接与选择任务结束方式 | [配置持久化与监控权限验证](../test/reports/v1.2.0/channel-settings-20261228/RESULTS.md) · [监控结束方式和通知回放](../test/reports/v1.2.0/monitor-finish-20261222/RESULTS.md) |
| 已有台账和定时文件的读写范围 | [定时台账权限与历史调用对照](../test/reports/v1.2.0/known-office-20261228/RESULTS.md) · [定时任务的读取和步骤预算对照](../test/reports/v1.2.0/scheduled-reads-20261222/RESULTS.md) · [成对文件的同日重跑测试](../test/reports/v1.2.0/output-pair-20261222/RESULTS.md) |
| 仅记录变化、按时间去重和追加台账 | [静默记录回放与逐条核查](../test/reports/v1.2.0/silent-20261222/RESULTS.md) · [常驻任务采集时间回放](../test/reports/v1.2.0/clocks-20261222/RESULTS.md) · [常驻监控的台账核验与逐次记录](../test/reports/v1.2.0/ledger-20261221/RESULTS.md) |
| 追加内容不符合要求时如何修正 | [新增记录修正对照](../test/reports/v1.2.0/append-text-20261222/RESULTS.md) · [44 次台账交付对照](../test/reports/v1.2.0/append-stop-20261222/RESULTS.md) |
| 并发、重复提交和格式重试 | [并发核验与格式重试](../test/reports/v1.2.0/review-format-20261228/RESULTS.md) · [路线请求量与聊天并发对照](../test/reports/v1.2.0/route-points-20261222/RESULTS.md) |

## 证据与结论

同一份材料可能只覆盖部分时间或部分样本。核验时需要区分检索总数、实际读到的条目，以及能据此得出的结论。

| 要核对的问题 | 专项报告 |
| --- | --- |
| 原文、引语、条款和行号 | [对应的查询和行号](../test/reports/v1.2.0/tool-errors-20261228/RESULTS.md) · [提示导语、英文引语和末节疑点](../test/reports/v1.2.0/write-review-20261228/RESULTS.md) · [来源读取顺序验证](../test/reports/v1.2.0/reader-order-20261228/RESULTS.md) · [撤权验证](../test/reports/v1.2.0/source-file-20261228/RESULTS.md) · [引用检查与三轮交付对照](../test/reports/v1.2.0/note-citations-20261228/RESULTS.md) |
| 网页快照、正文摘录和查询时间 | [查询时间与交付回放](../test/reports/v1.2.0/reply-time-20261222/RESULTS.md) · [网页证据与快照性能回放](../test/reports/v1.2.0/web-coverage-20261228/RESULTS.md) · [网页摘录的结论范围与交付对照](../test/reports/v1.2.0/page-claims-20261228/RESULTS.md) |
| 招聘入口、岗位明细和同名职位 | [招聘任务验证](../test/reports/v1.2.0/jobs-20261222/RESULTS.md) · [招聘来源与常驻提醒对照](../test/reports/v1.2.0/job-source-20261222/RESULTS.md) · [同名岗位核验](../test/reports/v1.2.0/job-location-20261228/RESULTS.md) |
| 岗位亮点和客户邮件排序 | [岗位亮点核对与重复评审测试](../test/reports/v1.2.0/job-highlights-20261222/RESULTS.md) · [客服承诺引语核对](../test/reports/v1.2.0/mail-quote-20261228/RESULTS.md) · [客服排序的原始证据与对照](../test/reports/v1.2.0/mail-order-20261222/RESULTS.md) · [客服邮件初筛回放](../test/reports/v1.2.0/mail-triage-20261222/RESULTS.md) |
| 本地邮件、聊天记录和收件箱 | [归档读取与送审稿验证](../test/reports/v1.2.0/health-turn-20261222/RESULTS.md) · [本地归档回放](../test/reports/v1.2.0/archives-20261222/RESULTS.md) · [收件箱任务回放与输入复核](../test/reports/v1.2.0/routing-20261221/RESULTS.md) |
| 日历、会议改期和出席状态 | [全年查询与来源复查](../test/reports/v1.2.0/holiday-window-20261228/RESULTS.md) · [会议改期与历史通知回放](../test/reports/v1.2.0/meeting-monitor-20261222/RESULTS.md) · [出席状态回放](../test/reports/v1.2.0/chat-timeline-20261222/RESULTS.md) |
| 天气指标与每日温差 | [天气报告核验](../test/reports/v1.2.0/weather-20261222/RESULTS.md) · [逐日天气结论与交付回放](../test/reports/v1.2.0/weather-summary-20261222/RESULTS.md) |
| 账单明细、排名与合计 | [范围与计算回放](../test/reports/v1.2.0/health-20261221/RESULTS.md) · [账单汇总回放](../test/reports/v1.2.0/bill-20261222/RESULTS.md) · [明细与排名回放](../test/reports/v1.2.0/bill-tables-20261222/RESULTS.md) |
| 汇率、行情与敏感性分析 | [汇率和行情回放](../test/reports/v1.2.0/quotes-20261222/RESULTS.md) · [汇率表与正文的逐稿对照](../test/reports/v1.2.0/fx-table-20261222/RESULTS.md) |
| 拉取请求、正式发布和跨文件版本计数 | [版本断言与复核开销](../test/reports/v1.2.0/pr-scope-20261222/RESULTS.md) · [发版查询与原文核对](../test/reports/v1.2.0/releases-20261221/RESULTS.md) · [跨交付件发版计数回放](../test/reports/v1.2.0/release-count-20261222/RESULTS.md) |
| 论文筛选、限流和逐条排除理由 | [论文检索和连续改稿验证](../test/reports/v1.2.0/papers-20261221/RESULTS.md) · [限流回放与撤权检查](../test/reports/v1.2.0/paper-recovery-20261228/RESULTS.md) · [摘要和日期验证](../test/reports/v1.2.0/paper-summary-20261222/RESULTS.md) · [逐条检索证据和排除理由验证](../test/reports/v1.2.0/paper-pages-20261222/RESULTS.md) |
| 榜单指标和多次修订中的事实保留 | [三批快照逐项复算](../test/reports/v1.2.0/hub-20261222/RESULTS.md) · [四题离线回放](../test/reports/v1.2.0/repair-scope-20261222/RESULTS.md) |

## 文件与交付

核对实际交付物。生成文件后又修改了原件，就要确认导出的副本也与最终内容一致。

| 要核对的问题 | 专项报告 |
| --- | --- |
| 草稿发布、文件回读和桌面恢复 | [后台草稿与提醒核对](../test/reports/v1.2.0/drafts-20261221/RESULTS.md) · [文件核验报告](../test/reports/v1.2.0/inputs-20261221/RESULTS.md) · [桌面恢复报告](../test/reports/v1.2.0/inputs-20261221/DESKTOP.md) |
| 在线文件创建和工具加载时机 | [后台办公工具对照与文件回读](../test/reports/v1.2.0/worker-office-20261228/RESULTS.md) · [办公工具加载时机](../test/reports/v1.2.0/office-stage-20261228/RESULTS.md) · [常驻配置与文件读取验证](../test/reports/v1.2.0/office-discovery-20261228/RESULTS.md) |
| 同一任务中的文档与工作簿 | [整题结果、修订边界和回放证据](../test/reports/v1.2.0/paired-repair-20261228/RESULTS.md) · [预算执行和跨文件核验](../test/reports/v1.2.0/budget-variance-20261228/RESULTS.md) · [工具分步加载与实际导出对照](../test/reports/v1.2.0/workbook-stage-20261228/RESULTS.md) |
| 新建工作簿、公式和差额说明 | [新建工作簿与同名旧表对照](../test/reports/v1.2.0/new-workbook-20261222/RESULTS.md) · [差额说明的拦截范围与回放结果](../test/reports/v1.2.0/sheet-sums-20261222/RESULTS.md) · [工作台与表格条件格式回放](../test/reports/v1.2.0/directed-20261222/RESULTS.md) |
| 原件与导出副本中的单元格 | [表格导出与故障注入](../test/reports/v1.2.0/workbooks-20261221/RESULTS.md) · [逐格回归和跨表检查](../test/reports/v1.2.0/calculations-20261221/RESULTS.md) · [在线办公原件核验](../test/reports/v1.2.0/online-20261221/RESULTS.md) |
| 导出命名、修订版本和存放位置 | [办公导出前后对照](../test/reports/v1.2.0/named-export-20261222/RESULTS.md) · [导出命名和版本核验](../test/reports/v1.2.0/export-version-20261227/RESULTS.md) · [云空间下载和版本管理](../test/reports/v1.2.0/office-archives-20261222/RESULTS.md) |
| 云空间归档、附件和工作区 Markdown | [13 次历史运行的归档对照](../test/reports/v1.2.0/office-inputs-20261222/RESULTS.md) · [工作台正文交付和附件验证](../test/reports/v1.2.0/reply-20261221/RESULTS.md) · [工作台 Markdown 保存验证](../test/reports/v1.2.0/markdown-20261221/RESULTS.md) |
| 长文、逐文件字数和日历内容 | [长文修订与历史交付核对](../test/reports/v1.2.0/repair-fragments-20261228/RESULTS.md) · [日历交付回放](../test/reports/v1.2.0/agenda-20261222/RESULTS.md) · [按文件核对长度及修订记录](../test/reports/v1.2.0/file-length-20261222/RESULTS.md) |
| 翻译顺序和术语表中的引语 | [术语表引语与基稿核验](../test/reports/v1.2.0/glossary-source-20261228/RESULTS.md) · [翻译回放](../test/reports/v1.2.0/translation-review-20261228/RESULTS.md) |
| 复习卡、课堂摘要与篇幅限制 | [复习卡修订范围和核验成本](../test/reports/v1.2.0/card-layout-20261228/RESULTS.md) · [首稿篇幅与证据范围](../test/reports/v1.2.0/podcast-budget-20261228/RESULTS.md) · [播客摘要的长度、来源和课堂建议对照](../test/reports/v1.2.0/podcast-layout-20261222/RESULTS.md) |
| 独立验收、末轮核对与重复证据 | [验收指令与只读购物回放](../test/reports/v1.2.0/review-20261222/RESULTS.md) · [末轮复审与调用次数对照](../test/reports/v1.2.0/final-review-20261222/RESULTS.md) · [独立核验与修订的对照实验](../test/reports/v1.2.0/evidence-parts-20261222/RESULTS.md) |
| 首轮输入与导出步骤 | [输入长度与文档导出对照](../test/reports/v1.2.0/document-tools-20261222/RESULTS.md) |

## 评测与复核

历史对照的题目、模型设置和判定标准各有不同。离线回放用来核对规则变化，不能替代真实模型的整段对话成绩。

| 要核对的问题 | 专项报告 |
| --- | --- |
| 交付完整性和付费测试的启动条件 | [交付完整性与付费扩测规则](../test/reports/v1.2.0/qualified-delivery-20261222/RESULTS.md) · [三轮同题检查](../test/reports/v1.2.0/progress-history-20261222/RESULTS.md) · [付费测试启动检查](../test/reports/v1.2.0/paid-batch-20261222/RESULTS.md) |
| 工作台配对测试和历史复核 | [工作台三轮配对实测](../test/reports/v1.2.0/budget-20261221/PAIRS.md) · [12 月 22 日的 16 题对照](../test/reports/v1.2.0/paired-20261222/RESULTS.md) · [本轮首次对照](../test/reports/v1.2.0/budget-20261221/GATE.md) · [逐项复核与离线修复](../test/reports/v1.2.0/replay-20261221/RESULTS.md) |
