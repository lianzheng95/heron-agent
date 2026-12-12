/**
 * 形状选择器（Batch 2）：按「基础 / 星形与装饰 / 箭头 / 流程图」分组展示 32 种形状，
 * 点击插入到当前页。缩略图由 `shapes.ts` 的 `shapeRenderSpec` 纯函数渲染，与画布
 * 使用同一套几何，因此选择器里看到的形状就是插入后的形状。
 */
import type { CSSProperties, ReactNode } from "react";
import { SHAPE_GROUPS, shapeRenderSpec } from "./shapes";
import type { ShapeKind } from "./types";

/** 形状缩略图（32×32；clip-path / SVG 与画布同源）。 */
export function ShapePreview({ kind, size = 30 }: { kind: ShapeKind; size?: number }): ReactNode {
  const spec = shapeRenderSpec(kind, 8);
  const box: CSSProperties = { width: size, height: size, boxSizing: "border-box" };
  if (spec.line) {
    return <span style={{ ...box, display: "block", background: "#2f7cf6", height: 3, marginTop: size / 2 - 1.5, borderRadius: 2 }} />;
  }
  if (spec.paths) {
    return (
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" width={size} height={size} aria-hidden>
        {spec.paths.map((path, index) => (
          <path key={index} d={path.d} fillRule={path.fillRule} fill="#2f7cf6" />
        ))}
      </svg>
    );
  }
  const style: CSSProperties = {
    ...box,
    display: "block",
    background: "#2f7cf6",
    ...(spec.clipPath ? { clipPath: spec.clipPath } : {}),
    ...(spec.borderRadius ? { borderRadius: spec.borderRadius } : {}),
  };
  return <span style={style} />;
}

export interface ShapePickerProps {
  onPick: (kind: ShapeKind) => void;
  onClose: () => void;
}

/** 分组网格形状选择器（`data-testid="slides-shape-picker"`）。 */
export function ShapePicker({ onPick, onClose }: ShapePickerProps) {
  return (
    <div className="slides-shape-picker" data-testid="slides-shape-picker" role="dialog" aria-label="形状选择器">
      <header className="slides-shape-picker-head">
        <strong>插入形状</strong>
        <span className="office-hint">共 {SHAPE_GROUPS.reduce((sum, group) => sum + group.shapes.length, 0)} 种</span>
        <button type="button" className="office-btn ghost icon" title="关闭形状选择器" aria-label="关闭形状选择器" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="slides-shape-picker-body">
        {SHAPE_GROUPS.map((group) => (
          <section key={group.id} className="slides-shape-group" data-shape-group={group.id}>
            <h4>{group.label}</h4>
            <div className="slides-shape-grid" role="group" aria-label={group.label}>
              {group.shapes.map((shape) => (
                <button
                  key={shape.id}
                  type="button"
                  className="slides-shape-item"
                  data-shape-id={shape.id}
                  data-testid={`slides-shape-${shape.id}`}
                  title={shape.label}
                  aria-label={shape.label}
                  onClick={() => onPick(shape.id)}
                >
                  <span className="slides-shape-preview">
                    <ShapePreview kind={shape.id} />
                  </span>
                  <span className="slides-shape-name">{shape.label}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
