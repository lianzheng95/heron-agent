import { checkGitRepository, EvolutionService, suggestedQueries } from "../../evolution.js";
import type { PluginManifest } from "../types.js";

/**
 * Self-evolution: a training-free recursive-self-improvement loop.
 *
 * The manifest is intentionally thin — the loop, the git isolation and the
 * approval workflow live in `server/evolution.ts`, and the HTTP API exposes the
 * proposals to the UI. `onTick` only runs the cadence guard and returns
 * immediately, so the scheduler never waits for a four-minute experiment.
 */
export const evolutionPlugin: PluginManifest = {
  id: "evolution",
  name: "自进化（RSI）",
  description:
    "常驻的自我改进循环：从互联网调研 training-free 的 RSI 方法，在本仓库隔离的 git 分支上实验验证，产出可审阅的改进提案；只有你批准才会应用改动。",
  icon: "🧬",
  category: "always-on",
  version: "1.0.0",
  defaultEnabled: true,
  value: "让 Heron 自己找方法、做实验、提提案；不微调模型，不碰你正在编辑的工作区，合入永远由你拍板。",
  setupHint:
    "需要本机安装 git 且当前目录是 git 仓库。实验在独立的 worktree 和分支里进行，不会改动你正在编辑的文件；每条提案都带 diff 与类型检查/测试证据，批准后才会应用到工作区。",
  fields: [
    {
      key: "intervalHours",
      label: "探索间隔（小时）",
      type: "number",
      default: 24,
      min: 1,
      max: 168,
      hint: "两次自动探索之间的间隔（1–168 小时）。手动「立即探索」不受此限制。",
    },
    {
      key: "maxProposals",
      label: "待确认提案上限",
      type: "number",
      default: 10,
      min: 1,
      max: 50,
      hint: "待确认/冲突提案达到上限后暂停自动探索，避免提案堆积。",
    },
    {
      key: "researchQueries",
      label: "调研关键词",
      type: "string-list",
      default: suggestedQueries().join("\n"),
      hint: "每行一个搜索词；留空使用默认关键词（training-free RSI / self-improvement / prompt optimization）。",
    },
  ],
  tools: [],
  chatHint: "内置自进化循环：调研 training-free 的 RSI 方法，隔离实验后产出改动提案，需你确认才合入。",
  async onTick({ store, config, now }) {
    await EvolutionService.forStore(store).tick(config, now);
  },
  async test({ store }) {
    const info = checkGitRepository(process.cwd());
    if (!info.ok) return { ok: false, message: info.message };
    try {
      const service = EvolutionService.forStore(store);
      const status = service.status();
      return {
        ok: true,
        message: [
          `git 可用，仓库根目录：${info.root ?? process.cwd()}`,
          `当前分支：${status.branch ?? "（未能识别，可能是 detached HEAD）"}`,
          `隔离 worktree：${status.worktrees} 个`,
          `待确认提案：${status.pending} 条`,
          status.lastError ? `最近错误：${status.lastError}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        detail: {
          repo: info.root,
          branch: status.branch,
          worktrees: status.worktrees,
          pending: status.pending,
          enabled: status.enabled,
        },
      };
    } catch (error) {
      return { ok: false, message: `检查自进化仓库失败：${error instanceof Error ? error.message : String(error)}` };
    }
  },
};
