import { findSkill } from "./catalog.js";
import type { Workbench, WorkbenchScenario, WorkbenchSkill } from "./types.js";
import { replyFormat } from "../reply-format.js";

// Only the current request can constrain presentation. These rules never
// grant a tool or change the output contract. Discard quoted examples.
export function hasExplicitLayout(request = "") {
  const direct = request
    .replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*(?:`{3,}|~{3,})[^\n]*|(?![\s\S]))|^[ \t]*>[^\n]*/gm, "")
    .replace(/“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|`[^`\n]+`/g, " ")
    .replace(/\*\*/g, "");
  if (/(?:仅供参考|格式不限|格式自定|不限格式|自由发挥|照常使用工作台模板|使用默认格式)/.test(direct)) return false;
  if (replyFormat(direct)) return true;
  // Require a deliverable or a whole-response limit. A quoted length,
  // field budget, sample output or input file alone does not qualify.
  return direct.split(/[。！？；;\n]/).some(line => {
    if (/(?:示例|举例|原话|引用如下|模板如下|不要只|不用只|不必只|不要仅|取消|无需按|不按|假设|比如|例如|假如|原文[：:]|样例|不要输出|无需输出|禁止输出)/.test(line)) return false;
    return /(?:输出|交付|写成|用|提供|生成|回复)[^，,:：]{0,14}Markdown[^，,]{0,10}[（(][^）)]{0,24}\d{2,5}\s*(?:[–—~-]\s*\d{2,5}\s*)?字/i.test(line) ||
      /(?:^|[，,：:、\s.)）])(?:请|最终回复)?(?:只|仅)(?:需要?|允许)?(?:输出|返回|回复|给出|保留|提交|交付|写出)\s*(?:《|一[份个张条封段篇行]?|[0-9]+[个条行项]|以下|下列|指定|正文|结果|结论|表格|列表|清单|报告|译文|答案|字段|标题|(?:纯)?文本|纯\s*JSON|JSON|CSV|Markdown|SQL|HTML|YAML|代码)/i.test(line) ||
      /(?:严格按|必须按|按以下|按如下|按下列)[^，,。\n]{0,18}(?:结构|格式|顺序|章节|部分|字段|列名|表头)[^，,。\n]{0,8}(?:输出|返回|交付|回复|撰写|编排)/.test(line) ||
      /(?:^|[，,：:\s])(?:正文|全文|总长|总字数|报告|回复|答复|整篇|整份报告|(?:中文\s*)?Markdown)[ ，,]*(?:请|控制在)?\s*(?:≤|<=|不超过|最多|限于|限)\s*\d{2,5}\s*(?:字|个字符)/i.test(line) ||
      /(?:^|[，,：:\s])(?:请|直接)?(?:输出|交付|回复|生成|给出)\s*(?:一[份张个篇])?\s*(?:中文\s*)?Markdown\s*(?:[（(：:]|[^，,]{1,10}[：:]|[，,]\s*(?:≤|不超过|最多)\s*\d{2,5}\s*字)/i.test(line) ||
      /^\s*(?:output|return|respond with)\s+(?:only\s+(?:a\s+)?(?:JSON|CSV|Markdown|HTML|YAML|the\s+(?:table|translation|answer))\b|(?:JSON|CSV|Markdown|HTML|YAML)\s+only\b)/i.test(line);
  });
}

// For a specified layout the default skills guide verification, without
// asking for competing deliverables. Keep custom instructions verbatim.
const skillChecks = new Map<string, string>([
  ["summary","核对要点、出处和不确定项"],
  ["document","区分事实、推断和建议，保留指定层级"],
  ["outline","核对章节顺序与覆盖范围"],
  ["email","核对收发双方、时间与诉求，区分催办、实际升级和处理建议"],
  ["review","核对风险依据。排序时用同一标准复核顺序和落选项"],
  ["meeting","核对决议、责任人和时限，不把猜测当决议"],
  ["plan","核对依赖、责任、验收条件和风险"],
  ["code","检查假设、边界、错误处理、测试和回滚"],
  ["data-analysis","核对数据口径、缺失值和复算结果，不把相关性当因果"],
  ["spreadsheet","核对表头、字段类型与异常值"],
  ["fact-check","逐条核对原文、日期与来源，标明未核实项"],
  ["translate","对照原文逐段核查遗漏、增译和术语一致性，标明歧义"],
  ["slides","核对每页论点与来源"],
  ["webpage","检查移动端和打印效果，禁用外部脚本"],
  ["visual-brief","核对受众、平台规格和验收要求"],
  ["roleplay","只演指定角色，不替用户回答"],
]);

function formattedSkills(skills: WorkbenchSkill[]) {
  return skills.map(skill => {
    const check = findSkill(skill.id) === skill && skillChecks.get(skill.id);
    return check ? { ...skill, prompt: check } : skill;
  });
}

const layoutRule = "遵守本次指定的结构、顺序、字段、数量和篇幅。技能用于核对内容，不额外添加章节或模板。";

function resolveSkills(skillIds: string[], extraSkills?: WorkbenchSkill[]): WorkbenchSkill[] {
  const byId = new Map((extraSkills ?? []).map((s) => [s.id, s]));
  return skillIds
    .map((id) => findSkill(id) ?? byId.get(id))
    .filter((skill): skill is WorkbenchSkill => Boolean(skill));
}

/**
 * Keep the legacy instruction for an open brief. For a specific layout the
 * caller stores the request alone and binds the role at worker dispatch.
 */
export function buildWorkbenchInstruction(input: {
  workbench: Workbench;
  scenario: WorkbenchScenario;
  prompt: string;
  skillIds: string[];
  extraSkills?: WorkbenchSkill[];
}): string {
  const { workbench, scenario, prompt, skillIds, extraSkills } = input;
  if (hasExplicitLayout(prompt)) return prompt;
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
  scheduled?: boolean;
  useDefaults?: boolean;
  constrained?: boolean;
  workbench: Workbench;
  scenario: WorkbenchScenario;
  skillIds: string[];
  extraSkills?: WorkbenchSkill[];
}): string {
  const { workbench, scenario, skillIds, extraSkills } = input;
  const selected = resolveSkills(skillIds, extraSkills);
  const skills = input.constrained || (input.scheduled && !input.useDefaults) ? formattedSkills(selected) : selected;
  // A background run publishes its own deliverables. Interactive save and
  // presentation defaults can conflict with the schedule's output rules.
  if (input.scheduled) return [
    `工作台：「${workbench.name}」 专业场景：${scenario.name}（${scenario.category}）`,
    `工作要求：${workbench.instructions || scenario.instructions}`,
    ...skills.map(skill => `${skill.name}：${skill.prompt}`),
    input.useDefaults ? "按工作台模板交付。" : "技能只辅助复核，按任务指定的结构、顺序和字段交付。",
    "重要数字、法规和研究结论注明来源，缺失信息写“未核实”。",
    "仅使用本次列出的工具。缺少能力时说明限制，不能自行扩大权限。",
  ].join("\n");
  return [
    "当前处于「工作台」模式。这是该工作台的专属对话，不是普通首页对话。",
    `工作台：「${workbench.name}」`,
    `专业场景：${scenario.name}（${scenario.category}）`,
    `场景说明：${scenario.description}`,
    `工作要求：${workbench.instructions || scenario.instructions}`,
    skills.length ? `启用技能：${skills.map((skill) => `${skill.name}（${skill.prompt}）`).join("；")}` : "",
    "对话规则：",
    input.constrained ? "- " + layoutRule : "- 以这个岗位的身份和标准回答；先给结论，再给依据和可执行的下一步。",
    "- 重要数字、法规、研究结论注明来源；缺失信息写“未核实”，不要编造。",
    input.constrained ? "" : "- 需要交付文档、表格、演示或网页时，用结构清晰的 Markdown 输出，并提醒用户可以保存为产物。",
    "- 仅使用本次列出的工具。超出范围时说明缺少的能力，建议用户切换工作台或回到普通对话，不能自行扩大权限。",
  ]
    .filter(Boolean)
    .join("\n");
}
