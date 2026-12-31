# 工作台按当前任务区分交报告与长期执行

2026 年 12 月 22 日，Heron v1.2.0 开发版。**修正了 33 道题的执行方式分类。按题配置插件时，20 道题的首轮固定输入合计缩短 10.63%，其余 203 道不变。** 本轮仅做本地测试和历史回放，新增模型请求 0 次，费用 0 元。[扩测判定](../budget-20261221/GATE.md)仍为 STOP。未更替业务基线。

## 失败证据与改动

[天气交付回放](../weather-summary-20261222/RESULTS.md)发现 S10-S1 明确说不需要建提醒或定时任务，但内部契约被标为常驻。旧代码在文字中匹配频率或“定时”，没有区分否定内容、材料中的统计周期和对助手的执行要求。S02-S2 的“认定时”也误命中。相反，S11-C3 让助手核验工作日计划及下次运行时间，原先漏判。不能据标签推断实际创建了计划，也不能据此直接解释整题失败。

[意图判断](../../../../server/workbench/automation-intent.ts)和[任务契约](../../../../server/quality.ts)现在分别判断是否需要持续执行、是否保留原有复核强度、是否只需立即交付报告。引文和否定内容不当作新建计划的命令。原来需独立核验的题继续核验，33 道修正题都保留最多两次修正机会。对照上版题面摘要和当前题库，一次性与常驻的分类一致数由 190/223 增至 223/223。

|执行方式|题数|原来识别正确|现在识别正确|
|---|---:|---:|---:|
|一次性|172|140|172|
|常驻|51|50|51|

32 道从常驻改为一次性的题为 S01-S2、S01-C9、S02-S2、S03-S6、S03-C12、S04-C5、S04-C6、S04-C8、S06-C7、S06-C10、S06-C12、S10-S1、S10-S2、S10-S3、S10-S4、S10-S5、S10-S6、S10-C5、S10-C6、S10-C10、S11-C10、S12-C10、S12-C11、S12-C12、S12-C13、S12-C14、S12-C5、S12-C6、S12-C7、S12-C8、S12-C9、S12-S2。另有 S11-C3 从一次性改为常驻。一次性中 165 道按复杂路径核验，7 道按简单路径核验。内部核验深度与题库难度分组分别统计。当前规则在这套题上开发和复核，尚无新题泛化成绩。没有重跑三小时常驻观察。

[工作台工具选择](../../../../server/workbench/scope.ts)在默认会话和已绑定工作台中均按本次请求计算。只有明确要求立即交付报告、又未提到后台工作、定时、重复执行或跟进时，才从原有授权中去掉创建任务、安排定时、建立和更新监控的工具。只读查询不受此项限制。遇到不确定的时间表达则保留原范围。同一会话下一轮要求每周执行时重新计算，不能据此给原来无权的工作台授权。

## 首轮指令与工具定义

冻结 223 份题面和插件配置，对照前版工具清单。数值为相同序列化口径下的字符数，未请求模型分词。不能把字符缩减比例记为 token 节省、费用降幅或首次工具选择正确率。两组使用同一题库，不累加题数。

|场景|20 道变化题合计|变化题降幅|全部 223 题合计|全部降幅|全库中位数|新增禁用项在网关被拒|
|---|---:|---:|---:|---:|---:|---:|
|按题配置|954,761 → 853,231|10.63%|6,034,797 → 5,933,267|1.68%|24,249 → 24,200|53/53|
|所有插件启用|1,632,652 → 1,495,100|8.43%|14,255,523 → 14,117,971|0.96%|59,456 → 59,375|54/54|

两种配置均无新增授权。51 道常驻题的首轮输入指纹不变，已记录的 3 个后续回合工具列表和 4 份收尾输入不变。表中工具按题配置列出，全开时 S03-C14 还移除 create_monitor。13 道有绑定的工作台，7 道使用默认会话。两种配置共做 107 次本地越界执行测试，均由工具网关拒绝。部署版本及真实用户的表现尚待独立测量。

|题号|工作台|首轮移除的工具|按题少用字符|全开少用字符|历史 trace|历史调用|
|---|---|---|---:|---:|---:|---:|
|S01-C3|academic-research|create_monitor、create_task、schedule_task|5710|6734|0|0|
|S01-C5|未绑定|create_monitor、update_monitor、create_task、schedule_task|8010|11296|0|0|
|S01-C10|academic-research|create_monitor、create_task、schedule_task|5384|6787|0|0|
|S02-C5|consulting|create_task|679|679|6|362|
|S02-C8|formal-documents|create_task|679|679|2|178|
|S02-C9|hr|create_task|679|679|0|0|
|S02-C10|legal|create_task|679|679|0|0|
|S02-C11|consulting|create_task|679|679|2|112|
|S02-C14|hr|create_monitor、create_task、schedule_task|5671|6612|0|0|
|S03-C11|customer-support|create_monitor、create_task、schedule_task|5495|6379|0|0|
|S03-C14|sales|create_task、schedule_task|1801|6038|0|0|
|S05-C11|engineering|create_monitor、create_task、schedule_task|4660|7097|0|0|
|S05-C12|product|create_monitor、create_task、schedule_task|6189|6699|1|76|
|S07-C5|personal-assistant|create_monitor、create_task、schedule_task|5738|6699|3|62|
|S07-C8|未绑定|create_monitor、update_monitor、create_task、schedule_task|7904|10870|0|0|
|S08-C6|未绑定|create_monitor、update_monitor、create_task、schedule_task|9610|13348|0|0|
|S08-C7|未绑定|create_monitor、update_monitor、create_task、schedule_task|9696|13382|0|0|
|S08-C10|未绑定|create_monitor、update_monitor、create_task、schedule_task|10106|14692|0|0|
|S09-C5|未绑定|create_monitor、update_monitor、create_task、schedule_task|9806|13348|0|0|
|S09-C12|未绑定|update_monitor|2355|4176|0|0|

## 历史调用与验证边界

逐题对照由回放程序校验题面、配置、六份输入快照和历史归档指纹。扫描 120 道题的 359 份 trace，共 5,165 次前台工具调用。以同题为单位，新移除的工具未命中任何历史调用。原先首轮就可用的 5,085 次全部保留。其余 80 次在原首轮清单外，首轮对照无法说明后续的实际授权。70 次显式指定子任务工具列表中，原先可授予的 67 次仍可授予，另 3 次原先即不满足。没有新增题面工具要求缺口。

20 道变化题中只有 5 道具备历史调用证据。14 份 trace 中共 790 次调用，789 次原首轮可用。另 1 次是 S07-C5 的 201c00 记录第 251 行尝试 write_file，原题已禁止写文件。其余 15 道只能验证静态范围和网关行为。历史中没有使用某工具，不能证明未来一定不需要它。

## 开发中拦下的退化

- 初版针对性测试 5/6。“下个月再做一次”被当成只需当下交付，后来纳入需保留工具的时间表达。S01-C6 涉及“每次”，也从初版 21 道缩减题中移出。
- 第二版工程回归 1,421/1,422。原有办公测试显示，单纯创建在线表格并导出 XLSX 也会失去自动化工具。回放同时发现 S07-C3 后续汇总会移除同题历史出现过的 create_monitor。无法断定历史调用就在该回合，所以按可能退化处理。保留原测试，收紧为必须有明确报告交付要求，并补充七项测试中的办公和多轮情形。

最终类型检查通过。两轮专项回归各 188 项通过，工程回归 1,423 项全部通过，均无跳过或取消。测试集合有重叠。35 个工作台默认输入归一化指纹不变，授权内 140 次成功，8,825 次越界和 140 次撤权后调用全部被拒。工程记录保留两次失败和修正后验证的日志摘要，以及构建与依据文件指纹。

[天气交付](../weather-summary-20261222/RESULTS.md)按新契约重放，只有四组内部类型随题面分类变化，历史请求、响应、文件指纹和判定保持一致，仍从 4/6 恢复到 5/6。上轮 [GitHub 版本断言](../pr-scope-20261222/RESULTS.md)和[付费范围验证](../paid-batch-20261222/RESULTS.md)结果不变。没有新独立业务评分，不以缩短输入代替整题提升。

## 本机复核

需要对应版本的私有 trace、输入快照和测试日志。最后一项在该批次应返回 2，表示复核成功且停止扩测。

```powershell
node --no-warnings --import tsx scripts/office-scope-inputs.mjs --task-audit --grants --accepted --revision=intent3 --check
node --no-warnings --import tsx scripts/automation-intent-replay.mjs --check
node --no-warnings --import tsx scripts/weather-summary-replay.mjs --check-intent
node --no-warnings --import tsx scripts/pull-claim-replay.mjs --check
node --no-warnings --import tsx scripts/paid-batch-scope.mjs --check
node scripts/automation-intent-evidence.mjs
node scripts/workbench-progress-gate.mjs budget-20261221 --check
```
