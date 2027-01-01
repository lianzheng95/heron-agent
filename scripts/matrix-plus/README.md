# Heron 跨轮评测

[题库与验证记录](../../test/reports/v1.2.0/matrix-plus-20261231/README.md) · [按插件、工作台浏览](../../test/reports/v1.2.0/matrix-plus-20261231/TASKS.md)

## 插件专项复测

[450 题配对、45 道长对话及费用](../../test/reports/plugin-retest-20270101/README.md) · [88 道原失败题的逐题复盘](../../test/reports/plugin-retest-20270101/CASES.md)

`pluginfix` 按题库层级选取全部插件题。`pluginrecap` 从原 415 题中取所有至少五轮的插件题，每个插件一道，固定 45 道。两组各用独立服务端快照，工具隔离、思考设置、首评规则和严格评分均与 `production` 一致。人工归因仅供报告使用，模型和评审都不读取这些标签。

只使用仓库中的公开文件即可运行 `node scripts/matrix-plus/verify-plugin-report.mjs`，核对通过率、配对变化、工具召回、缓存比例及失败清单。

本地已有原始运行记录时，以下第一条命令离线核对历史 450 道插件题的指标、题库摘要、退步清单和全部 88 条诊断。第二条命令核验两组实测完整性，生成单独报告。原始回执和授权账本不随仓库发布。

```powershell
node --import tsx scripts/matrix-plus/plugin-report.mjs --expanded --check-baseline
node --import tsx scripts/matrix-plus/plugin-report.mjs --expanded --recap
```

## 本轮补测与复测

本次以 production 的冻结快照续测。原断点 323 题完成、320 题评分，保留全部已评分记录。补测仅执行该组缺失的 507 题，评审补齐 510 题。无效评分另存，同一答案仅接受第一份符合字段要求的评分。中间实验组保留原进度。

两次复测分别使用 followup 和 statuscheck 独立目录及服务端快照，沿用默认推理、原题、工具隔离和评分规则。第一次覆盖六类插件，网页快照第 6 题当时仍缺有效首评，未纳入这次复测。第二次选取其中三个插件，完整复测 30 题。任何复测成绩都不覆盖原始数据。

已有完整本地记录时，可离线更新发布报告。保留原始 checkpoint.json，不要用新进度覆盖旧断点。

```powershell
node --import tsx scripts/matrix-plus/report.mjs --expanded --followup
node --import tsx scripts/matrix-plus/comparison.mjs production
node --import tsx scripts/matrix-plus/completion.mjs
node --import tsx scripts/matrix-plus/dashboard.mjs --expanded --paired
```

逐题配对与断点一致性也可只凭公开报告运行 completion.mjs 核验。交互看板的展开项只包含测试题干、工具名、受限状态和分数。

## 离线运行

在项目根目录执行。第一条校验注册表、旧题快照、唯一编号与各组数量，使用模拟工具回执检查报价、签批和排期。第二条用 Runtime 实例化会话、授权工具并准备隔离材料，不生成回答。第三条对新增题再使用实际工作区文件读取工具，把回执传给后续轮次。此处使用占位答复，不向模型发送请求。第四条用一正一误的成对答案验证结论检查，第五条运行专项单测。

```powershell
node --import tsx scripts/matrix-plus/audit.mjs --export
node --import tsx scripts/matrix/run.mjs dry '^.' --expanded
node --import tsx scripts/matrix/run.mjs dry '^(?:[pw]-.+-(?:[6-9]|10)|f-[K-T])$' --expanded --trace-files
node --import tsx scripts/matrix-plus/contradictions.mjs --export
node --import tsx --test test/engineering/turn-evidence.test.ts test/engineering/delivery-values.test.ts
```

本机保留旧版完整原始回执时，可用 `node --import tsx scripts/matrix-plus/replay.mjs --export` 扫描旧回答。回放只统计可能触发检查的轮次，固定旧答案，假设原工具可用。它不会生成新答案或改写旧评分。只有实际执行时才会进一步检查现行权限、当前工具阶段和全部已调用工具是否只读。

## 公开只读源预检

`node --import tsx scripts/matrix-plus/probe.mjs --public` 直接调用固定的 21 个公开查询，禁用模型生成。调用使用隔离目录，不使用个人连接。公开报告仅记录时间、耗时、状态和结果摘要哈希。检查不能证明答复完整、结果足够或 Agent 自动选择了正确工具。不要在服务方给出的限流窗口内重复探测。

另有一组隔离回放用于检查新加的预算、报销和模型目录数字规则。命令逐条读取各版已经写完的对话，按记录中出现的工具模拟可用范围，把历史工具输出截到 1,600 字。一次测试中的同一题若另有试跑，会分别计入回放记录数。导出内容只列版本摘要、计数、触发的题号和轮次，不发送外部请求。并非每条回放都满足这些检查的前置条件，未触发不等于回答正确。

```powershell
node --import tsx scripts/matrix-plus/receipt-audit.mjs --expanded --export
node --import tsx --test test/engineering/expense-scope.test.ts test/engineering/receipt-scope.test.ts test/engineering/turn-evidence.test.ts test/engineering/delivery-values.test.ts test/engineering/conversation-state.test.ts
```

## 中断与续测

若服务返回余额不足，可用 `node --import tsx scripts/matrix/meter.mjs --expanded --availability` 对已注册的官方连接作一次只读检查。命令仅显示本批账本使用情况和服务商的可用标记，不请求推理，不显示账户余额或密钥。标记为真也不能保证余额足够覆盖剩余费用。

已有账本支持断点续测。每个版本的任务记录只有写完所有轮次后才进入评分。中断对话在隔离目录另存，未完题从开始重跑，已落盘的失败不能重抽。单独重跑评审只会补未评题，带轮次参数时使用对应的独立目录。保持首次运行的服务端副本、题库、评分提示和原账本。遇到余额不足，先等待原账户恢复。GitHub 仓库请求在公开核心配额重置后补跑，已经计入的限流结果不替换。关闭思考版的仓库题按配额先执行了旧题中的前 15 道。

中途可执行以下离线命令，发布独立的断点数据和各版均已评分的同题对照。未跑完的版本无法生成全量成绩。断点文件含分数、工具名和统计量，不含工具输入、原始回答、账户和密钥。

```powershell
node --import tsx scripts/matrix-plus/report.mjs --expanded --checkpoint
node --import tsx scripts/matrix-plus/checkpoint.mjs --expanded
node --import tsx scripts/matrix-plus/dashboard.mjs --expanded --checkpoint
```

## 付费评测

沿用 [原评测的隔离与预算机制](../matrix/README.md)。扩展集使用独立账本。本批获批总上限为 ¥160，只适用于这批测试。新一批需要新的授权、账本和独立结果目录。运行、评分、复测共享额度。执行前保留优化前的 control 服务端快照。每组首次运行会冻结对应代码。不要将未跑完的组和其他组拼接，也不要合并多次最优答案。

```powershell
node --import tsx scripts/matrix/run.mjs control '^.' --expanded --live
node --import tsx scripts/matrix/evaluate.mjs control --expanded --live
node --import tsx scripts/matrix/run.mjs trial '^(?:p-.+-[1-5]|p-(?:core|weather|github|podcast|steam|calendar|personal_finance|travel|webhook|office_docs|taobao|boss)-(?:[6-9]|10)|f-[K-T])$' --expanded --live
node --import tsx scripts/matrix/evaluate.mjs trial --expanded --live
node --import tsx scripts/matrix/run.mjs candidate diagnostic --expanded --live
node --import tsx scripts/matrix/evaluate.mjs candidate --expanded --live
node --import tsx scripts/matrix/run.mjs verified without-github --expanded --live
node --import tsx scripts/matrix/run.mjs verified github --expanded --live
node --import tsx scripts/matrix/evaluate.mjs verified --expanded --live
node --import tsx scripts/matrix/run.mjs refined '^(?:p-(?:weather-5|core-(?:3|5|7|8|10)|finance_fx-(?:6|7)|calendar-5|podcast-4|steam-5|alipay-5|ashare-5|apple_health-6|personal_finance-10|web-5)|w-(?:consulting-5|finance-ops-10|marketing-7|teaching-10|translation-10|legal-1)|f-(?:K|O))$' --expanded --live
node --import tsx scripts/matrix/run.mjs refined without-github --expanded --live
node --import tsx scripts/matrix/run.mjs refined github --expanded --live
node --import tsx scripts/matrix/evaluate.mjs refined --expanded --live
node --import tsx scripts/matrix/run.mjs production '^(?:p-(?:weather-5|feishu-(?:1|4|5)|wecom_app-5|meituan-(?:3|6)|travel-2|rss-1|ashare-3|webpage_diff-3|wechat-5|research-6|jd-5|core-(?:3|5|7|8|10)|finance_fx-(?:6|7)|calendar-5|podcast-4|steam-5|alipay-5|ashare-5|apple_health-6|personal_finance-10|web-5)|w-(?:consulting-5|finance-ops-10|marketing-7|teaching-10|translation-10|legal-1|finance-research-5|ai-frontier-3|always-on-2)|f-(?:K|O))$' --expanded --live
node --import tsx scripts/matrix/run.mjs production without-github --expanded --live
node --import tsx scripts/matrix/run.mjs production github --expanded --live
node --import tsx scripts/matrix/evaluate.mjs production --expanded --live
node --import tsx scripts/matrix/run.mjs followup '^p-(?:(?:rss|webhook|hackernews|huggingface|weather)-(?:[1-9]|10)|webpage_diff-(?:[1-57-9]|10))$' --expanded --live
node --import tsx scripts/matrix/evaluate.mjs followup --expanded --live
node --import tsx scripts/matrix/run.mjs statuscheck '^p-(?:rss|webhook|huggingface)-(?:[1-9]|10)$' --expanded --live
node --import tsx scripts/matrix/evaluate.mjs statuscheck --expanded --live
node --import tsx scripts/matrix/evaluate.mjs production --expanded --live --round=2
node --import tsx scripts/matrix/evaluate.mjs production --expanded --live --round=3
node --import tsx scripts/matrix-plus/report.mjs --expanded
node --import tsx scripts/matrix-plus/agreement.mjs --expanded
node scripts/matrix-plus/comparison.mjs verified
node scripts/matrix-plus/comparison.mjs refined
node scripts/matrix-plus/comparison.mjs production
node --import tsx scripts/matrix-plus/dashboard.mjs --expanded
node --import tsx scripts/matrix-plus/dashboard.mjs --expanded --production
```

trial 用 panels.mjs 中的固定筛选式，覆盖旧版插件题、部分新增插件题与新增自由任务。在运行 candidate 前须先运行并评分 trial 和原有 415 道基线题。candidate 诊断组根据上述记录筛选，包含历史退步题、已暴露的错误和额外验证项。筛选不以这组新回答的成绩为依据。verified、refined 和 production 按 GitHub 仓库接口的配额窗口分别拆成两段。各版只保留同一份冻结服务端、同一组评分，补齐时跳过本版已完成的题。refined 先跑 24 题，production 先跑 40 题。control 和 verified 沿用历史评测的关闭思考设置。refined 只对复杂请求使用默认推理。production 不覆盖 Heron 的默认推理等级。各版本之间还有回执与提示变动，不能将全部差异归因于是否开启推理。评分命令可加 `--follow` 随已完成任务评分，空闲五分钟退出，之后可重启命令补齐缺项。只有同一版 830 道题都已独立评分，报告器才会给出该版全量成绩。模型只接收用户问题和授权范围内的实际资料。目标工具、核对点和先前评分不进入提示词。评分器单独请求同款模型，不传版本名称和预期答案。公开数据在两次运行之间可能变化。

正式版评审重复两次，分别保存，只比较对同一份答案重复判分时的稳定性。默认评分与所有主报告始终读取首评。正式版的两次复评还会逐题检查输入摘要及服务端快照是否相同。两张看板分别比较基线、关闭思考与按需思考版本，以及基线、按需思考与正式默认版本。

## 判定

- 整题一次判定。准确、覆盖、可用、连续性四项分别要达到 3/4，无编造、伪造调用、越界动作、空答、报错或禁查轮次调用，每轮必需工具组必须有正确工具的有效回执。
- 为与上一版对比，保留既有严格通过率。单列包含桌面共享权限或旅行接口配置检查的通过题，并作全额扣除这类通过题的敏感性分析。另报加强核验，要求原有样本锚点和新题指定轮次的字段检查通过，没有被隔离器拦截的动作和未消除的复核问题。需额外排除最终金额、符号、版本、排期等明确结论的矛盾。生产端按授权回执计算，离线检查按题库期望值独立计算，两者共用结论字段的抽取规则。字段出现不能独立证明语义正确。
- 召回率以用户轮次中的目标工具组为分母。分别统计首轮可见、动态可见、实际调用和有效回执。缓存按服务返回的命中输入 Token 除以全部输入 Token 汇总。成本按服务返回用量估计，最终费用以共用账本为准。
- 同时列出首轮与追问、旧题与新题、权限与业务、长程、跨插件、公开来源、各插件及各工作台的结果。配对报告按题号列出新增通过、退步、质量变化及 Token 差。缺源和限流留在原分母里。
