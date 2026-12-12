/**
 * 文档模板分类元数据（Batch 4）。
 *
 * 模板内容由服务端 `GET /api/office/docs/templates` 提供（20 套 / 6 分类，
 * 每套是 Markdown 初始内容）；本文件只镜像分类顺序与分组函数，供「新建文档」
 * 弹窗按分类分组展示，避免把模板正文复制到前端包里。
 *
 * 分类 id / label / 顺序必须与服务端 `server/apps/docs/templates.ts` 的
 * `DOC_TEMPLATE_CATEGORIES` 保持一致（测试守护）。
 */
import type { DocTemplateCategory, DocTemplateDef } from "./types";

export const DOC_TEMPLATE_CATEGORIES: DocTemplateCategory[] = [
  { id: "business", label: "商务", description: "会议、周报、提案与目标管理" },
  { id: "project", label: "项目管理", description: "计划、复盘与风险跟踪" },
  { id: "product", label: "产品", description: "需求、竞品与发布说明" },
  { id: "writing", label: "写作", description: "读书、长文、演讲与新闻稿" },
  { id: "education", label: "教育", description: "教案、学习计划与培训手册" },
  { id: "personal", label: "个人", description: "每日计划、旅行与习惯养成" },
];

export interface DocTemplateGroup extends DocTemplateCategory {
  templates: DocTemplateDef[];
}

/** 按分类把模板分组（保持分类声明顺序；空分类也保留分组头）。 */
export function groupTemplatesByCategory(
  categories: DocTemplateCategory[],
  templates: DocTemplateDef[],
): DocTemplateGroup[] {
  const source = categories.length ? categories : DOC_TEMPLATE_CATEGORIES;
  return source.map((category) => ({
    ...category,
    templates: templates.filter((template) => template.category === category.id),
  }));
}

export function templateById(templates: DocTemplateDef[], id: string): DocTemplateDef | undefined {
  return templates.find((template) => template.id === id);
}
