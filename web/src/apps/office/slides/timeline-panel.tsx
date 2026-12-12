/**
 * 动画时间轴面板（Batch 3；Batch 9 加拖拽重排）。
 *
 * 飞书演示式的「动画时间轴」：按播放顺序（进入 → 强调 → 退出）列出当前页所有
 * 带动画的元素，支持：
 * - 拖拽整行重排（只在同分组内；跨组会破坏播放语义，落点标红且不生效）
 *   或上移 / 下移（同分组内；重排后由 `timeline.ts` 重写 order 并自动保存）；
 * - 行内修改时长 / 延迟；
 * - 批量勾选元素应用同一动画类型；
 * - 清除单个 / 所选 / 全部动画。
 *
 * 所有数据修改都通过 props 回调交给编辑器走本地即时修改 + 800ms 整稿自动保存，
 * 面板本身不直接发请求（revision 语义与其它编辑操作完全一致）。
 */
import { useEffect, useMemo, useState } from "react";
import type { DragEvent } from "react";
import { animationTypesByGroup } from "./animation";
import { timelineRows, timelineSummary, timelineTypeLabel, type TimelineDirection, type TimelineRow } from "./timeline";
import type { AnimationStartMode, AnimationType, Slide } from "./types";

export interface TimelinePanelProps {
  slide: Slide;
  /** 画布当前选中的元素 id（面板初始批量勾选沿用画布选择）。 */
  selection: string[];
  onPatchAnimation: (elementId: string, patch: { durationMs?: number; delayMs?: number; startMode?: AnimationStartMode }) => void;
  onReorder: (elementId: string, direction: TimelineDirection) => void;
  /** Batch 9：拖拽重排（from/to 为时间轴行下标；跨组拖拽由编辑器提示并拒绝）。 */
  onDragReorder: (from: number, to: number) => void;
  onBatchApply: (elementIds: string[], type: AnimationType) => void;
  onClear: (elementIds: string[]) => void;
  onClearAll: () => void;
  onSelectElement: (elementId: string) => void;
  onClose: () => void;
}

/** 拖拽落点（before = 插到该行之前，after = 之后）。 */
interface TimelineDropState {
  sequence: number;
  position: "before" | "after";
  allowed: boolean;
}

export function TimelinePanel({
  slide,
  selection,
  onPatchAnimation,
  onReorder,
  onDragReorder,
  onBatchApply,
  onClear,
  onClearAll,
  onSelectElement,
  onClose,
}: TimelinePanelProps) {
  const rows = useMemo(() => timelineRows(slide), [slide]);
  const summary = useMemo(() => timelineSummary(slide), [slide]);
  const [batchType, setBatchType] = useState<AnimationType>("fade");
  const [checked, setChecked] = useState<string[]>(() => selection.filter((id) => slide.elements.some((element) => element.id === id)));
  /** Batch 9：正在拖拽的时间轴行下标与落点。 */
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropState, setDropState] = useState<TimelineDropState | null>(null);

  // 切换页面时重置批量勾选为当前画布选择（避免把上一页的 id 带到新页）。
  useEffect(() => {
    setChecked(selection.filter((id) => slide.elements.some((element) => element.id === id)));
    // 只在页面切换时重置；画布选择变化不覆盖用户手动勾选。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide.id]);

  const rowOf = (elementId: string) => rows.find((row) => row.elementId === elementId);
  const canMove = (elementId: string, direction: TimelineDirection): boolean => {
    const row = rowOf(elementId);
    if (!row) return false;
    const target = direction === "up" ? row.sequence - 1 : row.sequence + 1;
    const neighbor = rows[target];
    return Boolean(neighbor && neighbor.group === row.group);
  };
  const toggleChecked = (elementId: string): void => {
    setChecked((current) =>
      current.includes(elementId) ? current.filter((id) => id !== elementId) : [...current, elementId],
    );
  };
  const toggleAll = (): void => {
    setChecked((current) => (current.length === slide.elements.length ? [] : slide.elements.map((element) => element.id)));
  };

  // ------------------------------------------------- 拖拽重排（Batch 9）
  const dragRow = dragIndex === null ? undefined : rows[dragIndex];
  /** 跨组不允许：只有同组、且不是自己时才是合法落点。 */
  const dropAllowed = (row: (typeof rows)[number]): boolean =>
    Boolean(dragRow && row.sequence !== dragRow.sequence && row.group === dragRow.group);
  const handleRowDragStart = (event: DragEvent<HTMLDivElement>, row: (typeof rows)[number]): void => {
    setDragIndex(row.sequence);
    setDropState(null);
    try {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(row.sequence));
    } catch {
      // 某些环境禁止写 dataTransfer，不影响本地拖拽状态。
    }
  };
  const handleRowDragOver = (event: DragEvent<HTMLDivElement>, row: (typeof rows)[number]): void => {
    if (dragIndex === null) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const position: "before" | "after" = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    const allowed = dropAllowed(row);
    setDropState({ sequence: row.sequence, position, allowed });
    try {
      event.dataTransfer.dropEffect = allowed ? "move" : "none";
    } catch {
      // ignore
    }
  };
  const handleRowDrop = (event: DragEvent<HTMLDivElement>, row: (typeof rows)[number]): void => {
    event.preventDefault();
    event.stopPropagation();
    const from = dragIndex;
    const position: "before" | "after" =
      dropState?.sequence === row.sequence ? dropState.position : "before";
    const allowed = from !== null && dropState?.allowed !== false && dropAllowed(row);
    setDragIndex(null);
    setDropState(null);
    if (from === null || !allowed || from === row.sequence) return;
    // 最终下标：before = 目标行下标；after = 目标行下标 + 1（越界时由 reorderSlides 钳制）。
    onDragReorder(from, position === "after" ? row.sequence + 1 : row.sequence);
  };

  const groups = animationTypesByGroup();
  const batchApply = (): void => {
    const ids = checked.filter((id) => slide.elements.some((element) => element.id === id));
    if (!ids.length) return;
    onBatchApply(ids, batchType);
  };
  const batchClear = (): void => {
    const ids = checked.filter((id) => slide.elements.some((element) => element.id === id));
    if (!ids.length) return;
    onClear(ids);
  };

  return (
    <aside className="slides-timeline-panel" data-testid="slides-timeline" role="dialog" aria-label="动画时间轴">
      <header className="slides-timeline-head">
        <strong>动画时间轴</strong>
        <span className="office-hint" data-testid="slides-timeline-summary">
          {summary}
        </span>
        <button type="button" className="office-btn ghost icon" data-testid="slides-timeline-close" aria-label="关闭动画时间轴" title="关闭" onClick={onClose}>
          ✕
        </button>
      </header>

      <div className="slides-timeline-hint office-hint">
        按播放顺序排列：进入 → 强调 → 退出；拖动整行或上移/下移只调整同组内顺序（跨组不允许），重排后自动保存。
        每行的「之后 / 同时」控制与上一动画的衔接方式（同时 = 与上一动画同时开始）。
      </div>

      <div className="slides-timeline-rows" data-testid="slides-timeline-rows">
        {rows.length === 0 && (
          <div className="slides-timeline-empty" data-testid="slides-timeline-empty">
            当前页还没有动画。选中元素后可在右侧属性面板添加，或在下方批量应用。
          </div>
        )}
        {rows.map((row) => (
          <div
            className={`slide-timeline-row ${dragIndex === row.sequence ? "dragging" : ""} ${
              dropState?.sequence === row.sequence ? (dropState.allowed ? "drop-target" : "drop-blocked") : ""
            } ${
              dropState?.sequence === row.sequence
                ? dropState.position === "before"
                  ? "drop-before"
                  : "drop-after"
                : ""
            }`}
            data-testid="slide-timeline-row"
            data-element-id={row.elementId}
            data-animation-group={row.group}
            data-order={row.order}
            data-start-mode={row.startMode}
            data-start-ms={row.startMs}
            data-dragging={dragIndex === row.sequence ? "1" : undefined}
            data-drop-position={dropState?.sequence === row.sequence ? dropState.position : undefined}
            data-drop-allowed={dropState?.sequence === row.sequence ? (dropState.allowed ? "1" : "0") : undefined}
            key={row.elementId}
            draggable
            title="拖动整行调整组内播放顺序（跨组不允许）"
            onDragStart={(event) => handleRowDragStart(event, row)}
            onDragOver={(event) => handleRowDragOver(event, row)}
            onDragLeave={() =>
              setDropState((current) => (current?.sequence === row.sequence ? null : current))
            }
            onDrop={(event) => handleRowDrop(event, row)}
            onDragEnd={() => {
              setDragIndex(null);
              setDropState(null);
            }}
          >
            <span className="slide-timeline-index" title={`播放顺序 ${row.position}`}>
              {row.position}
            </span>
            <span className="slide-timeline-main">
              <button
                type="button"
                className="slide-timeline-label"
                data-testid="slide-timeline-label"
                title={`${row.label}（点击选中画布元素）`}
                onClick={() => onSelectElement(row.elementId)}
              >
                {row.label}
              </button>
              <span className="slide-timeline-meta">
                <span className={`office-chip slide-timeline-group ${row.group}`}>{row.groupLabel}</span>
                <span className="office-hint">{row.typeLabel}</span>
                <span className="office-hint" data-testid="slide-timeline-start-ms">
                  {row.startMs}ms 开始
                </span>
              </span>
            </span>
            <label className="slide-timeline-field" title="动画时长（100–5000ms）">
              <span>时长</span>
              <input
                type="number"
                className="office-input slide-timeline-input"
                data-testid="slide-timeline-duration"
                aria-label={`${row.label} 动画时长`}
                min={100}
                max={5000}
                step={100}
                value={row.durationMs}
                onChange={(event) => onPatchAnimation(row.elementId, { durationMs: Number(event.target.value) })}
              />
            </label>
            <label className="slide-timeline-field" title={row.startMode === "with" ? "与上一动画同时开始：上一动画开始后再等这么久" : "延迟（0–10000ms，等上一项结束后再等这么久）"}>
              <span>延迟</span>
              <input
                type="number"
                className="office-input slide-timeline-input"
                data-testid="slide-timeline-delay"
                aria-label={`${row.label} 动画延迟`}
                min={0}
                max={10000}
                step={100}
                value={row.delayMs}
                onChange={(event) => onPatchAnimation(row.elementId, { delayMs: Number(event.target.value) })}
              />
            </label>
            {/*
              Batch 14：逐行切换「之后 / 同时」。分组第一项没有前序动画，固定从分组起点
              开始，因此按钮禁用（避免写出不生效的「同时」）。
            */}
            <button
              type="button"
              className={`office-btn ghost slide-timeline-start-mode ${row.startMode === "with" ? "active" : ""}`}
              data-testid="slide-timeline-start-mode"
              data-start-mode={row.startMode}
              aria-label={`${row.label} 起始方式（${row.startModeLabel}）`}
              aria-pressed={row.startMode === "with"}
              title={
                row.groupPosition === 1
                  ? "本分组的第一项没有前序动画，固定从分组起点开始播放（「之后 / 同时」对首项无效）"
                  : "切换「之后 / 同时」：同时 = 与上一动画同时开始（上一动画开始 + 延迟）"
              }
              disabled={row.groupPosition === 1}
              onClick={() =>
                onPatchAnimation(row.elementId, { startMode: row.startMode === "with" ? "after" : "with" })
              }
            >
              {row.startModeLabel}
            </button>
            <span className="slide-timeline-actions">
              <button
                type="button"
                className="office-btn ghost icon"
                data-testid="slide-timeline-up"
                title="上移（同组内）"
                aria-label={`${row.label} 上移`}
                disabled={!canMove(row.elementId, "up")}
                onClick={() => onReorder(row.elementId, "up")}
              >
                ↑
              </button>
              <button
                type="button"
                className="office-btn ghost icon"
                data-testid="slide-timeline-down"
                title="下移（同组内）"
                aria-label={`${row.label} 下移`}
                disabled={!canMove(row.elementId, "down")}
                onClick={() => onReorder(row.elementId, "down")}
              >
                ↓
              </button>
              <button
                type="button"
                className="office-btn ghost icon"
                data-testid="slide-timeline-clear"
                title="清除该元素动画"
                aria-label={`清除 ${row.label} 的动画`}
                onClick={() => onClear([row.elementId])}
              >
                ✕
              </button>
            </span>
          </div>
        ))}
      </div>

      <section className="slides-timeline-batch" data-testid="slide-timeline-batch" aria-label="批量应用动画">
        <header className="slides-timeline-batch-head">
          <strong>批量应用</strong>
          <button type="button" className="office-btn ghost" data-testid="slide-timeline-batch-all" title="全选 / 取消全选" onClick={toggleAll}>
            {checked.length === slide.elements.length && slide.elements.length > 0 ? "取消全选" : "全选"}
          </button>
          <span className="office-hint">已选 {checked.length} / {slide.elements.length} 个元素</span>
        </header>
        <div className="slides-timeline-candidates">
          {slide.elements.map((element) => (
            <label key={element.id} className="slide-timeline-candidate" title="勾选后批量应用动画">
              <input
                type="checkbox"
                data-testid="slide-timeline-candidate"
                data-element-id={element.id}
                checked={checked.includes(element.id)}
                onChange={() => toggleChecked(element.id)}
              />
              <span>{element.type === "text" ? "文本" : element.type === "group" ? "组合" : element.type}</span>
              <span className="office-hint">{element.id.slice(-6)}</span>
            </label>
          ))}
        </div>
        <div className="slides-timeline-batch-actions">
          <select
            className="office-select"
            data-testid="slide-timeline-batch-type"
            aria-label="批量应用的动画类型"
            value={batchType}
            onChange={(event) => setBatchType(event.target.value as AnimationType)}
          >
            {groups.map((group) => (
              <optgroup key={group.group} label={group.label}>
                {group.types.map((type) => (
                  <option key={type} value={type}>
                    {group.label} · {timelineTypeLabel(type)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <button type="button" className="office-btn primary" data-testid="slide-timeline-batch-apply" disabled={!checked.length} onClick={batchApply}>
            应用动画
          </button>
          <button type="button" className="office-btn" data-testid="slide-timeline-batch-clear" disabled={!checked.length} onClick={batchClear}>
            清除动画
          </button>
        </div>
      </section>

      <footer className="slides-timeline-foot">
        <button type="button" className="office-btn ghost danger" data-testid="slide-timeline-clear-all" onClick={onClearAll} disabled={!rows.length}>
          清除本页全部动画
        </button>
      </footer>
    </aside>
  );
}
