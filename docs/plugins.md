# 插件系统（Plugin SDK）

> 参见[架构图](./design/heron-agent-architecture.svg)、[信息源清单](./sources.md)和[自进化](./evolution.md)。

## 1. 为什么是插件

Heron 是 personal agent：能力会越来越多，但**每个 worker 的上下文必须保持小而专**。所以每个能力被收成一个插件：

- **一个插件 = 一个关注点**：一个来源（arXiv、日历、微信…）、一个通道（飞书、Webhook）、一组工具（网页/引用），或一个常驻循环（自进化）。
- **热插拔**：在左侧「插件」页打开/关闭、改配置、改工具权限，立刻生效，不重启控制面。
- **上下文隔离**：worker 只拿到「自己这条任务所用插件」的工具和提示词片段。一个处理 arXiv 论文的 worker 看不到支付宝或飞书的系统指令。
- **统一边界**：所有工具调用仍然经过同一个工具网关——凭据不出控制面、逐次审计、预算护栏、SSRF 防护不变。

这与字节「小豆」的 connector/插件思路一致：用户授权后，agent 在执行任务时按需调用对应应用的插件，而不是把所有应用塞进同一个上下文。

## 2. 插件能提供什么

`PluginManifest`（`server/plugins/types.ts`）：

| 字段 | 作用 |
|---|---|
| `id` / `name` / `description` / `icon` / `category` / `version` | 目录信息；分类为 `source` / `channel` / `capability` / `always-on` / `core` |
| `defaultEnabled` / `locked` | 默认开关；`locked` 的核心插件不可关闭 |
| `fields` | 插件级配置（凭据、目录、间隔…），自动生成设置表单；`secret: true` 的字段永远不会经 API 明文返回 |
| `source` | 来源定义：可创建的 `types`、观测方式 `poll`/`push`、`sourceFields`、以及轮询适配器 `fetch` |
| `tools` | 工具定义包含 `name` / `label` / `description` / JSON Schema / `risk` / `execute`，可选 `keywords` 用于本地匹配 |
| `workerInstructions` | 只注入「用到这个插件的 worker」的提示词片段 |
| `chatHint` | 对话中的能力提示。按需发现时按首批匹配工具选择插件提示 |
| `test` | 「测试连接」按钮调用的健康检查 |
| `onTick` | 常驻循环（自进化）；由控制面 tick 调用，插件自己控制节奏 |
| `onConfigChanged` | 配置/开关变化后的联动（飞书 watcher 重启等） |

插件维护自己的领域逻辑。例如 `arxiv_search` 由 arXiv 插件执行，`github_search_code` 由 GitHub 代码检索插件（`research`）执行。文件、记忆、通知、网页抓取和部分飞书操作仍由网关处理。网关统一核对调用范围、预算和执行回执。

### 自由对话的工具发现

1. Heron 先按本轮任务和开关筛出可用的对话工具。超过 18 个候选时，[发现逻辑](../server/tool-discovery.ts)从中选出至多 12 个相关或常用工具，并加入保留名称 `tool_search`。明确的办公请求可额外保留办公操作。工作台、专项监控和定时任务沿用各自的工具范围。
2. 首次匹配使用工具名、插件 ID、显示名称、标签和 `keywords`。插件作者可写 `keywords: "论文 文献 paper"`，以空格分隔常见说法。关键词仅供本地检索，不进入工具参数。缺少关键词的工具仍可按名称或目录查找。
3. `tool_search` 接受 `query` 和从 1 开始的可选 `page`，每页 6 项。精确工具名只匹配该工具，普通查询还会匹配描述。`{"query":"*","page":2}` 仅浏览目录第二页。搜索不调用外部服务，也不执行业务工具。
4. [DSH 适配器](../server/harness.ts)通过 `AgentToolRegistry` 更新当前 Agent 的可见名称。新增定义从下次模型请求起生效，同一批次无法直接调用刚找到的工具。已有定义尽量保持顺序，新一轮用户消息重新选择。

按需加载的对象是发给模型的工具定义。插件代码仍在本地注册。搜索只在本轮授权内进行，执行前复查开关和对象权限。尚未满足前置条件的操作（如必须先取得工作簿 ID 的写入）不能通过搜索提前启用。

首批排序会降低「在线」「本地」「公开」等泛词的影响。较长的请求已有明确匹配时，会过滤只命中一个弱关键词的候选。候选较多时，先考虑每个插件的前三个匹配，再用剩余候选补足名额。用户点名、完整关键词和符合条件的追问工具可直接进入优先队列。按《标题》找材料时，可优先用跨应用搜索核对原题。详见[隐含意图与跨插件检索测试](../test/reports/v1.2.0/tool-discovery-20261230/RESULTS.md)。

简短追问通常参考上一条助手消息。遇到「还是那个论坛」「回到最初的方案」或只整理前文的要求时，最多回看同一会话最近 12 条消息，优先考虑至多 4 个成功使用、本轮仍获准的只读工具名。发现时不复用参数或执行结果。纯整理请求会减少无关工具，并提示模型直接答复。这条提示不能替代执行权限控制。

为提高前缀缓存复用率，Heron 把 `tool_search` 和入选的常用工具放在前面，补搜结果按发现顺序追加。工具列表只要发生变化，即使仅在末尾增加一项，后面的对话历史也可能需要重新计算。历史文本在 24,000 字符预算内保留，超出时才尝试折叠较早消息并应用滑动窗口。详见[外部数据源实测和缓存对照](../test/reports/v1.2.0/external-discovery-20261230/RESULTS.md)。

### 多轮状态与交付前检查

自由对话的[状态提取](../server/conversation-state.ts)按需检查当前会话最近 24 条消息。用户明确改动的数量、取消的币种和预算与外部证据分开记录。显式切换任务后重新计算。状态摘录只用于当前请求，不写入长期画像。模型仍能看到正常对话历史，摘录不能代替用户的完整要求。

回执字段仅取自当前仍获准、执行成功的读取。现有解析覆盖汇率金额、包版本、模型标识和日期与降水概率。核对目录信息时，标题或署名只能支持相应字段。旧回复中自行设计的问题和建议不能当成来源原话。

[DSH 执行适配](../server/harness.ts)会对部分只读答复检查旧数量、预算差额和可疑来源归因。发现风险时，最多再生成一次，修订时关闭工具并禁止执行。对已发生写操作的轮次不做这类重试。复核属于启发式检查，仍可能遗漏错误。工作台和后台执行沿用各自的交付路径。详见[整段对话重复测试](../test/reports/v1.2.0/conversation-state-20261230/RESULTS.md)。

## 3. 一次任务怎么拿到最小能力

```
task.sourceId → 来源插件
monitor.tools（未设置 = 所有已启用插件的工具）
       ↓
PluginService.allowedToolNames()      # 停用插件/关闭的工具被剔除
       ↓
Payload.toolSpecs（只有名字/schema/描述）
Payload.allowedTools
+ 来源插件的 workerInstructions（通常只此一份）
       ↓
worker 进程：finish_task + 这些工具 → 每次调用经 Tool Gateway
```

- **停用即生效**：停用某个插件后，下一轮 tick 不再观测它的来源，未来 worker 的能力清单里不再出现它的工具；正在跑的那一条允许跑完。
- **来源保留**：停用插件不会删用户配置的来源、事件、任务历史；重新打开继续用。
- **权限双闸门**：插件级开关 + 工具级开关（`tools` 映射）。两者都打开，工具才可能进入 bundle。
- **审计**：被插件/权限拒绝的调用同样写 `tool_calls`（`denied`）。

## 4. 写一个新插件

```ts
// server/plugins/builtin/example.ts
import type { PluginManifest } from "../types.js";

export const examplePlugin: PluginManifest = {
  id: "example",
  name: "示例应用",
  description: "一句话说明它让 Heron 多会做什么。",
  icon: "🧪",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "为什么用户会想打开它。",
  setupHint: "需要用户填什么（去哪拿 key / 目录）。",
  fields: [
    { key: "apiKey", label: "API Key", type: "password", secret: true, required: true },
  ],
  source: {
    types: ["example"],
    label: "示例来源",
    description: "一个来源实例代表什么。",
    observe: "poll",
    sourceFields: [{ key: "target", label: "目标", type: "text", required: true }],
    fetch: async ({ source, config }) => [{ externalId: "id", title: "…", url: "https://…" }],
  },
  tools: [
    {
      name: "example_lookup",
      label: "查询示例",
      description: "模型什么时候该用它、返回什么。",
      risk: "read",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      async execute(context, args) {
        // context.store / context.config 可用；网络请走 ../../net.js 的安全抓取
        return { content: [{ type: "text", text: `结果：${String(args.query ?? "")}` }] };
      },
    },
  ],
  workerInstructions: "处理这个来源的任务时，告诉模型它需要知道的领域规则（2–3 句）。",
  chatHint: "可以查询示例数据。",
};
```

然后：

1. 在 `server/plugins/registry.ts` 的 `BUILTIN_PLUGINS` 里加 import + 一行。
2. 需要来源类型时，把新 `SourceType` 加进 `server/types.ts` 的联合类型（`web/src/types.ts` 同步）。
3. `npm run typecheck:app && npm run build` 确认类型与构建通过（回归测试由维护者在内部 QA 树运行）。

**约束**：不要新增 npm 依赖；凭据只放插件配置（写进 `data/users/<name>/config.json`）；插件工具不要在 worker 进程里跑（worker 只通过网关请求）；所有对外网络请求走 `server/plugins/http-kit.ts` 的 `pluginRequestText` / `pluginRequestJson`（统一 SSRF、超时与退避重试）。

## 5. 插件页（UI）

左侧栏「插件」→ 主界面按 来源 / 通道 / 能力 / 常驻任务 / 内置 分组展示所有插件：

- 开关：启用/停用（核心插件显示「内置 · 常显」）。
- 配置：按 manifest 字段自动生成表单；密码字段显示「已保存（留空则不修改）」。
- 测试连接：调用插件 `test`（飞书走真实 API 校验）。
- 添加来源：来源类插件可直接创建来源实例；推送类插件创建后显示回调地址与 token。
- 工具权限：逐个工具开关 + 风险标签（只读 / 写入 / 对外 / 危险）。

后端接口：`GET /api/plugins`、`PATCH /api/plugins/:id`、`POST /api/plugins/:id/test`、`POST /api/plugins/:id/sources`。
