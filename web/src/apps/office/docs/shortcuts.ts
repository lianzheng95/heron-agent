/**
 * 快捷键帮助面板的数据源（Batch 1）。
 *
 * 纯数据模块：编辑器用它渲染 `?` / 顶栏「⌨」打开的快捷键面板；
 * 每一项都必须与真实实现一致（Editor.tsx 的 onRootKeyDownCapture、
 * InlineEditor.tsx 的 keydown 处理、blocks.tsx 的块级交互）。
 */
export interface ShortcutItem {
  keys: string;
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "基础编辑",
    items: [
      { keys: "Enter", label: "新建块 / 拆分当前块" },
      { keys: "Shift + Enter", label: "块内软换行" },
      { keys: "Backspace", label: "行首合并到上一块 / 列表退格" },
      { keys: "Tab", label: "增加缩进（列表嵌套）" },
      { keys: "Shift + Tab", label: "减少缩进" },
      { keys: "↑ / ↓ / ← / →", label: "在相邻块之间移动光标" },
      { keys: "Ctrl/⌘ + Z", label: "撤销" },
      { keys: "Ctrl/⌘ + Shift + Z", label: "重做" },
      { keys: "Ctrl/⌘ + Y", label: "重做（Windows 习惯）" },
    ],
  },
  {
    title: "行内样式",
    items: [
      { keys: "Ctrl/⌘ + B", label: "加粗" },
      { keys: "Ctrl/⌘ + I", label: "斜体" },
      { keys: "Ctrl/⌘ + U", label: "下划线" },
      { keys: "Ctrl/⌘ + Shift + H", label: "高亮" },
    ],
  },
  {
    title: "查找、保存与面板",
    items: [
      { keys: "Ctrl/⌘ + F", label: "文档内查找 / 替换" },
      { keys: "Enter / Shift + Enter", label: "查找条内跳到下一个 / 上一个" },
      { keys: "Esc", label: "关闭查找条、菜单与右侧面板" },
      { keys: "Ctrl/⌘ + S", label: "立即保存（否则 800ms 自动保存）" },
      { keys: "?", label: "打开本快捷键帮助面板" },
      { keys: "/", label: "在空段落输入 / 打开插入菜单" },
    ],
  },
  {
    title: "块操作",
    items: [
      { keys: "块左侧 +", label: "在下方插入块" },
      { keys: "块左侧 ⠿", label: "拖动排序 / 打开块菜单（上移、下移、复制、转换、删除、评论）" },
      { keys: "点击目录项", label: "跳转到对应标题" },
      { keys: "点选 + Shift + 点击", label: "表格框选矩形区域后合并/拆分" },
      // Batch 9：块多选与批量操作（Editor 根节点捕获；输入框内保留原生行为）。
      { keys: "Shift + 点击块", label: "按文档顺序区间多选块" },
      { keys: "Ctrl/⌘ + 点击块", label: "切换单个块的选中状态" },
      { keys: "Ctrl/⌘ + A", label: "全选块（非输入态）" },
      { keys: "Ctrl/⌘ + C / X / V", label: "批量复制 / 剪切 / 粘贴块（内部剪贴板）" },
      { keys: "Delete / Backspace", label: "删除选中的块" },
      { keys: "Tab / Shift + Tab", label: "批量增加 / 减少缩进" },
      { keys: "Esc", label: "取消块多选（也关闭查找条 / 菜单）" },
    ],
  },
  {
    title: "Markdown 快捷输入（段首）",
    items: [
      { keys: "# + 空格", label: "标题（# ~ ###### 对应 H1–H6）" },
      { keys: "- / * / + + 空格", label: "无序列表" },
      { keys: "1. + 空格", label: "有序列表" },
      { keys: "[ ] + 空格", label: "待办事项（[x] 为已勾选）" },
      { keys: "> + 空格", label: "引用" },
      { keys: "```", label: "代码块" },
      { keys: "---", label: "分割线" },
    ],
  },
];

/** 面板内所有快捷键的纯文本（测试 / 无障碍描述用）。 */
export function shortcutSummary(): string {
  return SHORTCUT_GROUPS.map((group) => [group.title, ...group.items.map((item) => `${item.keys}：${item.label}`)].join("\n")).join("\n\n");
}
