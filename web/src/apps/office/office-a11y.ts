/**
 * 办公套件外壳无障碍公共工具（Batch 16，v0.31.0）。
 *
 * 这里集中「焦点陷阱 / 焦点索引 / 快捷键分组 / 快捷键目标判定 / 键帽格式化」的
 * 纯函数与一个共享 dialog hook，供 `OfficeWorkspace.tsx`（快捷键总览、skip link、
 * aria-live）与 `TrashPanel.tsx`（彻底删除确认）复用。纯函数不 import React / DOM，
 * 测试可直接 import 断言；hook 只依赖 React 的 `useEffect` / `useRef`。
 */
import { useEffect, useRef, type RefObject } from "react";
import type { OfficeAppId } from "./types";

// ------------------------------------------------------------- focusables

/** 能进入 Tab 序列的选择器（`-1` 的 tabindex 由 `filterFocusable` 再兜底过滤）。 */
export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "iframe",
  "object",
  "embed",
  "[tabindex]",
  "[contenteditable='true']",
  "[contenteditable='']",
].join(",");

/**
 * `getFocusable` 只依赖 `querySelectorAll` 与 `ownerDocument.activeElement` 两项能力，
 * 因此真实 DOM（HTMLElement）与测试里的轻量假对象都能直接传入。
 */
export interface FocusRootLike {
  querySelectorAll(selector: string): ArrayLike<unknown>;
  ownerDocument?: { activeElement?: unknown } | null;
}

interface FocusableLike {
  focus(): void;
  disabled?: boolean;
  hidden?: boolean;
  tabIndex?: number;
  getAttribute?: (name: string) => string | null;
  getClientRects?: () => ArrayLike<unknown>;
}

function attributeOf(element: FocusableLike, name: string): string | null {
  if (typeof element.getAttribute !== "function") return null;
  try {
    return element.getAttribute(name);
  } catch {
    return null;
  }
}

/** 过滤不可聚焦 / 不可见的候选元素：禁用、hidden、aria-hidden、负 tabindex、无布局。 */
function filterFocusable(element: FocusableLike): boolean {
  if (typeof element.focus !== "function") return false;
  if (element.disabled === true) return false;
  if (element.hidden === true) return false;
  if (attributeOf(element, "aria-hidden") === "true") return false;
  if ((attributeOf(element, "type") ?? "").toLowerCase() === "hidden") return false;
  const tabindex = attributeOf(element, "tabindex");
  if (tabindex !== null && tabindex.trim() !== "" && Number(tabindex) < 0) return false;
  if (typeof element.tabIndex === "number" && element.tabIndex < 0) return false;
  if (typeof element.getClientRects === "function") {
    try {
      if (element.getClientRects().length === 0) return false;
    } catch {
      // 跨 iframe / 已卸载节点取值失败时按可聚焦处理，宁可多留一个焦点也不要卡死 Tab。
    }
  }
  return true;
}

/** 按 DOM 顺序返回 root 内真正可以 Tab 到的元素（纯函数，不读取全局 document）。 */
export function getFocusable(root: FocusRootLike | null | undefined): FocusableLike[] {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  let candidates: ArrayLike<unknown>;
  try {
    candidates = root.querySelectorAll(FOCUSABLE_SELECTOR);
  } catch {
    return [];
  }
  return Array.from(candidates ?? []).filter((candidate): candidate is FocusableLike =>
    Boolean(candidate) && typeof candidate === "object" && filterFocusable(candidate as FocusableLike),
  );
}

/**
 * 计算 Tab / Shift + Tab 落点：
 * - 当前焦点不在列表里（或列表已变化）时，正向回到第一个、反向落到最后一个；
 * - 否则首尾循环，保证 dialog 内焦点永远出不去。
 */
export function nextFocusIndex(count: number, currentIndex: number, shiftKey = false): number {
  if (!Number.isFinite(count) || count <= 0) return -1;
  const total = Math.floor(count);
  if (!Number.isFinite(currentIndex) || currentIndex < 0 || currentIndex >= total) {
    return shiftKey ? total - 1 : 0;
  }
  return (currentIndex + (shiftKey ? -1 : 1) + total) % total;
}

/** `trapFocus` 只要求 `key` / `shiftKey` / `preventDefault`，测试可以传轻量事件对象。 */
export interface FocusTrapEvent {
  key: string;
  shiftKey?: boolean;
  preventDefault(): void;
}

/**
 * 焦点陷阱：Tab 时把焦点在 root 内首尾循环。返回 true 表示已接管这次按键
 * （调用方应 `preventDefault` / 停止冒泡），false 表示无需处理（非 Tab 或没有可聚焦元素）。
 */
export function trapFocus(root: FocusRootLike | null | undefined, event: FocusTrapEvent | null | undefined): boolean {
  if (!root || !event || event.key !== "Tab") return false;
  const focusable = getFocusable(root);
  if (!focusable.length) return false;
  const activeElement = root.ownerDocument?.activeElement;
  const currentIndex = activeElement ? focusable.indexOf(activeElement as FocusableLike) : -1;
  const target = focusable[nextFocusIndex(focusable.length, currentIndex, Boolean(event.shiftKey))];
  if (!target) return false;
  event.preventDefault();
  target.focus();
  return true;
}

// -------------------------------------------------------------- shortcuts

/** 用键盘事件的目标元素判断是否应该放任原生输入（不触发全局鼠标 / 键盘快捷键）。 */
export interface ShortcutTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

const TEXT_ENTRY_TAGS = new Set(["INPUT", "TEXTAREA"]);
const EDITABLE_ANCESTOR_SELECTOR = "input, textarea, [contenteditable='true'], [contenteditable='']";

/** input / textarea / contentEditable（含其子节点）内不触发 `?` 总览，让用户正常输入问号。 */
export function shouldIgnoreShortcutTarget(target: ShortcutTargetLike | null | undefined): boolean {
  if (!target) return false;
  if (TEXT_ENTRY_TAGS.has((target.tagName ?? "").toUpperCase())) return true;
  if (target.isContentEditable === true) return true;
  if (typeof target.closest === "function") {
    try {
      if (target.closest(EDITABLE_ANCESTOR_SELECTOR)) return true;
    } catch {
      // 忽略：异常目标按非输入态处理。
    }
  }
  const contentEditable = typeof target.getAttribute === "function" ? target.getAttribute("contenteditable") : null;
  if (contentEditable !== null && contentEditable !== undefined) return contentEditable !== "false";
  return false;
}

export interface ShortcutModifiers {
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
}

const KEY_ALIASES: Record<string, string> = {
  esc: "Esc",
  escape: "Esc",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  " ": "空格",
  space: "空格",
  spacebar: "空格",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  shift: "Shift",
  ctrl: "Ctrl/⌘",
  control: "Ctrl/⌘",
  meta: "Cmd",
  alt: "Alt",
};

/**
 * 把 KeyboardEvent.key 格式化成键帽文案（如 `Escape` → `Esc`、` ` → `空格`）；
 * 可选修饰键按「Ctrl/⌘ + Alt + Shift + 键」顺序拼接，供快捷键总览与提示复用。
 */
export function formatShortcutKey(key: string, modifiers: ShortcutModifiers = {}): string {
  const raw = typeof key === "string" ? key : "";
  const lower = raw.toLowerCase();
  const alias = KEY_ALIASES[lower];
  const label = alias ?? (raw.length === 1 ? raw.toUpperCase() : raw);
  const parts: string[] = [];
  if (modifiers.ctrl || modifiers.meta) parts.push("Ctrl/⌘");
  if (modifiers.alt) parts.push("Alt");
  if (modifiers.shift) parts.push("Shift");
  if (label) parts.push(label);
  return parts.join(" + ");
}

export interface OfficeShortcutItem {
  keys: string;
  label: string;
}

export interface OfficeShortcutGroup {
  id: "common" | OfficeAppId;
  title: string;
  items: OfficeShortcutItem[];
}

/** 套件外壳自身的快捷键（与各应用无关）。 */
const COMMON_SHORTCUT_GROUP: OfficeShortcutGroup = {
  id: "common",
  title: "通用",
  items: [
    { keys: "?", label: "打开 / 收起键盘快捷键总览" },
    { keys: "Esc", label: "关闭弹层、菜单或取消当前操作" },
    { keys: "Tab / Shift + Tab", label: "在弹层内循环切换焦点" },
    { keys: "Ctrl/⌘ + S", label: "立即保存当前内容" },
    { keys: "Ctrl/⌘ + Z", label: "撤销上一步操作" },
    { keys: "Ctrl/⌘ + Shift + Z", label: "重做" },
  ],
};

const DOCS_SHORTCUT_GROUP: OfficeShortcutGroup = {
  id: "docs",
  title: "文档",
  items: [
    { keys: "Enter", label: "新建块 / 拆分当前块" },
    { keys: "Shift + Enter", label: "块内软换行" },
    { keys: "Tab / Shift + Tab", label: "增加 / 减少列表缩进" },
    { keys: "Ctrl/⌘ + B", label: "加粗" },
    { keys: "Ctrl/⌘ + I", label: "斜体" },
    { keys: "Ctrl/⌘ + U", label: "下划线" },
    { keys: "Ctrl/⌘ + F", label: "文档内查找 / 替换" },
    { keys: "Shift + 点击块", label: "按文档顺序区间多选块" },
    { keys: "/", label: "在空段落打开插入菜单" },
  ],
};

const SHEETS_SHORTCUT_GROUP: OfficeShortcutGroup = {
  id: "sheets",
  title: "表格",
  items: [
    { keys: "Ctrl/⌘ + S", label: "立即保存工作簿" },
    { keys: "Ctrl/⌘ + F", label: "查找 / 替换" },
    { keys: "Ctrl/⌘ + B", label: "加粗选中单元格" },
    { keys: "Ctrl/⌘ + I", label: "斜体" },
    { keys: "Ctrl/⌘ + U", label: "下划线" },
    { keys: "Ctrl/⌘ + Z", label: "撤销" },
    { keys: "Ctrl/⌘ + Y", label: "重做（Windows 习惯）" },
    { keys: "Esc", label: "关闭弹层、菜单或查找条" },
  ],
};

const SLIDES_SHORTCUT_GROUP: OfficeShortcutGroup = {
  id: "slides",
  title: "演示",
  items: [
    { keys: "Ctrl/⌘ + S", label: "立即保存演示文稿" },
    { keys: "Ctrl/⌘ + Z", label: "撤销" },
    { keys: "Ctrl/⌘ + G", label: "组合选中元素" },
    { keys: "Ctrl/⌘ + Shift + G", label: "取消组合" },
    { keys: "Ctrl/⌘ + D", label: "复制选中元素" },
    { keys: "Delete", label: "删除选中元素" },
    { keys: "方向键", label: "微调选中元素（Shift 加速）" },
    { keys: "L", label: "锁定 / 解锁选中元素" },
    { keys: "B / L / T / S / Esc", label: "放映：黑屏 / 激光笔 / 计时 / 暂停 / 退出" },
  ],
};

const APP_SHORTCUT_GROUPS: Record<OfficeAppId, OfficeShortcutGroup> = {
  docs: DOCS_SHORTCUT_GROUP,
  sheets: SHEETS_SHORTCUT_GROUP,
  slides: SLIDES_SHORTCUT_GROUP,
};

/** 完整总览的固定顺序（文档 → 表格 → 演示），与顶部 tab 顺序一致。 */
const APP_SHORTCUT_ORDER: OfficeAppId[] = ["docs", "sheets", "slides"];

export type OfficeShortcutScope = "all" | OfficeAppId;

/**
 * 快捷键总览的分组数据：始终聚合「通用 + 文档 + 表格 + 演示」四组；
 * 传具体应用时把该应用的分组排到「通用」之后（当前上下文优先，其余应用仍在总览里），
 * 方便应用内打开总览时先看到自己那一栏。
 */
export function shortcutGroupsFor(app: OfficeShortcutScope = "all"): OfficeShortcutGroup[] {
  const current = app !== "all" ? APP_SHORTCUT_GROUPS[app] : undefined;
  if (!current) return [COMMON_SHORTCUT_GROUP, ...APP_SHORTCUT_ORDER.map((id) => APP_SHORTCUT_GROUPS[id])];
  return [
    COMMON_SHORTCUT_GROUP,
    current,
    ...APP_SHORTCUT_ORDER.filter((id) => id !== app).map((id) => APP_SHORTCUT_GROUPS[id]),
  ];
}

// ----------------------------------------------------------------- hooks

export interface FocusTrapOptions {
  /** dialog 是否打开；打开时挂载焦点陷阱与 Esc 监听，关闭时把焦点还给触发元素。 */
  active: boolean;
  rootRef: RefObject<HTMLElement | null>;
  /** 打开后优先聚焦的元素（危险操作传「取消」按钮，默认聚焦第一个可聚焦元素）。 */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** 触发 dialog 的元素；关闭后焦点返回它（不传则读 activeElement）。 */
  triggerRef?: RefObject<HTMLElement | null>;
  /** Esc 回调；传了就由本 hook 接管 Esc，并阻止事件继续冒泡到应用层。 */
  onEscape?: () => void;
}

/**
 * 共享 dialog 无障碍 hook：打开时把焦点送进弹层、Tab 循环陷阱、Esc 关闭并回调、
 * 关闭时把焦点还给触发前元素。`OfficeWorkspace` 的快捷键总览与 `TrashPanel` 的
 * 彻底删除确认共用这一套行为，避免两个弹层各写一份。
 */
export function useFocusTrap(options: FocusTrapOptions): void {
  const latest = useRef(options);
  latest.current = options;
  const active = options.active;

  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const trigger = latest.current.triggerRef?.current ?? null;

    // 等一帧再聚焦：弹层内容（尤其是列表）挂载完成后再确定第一个可聚焦元素。
    const focusTimer = setTimeout(() => {
      const root = latest.current.rootRef.current;
      if (!root) return;
      const current = typeof document !== "undefined" ? document.activeElement : null;
      if (current && typeof root.contains === "function" && root.contains(current)) return;
      const target = latest.current.initialFocusRef?.current ?? getFocusable(root)[0] ?? root;
      if (target && typeof target.focus === "function") target.focus();
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current;
      if (!current.active) return;
      if (event.key === "Escape") {
        if (!current.onEscape) return;
        event.preventDefault();
        event.stopPropagation();
        current.onEscape();
        return;
      }
      if (event.key === "Tab" && trapFocus(current.rootRef.current, event)) {
        event.stopPropagation();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      if (trigger && trigger.isConnected !== false && typeof trigger.focus === "function") trigger.focus();
    };
    // 只在 dialog 打开 / 关闭时重建监听；回调与 ref 通过 latest 读取最新值。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
