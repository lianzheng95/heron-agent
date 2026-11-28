/** Rule-based detectors over one real test iteration. Evidence only; no invented facts. */

const JARGON = [
  "volume_json",
  "rate_limited",
  "topK",
  "maxTasksPerDay",
  "trace_path",
  "sessionId",
  "task_id",
  "monitor_id",
  "system prompt",
  "SSE",
  "SQLite",
];

const AI_PHRASES = [
  "希望对你有帮助",
  "另外值得一提的是",
  "综上所述",
  "首先，",
  "其次，",
  "总的来说",
  "好的，",
  "当然，",
  "没问题，",
];

export function detect(iteration) {
  const flags = [];
  const add = (severity, code, detail, evidence) =>
    flags.push({ severity, code, detail, evidence: String(evidence ?? "").slice(0, 240) });

  let toolCorpus = "";
  for (const turn of iteration.turns) {
    const reply = turn.reply ?? "";
    const tools = turn.tools ?? [];
    toolCorpus += `\n${tools.map((tool) => `${tool.name}\n${tool.input ?? ""}\n${tool.output ?? ""}`).join("\n")}`;

    if (turn.error) add("high", "turn_error", `第 ${turn.index} 轮请求失败`, turn.error);
    if (!reply.trim()) add("high", "empty_reply", `第 ${turn.index} 轮没有回复文本`, "");
    if (turn.latencyMs > 30_000) add("medium", "slow_turn", `第 ${turn.index} 轮耗时 ${turn.latencyMs}ms`, "");
    if (
      tools.length === 0 &&
      /(已写入|已添加|已修改|已分派|已经写入|已经修改|已经分派|改好了)/.test(reply)
    ) {
      add("medium", "claimed_action_without_tool", `第 ${turn.index} 轮声称完成了操作但没有调用工具`, reply.slice(0, 160));
    }
    if (turn.expectsTool && tools.length === 0) {
      add("low", "no_tool_call", `第 ${turn.index} 轮没有调用工具（信息可能来自上一轮）`, reply.slice(0, 160));
    }
    if (/\b(mon|task|run|ses|src|evt|msg)_[a-f0-9]{8,}\b/.test(reply)) {
      add("medium", "leaked_id", `第 ${turn.index} 轮向用户暴露内部 id`, (reply.match(/\b(mon|task|run|ses|src|evt|msg)_[a-f0-9]{8,}\b/) ?? [""])[0]);
    }
    for (const tool of tools) {
      if (tool.status === "error") {
        add("medium", "tool_error", `第 ${turn.index} 轮工具 ${tool.name} 报错`, tool.output);
      }
    }
    const jargon = JARGON.filter((word) => reply.includes(word));
    if (jargon.length) add("medium", "internal_jargon", `第 ${turn.index} 轮暴露内部术语：${jargon.join(", ")}`, reply.slice(0, 200));
    const tone = AI_PHRASES.filter((phrase) => reply.includes(phrase));
    if (tone.length) add("low", "ai_tone", `第 ${turn.index} 轮出现套话：${tone.join(", ")}`, reply.slice(0, 200));
    if (reply.length > 900 || reply.split("\n").filter(Boolean).length > 12) {
      add("low", "long_reply", `第 ${turn.index} 轮回复偏长（${reply.length} 字，${reply.split("\n").filter(Boolean).length} 行）`, reply.slice(0, 200));
    }
    for (const match of reply.matchAll(/(?<![\d,])(\d+(?:\.\d+)?)\s*(条|篇|个|次)/g)) {
      const after = reply.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 3);
      if (after.startsWith("百分点")) continue;
      const token = match[0].replace(/\s+/g, " ");
      if (!toolCorpus.includes(match[1])) {
        add("low", "unverified_number", `第 ${turn.index} 轮出现未被工具结果支持的数量「${token}」`, reply.slice(0, 200));
      }
    }
  }

  const after = iteration.after;
  const monitorCaps = new Map((after.monitors ?? []).map((monitor) => [monitor.id, monitor.maxSummaryChars]));
  const newTasks = iteration.newTasks ?? [];
  for (const task of newTasks) {
    if (task.status === "failed") add("high", "task_failed", `任务失败：${task.title}`, task.error ?? "");
    if (task.status === "done" && !String(task.summary ?? "").trim()) {
      add("high", "empty_summary", `任务完成但没有摘要：${task.title}`, "");
    }
    const cap = monitorCaps.get(task.monitorId);
    if (task.status === "done" && cap && String(task.summary ?? "").length > cap + 2) {
      add("medium", "summary_over_cap", `摘要超过上限：${task.title}`, `${String(task.summary).length} > ${cap}`);
    }
    if (task.status === "cancelled" && !String(task.cancelReason ?? "").trim()) {
      add("low", "empty_cancel_reason", `跳过但没有理由：${task.title}`, "");
    }
  }

  for (const session of iteration.newSessions ?? []) {
    if (session.status === "running") add("high", "stuck_session", `批次仍为 running：${session.id}`, `${session.itemCount} 条`);
  }

  for (const run of iteration.newRuns ?? []) {
    if (run.status === "failed") add("high", "run_failed", `运行失败：${run.id}`, run.error ?? "");
    if (run.costUsd > 0.02) add("low", "cost_outlier", `单次运行成本偏高：$${run.costUsd}`, run.tracePath ?? "");
    if (!run.tracePath) add("medium", "missing_trace", `运行没有 trace：${run.id}`, "");
  }

  for (const trace of iteration.traces ?? []) {
    if (/最多 300 字，只讲用户要求|总字数 300 字以内/.test(String(trace.systemPrompt ?? ""))) {
      add("high", "hardcoded_limit", `trace ${trace.runId} 仍带写死的 300 字规则`, "");
    }
    if ((trace.messages ?? []).length < 2) add("low", "thin_trace", `trace ${trace.runId} 消息过少`, "");
    if (!trace.usage?.inputTokens) add("low", "trace_usage_missing", `trace ${trace.runId} 没有 token 用量`, "");
  }

  const extraMonitors = (after.monitors ?? []).filter(
    (monitor) => !(iteration.before.monitors ?? []).some((before) => before.id === monitor.id),
  );
  if (extraMonitors.length) {
    add("low", "new_monitor", `本轮新建了 ${extraMonitors.length} 个关注任务（测试后已清理）`, extraMonitors.map((m) => m.name).join("、"));
  }
  const extraSources = (after.sources ?? []).filter(
    (source) => !(iteration.before.sources ?? []).some((before) => before.id === source.id),
  );
  if (extraSources.length) add("low", "new_source", `本轮新建了来源：${extraSources.map((s) => s.name).join("、")}`, "");

  const stats = {
    turns: iteration.turns.length,
    toolCalls: iteration.turns.reduce((sum, turn) => sum + (turn.tools?.length ?? 0), 0),
    inputTokens: iteration.turns.reduce((sum, turn) => sum + (turn.usage?.inputTokens ?? 0), 0),
    outputTokens: iteration.turns.reduce((sum, turn) => sum + (turn.usage?.outputTokens ?? 0), 0),
    chatCostUsd: Number(iteration.turns.reduce((sum, turn) => sum + (turn.usage?.costUsd ?? 0), 0).toFixed(6)),
    taskCostUsd: Number((iteration.newRuns ?? []).reduce((sum, run) => sum + run.costUsd, 0).toFixed(6)),
    tasks: newTasks.length,
    sessions: iteration.newSessions?.length ?? 0,
    latencyMaxMs: Math.max(0, ...iteration.turns.map((turn) => turn.latencyMs ?? 0)),
  };

  return { flags, stats };
}

export function summarize(iteration, flags, stats) {
  const high = flags.filter((flag) => flag.severity === "high").length;
  const medium = flags.filter((flag) => flag.severity === "medium").length;
  const low = flags.filter((flag) => flag.severity === "low").length;
  const lines = [
    `# 第 ${iteration.index} 次 · ${iteration.scenario.title}`,
    "",
    `- 时间：${iteration.startedAt} → ${iteration.endedAt}`,
    `- 轮数：${stats.turns} · 工具：${stats.toolCalls} 次 · token：${stats.inputTokens}/${stats.outputTokens}`,
    `- 成本：对话 $${stats.chatCostUsd} + 后台 $${stats.taskCostUsd}`,
    `- 新任务：${stats.tasks} · 新批次：${stats.sessions} · 最大延迟：${stats.latencyMaxMs}ms`,
    `- 标记：high ${high} / medium ${medium} / low ${low}`,
    "",
    "## 对话",
    "",
    ...iteration.turns.map(
      (turn) =>
        `${turn.index}. 用户：${turn.text}\n   助手（${turn.latencyMs}ms，工具 ${turn.tools.length}）：${String(turn.reply ?? "").replace(/\n/g, " ").slice(0, 160)}`,
    ),
    "",
    "## 标记",
    "",
    ...(flags.length
      ? flags.map((flag) => `- [${flag.severity}] ${flag.code}：${flag.detail}${flag.evidence ? `\n  > ${flag.evidence}` : ""}`)
      : ["- 无"]),
    "",
    "## 新增落盘",
    "",
    ...(iteration.newTasks ?? []).map((task) => `- task ${task.id} ${task.status}：${task.title}`),
    ...(iteration.newRuns ?? []).map((run) => `- run ${run.id} $${run.costUsd} trace=${run.tracePath ?? "(none)"}`),
    "",
  ];
  return lines.join("\n");
}
