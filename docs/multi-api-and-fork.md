# 多 API、对话 Fork 与安全加固（2026-12）

本轮三项用户需求：① 多 API 注册与切换；② 提示词泄露与安全问题优化；③ 任意对话位置 Fork。
本文是功能说明；安全细节另见 [security-hardening.md](security-hardening.md) 与
[security-audit-2026-12.md](security-audit-2026-12.md)。

---

## 1. 多 API 注册与切换

### 数据模型

- `ApiConnection { id, name, provider, model, createdAt, updatedAt }` 存在 settings 里；
  一个连接 = 一个可切换的「服务商 + 模型 + 凭据」组合，可重复注册同一服务商（不同 Key/模型）。
- **Key 与连接分离**：连接本身永不包含 Key；Key 保存在本地 AppConfig 的
  `connectionKeys[connectionId]`（兼容旧 `keys[provider]`），不写 SQLite、不进 API 响应。
- `activeConnectionId` 指向当前连接；`settings.provider/model` 始终与它保持一致，
  所有旧代码（后台模型、画像询问、进化任务等）继续通过 `apiKeyFor(provider)` 工作。
- 旧安装首次读取时自动派生一个连接（沿用原 provider/model/Key），无需迁移操作。

### 切换语义（关键需求）

- “设为当前”只写 settings，不重启进程、不清空会话；
- `Runtime.runChat` / `getChatAgent` **每一轮**都重新读取 settings 并构建 Agent，
  所以：**生成中的回复继续用切换前连接；下一轮调用模型立即用新连接**。
- 验证：`tests/api-connections.test.ts`（store 层）+ `.tmp-qa/e2e-mid-switch.mjs`
  （两个 Mock OpenAI 端点：同一会话第 1 轮 A、切换后第 2 轮 B、再切回 A，全部命中）。

### 入口

- **设置 → API 连接**：连接卡片列表、添加/编辑（名称、服务商、模型、Key）、设为当前、删除；
  支持内置 provider、自定义 OpenAI 兼容端点、本地免 Key Ollama（`hasKey` 语义为 keyless）。
- **聊天输入框底部 API 快速切换器**：显示当前连接，下拉直接切换，失败/无 Key 有提示。
- API：`POST /api/settings/connections`、`POST /api/settings/connections/:id/activate`、
  `DELETE /api/settings/connections/:id`；bootstrap 的 `settings.apiConnections` 只含视图字段。

### 旧设置界面变化

设置「模型」区不再有单独的主服务商/Key/建模输入，改为只读摘要 + 跳转 API 连接；
后台轻量模型、Ollama 地址与自定义端点管理保留。

---

## 2. 任意对话位置 Fork

### 数据模型

- `ChatSession` 新增 `parentSessionId / forkedFromMessageId / forkedFromTitle / forkedAt`；
  DB migration v21（`chat_sessions` 四列 + 索引）。
- `Store.forkChatSession(sessionId, messageId, {title?})`：
  - 校验源会话与消息归属；
  - 复制「到该消息为止（含）」的全部消息到新会话，新 message id / 新 sessionId；
  - 保留工作区；**不**复制自动任务绑定、收藏、临时 probe/taskCard UI 状态；
  - 源会话完全不变；新会话标题默认 `原对话 · 分支`，createdAt/updatedAt 为当前时间。

### API 与 UI

- `POST /api/chat/sessions/:id/fork` `{ messageId, title? }` → `{ session, messages }`。
- 每条 user/assistant 消息的操作条新增「⑂ 分支」按钮（streaming 时禁用）；点击后创建分支、
  刷新侧栏并自动打开新会话。
- 分支会话消息列表上方显示「⑂ 分支自「原对话名」」；可在分支上继续 Fork 形成链。
- 验证：`tests/chat-fork.test.ts`（复制范围/顺序/源不变/非法消息/嵌套分支）+
  `.tmp-qa/e2e-connections-fork.mjs`（真实 HTTP：4 条消息在第 3 条 Fork → 新会话 3 条，源仍 4 条，lineage 落库）。

### 设计取舍

- 包含被选中的那条消息：分支是「从这里继续」，而不是「替换这条消息」；
- 不复制运行中任务卡 / 答题卡等技术 UI 状态，避免分支里出现重复的临时卡片；
- 源会话与分支互不影响（后续消息不会同步）。

---

## 3. 安全与提示词泄露（摘要）

完整记录见 [security-hardening.md](security-hardening.md)。本轮已修复：

1. system prompt 加入**保密 + 外部内容不可信**规则（chat/workbench/pet）；
2. 提示词提取意图检测 + 输出指纹拦截 + SSE `replace` 纠正；
3. API Key/Token 统一脱敏（聊天错误、工具输出、最终回复、trace、sources、bootstrap）；
4. 聊天创建监控的外发通道强制人工审批、webhook 必须公网地址；
5. 外发审批不能由模型在无用户明确指令时自行批准；
6. 聊天工具集过滤 `risk=dangerous` 的插件工具；
7. workspace 读取拒绝 `.env`/SSH/证书/凭据/SQLite 等敏感文件；
8. `/api/bootstrap`、`/api/sources`、`/api/runs/:id/trace` 不再返回 secret/systemPrompt；
9. Host 白名单中间件：DNS rebinding/公网隧道仅放行 `/api/hooks/*`。

仍未关闭的风险（零认证控制面、动态插件 RCE、SSRF DNS TOCTOU、多用户非认证隔离等）在
安全文档 §4 明确列出，供后续迭代。
