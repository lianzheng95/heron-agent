/**
 * Shared office-suite tools for the Agent (`office_core` plugin).
 *
 * The three app plugins expose their own CRUD/editing tools; this plugin covers
 * what is true for the whole suite: cross-app search, the drive folder tree,
 * moving an item into a folder, and a machine-readable capabilities catalog so
 * the model can discover what it can do.
 *
 * It is built from the app registry (passed in by the caller) instead of
 * importing it, which keeps the dependency graph acyclic.
 */
import { nowIso } from "../clock.js";
import { officeDb } from "./db.js";
import { createFolder, listFolders } from "./folders.js";
import { importArtifact, listImportableArtifacts } from "./bridge.js";
import {
  TRASH_APP_LABELS,
  deleteTrash,
  listTrash,
  normalizeTrashApp,
  normalizeTrashLimit,
  normalizeTrashOffset,
  parseTrashEntries,
  restoreTrash,
  summarizeTrashCounts,
  type TrashFailure,
} from "./trash.js";
import type { OfficeApp } from "./types.js";
import type { OfficeDb } from "./db.js";
import type { PluginManifest, PluginToolContext, ToolExecutionResult } from "../plugins/types.js";
import { cleanText, intValue } from "./util.js";

const APP_TABLE: Record<string, string> = {
  docs: "office_docs",
  sheets: "office_sheets",
  slides: "office_slides",
};

function text(body: string, isError = false): ToolExecutionResult {
  return { content: [{ type: "text", text: body }], isError };
}

function dbOf(context: PluginToolContext): OfficeDb {
  return officeDb(context.store);
}

export function buildOfficeCorePlugin(registeredApps: OfficeApp[]): PluginManifest {
  const catalog: PluginManifest = {
    id: "office_core",
    name: "办公套件",
    description:
      "Heron 办公套件的共享能力：跨应用搜索、云空间文件夹、把文档/表格/演示移入文件夹、跨应用回收站，以及套件能力目录。",
    icon: "🗂️",
    category: "capability",
    version: "1.1.0",
    defaultEnabled: true,
    fields: [],
    tools: [
      {
        name: "office_search",
        keywords: "云端 云空间 云盘 云文件 云文档",
        label: "跨应用搜索",
        description:
          "在用户的全部在线文档、在线表格、在线演示中搜索关键词，返回标题、类型、片段与更新时间。当用户只记得内容、不确定在哪个应用里时先调用它。",
        risk: "read",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "搜索关键词（中文/英文均可，不区分大小写）" },
            limit: { type: "number", description: "最多返回条数，默认 20，最多 50" },
          },
          required: ["query"],
        },
        async execute(context, args) {
          const query = cleanText(args.query, 200);
          if (!query) return text("缺少 query", true);
          if(context.officeApps?.length===0)return text("本轮办公应用的搜索权限已失效，未执行搜索。",true);
          const limit = intValue(args.limit, 20, 1, 50);
          const db = dbOf(context);
          const hits = registeredApps
            .filter(app=>!context.officeApps||context.officeApps.includes(app.id))
            .flatMap((app) => app.search(db, query, limit))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, limit);
          if (!hits.length) return text(`没有在办公套件里找到与「${query}」匹配的内容。`);
          const lines = hits.map((hit) => {
            context.onOfficeTarget?.(hit.app);
            const snippet = hit.snippet ? `\n   ${hit.snippet}` : "";
            return `- [${hit.app}] ${hit.title}（${hit.id}，更新于 ${hit.updatedAt}）${snippet}`;
          });
          return text(`在办公套件中找到 ${hits.length} 条与「${query}」相关的内容：\n${lines.join("\n")}`);
        },
      },
      {
        name: "office_list_folders",
        label: "列出云空间文件夹",
        description: "列出用户云空间里的全部文件夹（id、名称、父文件夹）。把内容整理进文件夹前先调用它。",
        risk: "read",
        parameters: { type: "object", properties: {} },
        execute(context) {
          const folders = listFolders(dbOf(context));
          if (!folders.length) return text("云空间里还没有文件夹。可以用 office_create_folder 新建。");
          const lines = folders.map(
            (folder) => `- ${folder.name}（${folder.id}）${folder.parentId ? ` 父文件夹：${folder.parentId}` : ""}`,
          );
          return text(`共有 ${folders.length} 个文件夹：\n${lines.join("\n")}`);
        },
      },
      {
        name: "office_create_folder",
        label: "新建云空间文件夹",
        description: "在云空间（可指定父文件夹）新建一个文件夹，用于整理文档、表格与演示。",
        risk: "write",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "文件夹名称，最多 60 字" },
            parentId: { type: "string", description: "可选：父文件夹 id" },
          },
          required: ["name"],
        },
        execute(context, args) {
          const result = createFolder(dbOf(context), { name: args.name, parentId: args.parentId });
          if (!result.ok) return text(`新建文件夹失败：${result.error}`, true);
          context.onFolderCreated?.(result.folder.id);
          return text(`已创建文件夹「${result.folder.name}」（id：${result.folder.id}）。`);
        },
      },
      {
        name: "office_move_to_folder",
        label: "移动到文件夹",
        description: "把一篇文档 / 一个表格 / 一个演示移动到云空间文件夹（folderId 传空字符串则移回根目录）。",
        risk: "write",
        parameters: {
          type: "object",
          properties: {
            app: { type: "string", enum: ["docs", "sheets", "slides"], description: "内容类型" },
            itemId: { type: "string", description: "内容 id" },
            folderId: { type: "string", description: "目标文件夹 id；空字符串 = 根目录" },
          },
          required: ["app", "itemId"],
        },
        execute(context, args) {
          const app = cleanText(args.app, 20);
          if(context.officeApps&&!context.officeApps.includes(app))return text("应用超出本轮办公范围。",true);
          const table = APP_TABLE[app];
          if (!table) return text("app 必须是 docs / sheets / slides", true);
          const itemId = cleanText(args.itemId, 80);
          if (!itemId) return text("缺少 itemId", true);
          const folderId = cleanText(args.folderId, 80) || null;
          const db = dbOf(context);
          const row = db.get<{ id: string; title: string }>(`SELECT id, title FROM ${table} WHERE id = ?`, itemId);
          if (!row) return text(`找不到 ${app} 内容：${itemId}`, true);
          if (folderId) {
            const folder = db.get<{ id: string; name: string }>("SELECT id, name FROM office_folders WHERE id = ?", folderId);
            if (!folder) return text(`文件夹不存在：${folderId}`, true);
            db.run(`UPDATE ${table} SET folder_id = ?, updated_at = ? WHERE id = ?`, folderId, nowIso(), itemId);
            return text(`已把「${row.title}」移动到文件夹「${folder.name}」。`);
          }
          db.run(`UPDATE ${table} SET folder_id = NULL, updated_at = ? WHERE id = ?`, nowIso(), itemId);
          return text(`已把「${row.title}」移回云空间根目录。`);
        },
      },
      {
        name: "office_import_workbench",
        label: "导入工作台产物",
        description:
          "列出或导入工作台交付物：Markdown 转在线文档、CSV/XLSX 转在线表格，返回新内容 id。",
        risk: "write",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list", "import"], description: "list 列出可导入产物；import 执行导入" },
            artifactId: { type: "string", description: "import 时必填：产物 id" },
            title: { type: "string", description: "导入后的标题（可选）" },
            folderId: { type: "string", description: "导入到云空间文件夹 id（可选）" },
          },
          required: ["action"],
        },
        async execute(context, args) {
          const action = cleanText(args.action, 20) || "list";
          if (action === "list") {
            const artifacts = listImportableArtifacts(context.store)
              .filter(a=>!context.officeImports||context.officeImports.includes(a.importableAs??""));
            if (!artifacts.length) {
              return text("工作台里还没有可导入的交付物（支持 Markdown / CSV / XLSX）。");
            }
            const lines = artifacts
              .slice(0, 30)
              .map(
                (artifact) =>
                  `- [${artifact.importableAs}] ${artifact.name}（${artifact.id}）· ${artifact.kind} · ${artifact.size} 字节${artifact.workbenchName ? ` · 来自工作台「${artifact.workbenchName}」` : ""}`,
              );
            return text(`可导入 ${artifacts.length} 个工作台产物（Markdown→文档，CSV/XLSX→表格）：\n${lines.join("\n")}`);
          }
          if (action !== "import") return text("action 必须是 list 或 import", true);
          const artifactId = cleanText(args.artifactId, 80);
          if (!artifactId) return text("import 需要 artifactId（可先用 action=list 查看）", true);
          try {
            const result = await importArtifact(context.store, dbOf(context), artifactId, {
              allowedTargets:context.officeImports,
              title: cleanText(args.title, 200) || undefined,
              folderId: cleanText(args.folderId, 80) || undefined,
            });
            if(result.app==="sheets")context.onWorkbookCreated?.(result.id);
            context.onOfficeTarget?.(result.app);
            return text(
              `已把工作台产物《${result.source.name}》导入为${result.app === "docs" ? "在线文档" : "在线表格"}《${result.title}》（id：${result.id}）。`,
            );
          } catch (error) {
            return text(`导入失败：${error instanceof Error ? error.message : String(error)}`, true);
          }
        },
      },
      {
        name: "office_trash",
        label: "跨应用回收站",
        description:
          "跨应用回收站：list 按应用列出回收站条目与计数；restore 批量恢复；delete 批量彻底删除（不可逆，仅回收站内容）。单项传 app+id，批量传 items。",
        risk: "dangerous",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["list", "restore", "delete"],
              description: "list 查看；restore 恢复；delete 彻底删除（不可逆）",
            },
            app: {
              type: "string",
              enum: ["docs", "sheets", "slides"],
              description: "list 时按应用筛选；单项操作时与 id 搭配",
            },
            id: { type: "string", description: "单项内容的 id" },
            items: {
              type: "array",
              description: "批量操作条目（最多 200 条）",
              items: {
                type: "object",
                properties: {
                  app: { type: "string", enum: ["docs", "sheets", "slides"] },
                  id: { type: "string" },
                },
                required: ["app", "id"],
              },
            },
            limit: { type: "number", description: "list 返回条数，默认 50，最多 200" },
            offset: { type: "number", description: "list 分页偏移，默认 0" },
          },
          required: ["action"],
        },
        execute(context, args) {
          const action = cleanText(args.action, 20) || "list";
          const db = dbOf(context);
          if (action === "list") {
            const rawApp = cleanText(args.app, 20);
            const app = rawApp ? normalizeTrashApp(rawApp) : undefined;
            if (rawApp && !app) return text("app 必须是 docs / sheets / slides", true);
            const limit = normalizeTrashLimit(args.limit);
            const offset = normalizeTrashOffset(args.offset);
            const result = listTrash(db, { ...(app ? { app } : {}), limit, offset });
            const countsText = summarizeTrashCounts(result.counts);
            if (!result.total) {
              return text(`回收站共 0 项（${countsText}）。回收站是空的，没有需要恢复或清理的内容。`);
            }
            const header = app
              ? `回收站「${TRASH_APP_LABELS[app]}」筛选后共 ${result.total} 项（全部：${countsText}）`
              : `回收站共 ${result.total} 项（${countsText}）`;
            const lines = result.items.map((item) => {
              const snippet = item.preview ? `\n   ${item.preview}` : "";
              return `- [${TRASH_APP_LABELS[item.app]}] ${item.title}（${item.app}:${item.id}，删除于 ${item.trashedAt}）${snippet}`;
            });
            const more =
              result.total > result.items.length
                ? `\n还有 ${result.total - result.items.length} 项未显示，可用 offset 继续查看。`
                : "";
            return text(`${header}：\n${lines.join("\n")}${more}`);
          }
          if (action !== "restore" && action !== "delete") {
            return text("action 必须是 list / restore / delete", true);
          }
          const parsed = parseTrashEntries(args);
          if (!parsed.ok) return text(`请提供 items（批量）或 app + id（单项）：${parsed.error}`, true);
          const describeFailures = (failed: TrashFailure[]): string =>
            failed.map((failure) => `${failure.app || "?"}:${failure.id || "?"}（${failure.error}）`).join("；");
          if (action === "restore") {
            const result = restoreTrash(db, parsed.entries);
            if (!result.restored) {
              return text(`恢复失败：${describeFailures(result.failed) || "没有可恢复的条目"}`, true);
            }
            const lines = result.items.map((item) => `- [${TRASH_APP_LABELS[item.app]}] ${item.title}（${item.app}:${item.id}）`);
            const tail = result.failed.length
              ? `\n另有 ${result.failed.length} 项未恢复：${describeFailures(result.failed)}`
              : "";
            return text(`已从回收站恢复 ${result.restored} 项：\n${lines.join("\n")}${tail}`);
          }
          const result = deleteTrash(db, parsed.entries);
          if (!result.deleted) {
            return text(`彻底删除失败：${describeFailures(result.failed) || "没有可删除的条目"}`, true);
          }
          const lines = result.items.map((item) => `- [${TRASH_APP_LABELS[item.app]}] ${item.title}（${item.app}:${item.id}）`);
          const tail = result.failed.length
            ? `\n另有 ${result.failed.length} 项未删除：${describeFailures(result.failed)}`
            : "";
          return text(`已从回收站彻底删除 ${result.deleted} 项（不可恢复）：\n${lines.join("\n")}${tail}`);
        },
      },
      {
        name: "office_capabilities",
        label: "办公套件能力目录",
        description:
          "概括办公套件的应用和能力时用 summaryOnly=true。查询 HTTP 接口和工具参数时指定 app，默认含完整 schema。目录列出已注册能力，实际权限以本次会话为准。",
        risk: "read",
        parameters: {
          type: "object",
          properties: {
            app: { type: "string", enum: ["docs", "sheets", "slides"], description: "可选：只看某个应用" },
            summaryOnly: { type: "boolean", description: "只看应用简介和共享工具，不展开接口及参数" },
          },
        },
        execute(_context, args) {
          const wantApp = cleanText(args.app, 20);
          const apps = wantApp ? registeredApps.filter((app) => app.id === wantApp) : registeredApps;
          // Keep all app summaries ahead of the first large schema. Readers
          // with a small excerpt budget still see the scope of the catalog.
          const overview = {
            suite: "Heron 办公套件",
            scope: "已注册的功能目录。会话可用性受工作台范围和工具开关限制。",
            sharedTools: catalog.tools.map(tool => tool.name),
            overview: apps.map(({id, label, description, plugin}) => ({
              id, label, description,
              examples: plugin.tools.slice(0, 3).map(({name, label}) => [name, label]),
            })),
          };
          if (args.summaryOnly === true) return text(JSON.stringify(overview));
          const payload = {
            ...overview,
            apps: apps.map((app) => ({
              id: app.id,
              label: app.label,
              description: app.description,
              api: app.api,
              tools: app.plugin.tools.map((tool) => ({
                name: tool.name,
                label: tool.label,
                description: tool.description,
                risk: tool.risk,
                parameters: tool.parameters,
              })),
            })),
          };
          return text(JSON.stringify(payload, null, 2));
        },
      },
    ],
    chatHint:
      "内置在线文档、在线表格与在线演示（对标飞书）：可以创建、搜索、编辑、导出，用云空间文件夹整理内容，并在跨应用回收站里统一恢复或彻底删除。",
    workerInstructions:
      "用户拥有 Heron 办公套件：在线文档（docs_*）、在线表格（sheets_*）、在线演示（slides_*）。需要查找内容时先用 office_search；整理内容时用 office_list_folders / office_create_folder / office_move_to_folder；三个应用共用跨应用回收站，用 office_trash 统一查看 / 批量恢复 / 批量彻底删除（delete 不可逆，用户明确要求时才用）。写操作前先读取现有内容，避免覆盖用户数据。",
  };
  return catalog;
}
