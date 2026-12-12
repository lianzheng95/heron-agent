/**
 * 在线表格 — 数据透视表面板（Round 4）。
 *
 * 左侧是已有透视表列表（预览/编辑/导出 CSV/删除），右侧是创建/编辑表单与
 * 实时预览。所有计算都在服务端 pivot.ts 完成，这里只负责：
 *   - 通过 `readSheetRange` 读取数据源首行，给出可点的字段候选；
 *   - 用 `sheets-pivot-panel / sheets-pivot-form / sheets-pivot-preview` 暴露稳定 testid；
 *   - 保存后回调 `onChanged()`，让编辑器重新拉取工作簿（透视表定义存在 SheetTab 上）。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { OfficeNotify } from "../types";
import {
  createPivotTable,
  deletePivotTable,
  exportPivotCsv,
  listPivotTables,
  pivotValueLabel,
  previewPivotTable,
  readSheetRange,
  refreshPivotTable,
  updatePivotTable,
} from "./api";
import type { PivotTableInput } from "./api";
import { REVISION_CONFLICT_NOTICE, isRevisionConflictError } from "./revision";
import {
  cellKey,
  colLabel,
  formatPivotRefreshedAt,
  formatRangeRange,
  parseRangeInput,
  pivotDisplayRows,
  pivotFieldOptionsSummaryText,
  pivotHierarchySummaryText,
  pivotToggleExpandedPath,
} from "./utils";
import type {
  PivotAggregate,
  PivotFieldOption,
  PivotFieldSort,
  PivotMatrix,
  PivotPreviewPayload,
  PivotTableLocation,
  SheetTab,
} from "./types";

const AGGREGATES: Array<{ value: PivotAggregate; label: string }> = [
  { value: "sum", label: "求和" },
  { value: "count", label: "计数" },
  { value: "average", label: "平均值" },
  { value: "min", label: "最小值" },
  { value: "max", label: "最大值" },
];

interface ValueDraft {
  field: string;
  aggregate: PivotAggregate;
}

interface FilterDraft {
  field: string;
  valuesText: string;
}

/** Batch 4：计算字段草稿（label 同时是公式里可引用的别名）。 */
interface CalculatedDraft {
  label: string;
  formula: string;
}

/** Batch 13：行/列字段高级设置草稿（TopN 用字符串承接输入，保存时再校验）。 */
interface FieldOptionDraft {
  sort: PivotFieldSort;
  filter: string[];
  topN: string;
}

const emptyFieldOption = (): FieldOptionDraft => ({ sort: "none", filter: [], topN: "" });

/** 字段草稿 → 可落库的 fieldOptions（忽略空选项、不合法 TopN 由调用方先校验）。 */
function buildFieldOptions(
  fields: readonly string[],
  drafts: Record<string, FieldOptionDraft>,
): Record<string, PivotFieldOption> | undefined {
  const options: Record<string, PivotFieldOption> = {};
  for (const field of fields) {
    const draft = drafts[field];
    if (!draft) continue;
    const topN = Number(draft.topN);
    const option: PivotFieldOption = {
      ...(draft.sort !== "none" ? { sort: draft.sort } : {}),
      ...(draft.filter.length ? { filter: [...draft.filter] } : {}),
      ...(draft.topN.trim() && Number.isInteger(topN) && topN >= 1 && topN <= 100 ? { topN } : {}),
    };
    if (option.sort || option.filter?.length || option.topN !== undefined) options[field] = option;
  }
  return Object.keys(options).length ? options : undefined;
}

/** 已保存的 fieldOptions → 表单草稿（排序缺省 none，TopN 转字符串）。 */
function fieldOptionDraftsFrom(options: Record<string, PivotFieldOption> | undefined): Record<string, FieldOptionDraft> {
  const drafts: Record<string, FieldOptionDraft> = {};
  for (const [field, option] of Object.entries(options ?? {})) {
    drafts[field] = {
      sort: option.sort === "asc" || option.sort === "desc" ? option.sort : "none",
      filter: option.filter ? [...option.filter] : [],
      topN: option.topN !== undefined ? String(option.topN) : "",
    };
  }
  return drafts;
}

export interface PivotPanelProps {
  itemId: string;
  activeSheet: SheetTab;
  sheets: SheetTab[];
  /** 默认数据源区域（通常取当前表的已用区域）。 */
  defaultRange: string;
  notify: OfficeNotify;
  onClose: () => void;
  /** 透视表定义变化后刷新编辑器里的工作簿状态。 */
  onChanged: () => Promise<void> | void;
  /** 当前服务端 revision（写请求的 expectedRevision）。 */
  getExpectedRevision: () => number;
  /** 写请求成功后把响应里的新 revision 同步给编辑器。 */
  onRevision: (revision: number) => void;
  /** 409 冲突时让编辑器重新拉取工作簿并提示。 */
  onConflict: () => Promise<unknown> | void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function splitFields(text: string): string[] {
  return text
    .split(/[,，、\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function appendField(setter: (updater: (previous: string) => string) => void, field: string): void {
  setter((previous) => {
    const fields = splitFields(previous);
    if (fields.includes(field)) return previous;
    return [...fields, field].join(", ");
  });
}

/** 客户端表头归一化：空表头 → 列B，重复表头 → « (2)»（与服务端 pivot.ts 规则一致）。 */
function normalizeHeaders(displays: Array<string | undefined>, startCol: number): string[] {
  const used = new Map<string, number>();
  const result: string[] = [];
  let lastNonEmpty = -1;
  displays.forEach((display, index) => {
    if ((display ?? "").trim() !== "") lastNonEmpty = index;
  });
  if (lastNonEmpty < 0) return [];
  for (let index = 0; index <= lastNonEmpty; index += 1) {
    const raw = (displays[index] ?? "").trim();
    let name = raw || `列${colLabel(startCol + index)}`;
    const seen = used.get(name.toLowerCase()) ?? 0;
    used.set(name.toLowerCase(), seen + 1);
    if (seen > 0) name = `${name} (${seen + 1})`;
    result.push(name);
  }
  return result;
}

export function PivotPanel(props: PivotPanelProps) {
  const { itemId, activeSheet, sheets, defaultRange, notify, onClose, onChanged, getExpectedRevision, onRevision, onConflict } = props;
  const [pivots, setPivots] = useState<PivotTableLocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [previewNonce, setPreviewNonce] = useState(0);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState("");
  const [matrix, setMatrix] = useState<PivotMatrix | null>(null);
  const [previewMeta, setPreviewMeta] = useState<PivotPreviewPayload | null>(null);

  const [mode, setMode] = useState<"create" | "edit">("create");
  const [editingId, setEditingId] = useState("");
  const [name, setName] = useState("");
  const [hostSheetId, setHostSheetId] = useState(activeSheet.id);
  const [sourceSheetId, setSourceSheetId] = useState(activeSheet.id);
  const [sourceRange, setSourceRange] = useState(defaultRange);
  const [headers, setHeaders] = useState<string[]>([]);
  const [headersLoading, setHeadersLoading] = useState(false);
  const [rowsText, setRowsText] = useState("");
  const [columnsText, setColumnsText] = useState("");
  const [valueDrafts, setValueDrafts] = useState<ValueDraft[]>([{ field: "", aggregate: "sum" }]);
  const [filterDrafts, setFilterDrafts] = useState<FilterDraft[]>([]);
  const [calculatedDrafts, setCalculatedDrafts] = useState<CalculatedDraft[]>([]);
  /** Batch 13：数据源各字段的候选显示值（筛选多选下拉，去重保序、≤100）。 */
  const [fieldValues, setFieldValues] = useState<Record<string, string[]>>({});
  /** Batch 13：行/列字段高级设置草稿（键为字段名）。 */
  const [fieldOptionDrafts, setFieldOptionDrafts] = useState<Record<string, FieldOptionDraft>>({});

  /** Batch 13：行/列字段列表（去重、保持输入顺序），字段设置区按它渲染。 */
  const dimensionFields = useMemo(() => {
    const fields: string[] = [];
    const seen = new Set<string>();
    for (const field of [...splitFields(rowsText), ...splitFields(columnsText)]) {
      const key = field.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      fields.push(field);
    }
    return fields;
  }, [rowsText, columnsText]);
  const dimensionFieldsKey = dimensionFields.join("\u0000");

  const headerOptions = useMemo(
    () => headers.filter((header) => header.trim() !== ""),
    [headers],
  );

  const loadHeaders = useCallback(
    async (sheetId: string, rangeText: string) => {
      const target = sheets.find((sheet) => sheet.id === sheetId) ?? activeSheet;
      const range = rangeText.trim() || defaultRange;
      const parsed = parseRangeInput(
        range,
        target,
        sheets.map((sheet) => sheet.name),
      );
      if (!parsed) {
        setHeaders([]);
        setFieldValues({});
        return;
      }
      setHeadersLoading(true);
      try {
        const payload = await readSheetRange(itemId, target.id, formatRangeRange(parsed));
        const byRef = new Map(payload.cells.map((cell) => [cell.ref, cell]));
        const width = parsed.endCol - parsed.startCol + 1;
        const displays: Array<string | undefined> = [];
        for (let index = 0; index < width; index += 1) {
          const ref = cellKey(parsed.startRow, parsed.startCol + index);
          displays.push(byRef.get(ref)?.display);
        }
        const normalized = normalizeHeaders(displays, parsed.startCol);
        setHeaders(normalized);
        // Batch 13：顺便收集每个字段的候选显示值（筛选多选下拉用；去重保序、≤100）。
        const valuesByHeader: Record<string, string[]> = {};
        for (let index = 0; index < normalized.length; index += 1) {
          const seen = new Set<string>();
          const values: string[] = [];
          for (let row = parsed.startRow + 1; row <= parsed.endRow && values.length < 100; row += 1) {
            const display = byRef.get(cellKey(row, parsed.startCol + index))?.display;
            const text = (display ?? "").trim();
            if (!text || seen.has(text)) continue;
            seen.add(text);
            values.push(text);
          }
          valuesByHeader[normalized[index]] = values;
        }
        setFieldValues(valuesByHeader);
      } catch (err) {
        setHeaders([]);
        setFieldValues({});
        setError(errorMessage(err));
      } finally {
        setHeadersLoading(false);
      }
    },
    [activeSheet, defaultRange, itemId, sheets],
  );

  const refreshList = useCallback(
    async (preferredId?: string) => {
      setLoading(true);
      try {
        const list = await listPivotTables(itemId);
        setPivots(list);
        setSelectedId((current) => {
          if (preferredId && list.some((entry) => entry.pivotTable.id === preferredId)) return preferredId;
          if (list.some((entry) => entry.pivotTable.id === current)) return current;
          return list[0]?.pivotTable.id ?? "";
        });
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [itemId],
  );

  useEffect(() => {
    void refreshList();
    void loadHeaders(activeSheet.id, defaultRange);
    // 只在打开面板时初始化一次；后续由显式的「读取表头」「重置」触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  useEffect(() => {
    if (!selectedId) {
      setMatrix(null);
      setPreviewMeta(null);
      setRefreshedAt("");
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setError("");
    previewPivotTable(itemId, selectedId)
      .then((payload) => {
        if (cancelled) return;
        setMatrix(payload.matrix);
        setPreviewMeta(payload);
        setRefreshedAt(payload.refreshedAt ?? "");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMatrix(null);
        setPreviewMeta(null);
        setRefreshedAt("");
        setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [itemId, selectedId, previewNonce]);

  // Batch 13：行/列字段变化时补齐字段设置草稿（已有草稿保留，便于临时改字段名再改回）。
  useEffect(() => {
    setFieldOptionDrafts((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const field of dimensionFields) {
        if (next[field]) continue;
        next[field] = emptyFieldOption();
        changed = true;
      }
      return changed ? next : previous;
    });
    // dimensionFields 由 rowsText/columnsText 派生，join 后的 key 已覆盖内容变化。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dimensionFieldsKey]);

  const resetForm = () => {
    setMode("create");
    setEditingId("");
    setName("");
    setHostSheetId(activeSheet.id);
    setSourceSheetId(activeSheet.id);
    setSourceRange(defaultRange);
    setRowsText("");
    setColumnsText("");
    setValueDrafts([{ field: "", aggregate: "sum" }]);
    setFilterDrafts([]);
    setCalculatedDrafts([]);
    setFieldOptionDrafts({});
    setFieldValues({});
    setError("");
    void loadHeaders(activeSheet.id, defaultRange);
  };

  const fillForm = (entry: PivotTableLocation) => {
    setMode("edit");
    setEditingId(entry.pivotTable.id);
    setName(entry.pivotTable.name);
    setHostSheetId(entry.sheetId);
    setSourceSheetId(entry.pivotTable.source.sheetId);
    setSourceRange(entry.pivotTable.source.range);
    setRowsText(entry.pivotTable.rows.join(", "));
    setColumnsText((entry.pivotTable.columns ?? []).join(", "));
    setValueDrafts(
      entry.pivotTable.values.length
        ? entry.pivotTable.values.map((value) => ({ field: value.field, aggregate: value.aggregate }))
        : [{ field: "", aggregate: "sum" }],
    );
    setFilterDrafts(
      (entry.pivotTable.filters ?? []).map((filter) => ({
        field: filter.field,
        valuesText: filter.values.join(", "),
      })),
    );
    setCalculatedDrafts(
      (entry.pivotTable.calculated ?? []).map((field) => ({ label: field.label, formula: field.formula })),
    );
    setFieldOptionDrafts(fieldOptionDraftsFrom(entry.pivotTable.fieldOptions));
    setError("");
    void loadHeaders(entry.pivotTable.source.sheetId, entry.pivotTable.source.range);
  };

  const updateFieldOptionDraft = (field: string, patch: Partial<FieldOptionDraft>): void => {
    setFieldOptionDrafts((previous) => ({
      ...previous,
      [field]: {
        ...(previous[field] ?? emptyFieldOption()),
        ...patch,
      },
    }));
  };

  const save = async () => {
    const rows = splitFields(rowsText);
    const columns = splitFields(columnsText);
    const values = valueDrafts
      .map((draft) => ({ field: draft.field.trim(), aggregate: draft.aggregate }))
      .filter((draft) => draft.field);
    const filters = filterDrafts
      .map((draft) => ({ field: draft.field.trim(), values: splitFields(draft.valuesText) }))
      .filter((draft) => draft.field && draft.values.length);
    const calculated = calculatedDrafts
      .map((draft) => ({ label: draft.label.trim(), formula: draft.formula.trim().replace(/^=/, "") }))
      .filter((draft) => draft.label && draft.formula)
      .slice(0, 10);
    // Batch 13：字段设置校验（Top N 1–100 的整数；筛选值随 select 多选，天然合法）。
    for (const field of dimensionFields) {
      const draft = fieldOptionDrafts[field];
      if (!draft || !draft.topN.trim()) continue;
      const topN = Number(draft.topN);
      if (!Number.isInteger(topN) || topN < 1 || topN > 100) {
        setError(`字段「${field}」的 Top N 必须是 1–100 的整数`);
        return;
      }
    }
    const fieldOptions = buildFieldOptions(dimensionFields, fieldOptionDrafts);
    if (!sourceRange.trim()) {
      setError("请填写数据源区域（首行必须是表头，如 A1:D100）");
      return;
    }
    if (!rows.length) {
      setError("请至少填写 1 个行字段（可点数据源表头旁的「行」快速添加）");
      return;
    }
    if (!values.length) {
      setError("请至少添加 1 个值字段与聚合方式");
      return;
    }
    const input: PivotTableInput = {
      sheetId: hostSheetId,
      ...(name.trim() ? { name: name.trim() } : {}),
      source: { sheetId: sourceSheetId, range: sourceRange.trim() },
      rows,
      ...(columns.length ? { columns } : {}),
      values,
      ...(filters.length ? { filters } : {}),
      ...(calculated.length ? { calculated } : {}),
      ...(fieldOptions ? { fieldOptions } : {}),
    };
    setSaving(true);
    setError("");
    const expected = getExpectedRevision();
    try {
      if (mode === "edit" && editingId) {
        const updated = await updatePivotTable(itemId, editingId, input, expected);
        if (typeof updated.revision === "number") onRevision(updated.revision);
        notify(`已更新数据透视表《${updated.pivotTable.name}》`, "ok");
        await refreshList(updated.pivotTable.id);
        fillForm(updated);
      } else {
        const created = await createPivotTable(itemId, input, expected);
        if (typeof created.revision === "number") onRevision(created.revision);
        notify(`已创建数据透视表《${created.pivotTable.name}》`, "ok");
        await refreshList(created.pivotTable.id);
        fillForm(created);
      }
      await onChanged();
    } catch (err) {
      if (isRevisionConflictError(err)) {
        // 乐观并发冲突：由编辑器重新拉取最新工作簿并提示，面板只展示原因。
        setError(REVISION_CONFLICT_NOTICE);
        await onConflict();
        return;
      }
      const message = errorMessage(err);
      setError(message);
      notify(message, "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (entry: PivotTableLocation) => {
    setSaving(true);
    setError("");
    try {
      const deleted = await deletePivotTable(itemId, entry.pivotTable.id, getExpectedRevision());
      if (typeof deleted.revision === "number") onRevision(deleted.revision);
      notify(`已删除数据透视表《${entry.pivotTable.name}》`, "ok");
      setSelectedId((current) => (current === entry.pivotTable.id ? "" : current));
      await refreshList();
      await onChanged();
    } catch (err) {
      if (isRevisionConflictError(err)) {
        setError(REVISION_CONFLICT_NOTICE);
        await onConflict();
        return;
      }
      const message = errorMessage(err);
      setError(message);
      notify(message, "error");
    } finally {
      setSaving(false);
    }
  };

  const download = async (entry: PivotTableLocation) => {
    try {
      await exportPivotCsv(
        itemId,
        entry.pivotTable.id,
        `${entry.pivotTable.name}.csv`,
      );
      notify(`已导出《${entry.pivotTable.name}》的透视结果 CSV`, "ok");
    } catch (err) {
      notify(errorMessage(err), "error");
    }
  };

  /**
   * Batch 13：刷新透视表 —— 调 `POST .../refresh`（只读重算，不写工作簿），
   * 返回最新的 preview + refreshedAt + revision；带 expectedRevision，过期时按 409 冲突流程刷新工作簿。
   */
  const refreshPreview = async (): Promise<void> => {
    if (!selectedId || refreshing) return;
    setRefreshing(true);
    setError("");
    try {
      const payload = await refreshPivotTable(itemId, selectedId, getExpectedRevision());
      setMatrix(payload.matrix);
      setPreviewMeta(payload);
      setRefreshedAt(payload.refreshedAt ?? "");
      notify(
        `已刷新《${payload.pivotTable.name}》：${payload.matrix.meta.rowGroups} 行 · ${formatPivotRefreshedAt(payload.refreshedAt)}`,
        "ok",
      );
    } catch (err) {
      if (isRevisionConflictError(err)) {
        setError(REVISION_CONFLICT_NOTICE);
        await onConflict();
        return;
      }
      const message = errorMessage(err);
      setError(message);
      notify(message, "error");
    } finally {
      setRefreshing(false);
    }
  };

  /**
   * Batch 14：展开/折叠行层级 —— 新的 expanded 路径列表 PATCH 到透视表定义
   * （写操作：带 expectedRevision；保护校验由服务端完成），随后刷新预览让折叠状态生效。
   * `expanded: null` = 回到缺省全部展开；`expanded: []` = 全部折叠。
   */
  const saveExpanded = async (next: string[] | null, successText: string): Promise<void> => {
    if (!selectedId || saving) return;
    setSaving(true);
    setError("");
    try {
      const updated = await updatePivotTable(itemId, selectedId, { expanded: next }, getExpectedRevision());
      if (typeof updated.revision === "number") onRevision(updated.revision);
      notify(successText, "ok");
      await refreshList(updated.pivotTable.id);
      await onChanged();
      setPreviewNonce((value) => value + 1);
    } catch (err) {
      if (isRevisionConflictError(err)) {
        setError(REVISION_CONFLICT_NOTICE);
        await onConflict();
        return;
      }
      const message = errorMessage(err);
      setError(message);
      notify(message, "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleHierarchy = (path: string): void => {
    if (!matrix?.hierarchy) return;
    void saveExpanded(pivotToggleExpandedPath(matrix.hierarchy, path), "已更新行层级展开状态");
  };
  const expandAllHierarchy = (): void => {
    void saveExpanded(null, "已展开全部行层级");
  };
  const collapseAllHierarchy = (): void => {
    void saveExpanded([], "已折叠全部行层级");
  };

  const previewTable = (() => {
    if (!matrix || !previewMeta) {
      return previewLoading ? (
        <p className="office-hint" role="status">
          正在计算透视结果…
        </p>
      ) : (
        <p className="office-hint">保存或选择左侧透视表后，这里会显示行列聚合结果。</p>
      );
    }
    const hasColFields = matrix.colFields.length > 0;
    const calculated = matrix.calculated;
    const calculatedFields = calculated?.fields ?? [];
    const fieldOptionsSummary = pivotFieldOptionsSummaryText(previewMeta.fieldOptions);
    // Batch 14：父级行 + 叶子行的显示序列（折叠父级只显示聚合行）。
    const displayEntries = pivotDisplayRows(matrix);
    const hierarchySummary = pivotHierarchySummaryText(matrix.hierarchy);
    const columnCount =
      1 +
      matrix.colKeys.length * matrix.valueFields.length +
      matrix.colKeys.length * calculatedFields.length +
      (hasColFields ? matrix.valueFields.length + calculatedFields.length : 0);
    return (
      <div className="sh-pivot-preview" data-testid="sheets-pivot-preview">
        <div className="sh-pivot-preview-head">
          <strong>预览 · {previewMeta.pivotTable.name}</strong>
          <span className="office-hint">
            {matrix.meta.rowGroups} 行 × {matrix.meta.colGroups} 列 × {matrix.meta.valueCount} 个值
            {calculatedFields.length ? ` + ${calculatedFields.length} 个计算字段` : ""}
          </span>
          {hierarchySummary && (
            <span className="office-hint sh-pivot-hierarchy-summary" data-testid="sheets-pivot-hierarchy-summary">
              {hierarchySummary}
            </span>
          )}
          {matrix.hierarchy && (
            <span className="sh-pivot-hierarchy-actions">
              <button
                type="button"
                className="office-op-btn"
                data-testid="sheets-pivot-expand-all"
                disabled={saving || previewLoading}
                onClick={expandAllHierarchy}
              >
                全部展开
              </button>
              <button
                type="button"
                className="office-op-btn"
                data-testid="sheets-pivot-collapse-all"
                disabled={saving || previewLoading}
                onClick={collapseAllHierarchy}
              >
                全部折叠
              </button>
            </span>
          )}
          <span className="office-hint" data-testid="sheets-pivot-refreshed-at">
            最后刷新 {formatPivotRefreshedAt(refreshedAt)} · 结果 {matrix.rows.length} 行
          </span>
          <button
            type="button"
            className="office-btn"
            data-testid="sheets-pivot-refresh"
            disabled={previewLoading || refreshing}
            onClick={() => void refreshPreview()}
          >
            {refreshing ? "刷新中…" : "刷新"}
          </button>
          <button type="button" className="office-btn" onClick={() => void download(previewMeta)}>
            导出 CSV
          </button>
        </div>
        {fieldOptionsSummary && (
          <p className="sh-pivot-fieldoptions-hint" data-testid="sheets-pivot-field-options-summary">
            字段设置：{fieldOptionsSummary}
          </p>
        )}
        {matrix.meta.warnings.length > 0 && (
          <p className="sh-pivot-warning" data-testid="sheets-pivot-warning">
            {matrix.meta.warnings.slice(0, 3).join("；")}
            {matrix.meta.warnings.length > 3 ? `；…共 ${matrix.meta.warnings.length} 条提示` : ""}
          </p>
        )}
        <div className="sh-pivot-table-wrap">
          <table className="sh-pivot-table">
            <thead>
              <tr>
                <th className="sh-pivot-row-head">行 / 列</th>
                {matrix.colKeys.flatMap((colKey, colIndex) => [
                  ...matrix.valueFields.map((value, valueIndex) => (
                    <th key={`head-${colIndex}-${valueIndex}`}>
                      {colKey ? `${colKey} · ${pivotValueLabel(value)}` : pivotValueLabel(value)}
                    </th>
                  )),
                  ...calculatedFields.map((field, fieldIndex) => (
                    <th key={`calc-head-${colIndex}-${fieldIndex}`} className="sh-pivot-calculated-head">
                      {colKey ? `${colKey} · ${field.label}` : field.label}
                    </th>
                  )),
                ])}
                {hasColFields &&
                  matrix.valueFields.map((value, valueIndex) => (
                    <th key={`total-head-${valueIndex}`} className="sh-pivot-total">
                      总计 · {pivotValueLabel(value)}
                    </th>
                  ))}
                {hasColFields &&
                  calculatedFields.map((field, fieldIndex) => (
                    <th key={`calc-total-head-${fieldIndex}`} className="sh-pivot-total">
                      总计 · {field.label}
                    </th>
                  ))}
              </tr>
            </thead>
            <tbody>
              {displayEntries.length === 0 && (
                <tr>
                  <td className="sh-pivot-empty" colSpan={columnCount}>
                    没有符合条件的明细行（检查数据源区域与过滤条件）
                  </td>
                </tr>
              )}
              {displayEntries.map((entry, entryIndex) => {
                if (entry.kind === "group") {
                  const node = entry.node;
                  return (
                    <tr
                      key={`group-${entryIndex}-${node.path}`}
                      className="sh-pivot-group-row"
                      data-testid="sheet-pivot-group-row"
                      data-level={node.level}
                      data-path={node.path}
                      data-expanded={node.expanded ? "1" : "0"}
                    >
                      <th
                        className="sh-pivot-row-head sh-pivot-group-head"
                        style={{ paddingLeft: `${6 + node.level * 14}px` }}
                      >
                        <button
                          type="button"
                          className="sh-pivot-hierarchy-toggle"
                          data-testid="sheet-pivot-hierarchy-toggle"
                          data-path={node.path}
                          data-expanded={node.expanded ? "1" : "0"}
                          aria-label={`${node.expanded ? "折叠" : "展开"} ${node.label}`}
                          disabled={saving}
                          onClick={() => toggleHierarchy(node.path)}
                        >
                          {node.expanded ? "▾" : "▸"}
                        </button>
                        <span className="sh-pivot-group-label">{node.label}</span>
                        <span className="sh-pivot-group-count">{node.leafCount} 项</span>
                      </th>
                      {node.cells.flatMap((column, colIndex) =>
                        column.map((value, valueIndex) => (
                          <td
                            key={`group-cell-${entryIndex}-${colIndex}-${valueIndex}`}
                            className={`sh-pivot-subtotal ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                          >
                            {value.display}
                          </td>
                        )),
                      )}
                      {calculated &&
                        (node.calculatedCells ?? []).flatMap((column, colIndex) =>
                          column.map((value, valueIndex) => (
                            <td
                              key={`group-calc-${entryIndex}-${colIndex}-${valueIndex}`}
                              className={`sh-pivot-subtotal sh-pivot-calculated ${
                                value.error ? "sh-pivot-error-cell" : "sh-pivot-num"
                              }`}
                            >
                              {value.display}
                            </td>
                          )),
                        )}
                      {hasColFields &&
                        node.rowTotals.map((value, valueIndex) => (
                          <td
                            key={`group-total-${entryIndex}-${valueIndex}`}
                            className={`sh-pivot-subtotal ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                          >
                            {value.display}
                          </td>
                        ))}
                      {hasColFields &&
                        calculated &&
                        (node.calculatedRowTotals ?? []).map((value, valueIndex) => (
                          <td
                            key={`group-calc-total-${entryIndex}-${valueIndex}`}
                            className={`sh-pivot-subtotal ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                          >
                            {value.display}
                          </td>
                        ))}
                    </tr>
                  );
                }
                const row = entry.row;
                const rowIndex = entry.rowIndex;
                return (
                  <tr key={`row-${rowIndex}-${row.key}`} data-testid="sheet-pivot-leaf-row">
                    <th
                      className="sh-pivot-row-head"
                      data-testid="sheet-pivot-row-head"
                      style={
                        matrix.hierarchy
                          ? { paddingLeft: `${6 + ((row.level ?? 0) + 1) * 14}px` }
                          : undefined
                      }
                    >
                      {row.key}
                    </th>
                    {row.cells.flatMap((column, colIndex) =>
                      column.map((value, valueIndex) => (
                        <td
                          key={`cell-${rowIndex}-${colIndex}-${valueIndex}`}
                          className={value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}
                        >
                          {value.display}
                        </td>
                      )),
                    )}
                    {calculated &&
                      (calculated.cells[rowIndex] ?? []).flatMap((column, colIndex) =>
                        column.map((value, valueIndex) => (
                          <td
                            key={`calc-cell-${rowIndex}-${colIndex}-${valueIndex}`}
                            className={`sh-pivot-calculated ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                          >
                            {value.display}
                          </td>
                        )),
                      )}
                    {hasColFields &&
                      matrix.rowTotals[rowIndex].map((value, valueIndex) => (
                        <td
                          key={`row-total-${rowIndex}-${valueIndex}`}
                          className={`sh-pivot-total ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                        >
                          {value.display}
                        </td>
                      ))}
                    {hasColFields &&
                      calculated?.rowTotals[rowIndex].map((value, valueIndex) => (
                        <td
                          key={`calc-row-total-${rowIndex}-${valueIndex}`}
                          className={`sh-pivot-total ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                        >
                          {value.display}
                        </td>
                      ))}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th className="sh-pivot-row-head">总计</th>
                {matrix.colTotals.flatMap((column, colIndex) =>
                  column.map((value, valueIndex) => (
                    <td
                      key={`total-${colIndex}-${valueIndex}`}
                      className={`sh-pivot-total ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                    >
                      {value.display}
                    </td>
                  )),
                )}
                {calculated?.colTotals.flatMap((column, colIndex) =>
                  column.map((value, valueIndex) => (
                    <td
                      key={`calc-total-${colIndex}-${valueIndex}`}
                      className={`sh-pivot-total ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                    >
                      {value.display}
                    </td>
                  )),
                )}
                {hasColFields &&
                  matrix.grandTotal.map((value, valueIndex) => (
                    <td
                      key={`grand-${valueIndex}`}
                      className={`sh-pivot-total ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                    >
                      {value.display}
                    </td>
                  ))}
                {hasColFields &&
                  calculated?.grandTotal.map((value, valueIndex) => (
                    <td
                      key={`calc-grand-${valueIndex}`}
                      className={`sh-pivot-total ${value.error ? "sh-pivot-error-cell" : "sh-pivot-num"}`}
                    >
                      {value.display}
                    </td>
                  ))}
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="office-hint">
          数据源：{matrix.meta.sheetName}!{matrix.meta.range} · {matrix.meta.filteredRows}/
          {matrix.meta.sourceRows} 条明细 · 空值显示为 {matrix.meta.blankLabel}；透视结果不写入单元格。
        </p>
      </div>
    );
  })();

  return (
    <div
      className="office-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="数据透视表"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="office-modal sh-pivot-modal"
        data-testid="sheets-pivot-panel"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="office-modal-head">
          <strong>数据透视表</strong>
          <span className="office-hint">按行/列字段聚合明细数据，结果实时计算</span>
          <button type="button" className="office-btn ghost icon" aria-label="关闭数据透视表面板" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="office-modal-body sh-pivot-body">
          {error && (
            <p className="sh-pivot-error" role="alert" data-testid="sheets-pivot-error">
              {error}
            </p>
          )}
          <div className="sh-pivot-layout">
            <aside className="sh-pivot-list">
              <div className="sh-pivot-list-head">
                <strong>已有透视表（{pivots.length}）</strong>
                <button type="button" className="office-btn" onClick={resetForm}>
                  新建
                </button>
              </div>
              {loading && <p className="office-hint">加载中…</p>}
              {!loading && pivots.length === 0 && (
                <p className="office-hint">还没有透视表。在右侧选择数据源与字段后点「创建透视表」。</p>
              )}
              {pivots.map((entry) => (
                <div
                  key={entry.pivotTable.id}
                  className={`sh-pivot-item ${selectedId === entry.pivotTable.id ? "active" : ""}`}
                  data-testid="sheets-pivot-item"
                  onClick={() => setSelectedId(entry.pivotTable.id)}
                >
                  <div className="sh-pivot-item-title">
                    <strong>{entry.pivotTable.name}</strong>
                    <span>{entry.sheetName}</span>
                  </div>
                  <div className="sh-pivot-item-meta">
                    源 {entry.pivotTable.source.range} · 行 {entry.pivotTable.rows.join("/")}
                    {entry.pivotTable.columns?.length ? ` · 列 ${entry.pivotTable.columns.join("/")}` : ""}
                  </div>
                  <div className="sh-pivot-item-meta">
                    值 {entry.pivotTable.values.map(pivotValueLabel).join("、")}
                    {entry.pivotTable.calculated?.length
                      ? ` · 计算 ${entry.pivotTable.calculated.map((field) => field.label).join("、")}`
                      : ""}
                  </div>
                  <div className="sh-pivot-item-actions">
                    <button
                      type="button"
                      className="office-op-btn"
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedId(entry.pivotTable.id);
                        setPreviewNonce((value) => value + 1);
                      }}
                    >
                      预览
                    </button>
                    <button
                      type="button"
                      className="office-op-btn"
                      onClick={(event) => {
                        event.stopPropagation();
                        fillForm(entry);
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="office-op-btn"
                      onClick={(event) => {
                        event.stopPropagation();
                        void download(entry);
                      }}
                    >
                      导出 CSV
                    </button>
                    <button
                      type="button"
                      className="office-op-btn danger"
                      onClick={(event) => {
                        event.stopPropagation();
                        void remove(entry);
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </aside>

            <section className="sh-pivot-main">
              <div className="sh-pivot-form" data-testid="sheets-pivot-form">
                <div className="sh-pivot-form-row">
                  <label className="office-field">
                    <span>名称</span>
                    <input
                      className="office-input"
                      value={name}
                      maxLength={60}
                      placeholder="如 按地区汇总"
                      onChange={(event) => setName(event.target.value)}
                    />
                  </label>
                  <label className="office-field">
                    <span>所属工作表</span>
                    <select
                      className="office-select"
                      value={hostSheetId}
                      onChange={(event) => setHostSheetId(event.target.value)}
                    >
                      {sheets.map((sheet) => (
                        <option key={sheet.id} value={sheet.id}>
                          {sheet.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="sh-pivot-form-row">
                  <label className="office-field">
                    <span>数据源工作表</span>
                    <select
                      className="office-select"
                      value={sourceSheetId}
                      onChange={(event) => {
                        const next = event.target.value;
                        setSourceSheetId(next);
                        void loadHeaders(next, sourceRange);
                      }}
                    >
                      {sheets.map((sheet) => (
                        <option key={sheet.id} value={sheet.id}>
                          {sheet.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="office-field sh-pivot-range-field">
                    <span>数据源区域（首行表头）</span>
                    <input
                      className="office-input"
                      value={sourceRange}
                      placeholder="如 A1:D100"
                      onChange={(event) => setSourceRange(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="office-btn"
                    disabled={headersLoading}
                    onClick={() => void loadHeaders(sourceSheetId, sourceRange)}
                  >
                    {headersLoading ? "读取中…" : "读取表头"}
                  </button>
                </div>
                <div className="sh-pivot-headers">
                  {headers.length === 0 ? (
                    <span className="office-hint">
                      读取表头后，可点表头旁的「行 / 列 / 值」快速添加字段；也可直接输入字段名。
                    </span>
                  ) : (
                    headers.map((header) => (
                      <span key={header} className="sh-pivot-chip">
                        <span className="sh-pivot-chip-name">{header}</span>
                        <button
                          type="button"
                          title={`把「${header}」加到行字段`}
                          onClick={() => appendField(setRowsText, header)}
                        >
                          行
                        </button>
                        <button
                          type="button"
                          title={`把「${header}」加到列字段`}
                          onClick={() => appendField(setColumnsText, header)}
                        >
                          列
                        </button>
                        <button
                          type="button"
                          title={`把「${header}」加到值字段`}
                          onClick={() =>
                            setValueDrafts((previous) => [...previous, { field: header, aggregate: "sum" }])
                          }
                        >
                          值
                        </button>
                      </span>
                    ))
                  )}
                </div>
                <div className="sh-pivot-form-row">
                  <label className="office-field">
                    <span>行字段（1-3 个）</span>
                    <input
                      className="office-input"
                      data-testid="sheets-pivot-rows"
                      value={rowsText}
                      placeholder="如 地区, 月份"
                      onChange={(event) => setRowsText(event.target.value)}
                    />
                  </label>
                  <label className="office-field">
                    <span>列字段（可空，0-2 个）</span>
                    <input
                      className="office-input"
                      data-testid="sheets-pivot-columns"
                      value={columnsText}
                      placeholder="如 品类"
                      onChange={(event) => setColumnsText(event.target.value)}
                    />
                  </label>
                </div>
                {dimensionFields.length > 0 && (
                  <div className="sh-pivot-values" data-testid="sheets-pivot-field-options">
                    <div className="sh-pivot-subhead">
                      <strong>字段设置（行/列字段）</strong>
                      <span className="office-hint">
                        排序与 Top N 按第一个值字段的聚合值；筛选多选保留值；Top N 范围 1–100
                      </span>
                    </div>
                    {dimensionFields.map((field) => {
                      const draft = fieldOptionDrafts[field] ?? emptyFieldOption();
                      const candidates = [...new Set([...(fieldValues[field] ?? []), ...draft.filter])].slice(0, 100);
                      return (
                        <div key={`field-option-${field}`} className="sh-pivot-field-option-row">
                          <span className="sh-pivot-field-name" title={field}>
                            {field}
                          </span>
                          <select
                            className="office-select"
                            aria-label={`${field} 排序方式`}
                            data-testid="sheets-pivot-field-sort"
                            value={draft.sort}
                            onChange={(event) =>
                              updateFieldOptionDraft(field, { sort: event.target.value as PivotFieldSort })
                            }
                          >
                            <option value="none">不排序（按显示值）</option>
                            <option value="asc">升序（按聚合值）</option>
                            <option value="desc">降序（按聚合值）</option>
                          </select>
                          <select
                            multiple
                            className="office-select sh-pivot-field-filter"
                            aria-label={`${field} 筛选值（多选）`}
                            data-testid="sheets-pivot-field-filter"
                            value={draft.filter}
                            onChange={(event) =>
                              updateFieldOptionDraft(field, {
                                filter: [...event.target.selectedOptions].map((option) => option.value),
                              })
                            }
                          >
                            {candidates.map((value) => (
                              <option key={value} value={value}>
                                {value}
                              </option>
                            ))}
                          </select>
                          <input
                            className="office-input sh-pivot-field-topn"
                            type="number"
                            min={1}
                            max={100}
                            placeholder="Top N"
                            aria-label={`${field} Top N`}
                            data-testid="sheets-pivot-field-topn"
                            value={draft.topN}
                            onChange={(event) => updateFieldOptionDraft(field, { topN: event.target.value })}
                          />
                        </div>
                      );
                    })}
                    <p className="office-hint">
                      筛选下拉的候选值来自数据源前 100 个不同显示值（可按住 Ctrl/⌘ 多选；不选=全部）；
                      值筛选与 Top N 都在明细行上生效，可与「过滤条件」、计算字段组合使用。
                    </p>
                  </div>
                )}
                <div className="sh-pivot-values">
                  <div className="sh-pivot-subhead">
                    <strong>值字段与聚合</strong>
                    <button
                      type="button"
                      className="office-btn"
                      onClick={() =>
                        setValueDrafts((previous) => [...previous, { field: "", aggregate: "sum" }])
                      }
                    >
                      ＋ 添加值字段
                    </button>
                  </div>
                  {valueDrafts.map((draft, index) => (
                    <div key={`value-${index}`} className="sh-pivot-value-row">
                      <select
                        className="office-select"
                        aria-label={`值字段 ${index + 1}`}
                        value={draft.field}
                        onChange={(event) =>
                          setValueDrafts((previous) =>
                            previous.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, field: event.target.value } : item,
                            ),
                          )
                        }
                      >
                        <option value="">选择字段</option>
                        {headerOptions.map((header) => (
                          <option key={header} value={header}>
                            {header}
                          </option>
                        ))}
                        {draft.field && !headerOptions.includes(draft.field) && (
                          <option value={draft.field}>{draft.field}</option>
                        )}
                      </select>
                      <select
                        className="office-select"
                        aria-label={`聚合方式 ${index + 1}`}
                        value={draft.aggregate}
                        onChange={(event) =>
                          setValueDrafts((previous) =>
                            previous.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, aggregate: event.target.value as PivotAggregate }
                                : item,
                            ),
                          )
                        }
                      >
                        {AGGREGATES.map((entry) => (
                          <option key={entry.value} value={entry.value}>
                            {entry.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="office-op-btn danger"
                        aria-label={`删除值字段 ${index + 1}`}
                        onClick={() =>
                          setValueDrafts((previous) => previous.filter((_item, itemIndex) => itemIndex !== index))
                        }
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
                <div className="sh-pivot-values">
                  <div className="sh-pivot-subhead">
                    <strong>过滤条件（可选）</strong>
                    <button
                      type="button"
                      className="office-btn"
                      onClick={() =>
                        setFilterDrafts((previous) => [...previous, { field: "", valuesText: "" }])
                      }
                    >
                      ＋ 添加过滤
                    </button>
                  </div>
                  {filterDrafts.map((draft, index) => (
                    <div key={`filter-${index}`} className="sh-pivot-value-row">
                      <select
                        className="office-select"
                        aria-label={`过滤字段 ${index + 1}`}
                        value={draft.field}
                        onChange={(event) =>
                          setFilterDrafts((previous) =>
                            previous.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, field: event.target.value } : item,
                            ),
                          )
                        }
                      >
                        <option value="">选择字段</option>
                        {headerOptions.map((header) => (
                          <option key={header} value={header}>
                            {header}
                          </option>
                        ))}
                        {draft.field && !headerOptions.includes(draft.field) && (
                          <option value={draft.field}>{draft.field}</option>
                        )}
                      </select>
                      <input
                        className="office-input"
                        aria-label={`过滤值 ${index + 1}`}
                        placeholder="保留的值，逗号分隔（如 华东,华南）"
                        value={draft.valuesText}
                        onChange={(event) =>
                          setFilterDrafts((previous) =>
                            previous.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, valuesText: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="office-op-btn danger"
                        aria-label={`删除过滤条件 ${index + 1}`}
                        onClick={() =>
                          setFilterDrafts((previous) => previous.filter((_item, itemIndex) => itemIndex !== index))
                        }
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
                <div className="sh-pivot-values" data-testid="sheets-pivot-calculated">
                  <div className="sh-pivot-subhead">
                    <strong>计算字段（可选，≤10 个）</strong>
                    <button
                      type="button"
                      className="office-btn"
                      onClick={() => setCalculatedDrafts((previous) => [...previous, { label: "", formula: "" }])}
                    >
                      ＋ 添加计算字段
                    </button>
                  </div>
                  {calculatedDrafts.map((draft, index) => (
                    <div key={`calculated-${index}`} className="sh-pivot-value-row">
                      <input
                        className="office-input"
                        aria-label={`计算字段标题 ${index + 1}`}
                        data-testid="sheet-pivot-calculated-label"
                        placeholder="列标题，如 结余"
                        maxLength={60}
                        value={draft.label}
                        onChange={(event) =>
                          setCalculatedDrafts((previous) =>
                            previous.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, label: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <input
                        className="office-input"
                        aria-label={`计算字段公式 ${index + 1}`}
                        data-testid="sheet-pivot-calculated-formula"
                        placeholder="如 预算-已用 或 SUM(已用)/SUM(预算)"
                        maxLength={200}
                        value={draft.formula}
                        onChange={(event) =>
                          setCalculatedDrafts((previous) =>
                            previous.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, formula: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="office-op-btn danger"
                        aria-label={`删除计算字段 ${index + 1}`}
                        onClick={() =>
                          setCalculatedDrafts((previous) => previous.filter((_item, itemIndex) => itemIndex !== index))
                        }
                      >
                        删除
                      </button>
                    </div>
                  ))}
                  <p className="office-hint">
                    公式在「行/列聚合后的值」上计算，可引用值字段的数据源表头或其标签，支持 + - * /、括号、
                    数字与 SUM(字段)；空聚合值按 0 参与计算，错误值向上传播，除零显示 #DIV/0!。
                  </p>
                </div>
                <p className="office-hint">
                  行/列/值字段都必须是数据源首行的表头名；透视结果不写入单元格，修改数据源后点「刷新」重新计算。
                  空单元格在分组中显示为（空白），错误值在数值聚合中传播为 #VALUE!。
                </p>
              </div>
              <div className="sh-pivot-form-foot">
                <span className="office-hint">
                  {mode === "edit" ? "正在编辑已有透视表" : "新建透视表"}
                </span>
                <button type="button" className="office-btn" onClick={resetForm}>
                  重置
                </button>
                <button type="button" className="office-btn primary" disabled={saving} onClick={() => void save()}>
                  {saving ? "保存中…" : mode === "edit" ? "保存修改" : "创建透视表"}
                </button>
              </div>
              {previewTable}
            </section>
          </div>
        </div>
        <div className="office-modal-foot">
          <button type="button" className="office-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
