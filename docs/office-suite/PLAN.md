# Heron Office Suite — 实施计划（Online Docs / Sheets / Slides）

> 目标：在 Heron-Agent 生态中建立「在线文档、在线表格、在线演示（PPT）」三大能力，
> 对标飞书文档 / 飞书表格 / 飞书演示；以可扩展目录承载；向 Agent 暴露完整工具 API；
> 界面干净美观；每一项功能都要有自动化测试。

## 1. 目录（可扩展约定）

```
server/apps/                     ← 第一方「生产力应用」层（新应用只需新增一个子目录）
  types.ts                       OfficeApp 契约（路由 / 工具 / 搜索 / 统计）
  db.ts                          每用户独立 SQLite：<user>/.heron/office.db
  util.ts                        通用校验与 JSON 工具
  folders.ts                     共享文件夹（云空间）服务
  registry.ts                    OFFICE_APPS 注册表 + 共享路由 + 能力目录
  docs/                          在线文档：model / service / routes / tools / export / manifest
  sheets/                        在线表格：model / formula / service / routes / tools / export / manifest
  slides/                        在线演示：model / service / routes / tools / export / manifest
web/src/apps/office/             ← 前端应用层（按 app 分目录，互不耦合）
  api.ts / types.ts / OfficeWorkspace.tsx / office.css
  docs/  sheets/  slides/        每个子应用导出 { surface: { Home, Editor } }
tests/office-*.test.ts           单元 + HTTP 集成测试
tests/office-ui.e2e.mjs          浏览器端到端测试（playwright-core）
docs/office-suite/               本目录：架构、API、工具目录
```

新增一个应用 = 在 `server/apps/<id>/` 实现 `OfficeApp` + 在 `registry.ts` 注册一行；
前端在 `web/src/apps/office/<id>/index.tsx` 导出 surface。插件目录、Agent 工具、
`/api/office/capabilities`、UI 外壳全部自动获得。

## 2. 数据与接口原则

- 每用户一个 SQLite：`<user>/.heron/office.db`（WAL）。文档/表格/演示正文以 JSON 文档列存储，
  索引列（title / starred / trashed / folder_id / updated_at / text_content）用于列表、搜索、回收站。
  迁移使用 `PRAGMA user_version` 前向幂等迁移。
- 所有路由挂在每用户 router 的 `/api/office/...` 下，自然继承 `x-user` 隔离与现有鉴权。
- Agent 工具通过插件 manifest（`office_docs` / `office_sheets` / `office_slides`）注册进工具网关，
  因此在插件页可开关、审计、限权；工具名 `docs_*` / `sheets_*` / `slides_*`。
- 导出复用已有依赖：Markdown/DOCX（`docx`）、XLSX/CSV（`exceljs`）、PPTX（`pptxgenjs`）。

## 3. 阶段

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 应用层骨架：types/db/util/folders/registry、插件注册、路由挂载、前端外壳 + 导航 | 已完成 |
| P1 | 在线文档：块模型、服务、路由、工具、Markdown/DOCX 导出、版本与评论、编辑器 UI | 已完成 |
| P2 | 在线表格：工作簿模型、公式引擎、服务、路由、工具、XLSX/CSV 导出、电子表格 UI | 已完成 |
| P3 | 在线演示：幻灯片模型、服务、路由、工具、PPTX 导出、编辑器 UI + 放映 | 已完成 |
| P4 | 测试与验收：单元/HTTP/E2E、截图核验、Agent 工具链路验证、文档 | 已完成 |

## 4.1 本轮验收证据（0.11.0）

- `tests/office-foundation.test.ts` 7/7、`office-docs` 15/15、`office-sheets` 24/24、`office-slides` 14/14、`office-tools-extra` 1/1：**61 项全绿**。
- Playwright `tests/office-ui.e2e.mjs`：文档 / 表格 / 演示 三个应用的创建、编辑、公式、自动保存、深链刷新、
  导出下载（MD、DOCX、XLSX、CSV、PPTX、HTML）、放映、主题切换与聊天回归 **全部通过**，无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.11.0，
  左侧「创作」三分区与「Agent 工具 77」徽标正常，`/api/office/capabilities` 返回 25+27+20+5 个工具。
- 回归：修复了「挂载办公路由即打开每用户 office.db 导致 Windows 临时目录不可删」的集成回归（改为懒连接 +
  删除用户前释放句柄）；既有失败均为本次改动前已存在的过期测试（源码已重构而断言未同步、supervisor/
  desktop-launch 模块已下线、workbench 场景数 34→35、Windows 临时目录 EPERM 等），与本套件无关。

## 4.2 后续可深化（非阻塞）

- 文档：分栏块、表格合并单元格、评论回复串、导出 PDF、Markdown 颜色/高亮的往返保真。
- 表格：相对引用重写、条件格式、数据验证、图表写入 XLSX、筛选持久化、XLSX 样式导入映射。
- 演示：4:3 与自定义画布、元素组合、PPTX 导入、切换动画写入 PPTX。
- 通用：Agent 工具在多轮对话里的编排提示词优化；工作台产物一键保存为在线文档/表格/演示；
  本地多用户之外的真实协同（OT/CRDT）评估。

## 5. Round 2 目标（v0.12.0）

| 线 | 目标 |
|---|---|
| 文档 | 评论回复串（parentId）、文档大纲/目录面板、表格块合并单元格、Markdown 颜色/高亮往返保真、图片本地上传与鉴权访问 |
| 表格 | 行列增删时公式引用平移（相对/绝对/区域/跨表、越界 #REF!）、条件格式（cellIs/textContains/duplicate）、数据验证（列表/数值/文本长度 + 编辑拦截）、筛选状态持久化 |
| 演示 | 16:9 / 4:3 / 16:10 / 自定义画布、元素组合与取消组合（PPTX 导出时展开）、切换动画持久化与 PPTX 支持情况说明、备注导出 |
| 通用 | 工作台产物一键导入为在线文档/表格（office_core 工具 + 套件外壳 UI）、E2E 覆盖新功能、API/文档/CHANGELOG 同步 |

**Round 2 状态：全部完成（v0.12.0）。** 验收证据：办公套件私有测试 86/86 绿（docs 22、sheets 33、slides 20、
foundation 7、tools-extra 1、workbench-bridge 3）；Playwright UI E2E 32 项检查通过（新增大纲/评论/条件格式/
数据验证/筛选/画布比例/工作台导入弹窗）；`typecheck:app`、`build`、`check:secrets` 通过；桌面应用 0.12.0 正常。

## 6. Round 3 目标（v0.13.0）

| 线 | 目标 |
|---|---|
| 文档 | 打印 / 另存为 PDF（专用打印样式 + 打印按钮）、`docs_upload_image` Agent 工具（工作区文件或 dataUrl → 上传 URL，可顺带插入图片块）、目录块 `table_of_contents`（渲染/跳转/Markdown/HTML/DOCX 导出） |
| 表格 | 条件格式 / 数据验证 / 单元格备注写入 XLSX、单元格备注（模型/UI/API/工具）、打印 / 另存为 PDF、复制粘贴与填充柄公式相对引用重写 |
| 演示 | 基础 PPTX 导入（尺寸/文本/形状/图片关系 + 警告清单 + 工具）、组合整体旋转在 PPTX 展开时保真、打印 / 讲义视图 |
| 通用 | 功能对齐矩阵（UI ↔ API ↔ 工具 ↔ 测试）文档、性能冒烟测试、E2E 深化（合并单元格/评论/条件格式添加/筛选/组合/图片上传/打印）、API/CHANGELOG/README 同步 |

**Round 3 状态：全部完成（v0.13.0）。** 验收证据：办公套件私有测试 **111/111** 绿（foundation 7、docs 27、
sheets 39、slides 29、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3）；Playwright UI E2E
**41 项检查通过**（新增 TOC 插入、三应用打印按钮、内部粘贴公式重写、PPTX UI 导入）；新增
[`FEATURE-MATRIX.md`](./FEATURE-MATRIX.md) 功能对齐矩阵；`typecheck:app`/`build`/`check:secrets` 通过；
桌面应用 0.13.0 正常（套件 Agent 工具 86）。

## 7. Round 4 目标（v0.14.0）

| 线 | 目标 |
|---|---|
| 文档 | 分栏块 `columns`（2–4 栏、嵌套子块、HTML/DOCX/Markdown 导出降级）与文档页面设置（纸张/方向/页边距，打印与 DOCX 生效） |
| 表格 | 数据透视表（行列字段/多值聚合/过滤/合计，定义持久化、预览 API、Agent 工具、结果 CSV 导出与 UI 面板） |
| 演示 | 元素入场动画时间轴（类型/时长/延迟/顺序，编辑器预览、放映逐项播放；HTML 导出播放；PPTX 限制文档化） |
| 通用 | 协作能力可行性评估（`COLLABORATION.md`）、Agent 编排手册（`AGENT-PLAYBOOK.md`）、E2E 扩展、版本与文档同步 |

**Round 4 状态：全部完成（v0.14.0）。** 验收证据：办公套件私有测试 **130/130** 绿（foundation 7、docs 35、sheets 45、slides 34、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3）；Playwright UI E2E 全部通过（新增分栏插入/加栏、页面设置、透视表面板、元素动画设置与预览、动画持久化）；`typecheck:app`/`build`/`check:secrets` 通过；桌面应用 0.14.0（Agent 工具 88）正常。协作评估与 Agent 编排手册见 [COLLABORATION.md](./COLLABORATION.md) 与 [AGENT-PLAYBOOK.md](./AGENT-PLAYBOOK.md)。

## 8. Round 5 目标（v0.15.0）

| 线 | 目标 |
|---|---|
| 并发安全 | 三个应用接入 revision 乐观并发（DB v2、共享 `revision.ts`）：所有写操作递增 revision；写请求可带 `expectedRevision`（body 或 `if-match`），过期返回 409；item/list 返回 revision；高风险写工具支持 expectedRevision；前端自动保存冲突时刷新并提示 |
| 文档/表格/演示 | 各自把 revision 贯通到服务层、HTTP 路由、Agent 工具、前端自动保存与冲突 UX，并补测试 |
| 通用 | 冲突检测 E2E、COLLABORATION.md 标记 Phase 1 完成、API/FEATURE-MATRIX/CHANGELOG/README/版本同步 |

**Round 5 状态：全部完成（v0.15.0）。** 验收证据：办公套件私有测试 **149/149** 绿（新增 revision 契约 5、docs 40、sheets 49、slides 39）；Playwright UI E2E 全部通过（新增 409 冲突自动刷新流程）；`typecheck:app`/`build`/`check:secrets` 通过；桌面应用 0.15.0（Agent 工具 88）正常；COLLABORATION.md Phase 1 完成。

## 10. 飞书对标计划（新目标，FEISHU-PARITY.md）

> 用户反馈「仅具备基础功能，远未达到对标飞书」。已产出 `FEISHU-PARITY.md`：基于飞书/Lark 官方帮助中心、
> 开放平台 Block/表格规范与发布日志，逐项列出文档/表格/幻灯片功能与当前状态，并拆成 Batch 1/2/3。

| Batch | 内容 | 状态 |
|---|---|---|
| Batch 1 | 文档：代码高亮、文件/视频/内嵌块、表格表头列宽底色、5 栏+宽度比例、查找替换、快捷键面板；表格：条件格式扩展（数据条/色阶/图标/排名/公式）、迷你图、筛选视图、隐藏行列+分组、自动填充序列；演示：母版/布局、演讲者视图、强调/退出动画与切换、图片裁剪蒙版 | **完成（v0.16.0）** |
| Batch 2 | 文档行内/块公式、@文档/@用户、图片宽高对齐说明、页眉页脚；表格单元格图片/浮动图片、保护、历史回滚、粘贴特殊、分列去重、图表类型与编辑面板；演示形状库、表格编辑、图表类型、PPTX 母版导出 | 待开始 |
| Batch 3 | 页面树/子页面、版本对比、Word 导入、格式刷；表格历史版本回滚、套用表格格式、公式扩展与校验面板；演示动画时间轴、放映激光笔/黑屏、智能参考线、模板库扩充 | **完成（v0.18.0）** |

## 12. 飞书对标 Batch 4（v0.19.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 图片裁剪/圆角、封面与图标选择器增强、模板库 8→20+、文档锁定（防误改只读态） |
| 表格 | 数据透视计算字段、图表漏斗/仪表盘/树状图、XLSX 导入样式保真（样式/列宽/合并/冻结）、自定义数字格式 |
| 演示 | PPTX 图表导入、幻灯片分节、表格合并单元格、备注页/讲义打印增强 |

## 13. 飞书对标 Batch 5（v0.20.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | AI 写作助手（摘要/续写/润色/翻译，接 Heron 模型；未配置时明确提示）、脚注、日期提醒、评论图片标注（若时间允许） |
| 表格 | 动态数组公式（UNIQUE/SORT/FILTER/SEQUENCE + spill）、工作表复制与隐藏、保护密码（scrypt 校验） |
| 演示 | PPTX 动画/切换写入（OOXML 后处理）、PPTX 分节写入、演示录制（MediaRecorder + 下载 webm） |

## 14. 飞书对标 Batch 6（v0.21.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 图片区域评论标注（框选矩形 + 编号标记 + 评论面板展示，复用既有评论线程） |
| 表格 | 单元格/区域评论线程（发表/回复/解决/删除/定位、单元格指示器、评论面板、Agent 工具） |
| 演示 | 幻灯片/元素评论线程（发表/回复/解决/删除、缩略图角标、评论面板、Agent 工具） |

> 飞书云文档三个应用都支持评论；本批把评论能力从「仅文档」扩展到全部应用，并补上文档图片框选评论。

## 15. 飞书对标 Batch 7（v0.22.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 评论 @提及（@用户/@文档 胶囊 + 自动补全，无通知）、导出长图（PNG，浏览器端渲染 + 降级说明） |
| 表格 | AI 助手（区域摘要/解释公式/生成公式/清洗建议，接 Heron 模型）、图表数据表与趋势线 |
| 演示 | PPTX 动画/切换/分节**导入还原**（与我们导出的 p:timing / p:transition / p14:sectionLst 往返） |

## 16. 飞书对标 Batch 8（v0.23.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 评论图片附件（缩略图/大图）+ @所有人；AI 新增生成大纲与改写选中 |
| 表格 | 原生 XLSX 图表写入（OOXML chart 部件 + drawing 锚点，零依赖后处理） |
| 演示 | 演示 AI（大纲生成并追加页/演讲备注/设计建议/整稿摘要）；录制摄像头画中画（screen+camera 合成） |

## 17. 飞书对标 Batch 9（v0.24.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 块多选与批量操作（复制/剪切/粘贴/删除/缩进）、页面树拖拽移动与子页面设置 |
| 表格 | 图表类型扩充（气泡/瀑布/子弹/热力图）+ 条件格式图标集与数据条增强 + XLSX 导出映射 |
| 演示 | 演讲者多屏（观众窗口指定屏幕/全屏）、动画时间轴与幻灯片缩略图拖拽排序 |

## 18. 飞书对标 Batch 10（v0.25.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 目录导航组件设置（标题层级/隐藏标题/页码/样式）、文档智能排版（空行/标题层级/列表规范） |
| 表格 | AI 执行动作（一键清洗数据、按数据生成图表）、表头筛选按钮（每列排序/文本筛选/清除） |
| 演示 | 母版占位符内容继承（新建页自动占位符 + 继承样式）、元素超链接/动作（跳页/URL，放映与 HTML 导出） |

## 19. 飞书对标 Batch 11（v0.26.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 整篇 AI 翻译生成副本（保留结构/导出） |
| 表格 | 原生 XLSX 透视表写入（pivotCache/pivotTable XML；不支持项降级 warning） |
| 演示 | 隐藏幻灯片（放映/导出跳过，可批量切换）、分节拖拽排序、母版页脚占位符导出映射 |
| 通用 | 跨应用回收站（统一列表/批量恢复/彻底删除 + Agent 工具 + 套件 UI） |

## 20. 飞书对标 Batch 12（v0.27.0，已完成）

| 线 | 目标 |
|---|---|
| 通用-集成 | 办公套件接入**主搜索**（全局搜索返回文档/表格/演示条目并可直达编辑器）、办公首页「最近打开/收藏」聚合 |
| 文档 | 文档演示模式（全屏分页/键盘翻页/自动分页/退出） |
| 表格 | 多列筛选叠加（AND/OR）、AI 条件格式建议并一键应用 |
| 演示 | 自动放映（每页秒数/循环/暂停/进度）、幻灯片编号显示开关 |

## 21. 飞书对标 Batch 13（v0.28.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 与文档对话（Ask AI：整篇/选区问答、多轮上下文、引用原文、插入回答） |
| 表格 | 透视字段高级设置（排序/筛选/TopN + 刷新）；单元格评论图片附件 |
| 演示 | 幻灯片评论图片附件；元素锁定（不可编辑/拖动/删除但可放映与导出） |

## 22. 飞书对标 Batch 14（v0.29.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 评论富文本（加粗/斜体/删除线/行内代码/链接）+ 评论编辑与引用渲染 |
| 表格 | 趋势线扩展（多项式 2–3 阶/指数/对数）+ 透视行展开/折叠（层级显示） |
| 演示 | 动画「同时/之后」编排（parallel 起算语义 + 时间轴切换）、录制剪辑（起止时间/预览/重新导出） |

## 23. 飞书对标 Batch 15（v0.30.0，已完成）

| 线 | 目标 |
|---|---|
| 表格 | **隐藏行/列 + 分组折叠（P0）**、复制子表（P1）、查找替换正则/范围（P1） |
| 文档 | H1–H6 层级 + 标题折叠（子块折叠/展开，TOC/导出同步）、页面设置（页眉/页脚/页码） |
| 演示 | 自定义版式（复制/新建/删除布局）、备注视图增强（计时重置/备注字号） |

## 24. 飞书对标 Batch 16（v0.31.0，已完成）

| 线 | 目标 |
|---|---|
| 文档 | 多段落引用容器（容器块 + 子块编辑/导出）；阅读态（只读预览） |
| 表格 | 打印设置（打印区域/分页/页边距/标题行重复/灰阶主题） |
| 演示 | 打印主题（浅色/深色/灰阶）、放映与演讲者视图无障碍（ARIA/焦点/键盘） |
| 通用 | 办公套件无障碍：全局快捷键总览（?）、共享弹层焦点陷阱、aria-live 通知、跳转链接 |

## 25. 飞书对标 Batch 17（v0.32.0，已完成）

最终验收批次：全量复核 FEISHU-PARITY（86 项 ✅ / 5 项明示差异）、性能验收与修复（万行表格归一化 O(n²) → 线性，1.6 万格 20.2s → 10ms，新增回归护栏）、
输出最终验收报告 `docs/office-suite/ACCEPTANCE.md`，并完成全量测试（449 项）、构建、E2E 与桌面验收。

## 11. Round 6+ 候选

- 表格：色阶/图标集条件格式、单元格图片、图表编辑面板、XLSX 透视表导出（原生 pivot）。
- 文档：图片裁剪、@提及与通知、页面页眉页脚、字数历史统计图。
- 演示：动画时间轴可视化拖拽、母版编辑、PPTX 图表/SmartArt 降级占位。
- 协作：按 `COLLABORATION.md` 的评估结论决定是否引入操作日志/CRDT。

## 4. 验收清单（最终）

- [ ] 文档：标题/图标/封面、块编辑（标题/正文/列表/待办/引用/代码/分割线/图片/表格/折叠/高亮块）、
      行内样式（粗斜下删/行内代码/高亮/颜色）、快捷键、拖拽/移动块、撤销重做、目录、字数、
      收藏/文件夹/回收站/搜索、Markdown 导入导出、DOCX 导出、版本历史、评论。
- [ ] 表格：多工作表、单元格编辑/公式/格式（字体/颜色/对齐/数字格式/边框）、行列增删改宽高、
      合并单元格、冻结、排序、筛选、查找替换、复制粘贴（TSV/富文本）、撤销重做、图表、
      XLSX/CSV 导入导出、键盘导航与区域选择。
- [ ] 演示：多页、版式模板、文本/形状/图片/表格/图表元素、拖拽缩放旋转、层级与对齐、
      主题色、演讲者备注、放映模式、缩略图、PPTX 导出。
- [ ] Agent：每个 app 的 CRUD/批量编辑/导出工具齐全，`/api/office/capabilities` 自描述，
      工具经网关审计；聊天里能真实驱动。
- [ ] 质量门：`npm run typecheck:app`、`npm run build`、`node --test dist-test/tests/` 全绿；
      UI 冒烟 + 截图；既有 Heron 能力回归无破坏。
