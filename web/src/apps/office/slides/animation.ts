/**
 * 元素动画——纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * 语义与服务端 `server/apps/slides/model.ts` 一致：
 * - Round 6 起动画分三组：进入（enter）/ 强调（emphasis）/ 退出（exit）；
 * - 一页内先播完进入，再播强调，最后播退出；同组内按 `order` 升序，
 *   `start = 上一项结束 + delayMs`，`end = start + durationMs`；
 * - **Batch 14 起支持 `startMode`（「之后 / 同时」）**：默认 `after` 保持旧语义；
 *   `with` 表示与上一动画同时开始，`start = 上一项开始 + delayMs`（可重叠播放）。
 *   每个分组的第一项没有前序动画，固定从分组起点开始，「同时」不跨越分组屏障；
 * - 只有**顶层元素**的 `animation` 生效；组合整体动画，组内子元素不单独动画。
 *
 * 编辑器属性面板、放映模式、HTML 导出的时间轴都复用这里的规则，避免三处语义漂移。
 */
import type {
  AnimationDirection,
  AnimationGroup,
  AnimationStartMode,
  AnimationType,
  DeckSize,
  ElementAnimation,
  Slide,
  SlideElement,
} from "./types";

/** 进入动画（Round 4 的四种）。 */
export const ENTRANCE_ANIMATION_TYPES: readonly AnimationType[] = ["fade", "slideIn", "zoomIn", "flyIn"];
/** 强调动画（Round 6）。 */
export const EMPHASIS_ANIMATION_TYPES: readonly AnimationType[] = ["pulse", "grow", "turn", "color"];
/** 退出动画（Round 6）。 */
export const EXIT_ANIMATION_TYPES: readonly AnimationType[] = ["exitFade", "exitSlide", "exitZoom"];
/** 全部动画类型：进入 → 强调 → 退出（顺序即属性面板/播放入口顺序）。 */
export const ANIMATION_TYPES: readonly AnimationType[] = [
  ...ENTRANCE_ANIMATION_TYPES,
  ...EMPHASIS_ANIMATION_TYPES,
  ...EXIT_ANIMATION_TYPES,
];
export const ANIMATION_DIRECTIONS: readonly AnimationDirection[] = ["left", "right", "up", "down"];

export const ANIMATION_GROUPS: readonly AnimationGroup[] = ["enter", "emphasis", "exit"];

export const ANIMATION_GROUP_LABELS: Record<AnimationGroup, string> = {
  enter: "进入",
  emphasis: "强调",
  exit: "退出",
};

/** 分组播放顺序：进入（0）→ 强调（1）→ 退出（2）。 */
export const ANIMATION_GROUP_RANK: Record<AnimationGroup, number> = { enter: 0, emphasis: 1, exit: 2 };

export const ANIMATION_TYPE_LABELS: Record<AnimationType, string> = {
  fade: "淡入",
  slideIn: "滑入",
  zoomIn: "缩放进入",
  flyIn: "飞入",
  pulse: "脉冲",
  grow: "放大",
  turn: "旋转",
  color: "变色",
  exitFade: "淡出",
  exitSlide: "滑出",
  exitZoom: "缩放退出",
};

export const ANIMATION_DIRECTION_LABELS: Record<AnimationDirection, string> = {
  left: "从左",
  right: "从右",
  up: "从上",
  down: "从下",
};

export const ANIMATION_DEFAULT_START_MODE: AnimationStartMode = "after";

/** 动画起始方式（Batch 14）：之后 / 同时。 */
export const ANIMATION_START_MODES: readonly AnimationStartMode[] = ["after", "with"];

export const ANIMATION_START_MODE_LABELS: Record<AnimationStartMode, string> = {
  after: "之后",
  with: "同时",
};

/** 把任意输入收敛成合法起始方式（旧数据 / 垃圾值回退 after）。 */
export function normalizeAnimationStartMode(value: unknown): AnimationStartMode {
  return value === "with" ? "with" : "after";
}

export function animationStartModeOf(animation: Pick<ElementAnimation, "startMode"> | undefined | null): AnimationStartMode {
  return animation?.startMode === "with" ? "with" : "after";
}

export const ANIMATION_DEFAULTS = { durationMs: 600, delayMs: 0, order: 0 } as const;
export const ANIMATION_LIMITS = {
  minDurationMs: 100,
  maxDurationMs: 5_000,
  minDelayMs: 0,
  maxDelayMs: 10_000,
  minOrder: 0,
  maxOrder: 200,
} as const;

/** 带方向语义的动画类型（进入的滑入/飞入、退出的滑出）。 */
export const DIRECTIONAL_ANIMATION_TYPES: readonly AnimationType[] = ["slideIn", "flyIn", "exitSlide"];

/** 滑入 / 飞入 / 滑出未指定方向时的默认方向（与服务端一致）。 */
export const DEFAULT_ANIMATION_DIRECTIONS: Readonly<
  Record<"slideIn" | "flyIn" | "exitSlide", AnimationDirection>
> = {
  slideIn: "left",
  flyIn: "up",
  exitSlide: "right",
};

const ENTRANCE_SET: readonly string[] = ENTRANCE_ANIMATION_TYPES;
const EMPHASIS_SET: readonly string[] = EMPHASIS_ANIMATION_TYPES;

export function animationGroupOf(type: AnimationType): AnimationGroup {
  if (ENTRANCE_SET.includes(type)) return "enter";
  if (EMPHASIS_SET.includes(type)) return "emphasis";
  return "exit";
}

export function isEnterAnimation(type: AnimationType): boolean {
  return animationGroupOf(type) === "enter";
}

export function isEmphasisAnimation(type: AnimationType): boolean {
  return animationGroupOf(type) === "emphasis";
}

export function isExitAnimation(type: AnimationType): boolean {
  return animationGroupOf(type) === "exit";
}

export function isDirectionalAnimation(type: AnimationType): boolean {
  return DIRECTIONAL_ANIMATION_TYPES.includes(type);
}

/** 属性面板的分组选项（进入 / 强调 / 退出）。 */
export function animationTypesByGroup(): Array<{ group: AnimationGroup; label: string; types: AnimationType[] }> {
  return ANIMATION_GROUPS.map((group) => ({
    group,
    label: ANIMATION_GROUP_LABELS[group],
    types: ANIMATION_TYPES.filter((type) => animationGroupOf(type) === group),
  }));
}

export function isAnimated(element: SlideElement): element is SlideElement & { animation: ElementAnimation } {
  return Boolean(element.animation);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** 方向只对滑入 / 飞入 / 滑出有意义；其余类型返回 undefined。 */
export function defaultDirectionFor(type: AnimationType): AnimationDirection | undefined {
  return isDirectionalAnimation(type)
    ? DEFAULT_ANIMATION_DIRECTIONS[type as keyof typeof DEFAULT_ANIMATION_DIRECTIONS]
    : undefined;
}

/** 克隆一份动画并把时长/延迟/顺序钳制到模型允许范围内（保留「同时」标记）。 */
export function clampAnimation(animation: ElementAnimation): ElementAnimation {
  const next: ElementAnimation = {
    type: ANIMATION_TYPES.includes(animation.type) ? animation.type : "fade",
    durationMs: clamp(animation.durationMs, ANIMATION_LIMITS.minDurationMs, ANIMATION_LIMITS.maxDurationMs),
    delayMs: clamp(animation.delayMs, ANIMATION_LIMITS.minDelayMs, ANIMATION_LIMITS.maxDelayMs),
    order: clamp(animation.order, ANIMATION_LIMITS.minOrder, ANIMATION_LIMITS.maxOrder),
  };
  const defaultDirection = defaultDirectionFor(next.type);
  if (defaultDirection) {
    next.direction = ANIMATION_DIRECTIONS.includes(animation.direction as AnimationDirection)
      ? (animation.direction as AnimationDirection)
      : defaultDirection;
  }
  // Batch 14：只有 with 才写字段；after / 旧数据不写，保持 JSON 干净（与服务端一致）。
  if (animation.startMode === "with") next.startMode = "with";
  return next;
}

/** 新建一个动画（属性面板切换到某个类型时使用）。 */
export function createAnimation(
  type: AnimationType,
  options: {
    order?: number;
    durationMs?: number;
    delayMs?: number;
    direction?: AnimationDirection;
    startMode?: AnimationStartMode;
  } = {},
): ElementAnimation {
  return clampAnimation({
    type,
    durationMs: options.durationMs ?? ANIMATION_DEFAULTS.durationMs,
    delayMs: options.delayMs ?? ANIMATION_DEFAULTS.delayMs,
    order: options.order ?? ANIMATION_DEFAULTS.order,
    ...(options.direction ? { direction: options.direction } : {}),
    ...(options.startMode === "with" ? { startMode: "with" as const } : {}),
  });
}

/** 只改部分字段（属性面板输入框 / 时间轴行使用），可切换类型并自动补/去方向。 */
export function patchAnimation(
  animation: ElementAnimation,
  patch: Partial<
    Pick<ElementAnimation, "type" | "direction" | "durationMs" | "delayMs" | "order" | "startMode">
  >,
): ElementAnimation {
  const next = clampAnimation({ ...animation, ...patch });
  if (animation.type !== next.type) {
    // 切换到 slideIn / flyIn 时补默认方向，切回 fade / zoomIn 时去掉方向。
    const direction = defaultDirectionFor(next.type);
    if (direction) next.direction = animation.direction ?? direction;
    else delete next.direction;
  }
  if (patch.startMode !== undefined && patch.startMode !== "with") delete next.startMode;
  return next;
}

/** 一页内下一个可用的动画顺序号（max(已有 order)+1，封顶 200）。 */
export function nextAnimationOrder(elements: SlideElement[], exceptId?: string): number {
  let next: number = ANIMATION_LIMITS.minOrder;
  for (const element of elements) {
    if (element.id === exceptId || !element.animation) continue;
    next = Math.max(next, element.animation.order + 1);
  }
  return Math.min(ANIMATION_LIMITS.maxOrder, next);
}

/**
 * 取出一页中所有**带动画的顶层元素**，按「进入 → 强调 → 退出」分组、
 * 组内 order 升序（同 order 再按 z、最后按数组下标稳定排序）。
 * 返回值供放映/预览/HTML 时间轴使用。
 */
export function sortAnimations(elements: SlideElement[]): Array<SlideElement & { animation: ElementAnimation }> {
  return elements
    .map((element, index) => ({ element, index }))
    .filter((entry): entry is { element: SlideElement & { animation: ElementAnimation }; index: number } =>
      Boolean(entry.element.animation),
    )
    .sort(
      (a, b) =>
        ANIMATION_GROUP_RANK[animationGroupOf(a.element.animation.type)] -
          ANIMATION_GROUP_RANK[animationGroupOf(b.element.animation.type)] ||
        a.element.animation.order - b.element.animation.order ||
        a.element.z - b.element.z ||
        a.index - b.index,
    )
    .map((entry) => entry.element);
}

export interface AnimationStep {
  elementId: string;
  type: AnimationType;
  /** 语义分组：进入 → 强调 → 退出。 */
  group: AnimationGroup;
  direction?: AnimationDirection;
  order: number;
  /** Batch 14：`after` 上一动画结束后开始 / `with` 与上一动画同时开始。 */
  startMode: AnimationStartMode;
  delayMs: number;
  durationMs: number;
  /** 相对「该页开始播放」的起始时间（已按 startMode 换算）。 */
  startMs: number;
  /** 起始时间 + 时长（= 下一项之前的结束时间）。 */
  endMs: number;
}

export interface AnimationPlayback {
  steps: AnimationStep[];
  /** 整页动画播放完毕所需总时长；没有动画时为 0。 */
  totalMs: number;
}

/** 时间轴计算所需的最小输入（元素动画 / 时间轴行都满足这个形状）。 */
export interface AnimationSpanInput {
  group: AnimationGroup;
  startMode?: AnimationStartMode;
  delayMs: number;
  durationMs: number;
}

export interface AnimationSpan {
  /** 相对该页开始的起始时间（已按「之后 / 同时」换算）。 */
  startMs: number;
  endMs: number;
  /** 所属分组的起点（上一组最晚结束时间；第一组为 0）。 */
  groupStartMs: number;
}

/**
 * 通用时间轴计算：给一组**已按播放顺序排好**的动画/时间轴行算出开始/结束时间。
 *
 * 规则（与 `playbackPlan` / 服务端 `animationPlaybackPlan` 完全一致）：
 * - 分组第一项：`start = 分组起点 + delayMs`（分组起点 = 上一组最晚结束时间）；
 * - `after`（默认）：`start = 紧邻上一项结束 + delayMs`；
 * - `with`：`start = 紧邻上一项开始 + delayMs`（可重叠，整组时长取最晚结束）。
 */
export function planAnimationSpans<T extends AnimationSpanInput>(items: readonly T[]): Array<T & AnimationSpan> {
  const planned: Array<T & AnimationSpan> = [];
  let currentGroup: AnimationGroup | null = null;
  let groupStart = 0;
  let groupMaxEnd = 0;
  let previousStart: number | null = null;
  let previousEnd = 0;
  for (const item of items) {
    if (item.group !== currentGroup) {
      groupStart = groupMaxEnd;
      currentGroup = item.group;
      previousStart = null;
      previousEnd = groupStart;
    }
    const startMs: number =
      item.startMode === "with" && previousStart !== null
        ? previousStart + item.delayMs
        : previousEnd + item.delayMs;
    const endMs = startMs + item.durationMs;
    planned.push({ ...item, startMs, endMs, groupStartMs: groupStart });
    previousStart = startMs;
    previousEnd = endMs;
    groupMaxEnd = Math.max(groupMaxEnd, endMs);
  }
  return planned;
}

/**
 * 一页的动画播放计划：按「进入 → 强调 → 退出」分组，组内按 order 依次播放；
 * `after` 从上一项结束 + delay 开始，`with` 从上一项开始 + delay 开始（Batch 14）。
 * 没有动画的页面返回空计划（元素立即显示）。
 */
export function playbackPlan(slide: Pick<Slide, "elements">): AnimationPlayback {
  const ordered = sortAnimations(slide.elements);
  const spans = planAnimationSpans(
    ordered.map((element) => ({
      element,
      group: animationGroupOf(element.animation.type) as AnimationGroup,
      startMode: animationStartModeOf(element.animation),
      delayMs: element.animation.delayMs,
      durationMs: element.animation.durationMs,
    })),
  );
  const steps: AnimationStep[] = spans.map((span) => {
    const animation = span.element.animation;
    return {
      elementId: span.element.id,
      type: animation.type,
      group: span.group,
      ...(animation.direction ? { direction: animation.direction } : {}),
      order: animation.order,
      startMode: span.startMode,
      delayMs: animation.delayMs,
      durationMs: animation.durationMs,
      startMs: span.startMs,
      endMs: span.endMs,
    };
  });
  const totalMs = spans.length ? Math.max(...spans.map((span) => span.endMs)) : 0;
  return { steps, totalMs };
}

/**
 * 放映中手动点「下一个动画」后，剩余步骤的重新排程（相对刚启动的这一项）。
 * 用绝对时间差重算，因此「同时」步骤会立即跟上、不会退化成串行。
 */
export function scheduleAfterStep(
  steps: readonly AnimationStep[],
  startedIndex: number,
): Array<{ index: number; atMs: number }> {
  const anchor = steps[startedIndex];
  if (!anchor) return [];
  const schedule: Array<{ index: number; atMs: number }> = [];
  for (let index = startedIndex + 1; index < steps.length; index += 1) {
    schedule.push({ index, atMs: Math.max(0, steps[index].startMs - anchor.startMs) });
  }
  return schedule;
}

/**
 * 进入动画在播放前隐藏；强调动画元素始终可见；退出动画播放前可见、播放后隐藏。
 * 放映/预览/画布据此决定初始可见性。
 */
export function animationVisibility(animation: Pick<ElementAnimation, "type">): {
  hiddenBeforeStart: boolean;
  hiddenAfterEnd: boolean;
} {
  const group = animationGroupOf(animation.type);
  return { hiddenBeforeStart: group === "enter", hiddenAfterEnd: group === "exit" };
}

/** 动画对应的 CSS class（slides.css 里的 keyframes；方向通过 class 设置 CSS 变量）。 */
export function animationCssClass(animation: Pick<ElementAnimation, "type" | "direction">): string {
  const type = animation.type;
  if (type === "fade") return "slide-anim slide-anim-fade";
  if (type === "zoomIn") return "slide-anim slide-anim-zoom";
  if (type === "pulse" || type === "grow" || type === "turn" || type === "color") {
    return `slide-anim slide-anim-emphasis slide-anim-emphasis-${type}`;
  }
  if (type === "exitFade") return "slide-anim slide-anim-exit slide-anim-exit-fade";
  if (type === "exitZoom") return "slide-anim slide-anim-exit slide-anim-exit-zoom";
  if (type === "exitSlide") {
    const direction = animation.direction ?? DEFAULT_ANIMATION_DIRECTIONS.exitSlide;
    return `slide-anim slide-anim-exit slide-anim-exit-slide slide-anim-exit-${direction}`;
  }
  const direction = animation.direction ?? DEFAULT_ANIMATION_DIRECTIONS[type as "slideIn" | "flyIn"];
  return `slide-anim slide-anim-${type === "slideIn" ? "slide-in" : "fly-in"} slide-anim-from-${direction}`;
}

/** 属性面板/工具返回用的中文摘要（与服务端 `animationSummary` 文案一致）。 */
export function animationSummary(animation: ElementAnimation | undefined | null): string {
  if (!animation) return "无动画";
  const group = animationGroupOf(animation.type);
  const prefix = group === "emphasis" ? "强调·" : group === "exit" ? "退出·" : "";
  const direction = animation.direction ? `（${ANIMATION_DIRECTION_LABELS[animation.direction]}）` : "";
  const delay = animation.delayMs > 0 ? `，延迟 ${animation.delayMs}ms` : "";
  const start = animation.startMode === "with" ? "，与上一动画同时" : "";
  return `${prefix}${ANIMATION_TYPE_LABELS[animation.type]}${direction}，${animation.durationMs}ms${delay}${start}，顺序 ${animation.order}`;
}

/**
 * 画布徽标文案：已设置动画的元素显示 ⚡ + 顺序（1 起）。
 * 无动画返回空串，便于 JSX 里条件渲染。
 */
export function animationBadge(animation: ElementAnimation | undefined): string {
  return animation ? `⚡${animation.order + 1}` : "";
}

/** 缩放/切换画布时同步动画时长：按比例缩放但保持 100–5000ms 范围。 */
export function scaleAnimation(animation: ElementAnimation, scale: number, size?: DeckSize): ElementAnimation {
  void size;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return clampAnimation({
    ...animation,
    durationMs: Math.round(animation.durationMs * safeScale),
    delayMs: Math.round(animation.delayMs * safeScale),
  });
}
