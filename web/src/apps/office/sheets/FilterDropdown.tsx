/**
 * 在线表格 — 表头筛选下拉（Batch 10，Batch 12 多列条件叠加）。
 *
 * 在筛选区域的表头单元格右侧渲染筛选按钮，点击后打开本下拉：
 *   - 升序 / 降序（调用既有排序端点，写操作受保护拦截）；
 *   - 按值多选（唯一值 ≤50 个 + 搜索，去重自然排序）；
 *   - 文本筛选（包含 / 不包含 / 开头是 / 结尾是）；
 *   - 隐藏空值、清除本列条件 / 清除全部筛选、关闭表头筛选区域；
 *   - **Batch 12**：多列条件列表（列名 + 条件摘要 + 删除）、AND/OR 切换、
 *     「添加到筛选」保留其它列条件只替换本列条件；
 *   - 活动筛选视图存在时提示先退出视图（下拉不直接修改视图）。
 *
 * 组件只负责收集草稿，实际持久化（PATCH tabs {filter} + expectedRevision）由 Editor 完成；
 * 条件收敛（空值去重 / 文本校验 / 无条件下返回 undefined）复用 utils.buildSheetFilterCondition，
 * 多列叠加复用 utils.upsertSheetFilterCondition / removeSheetFilterCondition / setSheetFilterLogic。
 */
import { useMemo, useState } from "react";
import type {
  ComputedCellValue,
  SheetFilter,
  SheetFilterCondition,
  SheetFilterLogic,
  SheetFilterTextOperator,
  SheetTab,
} from "./types";
import {
  FILTER_TEXT_OPERATOR_OPTIONS,
  FILTER_VALUE_LIST_LIMIT,
  buildSheetFilterCondition,
  colLabel,
  filterConditionLabel,
  filterConditionList,
  filterConditionSummary,
  filterLogicOf,
  headerFilterValues,
  removeSheetFilterCondition,
  setSheetFilterLogic,
  upsertSheetFilterCondition,
  type FilterHeaderRegion,
} from "./utils";

export interface FilterDropdownProps {
  sheet: SheetTab;
  computed: Record<string, ComputedCellValue>;
  region: FilterHeaderRegion;
  column: number;
  /** 当前生效的整份筛选（普通筛选或视图筛选）——用于回填本列条件与多列条件列表。 */
  filter?: SheetFilter;
  /** 活动筛选视图名称：存在时下拉只提示退出视图，不直接改筛选。 */
  activeViewName?: string;
  /** 固定定位坐标（由 Editor 用弹层定位纯函数计算）。 */
  position: { left: number; top: number };
  /** 工作表受保护且未解锁：排序会修改数据，需要提示。 */
  protectedSheet?: boolean;
  busy?: boolean;
  error?: string | null;
  onSort: (ascending: boolean) => void;
  /** 应用整份筛选条件；undefined 表示清除全部筛选条件（保留筛选区域）。 */
  onApplyFilter: (filter: SheetFilter | undefined) => void;
  onClear: () => void;
  onExitView: () => void;
  /** 关闭表头筛选区域（删除 autoFilter 与筛选条件）。 */
  onDisableRegion: () => void;
  onClose: () => void;
}

function selectedFromCondition(condition: SheetFilterCondition | undefined, allValues: string[], total: number): string[] {
  if (condition?.values?.length) return [...condition.values];
  // 唯一值过多时默认不勾选，避免「全选」误把第 51 个之后的值过滤掉。
  return total <= FILTER_VALUE_LIST_LIMIT ? [...allValues] : [];
}

export function FilterDropdown(props: FilterDropdownProps) {
  const { sheet, computed, region, column, filter, busy } = props;
  const candidates = useMemo(
    () => headerFilterValues(sheet, computed, region.range, column, ""),
    [sheet, computed, region.range, column],
  );
  const conditions = filterConditionList(filter);
  const currentCondition = conditions.find((condition) => condition.column === column);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>(() =>
    selectedFromCondition(currentCondition, candidates.values, candidates.total),
  );
  const [hideEmpty, setHideEmpty] = useState(currentCondition?.hideEmpty === true);
  const [textOperator, setTextOperator] = useState<SheetFilterTextOperator>(
    currentCondition?.text?.operator ?? "contains",
  );
  const [textValue, setTextValue] = useState(currentCondition?.text?.value ?? "");
  const visible = useMemo(
    () => headerFilterValues(sheet, computed, region.range, column, search),
    [sheet, computed, region.range, column, search],
  );
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const inView = Boolean(props.activeViewName);
  const logic = filterLogicOf(filter);

  const toggleValue = (value: string) => {
    setSelected((current) =>
      current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value],
    );
  };
  const toggleAllVisible = () => {
    const allSelected = visible.values.every((value) => selectedSet.has(value));
    setSelected((current) => {
      if (allSelected) return current.filter((value) => !visible.values.includes(value));
      const next = new Set(current);
      for (const value of visible.values) next.add(value);
      return [...next];
    });
  };
  /** 本列草稿 → 条件对象（无有效条件时 undefined）。 */
  const currentConditionDraft = (): SheetFilterCondition | undefined =>
    buildSheetFilterCondition({
      column,
      values: selected,
      hideEmpty,
      text: textValue.trim() ? { operator: textOperator, value: textValue } : null,
    });
  /** 本列条件写入整份筛选（保留其它列条件）；本列草稿为空时只移除本列条件。 */
  const applyToFilter = () => {
    const condition = currentConditionDraft();
    if (!condition) {
      props.onApplyFilter(removeSheetFilterCondition(filter, column));
      return;
    }
    props.onApplyFilter(upsertSheetFilterCondition(filter, region.range, condition));
  };
  const addToFilter = () => {
    const condition = currentConditionDraft();
    if (!condition) return;
    props.onApplyFilter(upsertSheetFilterCondition(filter, region.range, condition));
  };
  const removeCondition = (targetColumn: number) => {
    props.onApplyFilter(removeSheetFilterCondition(filter, targetColumn));
  };
  const changeLogic = (next: SheetFilterLogic) => {
    props.onApplyFilter(setSheetFilterLogic(filter, next));
  };
  const clearAllConditions = () => {
    if (filter) props.onClear();
    else props.onApplyFilter(undefined);
  };
  const deleteFilter = () => {
    if (currentCondition) {
      props.onApplyFilter(removeSheetFilterCondition(filter, column));
      return;
    }
    if (filter) props.onClear();
    else props.onApplyFilter(undefined);
  };

  return (
    <div
      className="sh-filter-dropdown"
      data-testid="sheet-filter-dropdown"
      role="dialog"
      aria-label={`第 ${colLabel(column)} 列筛选`}
      style={{ left: props.position.left, top: props.position.top }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="sh-filter-dropdown-head">
        <strong>筛选 · {colLabel(column)} 列</strong>
        <span className="office-hint">{filterConditionSummary(filter)}</span>
        <button type="button" className="office-btn ghost icon" aria-label="关闭筛选下拉" onClick={props.onClose}>
          ✕
        </button>
      </div>
      {/* Batch 12：多列条件列表（列名 + 条件摘要 + 删除）+ AND/OR 切换 + 清除全部。 */}
      <div className="sh-filter-conditions" data-testid="sheet-filter-conditions">
        <div className="sh-filter-conditions-head">
          <span className="sh-filter-section-title">筛选条件（{conditions.length}）</span>
          <label className="sh-filter-logic">
            <span>条件逻辑</span>
            <select
              className="office-select"
              data-testid="sheet-filter-logic"
              value={logic}
              disabled={busy || inView || conditions.length < 2}
              title={conditions.length < 2 ? "添加两列及以上条件后可切换 AND / OR" : "AND：全部条件都满足；OR：任一条件满足"}
              onChange={(event) => changeLogic(event.target.value === "or" ? "or" : "and")}
            >
              <option value="and">AND 全部满足</option>
              <option value="or">OR 任一满足</option>
            </select>
          </label>
        </div>
        {conditions.length === 0 ? (
          <span className="office-hint" data-testid="sheet-filter-conditions-empty">
            还没有筛选条件
          </span>
        ) : (
          <ul className="sh-filter-condition-list">
            {conditions.map((condition) => (
              <li
                key={`${condition.column}-${filterConditionLabel(condition)}`}
                className="sh-filter-condition"
                data-testid="sheet-filter-condition"
                data-column={colLabel(condition.column)}
              >
                <span className="sh-filter-condition-label" data-testid="sheet-filter-condition-label">
                  {filterConditionLabel(condition)}
                </span>
                <button
                  type="button"
                  className="office-btn ghost icon"
                  data-testid="sheet-filter-remove-condition"
                  aria-label={`删除第 ${colLabel(condition.column)} 列条件`}
                  title="删除该列条件（保留其它列）"
                  disabled={busy || inView}
                  onClick={() => removeCondition(condition.column)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="sh-filter-conditions-actions">
          <button
            type="button"
            className="office-btn"
            data-testid="sheet-filter-add"
            disabled={busy || inView}
            title="保留其它列条件，把本列草稿加入筛选（多列 AND/OR 叠加）"
            onClick={addToFilter}
          >
            添加到筛选
          </button>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="sheet-filter-clear-all"
            disabled={busy || inView || conditions.length === 0}
            title="清除全部筛选条件（保留筛选区域）"
            onClick={clearAllConditions}
          >
            清除全部
          </button>
        </div>
      </div>
      {inView ? (
        <div className="sh-filter-dropdown-body">
          <p className="office-hint" data-testid="sheet-filter-view-notice">
            当前正在使用筛选视图《{props.activeViewName}》：表头筛选修改的是工作表普通筛选，
            需要先退出视图后再操作。
          </p>
          <button
            type="button"
            className="office-btn"
            data-testid="sheet-filter-exit-view"
            disabled={busy}
            onClick={props.onExitView}
          >
            退出筛选视图
          </button>
        </div>
      ) : (
        <div className="sh-filter-dropdown-body">
          <div className="sh-filter-sort" role="group" aria-label="排序">
            <button
              type="button"
              className="office-btn"
              data-testid="sheet-filter-sort-asc"
              disabled={busy || props.protectedSheet}
              title={props.protectedSheet ? "工作表受保护，排序会修改数据：请先解除保护或解锁" : "按本列升序排列整个筛选区域"}
              onClick={() => props.onSort(true)}
            >
              ↑ 升序
            </button>
            <button
              type="button"
              className="office-btn"
              data-testid="sheet-filter-sort-desc"
              disabled={busy || props.protectedSheet}
              title={props.protectedSheet ? "工作表受保护，排序会修改数据：请先解除保护或解锁" : "按本列降序排列整个筛选区域"}
              onClick={() => props.onSort(false)}
            >
              ↓ 降序
            </button>
          </div>
          {props.protectedSheet && (
            <p className="office-hint" data-testid="sheet-filter-hint">
              工作表受保护：排序会修改单元格数据，请先解除保护或解锁；筛选条件是视图状态，仍可设置。
            </p>
          )}
          <div className="sh-filter-text">
            <span className="sh-filter-section-title">文本筛选</span>
            <div className="sh-filter-text-row">
              <select
                className="office-select"
                data-testid="sheet-filter-text-op"
                value={textOperator}
                onChange={(event) => setTextOperator(event.target.value as SheetFilterTextOperator)}
              >
                {FILTER_TEXT_OPERATOR_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <input
                className="office-input"
                data-testid="sheet-filter-text-value"
                value={textValue}
                maxLength={200}
                placeholder="文本内容"
                onChange={(event) => setTextValue(event.target.value)}
              />
              <button
                type="button"
                className="office-btn"
                data-testid="sheet-filter-text-apply"
                disabled={busy || !textValue.trim()}
                onClick={applyToFilter}
              >
                应用
              </button>
            </div>
          </div>
          <div className="sh-filter-values">
            <span className="sh-filter-section-title">
              按值筛选
              {visible.total > FILTER_VALUE_LIST_LIMIT ? `（共 ${visible.total} 个，显示前 ${FILTER_VALUE_LIST_LIMIT} 个）` : ""}
            </span>
            <div className="sh-filter-values-tools">
              <input
                className="office-input"
                data-testid="sheet-filter-search"
                value={search}
                placeholder="搜索值"
                onChange={(event) => setSearch(event.target.value)}
              />
              <button type="button" className="office-btn ghost" data-testid="sheet-filter-select-all" onClick={toggleAllVisible}>
                全选 / 反选
              </button>
            </div>
            <div className="sh-filter-values-list" data-testid="sheet-filter-value-list">
              {visible.values.length === 0 && <span className="office-hint">没有匹配的值</span>}
              {visible.values.map((value) => (
                <label key={value} className="sh-filter-value-item">
                  <input
                    type="checkbox"
                    data-testid="sheet-filter-value"
                    checked={selectedSet.has(value)}
                    onChange={() => toggleValue(value)}
                  />
                  <span title={value}>{value}</span>
                </label>
              ))}
            </div>
            {visible.truncated && (
              <p className="office-hint">唯一值过多：请用搜索缩小范围后再勾选（只显示前 {FILTER_VALUE_LIST_LIMIT} 个）。</p>
            )}
            <label className="sh-filter-value-item">
              <input
                type="checkbox"
                data-testid="sheet-filter-hide-empty"
                checked={hideEmpty}
                onChange={(event) => setHideEmpty(event.target.checked)}
              />
              <span>隐藏空单元格</span>
            </label>
          </div>
          {props.error && (
            <p className="office-error" data-testid="sheet-filter-error">
              {props.error}
            </p>
          )}
          {busy && <p className="office-hint" data-testid="sheet-filter-busy">正在应用筛选…</p>}
        </div>
      )}
      <div className="sh-filter-dropdown-foot">
        {!inView && (
          <>
            <button type="button" className="office-btn primary" data-testid="sheet-filter-apply-values" disabled={busy} onClick={applyToFilter}>
              应用筛选
            </button>
            <button type="button" className="office-btn" data-testid="sheet-filter-clear" disabled={busy || !filter} onClick={deleteFilter}>
              清除本列筛选
            </button>
            <button
              type="button"
              className="office-btn ghost"
              data-testid="sheet-filter-disable"
              disabled={busy}
              title="关闭表头筛选区域（同时清除筛选条件）"
              onClick={props.onDisableRegion}
            >
              关闭表头筛选
            </button>
          </>
        )}
        <span className="office-toolbar-spacer" />
        <button type="button" className="office-btn ghost" onClick={props.onClose}>
          关闭
        </button>
      </div>
    </div>
  );
}
