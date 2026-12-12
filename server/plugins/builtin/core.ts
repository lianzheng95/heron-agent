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
        "Send one short message to the user immediately, without finishing the task. Use it only when something is time-sensitive or needs a decision before you can continue. The final summary still goes through finish_task; do not duplicate the same content twice.",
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
      label: "读取本地文件",
      description:
        "Read a text file from the user's allowed folder (notes, markdown, csv, json). Paths are relative to that folder; anything outside it is refused.",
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
        "List files and directories under the active workspace folder to find what exists before reading or writing.",
      risk: "read",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Relative directory, default '.'" } },
        additionalProperties: false,
      },
    },
    {
      name: "write_file",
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
  ],
  chatHint: "可读写长期记忆，并直接列出、读取、写入当前工作区目录内的文本与代码文件。",
};
