/**
 * 右侧属性面板：元素几何/层级/对齐分布，按类型显示文本、形状、图片、表格、
 * 图表的格式项，以及当前页的背景、版式、切换效果与演讲者备注。
 *
 * 所有修改都是本地即时生效（父组件 debounce 自动保存）；Esc 由编辑器统一
 * 处理为「退出编辑 → 取消选中 → 关闭面板」。
 */
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ANIMATION_DIRECTIONS,
  ANIMATION_DIRECTION_LABELS,
  ANIMATION_LIMITS,
  ANIMATION_TYPE_LABELS,
  animationGroupOf,
  animationSummary,
  animationTypesByGroup,
  createAnimation,
  isDirectionalAnimation,
  nextAnimationOrder,
  patchAnimation,
} from "./animation";
import type {
  AnimationDirection,
  AnimationType,
  DeckContent,
  DeckTheme,
  ImageCrop,
  ImageMask,
  Slide,
  SlideElement,
  TextAlign,
  TextElement,
  TextParagraph,
} from "./types";
import { CHART_TYPES, chartSummary, chartTypeLabel } from "./chart";
import { autoPlayIntervalOptions } from "./autoplay";
import {
  batchLockLabel,
  isElementLocked,
  lockedHint,
  lockToggleLabel,
  selectionLockState,
} from "./locking";
import {
  ELEMENT_LINK_KIND_OPTIONS,
  linkKindOf,
  linkSummary,
  normalizeLinkUrl,
  type ElementLinkKind,
} from "./links";
import type { DeckSettingsPatch } from "./numbering";
import { PLACEHOLDER_ROLE_LABELS } from "./placeholder";
import { SHAPE_GROUPS, shapeLabel } from "./shapes";
import {
  insertTableColumn,
  insertTableRow,
  mergeTableRect,
  removeTableColumn,
  removeTableRow,
  setTableColumnWidth,
  tableColumnCount,
  tableDataOf,
  tableDataPatch,
  tableMergeError,
  tableMergeSummary,
  toggleTableHeader,
  unmergeTableCell,
  type TableData,
} from "./table-editor";

export type AlignMode = "left" | "center-h" | "right" | "top" | "center-v" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";
export type LayerAction = "front" | "back" | "forward" | "backward";

export interface InspectorProps {
  deck: DeckContent;
  slide: Slide;
  selection: SlideElement[];
  onPatchElement: (elementId: string, patch: Record<string, unknown>) => void;
  onPatchSlide: (patch: { layout?: string; background?: unknown; notes?: string; transition?: string }) => void;
  /** Batch 12：deck 级设置（页码显示 / 起始编号 / 自动放映默认值），走既有整稿自动保存。 */
  onPatchDeck: (patch: DeckSettingsPatch) => void;
  onDeleteSelection: () => void;
  onDuplicateSelection: () => void;
  onAlign: (mode: AlignMode) => void;
  onDistribute: (axis: DistributeAxis) => void;
  onLayer: (action: LayerAction) => void;
  onGroup: () => void;
  onUngroup: () => void;
  /** Batch 13：批量锁定 / 解锁选中元素（true 锁定，false 解锁）。 */
  onSetLocked: (locked: boolean) => void;
  /** Batch 2：打开画布内表格编辑器（双击表格也有同样效果）。 */
  onEditTable: (elementId: string) => void;
  /** v1.0.5：打开图片上传 / URL 弹窗（传入 elementId 表示替换该图片）。 */
  onRequestImageModal?: (elementId: string) => void;
  onClose: () => void;
}

/**
 * 把本地图片文件转为符合服务端 `MAX_IMAGE_SRC` 上限的 data URL；
 * 大图自动用 Canvas 等比缩放到 ≤1600px JPEG，避免超出 2.2MB 字符上限。
 */
export async function readSlideImageFileAsDataUrl(file: File): Promise<string> {
  const raw = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
  if (!raw) throw new Error("图片内容为空");
  if (raw.length <= 1_800_000 || file.type === "image/svg+xml" || file.type === "image/gif") {
    return raw;
  }
  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxSide = 1600;
      const ratio = Math.min(1, maxSide / Math.max(1, img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * ratio));
      canvas.height = Math.max(1, Math.round(img.height * ratio));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(raw);
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const compressed = canvas.toDataURL("image/jpeg", 0.86);
      resolve(compressed.length <= 2_100_000 ? compressed : canvas.toDataURL("image/jpeg", 0.7));
    };
    img.onerror = () => resolve(raw);
    img.src = raw;
  });
}

function formatChartCsvText(chart: Extract<SlideElement, { type: "chart" }>): string {
  const series = chart.data.series;
  const rowCount = Math.max(
    chart.data.labels.length,
    ...series.map((item) => item.values.length),
  );
  if (!rowCount) return "";
  const lines: string[] = [];
  if (series.length > 1) {
    lines.push(`# 标签,${series.map((item, idx) => item.name || `系列 ${idx + 1}`).join(",")}`);
  }
  for (let r = 0; r < rowCount; r += 1) {
    const label = chart.data.labels[r] ?? `标签${r + 1}`;
    const vals = (series.length ? series : [{ name: "系列 1", values: [] }]).map((item) => item.values[r] ?? 0);
    lines.push(`${label},${vals.join(",")}`);
  }
  return lines.join("\n");
}

function parseChartCsvText(
  raw: string,
  existingSeries: Extract<SlideElement, { type: "chart" }>["data"]["series"],
): Extract<SlideElement, { type: "chart" }>["data"] {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) {
    return {
      labels: [],
      series: existingSeries.length ? existingSeries.map((s) => ({ ...s, values: [] })) : [{ name: "系列 1", values: [] }],
    };
  }
  let headerNames: string[] | null = null;
  let dataLines = lines;
  const firstCells = lines[0]!.split(",").map((cell) => cell.trim());
  if (
    lines[0]!.startsWith("#") ||
    (lines.length > 1 && firstCells.length >= 2 && firstCells.slice(1).some((cell) => cell !== "" && !Number.isFinite(Number(cell))))
  ) {
    headerNames = firstCells.slice(1).map((name, idx) => name.replace(/^#\s*/, "") || existingSeries[idx]?.name || `系列 ${idx + 1}`);
    dataLines = lines.slice(1);
  }
  const rows = dataLines.map((line) => line.split(",").map((cell) => cell.trim()));
  const colCount = Math.max(
    1,
    headerNames?.length ?? 0,
    ...rows.map((cells) => Math.max(1, cells.length - 1)),
  );
  const labels = rows.map((cells, idx) => cells[0] || `标签${idx + 1}`);
  const series = Array.from({ length: Math.min(12, colCount) }, (_, sIdx) => {
    const prev = existingSeries[sIdx];
    const name = headerNames?.[sIdx] || prev?.name || `系列 ${sIdx + 1}`;
    const values = rows.map((cells) => {
      const n = Number(cells[sIdx + 1] ?? 0);
      return Number.isFinite(n) ? n : 0;
    });
    return {
      name,
      values,
      ...(prev?.color ? { color: prev.color } : {}),
    };
  });
  return { labels, series };
}

function hexColor(value: string | undefined, fallback = "#2f7cf6"): string {
  if (value && /^#[0-9a-f]{3,8}$/i.test(value)) {
    if (value.length === 4) {
      return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
    }
    return value.slice(0, 7);
  }
  return fallback;
}

function ColorField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string | undefined;
  onChange: (value: string) => void;
  hint?: string;
}) {
  return (
    <label className="slides-field">
      <span className="slides-field-label">{label}</span>
      <span className="slides-color-row">
        <input
          type="color"
          value={hexColor(value)}
          aria-label={`${label}颜色选择器`}
          onChange={(event) => onChange(event.target.value)}
        />
        <input
          className="office-input slides-input"
          value={value ?? ""}
          placeholder={hint ?? "#2f7cf6 或 rgba(...)"}
          onChange={(event) => onChange(event.target.value)}
          aria-label={label}
        />
      </span>
    </label>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  testId,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  testId?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="slides-field compact">
      <span className="slides-field-label">{label}</span>
      <input
        type="number"
        className="office-input slides-input"
        data-testid={testId}
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        aria-label={label}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          onChange(Number.isFinite(parsed) ? parsed : 0);
        }}
      />
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="slides-inspector-section">
      <h3>{title}</h3>
      <div className="slides-inspector-grid">{children}</div>
    </section>
  );
}

/**
 * Batch 10：链接属性区。单元素时可选「无 / 跳转到某页 / 打开网址」；
 * URL 输入在失焦 / 回车时提交（输入过程中允许不完整的 http(s) 前缀，不立即清空）。
 */
function ElementLinkSection({
  element,
  deck,
  onPatchElement,
}: {
  element: SlideElement;
  deck: DeckContent;
  onPatchElement: (elementId: string, patch: Record<string, unknown>) => void;
}) {
  const link = element.link;
  const kind = linkKindOf(link);
  const [urlDraft, setUrlDraft] = useState(link?.kind === "url" ? link.url : "");
  const [urlError, setUrlError] = useState("");
  useEffect(() => {
    setUrlDraft(link?.kind === "url" ? link.url : "");
  }, [link?.kind === "url" ? (link as { url: string }).url : ""]);
  const commitUrl = (): void => {
    const url = normalizeLinkUrl(urlDraft);
    if (!url && urlDraft.trim()) {
      setUrlError("网址需要 http(s):// 开头");
      return;
    }
    setUrlError("");
    onPatchElement(element.id, { link: url ? { kind: "url", url } : null });
  };
  return (
    <section className="slides-inspector-section" data-testid="slide-link">
      <h3>链接</h3>
      <div className="slides-inspector-grid">
        <label className="slides-field">
          <span className="slides-field-label">链接类型</span>
          <select
            className="office-select"
            data-testid="slide-link-kind"
            aria-label="元素链接类型"
            value={kind}
            onChange={(event) => {
              const next = event.target.value as ElementLinkKind;
              setUrlError("");
              if (next === "none") onPatchElement(element.id, { link: null });
              else if (next === "slide") {
                const target = deck.slides[0];
                onPatchElement(element.id, {
                  link: target ? { kind: "slide", slideId: target.id } : null,
                });
              } else onPatchElement(element.id, { link: null });
            }}
          >
            {ELEMENT_LINK_KIND_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {kind === "slide" && (
          <label className="slides-field">
            <span className="slides-field-label">目标页</span>
            <select
              className="office-select"
              data-testid="slide-link-slide"
              aria-label="链接目标页"
              value={link?.kind === "slide" ? link.slideId : ""}
              onChange={(event) =>
                onPatchElement(element.id, {
                  link: event.target.value ? { kind: "slide", slideId: event.target.value } : null,
                })
              }
            >
              <option value="">选择页面…</option>
              {deck.slides.map((slide, index) => (
                <option key={slide.id} value={slide.id}>
                  第 {index + 1} 页{slide.id === deck.slides[0]?.id ? "（首页）" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind === "url" && (
          <label className="slides-field">
            <span className="slides-field-label">网址</span>
            <input
              className="office-input slides-input"
              data-testid="slide-link-url"
              aria-label="链接网址"
              placeholder="https://…"
              value={urlDraft}
              onChange={(event) => {
                setUrlDraft(event.target.value);
                setUrlError("");
              }}
              onBlur={commitUrl}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  (event.currentTarget as HTMLInputElement).blur();
                }
              }}
            />
          </label>
        )}
        <p className="office-hint" data-testid="slide-link-summary">
          {link ? linkSummary(link, deck.slides) : "无链接：放映时点击元素不跳转。"}
        </p>
        {urlError && (
          <p className="office-hint" data-testid="slide-link-error" role="alert">
            {urlError}
          </p>
        )}
        <p className="office-hint">放映时点击带链接元素跳页或打开网址；PPTX 仅文本 / 形状 / 图片写入链接。</p>
        {"placeholder" in element && element.placeholder && (
          <p className="office-hint" data-testid="slide-placeholder-hint">
            继承母版{PLACEHOLDER_ROLE_LABELS[element.placeholder]}的位置与样式；修改文字样式后解除继承。
          </p>
        )}
      </div>
    </section>
  );
}

function withRunStyle(element: TextElement, patch: Record<string, unknown>): TextParagraph[] {
  return element.paragraphs.map((paragraph) => ({
    ...paragraph,
    runs: paragraph.runs.map((run) => ({ ...run, ...patch })),
  }));
}

function withParagraphStyle(element: TextElement, patch: Record<string, unknown>): TextParagraph[] {
  return element.paragraphs.map((paragraph) => ({ ...paragraph, ...patch }));
}

function textFontSize(element: TextElement): number {
  for (const paragraph of element.paragraphs) {
    for (const run of paragraph.runs) {
      if (typeof run.size === "number") return run.size;
    }
  }
  return 20;
}

function textColorOf(element: TextElement, theme: DeckTheme): string {
  for (const paragraph of element.paragraphs) {
    for (const run of paragraph.runs) {
      if (run.color) return run.color;
    }
  }
  return theme.textColor;
}

const LAYOUTS: Array<{ id: Slide["layout"]; label: string }> = [
  { id: "title", label: "封面" },
  { id: "title_content", label: "标题和内容" },
  { id: "section", label: "章节页" },
  { id: "two_column", label: "双栏" },
  { id: "blank", label: "空白" },
  { id: "quote", label: "引用" },
  { id: "image_title", label: "图文页" },
  { id: "comparison", label: "对比页" },
];

const TRANSITIONS: Array<{ id: Slide["transition"]; label: string }> = [
  { id: "none", label: "无" },
  { id: "fade", label: "淡入淡出" },
  { id: "slide", label: "推入" },
  { id: "zoom", label: "缩放" },
  { id: "push", label: "平移推入" },
  { id: "wipe", label: "擦除" },
  { id: "cover", label: "覆盖" },
];

export function Inspector({
  deck,
  slide,
  selection,
  onPatchElement,
  onPatchSlide,
  onPatchDeck,
  onDeleteSelection,
  onDuplicateSelection,
  onAlign,
  onDistribute,
  onLayer,
  onGroup,
  onUngroup,
  onSetLocked,
  onEditTable,
  onRequestImageModal,
  onClose,
}: InspectorProps) {
  const imageUploadRef = useRef<HTMLInputElement | null>(null);
  const bgUploadRef = useRef<HTMLInputElement | null>(null);
  const theme = deck.theme;
  const single = selection.length === 1 ? selection[0] : null;
  const animation = single?.animation;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const multiple = selection.length > 1;
  // Batch 13：锁定状态（单元素 / 多选批量）与「元素编辑控件禁用」判断。
  const lockState = selectionLockState(selection);
  const elementFieldsDisabled = selection.length > 0 && selection.every((element) => isElementLocked(element));
  const allLocked = lockState === "locked";
  const canvasWidth = deck.size.width;
  const canvasHeight = deck.size.height;
  // Batch 12：自动放映默认停留秒数（非预设值显示为「自定义」，避免下拉显示错值）。
  const autoPlaySeconds = deck.autoPlay?.intervalSec ?? 5;
  const autoPlayPresets = autoPlayIntervalOptions();
  const autoPlayIsPreset = autoPlayPresets.includes(autoPlaySeconds);
  /** 下拉选择「自定义」后显示 1–120 秒数字输入（值本身落在预设上时也保持自定义状态）。 */
  const [autoPlayCustom, setAutoPlayCustom] = useState(!autoPlayIsPreset);

  useEffect(() => {
    const node = panelRef.current;
    if (!node) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!node.contains(document.activeElement)) return;
      event.stopPropagation();
      onClose();
    };
    node.addEventListener("keydown", onKeyDown);
    return () => node.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const geometry = single;
  const patchGeometry = (key: "x" | "y" | "w" | "h" | "rotation" | "z", value: number): void => {
    if (!single) return;
    onPatchElement(single.id, { [key]: value });
  };
  // Batch 2：表格数据（rows/header/colWidths）统一走 table-editor 纯函数，保持矩形。
  const tableData = single?.type === "table" ? tableDataOf(single) : null;
  const patchTable = (next: TableData): void => {
    if (!single) return;
    onPatchElement(single.id, tableDataPatch(next));
  };
  // Batch 4：属性面板简化合并控件（行/列/跨行/跨列输入），画布内编辑器也支持框选合并。
  const [mergeForm, setMergeForm] = useState({ r: 0, c: 0, rowspan: 2, colspan: 2 });
  const [mergeError, setMergeError] = useState("");

  return (
    <aside className="slides-inspector" ref={panelRef} aria-label="属性面板">
      <header className="slides-inspector-head">
        <strong>属性</strong>
        <span className="office-hint">{multiple ? `已选中 ${selection.length} 个元素` : single ? single.type : "当前页"}</span>
        <button type="button" className="office-btn ghost icon" title="关闭属性面板" aria-label="关闭属性面板" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="slides-inspector-body">
        {selection.length > 0 && (
          <>
            {/* Batch 13：元素锁定 / 解锁（属性面板唯一在锁定态仍可用的元素操作）。 */}
            <Section title="锁定">
              <div className="slides-btn-row">
                <button
                  type="button"
                  className="office-btn ghost"
                  data-testid="slide-lock-toggle"
                  data-locked={allLocked ? "1" : "0"}
                  title={allLocked ? "解锁全部选中元素" : "锁定全部选中元素（快捷键 L）"}
                  aria-label={allLocked ? "解锁选中元素" : "锁定选中元素"}
                  onClick={() => onSetLocked(!allLocked)}
                >
                  {multiple || lockState === "mixed" ? batchLockLabel(selection) : lockToggleLabel(single ?? undefined)}
                </button>
                <span className="office-hint slides-lock-state" data-testid="slide-lock-state">
                  {lockState === "locked"
                    ? "已全部锁定"
                    : lockState === "mixed"
                      ? `部分锁定（${selection.filter((element) => isElementLocked(element)).length} / ${selection.length}）`
                      : "未锁定"}
                </span>
              </div>
              <p className="office-hint slides-lock-hint" data-testid="slide-lock-hint">
                {lockedHint(single ?? (selection.length ? { locked: allLocked } : undefined))}
              </p>
            </Section>
            <fieldset className="slides-inspector-element-fields" disabled={elementFieldsDisabled}>
            <Section title="位置与尺寸">
              <div className="slides-field-row">
                {geometry && (
                  <>
                    <NumberField label="X" value={geometry.x} min={0} max={canvasWidth} onChange={(value) => patchGeometry("x", value)} />
                    <NumberField label="Y" value={geometry.y} min={0} max={canvasHeight} onChange={(value) => patchGeometry("y", value)} />
                  </>
                )}
              </div>
              <div className="slides-field-row">
                {geometry && (
                  <>
                    <NumberField label="宽" value={geometry.w} min={16} max={canvasWidth * 2} onChange={(value) => patchGeometry("w", value)} />
                    <NumberField label="高" value={geometry.h} min={16} max={canvasHeight * 2} onChange={(value) => patchGeometry("h", value)} />
                  </>
                )}
              </div>
              <div className="slides-field-row">
                {geometry && (
                  <>
                    <NumberField label="旋转" value={geometry.rotation} min={0} max={359} onChange={(value) => patchGeometry("rotation", value)} />
                    <NumberField label="层级" value={geometry.z} min={0} max={9999} onChange={(value) => patchGeometry("z", value)} />
                  </>
                )}
              </div>
            </Section>

            <Section title="对齐与层级">
              <div className="slides-btn-row" role="group" aria-label="对齐">
                <button type="button" className="office-btn ghost" title="左对齐" aria-label="左对齐" onClick={() => onAlign("left")}>⇤</button>
                <button type="button" className="office-btn ghost" title="水平居中" aria-label="水平居中" onClick={() => onAlign("center-h")}>↔</button>
                <button type="button" className="office-btn ghost" title="右对齐" aria-label="右对齐" onClick={() => onAlign("right")}>⇥</button>
                <button type="button" className="office-btn ghost" title="顶对齐" aria-label="顶对齐" onClick={() => onAlign("top")}>⤒</button>
                <button type="button" className="office-btn ghost" title="垂直居中" aria-label="垂直居中" onClick={() => onAlign("center-v")}>↕</button>
                <button type="button" className="office-btn ghost" title="底对齐" aria-label="底对齐" onClick={() => onAlign("bottom")}>⤓</button>
              </div>
              <div className="slides-btn-row" role="group" aria-label="层级">
                <button type="button" className="office-btn ghost" title="置于顶层" aria-label="置于顶层" onClick={() => onLayer("front")}>顶</button>
                <button type="button" className="office-btn ghost" title="上移一层" aria-label="上移一层" onClick={() => onLayer("forward")}>上</button>
                <button type="button" className="office-btn ghost" title="下移一层" aria-label="下移一层" onClick={() => onLayer("backward")}>下</button>
                <button type="button" className="office-btn ghost" title="置于底层" aria-label="置于底层" onClick={() => onLayer("back")}>底</button>
              </div>
              <div className="slides-btn-row">
                <button type="button" className="office-btn ghost" title="等距分布（水平）" aria-label="等距分布（水平）" disabled={!multiple} onClick={() => onDistribute("horizontal")}>⇹ 水平分布</button>
                <button type="button" className="office-btn ghost" title="等距分布（垂直）" aria-label="等距分布（垂直）" disabled={!multiple} onClick={() => onDistribute("vertical")}>⇳ 垂直分布</button>
              </div>
            </Section>

            <Section title="组合">
              <div className="slides-btn-row">
                <button
                  type="button"
                  className="office-btn ghost"
                  data-testid="slides-group"
                  title="组合选中元素（Ctrl+G）"
                  aria-label="组合选中元素"
                  disabled={selection.length < 2}
                  onClick={onGroup}
                >
                  ⧉ 组合
                </button>
                <button
                  type="button"
                  className="office-btn ghost"
                  data-testid="slides-ungroup"
                  title="取消组合（Ctrl+Shift+G）"
                  aria-label="取消组合"
                  disabled={!single || single.type !== "group"}
                  onClick={onUngroup}
                >
                  ⧅ 取消组合
                </button>
              </div>
              {single?.type === "group" && (
                <p className="office-hint slides-group-hint" data-testid="slides-group-info">
                  当前组合包含 {single.children.length} 个元素，整体拖拽/缩放会同步子元素。
                </p>
              )}
            </Section>

        {single?.type === "text" && (
          <Section title="文本格式">
            <div className="slides-field-row">
              <NumberField
                label="字号"
                value={textFontSize(single)}
                min={8}
                max={120}
                onChange={(value) => onPatchElement(single.id, { paragraphs: withRunStyle(single, { size: value }) })}
              />
              <label className="slides-field compact">
                <span className="slides-field-label">行高</span>
                <input
                  type="number"
                  className="office-input slides-input"
                  step={0.1}
                  min={0.8}
                  max={3}
                  value={single.paragraphs[0]?.lineHeight ?? 1.35}
                  aria-label="行高"
                  onChange={(event) => onPatchElement(single.id, { paragraphs: withParagraphStyle(single, { lineHeight: Number(event.target.value) || 1.35 }) })}
                />
              </label>
            </div>
            <ColorField
              label="文字颜色"
              value={textColorOf(single, theme)}
              onChange={(value) => onPatchElement(single.id, { paragraphs: withRunStyle(single, { color: value }) })}
            />
            {(() => {
              const allRuns = single.paragraphs.flatMap((p) => p.runs);
              const isBold = allRuns.length > 0 && allRuns.every((r) => r.bold === true);
              const isItalic = allRuns.length > 0 && allRuns.every((r) => r.italic === true);
              const isUnderline = allRuns.length > 0 && allRuns.every((r) => r.underline === true);
              const isStrike = allRuns.length > 0 && allRuns.every((r) => r.strike === true);
              const activeAlign = single.paragraphs[0]?.align ?? "left";
              return (
                <>
                  <div className="slides-btn-row" role="group" aria-label="文本样式">
                    <button
                      type="button"
                      className={`office-btn ghost ${isBold ? "active" : ""}`}
                      title="加粗（再次点击取消）"
                      aria-label="加粗"
                      aria-pressed={isBold}
                      onClick={() => onPatchElement(single.id, { paragraphs: withRunStyle(single, { bold: !isBold }) })}
                    >
                      <strong>B</strong>
                    </button>
                    <button
                      type="button"
                      className={`office-btn ghost ${isItalic ? "active" : ""}`}
                      title="斜体（再次点击取消）"
                      aria-label="斜体"
                      aria-pressed={isItalic}
                      onClick={() => onPatchElement(single.id, { paragraphs: withRunStyle(single, { italic: !isItalic }) })}
                    >
                      <em>I</em>
                    </button>
                    <button
                      type="button"
                      className={`office-btn ghost ${isUnderline ? "active" : ""}`}
                      title="下划线（再次点击取消）"
                      aria-label="下划线"
                      aria-pressed={isUnderline}
                      onClick={() => onPatchElement(single.id, { paragraphs: withRunStyle(single, { underline: !isUnderline }) })}
                    >
                      <u>U</u>
                    </button>
                    <button
                      type="button"
                      className={`office-btn ghost ${isStrike ? "active" : ""}`}
                      title="删除线（再次点击取消）"
                      aria-label="删除线"
                      aria-pressed={isStrike}
                      onClick={() => onPatchElement(single.id, { paragraphs: withRunStyle(single, { strike: !isStrike }) })}
                    >
                      <s>S</s>
                    </button>
                    <button
                      type="button"
                      className="office-btn ghost"
                      title="清除格式"
                      aria-label="清除格式"
                      onClick={() =>
                        onPatchElement(single.id, {
                          paragraphs: withRunStyle(single, { bold: false, italic: false, underline: false, strike: false }),
                        })
                      }
                    >
                      清
                    </button>
                  </div>
                  <div className="slides-btn-row" role="group" aria-label="文本对齐">
                    {(["left", "center", "right"] as const).map((align) => (
                      <button
                        key={align}
                        type="button"
                        className={`office-btn ghost ${activeAlign === align ? "active" : ""}`}
                        title={`文本${align === "left" ? "左对齐" : align === "center" ? "居中" : "右对齐"}`}
                        aria-label={`文本${align}`}
                        aria-pressed={activeAlign === align}
                        onClick={() => onPatchElement(single.id, { paragraphs: withParagraphStyle(single, { align }) })}
                      >
                        {align === "left" ? "⬅" : align === "center" ? "⬌" : "➡"}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`office-btn ghost ${single.paragraphs.some((p) => p.bullet) ? "active" : ""}`}
                      title="项目符号"
                      aria-label="项目符号"
                      onClick={() =>
                        onPatchElement(single.id, {
                          paragraphs: withParagraphStyle(single, { bullet: !single.paragraphs.some((p) => p.bullet) }),
                        })
                      }
                    >
                      •
                    </button>
                  </div>
                </>
              );
            })()}
            <ColorField label="文本框填充" value={single.style?.fill} onChange={(value) => onPatchElement(single.id, { style: { ...single.style, fill: value } })} />
            <label className="slides-field">
              <span className="slides-field-label">垂直对齐</span>
              <select className="office-select" value={single.style?.valign ?? "top"} aria-label="垂直对齐" onChange={(event) => onPatchElement(single.id, { style: { ...single.style, valign: event.target.value } })}>
                <option value="top">顶部</option>
                <option value="middle">居中</option>
                <option value="bottom">底部</option>
              </select>
            </label>
          </Section>
        )}

        {single?.type === "shape" && (
          <Section title="形状样式">
            <label className="slides-field">
              <span className="slides-field-label">形状</span>
              <select
                className="office-select"
                data-testid="slide-shape-select"
                value={single.shape}
                aria-label="形状类型"
                onChange={(event) => onPatchElement(single.id, { shape: event.target.value })}
              >
                {SHAPE_GROUPS.map((group) => (
                  <optgroup key={group.id} label={group.label}>
                    {group.shapes.map((shape) => (
                      <option key={shape.id} value={shape.id}>
                        {shape.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <p className="office-hint" data-testid="slide-shape-summary">
              当前：{shapeLabel(single.shape)}
            </p>
            <ColorField label="填充" value={single.fill} onChange={(value) => onPatchElement(single.id, { fill: value })} />
            <ColorField label="描边" value={single.stroke} onChange={(value) => onPatchElement(single.id, { stroke: value })} />
            <NumberField label="描边宽度" value={single.strokeWidth} min={0} max={40} onChange={(value) => onPatchElement(single.id, { strokeWidth: value })} />
            <NumberField label="圆角" value={single.radius} min={0} max={200} onChange={(value) => onPatchElement(single.id, { radius: value })} />
            {single.shape !== "line" && (
              <>
                <label className="slides-field">
                  <span className="slides-field-label">形状文字（也可双击画布形状直接输入）</span>
                  <textarea
                    className="office-input slides-textarea"
                    data-testid="slide-shape-text"
                    rows={2}
                    placeholder="在形状内居中显示的文字…"
                    aria-label="形状文字"
                    value={single.text ?? ""}
                    onChange={(event) => {
                      const nextText = event.target.value;
                      onPatchElement(single.id, { text: nextText ? nextText : undefined });
                    }}
                  />
                </label>
                <div className="slides-field-row">
                  <NumberField
                    label="字号"
                    testId="slide-shape-font-size"
                    value={single.fontSize ?? 18}
                    min={8}
                    max={120}
                    onChange={(value) => onPatchElement(single.id, { fontSize: value })}
                  />
                </div>
                <ColorField
                  label="文字颜色"
                  value={single.textColor ?? (single.fill ? "#ffffff" : theme.textColor)}
                  onChange={(value) => onPatchElement(single.id, { textColor: value })}
                />
                <div className="slides-btn-row" role="group" aria-label="形状文字样式">
                  <button
                    type="button"
                    className={`office-btn ghost ${single.bold ? "active" : ""}`}
                    title="加粗"
                    onClick={() => onPatchElement(single.id, { bold: !single.bold })}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    className={`office-btn ghost ${single.italic ? "active" : ""}`}
                    title="斜体"
                    onClick={() => onPatchElement(single.id, { italic: !single.italic })}
                  >
                    <em>I</em>
                  </button>
                  {(["left", "center", "right"] as const).map((align) => (
                    <button
                      key={align}
                      type="button"
                      className={`office-btn ghost ${(single.align ?? "center") === align ? "active" : ""}`}
                      title={`形状文字${align === "left" ? "左对齐" : align === "center" ? "居中" : "右对齐"}`}
                      onClick={() => onPatchElement(single.id, { align })}
                    >
                      {align === "left" ? "⬅" : align === "center" ? "⬌" : "➡"}
                    </button>
                  ))}
                </div>
              </>
            )}
          </Section>
        )}

        {single?.type === "image" && (
          <Section title="图片">
            <label className="slides-field">
              <span className="slides-field-label">图片地址</span>
              <input
                className="office-input slides-input"
                value={single.src}
                placeholder="https://… 或 data:image/…;base64,…"
                aria-label="图片地址"
                onChange={(event) => onPatchElement(single.id, { src: event.target.value })}
              />
            </label>
            <div className="slides-btn-row">
              <input
                ref={imageUploadRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                style={{ display: "none" }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  void readSlideImageFileAsDataUrl(file).then((dataUrl) => {
                    onPatchElement(single.id, { src: dataUrl });
                  });
                }}
              />
              <button
                type="button"
                className="office-btn ghost"
                data-testid="slide-image-upload"
                title="上传本地图片替换当前图片"
                onClick={() => imageUploadRef.current?.click()}
              >
                📁 上传本地
              </button>
              <button
                type="button"
                className="office-btn ghost"
                data-testid="slide-image-replace"
                title="替换图片（上传本地文件或输入图片地址）"
                onClick={() => {
                  if (onRequestImageModal) {
                    onRequestImageModal(single.id);
                    return;
                  }
                  const url = window.prompt("输入新图片地址（http(s) URL 或 data:image/...;base64,...）", single.src || "https://");
                  if (url !== null && url.trim()) onPatchElement(single.id, { src: url.trim() });
                }}
              >
                替换图片
              </button>
            </div>
            <label className="slides-field">
              <span className="slides-field-label">适应方式</span>
              <select className="office-select" value={single.fit} aria-label="图片适应方式" onChange={(event) => onPatchElement(single.id, { fit: event.target.value })}>
                <option value="cover">裁剪填充</option>
                <option value="contain">完整显示</option>
              </select>
            </label>
            <NumberField label="圆角" value={single.radius} min={0} max={200} onChange={(value) => onPatchElement(single.id, { radius: value })} />
            <label className="slides-field compact">
              <span className="slides-field-label">不透明度</span>
              <input
                type="range"
                min={5}
                max={100}
                value={Math.round(single.opacity * 100)}
                aria-label="不透明度"
                onChange={(event) => onPatchElement(single.id, { opacity: Number(event.target.value) / 100 })}
              />
            </label>
            <div className="slides-field">
              <span className="slides-field-label">蒙版</span>
              <div className="slides-btn-row" role="group" aria-label="图片蒙版">
                {(
                  [
                    ["rect", "矩形"],
                    ["rounded", "圆角"],
                    ["circle", "圆形"],
                  ] as Array<[ImageMask, string]>
                ).map(([mask, label]) => (
                  <button
                    key={mask}
                    type="button"
                    className={`office-btn ghost ${(single.mask ?? "rect") === mask ? "active" : ""}`}
                    data-testid={`slide-image-mask-${mask}`}
                    title={`${label}蒙版`}
                    onClick={() => onPatchElement(single.id, { mask })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="slides-field">
              <span className="slides-field-label">裁剪（四边百分比，0–90）</span>
              <div className="slides-field-row">
                {(
                  [
                    ["top", "上"],
                    ["right", "右"],
                    ["bottom", "下"],
                    ["left", "左"],
                  ] as Array<[keyof ImageCrop, string]>
                ).map(([side, label]) => (
                  <NumberField
                    key={side}
                    label={label}
                    testId={`slide-image-crop-${side}`}
                    value={single.crop?.[side] ?? 0}
                    min={0}
                    max={90}
                    onChange={(value) => {
                      const crop: ImageCrop = {
                        top: single.crop?.top ?? 0,
                        right: single.crop?.right ?? 0,
                        bottom: single.crop?.bottom ?? 0,
                        left: single.crop?.left ?? 0,
                        [side]: value,
                      };
                      const empty = !crop.top && !crop.right && !crop.bottom && !crop.left;
                      onPatchElement(single.id, { crop: empty ? null : crop });
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                className="office-btn ghost"
                data-testid="slide-image-crop-reset"
                title="重置裁剪"
                onClick={() => onPatchElement(single.id, { crop: null })}
              >
                重置裁剪
              </button>
            </div>
          </Section>
        )}

        {single?.type === "table" && tableData && (
          <Section title="表格">
            <p className="office-hint" data-testid="slide-table-summary">
              {tableData.rows.length} 行 × {tableColumnCount(tableData.rows)} 列{tableData.header ? "（首行表头）" : ""}
            </p>
            <div className="slides-btn-row" role="group" aria-label="表格行列">
              <button type="button" className="office-btn ghost" data-testid="slide-table-add-row" title="在末尾新增一行" onClick={() => patchTable(insertTableRow(tableData))}>
                ＋ 行
              </button>
              <button type="button" className="office-btn ghost" data-testid="slide-table-remove-row" title="删除最后一行（至少保留 1 行）" onClick={() => patchTable(removeTableRow(tableData, tableData.rows.length - 1))}>
                － 行
              </button>
              <button type="button" className="office-btn ghost" data-testid="slide-table-add-col" title="在末尾新增一列" onClick={() => patchTable(insertTableColumn(tableData))}>
                ＋ 列
              </button>
              <button type="button" className="office-btn ghost" data-testid="slide-table-remove-col" title="删除最后一列（至少保留 1 列）" onClick={() => patchTable(removeTableColumn(tableData, tableColumnCount(tableData.rows) - 1))}>
                － 列
              </button>
            </div>
            <div className="slides-btn-row">
              <button
                type="button"
                className="office-btn ghost"
                data-testid="slide-table-edit"
                title="打开画布内表格编辑器（双击表格也可打开）"
                onClick={() => onEditTable(single.id)}
              >
                ✎ 编辑表格
              </button>
            </div>
            <label className="slides-field">
              <span className="slides-field-label">首行表头</span>
              <input
                type="checkbox"
                data-testid="slide-table-header"
                checked={tableData.header}
                aria-label="首行表头"
                onChange={() => patchTable(toggleTableHeader(tableData))}
              />
            </label>
            <div className="slides-field">
              <span className="slides-field-label">列宽（px 权重）</span>
              <div className="slides-field-row">
                {Array.from({ length: tableColumnCount(tableData.rows) }, (_, columnIndex) => (
                  <NumberField
                    key={columnIndex}
                    label={`列${columnIndex + 1}`}
                    testId={`slide-table-col-width-${columnIndex}`}
                    value={tableData.colWidths?.[columnIndex] ?? 0}
                    min={0}
                    max={2000}
                    onChange={(value) => patchTable(setTableColumnWidth(tableData, columnIndex, value))}
                  />
                ))}
              </div>
            </div>
            <div className="slides-field">
              <span className="slides-field-label">合并单元格</span>
              <p className="office-hint" data-testid="slide-table-merge-summary">
                {tableMergeSummary(tableData)}
              </p>
              <div className="slides-field-row">
                <NumberField
                  label="行"
                  testId="slide-table-merge-r"
                  value={mergeForm.r}
                  min={0}
                  max={Math.max(0, tableData.rows.length - 1)}
                  onChange={(value) => {
                    setMergeError("");
                    setMergeForm((form) => ({ ...form, r: Math.max(0, Math.trunc(value)) }));
                  }}
                />
                <NumberField
                  label="列"
                  testId="slide-table-merge-c"
                  value={mergeForm.c}
                  min={0}
                  max={Math.max(0, tableColumnCount(tableData.rows) - 1)}
                  onChange={(value) => {
                    setMergeError("");
                    setMergeForm((form) => ({ ...form, c: Math.max(0, Math.trunc(value)) }));
                  }}
                />
                <NumberField
                  label="跨行"
                  testId="slide-table-merge-rowspan"
                  value={mergeForm.rowspan}
                  min={1}
                  max={tableData.rows.length}
                  onChange={(value) => {
                    setMergeError("");
                    setMergeForm((form) => ({ ...form, rowspan: Math.max(1, Math.trunc(value)) }));
                  }}
                />
                <NumberField
                  label="跨列"
                  testId="slide-table-merge-colspan"
                  value={mergeForm.colspan}
                  min={1}
                  max={tableColumnCount(tableData.rows)}
                  onChange={(value) => {
                    setMergeError("");
                    setMergeForm((form) => ({ ...form, colspan: Math.max(1, Math.trunc(value)) }));
                  }}
                />
              </div>
              {mergeError ? (
                <p className="office-hint" data-testid="slide-table-merge-error">
                  {mergeError}
                </p>
              ) : null}
              <div className="slides-btn-row">
                <button
                  type="button"
                  className="office-btn ghost"
                  data-testid="slide-table-merge-apply"
                  title="按输入的行/列/跨行/跨列合并单元格"
                  onClick={() => {
                    const rows = tableData.rows.length;
                    const columns = tableColumnCount(tableData.rows);
                    const r = Math.min(Math.max(0, Math.trunc(mergeForm.r)), Math.max(0, rows - 1));
                    const c = Math.min(Math.max(0, Math.trunc(mergeForm.c)), Math.max(0, columns - 1));
                    const rowspan = Math.min(Math.max(1, Math.trunc(mergeForm.rowspan)), rows - r);
                    const colspan = Math.min(Math.max(1, Math.trunc(mergeForm.colspan)), columns - c);
                    if (rowspan === 1 && colspan === 1) {
                      setMergeError("跨行 / 跨列至少有一个大于 1");
                      return;
                    }
                    const next = mergeTableRect(tableData, r, c, rowspan, colspan);
                    const error = tableMergeError(next.merges ?? [], rows, columns);
                    if (error) {
                      setMergeError(error);
                      return;
                    }
                    setMergeError("");
                    patchTable(next);
                  }}
                >
                  合并
                </button>
                <button
                  type="button"
                  className="office-btn ghost"
                  data-testid="slide-table-unmerge-apply"
                  title="取消输入单元格所在的合并区域"
                  onClick={() => {
                    const next = unmergeTableCell(tableData, mergeForm.r, mergeForm.c);
                    if (next === tableData) {
                      setMergeError("该单元格不在合并区域内");
                      return;
                    }
                    setMergeError("");
                    patchTable(next);
                  }}
                >
                  取消合并
                </button>
              </div>
            </div>
            <label className="slides-field">
              <span className="slides-field-label">单元格对齐</span>
              <select
                className="office-select"
                data-testid="slide-table-align"
                value={single.style?.align ?? "left"}
                aria-label="单元格对齐"
                onChange={(event) => onPatchElement(single.id, { style: { ...single.style, align: event.target.value as TextAlign } })}
              >
                <option value="left">左对齐</option>
                <option value="center">居中</option>
                <option value="right">右对齐</option>
              </select>
            </label>
            <ColorField
              label="单元格背景"
              value={single.style?.cellBg}
              onChange={(value) => onPatchElement(single.id, { style: { ...single.style, cellBg: value } })}
            />
            <NumberField label="字号" value={single.style?.fontSize ?? 18} min={8} max={48} onChange={(value) => onPatchElement(single.id, { style: { ...single.style, fontSize: value } })} />
            <ColorField label="表头背景" value={single.style?.headerBg ?? theme.accent} onChange={(value) => onPatchElement(single.id, { style: { ...single.style, headerBg: value } })} />
            <ColorField label="边框颜色" value={single.style?.borderColor ?? theme.accent2} onChange={(value) => onPatchElement(single.id, { style: { ...single.style, borderColor: value } })} />
          </Section>
        )}

        {single?.type === "chart" && (
          <Section title="图表">
            <label className="slides-field">
              <span className="slides-field-label">类型</span>
              <select
                className="office-select"
                data-testid="slide-chart-type"
                value={single.chartType}
                aria-label="图表类型"
                onChange={(event) => onPatchElement(single.id, { chartType: event.target.value })}
              >
                {CHART_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {chartTypeLabel(type)}
                  </option>
                ))}
              </select>
            </label>
            <p className="office-hint" data-testid="slide-chart-summary">
              {chartSummary(single)}
            </p>
            <label className="slides-field">
              <span className="slides-field-label">标题</span>
              <input
                className="office-input slides-input"
                data-testid="slide-chart-title"
                value={single.title ?? ""}
                aria-label="图表标题"
                onChange={(event) => onPatchElement(single.id, { title: event.target.value })}
              />
            </label>
            <label className="slides-field">
              <span className="slides-field-label">X 轴标题</span>
              <input
                className="office-input slides-input"
                data-testid="slide-chart-xaxis-title"
                value={single.xAxisTitle ?? ""}
                aria-label="X 轴标题"
                onChange={(event) => onPatchElement(single.id, { xAxisTitle: event.target.value })}
              />
            </label>
            <label className="slides-field">
              <span className="slides-field-label">Y 轴标题</span>
              <input
                className="office-input slides-input"
                data-testid="slide-chart-yaxis-title"
                value={single.yAxisTitle ?? ""}
                aria-label="Y 轴标题"
                onChange={(event) => onPatchElement(single.id, { yAxisTitle: event.target.value })}
              />
            </label>
            <div className="slides-field-row">
              <label className="slides-field compact">
                <span className="slides-field-label">图例</span>
                <input
                  type="checkbox"
                  data-testid="slide-chart-legend"
                  checked={single.legend ?? single.data.series.length > 1}
                  aria-label="显示图例"
                  onChange={(event) => onPatchElement(single.id, { legend: event.target.checked })}
                />
              </label>
              <label className="slides-field compact">
                <span className="slides-field-label">数值标签</span>
                <input
                  type="checkbox"
                  data-testid="slide-chart-datalabels"
                  checked={single.dataLabels === true}
                  aria-label="显示数值标签"
                  onChange={(event) => onPatchElement(single.id, { dataLabels: event.target.checked })}
                />
              </label>
            </div>
            <label className="slides-field">
              <span className="slides-field-label">调色板（逗号分隔颜色）</span>
              <input
                className="office-input slides-input"
                data-testid="slide-chart-colors"
                value={(single.colors ?? []).join(", ")}
                placeholder={theme.accent + ", " + theme.accent2}
                aria-label="图表调色板"
                onChange={(event) => {
                  const colors = event.target.value
                    .split(",")
                    .map((color) => color.trim())
                    .filter(Boolean);
                  onPatchElement(single.id, { colors: colors.length ? colors : null });
                }}
              />
            </label>
            <div className="slides-field">
              <span className="slides-field-label">数据（每行“标签,系列1,系列2…”；首行可写“# 标签,系列名”）</span>
              <textarea
                className="office-input slides-textarea"
                data-testid="slide-chart-data"
                rows={5}
                aria-label="图表数据"
                value={formatChartCsvText(single)}
                onChange={(event) => {
                  onPatchElement(single.id, {
                    data: parseChartCsvText(event.target.value, single.data.series),
                  });
                }}
              />
              <div className="slides-btn-row" style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="office-btn ghost"
                  data-testid="slide-chart-add-series"
                  disabled={single.data.series.length >= 12}
                  title="为图表新增一个数据系列"
                  onClick={() => {
                    const labels = single.data.labels.length ? single.data.labels : ["Q1", "Q2", "Q3", "Q4"];
                    const nextIdx = single.data.series.length + 1;
                    onPatchElement(single.id, {
                      data: {
                        labels,
                        series: [
                          ...single.data.series,
                          { name: `系列 ${nextIdx}`, values: labels.map((_, i) => (i + 1) * 15) },
                        ],
                      },
                    });
                  }}
                >
                  ＋ 新增系列
                </button>
              </div>
            </div>
          </Section>
        )}

        {single && (
          <Section title="动画">
            <div className="slides-animation" data-testid="slide-animation">
              <label className="slides-field">
                <span className="slides-field-label">动画（进入 / 强调 / 退出）</span>
                <select
                  className="office-select"
                  data-testid="slide-animation-type"
                  aria-label="动画类型"
                  value={animation?.type ?? "none"}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "none") onPatchElement(single.id, { animation: null });
                    else if (animation)
                      // 已有动画时只换类型，保留时长/延迟/顺序（方向由 patchAnimation 自动补/去）。
                      onPatchElement(single.id, { animation: patchAnimation(animation, { type: value as AnimationType }) });
                    else
                      onPatchElement(single.id, {
                        animation: createAnimation(value as AnimationType, {
                          order: nextAnimationOrder(slide.elements, single.id),
                        }),
                      });
                  }}
                >
                  <option value="none">无</option>
                  {animationTypesByGroup().map((group) => (
                    <optgroup key={group.group} label={group.label}>
                      {group.types.map((type) => (
                        <option key={type} value={type}>
                          {ANIMATION_TYPE_LABELS[type]}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              {animation && (
                <>
                  {isDirectionalAnimation(animation.type) && (
                    <label className="slides-field">
                      <span className="slides-field-label">{animationGroupOf(animation.type) === "exit" ? "退出方向" : "进入方向"}</span>
                      <select
                        className="office-select"
                        data-testid="slide-animation-direction"
                        aria-label="动画方向"
                        value={animation.direction ?? (animation.type === "slideIn" ? "left" : animation.type === "flyIn" ? "up" : "right")}
                        onChange={(event) =>
                          onPatchElement(single.id, {
                            animation: patchAnimation(animation, { direction: event.target.value as AnimationDirection }),
                          })
                        }
                      >
                        {ANIMATION_DIRECTIONS.map((direction) => (
                          <option key={direction} value={direction}>
                            {ANIMATION_DIRECTION_LABELS[direction]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="slides-field-row">
                    <NumberField
                      label="时长(ms)"
                      testId="slide-animation-duration"
                      value={animation.durationMs}
                      min={ANIMATION_LIMITS.minDurationMs}
                      max={ANIMATION_LIMITS.maxDurationMs}
                      step={100}
                      onChange={(value) => onPatchElement(single.id, { animation: patchAnimation(animation, { durationMs: value }) })}
                    />
                    <NumberField
                      label="延迟(ms)"
                      testId="slide-animation-delay"
                      value={animation.delayMs}
                      min={ANIMATION_LIMITS.minDelayMs}
                      max={ANIMATION_LIMITS.maxDelayMs}
                      step={100}
                      onChange={(value) => onPatchElement(single.id, { animation: patchAnimation(animation, { delayMs: value }) })}
                    />
                  </div>
                  <NumberField
                    label="播放顺序"
                    testId="slide-animation-order"
                    value={animation.order}
                    min={ANIMATION_LIMITS.minOrder}
                    max={ANIMATION_LIMITS.maxOrder}
                    onChange={(value) => onPatchElement(single.id, { animation: patchAnimation(animation, { order: value }) })}
                  />
                  <p className="office-hint" data-testid="slide-animation-summary">
                    {animationSummary(animation)}
                  </p>
                  {single.type === "group" && (
                    <p className="office-hint">组合动画作用于整个组合，组内子元素不单独播放。</p>
                  )}
                  <button
                    type="button"
                    className="office-btn ghost danger"
                    data-testid="slide-animation-remove"
                    title="移除该元素的入场动画"
                    onClick={() => onPatchElement(single.id, { animation: null })}
                  >
                    移除动画
                  </button>
                </>
              )}
            </div>
          </Section>
        )}

        {/* Batch 10：元素超链接 / 动作（跳转到某页 / 打开网址）与占位符提示。 */}
        {single && <ElementLinkSection element={single} deck={deck} onPatchElement={onPatchElement} />}

        {selection.length > 0 && (
          <div className="slides-inspector-actions">
            <button type="button" className="office-btn ghost" onClick={onDuplicateSelection} title="复制选中元素" aria-label="复制选中元素">复制元素</button>
            <button type="button" className="office-btn ghost danger" onClick={onDeleteSelection} title="删除选中元素" aria-label="删除选中元素">删除</button>
          </div>
        )}
            </fieldset>
          </>
        )}

        <Section title="幻灯片">
          <label className="slides-field">
            <span className="slides-field-label">版式</span>
            <select className="office-select" value={slide.layout} aria-label="幻灯片版式" onChange={(event) => onPatchSlide({ layout: event.target.value })}>
              {LAYOUTS.map((layout) => (
                <option key={layout.id} value={layout.id}>{layout.label}</option>
              ))}
            </select>
          </label>
          <label className="slides-field">
            <span className="slides-field-label">背景类型</span>
            <select
              className="office-select"
              value={slide.background?.type ?? "theme"}
              aria-label="背景类型"
              onChange={(event) => {
                const type = event.target.value;
                if (type === "theme") onPatchSlide({ background: null });
                else if (type === "image") onPatchSlide({ background: { type: "image", value: "" } });
                else onPatchSlide({ background: { type, value: type === "gradient" ? `linear-gradient(135deg, ${theme.background}, ${theme.surface})` : theme.background } });
              }}
            >
              <option value="theme">跟随主题</option>
              <option value="color">纯色</option>
              <option value="gradient">渐变</option>
              <option value="image">图片</option>
            </select>
          </label>
          {slide.background && slide.background.type !== "image" && (
            <ColorField
              label="背景值"
              value={slide.background.value}
              onChange={(value) => onPatchSlide({ background: { type: slide.background?.type ?? "color", value } })}
            />
          )}
          {slide.background?.type === "image" && (
            <>
              <label className="slides-field">
                <span className="slides-field-label">背景图片地址</span>
                <input
                  className="office-input slides-input"
                  value={slide.background.value}
                  aria-label="背景图片地址"
                  onChange={(event) => onPatchSlide({ background: { type: "image", value: event.target.value } })}
                />
              </label>
              <div className="slides-btn-row">
                <input
                  ref={bgUploadRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                  style={{ display: "none" }}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.currentTarget.value = "";
                    if (!file) return;
                    void readSlideImageFileAsDataUrl(file).then((dataUrl) => {
                      onPatchSlide({ background: { type: "image", value: dataUrl } });
                    });
                  }}
                />
                <button type="button" className="office-btn ghost" onClick={() => bgUploadRef.current?.click()}>
                  📁 上传背景图
                </button>
              </div>
            </>
          )}
          <label className="slides-field">
            <span className="slides-field-label">切换效果</span>
            <select className="office-select" value={slide.transition} aria-label="切换效果" onChange={(event) => onPatchSlide({ transition: event.target.value })}>
              {TRANSITIONS.map((transition) => (
                <option key={transition.id} value={transition.id}>{transition.label}</option>
              ))}
            </select>
          </label>
          <label className="slides-field">
            <span className="slides-field-label">演讲者备注</span>
            <textarea
              className="office-input slides-textarea"
              data-testid="slide-notes"
              rows={4}
              placeholder="放映时可见的备注…"
              aria-label="演讲者备注"
              value={slide.notes}
              onChange={(event) => onPatchSlide({ notes: event.target.value })}
            />
          </label>
        </Section>

        {/* Batch 12：deck 级「放映与页码」设置（整稿自动保存；放映 HUD 的临时调整不写库）。 */}
        <Section title="放映与页码">
          <label className="slides-field">
            <span className="slides-field-label">
              <input
                type="checkbox"
                data-testid="slides-number-toggle"
                aria-label="显示幻灯片编号"
                checked={deck.showSlideNumbers === true}
                onChange={(event) => onPatchDeck({ showSlideNumbers: event.target.checked })}
              />{" "}
              显示幻灯片编号
            </span>
            <span className="office-hint">放映 / 打印 / HTML 导出 / 画布右下角</span>
          </label>
          <NumberField
            label="编号起始"
            testId="slides-number-start"
            value={deck.slideNumberStart ?? 1}
            min={1}
            max={999}
            onChange={(value) => onPatchDeck({ slideNumberStart: value })}
          />
          <p className="office-hint" data-testid="slides-number-hint">
            布局「页脚文本」里写 {"{page}"} 会在放映 / 导出时替换成当前页码（编辑器画布保留原文）。
          </p>
          <label className="slides-field">
            <span className="slides-field-label">
              <input
                type="checkbox"
                data-testid="slides-autoplay-enabled"
                aria-label="进入放映默认自动播放"
                checked={deck.autoPlay?.enabledByDefault === true}
                onChange={(event) => onPatchDeck({ autoPlay: { enabledByDefault: event.target.checked } })}
              />{" "}
              进入放映默认自动播放
            </span>
          </label>
          <label className="slides-field">
            <span className="slides-field-label">每页停留</span>
            <select
              className="office-select"
              data-testid="slides-autoplay-interval"
              aria-label="自动放映每页停留秒数"
              value={autoPlayCustom ? "custom" : String(autoPlaySeconds)}
              onChange={(event) => {
                if (event.target.value === "custom") {
                  setAutoPlayCustom(true);
                  return;
                }
                setAutoPlayCustom(false);
                onPatchDeck({ autoPlay: { intervalSec: Number(event.target.value) } });
              }}
            >
              {autoPlayPresets.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds} 秒
                </option>
              ))}
              <option value="custom">自定义（1–120 秒）</option>
            </select>
          </label>
          {autoPlayCustom && (
            <NumberField
              label="自定义秒数"
              testId="slides-autoplay-seconds"
              value={autoPlaySeconds}
              min={1}
              max={120}
              onChange={(value) => onPatchDeck({ autoPlay: { intervalSec: value } })}
            />
          )}
          <label className="slides-field">
            <span className="slides-field-label">
              <input
                type="checkbox"
                data-testid="slides-autoplay-loop"
                aria-label="自动放映循环播放"
                checked={deck.autoPlay?.loop !== false}
                onChange={(event) => onPatchDeck({ autoPlay: { loop: event.target.checked } })}
              />{" "}
              循环播放（关闭 = 仅播一次）
            </span>
          </label>
          <p className="office-hint" data-testid="slides-autoplay-hint">
            这里保存默认值；放映 HUD / A 键的临时调整不写库，退出后恢复默认。
          </p>
        </Section>
      </div>
    </aside>
  );
}

