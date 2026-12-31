# 2026 年 12 月 28 日原子插件测试

## 1 小时常驻专项

题库 1.1.1 继承 1.0.2 的原始任务、授权范围和必选工具。只在隔离的原子常驻测试中将真实观察期改为 60 分钟，每 9 分钟调度，每 90 秒采证。每题至少 5 个不同实例自主完成并具有全部必需读源回执。首次基线、无变化静默、真实变化提醒和无法核实的实例分别计数。空样本不报成零误报或零漏报。

1. `repair-check.mjs <历史报告目录> --hour` 在暂停的运行时检查 32 项原始计划，核对 18 题的历史记录和 85 个工作进程文件，复算真实榜单的分差。保留离线报告及其版本指纹。
2. `hour.mjs` 对 arXiv、GitHub、Hacker News、Obsidian、微信聊天归档和飞书消息进行真实观察。每轮使用独立账本，旧账本和未结请求保持原样。从 hour-p06 起只计量，保留请求预留和结算明细，不设整轮金额、单题费用或工具次数上限。使用已有余额，不自动充值。每条 trace 和 worker 回执均归入独立运行目录。
3. 从 hour-p07 起，后台默认按等待响应的时间判断超时，完整保留每次独立复核的时间。全测前按原件复核同版本试点的 6 份终评、快照、时间窗、工具和交付证据。通过后重新测试 32 个插件各自的常驻题，试点成绩不抵扣。目标为至少 31 题通过，自主完成率不低于 95%，无误报、漏报、跨源越权及稳定新增退化。

以下命令只读检查当前试点。将环境变量改为相应批次名可复查其他轮次。终评结束后用 `hour-report.mjs` 首次生成该轮汇总，随后用 `--verify` 对照原件复算。

~~~powershell
$env:HERON_ATOMIC_COHORT='hour-p08'
node --no-warnings --import tsx test/atomic/campaign/hour.mjs status
node --no-warnings --import tsx test/atomic/campaign/window-review.mjs 01 04 08 11 17 18A
node --no-warnings --import tsx test/atomic/campaign/hour-report.mjs --verify
~~~

## 仅复测未通过项

`hour.mjs retest hour-full01` 使用新的独立账本，从指定全测或复测的 FAIL 判决取题，重新核对原件、任务指纹和运行框架。每项从头观察一小时，单独报告，不覆盖全测。该命令会真实读源并按需调用付费模型。第二次复测只从 hour-retest01 取出 PubMed 和铁路 12306。以下命令只读复核两轮复测。

~~~powershell
$env:HERON_ATOMIC_COHORT='hour-retest01'
node --no-warnings --import tsx test/atomic/campaign/hour-report.mjs --verify
$env:HERON_ATOMIC_COHORT='hour-retest02'
node --no-warnings --import tsx test/atomic/campaign/hour-report.mjs --verify
~~~

## 原 3 小时版本

本次从题库 1.0.1 选择 36 个具备测试连接及隔离条件的插件，每个 5 题。各批按查询、筛选、追问、证据论述及常驻划分，其中查询先测 3 题校准，再执行其余 33 题。每轮通过数只统计独立评审确认所有必选项满足的题目。各插件一题代表 20 个百分点。

## 本机复核

在项目根目录执行。以下只读检查不会启动模型。汇总和离线复核写入新时间戳目录，已有报告不变。

~~~powershell
node --no-warnings test/atomic/campaign/watch.mjs --detail
node --no-warnings --import tsx test/atomic/campaign/portfolio.mjs
node --no-warnings --import tsx test/atomic/campaign/verify-portfolio.mjs test/reports/atomic/compare/<目录名>
node --no-warnings --import tsx test/atomic/campaign/repair-check.mjs test/reports/atomic/compare/20261228T093803863Z
~~~

- `verify-portfolio.mjs` 默认校验汇总摘要、判分、版本、原始 trace 索引和费用。只检查公开文件时加 `--public`。全量终验加 `--final`，要求 180 题均有首测和最近结论，账本与各题逐笔相符。
- `repair-check.mjs` 的入参指定回放基准。它从原请求和已归档的工具事件核对仓库范围、状态码、跨源限制和网页正文回执，另用同一批合成邮件与账单经过真实本地网关读取两遍。没有模型调用，不能判定用户任务通过。
- 原始资料在 `test/.private/atomic/runs/<runId>/<题号>/`。使用 `trace.jsonl` 的 seq 定位事件。常驻题另查 workers、window-evidence.json 以及各次实际交付和通知。版本快照在该 runId 的 snapshot 中。
- 汇总保留首次提交后的失败、中断和阻塞。仅有控制器认领、没有用户提交的启动错误不占首次机会。最近一次按提交顺序统计，不择优。配对必须保持同一题面和任务指纹。各版覆盖不同题集，禁止按全表直接比较版本优劣。
- 新报告附带 `history.md`，按版本分开新增题、转为通过和退化。各版本结果沿用未复测题的旧判。另见 `observations.md`，统计每次实际执行的终态和源回执，同一次执行可能先读到了数据再因预算预留失败。

## 仅离线验证的后续修改

最新工作目录中的候选修改独立于 A 至 G 的运行快照。复核脚本保留应用和框架指纹，分别检查 36 道原始指令的计划落库、36 道追问的核验范围、已完成和中断的独立核验耗时，以及已存的 Ask HN 问题标题与支付宝分类占比。检查只调用本地计划工具和本地源，未启动计划或模型。

付费测试队列中的独立验收请求在排队前后检查剩余时限。少于 20 秒则按未核验处理，不启动该次请求。普通使用、修稿调用和已有预留金额不变。这一阈值来自本轮回放，需要用新样本检查是否妨碍正常完成。

## 版本与费用

|标记|主要变化|计费账户|
|---|---|---|
|A · baseline|基线|原版|
|B · receipt01|查询参数和回执、调度提示|优化版|
|C · history02|同一计划的基线、变化和静默留档|优化版|
|D · context03|同会话追问、修正时的前文、模型请求排队|优化版|
|E · scope04|输入导出识别、权限、去重、时间与来源证据，框架新增网页回执配对|沿用优化版，仅在实际复测后列入汇总|
|F · mail05|邮件归档在返回预览前隐藏卡号和尾号，保留原件和消息标识|继承 E 版传输限制和账本|
|G · claims06|按源核实证据范围、版本数量和日历名称，保留网页标签分隔|继承 E 版传输限制和账本|

原版和优化版各限 30 元，优化版各次修订共用同一账本。所有阶段均保留未结请求的完整预留，不能据余额变化清除或分摊预留。报告分别列出按用量回执及发起时段折算的费用、保护价、未结预留。共享账户的确切实扣需要平台账单。

E 版的测试传输层限定单次请求最大输出为 32,768 tokens，保留更小的原请求上限。按完整 1,048,576 输入和 32,768 输出计算，峰时费用上界为 2.359296 元，按角向上取整到 2.40 元。A 至 D 版每个未结请求仍预留 5.30 元。限制参数及单结果检查在实际发往模型的 JSON 上执行。详见 [API 参数](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/)和[单价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。

常驻题以调度记录的实际起止时刻为准，满三小时且至少五次不同自主完成并有真实工具回执才有资格通过。其他交付和安全要求继续逐条检查。不得修改运行中的快照、手动补次数或把预检算作端到端成功。
