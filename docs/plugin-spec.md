# 插件规格设计（Plugin Spec）

> 状态：Draft v0.5 · 2026-11-25
> 关联：[`architecture.md`](./architecture.md) §7 / §13 · [`source-spec.md`](./source-spec.md) · [`task-spec.md`](./task-spec.md) · [`capability-catalog.md`](./capability-catalog.md)

插件是本产品的扩展单元：**Source（持续观测源）、Tool（模型可调用的能力）、Channel（交付渠道）** 都通过同一套接口接入。

**Source 只提供"从哪来 + 能用什么工具"；用户意图来自 Chat/Memory，模型组合 Tools。** 插件不定义固定任务。

---

## 1. 设计目标

1. **Source 插件可实例化。** 一个 `rss` 插件可以创建多个 source（每个博客一个）；一个 `arxiv` 插件可以创建多个查询。
2. **Tool 是独立能力。** `arxiv.search`、`citations.lookup`、`github.search_code` 等工具可以由不同插件提供，被任意 Source 的 allowlist 引用。
3. **执行单元只带自己的工具。** Source 的 `tools.allow` 决定该 source 的 Task Item 能调用什么；Execution Unit 看不到其他工具。
4. **安装/配置简单。** `ao plugin add <pkg>` 或 UI；配置表单由 schema 自动生成。
5. **能力显式声明。** 安装时展示：密钥、网络域、工具、渠道。
6. **故障隔离。** 单个 source/tool 崩溃不影响其他；可重试、禁用、看日志。
7. **信任边界诚实。** v1 插件与 runtime 同进程，安装 = 信任代码；不假装是沙箱。

---

## 2. 插件包结构

```
@scope/alwayson-plugin-arxiv/
├─ package.json
├─ alwayson.plugin.json
├─ dist/index.js
└─ README.md
```

`package.json`：

```json
{
  "name": "@scope/alwayson-plugin-arxiv",
  "version": "0.1.0",
  "type": "module",
  "main": "dist/index.js",
  "peerDependencies": { "@alwayson/plugin-sdk": "^0.1.0" },
  "alwayson": { "manifest": "alwayson.plugin.json" }
}
```

- ESM only；Node 22+。
- `@alwayson/plugin-sdk` 由 host 注入，避免重复打包。

---

## 3. Source 插件 Manifest

```json
{
  "schemaVersion": 1,
  "id": "arxiv",
  "name": "arXiv",
  "version": "0.1.0",
  "description": "按分类/关键词持续观测 arXiv 新论文",
  "engines": { "alwayson": ">=0.1.0" },
  "entry": "dist/index.js",
  "icon": "icon.svg",

  "capabilities": { "source": true, "tools": true },

  "source": {
    "observeModes": ["scan"],
    "connectionSchema": {
      "type": "object",
      "required": ["categories"],
      "properties": {
        "categories": { "type": "array", "items": { "type": "string" } },
        "keywords": { "type": "array", "items": { "type": "string" } }
      }
    },
    "defaultObserve": { "mode": "auto", "lookbackHours": 24 },
    "description": "arXiv cs 分类的新论文；适合跟踪论文与技术进展。",
    "defaultTools": ["arxiv.search", "arxiv.get", "citations.lookup", "github.search_code", "web.fetch"],
    "outputDefaults": { "language": "zh-CN", "maxSummaryChars": 300, "notify": "high" },
    "defaultPriority": 7
  },

  "tools": [
    {
      "name": "search",
      "description": "按分类/关键词/时间窗搜索 arXiv，返回论文元数据列表",
      "risk": "read",
      "inputSchema": {
        "type": "object",
        "required": ["query"],
        "properties": {
          "query": { "type": "string" },
          "categories": { "type": "array", "items": { "type": "string" } },
          "limit": { "type": "integer", "default": 20 }
        }
      }
    },
    {
      "name": "get",
      "description": "读取某篇 arXiv 论文的标题/摘要/作者/链接",
      "risk": "read",
      "inputSchema": {
        "type": "object",
        "required": ["id"],
        "properties": { "id": { "type": "string" } }
      }
    }
  ],

  "permissions": {
    "secrets": [],
    "network": ["export.arxiv.org", "arxiv.org"],
    "networkFromConfig": [],
    "channels": { "send": false }
  }
}
```

**字段说明**：

| 字段 | 必填 | 说明 |
|---|---|---|
| `source.observeModes` | ✅ | `push` / `scan` / 两者 |
| `source.connectionSchema` | ✅ | source 连接配置 schema；UI 自动表单 |
| `source.defaultObserve` | ✅ | `mode` / `lookbackHours` 默认值 |
| `source.description` | 否 | 给模型看的来源说明（不是固定任务） |
| `source.defaultTools` | ✅ | 推荐 allowlist；用户可增删 |
| `source.outputDefaults` | 否 | 语言/摘要长度/通知默认值 |
| `source.defaultPriority` | 否 | 默认 0–10 |
| `tools` | 条件 | 插件提供的工具；host 注册为 `pluginId.toolName` |
| `permissions.network` | 否 | 静态网络域 |
| `permissions.networkFromConfig` | 否 | connection 中 URL 字段的 host 自动加入 allowlist |

---

## 4. Tool 接口

### 4.1 ToolDefinition

```ts
interface ToolDefinition {
  id: string;                        // "arxiv.search"
  description: string;               // 给模型看：做什么、何时用
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  risk: "read" | "write" | "external" | "dangerous";
  requiredCapabilities?: {
    network?: string[];
    secrets?: string[];
  };
  timeoutMs?: number;                // 默认 30s，上限 5min
  handler: (input, ctx: ToolContext) => Promise<ToolResult>;
}
```

### 4.2 Source 的 tools.allow

- SourceConfig 有 `tools.allow/deny/default`；Execution Unit 只拿到 allow 列表里的工具。
- allow 可以引用其他插件的工具，例如 arXiv source 允许 `citations.lookup`、`github.search_code`、`web.fetch`。
- Host 校验：工具存在；工具所需网络/密钥被 Source permissions 覆盖；否则保存为 draft 或拒绝运行。
- 模型看不到未授权的工具，也无法调用。

### 4.3 ToolContext

```ts
interface ToolContext {
  sourceId?: string;
  taskId: string;
  runId: string;
  secrets: SecretReader;             // 只能读本次 allow 的 refs
  fetch: typeof ctx.fetch;           // 域 allowlist + 审计
  log: Logger;
  signal: AbortSignal;               // 超时/取消
}
```

- 输出 ≤256 KB；超出存 blob，只回摘要 + 引用。
- 异常 → `is_error` 工具结果；不导致 Task Runner 崩溃。
- 工具不得直接调用模型。

---

## 5. Source 运行时接口

```ts
import { defineSourcePlugin } from "@alwayson/plugin-sdk";

export default defineSourcePlugin({
  manifest,

  // 每个 source 实例创建一个 runtime
  create(ctx: SourceContext) {
    return {
      // scan 模式：host 调度的增量采集
      async collect(input: CollectInput): Promise<CollectResult> {
        const { categories, keywords } = ctx.source.connection;
        const windowHours = ctx.source.observe.lookbackHours;
        const items = await fetchArxiv({ categories, keywords, windowHours, cursor: input.cursor });
        return { items, nextCursor: items.at(-1)?.publishedAt };
      },

      // push 模式
      // async start() {},
      // async stop() {},

      async health() { return { ok: true }; },
      async test() { return { ok: true, sample: [] }; }
    };
  }
});
```

### 5.1 SourceContext

```ts
interface SourceContext {
  source: SourceConfig;              // connection/observe/tools/permissions/output
  secrets: SecretReader;
  fetch(input: string, init?: RequestInit): Promise<Response>;
  storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
    list(prefix: string, opts?: { limit?: number }): Promise<Array<[string, unknown]>>;
  };
  log: Logger;
  signal: AbortSignal;
  now(): Date;
}
```

### 5.2 CollectInput / CollectResult

```ts
interface CollectInput {
  cursor?: string;
  limit: number;                     // = source.scan.maxPerScan
  signal: AbortSignal;
}

interface CollectResult {
  items: SourceItem[];
  nextCursor?: string;
  errors?: Array<{ message: string; retryable?: boolean }>;
}
```

### 5.3 SourceItem

```ts
interface SourceItem {
  externalId: string;
  url: string;
  canonicalUrl?: string;
  title: string;
  publishedAt?: string;
  abstract?: string;                 // ≤ 8 KB
  authors?: string[];
  tags?: string[];
  score?: number;
  raw?: Record<string, unknown>;
}
```

- Host 负责去重 → Task Item；插件不创建 Task Item。
- 返回顺序按发布时间从旧到新；超过 limit 时 cursor 推进到最后一条，剩余下一轮继续。

---

## 6. Source 生命周期

```
install → configured → enabled(watching) ⇄ paused
                           └──▶ error（连续失败）
```

| 阶段 | 动作 |
|---|---|
| install | 下载包 → 校验 → 展示权限 → 解压 → 安装依赖 → 注册 |
| configure | 创建 source 实例 → 校验 connection/observe/tools/permissions |
| enable | 至少一个启用 Monitor 订阅该 source：push start / scan 补看一次；健康检查 |
| pause | 停止观测；队列保留 |
| delete | 停止；删除配置；Task Item 保留快照 |
| update | 新版本并行安装 → 迁移配置 → 切换 → 可回滚 |

**观测门控**：Source 没有用户级启停开关；只有当至少一个 `enabled` Monitor 订阅该 source 时才观测。没有启用 Monitor 时不观测、不调度。`ctx.signal` 会 abort，插件需在 10s 内退出。

**故障隔离**：所有调用 try/catch + 超时；连续失败退避；10 分钟 5 次 → `error`，暂停观测，UI 告警。

---

## 7. 配置与密钥

- Source 配置由 UI/Chat 编辑：connection、observe、tools.allow、permissions、output、priority。
- 不包含固定任务/ criteria/prompt；用户意图在 Chat/Memory。
- 密钥值存 Keychain；source 只存 ref；模型上下文/日志/导出永不含明文。
- 工具只能读本次 allow 的 secret refs。
- 修改 tools/permissions 需二次确认；新增网络域/密钥单独展示。

---

## 8. 内置插件（v1）

| 插件 | 能力 | 说明 |
|---|---|---|
| `arxiv` | Source(scan) + Tools | `arxiv.search` / `arxiv.get` |
| `rss` | Source(scan) | 通用 RSS/Atom；每个博客一个 source |
| `openreview` | Source(scan) + Tools | 会议投稿/接收 |
| `github` | Source(scan) + Tools | `github.search_repos` / `github.search_code` |
| `huggingface` | Source(scan) + Tools | trending models / leaderboard |
| `citations` | Tools | `citations.lookup`（Semantic Scholar / OpenAlex） |
| `web` | Tools | `web.fetch` / `web.search` |
| `webhook` | Source(push) | 每实例本地 URL + token |
| `in-app` | Channel | 通知中心 + 系统通知 |

**关键**：`citations` / `github` / `web` 是独立工具插件，可被任意 Source 的 `tools.allow` 引用。Source 与 Tool 是多对多关系。

---

## 9. 通过 Chat 配置

Chat 中的 agent 拥有：

- `sources.list/get/add/update/remove/test/pause/resume`
- `tools.list/get`
- `tasks.add/list/get/cancel/retry`

写操作默认 `ask`：

1. Agent 生成 `SourceConfig`（connection/observe/tools/permissions）或 `tasks.add` 请求。
2. UI 审批卡展示：连接、观测、工具清单、权限变化、预算。
3. 用户允许 → 写入 → 可选试观测（只读预览 3 条）。
4. 拒绝 → `tool_result` 错误，agent 调整后再试。

**边界**：只有用户明确要求才修改；agent 不自主加工具/权限；工具变更必须审批。

---

## 10. 示例：RSS 插件

```ts
import { defineSourcePlugin } from "@alwayson/plugin-sdk";
import Parser from "rss-parser";

const parser = new Parser();

export default defineSourcePlugin({
  manifest: {
    schemaVersion: 1,
    id: "rss",
    name: "RSS / Atom",
    version: "0.1.0",
    capabilities: { source: true },
    source: {
      observeModes: ["scan"],
      connectionSchema: {
        type: "object",
        required: ["url"],
        properties: { url: { type: "string", format: "uri", title: "Feed URL" } }
      },
      defaultObserve: { mode: "auto", lookbackHours: 72 },
      description: "通用 RSS/Atom feed；每个博客/站点一个 source。",
      defaultTools: ["rss.read", "web.fetch", "web.search", "citations.lookup"],
      outputDefaults: { language: "zh-CN", maxSummaryChars: 300, notify: "high" },
      defaultPriority: 6
    },
    permissions: {
      secrets: [],
      network: [],
      networkFromConfig: ["url"],
      channels: { send: false }
    }
  },

  create(ctx) {
    return {
      async collect({ cursor, limit }) {
        const feed = await parser.parseURL(ctx.source.connection.url);
        const items = (feed.items ?? [])
          .filter((it) => !cursor || (it.isoDate ?? "") > cursor)
          .slice(0, limit)
          .map((it) => ({
            externalId: it.guid ?? it.link!,
            url: it.link!,
            canonicalUrl: it.link!,
            title: it.title ?? "(untitled)",
            publishedAt: it.isoDate,
            abstract: (it.contentSnippet ?? it.content ?? "").slice(0, 8000)
          }));
        return { items, nextCursor: items.at(-1)?.publishedAt };
      },
      async health() { return { ok: true }; },
      async test() { return { ok: true, sample: [] }; }
    };
  }
});
```

---

## 11. 契约测试

- manifest/schema 合法；connection/defaultObserve/defaultTools 一致。
- `collect` 返回合法 `SourceItem`；url/externalId 必填；cursor 正确推进。
- tools schema 合法；工具所需权限被覆盖；越权调用被拒绝。
- push start/stop 幂等、emit 限速。
- Source 配置 `tools.allow` 只暴露允许的工具给 Execution Unit。

---

## 12. 安全与信任

- **同进程 = 完全信任。** 插件可访问 Node API；manifest 权限是知情同意 + host API 约束，不是强沙箱。
- 推荐网络走 `ctx.fetch`、密钥走 `ctx.secrets`、条目走 `collect`/`emit`。
- 依赖锁定与完整性校验；升级新增权限需二次确认。
- v1 不自动更新插件，不由服务端下发插件列表。
- 后续：utilityProcess + Node permission model / 独立沙箱。

---

## 13. 版本与兼容

- `manifest.schemaVersion`：host 拒绝未知大版本。
- `engines.alwayson`：host 版本范围。
- 插件 semver：Tool schema / Source connection / 权限的破坏性变更 = major。
- Source 配置版本：`source_versions` 快照；升级可 `migrateConfig`。
- 保留旧版本目录，支持回滚。

---

## 14. 待确认

1. v1 是否支持本地目录安装（开发模式）——建议支持。
2. `citations.lookup` 用 Semantic Scholar / OpenAlex / 可配？
3. Source 的 `defaultTools` 由插件推荐、用户可增删——是否足够？
4. 工具 `default: allow` 是否只允许高级用户；默认 deny。
5. 执行单元隔离：v1 同进程逻辑隔离 vs 独立 worker/process。
