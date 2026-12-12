import { findSkill } from "./catalog.js";
import type { Workbench, WorkbenchScenario, WorkbenchSkill } from "./types.js";

function resolveSkills(skillIds: string[], extraSkills?: WorkbenchSkill[]): WorkbenchSkill[] {
  const byId = new Map((extraSkills ?? []).map((s) => [s.id, s]));
  return skillIds
    .map((id) => findSkill(id) ?? byId.get(id))
    .filter((skill): skill is WorkbenchSkill => Boolean(skill));
}

/**
 * The workbench is the same agent loop as chat/tasks; this prompt only adds the
 * role, selected skills and delivery contract. Keeping it here (rather than in
 * a database column) makes every run reproducible and reviewable.
 */
export function buildWorkbenchInstruction(input: {
  workbench: Workbench;
  scenario: WorkbenchScenario;
  prompt: string;
  skillIds: string[];
  extraSkills?: WorkbenchSkill[];
}): string {
  const { workbench, scenario, prompt, skillIds, extraSkills } = input;
  const skills = resolveSkills(skillIds, extraSkills);
  const deliverable =
    scenario.artifactKinds.includes("docx") || scenario.artifactKinds.includes("markdown")
      ? "优先输出结构完整的 Markdown（标题层级、表格、清单），以便直接保存为文档/网页/演示。"
      : "优先输出结构化的 Markdown 或表格数据。";
  return [
    `你正在 Heron 工作台「${workbench.name}」中执行任务。`,
    `专业场景：${scenario.name}（${scenario.category}）。`,
    `场景说明：${scenario.description}`,
    `工作台要求：${workbench.instructions || scenario.instructions}`,
    skills.length ? `本次启用的技能：\n${skills.map((skill) => `- ${skill.name}：${skill.prompt}`).join("\n")}` : "",
    `用户任务：\n${prompt}`,
    "交付要求：",
    "1. 先给出结论/摘要，再展开依据；明确区分事实、推断和建议。",
    "2. 涉及数字、法规、研究结论时注明来源与日期；找不到来源时写“未核实”，不要编造。",
    "3. 给出可执行的下一步；确实需要用户补充信息时，列出最少必要的问题。",
    `4. ${deliverable}`,
    "5. 不要输出与任务无关的寒暄；不要声称执行过你没有执行的操作。",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Injected into the chat system prompt when the conversation belongs to a
 * workbench. The user's message stays the task; this block supplies the role,
 * working preferences and delivery contract for that specific workspace.
 */
export function buildWorkbenchChatContext(input: {
  workbench: Workbench;
  scenario: WorkbenchScenario;
  skillIds: string[];
  extraSkills?: WorkbenchSkill[];
}): string {
  const { workbench, scenario, skillIds, extraSkills } = input;
  const skills = resolveSkills(skillIds, extraSkills);
  return [
    "当前处于「工作台」模式。这是该工作台的专属对话，不是普通首页对话。",
    `工作台：「${workbench.name}」`,
    `专业场景：${scenario.name}（${scenario.category}）`,
    `场景说明：${scenario.description}`,
    `工作要求：${workbench.instructions || scenario.instructions}`,
    skills.length ? `启用技能：${skills.map((skill) => `${skill.name}（${skill.prompt}）`).join("；")}` : "",
    "对话规则：",
    "- 以这个岗位的身份和标准回答；先给结论，再给依据和可执行的下一步。",
    "- 重要数字、法规、研究结论注明来源；缺失信息写“未核实”，不要编造。",
    "- 需要交付文档、表格、演示或网页时，用结构清晰的 Markdown 输出，并提醒用户可以保存为产物。",
    "- 不要执行与当前工作台无关的监控、插件或系统配置任务；用户明确要求时再切换。",
  ]
    .filter(Boolean)
    .join("\n");
}
