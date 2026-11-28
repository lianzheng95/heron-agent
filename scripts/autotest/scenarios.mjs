/**
 * Scenario bank for the automated end-to-end test.
 *
 * Every message below is a real user request sent through /api/chat to the
 * running app. Nothing here contains expected answers: the transcript, tool
 * calls and traces are whatever the configured model + harness actually
 * produced.
 */

export function buildScenarios(ctx) {
  const monitorA = ctx.monitors[0]?.name ?? "办公智能体：框架设计与评测";
  const monitorB = ctx.monitors[1]?.name ?? monitorA;
  const sourceNames = ctx.sources.map((source) => source.name).join("、") || "arXiv";

  return [
    {
      id: "status-review",
      title: "现状盘点",
      turns: [
        { text: `先说说你现在盯着哪几个源、各自在追什么。当前来源有：${sourceNames}。`, expectsTool: true },
        { text: "最近这批结果里，哪些和办公智能体相关？只讲你查到的事实。", expectsTool: true },
        { text: "挑一条最值得看的，给我链接和一句话理由。", expectsTool: false },
        { text: "这条的实验部分具体说了什么？原文没写就说没写。", expectsTool: false },
        { text: "如果我想让它以后多抓评测类论文，你会改哪里？", expectsTool: false },
        { text: "先别改，把建议压缩成三句话。", expectsTool: false },
      ],
    },
    {
      id: "source-content",
      title: "源与内容",
      turns: [
        { text: "现在 arXiv 源里最新拉到的几篇是什么？", expectsTool: true },
        { text: "其中和评测最相关的是哪篇？为什么？", expectsTool: false },
        { text: "它用了哪些基准？主要数字是多少？", expectsTool: false },
        { text: "跟另一条办公场景的结果比，差别在哪？", expectsTool: false },
        { text: "用一句话告诉我该不该读。", expectsTool: false },
        { text: "把这条结果的 ID 记下来，我稍后要问。", expectsTool: true },
      ],
    },
    {
      id: "pacing-cost",
      title: "节奏与成本",
      turns: [
        { text: "现在每个关注任务多久跑一次、一次最多几条？", expectsTool: true },
        { text: "按现在设置，一天最多花多少钱？", expectsTool: true },
        { text: `把「${monitorA}」的单批上限改成 3。`, expectsTool: true },
        { text: "改完之后单批和每天的成本上限是多少？", expectsTool: true },
        { text: "改回 5。", expectsTool: true },
        { text: "确认现在的配置和成本。", expectsTool: true },
      ],
    },
    {
      id: "inbox-flow",
      title: "收件箱与流转",
      turns: [
        { text: "收件箱里现在有多少条？分别是哪来的？", expectsTool: true },
        { text: "有没有还没分派给关注任务的？", expectsTool: true },
        { text: `把收件箱里最新一条来自 arXiv 办公智能体的条目分给「${monitorB}」。`, expectsTool: true },
        { text: "分派后它会按什么节奏处理？", expectsTool: true },
        { text: "处理完的结果在哪看？", expectsTool: false },
        { text: "如果以后想批量分派，你会怎么做？", expectsTool: false },
      ],
    },
    {
      id: "cost-health",
      title: "成本与运行",
      turns: [
        { text: "今天到现在花了多少钱？", expectsTool: true },
        { text: "最近哪次运行最贵？贵在哪？", expectsTool: true },
        { text: "有失败或超时的运行吗？", expectsTool: true },
        { text: "失败原因是什么？不要猜。", expectsTool: true },
        { text: "下次怎么避免同类失败？", expectsTool: false },
        { text: "用两句话总结系统现在的健康状态。", expectsTool: true },
      ],
    },
    {
      id: "profile-memory",
      title: "记忆与偏好",
      turns: [
        { text: "你现在记得我哪些长期偏好？", expectsTool: true },
        { text: "其中有没有只属于某一次任务的参数？如果有，指出来。", expectsTool: true },
        { text: "记住：我做办公智能体评测，主要看基准和失败分析。", expectsTool: true },
        { text: "把这条写进画像的「关注领域」。", expectsTool: true },
        { text: "再确认一次画像里现在有什么。", expectsTool: true },
        { text: "如果以后我说「写 300 字」，这算画像还是任务要求？", expectsTool: false },
      ],
    },
  ];
}
