/**
 * 母版 / 布局编辑面板（Round 6；Batch 15 自定义版式）。
 *
 * 编辑当前幻灯片所用版式的默认样式：背景（纯色/渐变/图片）、标题字号/颜色/加粗/对齐、
 * 正文字号/颜色/对齐/行高、强调色。修改即时写入本地 deck（编辑器 800ms 自动保存）。
 * 「应用到本页 / 同版式页 / 全部」把布局样式物化到页面元素上（元素级显式属性优先）。
 *
 * Batch 15：
 * - 目标版式下拉 = 8 个内置版式 + `deck.customLayouts` 里的自定义版式；
 * - 「自定义版式」区列出名称 / 基于版式 / 使用页数，可**从当前版式复制**新建、可删除
 *   （使用中的删除需要二次确认；服务端会把这些页面回退到 base 版式）；
 * - 自定义版式的背景 / 强调色跟随 base 版式（面板里禁用并提示），其余样式可独立编辑。
 */
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  BUILTIN_LAYOUT_LABELS,
  customLayoutNameError,
  customLayoutUsage,
  isCustomLayoutId,
  layoutBase,
  layoutOptions,
  resolveLayoutStyle,
} from "./custom-layouts";
import {
  LAYOUT_APPLY_SCOPES,
  hasLayoutStyle,
  layoutStyleSummary,
  type LayoutApplyScope,
} from "./layout-editor";
import { PLACEHOLDER_ROLE_LABELS, layoutFooterPlaceholder, layoutPlaceholders } from "./placeholder";
import type { DeckContent, PlaceholderRole, Slide, SlideLayoutId, SlideLayoutStyle } from "./types";

export interface LayoutEditorProps {
  deck: DeckContent;
  activeSlide: Slide;
  /** 局部更新某个版式的布局样式（字段 null 清除）；由编辑器写到本地 deck 并自动保存。 */
  onPatchLayout: (layoutId: SlideLayoutId, patch: Record<string, unknown>) => void;
  /** 把布局样式物化到页面（本页 / 同版式页 / 全部）。 */
  onApplyScope: (layoutId: SlideLayoutId, scope: LayoutApplyScope) => void;
  /** 重置内置版式的全部布局样式。 */
  onResetLayout: (layoutId: SlideLayoutId) => void;
  /** Batch 15：从 base（内置版式）克隆一个新自定义版式（名称来自输入框）。 */
  onCreateCustomLayout: (baseLayout: SlideLayoutId, name: string) => void;
  /** Batch 15：删除自定义版式（使用中的页面由服务端回退到 base 版式）。 */
  onDeleteCustomLayout: (layoutId: SlideLayoutId) => void;
  /** Batch 15：重命名自定义版式（key / base 不变，页面不受影响）。 */
  onRenameCustomLayout: (layoutId: SlideLayoutId, name: string) => void;
  onClose: () => void;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="slides-field compact">
      <span className="slides-field-label">{label}</span>
      {children}
    </label>
  );
}

function ColorInput({
  label,
  value,
  testId,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string | undefined;
  testId: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Field label={label}>
      <span className="slides-color-row">
        <input
          type="color"
          aria-label={`${label}颜色选择器`}
          value={/^#[0-9a-f]{6}$/i.test(value ?? "") ? (value as string) : "#2f7cf6"}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
        <input
          className="office-input slides-input"
          data-testid={testId}
          aria-label={label}
          placeholder="#2f7cf6 或 rgba(...)"
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
      </span>
    </Field>
  );
}

function NumberInput({
  label,
  value,
  testId,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number | undefined;
  testId: string;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number | null) => void;
}) {
  return (
    <Field label={label}>
      <input
        type="number"
        className="office-input slides-input"
        data-testid={testId}
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value ?? ""}
        placeholder="继承"
        onChange={(event) => {
          const raw = event.target.value;
          if (!raw.trim()) {
            onChange(null);
            return;
          }
          const parsed = Number(raw);
          if (Number.isFinite(parsed)) onChange(parsed);
        }}
      />
    </Field>
  );
}

/** Batch 10/11：单个占位符（title/body/footer）的位置尺寸编辑。 */
function PlaceholderBoxEditor({
  role,
  deck,
  layoutId,
  onPatchLayout,
}: {
  role: PlaceholderRole;
  deck: DeckContent;
  layoutId: SlideLayoutId;
  onPatchLayout: (layoutId: SlideLayoutId, patch: Record<string, unknown>) => void;
}) {
  const plan = layoutPlaceholders(deck, layoutId);
  // Batch 11：footer 未配置时显示内置默认页脚框（启用开关后写入 placeholders.footer）。
  const box = role === "footer" ? layoutFooterPlaceholder(deck, layoutId) : plan[role];
  const enabled = Boolean(resolveLayoutStyle(deck, layoutId)?.placeholders?.[role]);
  const setBox = (fields: Record<string, number>): void => {
    onPatchLayout(layoutId, { placeholders: { [role]: { ...box, ...fields } } });
  };
  return (
    <div className="slides-layout-placeholder" data-testid={`slides-layout-placeholder-${role}-box`}>
      <label className="slides-field compact">
        <span className="slides-field-label">
          <input
            type="checkbox"
            data-testid={`slides-layout-placeholder-${role}`}
            aria-label={`启用${PLACEHOLDER_ROLE_LABELS[role]}位置`}
            checked={enabled}
            onChange={(event) => {
              if (event.target.checked) setBox({});
              else onPatchLayout(layoutId, { placeholders: { [role]: null } });
            }}
          />{" "}
          {PLACEHOLDER_ROLE_LABELS[role]}
        </span>
        <span className="office-hint">关闭 = 内置默认位置</span>
      </label>
      {enabled && (
        <div className="slides-field-row">
          {(
            [
              ["x", "X", 0, 960],
              ["y", "Y", 0, 540],
              ["w", "宽", 16, 1920],
              ["h", "高", 16, 1080],
            ] as const
          ).map(([key, label, min, max]) => (
            <NumberInput
              key={key}
              label={label}
              testId={`slides-layout-placeholder-${role}-${key}`}
              value={box[key]}
              min={min}
              max={max}
              onChange={(value) => setBox({ [key]: value ?? box[key] })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Batch 15：自定义版式列表 + 「从当前版式复制」新建。
 * 删除使用中的版式需要二次确认（第一下变成「确认删除 / 取消」）。
 */
function CustomLayoutSection({
  deck,
  activeLayoutId,
  onCreateCustomLayout,
  onDeleteCustomLayout,
  onRenameCustomLayout,
}: {
  deck: DeckContent;
  activeLayoutId: SlideLayoutId;
  onCreateCustomLayout: (baseLayout: SlideLayoutId, name: string) => void;
  onDeleteCustomLayout: (layoutId: SlideLayoutId) => void;
  onRenameCustomLayout: (layoutId: SlideLayoutId, name: string) => void;
}) {
  const [name, setName] = useState("");
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const usage = useMemo(() => customLayoutUsage(deck), [deck]);
  const error = name.trim() ? customLayoutNameError(deck, name) : undefined;
  const baseLayout = isCustomLayoutId(activeLayoutId)
    ? deck.customLayouts?.[activeLayoutId]?.base ?? "title_content"
    : activeLayoutId;
  const canCreate = Boolean(name.trim()) && !error;
  return (
    <section className="slides-layout-section" data-testid="slides-custom-layouts">
      <h4>自定义版式</h4>
      <p className="office-hint">
        从内置版式克隆样式与占位符生成新版式（最多 20 个）；删除时使用它的页面会回退到基础版式。
      </p>
      {usage.length ? (
        <ul className="slides-custom-layout-list" data-testid="slides-custom-layout-list">
          {usage.map((item) => {
            const confirming = confirmKey === item.key;
            return (
              <li
                key={item.key}
                className={`slides-custom-layout-row ${confirming ? "confirming" : ""}`}
                data-testid={`slides-custom-layout-${item.key.slice("custom:".length)}`}
                data-layout-key={item.key}
                data-base={item.base}
                data-slide-count={item.slideCount}
              >
                <span className="slides-custom-layout-name">{item.name}</span>
                <span className="office-hint">
                  基于「{item.baseLabel}」 · 使用 {item.slideCount} 页
                </span>
                {confirming ? (
                  <span className="slides-custom-layout-confirm">
                    <span className="office-hint">
                      {item.slideCount ? `这 ${item.slideCount} 页将回退到「${item.baseLabel}」，确认删除？` : "确认删除该版式？"}
                    </span>
                    <button
                      type="button"
                      className="office-btn ghost danger"
                      data-testid="slides-custom-layout-delete-confirm"
                      onClick={() => {
                        setConfirmKey(null);
                        onDeleteCustomLayout(item.key);
                      }}
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      className="office-btn ghost"
                      data-testid="slides-custom-layout-delete-cancel"
                      onClick={() => setConfirmKey(null)}
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      className="office-btn ghost"
                      data-testid={`slides-custom-layout-rename-${item.key.slice("custom:".length)}`}
                      data-layout-key={item.key}
                      title={`重命名自定义版式「${item.name}」（key / 基础版式不变，页面不受影响）`}
                      onClick={() => {
                        const next = window.prompt("自定义版式名称（1–40 字）", item.name);
                        if (next === null) return;
                        const trimmed = next.trim();
                        if (!trimmed || trimmed === item.name) return;
                        onRenameCustomLayout(item.key, trimmed);
                      }}
                    >
                      改名
                    </button>
                    <button
                      type="button"
                      className="office-btn ghost danger"
                      data-testid={`slides-custom-layout-delete-${item.key.slice("custom:".length)}`}
                      data-layout-key={item.key}
                      title={`删除自定义版式「${item.name}」${item.slideCount ? `（使用中的 ${item.slideCount} 页会回退到「${item.baseLabel}」）` : ""}`}
                      onClick={() => setConfirmKey(item.key)}
                    >
                      删除
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="office-hint" data-testid="slides-custom-layout-empty">
          还没有自定义版式：在下面输入名称并「从当前版式复制」即可创建。
        </p>
      )}
      <div className="slides-custom-layout-create">
        <input
          className="office-input slides-input"
          data-testid="slides-custom-layout-name"
          aria-label="新自定义版式名称"
          placeholder="例如：封面（深色）"
          maxLength={40}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && canCreate) {
              onCreateCustomLayout(activeLayoutId, name.trim());
              setName("");
            }
          }}
        />
        <button
          type="button"
          className="office-btn ghost"
          data-testid="slides-custom-layout-create"
          title={`从当前版式「${BUILTIN_LAYOUT_LABELS[baseLayout]}」复制样式与占位符，生成一个可独立编辑的自定义版式`}
          disabled={!canCreate}
          onClick={() => {
            onCreateCustomLayout(activeLayoutId, name.trim());
            setName("");
          }}
        >
          从当前版式复制
        </button>
      </div>
      {error ? (
        <p className="office-hint slides-custom-layout-error" data-testid="slides-custom-layout-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function LayoutEditor({
  deck,
  activeSlide,
  onPatchLayout,
  onApplyScope,
  onResetLayout,
  onCreateCustomLayout,
  onDeleteCustomLayout,
  onRenameCustomLayout,
  onClose,
}: LayoutEditorProps) {
  const [layoutId, setLayoutId] = useState<SlideLayoutId>(activeSlide.layout);
  const style: SlideLayoutStyle = resolveLayoutStyle(deck, layoutId) ?? {};
  const background = style.background;
  const backgroundType = background?.type ?? "theme";
  const patch = (fields: Record<string, unknown>): void => onPatchLayout(layoutId, fields);
  const setTitle = (fields: Record<string, unknown>): void => patch({ titleStyle: fields });
  const setBody = (fields: Record<string, unknown>): void => patch({ bodyStyle: fields });
  const custom = isCustomLayoutId(layoutId);
  const customDefinition = custom ? deck.customLayouts?.[layoutId] : undefined;
  const baseLayout = layoutBase(deck, layoutId);
  const options = layoutOptions(deck);
  const labelOf = (id: SlideLayoutId): string => options.find((option) => option.id === id)?.label ?? id;
  const backgroundPatchDisabledHint = custom
    ? "自定义版式的背景跟随基础版式；如需修改请在上面把目标版式切换为基础版式后编辑。"
    : "";

  return (
    <div className="slides-layout-overlay" role="presentation" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <section
        className="slides-layout-editor"
        data-testid="slides-layout-editor"
        role="dialog"
        aria-modal="true"
        aria-label="母版布局编辑"
        data-custom-layout={custom ? "1" : "0"}
      >
        <header className="slides-layout-head">
          <strong>母版布局</strong>
          <span className="office-hint">
            {labelOf(layoutId)}
            {custom ? `（自定义 · 基于「${BUILTIN_LAYOUT_LABELS[customDefinition?.base ?? baseLayout]}」）` : ""} ·{" "}
            {hasLayoutStyle(style) ? "已自定义" : "跟随主题"}
          </span>
          <button type="button" className="office-btn ghost icon" title="关闭布局编辑" aria-label="关闭布局编辑" data-testid="slides-layout-close" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="slides-layout-body">
          <section className="slides-layout-section">
            <h4>目标版式</h4>
            <Field label="版式">
              <select
                className="office-select"
                data-testid="slides-layout-target"
                aria-label="目标版式"
                value={layoutId}
                onChange={(event) => setLayoutId(event.target.value as SlideLayoutId)}
              >
                <optgroup label="内置版式">
                  {options
                    .filter((option) => !option.custom)
                    .map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                </optgroup>
                {options.some((option) => option.custom) && (
                  <optgroup label="自定义版式">
                    {options
                      .filter((option) => option.custom)
                      .map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                  </optgroup>
                )}
              </select>
            </Field>
            <p className="office-hint">
              该版式的页面默认继承这里的样式；页面 / 元素自己的设置优先。
              {custom ? " 自定义版式的背景与强调色跟随基础版式。" : ""}
            </p>
          </section>

          <CustomLayoutSection
            deck={deck}
            activeLayoutId={layoutId}
            onCreateCustomLayout={onCreateCustomLayout}
            onDeleteCustomLayout={onDeleteCustomLayout}
            onRenameCustomLayout={onRenameCustomLayout}
          />

          <section className="slides-layout-section">
            <h4>背景</h4>
            {backgroundPatchDisabledHint ? <p className="office-hint">{backgroundPatchDisabledHint}</p> : null}
            <Field label="背景类型">
              <select
                className="office-select"
                data-testid="slides-layout-background-type"
                aria-label="布局背景类型"
                value={backgroundType}
                disabled={custom}
                onChange={(event) => {
                  const type = event.target.value;
                  if (type === "theme") patch({ background: null });
                  else if (type === "color") patch({ background: { type: "color", value: deck.theme.background } });
                  else if (type === "gradient") {
                    patch({ background: { type: "gradient", value: `linear-gradient(135deg, ${deck.theme.background}, ${deck.theme.surface})` } });
                  } else patch({ background: { type: "image", value: "https://picsum.photos/1600/900" } });
                }}
              >
                <option value="theme">跟随主题</option>
                <option value="color">纯色</option>
                <option value="gradient">渐变</option>
                <option value="image">图片</option>
              </select>
            </Field>
            {(backgroundType === "color" || backgroundType === "gradient") && (
              <ColorInput
                label="背景值"
                testId="slides-layout-background-value"
                value={background?.value}
                disabled={custom}
                onChange={(value) => patch({ background: { type: backgroundType, value } })}
              />
            )}
            {backgroundType === "image" && (
              <Field label="背景图片地址">
                <input
                  className="office-input slides-input"
                  data-testid="slides-layout-background-image"
                  aria-label="布局背景图片地址"
                  placeholder="https://…"
                  value={background?.value ?? ""}
                  disabled={custom}
                  onChange={(event) => patch({ background: { type: "image", value: event.target.value } })}
                />
              </Field>
            )}
          </section>

          <section className="slides-layout-section">
            <h4>标题样式</h4>
            <div className="slides-field-row">
              <NumberInput label="字号" testId="slides-layout-title-size" min={6} max={200} value={style.titleStyle?.fontSize} onChange={(value) => setTitle({ fontSize: value })} />
              <Field label="加粗">
                <input
                  type="checkbox"
                  data-testid="slides-layout-title-bold"
                  aria-label="标题加粗"
                  checked={Boolean(style.titleStyle?.bold)}
                  onChange={(event) => setTitle({ bold: event.target.checked })}
                />
              </Field>
            </div>
            <ColorInput label="标题颜色" testId="slides-layout-title-color" value={style.titleStyle?.color} onChange={(value) => setTitle({ color: value })} />
            <Field label="对齐">
              <select
                className="office-select"
                data-testid="slides-layout-title-align"
                aria-label="标题对齐"
                value={style.titleStyle?.align ?? ""}
                onChange={(event) => setTitle({ align: event.target.value || null })}
              >
                <option value="">继承</option>
                <option value="left">左对齐</option>
                <option value="center">居中</option>
                <option value="right">右对齐</option>
              </select>
            </Field>
          </section>

          <section className="slides-layout-section">
            <h4>正文样式</h4>
            <div className="slides-field-row">
              <NumberInput label="字号" testId="slides-layout-body-size" min={6} max={200} value={style.bodyStyle?.fontSize} onChange={(value) => setBody({ fontSize: value })} />
              <NumberInput label="行高" testId="slides-layout-body-lineheight" min={0.6} max={4} step={0.05} value={style.bodyStyle?.lineHeight} onChange={(value) => setBody({ lineHeight: value })} />
            </div>
            <ColorInput label="正文颜色" testId="slides-layout-body-color" value={style.bodyStyle?.color} onChange={(value) => setBody({ color: value })} />
            <Field label="对齐">
              <select
                className="office-select"
                data-testid="slides-layout-body-align"
                aria-label="正文对齐"
                value={style.bodyStyle?.align ?? ""}
                onChange={(event) => setBody({ align: event.target.value || null })}
              >
                <option value="">继承</option>
                <option value="left">左对齐</option>
                <option value="center">居中</option>
                <option value="right">右对齐</option>
              </select>
            </Field>
          </section>

          <section className="slides-layout-section" data-testid="slides-layout-placeholders">
            <h4>占位符位置与尺寸</h4>
            <p className="office-hint">坐标以 960×540 设计画布 px 存储；新建页 / 切换该版式时按当前画布等比缩放。</p>
            <PlaceholderBoxEditor role="title" deck={deck} layoutId={layoutId} onPatchLayout={onPatchLayout} />
            <PlaceholderBoxEditor role="body" deck={deck} layoutId={layoutId} onPatchLayout={onPatchLayout} />
            <PlaceholderBoxEditor role="footer" deck={deck} layoutId={layoutId} onPatchLayout={onPatchLayout} />
          </section>

          {/* Batch 11：母版页脚文本（新建页自动创建 footer 占位符元素）。 */}
          <section className="slides-layout-section" data-testid="slides-layout-footer">
            <h4>页脚文本</h4>
            <Field label="页脚文本">
              <input
                className="office-input slides-input"
                data-testid="slides-layout-footer-text"
                aria-label="母版页脚文本"
                placeholder="例如：Heron 演示 · 2026"
                maxLength={200}
                value={style.footerText ?? ""}
                onChange={(event) => patch({ footerText: event.target.value || null })}
              />
            </Field>
            <p className="office-hint">
              配置后新建该版式的页面会自动创建一个页脚占位符文本元素（位置取上面的「页脚占位符」，未开启时用内置默认页脚框）；
              已有页面不会被自动改写，删除页脚元素后新建页会重新带上。
              {" "}在页脚文本里写 <code>{"{page}"}</code> 会在放映 / 打印 / 导出时替换成当前页码（与「显示幻灯片编号」开关相互独立）。
            </p>
          </section>

          <section className="slides-layout-section">
            <h4>强调色</h4>
            <ColorInput
              label="强调色"
              testId="slides-layout-accent"
              value={style.accentColor}
              disabled={custom}
              onChange={(value) => patch({ accentColor: value })}
            />
            {custom ? <p className="office-hint">自定义版式的强调色跟随基础版式。</p> : null}
          </section>

          <section className="slides-layout-section">
            <h4>应用范围</h4>
            <div className="slides-btn-row">
              {LAYOUT_APPLY_SCOPES.map((scope) => (
                <button
                  key={scope.id}
                  type="button"
                  className="office-btn ghost"
                  data-testid={`slides-layout-apply-${scope.id}`}
                  title={scope.hint}
                  onClick={() => onApplyScope(layoutId, scope.id)}
                >
                  {scope.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="office-btn ghost danger"
              data-testid="slides-layout-reset"
              title={custom ? "自定义版式不支持重置：请直接编辑样式或删除后重建" : "清除该版式的布局默认样式"}
              disabled={custom}
              onClick={() => onResetLayout(layoutId)}
            >
              重置该版式
            </button>
            <p className="office-hint" data-testid="slides-layout-summary">
              当前：{layoutStyleSummary(style)}
            </p>
          </section>
        </div>
      </section>
    </div>
  );
}
