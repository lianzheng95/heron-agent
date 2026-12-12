/**
 * 在线表格 — Batch 16：打印设置面板 + 分页打印预览。
 *
 * 面板覆盖：打印区域（整表 / 当前选区 / 自定义 range）、顶端标题行、左端标题列、
 * 页边距、纸张、方向、缩放（fit 或 50–200%）、主题（彩色 / 灰阶 / 深色）、
 * 网格线 / 行列标题 / 页码开关。预览区显示服务端分页结果的多页缩略图（当前页高亮、
 * 页码），支持键盘 ← / → / PageUp / PageDown / Home / End 翻页（Esc 关闭）。
 */
import { useEffect, useState } from "react";
import type { ComputedCellValue, PrintPreviewPayload, SheetTab } from "./types";
import {
  PRINT_MARGIN_OPTIONS,
  PRINT_MAX_SCALE,
  PRINT_MAX_TITLE_COLS,
  PRINT_MAX_TITLE_ROWS,
  PRINT_MIN_SCALE,
  PRINT_ORIENTATION_OPTIONS,
  PRINT_PAPER_OPTIONS,
  PRINT_SCALE_OPTIONS,
  PRINT_THEME_OPTIONS,
  printAreaLabel,
  printPageStatusText,
  printPageThumbnail,
  printPaperLabel,
  printPreviewSummary,
  printPreviewWarnings,
  printScaleFromSelect,
  printScaleSelectValue,
  printTitlesSummary,
  parsePrintAreaInput,
  type ResolvedPrintSetup,
} from "./print";
import { cellKey, colLabel } from "./utils";

export interface PrintPanelProps {
  open: boolean;
  sheetName: string;
  sheet: SheetTab | undefined;
  computed: Record<string, ComputedCellValue>;
  /** 当前草稿（已合并默认值）。 */
  setup: ResolvedPrintSetup;
  /** 当前选区文本（A1:B5），用于「当前选区」按钮。 */
  selectionRange: string;
  preview: PrintPreviewPayload | null;
  previewBusy: boolean;
  previewError?: string;
  /** 预览当前页（0 起）。 */
  currentPage: number;
  printBusy?: boolean;
  onSetupChange: (next: ResolvedPrintSetup) => void;
  onUseSelectionArea: () => void;
  onPreview: () => void;
  onPrint: () => void;
  onReset: () => void;
  onPageChange: (index: number) => void;
  onClose: () => void;
}

function clampTitle(value: string, max: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.min(max, Math.max(0, Math.trunc(numeric)));
}

export function PrintPanel(props: PrintPanelProps) {
  const { setup, preview, sheet, computed } = props;
  const [areaDraft, setAreaDraft] = useState(setup.area ?? "");
  const [areaError, setAreaError] = useState<string | undefined>(undefined);

  // 外部重置 / 应用选区后同步输入框。
  useEffect(() => {
    setAreaDraft(setup.area ?? "");
    setAreaError(undefined);
  }, [setup.area, props.open]);

  if (!props.open) return null;
  const scaleValue = printScaleSelectValue(setup);
  const warnings = printPreviewWarnings(preview);
  const previewMismatch = preview && preview.pages.length ? preview : null;
  const currentPageIndex = Math.min(
    Math.max(0, props.currentPage),
    Math.max(0, (previewMismatch?.pages.length ?? 1) - 1),
  );

  const change = (patch: Partial<ResolvedPrintSetup>) => props.onSetupChange({ ...setup, ...patch });

  const commitArea = (text: string) => {
    setAreaDraft(text);
    const parsed = parsePrintAreaInput(text, sheet);
    if (parsed.error) {
      setAreaError(parsed.error);
      return;
    }
    setAreaError(undefined);
    props.onSetupChange({ ...setup, ...(parsed.value ? { area: parsed.value } : { area: undefined }) });
  };

  const changeScaleSelect = (value: string) => {
    if (value === "custom") {
      change({ scale: typeof setup.scale === "number" ? setup.scale : 100 });
      return;
    }
    const scale = printScaleFromSelect(value);
    if (scale !== undefined) change({ scale });
  };

  return (
    <div
      className="office-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="打印设置"
      data-testid="sheet-print-panel"
      onClick={props.onClose}
    >
      <div className="office-modal sh-print-panel" onClick={(event) => event.stopPropagation()}>
        <div className="office-modal-head">
          <strong>打印设置</strong>
          <span className="office-hint" data-testid="sheet-print-summary">
            {props.sheetName} · {printAreaLabel(setup)} · {printPaperLabel(setup.paper)}{" "}
            {setup.orientation === "portrait" ? "纵向" : "横向"}
          </span>
          <button
            type="button"
            className="office-btn ghost icon"
            aria-label="关闭打印面板"
            data-testid="sheet-print-close"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>
        <div className="office-modal-body sh-print-body">
          <div className="sh-print-section">
            <span className="sh-print-section-title">打印区域</span>
            <div className="sh-print-area-row">
              <button
                type="button"
                className={`office-btn ${setup.area ? "" : "primary"}`}
                data-testid="sheet-print-area-whole"
                onClick={() => commitArea("")}
              >
                整表（已用区域）
              </button>
              <button
                type="button"
                className="office-btn"
                data-testid="sheet-print-area-selection"
                onClick={props.onUseSelectionArea}
              >
                当前选区（{props.selectionRange}）
              </button>
              <input
                className="office-input"
                data-testid="sheet-print-area"
                value={areaDraft}
                placeholder="自定义区域，如 A1:D20（留空 = 整表）"
                maxLength={200}
                aria-label="打印区域"
                onChange={(event) => commitArea(event.target.value)}
              />
            </div>
            {areaError && (
              <span className="sh-print-error" role="alert" data-testid="sheet-print-area-error">
                {areaError}
              </span>
            )}
          </div>

          <div className="sh-print-grid-form">
            <label className="office-field">
              <span>顶端标题行（每页重复）</span>
              <input
                className="office-input"
                type="number"
                min={0}
                max={PRINT_MAX_TITLE_ROWS}
                data-testid="sheet-print-title-rows"
                value={setup.titles.rows}
                onChange={(event) =>
                  change({ titles: { ...setup.titles, rows: clampTitle(event.target.value, PRINT_MAX_TITLE_ROWS) } })
                }
              />
            </label>
            <label className="office-field">
              <span>左端标题列（每页重复）</span>
              <input
                className="office-input"
                type="number"
                min={0}
                max={PRINT_MAX_TITLE_COLS}
                data-testid="sheet-print-title-cols"
                value={setup.titles.cols}
                onChange={(event) =>
                  change({ titles: { ...setup.titles, cols: clampTitle(event.target.value, PRINT_MAX_TITLE_COLS) } })
                }
              />
            </label>
            <label className="office-field">
              <span>页边距</span>
              <select
                className="office-input"
                data-testid="sheet-print-margins"
                value={setup.margins}
                onChange={(event) => change({ margins: event.target.value as ResolvedPrintSetup["margins"] })}
              >
                {PRINT_MARGIN_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value} title={option.hint}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="office-field">
              <span>纸张</span>
              <select
                className="office-input"
                data-testid="sheet-print-paper"
                value={setup.paper}
                onChange={(event) => change({ paper: event.target.value as ResolvedPrintSetup["paper"] })}
              >
                {PRINT_PAPER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="office-field">
              <span>方向</span>
              <select
                className="office-input"
                data-testid="sheet-print-orientation"
                value={setup.orientation}
                onChange={(event) =>
                  change({ orientation: event.target.value as ResolvedPrintSetup["orientation"] })
                }
              >
                {PRINT_ORIENTATION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="office-field">
              <span>缩放</span>
              <div className="sh-print-scale-row">
                <select
                  className="office-input"
                  data-testid="sheet-print-scale"
                  value={scaleValue === "custom" ? "custom" : scaleValue}
                  onChange={(event) => changeScaleSelect(event.target.value)}
                >
                  {PRINT_SCALE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                  <option value="custom">自定义</option>
                </select>
                <input
                  className="office-input sh-print-scale-input"
                  type="number"
                  min={PRINT_MIN_SCALE}
                  max={PRINT_MAX_SCALE}
                  step={5}
                  data-testid="sheet-print-scale-value"
                  aria-label="缩放百分比"
                  disabled={setup.scale === "fit"}
                  value={typeof setup.scale === "number" ? setup.scale : 100}
                  onChange={(event) => change({ scale: clampTitle(event.target.value, PRINT_MAX_SCALE) || PRINT_MIN_SCALE })}
                />
                <span className="office-hint">%</span>
              </div>
            </label>
            <label className="office-field">
              <span>打印主题</span>
              <select
                className="office-input"
                data-testid="sheet-print-theme"
                value={setup.theme}
                onChange={(event) => change({ theme: event.target.value as ResolvedPrintSetup["theme"] })}
              >
                {PRINT_THEME_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value} title={option.hint}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="sh-print-toggles">
            <label className="sh-find-case">
              <input
                type="checkbox"
                data-testid="sheet-print-gridlines"
                checked={setup.gridlines}
                onChange={(event) => change({ gridlines: event.target.checked })}
              />
              网格线
            </label>
            <label className="sh-find-case">
              <input
                type="checkbox"
                data-testid="sheet-print-headers"
                checked={setup.headers}
                onChange={(event) => change({ headers: event.target.checked })}
              />
              行列标题
            </label>
            <label className="sh-find-case">
              <input
                type="checkbox"
                data-testid="sheet-print-page-numbers"
                checked={setup.pageNumbers}
                onChange={(event) => change({ pageNumbers: event.target.checked })}
              />
              页码
            </label>
            <span className="office-hint">
              {printTitlesSummary(setup)} · 主题在打印 CSS 中保证白底深字可读
            </span>
          </div>

          {props.previewError && (
            <div className="sh-print-error" role="alert" data-testid="sheet-print-error">
              {props.previewError}
            </div>
          )}
          {props.previewBusy && (
            <div className="sh-ai-loading" data-testid="sheet-print-loading" role="status">
              <span className="office-spinner" aria-hidden />
              正在计算分页预览…
            </div>
          )}

          <div className="sh-print-actions">
            <button
              type="button"
              className="office-btn"
              data-testid="sheet-print-reset"
              title="恢复默认打印设置（整表 / A4 横向 / 100% / 彩色）"
              onClick={props.onReset}
            >
              重置
            </button>
            <button
              type="button"
              className="office-btn"
              data-testid="sheet-print-preview"
              disabled={props.previewBusy}
              onClick={props.onPreview}
            >
              打印预览
            </button>
            <button
              type="button"
              className="office-btn primary"
              data-testid="sheet-print-run"
              disabled={props.printBusy}
              title="保存打印设置并调用浏览器打印（可另存为 PDF）"
              onClick={props.onPrint}
            >
              🖨 打印
            </button>
          </div>

          {previewMismatch && (
            <div className="sh-print-preview" data-testid="sheet-print-preview-panel">
              <div className="sh-print-preview-head">
                <strong>打印预览</strong>
                <button
                  type="button"
                  className="office-btn ghost icon"
                  data-testid="sheet-print-page-prev"
                  title="上一页（← / PageUp）"
                  disabled={currentPageIndex <= 0}
                  onClick={() => props.onPageChange(currentPageIndex - 1)}
                >
                  ←
                </button>
                <span className="sh-print-page-label" data-testid="sheet-print-page-label">
                  {printPageStatusText(currentPageIndex, previewMismatch.pageCount)}
                </span>
                <button
                  type="button"
                  className="office-btn ghost icon"
                  data-testid="sheet-print-page-next"
                  title="下一页（→ / PageDown）"
                  disabled={currentPageIndex >= previewMismatch.pages.length - 1}
                  onClick={() => props.onPageChange(currentPageIndex + 1)}
                >
                  →
                </button>
                <span className="office-hint sh-print-preview-summary">{printPreviewSummary(previewMismatch)}</span>
              </div>
              <div className="sh-print-thumbnails" data-testid="sheet-print-thumbnails" role="list">
                {previewMismatch.pages.map((page, index) => {
                  const thumbnail = printPageThumbnail(page);
                  return (
                    <button
                      type="button"
                      key={page.pageIndex}
                      role="listitem"
                      className={`sh-print-thumbnail ${index === currentPageIndex ? "active" : ""}`}
                      data-testid="sheet-print-thumbnail"
                      data-page={page.pageIndex}
                      data-active={index === currentPageIndex ? "true" : "false"}
                      title={`${page.pageLabel} · ${page.range}`}
                      onClick={() => props.onPageChange(index)}
                    >
                      <span className="sh-print-thumb-label">{page.pageLabel}</span>
                      <span className={`sh-print-thumb-grid ${setup.gridlines ? "with-grid" : ""}`}>
                        {setup.headers && (
                          <span className="sh-print-thumb-row sh-print-thumb-head">
                            <span className="sh-print-thumb-rowno" />
                            {thumbnail.cols.map((col) => (
                              <span key={`h-${col}`} className="sh-print-thumb-colno">
                                {colLabel(col)}
                              </span>
                            ))}
                            {thumbnail.moreCols && <span className="sh-print-thumb-more">…</span>}
                          </span>
                        )}
                        {thumbnail.rows.map((row) => (
                          <span
                            key={`r-${row}`}
                            className={`sh-print-thumb-row ${page.titleRows.includes(row) ? "title-row" : ""}`}
                          >
                            {setup.headers && <span className="sh-print-thumb-rowno">{row + 1}</span>}
                            {thumbnail.cols.map((col) => (
                              <span
                                key={`c-${row}-${col}`}
                                className={`sh-print-thumb-cell ${
                                  page.titleCols.includes(col) ? "title-col" : ""
                                }`}
                              >
                                {printPreviewCellText(sheet, computed, cellKey(row, col))}
                              </span>
                            ))}
                            {thumbnail.moreCols && <span className="sh-print-thumb-more">…</span>}
                          </span>
                        ))}
                        {thumbnail.moreRows && <span className="sh-print-thumb-more">…</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
              {warnings && (
                <div className="sh-print-warnings" data-testid="sheet-print-warnings">
                  {warnings}
                </div>
              )}
              <p className="office-hint">
                第 {currentPageIndex + 1} 页共 {previewMismatch.pageCount} 页；键盘 ← / → / PageUp / PageDown
                翻页（Shift 一次 5 页），Home / End 跳到首末页，Esc 关闭面板。
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 缩略图单元格显示文本（截断到 8 个字符，保持缩略图紧凑）。 */
function printPreviewCellText(
  sheet: SheetTab | undefined,
  computed: Record<string, ComputedCellValue>,
  ref: string,
): string {
  if (!sheet) return "";
  const cell = sheet.cells[ref];
  const value = computed[ref];
  const text = value ? (value.error ? value.error : String(value.display ?? value.value ?? "")) : String(cell?.input ?? "");
  if (!text) return "";
  return text.length > 8 ? `${text.slice(0, 8)}…` : text;
}
