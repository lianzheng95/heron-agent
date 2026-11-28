# Connector 架构与路线图

> 状态：Draft · 2026-11-25
> 目标：让 AlwaysOn 从"只能读 arXiv/RSS"扩展为可连接飞书、邮箱、Slack、官方 QQ/企业微信 bot 等应用的个人 Agent。

## 1. 核心分层

| 层 | 职责 | 不负责 |
|---|---|---|
| **Connector** | 认证、连接、观测、动作、工具清单、权限 | 不写用户任务/筛选规则 |
| **Source** | 一条持续事件流（邮件箱、Feishu 会话、Webhook、RSS） | 不知道用户想要什么 |
| **Monitor** | 用户意图 + sourceIds + volume + 输出 | 不持有凭据 |
| **Tool** | Connector 暴露的动作/查询能力 | 不自行决定权限 |
| **Task Item / Worker** | 一次执行，只带 CapabilityBundle | 不看其他 Connector/密钥 |

一个 Connector 可以同时提供 **Source（入站）** 和 **Tool（出站/查询）**。例如 Feishu Connector 既提供消息事件，也提供 `feishu.message.send`。

## 2. Connector manifest

```ts
interface ConnectorManifest {
  id: string;                    // email | feishu | webhook | slack
  label: string;
  auth: "none" | "url" | "api_key" | "oauth2" | "webhook";
  scopes: string[];
  observe: "poll" | "webhook" | "stream";
  tools: ToolManifest[];
  permissions: PermissionRef[];
  rateLimits: { perMinute: number; perDay: number };
}
```

实现时应作为插件注册表，而不是在 runtime 里写 `switch (source.type)`。当前内置：arXiv、RSS、Generic Webhook、Feishu、Slack、Email inbound、WeCom、DingTalk、Ruliu、ICS Calendar。

## 3. 工具设计

主 Chat 只暴露少量通用工具，避免 schema 爆炸：

```text
connectors.list / search / request / install
sources.list / read / search
monitors.create / update / pause
tasks.list
notify.send
memory.search / read / write
approvals.request
```

Connector 自己的工具动态命名空间化：

```text
email.search, email.read, email.send
feishu.messages.list, feishu.message.send
webhook.create, webhook.rotate
```

每个工具声明输入 schema、权限、是否写操作、是否需审批、预算；由 Tool Gateway 统一执行。Task Worker 只拿到当前 Monitor 允许的工具子集，不能访问其他 Connector 的 token。

## 4. 未实现来源的路径

当用户说"帮我监控 QQ 消息"时，不能直接假装能做到。

```text
1. connectors.search("qq")
2. 有官方连接器 → 安装 / OAuth / 配置
3. 没有官方连接器，但用户有 webhook/API → 创建 Generic Webhook source
4. 都没有 → connector.request
   → connector.probe（查文档 / API / 是否需要公网回调）
   → connector.scaffold（沙箱写 manifest + adapter）
   → 测试（mock / 只读凭证 / dry-run）
   → diff + 权限说明
   → 用户批准
   → connector.install
```

生成代码的 authoring worker 是独立的、受沙箱限制的 worker，主 Chat 不直接获得任意代码执行工具。参考 Pi coding agent 的少量原语（read/write/edit/bash），但只在 authoring 环境里使用。

### 平台边界

- **个人微信 / 个人 QQ**：没有稳定官方消息 API；非官方 hook 违反平台条款、易封号、不可靠。不实现。
- 可支持：企业微信、飞书、QQ 官方 bot、Telegram、Slack、Discord 的官方机器人/事件订阅。
- 需要本机桌面自动化的场景（例如读取桌面 QQ 通知）只能作为显式的本地自动化桥，单独授权、单独标注风险，不伪装成官方 Connector。

## 5. 当前已实现（v0.0.1 增量）

### Generic Webhook

- `POST /api/sources`，`type: "webhook" | "feishu" | "slack"`，自动生成 token。
- 入站：`POST /api/hooks/:sourceId?token=...`，也支持 `x-alwayson-token` / `Authorization: Bearer`。
- 支持单对象、数组、`items`/`events`/`data` wrapper；常见标题/正文/URL/时间字段；缺 id 时用 payload hash 去重。
- 支持 URL verification：body 带 `challenge` 时原样返回。
- 事件走同一 `routeSourceItems` 路径，遵守 Monitor 的 `enabled` 与 `volume`；Task Worker 不接收 webhook secret。
- 外部服务需要一个可访问的 `PUBLIC_BASE_URL`（本地开发默认 127.0.0.1:8787，外网需隧道/部署）。

### Feishu / Slack presets

- Feishu：`im.message.receive_v1` 的 `event.message.content` 文本、`message_id`、`create_time`；关闭事件加密，把 verification token 填为 source secret。
- Slack：Events API 的 `event.text` / `channel` / `ts`；用 verification token 或 URL query 鉴权。
- 两者目前都是**入站消息**；发送消息、附件、卡片、加密事件、OAuth 仍需专用 Connector。
- 端到端测试覆盖 Feishu challenge → message → Monitor → Task Worker。

### Email / WeCom / DingTalk / Ruliu 入站 preset

- Email：Mailgun / Postmark / SendGrid 常见 inbound webhook 字段（Subject、body-plain/TextBody、From、Message-Id、timestamp）。`IMAP 邮箱轮询尚未实现`。
- WeCom / DingTalk / Ruliu：官方 bot/事件中继的 JSON 文本消息（`text.content`、msgid、create_time 等），统一归一化为 SourceItem。
- 三者的发送、签名验证、附件/卡片仍待专用 Connector。

### Calendar (ICS)

- 轮询公开/私密 `.ics`；解析 VEVENT 的 UID、SUMMARY、DESCRIPTION、LOCATION、DTSTART、URL。
- 不把 feed URL 当作每个事件的 URL，避免任务去重把多个事件合并。
- 日历鉴权/CalDAV 尚未实现；当前使用可访问的 ICS URL。

## 6. 路线图

### P0 — 连接层
- Connector 注册表 / manifest
- Generic Webhook Source
- Feishu / Slack / Email / WeCom / DingTalk / Ruliu 入站 preset
- ICS Calendar 轮询
- Tool Gateway + 审批骨架
- 通知出口（桌面 / email / webhook）
- Webhook 来源 UI 与测试

### P1 — 第一方连接器
- Email IMAP/SMTP（收件、筛选、发送/回复）——当前只有 inbound webhook
- Feishu/Lark 完整 Connector（OAuth/发送/附件/卡片/加密事件）
- Slack 完整 Connector（发送/线程/频道列表）
- 企业微信 / DingTalk / Ruliu 完整发送与签名验证
- 官方 QQ bot；个人 QQ/微信仍不支持
- Telegram、Discord
- GitHub、CalDAV/Google Calendar、Notion

### P2 — 能力扩展
- MCP client / server 导入
- Connector authoring worker（沙箱 + 测试 + 审批）
- 浏览器自动化桥（受限、显式授权）
- 连接器市场/模板

## 7. 还需要决定

1. 第一方连接器优先顺序（邮箱 vs 飞书）。
2. 认证凭据存哪里：v0.0.1 本地 JSON → 后续 OS Keychain。
3. 通知渠道优先级：桌面通知、邮件、飞书/企业微信 webhook。
4. 是否支持 MCP；如果支持，它与自定义 Connector 的边界。
5. 生成 Connector 的代码审核/回滚策略。
