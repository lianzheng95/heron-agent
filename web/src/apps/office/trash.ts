/**
 * 跨应用回收站前端纯函数（Batch 11，v0.26.0）。
 *
 * 这里刻意不 import React：套件外壳的回收站面板（`TrashPanel.tsx`）用它做排序、
 * 过滤、分组与多选，测试也能直接 import 这些函数断言行为（与 sheets/utils.ts、
 * docs/model.ts 等既有做法一致）。
 */
import type { OfficeAppId, OfficeTrashCounts, OfficeTrashFailure, OfficeTrashItem } from "./types";

/** 回收站筛选 tabs：全部 / 文档 / 表格 / 演示。 */
export type TrashFilter = "all" | OfficeAppId;

export interface TrashAppMeta {
  id: TrashFilter;
  label: string;
  icon: string;
}

export const TRASH_APP_META: readonly TrashAppMeta[] = [
  { id: "all", label: "全部", icon: "🗑️" },
  { id: "docs", label: "文档", icon: "📄" },
  { id: "sheets", label: "表格", icon: "📊" },
  { id: "slides", label: "演示", icon: "🖼️" },
];

export const TRASH_PAGE_SIZE = 50;

const APP_LABELS: Record<OfficeAppId, string> = { docs: "文档", sheets: "表格", slides: "演示" };
const APP_ICONS: Record<OfficeAppId, string> = { docs: "📄", sheets: "📊", slides: "🖼️" };
const APP_ORDER: Record<OfficeAppId, number> = { docs: 0, sheets: 1, slides: 2 };

export function trashAppLabel(app: string): string {
  return APP_LABELS[app as OfficeAppId] ?? app;
}

export function trashAppIcon(app: OfficeAppId): string {
  return APP_ICONS[app] ?? "📄";
}

export function trashFilterLabel(filter: TrashFilter): string {
  return TRASH_APP_META.find((entry) => entry.id === filter)?.label ?? "全部";
}

/** 稳定的条目键：同一 id 在不同应用里可能重复，必须带 app 前缀。 */
export function trashItemKey(item: Pick<OfficeTrashItem, "app" | "id">): string {
  return `${item.app}:${item.id}`;
}

/** 最近删除的在前；时间相同按应用顺序 + id，保证前端合并分页结果稳定。 */
export function compareTrashItems(a: OfficeTrashItem, b: OfficeTrashItem): number {
  const aTime = a.trashedAt || a.updatedAt;
  const bTime = b.trashedAt || b.updatedAt;
  if (aTime !== bTime) return bTime.localeCompare(aTime);
  if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
  const byApp = (APP_ORDER[a.app] ?? 0) - (APP_ORDER[b.app] ?? 0);
  if (byApp !== 0) return byApp;
  return a.id.localeCompare(b.id);
}

export function sortTrashItems(items: readonly OfficeTrashItem[]): OfficeTrashItem[] {
  return [...items].sort(compareTrashItems);
}

export function filterTrashItems(items: readonly OfficeTrashItem[], filter: TrashFilter): OfficeTrashItem[] {
  if (filter === "all") return [...items];
  return items.filter((item) => item.app === filter);
}

/** 按应用分组（“文档 / 表格 / 演示”三段），供列表分区或测试断言使用。 */
export function groupTrashByApp(items: readonly OfficeTrashItem[]): Record<OfficeAppId, OfficeTrashItem[]> {
  const groups: Record<OfficeAppId, OfficeTrashItem[]> = { docs: [], sheets: [], slides: [] };
  for (const item of items) groups[item.app].push(item);
  return groups;
}

export function countTrashByApp(items: readonly OfficeTrashItem[]): OfficeTrashCounts {
  const counts: OfficeTrashCounts = { docs: 0, sheets: 0, slides: 0 };
  for (const item of items) counts[item.app] += 1;
  return counts;
}

/** 合并分页结果：按 app:id 去重后重排，避免刷新/加载更多时出现重复行。 */
export function mergeTrashPages(
  current: readonly OfficeTrashItem[],
  incoming: readonly OfficeTrashItem[],
): OfficeTrashItem[] {
  const byKey = new Map<string, OfficeTrashItem>();
  for (const item of current) byKey.set(trashItemKey(item), item);
  for (const item of incoming) byKey.set(trashItemKey(item), item);
  return sortTrashItems([...byKey.values()]);
}

/** 不可变地切换一项选中状态；`selected` 显式传入时按值设置。 */
export function toggleTrashSelection(
  selection: ReadonlySet<string>,
  key: string,
  selected?: boolean,
): Set<string> {
  const next = new Set(selection);
  const shouldSelect = selected ?? !next.has(key);
  if (shouldSelect) next.add(key);
  else next.delete(key);
  return next;
}

export function selectAllTrashKeys(items: readonly OfficeTrashItem[]): Set<string> {
  return new Set(items.map((item) => trashItemKey(item)));
}

export function trashSelectionCount(selection: ReadonlySet<string>): number {
  return selection.size;
}

export function selectedTrashItems(
  items: readonly OfficeTrashItem[],
  selection: ReadonlySet<string>,
): OfficeTrashItem[] {
  return items.filter((item) => selection.has(trashItemKey(item)));
}

/** 把选中集合转成批量 API 需要的 `{app,id}` 列表（保持 items 顺序）。 */
export function trashItemsForKeys(
  items: readonly OfficeTrashItem[],
  selection: ReadonlySet<string>,
): Array<Pick<OfficeTrashItem, "app" | "id">> {
  return selectedTrashItems(items, selection).map((item) => ({ app: item.app, id: item.id }));
}

/** `全部 12 项：文档 5 / 表格 4 / 演示 3` 的紧凑中文摘要。 */
export function summarizeTrashCounts(counts: OfficeTrashCounts): string {
  const total = counts.docs + counts.sheets + counts.slides;
  return `共 ${total} 项（文档 ${counts.docs} / 表格 ${counts.sheets} / 演示 ${counts.slides}）`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 删除时间展示：本地时区 `YYYY-MM-DD HH:mm`；非法值原样返回，避免渲染崩溃。 */
export function formatTrashedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "—";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 每行右侧的规模摘要：文档字数 / 表格工作表数 / 演示页数。 */
export function trashItemMetaText(item: OfficeTrashItem): string {
  const meta = item.meta ?? {};
  if (item.app === "docs") {
    return typeof meta.words === "number" ? `${meta.words} 字` : "";
  }
  if (item.app === "sheets") {
    return typeof meta.sheets === "number" ? `${meta.sheets} 个工作表` : "";
  }
  return typeof meta.slides === "number" ? `${meta.slides} 页` : "";
}

/** 批量失败原因摘要（最多列 2 条，避免 toast 过长）。 */
export function describeTrashFailures(failures: readonly OfficeTrashFailure[], limit = 2): string {
  if (!failures.length) return "";
  const shown = failures
    .slice(0, limit)
    .map((failure) => `${trashAppLabel(failure.app)}「${failure.id}」：${failure.error}`)
    .join("；");
  const rest = failures.length - Math.min(limit, failures.length);
  return rest > 0 ? `${shown}；另有 ${rest} 项失败` : shown;
}
