import {
  activityKindLabel,
  listActivities,
  modelActivityRef,
  summarizeActivitiesByKind,
  type ActivityKind,
} from "../../activity-journal.js";
import type { PluginManifest } from "../types.js";

/**
 * Core capability: memory and local file access. Locked on — the agent would
 * stop being personal without it, so it has no enabled toggle in the UI.
 */
export const corePlugin: PluginManifest = {
  id: "core",
  name: "核心能力",
  description: "长期记忆写入、本地文件读取、即时通知。所有任务都依赖这一组基础能力。",
  icon: "🧩",
  category: "core",
  version: "1.0.0",
  defaultEnabled: true,
  locked: true,
  value: "Heron 的基础工具，不需要配置，也不能关闭。",
  fields: [],
  tools: [
    {
      name: "remember",
      label: "写入长期记忆",
      description:
        "Record one stable, cross-session fact about the user into their profile. Only for durable things (who they are, long-term projects, lasting preferences, hard boundaries) — never task-scoped details. One sentence, max 300 characters.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          dimension: { type: "string", enum: ["identity", "goals", "interests", "output", "boundaries"] },
          content: { type: "string", description: "One sentence, max 300 chars" },
        },
        required: ["dimension", "content"],
        additionalProperties: false,
      },
    },
    {
      name: "notify_user",
      label: "即时通知",
      description:
        "Queue one short user notification when explicitly requested, urgent or a decision is needed. A queue receipt means pending delivery, not sent. Respect approvals and avoid duplicate notifications. In chat and scheduled jobs this tool queues locally only.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short headline, max 120 chars" },
          body: { type: "string", description: "One or two sentences" },
        },
        required: ["title", "body"],
        additionalProperties: false,
      },
    },
    {
      name: "read_file",
      keywords: "读取 文件 工作区",
      label: "读取本地文件",
      description:
        "Read text (including Markdown, CSV or JSON) at a relative workspace path. Use directly when a file name is supplied. Paths outside the workspace are refused.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Relative path, e.g. notes/project.md" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
    {
      name: "list_files",
      label: "列出本地文件",
      description:
        "Discover unknown file names or list a requested workspace directory. For a known file path read it directly, then search the directory only if missing.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Relative directory, default '.'" } },
        additionalProperties: false,
      },
    },
    {
      name: "write_file",
      keywords: "保存 写入 文件 工作区",
      label: "写入工作区文件",
      description:
        "Create, overwrite, or append a text/code/markdown/json/csv file inside the active session or task workspace folder. Paths must be relative to the workspace root.",
      risk: "write",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside workspace, e.g. reports/summary.md" },
          content: { type: "string", description: "UTF-8 file content to write" },
          mode: { type: "string", enum: ["overwrite", "append"], description: "Default 'overwrite'" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
    {
      name: "list_activities",
      label: "查询用户工作足迹",
      description:
        "Query the user's recorded operations across Heron internal apps (online docs, sheets, slides, workbenches, automations, bookmarks, memory) as well as Feishu, local workspaces, and Git commits. Ideal for daily/weekly reports and continuing recent user edits.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "Optional local date YYYY-MM-DD" },
          days: { type: "number", description: "Recent N days when date is omitted (default 1, max 90)" },
          kind: {
            type: "string",
            description:
              "Optional filter: office_doc, office_sheet, office_slide, workbench, automation, bookmark, memory, plugin, feishu_doc, feishu_chat, workspace_fs, git_commit, task_done, chat_note",
          },
          limit: { type: "number", description: "Max entries to return (default 40, max 150)" },
        },
        additionalProperties: false,
      },
      execute(context, args) {
        const rawDate = typeof args.date === "string" ? args.date.trim() : "";
        const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : undefined;
        const rawDays = Number(args.days);
        const days = date ? undefined : Number.isFinite(rawDays) && rawDays > 0 ? Math.min(90, Math.round(rawDays)) : 1;
        const rawKind = typeof args.kind === "string" && args.kind.trim() ? (args.kind.trim() as ActivityKind) : undefined;
        const rawLimit = Number(args.limit);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(150, Math.round(rawLimit)) : 40;

        const entries = listActivities(context.store, {
          date,
          days,
          kind: rawKind,
          limit,
        });
        const scopeLabel = date ? `日期 ${date}` : `最近 ${days ?? 1} 天`;
        if (!entries.length) {
          return {
            content: [{ type: "text", text: `${scopeLabel}${rawKind ? `（类型：${rawKind}）` : ""}暂无记录在案的用户活动足迹。` }],
          };
        }
        const breakdown = summarizeActivitiesByKind(entries)
          .map((item) => `${item.label} ${item.count} 条`)
          .join(" · ");
        const lines: string[] = [
          `【Heron 用户操作与工作足迹 · ${scopeLabel}】共 ${entries.length} 条（${breakdown}）`,
          "",
        ];
        for (const entry of entries) {
          const ts = new Date(entry.occurredAt).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          });
          const summary = entry.summary ? ` — ${entry.summary}` : "";
          const target = modelActivityRef(entry.targetRef);
          const ref = target ? ` (ref: ${target})` : "";
          const url = entry.url ? ` [${entry.url}]` : "";
          lines.push(`- [${ts}] [${activityKindLabel(entry.kind)} · ${entry.source}] ${entry.title}${summary}${ref}${url}`);
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
      },
    },
  ],
  chatHint:
    "可读写长期记忆，直接列出/读取/写入工作区文件，并通过 list_activities 查询用户在在线文档/表格/演示、工作台、任务及工作区的操作足迹（支撑日报周报与上下文续写）。",
};
