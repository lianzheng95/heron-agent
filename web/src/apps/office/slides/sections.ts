/**
 * 幻灯片分节纯函数（Batch 4）——左侧缩略图列表按节分组、节 CRUD 与页内移动，
 * 无 React / DOM 依赖，便于单测。所有函数都返回新数组（不可变），
 * 由编辑器走「本地即时修改 + 800ms 整稿自动保存」链路（revision 语义不变）。
 *
 * 数据契约（与服务端 `DeckContent.sections` 一致）：
 *   `{ id, name, slideIds }[]`，`slideIds` 有序且每页最多属于一节；
 *   不属于任何节的页归入「未分节」默认组（`DEFAULT_SECTION_ID`，不写进数据）。
 */
import type { DeckContent, DeckSection, Slide } from "./types";

export const MAX_SECTIONS = 50;
export const MAX_SECTION_NAME = 80;
/** 「未分节」默认组的虚拟 id（不会写进 deck JSON）。 */
export const DEFAULT_SECTION_ID = "default";
export const DEFAULT_SECTION_NAME = "未分节";

export interface SectionGroupSlide {
  slide: Slide;
  /** 在 deck.slides 里的下标。 */
  index: number;
}

/** 缩略图列表的分组：分节组按 deck.sections 顺序，最后是未分节组（可能不存在）。 */
export interface SectionGroup {
  id: string;
  name: string;
  /** null = 未分节默认组（不对应 deck.sections 里的条目）。 */
  section: DeckSection | null;
  slides: SectionGroupSlide[];
}

export interface DeckSectionPatch {
  sections?: DeckSection[];
  slides?: Slide[];
}

/** 某页所属的节 id（不属于任何节返回 undefined）。 */
export function sectionIdOf(deck: DeckContent, slideId: string): string | undefined {
  for (const section of deck.sections ?? []) {
    if (section.slideIds.includes(slideId)) return section.id;
  }
  return undefined;
}

/** 按节分组（节顺序来自 deck.sections；未归属页放最后的「未分节」组）。 */
export function sectionGroups(deck: DeckContent): SectionGroup[] {
  const indexById = new Map(deck.slides.map((slide, index) => [slide.id, index]));
  const assigned = new Set<string>();
  const groups: SectionGroup[] = [];
  for (const section of deck.sections ?? []) {
    const slides: SectionGroupSlide[] = [];
    for (const slideId of section.slideIds) {
      const index = indexById.get(slideId);
      if (index === undefined || assigned.has(slideId)) continue;
      assigned.add(slideId);
      slides.push({ slide: deck.slides[index], index });
    }
    slides.sort((left, right) => left.index - right.index);
    groups.push({ id: section.id, name: section.name, section, slides });
  }
  const rest: SectionGroupSlide[] = [];
  deck.slides.forEach((slide, index) => {
    if (!assigned.has(slide.id)) rest.push({ slide, index });
  });
  if (rest.length) groups.push({ id: DEFAULT_SECTION_ID, name: DEFAULT_SECTION_NAME, section: null, slides: rest });
  return groups;
}

/** 按 deck 当前页序重排每节的 slideIds（节顺序与成员关系不变）。 */
export function sortSectionSlideIds(sections: DeckSection[] | undefined, slides: Slide[]): DeckSection[] {
  const order = new Map(slides.map((slide, index) => [slide.id, index]));
  return (sections ?? []).map((section) => ({
    ...section,
    slideIds: [...section.slideIds]
      .filter((slideId) => order.has(slideId))
      .sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0)),
  }));
}

/** 前端宽松规范化（服务端返回的 deck 已经规范化；这里防御旧数据 / 手工输入）。 */
export function normalizeSectionList(value: unknown, slides: Slide[]): DeckSection[] {
  if (!Array.isArray(value)) return [];
  const validSlideIds = new Set(slides.map((slide) => slide.id));
  const usedIds = new Set<string>();
  const usedSlideIds = new Set<string>();
  const sections: DeckSection[] = [];
  for (const item of value.slice(0, MAX_SECTIONS)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const name = typeof raw.name === "string" ? raw.name.trim().slice(0, MAX_SECTION_NAME) : "";
    if (!name) continue;
    let id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || usedIds.has(id)) id = makeSectionId(usedIds);
    usedIds.add(id);
    const slideIds = Array.isArray(raw.slideIds)
      ? (raw.slideIds as unknown[])
          .map((slideId) => (typeof slideId === "string" ? slideId : ""))
          .filter((slideId) => validSlideIds.has(slideId) && !usedSlideIds.has(slideId))
      : [];
    for (const slideId of slideIds) usedSlideIds.add(slideId);
    sections.push({ id, name, slideIds });
  }
  return sortSectionSlideIds(sections, slides);
}

function makeSectionId(used: Set<string>): string {
  let id = "";
  do {
    id = `sec_${Math.random().toString(36).slice(2, 10)}`;
  } while (used.has(id));
  return id;
}

/** 下一节默认名称：`节 N`（N 从 1 开始，跳过已用名称）。 */
export function nextSectionName(deck: DeckContent): string {
  const used = new Set((deck.sections ?? []).map((section) => section.name));
  let index = (deck.sections?.length ?? 0) + 1;
  while (used.has(`节 ${index}`)) index += 1;
  return `节 ${index}`;
}

/** 新建节（可选把若干页移入；不传 slideIds 时创建空节）。 */
export function createSection(deck: DeckContent, slideIds: string[] = [], name?: string): DeckSection[] {
  const sections = normalizeSectionList(deck.sections, deck.slides);
  if (sections.length >= MAX_SECTIONS) return sections;
  const id = makeSectionId(new Set(sections.map((section) => section.id)));
  const section: DeckSection = {
    id,
    name: (name ?? nextSectionName(deck)).trim().slice(0, MAX_SECTION_NAME) || nextSectionName(deck),
    slideIds: [],
  };
  const next = [...sections, section];
  return moveSlidesToSection(deck, next, id, slideIds);
}

/** 重命名节；空名 / 找不到节时返回原数组（不修改已有数据）。 */
export function renameSection(deck: DeckContent, sectionId: string, name: string): DeckSection[] {
  const sections = normalizeSectionList(deck.sections, deck.slides);
  const trimmed = name.trim().slice(0, MAX_SECTION_NAME);
  if (!trimmed) return sections;
  let changed = false;
  const next = sections.map((section) => {
    if (section.id !== sectionId || section.name === trimmed) return section;
    changed = true;
    return { ...section, name: trimmed };
  });
  return changed ? next : sections;
}

/** 删除节：节内页被释放回「未分节」（不删除任何页）。 */
export function deleteSection(deck: DeckContent, sectionId: string): DeckSection[] {
  return normalizeSectionList(deck.sections, deck.slides).filter((section) => section.id !== sectionId);
}

function moveSlidesToSection(deck: DeckContent, sections: DeckSection[], sectionId: string, slideIds: string[]): DeckSection[] {
  const wanted = new Set(slideIds.filter((slideId) => deck.slides.some((slide) => slide.id === slideId)));
  // 从所有节（含目标节）移除这些页，再把它们并入目标节，避免清空目标节原有成员。
  const next = sections.map((section) => ({
    ...section,
    slideIds: section.slideIds.filter((slideId) => !wanted.has(slideId)),
  }));
  const target = next.find((section) => section.id === sectionId);
  if (target) {
    const order = new Map(deck.slides.map((slide, index) => [slide.id, index]));
    target.slideIds = [...target.slideIds, ...wanted].sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
  }
  return sortSectionSlideIds(next, deck.slides);
}

/**
 * 把页分配到某节（`sectionId = null` 表示移出分节、回到未分节组）。
 * 同一页从原节移除；目标节按 deck 页序排列 slideIds。
 */
export function assignSlideToSection(deck: DeckContent, slideId: string, sectionId: string | null): DeckSection[] {
  const sections = normalizeSectionList(deck.sections, deck.slides);
  if (!deck.slides.some((slide) => slide.id === slideId)) return sections;
  if (!sectionId) {
    return sortSectionSlideIds(
      sections.map((section) => ({ ...section, slideIds: section.slideIds.filter((id) => id !== slideId) })),
      deck.slides,
    );
  }
  if (!sections.some((section) => section.id === sectionId)) return sections;
  return moveSlidesToSection(deck, sections, sectionId, [slideId]);
}

/**
 * 在当前节内上移 / 下移一页（保持整稿页序同步）：与「同节相邻页」交换整稿位置。
 * 没有同节相邻页时返回 null（调用方可禁用按钮）。
 */
export function moveSlideInSection(deck: DeckContent, slideId: string, direction: -1 | 1): DeckSectionPatch | null {
  const group = sectionGroups(deck).find((entry) => entry.slides.some((item) => item.slide.id === slideId));
  if (!group) return null;
  const position = group.slides.findIndex((item) => item.slide.id === slideId);
  const targetPosition = position + direction;
  if (position < 0 || targetPosition < 0 || targetPosition >= group.slides.length) return null;
  const currentIndex = group.slides[position].index;
  const targetIndex = group.slides[targetPosition].index;
  const slides = [...deck.slides];
  const [moved] = slides.splice(currentIndex, 1);
  slides.splice(targetIndex, 0, moved);
  return { slides, sections: sortSectionSlideIds(deck.sections, slides) };
}

/** 分节摘要（列表/提示文本用）：`2 节 · 未分节 3 页`。 */
export function sectionSummary(deck: DeckContent): string {
  const groups = sectionGroups(deck);
  if (!groups.length) return "无分节";
  const named = groups.filter((group) => group.id !== DEFAULT_SECTION_ID);
  const rest = groups.find((group) => group.id === DEFAULT_SECTION_ID);
  const parts = named.map((group) => `${group.name} ${group.slides.length} 页`);
  if (rest) parts.push(`${DEFAULT_SECTION_NAME} ${rest.slides.length} 页`);
  return parts.join(" · ");
}
