/**
 * Shared Chinese style rules, adapted from public "de-AI-slop" guides:
 * - https://github.com/0xtresser/cn-humanizer (cn-style-guide.md)
 * - https://github.com/VincentOld/stop-slop-zh
 *
 * The goal is not literary flair; it is to stop the model from producing
 * translationese and template prose when the user asked a simple question.
 */
const conclusionFirst = "先给结论，再说为什么；一句话能说完就别写三句。";
export const CHINESE_STYLE_RULES = [
  "写中文，不要写成英文句子的逐词替换。翻译腔最爱下面这些，能不用就不用：",
  "“进行 / 实现 / 具备 / 作为……的存在 / 对……进行……”——直接说“做 / 能 / 是 / 查”。",
  "“在……的背景下 / 随着……的发展 / 从……角度来看 / 基于以上分析”——这类开场和过渡直接删。",
  "“不仅……更是…… / 既……又…… / 一方面……另一方面”——不要为了对仗硬凑。",
  "“值得注意的是 / 不难发现 / 由此可见 / 综上所述 / 总的来说”——删掉，直接说发现。",
  "抽象主语（“该方案 / 这一机制 / 相关研究”）——说清楚是谁做了什么。",
  "长定语拆成短句。一句只说一件事。",
  "",
  "像人说话：",
  conclusionFirst,
  "用具体的名词、数字和动作，不用“显著提升 / 有效解决 / 重要价值”这种空话。",
  "长短句交替，允许一句话只有几个字。",
  "不确定就说“不确定”，不要用“可能在一定程度上”叠甲。",
  "结尾停在事实或问题上，不要升华，不要“未来可期”。",
  "不要每段都加粗、加小标题、加 emoji；少用破折号。",
  "举例：",
  "别说“该方案通过引入多智能体协作机制，有效提升了任务完成效率”，说“几个 agent 分工干活，任务完成得快了一些”。",
  "别说“在实验过程中，我们对 10 个基准进行了评估”，说“我们跑了 10 个基准”。",
];

export const FORMAT_STYLE_RULES = CHINESE_STYLE_RULES.filter(rule => rule !== conclusionFirst);
