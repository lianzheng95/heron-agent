/**
 * 模板目录——纯函数层（无 React / DOM 依赖，Node 测试可直接 import）。
 *
 * Batch 3 起模板从 6 套扩充到 18 套，并带「商务 / 科技 / 教育 / 创意 / 极简 /
 * 数据汇报」六个分类。列表页的新建弹窗按分类分组展示；这里把「按分类分组 +
 * 旧模板回退到其他」的规则集中成纯函数，避免 UI 与测试各写一份。
 */
import type { TemplateCategory, TemplateSummary } from "./types";

export const TEMPLATE_OTHER_GROUP_ID = "other";
export const TEMPLATE_OTHER_GROUP_LABEL = "其他";

export interface TemplateGroup {
  id: string;
  label: string;
  description: string;
  templates: TemplateSummary[];
}

/**
 * 按分类元数据分组模板：
 * - 以 `categories` 的顺序输出（服务端已按产品顺序返回六类）；
 * - 模板归入 `category` 对应的组，未知/缺省分类回退到末尾「其他」组；
 * - 没有模板的分类不输出（避免空分组占位）。
 */
export function groupTemplates(templates: TemplateSummary[], categories: TemplateCategory[]): TemplateGroup[] {
  const groups = new Map<string, TemplateGroup>();
  const order: string[] = [];
  for (const category of categories) {
    if (!category || !category.id) continue;
    if (groups.has(category.id)) continue;
    groups.set(category.id, {
      id: category.id,
      label: category.label || category.id,
      description: category.description || "",
      templates: [],
    });
    order.push(category.id);
  }
  let other: TemplateGroup | null = null;
  for (const template of templates) {
    const id = typeof template.category === "string" && template.category ? template.category : TEMPLATE_OTHER_GROUP_ID;
    const known = groups.get(id);
    if (known) {
      known.templates.push(template);
      continue;
    }
    const inferredLabel =
      typeof template.categoryLabel === "string" && template.categoryLabel ? template.categoryLabel : TEMPLATE_OTHER_GROUP_LABEL;
    if (!other) {
      other = { id, label: inferredLabel, description: "", templates: [] };
    }
    other.templates.push(template);
  }
  const result = order
    .map((id) => groups.get(id))
    .filter((group): group is TemplateGroup => Boolean(group && group.templates.length));
  if (other) result.push(other);
  return result;
}

/** 模板总数（列表页「共 N 套模板」文案）。 */
export function templateCatalogCount(templates: TemplateSummary[]): number {
  return templates.length;
}

/** 渲染分类标题：`商务 · 3 套`。 */
export function templateGroupTitle(group: TemplateGroup): string {
  return `${group.label} · ${group.templates.length} 套`;
}
