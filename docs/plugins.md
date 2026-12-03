# 插件系统（Plugin SDK）

> 状态：与 v0.7 代码一致。信息源清单见 [`sources.md`](./sources.md)；自进化见 [`evolution.md`](./evolution.md)。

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
| `tools` | 工具：`name` / `label` / `description` / JSON Schema / `risk` / `execute` |
| `workerInstructions` | 只注入「用到这个插件的 worker」的提示词片段 |
| `chatHint` | 启用后加到对话系统提示的一行能力说明 |
| `test` | 「测试连接」按钮调用的健康检查 |
| `onTick` | 常驻循环（自进化）；由控制面 tick 调用，插件自己控制节奏 |
| `onConfigChanged` | 配置/开关变化后的联动（飞书 watcher 重启等） |

核心工具（`remember`、`notify_user`、`read_file`、`list_files`、`web_fetch`、`web_search`、`citations_lookup`、`github_search_code`、`arxiv_search`、飞书工具）由工具网关实现，插件清单只声明元数据；来源类插件自己的工具（日历、微信、支付宝）把 `execute` 直接实现在插件模块里。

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
3. 加测试：纯解析函数单独测；`tests/plugins.test.ts` 的通用约束（工具不重名、来源归属、权限、提示词隔离）会自动覆盖新插件。
4. `npm run typecheck && npm test`。

**约束**：不要新增 npm 依赖；凭据只放插件配置（写进 `data/users/<name>/config.json`）；插件工具不要在 worker 进程里跑（worker 只通过网关请求）；所有对外网络请求走 `server/plugins/http-kit.ts` 的 `pluginRequestText` / `pluginRequestJson`（统一 SSRF、超时与退避重试）。

## 5. 插件页（UI）

左侧栏「插件」→ 主界面按 来源 / 通道 / 能力 / 常驻任务 / 内置 分组展示所有插件：

- 开关：启用/停用（核心插件显示「内置 · 常显」）。
- 配置：按 manifest 字段自动生成表单；密码字段显示「已保存（留空则不修改）」。
- 测试连接：调用插件 `test`（飞书走真实 API 校验）。
- 添加来源：来源类插件可直接创建来源实例；推送类插件创建后显示回调地址与 token。
- 工具权限：逐个工具开关 + 风险标签（只读 / 写入 / 对外 / 危险）。

后端接口：`GET /api/plugins`、`PATCH /api/plugins/:id`、`POST /api/plugins/:id/test`、`POST /api/plugins/:id/sources`。
