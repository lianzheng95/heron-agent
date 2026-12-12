/**
 * 演示快捷键总览——**纯数据 + 纯函数**（Batch 16，无 React / DOM 依赖，可单测）。
 *
 * 编辑器 / 放映里的 `?` 弹出层（`shortcut-overlay.tsx`）与顶栏「⌨」按钮共用这份
 * 合并清单：放映快捷键（与 `presentation.ts` 的 `PRESENTATION_KEYS` 保持一致）+
 * 编辑器快捷键（撤销/保存/组合/方向键微调/删除/锁定等）。清单必须与真实实现一致，
 * 不在列表里的快捷键不应被文档/弹层声称支持。
 */
import { PRESENTATION_SHORTCUT_HINT } from "./presentation";

/** 快捷键作用域：放映中 / 编辑器。 */
export type ShortcutScope = "presentation" | "editor";

export interface ShortcutItem {
  keys: string;
  label: string;
  scope: ShortcutScope;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

const presentationItem = (keys: string, label: string): ShortcutItem => ({ keys, label, scope: "presentation" });
const editorItem = (keys: string, label: string): ShortcutItem => ({ keys, label, scope: "editor" });

/**
 * 合并后的快捷键总览（顺序 = 弹层展示顺序）。
 * 放映部分覆盖 `PRESENTATION_KEYS` 的全部动作；编辑部分覆盖编辑器 `onKeyDown` 处理。
 */
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: "放映翻页",
    items: [
      presentationItem("→ / ← / ↑ / ↓", "下一页 / 上一页（有未播放动画时先播放动画）"),
      presentationItem("Space / Enter", "下一页（空格同样暂停自动放映计时）"),
      presentationItem("PageDown / PageUp", "下一页 / 上一页"),
      presentationItem("Home / End", "跳到第一页 / 最后一页"),
    ],
  },
  {
    title: "放映控制",
    items: [
      presentationItem("B", "黑屏 / 恢复画面"),
      presentationItem("L", "激光笔开关（鼠标移动显示红色轨迹）"),
      presentationItem("T", "显示 / 隐藏放映计时"),
      presentationItem("S", "暂停 / 继续放映计时"),
      presentationItem("A", "自动放映开关（手动翻页会暂停计时）"),
      presentationItem("P", "打开 / 关闭演讲者视图（备注 / 计时器 / 下一页）"),
      presentationItem("N", "显示 / 隐藏演讲者备注"),
      presentationItem("F", "观众窗口全屏 / 退出全屏"),
      presentationItem("M", "把观众窗口移到下一块屏幕（多屏时）"),
      presentationItem("?", "打开 / 关闭本快捷键总览"),
      presentationItem("Esc", "关闭弹层 → 退出放映（清理黑屏 / 激光 / 计时）"),
    ],
  },
  {
    title: "编辑与画布",
    items: [
      editorItem("Tab / Shift + Tab", "在画布元素之间按 z 轴顺序循环聚焦"),
      editorItem("Enter / Space", "选中聚焦的画布元素"),
      editorItem("方向键", "微调选中元素位置（1px）"),
      editorItem("Shift + 方向键", "大幅微调选中元素位置（10px）"),
      editorItem("Delete / Backspace", "删除选中元素（锁定元素跳过）"),
      editorItem("Ctrl/⌘ + G", "组合选中元素"),
      editorItem("Ctrl/⌘ + Shift + G", "取消组合"),
      editorItem("Ctrl/⌘ + C / V / D", "复制 / 粘贴 / 再制选中元素"),
      editorItem("L", "锁定 / 解锁选中元素"),
      editorItem("Esc", "取消选中 / 关闭面板"),
    ],
  },
  {
    title: "保存与帮助",
    items: [
      editorItem("Ctrl/⌘ + S", "立即保存（否则 800ms 自动保存）"),
      editorItem("Ctrl/⌘ + Z", "撤销"),
      editorItem("Ctrl/⌘ + Shift + Z / Ctrl + Y", "重做"),
      editorItem("?", "打开 / 关闭本快捷键总览"),
    ],
  },
];

/** 弹层标题。 */
export const SHORTCUT_OVERLAY_TITLE = "键盘快捷键";

/** 弹层底部提示。 */
export const SHORTCUT_OVERLAY_HINT = "按 Esc 关闭；在编辑器中按 ? 可随时打开本面板。放映中按 ? 同样可用。";

/** 当前支持的快捷键总数（测试 / 摘要用）。 */
export function shortcutCount(): number {
  return SHORTCUT_GROUPS.reduce((sum, group) => sum + group.items.length, 0);
}

/** 按作用域过滤（弹层可按「放映 / 编辑」分组展示；不影响分组顺序）。 */
export function shortcutsForScope(scope: ShortcutScope): ShortcutItem[] {
  return SHORTCUT_GROUPS.flatMap((group) => group.items).filter((item) => item.scope === scope);
}

/** 总览纯文本（无障碍描述 / 测试 / 复制）：分组标题 +「键：说明」。 */
export function shortcutSummary(): string {
  return SHORTCUT_GROUPS.map((group) =>
    [group.title, ...group.items.map((item) => `${item.keys}：${item.label}`)].join("\n"),
  ).join("\n\n");
}

/**
 * `?` 打开快捷键总览的匹配规则：不按 Ctrl / Cmd / Alt 时，`?`（Shift+/）即可；
 * 输入框 / contentEditable 里由调用方先判断输入态，避免吞掉正常问号。
 * 兼容直接传入 `/` + shiftKey 的键盘事件（部分布局 `event.key` 为 `/`）。
 */
export function isShortcutsOverlayKey(input: {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}): boolean {
  if (!input || typeof input.key !== "string") return false;
  if (input.ctrlKey || input.metaKey || input.altKey) return false;
  if (input.key === "?") return true;
  return input.key === "/" && input.shiftKey === true;
}

/** 放映模式提示文案（保留原始常量导出，便于其它模块按需复用）。 */
export const SHORTCUT_OVERLAY_PRESENTATION_HINT = PRESENTATION_SHORTCUT_HINT;
