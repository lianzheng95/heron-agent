/**
 * 在线表格 — 工具栏。
 *
 * 覆盖飞书表格的常用能力：撤销重做、字体样式、字号、字色/底色、对齐、数字格式、
 * 边框、合并单元格、插入删除行列、冻结、排序、筛选、查找替换、插入图表。
 * 按钮统一带 title + aria-label；下拉菜单支持 Esc 关闭与点击外部关闭。
 */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { CellStyle, Selection, SheetTab } from "./types";

const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36];
const TEXT_COLORS = ["#0e1116", "#4a525b", "#7a828c", "#b0433d", "#a2701c", "#2f7a5a", "#3f7a8a", "#3370ff", "#8a5fd0", "#d05c8a"];
const FILL_COLORS = ["#ffffff", "#f2f4f6", "#fff1d6", "#dff3e8", "#dbeafe", "#fde2e1", "#ede4fb", "#fce7f3", "#e8ebee", "#fef3c7"];
const NUMBER_FORMATS: Array<{ value: string; label: string }> = [
  { value: "general", label: "常规" },
  { value: "number", label: "数字 1,234.00" },
  { value: "integer", label: "整数 0" },
  { value: "decimal1", label: "1 位小数 0.0" },
  { value: "decimal2", label: "2 位小数 0.00" },
  { value: "thousands", label: "千分位 #,##0" },
  { value: "thousands2", label: "千分位 #,##0.00" },
  { value: "percent", label: "百分比 0.00%" },
  { value: "percent1", label: "百分比 0.0%" },
  { value: "currency", label: "人民币 ¥#,##0.00" },
  { value: "rmb", label: "人民币 ¥#,##0" },
  { value: "date", label: "日期 yyyy-mm-dd" },
  { value: "shortDate", label: "短日期 m/d/yyyy" },
  { value: "datetime", label: "日期时间" },
  { value: "time", label: "时间 hh:mm:ss" },
  { value: "wan", label: '以万为单位 0.0"万"' },
  { value: "text", label: "文本" },
];

/** Batch 3：套用表格格式预设（与 utils.ts / 服务端 export.ts 的配色一致）。 */
const TABLE_STYLE_ITEMS: Array<{ id: "blue" | "green" | "orange" | "gray" | "dark"; label: string; color: string }> = [
  { id: "blue", label: "蓝色表格", color: "#2f6fdd" },
  { id: "green", label: "绿色表格", color: "#1f9d63" },
  { id: "orange", label: "橙色表格", color: "#e8872e" },
  { id: "gray", label: "灰色表格", color: "#5b6570" },
  { id: "dark", label: "深色表格", color: "#1f2937" },
];

export type BorderAction = "all" | "outer" | "top" | "bottom" | "left" | "right" | "none";

export interface ToolbarProps {
  sheet: SheetTab | undefined;
  selection: Selection;
  activeStyle: CellStyle | undefined;
  canUndo: boolean;
  canRedo: boolean;
  isMergedSelection: boolean;
  filterActive: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onToggleStyle: (key: "bold" | "italic" | "underline" | "strike") => void;
  onFontSize: (size: number) => void;
  onColor: (kind: "color" | "bg", color: string | null) => void;
  onAlign: (align: "left" | "center" | "right") => void;
  onNumberFormat: (format: string) => void;
  onBorder: (action: BorderAction) => void;
  onToggleMerge: () => void;
  onInsertRow: (where: "above" | "below") => void;
  onDeleteRows: () => void;
  onInsertCol: (where: "left" | "right") => void;
  onDeleteCols: () => void;
  onFreeze: (rows: number, cols: number) => void;
  onSort: (ascending: boolean) => void;
  onOpenFind: () => void;
  onOpenFilter: () => void;
  onOpenChart: () => void;
  onOpenConditionalFormat: () => void;
  onOpenValidation: () => void;
  /** 打开迷你图对话框（当前单元格）。 */
  onOpenSparkline: () => void;
  /** 当前工作表已定义的迷你图数量（工具栏高亮用）。 */
  sparklineCount: number;
  /** 打开数据透视表面板。 */
  onOpenPivot: () => void;
  /** 当前工作表已定义的透视表数量（工具栏高亮用）。 */
  pivotCount: number;
  /** 打开当前单元格的备注对话框。 */
  onOpenNote: () => void;
  /** 当前单元格是否已有备注（工具栏「备注」高亮）。 */
  hasActiveNote: boolean;
  /** 打印：打开打印设置面板（区域/标题/纸张/缩放/主题 + 分页预览 + 浏览器打印）。 */
  onPrint: () => void;
  conditionalFormatCount: number;
  validationCount: number;
  /** Batch 2：插入图片（单元格图片 / 浮动图片对话框）。 */
  onOpenImage: () => void;
  /** Batch 2：数据菜单动作。 */
  onOpenSplit: () => void;
  onOpenDedupe: () => void;
  /** Batch 2：选择性粘贴（values / formats / formulas / transpose）。 */
  onPasteSpecial: (kind: "values" | "formats" | "formulas" | "transpose") => void;
  /** Batch 2：工作表保护面板开关 / 当前是否保护。 */
  onOpenProtect: () => void;
  protectionActive: boolean;
  imageCount: number;
  /** Batch 3：把表格格式预设应用到当前选区 / 移除选区内的表格格式。 */
  onApplyTableStyle: (style: "blue" | "green" | "orange" | "gray" | "dark") => void;
  onRemoveTableStyle: () => void;
  /** 当前工作表已套用表格格式的区域数（工具栏高亮）。 */
  tableRangeCount: number;
  /** Batch 3：打开历史版本面板。 */
  onOpenHistory: () => void;
  /** Batch 3：打开公式校验面板。 */
  onOpenFormulaAudit: () => void;
  /** 公式校验问题数（>0 时按钮高亮）。 */
  formulaIssueCount: number;
  /** Batch 6：给当前选区新建评论（打开输入弹层）。 */
  onOpenComment: () => void;
  /** Batch 6：打开评论线程面板。 */
  onOpenComments: () => void;
  /** 当前工作表的评论线程数 / 未解决数（工具栏高亮与徽标）。 */
  commentCount: number;
  unresolvedCommentCount: number;
  commentsOpen: boolean;
  /** Batch 7：打开表格 AI 助手面板（数据摘要/解释公式/生成公式/清洗建议）。 */
  onOpenAi: () => void;
  /** AI 面板是否打开（工具栏高亮）。 */
  aiOpen: boolean;
  /** v1.0.5：格式刷状态（none=关闭，single=单次，locked=双击锁定连续刷格式）。 */
  formatPainterMode?: "none" | "single" | "locked";
  onFormatPainterClick?: () => void;
  onFormatPainterDoubleClick?: () => void;
  /** v1.0.5：自动换行与垂直对齐。 */
  onToggleWrap?: () => void;
  onValign?: (valign: "top" | "middle" | "bottom") => void;
}

interface MenuProps {
  label: ReactNode;
  title: string;
  testId?: string;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}

function MenuButton({ label, title, testId, disabled, children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="sh-menu-wrap" ref={ref}>
      <button
        type="button"
        className={`sh-tool-btn sh-menu-trigger ${open ? "active" : ""}`}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
        <span className="sh-caret" aria-hidden />
      </button>
      {open && (
        <div className="office-menu sh-menu" role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function ToolButton(props: {
  label: ReactNode;
  title: string;
  active?: boolean;
  disabled?: boolean;
  testId?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`sh-tool-btn ${props.active ? "active" : ""}`}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.active}
      data-testid={props.testId}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
}

function ColorMenu(props: {
  label: ReactNode;
  title: string;
  colors: string[];
  value: string | undefined;
  allowNone: boolean;
  onPick: (color: string | null) => void;
}) {
  return (
    <MenuButton label={props.label} title={props.title}>
      {(close) => (
        <div className="sh-color-grid">
          {props.allowNone && (
            <button
              type="button"
              className="sh-color-none"
              onClick={() => {
                props.onPick(null);
                close();
              }}
            >
              无颜色
            </button>
          )}
          {props.colors.map((color) => (
            <button
              key={color}
              type="button"
              className={`sh-color-swatch ${props.value === color ? "active" : ""}`}
              style={{ background: color }}
              title={color}
              aria-label={`颜色 ${color}`}
              onClick={() => {
                props.onPick(color);
                close();
              }}
            />
          ))}
        </div>
      )}
    </MenuButton>
  );
}

export function Toolbar(props: ToolbarProps) {
  const style = props.activeStyle;
  const selectionRows = Math.abs(props.selection.focus.row - props.selection.anchor.row) + 1;
  const selectionCols = Math.abs(props.selection.focus.col - props.selection.anchor.col) + 1;
  const activeCol = props.selection.focus.col + 1;
  const activeRow = props.selection.focus.row + 1;
  const frozenRows = props.sheet?.frozenRows ?? 0;
  const frozenCols = props.sheet?.frozenCols ?? 0;
  /** Batch 4：自定义数字格式输入（回车或「应用」按钮生效）。 */
  const [customFormat, setCustomFormat] = useState("");
  const activeNumberFormat = style?.numberFormat ?? "general";
  const knownFormat = NUMBER_FORMATS.some((entry) => entry.value === activeNumberFormat);
  const applyCustomFormat = () => {
    const value = customFormat.trim();
    if (!value) return;
    props.onNumberFormat(value);
  };

  return (
    <div className="sh-toolbar" role="toolbar" aria-label="表格格式工具栏">
      <div className="sh-tool-group">
        <ToolButton label="↶" title="撤销 (Ctrl+Z)" disabled={!props.canUndo} onClick={props.onUndo} />
        <ToolButton label="↷" title="重做 (Ctrl+Y)" disabled={!props.canRedo} onClick={props.onRedo} />
        {props.onFormatPainterClick && (
          <button
            type="button"
            className={`sh-tool-btn ${props.formatPainterMode && props.formatPainterMode !== "none" ? "active" : ""}`}
            data-testid="sheets-format-painter"
            title={
              props.formatPainterMode === "locked"
                ? "格式刷已锁定（连续点击目标区域套用，点击或按 Esc 退出）"
                : "格式刷（单击刷一次，双击锁定连续刷格式）"
            }
            aria-label="格式刷"
            aria-pressed={Boolean(props.formatPainterMode && props.formatPainterMode !== "none")}
            onClick={props.onFormatPainterClick}
            onDoubleClick={props.onFormatPainterDoubleClick}
          >
            🖌{props.formatPainterMode === "locked" ? "🔒" : ""}
          </button>
        )}
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <ToolButton
          label={<b>B</b>}
          title="加粗 (Ctrl+B)"
          testId="sheets-bold"
          active={Boolean(style?.bold)}
          onClick={() => props.onToggleStyle("bold")}
        />
        <ToolButton
          label={<i>I</i>}
          title="斜体 (Ctrl+I)"
          active={Boolean(style?.italic)}
          onClick={() => props.onToggleStyle("italic")}
        />
        <ToolButton
          label={<u>U</u>}
          title="下划线 (Ctrl+U)"
          active={Boolean(style?.underline)}
          onClick={() => props.onToggleStyle("underline")}
        />
        <ToolButton
          label={<s>S</s>}
          title="删除线"
          active={Boolean(style?.strike)}
          onClick={() => props.onToggleStyle("strike")}
        />
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <label className="sh-font-size" title="字号">
          <select
            className="office-select sh-select"
            aria-label="字号"
            value={style?.fontSize ?? 12}
            onChange={(event) => props.onFontSize(Number(event.target.value))}
          >
            {FONT_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <ColorMenu
          label={<span className="sh-color-label" style={{ color: style?.color ?? "var(--ink)" }}>A</span>}
          title="字体颜色"
          colors={TEXT_COLORS}
          value={style?.color}
          allowNone
          onPick={(color) => props.onColor("color", color)}
        />
        <ColorMenu
          label={<span className="sh-color-label sh-bg-label">▨</span>}
          title="单元格背景色"
          colors={FILL_COLORS}
          value={style?.bg}
          allowNone
          onPick={(color) => props.onColor("bg", color)}
        />
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <ToolButton label="⌫" title="左对齐" active={style?.align === "left"} onClick={() => props.onAlign("left")} />
        <ToolButton label="≡" title="居中对齐" active={style?.align === "center"} onClick={() => props.onAlign("center")} />
        <ToolButton label="⌦" title="右对齐" active={style?.align === "right"} onClick={() => props.onAlign("right")} />
        {props.onValign && (
          <MenuButton
            label={style?.valign === "top" ? "⤒" : style?.valign === "bottom" ? "⤓" : "↕"}
            title="垂直对齐（顶端 / 居中 / 底端）"
            testId="sheets-valign"
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="office-menu-item"
                  onClick={() => {
                    props.onValign?.("top");
                    close();
                  }}
                >
                  ⤒ 顶端对齐
                </button>
                <button
                  type="button"
                  className="office-menu-item"
                  onClick={() => {
                    props.onValign?.("middle");
                    close();
                  }}
                >
                  ↕ 垂直居中
                </button>
                <button
                  type="button"
                  className="office-menu-item"
                  onClick={() => {
                    props.onValign?.("bottom");
                    close();
                  }}
                >
                  ⤓ 底端对齐
                </button>
              </>
            )}
          </MenuButton>
        )}
        {props.onToggleWrap && (
          <ToolButton
            label="↵"
            title="自动换行"
            testId="sheets-wrap"
            active={Boolean(style?.wrap)}
            onClick={props.onToggleWrap}
          />
        )}
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <ToolButton
          label="¥"
          title="货币格式 (¥#,##0.00)"
          testId="sheets-fmt-currency"
          active={activeNumberFormat === "currency" || activeNumberFormat === "rmb2"}
          onClick={() => props.onNumberFormat(activeNumberFormat === "currency" ? "general" : "currency")}
        />
        <ToolButton
          label="%"
          title="百分比格式 (0.00%)"
          testId="sheets-fmt-percent"
          active={activeNumberFormat === "percent" || activeNumberFormat === "percent2"}
          onClick={() => props.onNumberFormat(activeNumberFormat === "percent" ? "general" : "percent")}
        />
        <ToolButton
          label=","
          title="千分位格式 (#,##0.00)"
          testId="sheets-fmt-thousands"
          active={activeNumberFormat === "thousands2"}
          onClick={() => props.onNumberFormat(activeNumberFormat === "thousands2" ? "general" : "thousands2")}
        />
        <label className="sh-format-select" title="数字格式">
          <select
            className="office-select sh-select"
            aria-label="数字格式"
            value={activeNumberFormat}
            onChange={(event) => props.onNumberFormat(event.target.value)}
          >
            {NUMBER_FORMATS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
            {!knownFormat && <option value={activeNumberFormat}>{activeNumberFormat}</option>}
          </select>
        </label>
        <label className="sh-format-custom" title="自定义数字格式（如 #,##0.00、0.00%、¥#,##0、0.0&quot;万&quot;）">
          <input
            className="office-input sh-custom-format-input"
            aria-label="自定义数字格式"
            data-testid="sheet-number-format-custom"
            placeholder='自定义格式，如 #,##0.00'
            maxLength={120}
            value={customFormat}
            onChange={(event) => setCustomFormat(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                applyCustomFormat();
              }
            }}
          />
          <button
            type="button"
            className="office-btn"
            data-testid="sheet-number-format-apply"
            onClick={applyCustomFormat}
          >
            应用
          </button>
        </label>
        <MenuButton label={<span className="sh-border-icon">▦</span>} title="边框">
          {(close) => (
            <>
              {(
                [
                  ["all", "全部边框"],
                  ["outer", "外边框"],
                  ["top", "上边框"],
                  ["bottom", "下边框"],
                  ["left", "左边框"],
                  ["right", "右边框"],
                  ["none", "无边框"],
                ] as Array<[BorderAction, string]>
              ).map(([action, label]) => (
                <button
                  key={action}
                  type="button"
                  className="office-menu-item"
                  onClick={() => {
                    props.onBorder(action);
                    close();
                  }}
                >
                  {label}
                </button>
              ))}
            </>
          )}
        </MenuButton>
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <ToolButton
          label={props.isMergedSelection ? "取消合并" : "合并单元格"}
          title={props.isMergedSelection ? "取消合并选中单元格" : "合并选中的单元格"}
          active={props.isMergedSelection}
          onClick={props.onToggleMerge}
        />
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <MenuButton label="行列" title="插入与删除行列">
          {(close) => (
            <>
              <button type="button" className="office-menu-item" onClick={() => { props.onInsertRow("above"); close(); }}>
                在上方插入 {selectionRows} 行
              </button>
              <button type="button" className="office-menu-item" onClick={() => { props.onInsertRow("below"); close(); }}>
                在下方插入 {selectionRows} 行
              </button>
              <button type="button" className="office-menu-item" onClick={() => { props.onDeleteRows(); close(); }}>
                删除选中 {selectionRows} 行
              </button>
              <div className="office-menu-sep" />
              <button type="button" className="office-menu-item" onClick={() => { props.onInsertCol("left"); close(); }}>
                在左侧插入 {selectionCols} 列
              </button>
              <button type="button" className="office-menu-item" onClick={() => { props.onInsertCol("right"); close(); }}>
                在右侧插入 {selectionCols} 列
              </button>
              <button type="button" className="office-menu-item" onClick={() => { props.onDeleteCols(); close(); }}>
                删除选中 {selectionCols} 列
              </button>
            </>
          )}
        </MenuButton>
        <MenuButton label="冻结" title="冻结行列" testId="sheets-freeze">
          {(close) => (
            <>
              <button
                type="button"
                className="office-menu-item"
                data-testid="sheet-freeze-both"
                onClick={() => {
                  props.onFreeze(Math.max(1, activeRow), Math.max(1, activeCol));
                  close();
                }}
              >
                冻结至第 {activeRow} 行第 {activeCol} 列
              </button>
              <button
                type="button"
                className="office-menu-item"
                onClick={() => {
                  props.onFreeze(frozenRows === Math.max(1, activeRow) ? 0 : Math.max(1, activeRow), frozenCols);
                  close();
                }}
              >
                冻结至第 {activeRow} 行
              </button>
              <button
                type="button"
                className="office-menu-item"
                onClick={() => {
                  props.onFreeze(1, frozenCols);
                  close();
                }}
              >
                冻结首行
              </button>
              <button
                type="button"
                className="office-menu-item"
                onClick={() => {
                  props.onFreeze(frozenRows, frozenCols === activeCol ? 0 : Math.max(1, activeCol));
                  close();
                }}
              >
                冻结至第 {activeCol} 列
              </button>
              <button
                type="button"
                className="office-menu-item"
                onClick={() => {
                  props.onFreeze(frozenRows, 1);
                  close();
                }}
              >
                冻结首列
              </button>
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                onClick={() => {
                  props.onFreeze(0, 0);
                  close();
                }}
              >
                取消冻结
              </button>
            </>
          )}
        </MenuButton>
        <MenuButton label="排序" title="排序">
          {(close) => (
            <>
              <button
                type="button"
                className="office-menu-item"
                onClick={() => {
                  props.onSort(true);
                  close();
                }}
              >
                按第 {activeCol} 列升序
              </button>
              <button
                type="button"
                className="office-menu-item"
                onClick={() => {
                  props.onSort(false);
                  close();
                }}
              >
                按第 {activeCol} 列降序
              </button>
            </>
          )}
        </MenuButton>
        <ToolButton
          label="筛选"
          title="筛选（表头筛选按钮 / 按列隐藏不符合的行，状态会保存）"
          testId="sheets-filter"
          active={props.filterActive}
          onClick={props.onOpenFilter}
        />
        <ToolButton
          label={<span>条件格式</span>}
          title="条件格式（数据条/色阶/图标集/排名/公式）"
          testId="sheets-conditional-format"
          active={props.conditionalFormatCount > 0}
          onClick={props.onOpenConditionalFormat}
        />
        <ToolButton
          label={<span>迷你图</span>}
          title="迷你图（单元格内折线/柱形/胜负图）"
          testId="sheets-sparkline"
          active={props.sparklineCount > 0}
          onClick={props.onOpenSparkline}
        />
        <ToolButton
          label={<span>数据验证</span>}
          title="数据验证（下拉列表 / 数值范围 / 文本长度）"
          testId="sheets-validation"
          active={props.validationCount > 0}
          onClick={props.onOpenValidation}
        />
        <ToolButton
          label={<span>透视表</span>}
          title="数据透视表（行列字段聚合 / 预览 / 导出 CSV）"
          testId="sheets-pivot"
          active={props.pivotCount > 0}
          onClick={props.onOpenPivot}
        />
        <MenuButton label="数据" title="数据工具（分列 / 删除重复项 / 选择性粘贴）" testId="sheets-data-menu">
          {(close) => (
            <>
              <button
                type="button"
                className="office-menu-item"
                data-testid="sheet-menu-split"
                onClick={() => {
                  props.onOpenSplit();
                  close();
                }}
              >
                分列…
              </button>
              <button
                type="button"
                className="office-menu-item"
                data-testid="sheet-menu-dedupe"
                onClick={() => {
                  props.onOpenDedupe();
                  close();
                }}
              >
                删除重复项…
              </button>
              <div className="office-menu-sep" />
              <div className="sh-paste-special-menu" data-testid="sheet-paste-special">
                <button
                  type="button"
                  className="office-menu-item"
                  data-testid="sheet-paste-special-values"
                  onClick={() => {
                    props.onPasteSpecial("values");
                    close();
                  }}
                >
                  选择性粘贴：仅值
                </button>
                <button
                  type="button"
                  className="office-menu-item"
                  data-testid="sheet-paste-special-formats"
                  onClick={() => {
                    props.onPasteSpecial("formats");
                    close();
                  }}
                >
                  选择性粘贴：仅格式
                </button>
                <button
                  type="button"
                  className="office-menu-item"
                  data-testid="sheet-paste-special-formulas"
                  onClick={() => {
                    props.onPasteSpecial("formulas");
                    close();
                  }}
                >
                  选择性粘贴：仅公式
                </button>
                <button
                  type="button"
                  className="office-menu-item"
                  data-testid="sheet-paste-special-transpose"
                  onClick={() => {
                    props.onPasteSpecial("transpose");
                    close();
                  }}
                >
                  选择性粘贴：转置
                </button>
              </div>
            </>
          )}
        </MenuButton>
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <MenuButton
          label="表格格式"
          title={`套用表格格式（表头底色/加粗、隔行底色、边框）${props.tableRangeCount ? ` · 已套用 ${props.tableRangeCount} 处` : ""}`}
          testId="sheets-table-style-menu"
        >
          {(close) => (
            <>
              {TABLE_STYLE_ITEMS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="office-menu-item"
                  data-testid={`sheet-table-style-${entry.id}`}
                  onClick={() => {
                    props.onApplyTableStyle(entry.id);
                    close();
                  }}
                >
                  <span className="sh-table-style-dot" style={{ background: entry.color }} aria-hidden />
                  {entry.label}
                </button>
              ))}
              <div className="office-menu-sep" />
              <button
                type="button"
                className="office-menu-item"
                data-testid="sheet-remove-table-style"
                onClick={() => {
                  props.onRemoveTableStyle();
                  close();
                }}
              >
                移除选区表格格式
              </button>
            </>
          )}
        </MenuButton>
        <ToolButton
          label="版本"
          title="历史版本（列表 / 预览 / 恢复 / 手动存版）"
          testId="sheets-history"
          onClick={props.onOpenHistory}
        />
        <ToolButton
          label="公式校验"
          title="公式校验（语法/未知函数/无效引用/错误值）"
          testId="sheets-formula-audit"
          active={props.formulaIssueCount > 0}
          onClick={props.onOpenFormulaAudit}
        />
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <ToolButton
          label="📷 图片"
          title="插入图片（单元格图片 / 浮动图片，支持 URL 与本地文件）"
          testId="sheets-image"
          active={props.imageCount > 0}
          onClick={props.onOpenImage}
        />
        <ToolButton
          label="🔒 保护"
          title="工作表保护（结构保护 / 区域保护）"
          testId="sheets-protect"
          active={props.protectionActive}
          onClick={props.onOpenProtect}
        />
      </div>
      <span className="sh-tool-sep" aria-hidden />
      <div className="sh-tool-group">
        <ToolButton label="⌕ 查找" title="查找与替换 (Ctrl+F)" onClick={props.onOpenFind} />
        <ToolButton label="📊 图表" title="插入图表" onClick={props.onOpenChart} />
        <ToolButton
          label="💬 评论"
          title={`给当前单元格/区域添加评论${props.commentCount ? ` · 本表 ${props.commentCount} 个线程` : ""}`}
          testId="sheet-comment-add"
          active={props.unresolvedCommentCount > 0}
          onClick={props.onOpenComment}
        />
        <ToolButton
          label={`评论列表${props.unresolvedCommentCount ? ` ${props.unresolvedCommentCount}` : ""}`}
          title={`评论面板（本表 ${props.commentCount} 个线程，${props.unresolvedCommentCount} 个未解决）`}
          testId="sheets-comments"
          active={props.commentsOpen || props.unresolvedCommentCount > 0}
          onClick={props.onOpenComments}
        />
        <ToolButton
          label="备注"
          title="单元格备注（批注）"
          testId="sheets-note-button"
          active={props.hasActiveNote}
          onClick={props.onOpenNote}
        />
        <ToolButton
          label="✨ AI"
          title="表格 AI 助手（数据摘要 / 解释公式 / 生成公式 / 清洗建议）"
          testId="sheets-ai-toggle"
          active={props.aiOpen}
          onClick={props.onOpenAi}
        />
        <ToolButton label="🖨 打印" title="打印设置 / 分页预览 / 打印（可另存为 PDF）" testId="sheets-print" onClick={props.onPrint} />
      </div>
    </div>
  );
}
