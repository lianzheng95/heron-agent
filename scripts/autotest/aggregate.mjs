import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? "logs/autotest");
const dirs = fs
  .readdirSync(root)
  .filter((name) => /^iter-\d+$/.test(name))
  .sort();
const reports = [];
for (const dir of dirs) {
  const file = path.join(root, dir, "report.json");
  if (!fs.existsSync(file)) continue;
  const report = JSON.parse(fs.readFileSync(file, "utf8"));
  reports.push(report);
}

const byCode = new Map();
const bySeverity = { high: 0, medium: 0, low: 0 };
const byScenario = new Map();
let turns = 0;
let toolCalls = 0;
let chatCost = 0;
let taskCost = 0;
let tasks = 0;
let sessions = 0;
let maxLatency = 0;
let failedIterations = 0;

for (const report of reports) {
  const stats = report.stats;
  turns += stats.turns;
  toolCalls += stats.toolCalls;
  chatCost += stats.chatCostUsd;
  taskCost += stats.taskCostUsd;
  tasks += stats.tasks;
  sessions += stats.sessions;
  maxLatency = Math.max(maxLatency, stats.latencyMaxMs);
  const scenario = byScenario.get(report.scenario.id) ?? { runs: 0, flags: 0, high: 0 };
  scenario.runs += 1;
  byScenario.set(report.scenario.id, scenario);
  for (const flag of report.flags) {
    bySeverity[flag.severity] = (bySeverity[flag.severity] ?? 0) + 1;
    byCode.set(flag.code, (byCode.get(flag.code) ?? 0) + 1);
    scenario.flags += 1;
    if (flag.severity === "high") scenario.high += 1;
  }
  if (report.flags.some((flag) => flag.severity === "high")) failedIterations += 1;
}

const lines = [
  "# 自动化测试汇总",
  "",
  `- 次数：${reports.length}（${reports[0]?.index ?? "-"}–${reports[reports.length - 1]?.index ?? "-"}）`,
  `- 总轮数：${turns} · 工具调用：${toolCalls} 次`,
  `- 对话成本：$${chatCost.toFixed(4)} · 后台成本：$${taskCost.toFixed(4)}`,
  `- 后台任务：${tasks} 条 · 批次：${sessions} 个 · 最大延迟：${maxLatency}ms`,
  `- 含 high 标记的轮次：${failedIterations}/${reports.length}`,
  `- 标记：high ${bySeverity.high} / medium ${bySeverity.medium} / low ${bySeverity.low}`,
  "",
  "## 各场景",
  "",
  "| 场景 | 次数 | high | 全部标记 |",
  "|---|---|---|---|",
  ...[...byScenario.entries()].map(([id, value]) => `| ${id} | ${value.runs} | ${value.high} | ${value.flags} |`),
  "",
  "## 标记分布",
  "",
  "| code | 次数 |",
  "|---|---|",
  ...[...byCode.entries()].sort((left, right) => right[1] - left[1]).map(([code, count]) => `| ${code} | ${count} |`),
  "",
  "## 需要人工看的 high / medium",
  "",
  ...reports.flatMap((report) =>
    report.flags
      .filter((flag) => flag.severity !== "low")
      .map(
        (flag) =>
          `- 第 ${report.index} 次（${report.scenario.id}）[${flag.severity}] ${flag.code}：${flag.detail}\n  > ${String(flag.evidence ?? "").slice(0, 180)}`,
      ),
  ),
  "",
  "## 每次一行",
  "",
  ...reports.map(
    (report) =>
      `- 第 ${report.index} 次 ${report.scenario.id}：${report.stats.turns} 轮 · 工具 ${report.stats.toolCalls} · high ${report.flags.filter((flag) => flag.severity === "high").length} · medium ${report.flags.filter((flag) => flag.severity === "medium").length} · $${(report.stats.chatCostUsd + report.stats.taskCostUsd).toFixed(4)}`,
  ),
  "",
];

const markdown = lines.join("\n");
fs.writeFileSync(path.join(root, "aggregate.md"), markdown, "utf8");
console.log(
  JSON.stringify(
    {
      iterations: reports.length,
      turns,
      toolCalls,
      chatCost: Number(chatCost.toFixed(4)),
      taskCost: Number(taskCost.toFixed(4)),
      tasks,
      sessions,
      high: bySeverity.high,
      medium: bySeverity.medium,
      low: bySeverity.low,
      failedIterations,
    },
    null,
    2,
  ),
);
