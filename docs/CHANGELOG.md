# Changelog

本项目所有值得记录的变更都写在这里。格式遵循 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/)。

**当前版本 v1.0.4**；v1.0.0 是第一个正式发布版本。从 1.0.0 起，1.x 系列保持向后兼容：配置格式、数据库结构与 HTTP API
在 1.x 内不做破坏性变更；破坏性变更只会出现在新的主版本中。

This file is the single authoritative release list.

## 1.0.4 — 2026-12-13

标题栏与整体框架重做，新人引导、任务主页与结果详情抽屉、会话与个性化新会话、单列无框用户配置（单服务商多模型与编排/执行双层路由）及桌宠 Seedance 动作预览与一键生成全面升级。

### 标题栏

- 标题栏高度从 64px 收敛到 **48px**（常规桌面应用比例），品牌标记、图标按钮、窗口按钮同步缩小。
- 删除标题栏里的「空闲待命」状态胶囊、「桌宠」「快捷面板」「浅色/深色/自动」按钮；标题栏只保留全局搜索与通知。
- 搜索框占位文案改为「搜索」；点击铃铛后的面板标题改为「通知」。
- 桌宠显示/隐藏与主题（跟随系统 / 浅色 / 深色）移入**用户配置 → 外观与桌宠**，桌面版可直接开关桌宠窗口。

### 布局与配色

- 左侧栏从覆盖式抽屉改回**布局内栏位**：主界面从侧栏右侧开始，并在剩余宽度内居中，不再以整窗为背景或被侧栏压住。
- 标题栏与左侧栏使用同一蓝灰底色（`#e6edf5`，深色 `#111a23`），形成统一的 L 形外框；主画布更浅（`#fafbfd`，深色 `#0a0d11`）。
- 会话顶部的派发/来源条改为与消息列同宽居中，不再贴着侧栏边缘。

### 任务列表、任务主页与结果详情抽屉

- **任务会话去重与一键直达**：自动触发的任务结果会话不再重复出现在左侧「会话」列表（也不再抢占启动默认会话），仅保留在「任务」栏中；用户在任务内主动发言的新对话仍正常归档到「会话」。点击左侧「任务」或任务中心条目直接进入任务主页，无需经过中间对话层。
- **任务主页重排**：操作栏移至页面最上方，依次提供「任务配置」「在任务内新会话」「开始 / 暂停」（绿色开始 / 琥珀暂停配色）、「克隆任务」（支持持续盯盘与定时计划，克隆副本默认处于已停止状态）、「导出结果」（导出 Markdown 结果清单）与「删除任务」。
- **精简任务描述区**：移除顶部多余属性胶囊，仅保留任务标题与单个状态胶囊（绿色「进行中」/ 红色「已停止」）；详细描述超过 100 字时默认折叠并附「展开 / 收起」按钮。
- **右侧结果详情栏与主页同高滑出**：点击任一处理结果从右侧滑出的详情栏嵌入主内容区层级（位于 48px 标题栏下方，不再顶天立地遮挡标题栏），具备与左侧栏一致的平滑弹出与收回动效；**支持拖拽左边缘自由调整宽度、点击主界面空白区域自动关闭、切换进入用户配置或其他视图时自动收起**，并移除详情栏内与上级重复的「追问」「收藏」按钮。
- **去外框单列化任务配置**：移除任务配置外层卡片框与标题下方重复的任务描述段落；配置页严格采用**单列「一行标题、一行结果」**排版；移除冗余的「分组」项，「任务专属本地工作区目录」精简为「工作目录」，「筛选与总结标准（Intent）」与「定时执行指令」统一为「任务内容」；「处理节奏」支持选择「实时响应」「触发响应」（可自由配置分钟/小时触发频率）或「智能合并」；「信息源」「关联工具」与「通知方式」（默认「应用内通知」，飞书等外部通道显示对应会话属性）统一改为只读任务属性展示以保证跨场景一致性，保留「外发策略」（直接投递 / 审批后投递）配置；「判断标准历史版本（N）」更名为「**历史配置版本**」（去掉计数后缀），每条历史记录提供「**查看详细配置**」与「**恢复此版本**」。

### 会话与新会话体验

- **默认会话命名与底部输入布局**：新用户默认会话统一命名为「新会话」；「新会话」与普通会话统一将工作区选择器与输入框固定在底部，API 连接选择器移至**输入框右下角、发送按钮左侧**。
- **新会话结构与个性化推荐提示**：「新会话」自上而下依次展示 Heron 图标、「我能为你做些什么？」、**基于用户画像（`USER.md`）、历史任务与历史操作动态生成的个性化推荐提示**，以及「最近交付结果」（无外层大框）。
- **按会话与按消息节点独立绑定 API 连接**：会话内切换 API 连接仅作用于当前会话的后续消息节点（写入 `chat_sessions.api_connection_id` 与每轮消息节点的 `context`），不同会话可并行使用不同 API 连接，同一会话不同轮次也可切换不同模型；从任意历史消息节点创建分支会话时自动继承该节点绑定的 API 连接。

### 用户配置重排与单列无框设计

- **严格单列「一行标题、一行结果」无框排版**：移除用户配置左侧分栏目录、卡片外框及一切多列并排网格，统一为居中单列流式排版。
- **固定账户属性与分区顺序重构**：顶部以只读方式固定展示注册后不可更改的「用户名」与「工作目录」（仅显示纯绝对路径，不含括号附注）；其下依次为 **1. 用户画像（含渐进画像询问） → 2. API 连接 → 3. 模型路由 → 4. 全局调度护栏与数据备份 → 5. 外观 → 6. 桌宠**。
- **用户画像与渐进询问精修**：「所在时区」改为标准 IANA 时区下拉选择；「长期画像（USER.md）」精简为「用户画像」，去除独立「画像保存与备份」行与「查看四层记忆演进」（保留于「双引擎自进化」视图中，功能零丢失），直接在画像内容下方提供「**保存用户画像**」「**导入用户画像**」「**导出用户画像**」三项操作；「渐进画像询问」设为关闭时保持「询问频率」原位变灰不可编辑，避免布局跳变。
- **单服务商多模型 API 连接与双层模型路由**：「API 连接」按服务商记录已配置密钥（移除「密钥已保存」状态标签及模型细分类），单个服务商 API Key 自动展开支持其全部模型，供会话右下角选择器按会话/节点切换，以及在「模型路由」中独立配置「**默认编排模型**」与「**默认执行模型**」。
- **桌宠 Seedance 24fps 动作预览与自定义形象动画生成**：「桌宠 → 形象与动作预览」切换为真实的 Seedance 2.5（24fps VP9 透明 WebM）`<PetAnimation />` 播放器；后端 SQLite `pet_animation_scenes` 表完整记录全部 50 套桌宠动画的使用场景与生成动画 Prompt 描述；自定义形象时新增「**一键生成桌宠动画**」，若尚未配置视频生成模型的 API Key 则自动跳转至「添加 API 连接」并预选视频生成服务商。

### 新人引导

- 欢迎页左侧品牌图标去掉脉冲动效，仅保留静态 Heron 图标；引导标题统一为「欢迎使用 Heron」，五个步骤内保持不变；**已有用户时点击「新建用户」同样从第 1 步开始完整引导**。
- **去灰底框 + 悬浮说话框排版**：去掉顶部五步灰色胶囊框、左侧桌宠舞台灰底框与右侧列表灰底卡片；左侧去掉「· Heron」标签，改为**上方带指向尖角的悬浮说话框 + 下方透明桌宠**，五步内桌宠位置恒定不跳动。
- **非循环动作 + 待机衔接**：每步开场动作（苏醒挥手 / 侧耳倾听 / 托腮思考 / 看怀表 / 撒羽庆祝）只播放一遍，播完自动无闪烁切入 `idle` 呼吸眨眼待机状态。
- **第 1 步点击切换台词与进度条回顾**：重梳为 7 个宏观特质（`越用越懂你 · Personal Agent`、`全天持续紧盯 · Always-On Agent`、`不止于聊天 · 交付与溯源`、`持续自我进化 · 自主演进`、`数据不出本机 · 安全与隐私`、`模型工具自由 · 模型与生态`、`开源社区共建 · 开源项目`）；改为**由用户点击说话框或「下一句 →」推进台词**，每说完一句右侧落定一条；说话框底部提供分段进度条与 `‹` 向前翻阅按钮，随时回看之前说过的台词且**不影响右侧已出现的条目**。
- **第 4 步跨领域推荐任务**：首发 4 个推荐模板改为覆盖四大不同领域——`AI 七大实验室前沿追踪`（科技前沿）、`悦荔旗舰店荔枝冰酒盯货`（淘宝/京东盯货与付款通知）、`美元与日元换汇好价盯盘`（个人理财）、`假期特价机票与酒店盯价`（差旅出行）。
- 五步台词改写为日常中文口吻，去掉「3 分钟」「ALWAYS-ON PERSONAL AGENT」等英文标语与解释性横幅；后续步骤改用不带框的轻提示文字。

### Verified

- Playwright：标题栏高度 48、仅搜索+通知、搜索占位「搜索」、铃铛标题「通知」、标题栏与侧栏同色、主界面从侧栏右侧开始且居中、折叠后仍居中、设置页主题/桌宠控件生效，25/25 通过。
- 新人引导专项 23/23：首启自动打开、标题恒为「欢迎使用 Heron」、移除 `· Heron`、左栏/台词/步进条/右侧条目均无灰底框、台词位于桌宠上方且五步桌宠坐标完全一致、五步开场动作均不循环（`loop=false`）且播完切入 `idle` 待机动画、第 1 步逐句播完后右侧依次落定 7 条宏观特质（含第 4 条「持续自我进化」）且 1440×900 下无纵向滚动条、点击条目可回看对应第一人称台词。
- 真实 Electron 桌面壳：标题栏无被删按钮、窗口按钮存在、主题与桌宠开关可用（桌宠可见性 false→true），12/12 通过；新人引导在 Electron 中首启非循环 `greeting` 播完平滑切入 `idle` 待机，7 条特质完整展示，无报错。
- 任务、会话与单列用户配置专项：任务会话去重、右侧详情抽屉拖拽调宽与点击空白/跨视图自动收起、个性化「新会话」、单服务商多模型按会话/节点绑定与双层路由、用户配置单列无框与渐进询问原位置灰、50 套桌宠场景/Prompt 入库与自定义形象一键生成缺省跳转，单元测试 22/22 与 Playwright + Electron E2E 全部通过。
- `npm run typecheck` / `npm run build` / `npm run check:secrets` / `npm run desktop:dist` 安装包构建与可执行自检通过；无控制台报错。

## 1.0.3 — 2026-12-12

对 v1.0.2 的两处返工：应用图标改为用户要求的**透明底 + 品牌彩色图案**；会话输入区的工作区选择器重做为 DeepSeek 风格的干净目录列表。

### 应用图标

- 删除 v1.0.2 的深色圆角底方案，`heron.ico` 重做为**透明背景 + 品牌配色**：石板蓝（#3f5a73）实心鸟身、绿/红/蓝三色冠羽、黑色轮廓与眼睛细节。
- 16/24/32/48/64/128/256 七个尺寸各自光学配重（小尺寸实心剪影保证可辨，大尺寸保留细节轮廓），全部真实透明（四角 alpha=0）。
- 48px（Windows 缩放 200% 时任务栏实际取用帧）在深色任务栏上可清楚读出完整鸟形；托盘使用同帧 16/24/32/48 透明 PNG 组合的多分辨率 NativeImage。

### 工作区选择器

- 工作区从对话框内部移出，成为输入框上方独立的一行「📁 目录名 ▾」，与消息输入明确分开。
- 点开的列表只保留目录选择本身：当前目录（✓）、默认工作区、最近目录，以及「＋ 添加工作区…」；删除重复显示的完整路径、说明文字、切换目录 / 打开文件夹 / 复制路径等多余选项。
- 用户配置页与「新建任务」弹窗同步使用同一套紧凑选择器。

### Verified

- Playwright：工作区控件在 composer 外部（独立行）、下拉无绝对路径与重复说明、目录名唯一、当前项✓、「添加工作区」可打开目录选择、聊天页保持相同结构，11/11 通过。
- 图标：`.tmp-icon/heron-icon-qa-v2.png`（浅底/深底/棋盘格 × 7 尺寸）与 `.tmp-icon/heron-icon-dark-zoom-v2.png`（深色任务栏 48–256 放大）；ICO 7 帧、四角 alpha=0、托盘 PNG 与 ICO 帧逐像素一致。
- `npm run typecheck`、`npm run build`、相关单测通过；安装包构建与 exe 图标/内容校验通过。

## 1.0.2 — 2026-12-12

体验修复：Windows 任务栏/托盘图标换成小尺寸可辨的深色鸟图标；应用内更新改走 Chromium 网络栈（跟随系统代理）；左侧栏改为覆盖式抽屉并收敛整个外壳的框线、色调与字号；用户配置彻底移除 Ollama / 离线演示入口；会话内的 API 菜单在单连接时也能打开；DeepSeek 默认模型修正为 `deepseek-flash`。

### 桌面端与更新

- **Windows 应用图标**：`assets/brand/heron.ico` 重制为真正多帧（16/24/32/48/64/128/256）。16/24 使用实心鸟剪影、32-64 使用加粗线稿、128/256 使用标准线稿，统一深色石板圆角底 + 浅色描边；任务栏、托盘、通知与安装包内嵌图标一致。托盘改为用 `heron-app-{16,24,32,48}.png` 组多分辨率 NativeImage，不再把 256px 缩小成细线。
- **应用内更新提速**：安装包下载从 Node 全局 `fetch`（不走系统代理）改为优先 Electron `net.fetch`（Chromium 网络栈，自动使用系统代理/PAC），失败时回退 Node fetch；日志注明 transport。原有 URL 白名单、SHA-256 必填与复核、400MB 上限、`.part` 临时文件、进度事件与取消逻辑全部保留。

### 界面与交互

- **左侧栏改为覆盖式抽屉**：收起/展开时只有侧栏自身滑动，中间主界面不压缩、不位移；任务中心、用户配置、办公套件等全宽页面在侧栏展开时自动让出栏宽，不会被抽屉遮住内容。
- **视觉收敛**：侧栏与主画布使用不同色调（浅色 `#eaeff3` / 深色 `#0f1317`）；去掉标题栏、状态栏、横幅与大部分卡片的装饰性框线；列表卡片改为纯表面 + 极轻阴影；输入框保留边框以便识别。
- **字号提升**：外壳样式中的 9-12.5px 小字统一上调（信息性最少 11.5px，正文 12.5-14px），设置页、任务中心、简报、插件、工作台等页面的解释性小字压缩或删除（约减 1600 汉字），去掉「不是…而是…」「一站式」「赋能」等 AI 腔。
- **会话内 API 菜单**：即使只有一个 API 连接，`API:` 按钮也可点击展开；菜单内提供「＋ 管理 API 连接」直达用户配置，不再因为单连接而禁用。
- **首页与标题栏细节**：去掉首页 slogan 段与多余状态 chips，快捷建议缩为一行；顶栏搜索占位与命令面板提示精简。

### 模型

- **DeepSeek 模型目录修正**：默认目录改为 `deepseek-flash`（主位）与 `deepseek-v4-pro`，移除不存在的 `deepseek-chat` / `deepseek-reasoner` / `deepseek-v3.2` / `deepseek-r1`（仍允许用户手填任意模型 ID）。
- **旧配置迁移**：启动时把历史 `model`、`apiConnections[].model`、`backgroundModel` 以及 `.heron/config.json` 中精确等于 `deepseek-chat` 的值改写为 `deepseek-flash`（仅内置 DeepSeek，幂等，不触碰自定义服务商）。
- **用户配置彻底移除本地运行入口**：删除 Ollama 地址/嗅探/服务商选项与「离线演示模式」开关及相关代码；连接表单与后台轻量模型下拉只保留需要 API Key 的外部服务商；外壳不再显示「演示模式」状态文案。

### Verified

- `npm run typecheck`、`npm run build`、`npm run check:secrets` 通过；75 项相关单测全绿（模型迁移、API 连接、桌面 lib、信息源修复、日报周报、模板等）。
- Playwright 实测：侧栏收起时主界面 composer 坐标与 workspace 宽度不变（310→310 / 1440→1440）、侧栏滑出视口；侧栏与主画布背景色不同；单连接 API 菜单可打开且「管理 API 连接」进入用户配置；设置页无 Ollama / 演示模式字样；当前模型显示 `deepseek-flash`；任务/简报/办公/插件等页面无内容被侧栏遮挡。
- 图标：`.tmp-icon/heron-ico-qa.png` 各尺寸实拍 + 打包 exe 内嵌 7 帧提取与 ICO 逐像素一致；更新下载 E2E（本地 feed + 真实 Electron）走 `chromium-net`、SHA 校验与取消清理通过。
- 真实用户库副本升级：`deepseek-chat` → `deepseek-flash`（settings / apiConnections / config.json），二次迁移返回 0。

## 1.0.1 — 2026-12-12

体验修复版本：重做首次配置引导、修复默认信息源连接异常、打通「任务会话 ⇄ 任务界面」、把日报/周报改成用户自选时间的分层报告、修掉误浮出的「跳到主内容」，按参考设计重做工作区输入区，并把桌宠 50 个场景全部换成 24fps 透明视频。

### 首次配置引导

- **新建用户不再重复「认识 Heron」**：只有首个用户首次启动会看到第 1 步；之后新建用户直接从「创建用户」开始，模型未配置时自动落到「连接模型」。
- **每一步窗口大小一致**：引导弹窗固定 `820 × 680`，切换步骤不再改变窗口大小，内容超长时在窗口内滚动。
- **重写桌宠台词与第 1 步文案**：删掉「不是等你提问才醒来的聊天框，而是…」这类「不是…而是…」句式和「给我接上一颗大脑吧」的说法，桌宠改成陪伴语气；四张能力卡片的说明压缩到一行以内。
- **第 3 步「接入大脑」改为「连接模型」**：只保留一个表单，**服务商、主力模型、Base URL、API Key 四个字段全部由用户自己填写**；删除「自定义网关 / 本地 Ollama / 离线演示模式」三个标签及相关代码（演示模式与 Ollama 仍可在「用户配置」中切换）。
- 步进标签、汇总文案与首屏禁用模型提示同步更新。

### 信息源连接异常修复

- **RSS/Atom 不再被 512KB 硬截断**：`safeFetchText` 支持按调用设置响应上限（默认 8MB），超限时抛出可读错误，不再把截断的 XML 交给解析器。OpenAI 官方博客 feed 约 887KB，此前被截断后报「Closing Tag is not closed.」。
- **DeepMind 官方博客改用有效地址**：`https://deepmind.google/blog/rss.xml`（旧的 `/discover/blog/rss.xml` 已 404）。
- **Hugging Face 官方博客增加镜像回退**：官方地址不可达时自动重试 `hf-mirror.com` 镜像，网络受限也能取到内容。
- **旧用户源自动修复**：新增 `server/source-repair.ts`，升级后自动修正 AI 七大实验室模板创建的坏源并清除错误计数，首屏不再出现「信息源连接异常：OpenAI 官方博客、Google DeepMind 博客、Hugging Face 官方博客」红条；修复幂等，不误伤用户自建源。
- 信息源健康面板中的错误会带上每个地址的简短原因，便于在任务中心排查。

### 任务会话 → 任务界面

- 任务的结果对话顶部新增常驻任务条：显示任务类型（持续盯盘 / 定时计划）、名称与运行状态，并提供「打开任务界面 →」。从任务工作区开启的对话不再是有去无回。

### 日报 / 周报重做

- **用户自己选时间**：日报 / 周报视图内可直接设定推送时间——每日默认 **09:00**，每周默认 **周一 09:00**；开启后也能随时修改。服务端不再使用固定的 env 小时，改为在调度 tick 中按设置与本地时间自动推送。
- **推送幂等**：SQLite `meta` 记录已推送的日/周，重启、跨天、错过时间后的补推都不会重复；空报告不占收件箱。
- **旧默认值迁移**：v1.0.0 曾把「周日 20:00」硬编码默认值写进设置；升级后若周报从未开启，会一次性迁移为新默认「周一 09:00」，不动用户自己改过的时间。
- **分层高信号报告**（不再复制全部任务结果）：
  - 日报：概览数据（完成 / 跳过 / 完成率 / 涉及任务 / 收藏 / 足迹，含与前一天的对比）→ 今日重点 3~5 条（收藏与高信息量优先、同来源去重，每条一句话要点 + 来源 + 时间 + 原文链接）→ 按关注任务的统计行 → 其余产出仅标题 → 个人足迹 → 附录列出全部条目的标题与链接。
  - 周报：概览数据与上周对比 → 本周重点 5~8 条 → 一周节奏（每日数据）→ 来源 / 任务分布与趋势主题 → 附录清单。
- 前端 `BriefingWorkspace` 按分层数据重绘：新增概览摘要卡、重点卡、按任务统计行与可折叠附录，不再把每条任务摘要全文铺在报告里；新增 `summaryLine` / `comparison` / `highlights` / `sections` / `sourceSections` / `appendix` 等 JSON 字段，旧字段保持兼容。

### 「跳到主内容」悬浮按钮修复

- 办公套件的跳过导航链接此前只靠 `translateY(-200%)` 隐藏，但办公区从页面中部开始，隐藏态仍落在可视区域，看起来像突然出现的悬浮按钮。现在默认用 `clip-path` + 1px 尺寸完全隐藏（仍保留键盘可达），仅在键盘聚焦（`:focus-visible`）时展开，点击后立即失焦隐藏，不再移动位置或残留。

### 工作区 UX（对齐参考设计）

- 去掉输入框上方带边框的「工作区：… 切换目录 / 复制路径」工具条，工作区收成输入框左上角一个无边框的「📁 文件夹名 ▾」内联选择器；切换目录、最近目录、默认工作区、在资源管理器打开 / 复制路径都收进它的弹出菜单。
- 删除首屏一排**不可点击**的状态 chips（工作区 / 模型 / 任务数 / 信息源），输入区只保留真正可操作的控件。
- API 切换从输入框下方单独一行移入输入框底部工具栏，与发送按钮同排，减少一层视觉噪音。

### 桌宠动画全量视频化（50 / 50）

- 第一代 10 个逐帧场景（待机/开场/悬停/点击/拖拽/思考/回复/工作/订票/休息）用 Seedance 2.5 flash i2v 重制为 24fps VP9-alpha WebM；复用原有透明首帧合成绿幕板（`compose_plates.py --source existing`），未再消耗 Seedream 首帧费用：首轮 10 条 ¥19.22，开场因首版在 3.2s 从坐姿硬切到站姿重生成 1 条（+¥1.83），合计约 **¥21.05**。
- `process-videos.py` 取景改为整条片段共享**同一变换**（按中位身高缩放 + 统一地面线）：跳跃、被拎起等垂直位移得以保留，消除了逐帧重缩放造成的「大小抽动」；开场（坐→站）按逐帧地面吸附 + 滚动中值，避免悬空/抖动。
- 一次性场景按动作实际落点重新裁剪（开场 4s 收在站立欢呼、点击 3.4s 收在落地害羞笑）；拖拽裁剪为空中扑腾循环（`clipStartMs=500`），松手不再回放整段，改为落地 squash 粒子后回 idle。
- 生成脚本支持 `--only` 直接升级 `status=done` 的第一代场景；`manifest.json` 现为 **50 个视频场景 / 0 个逐帧场景**，画廊进度显示「视频 50 · 逐帧 0」。

### Verified

- `npm run typecheck`（前端 + 服务端）与 `npm run build`、`npm run check:secrets` 通过。
- 引导流程：Playwright 实测 5 步弹窗尺寸恒为 820×680；新建用户从第 2 步开始；第 3 步四字段保存为自定义 OpenAI 兼容服务；「不是…而是…」文案与超一行卡片说明已消失；模型未配置的已有用户自动落到第 3 步。
- 信息源：`tests/source-repair.test.ts`、`tests/templates.test.ts`、`tests/sources-plugins.test.ts` 全绿；真实网络下 OpenAI / DeepMind / Hugging Face（镜像）三个默认源均可抓取解析；用真实用户库副本验证升级后 3 个坏源全部修复、二次修复返回 0 且首屏无红条。
- 日报 / 周报：`tests/digest.test.ts`、`tests/weekly.test.ts`、`tests/digest-push.test.ts`、`tests/briefing-schedule.test.ts` 全绿（默认时间、用户设置、到点只推一次、跨天与重启不重复）。
- 界面：Playwright 36 项断言全过（工作区内联选择器 / 无边框改动、任务会话跳转、日报分层与附录、周报时间选择默认周一 09:00、skip link 默认隐藏且键盘可达、引导流程各步）。
- 桌宠动画：画廊 `/?mode=pet-gallery` 实测 50 卡 / 视频 50 / 逐帧 0，50 个 WebM 全部可解码播放（448×512、时长与清单一致、透明背景），10 个升级场景逐个实测播放，0 控制台错误 / 0 资源 404。

## 1.0.0 — 2026-12-12

首个正式发布版本：一个可直接安装、可离线演示、可在本机长期运行的桌面版个人 AI Agent。

### 发布概要

- **桌面端**：Electron 应用，托盘常驻、开机自启、无边框标题栏、崩溃自愈；GitHub Releases 自动更新（SHA-256 校验，升级保留 workspace 数据）。
- **Agent 运行时**：对话编排 + 隔离 Worker、持久化调度、租约恢复、步数/费用/时长预算与静音时段。
- **59 个插件 · 218 个工具**：通讯、知识、研发、学术、生活订阅五大类；能接 API 的走 API，其余明确走官方接力。
- **34 个专业工作台**：每个工作台一段独立对话与交付物画布，产物可导出 Markdown / 网页 / CSV / Excel / Word / PowerPoint。
- **在线文档 / 表格 / 演示**：107 个 Agent 工具，覆盖编辑、协作、导入导出与放映。
- **4 层 Memory RSI**：核心画像 `USER.md` 可编辑回滚，日报/周报自动沉淀并支持导出。
- **50 个桌宠动画**：10 个逐帧 + 40 个透明视频场景，与 Agent 状态和鼠标交互联动。
- **安全与隐私**：仅监听 `127.0.0.1`、密钥不入库、SSRF/路径/工具边界、外发审批；提示词泄露防护、Host 白名单、日志脱敏。
- **安装包**：`Heron-1.0.0-Setup.exe`（Windows NSIS）；macOS / Linux 在对应系统上打包。

### 多 API 注册/切换、任意位置 Fork、安全加固

#### Added

- **多 API 注册与切换**：设置新增「API 连接」注册表，可同时保存多个「服务商 + 模型 + 凭据」组合（同服务商可多 Key/多模型，含自定义 OpenAI 兼容端点与本地 Ollama）；`activeConnectionId` 决定当前连接，聊天输入框底部提供快速切换器，设置页支持新增/编辑/设为当前/删除。Key 与连接视图分离，只存本地 AppConfig，不写 SQLite、不出现在任何 API 响应。切换只写 settings，`runChat`/`getChatAgent` 每轮重读，因此**生成中的回复不受影响、下一轮模型调用立即使用新 API**。详见 [docs/multi-api-and-fork.md](multi-api-and-fork.md)。
- **任意对话位置 Fork**：`ChatSession` 增加 `parentSessionId/forkedFromMessageId/forkedFromTitle/forkedAt`（schema v21）；每条 user/assistant 消息新增「⑂ 分支」按钮，`POST /api/chat/sessions/:id/fork` 复制到所选消息为止的历史到新会话并自动打开，分支显示来源标题、可继续嵌套 Fork，源会话不变。
- **安全加固**（提示词泄露与本地控制面）：system prompt 统一注入保密 + 不可信内容规则（chat/workbench/pet）；提示词提取检测、输出指纹拦截与 SSE `replace` 纠正；API Key/Token 脱敏贯穿聊天错误、工具输出、最终回复、trace/sources/bootstrap；聊天创建监控的外发通道强制审批、webhook 必须公网；审批动作要求当前用户消息明确授权；聊天工具集过滤 dangerous 风险插件工具；workspace 读取拒绝 `.env`/SSH/证书/凭据/SQLite；新增 Host 白名单中间件，公网隧道仅放行 `/api/hooks/*`。详见 [docs/security-hardening.md](security-hardening.md) 与原始审计 [docs/security-audit-2026-12.md](security-audit-2026-12.md)。

#### Fixed — 应用升级与版本发布（验收问题修复）

- **每次启动都提醒**：有未安装的新版本时，每次打开 Heron 都弹出一次「可以更新了」卡片（不自动消失，可直接进入更新中心）；通知中心对同一版本仍只记一条。
- **还没有 Release 不再报错**：GitHub `releases/latest` 返回 404 时显示「还没有发布过正式版本」；Release 被撤回后客户端不再推送它。
- **版本号单一来源**：`server/version.ts` 运行时读取 `package.json`，不会再出现「升级后仍提示同一版本」。
- **安装包选择**：按平台/CPU 选择 `Setup.exe` / `.dmg` / `.AppImage`，永不选中 `Portable`、`.blockmap`、`latest.yml`；Release 正文可用 `<!-- minSupportedVersion: x.y.z -->`、`<!-- mandatory: true -->` 声明兼容性。
- **下载与安装安全**：渲染进程只能指定版本号，下载地址与 SHA-256 由主进程从本地服务读取并限制在 GitHub 发布域名；必须有 SHA-256；安装只运行主进程校验过的文件并在启动前复验；下载有进度、可取消、不重复下载。`GITHUB_TOKEN` 只发给 `api.github.com`。
- **数据目录跨版本固定**：安装版首次启动把数据目录写入 `%APPDATA%\Heron\data-root.json`，之后所有版本沿用；对外分发的安装包不再携带构建机路径。
- **做到一半的工作**：安装前提示将被暂停的运行中任务并自动备份；退出时主进程经 IPC 让服务端优雅停机（Windows 无 SIGTERM），运行中任务放回队列且不计入重试次数；新版本启动立即接管遗留任务并从断点继续。
- **数据库升级保护**：迁移前自动快照 `pre-upgrade-*.db`，迁移在单个事务中完成；旧版打开新版数据库时不再调低 `user_version`（`alwayson.db` 与 `office.db`）。
- 更新中心：Markdown 渲染更新说明、修复底部布局、文案改为与 NSIS 完成页一致。

#### Verified

- `npx tsx --test tests/api-connections.test.ts tests/chat-fork.test.ts tests/security-prompt.test.ts tests/security-fs.test.ts tests/security-host.test.ts tests/security-monitor-output.test.ts` 全过；隔离服务端 E2E 验证多 API 切换（两个 Mock provider：同会话第 1 轮 A、切换后第 2 轮 B、再切回 A）、Fork 复制/lineage、Host 防 DNS rebinding、source/trace 响应无密钥；真实 Chrome UI E2E 验证设置页连接注册表、聊天快速切换、每条消息 Fork 与血缘条、Electron 冒烟渲染。
- `npm run typecheck`、`npm run build`、`npm run check:secrets` 通过。

### 桌宠 50 场景动画（Seedream 首帧 + Seedance 透明视频）

#### Added

- **桌宠动画扩展为 50 个场景** = 10 个逐帧场景（保留）+ **40 个 Seedance 2.5 flash 图生视频场景**（透明 VP9-alpha WebM，448×512 / 24fps / 每条 1-2s，复杂场景 3-4s）。覆盖智能体运作（搜索/写文档/编码/读邮件/巡检/等定时/完成庆祝/失败/等待确认/重连/记忆整理/进化/多任务/夜间守夜）、用户交互（双击/右键/听打字/目送/欢迎回来/被夸/被批评/久坐提醒）、闲时生活（起床/喝茶/看窗外/追羽毛/梳理/听歌/看书/写日记/折纸飞机/浇花/整理/晒太阳）、节日天气（看雨/数星星/生日/圣诞/热/冷）。完整清单见 [docs/pet-animation-catalog.md](pet-animation-catalog.md)，生产与成本记录见 [docs/pet-animation-batch-notes.md](pet-animation-batch-notes.md)。
- **双引擎播放器**：`web/src/PetAnimation.tsx` 同时支持逐帧与透明视频；视频路径 poster 桥接、`prefers-reduced-motion` 降级、失败回退静态立绘；画廊用 IntersectionObserver 只播放可见卡片，避免 40+ 视频同时解码。
- **状态机与交互扩展**：`server/routes/pet.ts` 新增 13 个 action 与关键词触发（编码/写文档/搜索/消息/巡检/定时/失败/审批/记忆/进化/多任务/夜间守夜）；客户端补双击、右键、输入监听、离开/回来、表扬/批评词、久坐提醒与**闲时轮播**（按时段从 leisure 场景中挑选播放）；主聊天表扬/批评词通过 BroadcastChannel 跨窗口送达桌宠。
- **生成与验收管线**：`gen-keyframes.mjs`（Seedream 绿幕多参考首帧）、`compose_plates.py`、`gen-video-batch.mjs`（`--yes` 审批门禁 + 预算上限）、`process-videos.py`（色键/裁剪/循环选窗/VP9 alpha 编码）、`build-manifest.py`、`overview_sheet.py`、`showcase_video.py`、`keyframe_sheet.py`、`video_qc_metrics.py`。
- 验收产物：`screenshots/pet-anim/all-50-scenes.png`（总览）、`final-gallery-*.png`（50 场景画廊）、`50-scenes-showcase.mp4`（50 动画带标签展示视频）、`final-electron-video-*.png`（真实 Electron 透明播放证据）、`final-verification.json` / `final-electron-verification.json`。

#### Changed

- Seedance 2.5 flash 已开通；视频统一按 i2v 最短 4s 生成（2s/3s 会被 API 拒绝），后处理裁剪到 1-4s；`camera_fixed` 参数在 i2v 下不支持。实测 4s 480p = 39,820 tokens ≈ ¥1.83/条，40 条约 ¥73；首帧约 ¥36；首轮总成本约 ¥110-120。

#### Verified

- `npm run typecheck`、`npm run build` 通过；无头 Chrome 画廊实测 50 张卡、4 个分类分组、进度「已就绪 50 / 目标 50」、视频透明播放且 currentTime 推进、0 控制台错误 / 0 资源 404。
- 真实 Electron 实测：51 个场景 chips，搜索/喝茶视频场景与订票逐帧场景在透明桌宠窗口内正常播放（视频 448×512、`currentTime` 推进、窗口 body 透明），0 错误；证据 `screenshots/pet-anim/final-electron-*.png`。

### 桌宠逐帧动画（10 场景，第一代）

#### Added

- **桌宠逐帧动画系统**：用 Seedream 5.0 Pro（`doubao-seedream-5-0-pro-260628`，透明背景模式）为白鹭桌宠生成 **10 个高频场景 × 6 帧**的透明精灵表，逐帧播放器（`web/src/PetAnimation.tsx`）带帧间交叉淡化、预加载、per-frame 停留时长与 `prefers-reduced-motion` 降级；静态立绘 / 自定义形象 / 素材缺失时自动回退原有 CSS 动作。详见 [docs/pet-animations.md](pet-animations.md)。
  - 场景：待机呼吸、开场醒来挥手、鼠标滑过探头、点击被戳反应、拖拽被拎起滑翔、思考托腮、回复说话、工作敲键盘、**订票递登机牌**、休息打盹。
  - 角色 ID 一致性：把 4 张既有立绘合成单张透明四姿态参考图（`assets/pet/animations/reference/master-ref.png`），作为每次生成的唯一 image 参考并锁定角色描述；10 套动画的脸、发型、护目镜、蝴蝶结、服装、羽翼与配色保持一致。
  - 新增 `booking` / `thinking` / `replying` 三个服务端 PetAction：running 任务标题命中订票/机票/航班/酒店/行程/火车/高铁等关键词时播订票动画；`Runtime.petChatMoment` 在主聊天或桌宠聊天期间推送 thinking → replying（SSE `pet_updated`）。
  - 新增验收画廊 `/?mode=pet-gallery`：10 个场景大图循环、触发说明、循环/单次角标与重播按钮；场景预览 chip 扩展为「自动 + 10 场景」。
  - **开场表演与重新呼出**：桌宠首次出现时先完整播放 `greeting`（打盹→伸懒腰→挥手→欢呼）再回落到环境动作；从托盘/顶栏重新呼出时 Electron 主进程发送 `pet:command -> show-greeting` 重播开场，任何鼠标交互或对话会立即打断。
  - 新增生成/组装脚本：`scripts/pet-anim/gen-scenes.mjs`、`assemble.py`、`montage.py`、`gen-seedance.mjs`、`video_to_frames.py`；Seedance 视频升级管线已实现并完成本地色键/解码冒烟测试（当前方舟账号未开通 Seedance 模型，`ModelNotOpen`，开通后一条命令升级为 24fps）。
  - 新增验收脚本：`scripts/pet-anim/verify-ui.mjs`（无头 Chrome）、`verify-electron.mjs`（真实 Electron 桌宠交互）、`verify-electron-chat.mjs`（对话 thinking→replying）。
  - 顺带修复：`recentDone` 使用 UTC `finishedAt` 与本地日期比较导致 UTC+8 时任务完成庆祝动作不触发；逐帧播放器两层交叉淡化后未移除底层导致姿态重影。

#### Verified

- `npm run typecheck`、`npm run build`、`npm run check:secrets` 通过；无头 Chrome 实测 10 场景可预览、hover/click/drag/对话/订票/夜间状态切换、画廊 10 卡、无控制台错误与 404。
- 真实 Electron 实测：透明桌宠窗口内动画帧正常推进、hover/click/订票场景切换、开场表演与重新呼出重播、桌宠对话 thinking→replying 并收到真实模型回复；证据在 `screenshots/pet-anim/electron-*.png` 与 `electron-*.json`。

## 0.33.0 — 2026-12-10

### Added

- **生活订阅（机酒 / 外卖 / 购物 / 求职）**：新增 9 个内置插件、9 种来源类型、15 个 Agent 工具：
  - `rail12306`：12306 公开余票查询、站名/三字码解析、按席别余票订阅；购票始终跳官方渠道。
  - `travel`：机票/酒店每日查价提醒 + 携程/Trip.com/美团酒店直达；可选自建价格接口做真实降价提醒。
  - `meituan` / `dianping`：按餐次/探店时间提醒 + 美团外卖、点评搜索直达；可选自建优惠接口。
  - `jd` / `taobao`：京东联盟、淘宝客商品搜索与预算/券后价订阅；无凭据时为官方搜索/购物车接力。
  - `boss` / `maimai`：求职搜索接力和可选会话/自建接口；不自动投递、不冒充沟通。
  - `jobs_feed`：Remotive / Arbeitnow 免 Key 公开职位源，关键词/地点/远程过滤。
  - 新增 `web/src/LifeWorkspace.tsx`「生活订阅」界面：四类订阅创建、立即检查、删除与最近结果；新增 [接入调研](integrations.md) 记录 API 可行性、凭据、边界与 ToS 风险。
- **桌面标题栏**：主窗口 `frame: false`，新增 `TitleBar`：最左 Heron 菜单（新对话 / 新任务 / 检查更新 / 关于）、第二个侧栏收起/展开按钮（localStorage 持久化）、右侧最小化/最大化/关闭；窗口拖动、双击最大化、键盘菜单与 `-webkit-app-region` 完整支持。新增 `windowControls` preload IPC，主进程校验发送方。
- **版本更新中心**：新增 `server/updates.ts`：启动后检查一次 + 每天 09:00 固定检查；GitHub Release 或 Heron manifest 解析、semver 比较、每版本只通知一次、兼容 `minSupportedVersion`；全局 `/api/updates`、`/api/updates/check`、`/api/updates/backup`。桌面端新增安装包流式下载、SHA-256 校验、目录白名单与安装启动 IPC；前端 `UpdateModal` 展示版本、说明、兼容提示、备份与安装。
- **桌宠 1 秒动画**：新增 `coding` 与 `writing` 动作与 1s CSS/SVG 场景循环（显示器/代码行/键盘、纸张/笔/墨迹），新增场景预览切换与 `prefers-reduced-motion` 降级；服务端按任务/活动标题关键词自动选择动作。

### Changed

- 内置插件 50 → **59**，工具总数 203 → **218**；`SourceType` 新增 `rail12306`、`flight_hotel`、`meituan`、`dianping`、`jd`、`taobao`、`boss`、`maimai`、`jobs_feed`。
- 版本号提升到 0.33.0（package、server/version、README 徽章与 changelog 同步）。

### Verified

- 新增 `tests/life-plugins.test.ts`（签名、12306 解析、联盟响应归一化、公开职位源、插件注册）与 `tests/updates.test.ts`（semver、manifest、每日调度、去重通知、失败降级），**14 项全绿**。
- `npm run typecheck`、`npm run build`、`npm run check:secrets` 通过；Electron Playwright 实测标题栏（3 个窗口按钮、菜单、侧栏 248px→0→248px）、更新中心、生活订阅页与桌宠 coding/writing 场景（410×520、动画均为 1s、无滚动条、零外部请求）。
- 更新链路集成实测：本地 manifest 返回 9.9.9 后 `/api/updates` 标记可用、通知中心出现「Heron 9.9.9 已发布」、`/api/updates/backup` 为 1 个用户成功创建备份；窗口控制实测最大化/还原/最小化/关闭均生效。

## 0.32.0 — 2026-12-10

### Fixed

- **万行表格读取性能（O(n²) → 线性）**：`server/apps/sheets/model.ts` 的 `normalizeCells` 在逐格循环内调用 `Object.keys(cells).length` 判断 20 万格上限，导致工作簿归一化随单元格数平方增长——1 万行 × 8 列读取会挂起服务数分钟。改为 O(1) 计数器后：1.6 万格归一化 **20.2s → 10ms**，1 万行表格读取 **>5 分钟 → 787ms**，编辑器打开约 1.5s（不含稳定等待）。
- 新增 `tests/office-perf.test.ts` 回归用例「10k-row workbooks normalize and read in linear time」，防止 O(n²) 行为回归。

### Added

- **飞书对标最终验收报告** [`docs/office-suite/ACCEPTANCE.md`](office-suite/ACCEPTANCE.md)：交付概览（50 插件 / 203 工具 / 办公 107 工具）、三应用功能覆盖、测试与 E2E 统计、性能验收数据、已知差异（5 项明示）、验收结论与复现命令。
- 对照表最终复核：91 行功能项 **86 项 ✅**，5 项明示差异（只读分享链接 P3、文档表格单元格多块 P2、drawio/UML P2、飞书外部 Block、实时多人协同），均记录原因与降级方式。

### Changed

- 版本号提升到 0.32.0（文档、README、版本徽章同步）；办公工具 spec 65,963 字符（预算 ≤68,000）。

### Verified

- 办公套件 + 搜索相关测试 **449 项全绿**；类型检查、生产构建、密钥扫描通过。
- UI E2E **163 处断言**全部通过；桌面应用重启后版本 0.32.0，`capabilities` 返回 107 个办公工具。
- 性能实测：400 块文档创建 227ms / 读取 18ms / 打开 ~0.37s；1 万行表格写入 668ms / 读取 787ms；80 页演示打开 ~0.46s。

## 0.31.0 — 2026-12-09

### Added

- **飞书对标 Batch 16：在线文档**
  - **多段落引用容器**：新增块类型 `quote_container`（1–20 个受限子块、4 种语气：默认/提示/警告/技巧、可折叠）；编辑器内回车新增段落、Backspace 拆分、拖拽/复制、Slash 菜单与样式切换；HTML/DOCX/Markdown 导出、演示模式、长图、锁定/版本只读渲染一致。
  - **阅读态**：顶栏一键只读预览（隐藏格式栏/块控件/拖拽手柄/评论输入、评论标记只读），保留导出/打印/演示/目录；Esc 退出、URL `?read=1` 刷新保持、锁定文档显示只读徽标与提示。
- **飞书对标 Batch 16：在线表格**
  - **打印设置与分页预览**：`printSetup`（打印区域/标题行/标题列/页边距/纸张/方向/缩放/主题/网格/行列标题/页码），`GET /print` 只读分页计算（多页缩略、当前页高亮、键盘翻页、估算 warnings）；打印 CSS 分页符、每页重复标题行/列、彩色/灰阶/深色主题；面板含重置/预览/打印。
- **飞书对标 Batch 16：在线演示**
  - **打印主题**：打印与 HTML 导出支持彩色/灰阶/深色（`printTheme`，响应头回显），深色模式保持幻灯片元素颜色可读。
  - **放映/演讲者无障碍**：HUD/控制台 ARIA 状态、焦点陷阱与焦点返还、aria-live 页/自动放映播报、快捷键总览弹层（`?`）、画布元素 `role=button` + Tab 聚焦 + Enter 选中、`:focus-visible` 高对比。
- **飞书对标 Batch 16：通用无障碍**
  - 办公外壳：`?` 全局快捷键总览（通用/文档/表格/演示分组、焦点陷阱、Esc/遮罩关闭）、回收站确认弹层默认聚焦「取消」、aria-live 统一通知、skip link 与 main 区域、tablist ARIA。

### Changed

- 内置插件 50 个 / 工具总数 **203**；办公套件工具 **107**（docs 30、sheets 43、slides 27、core 7），spec 合计 65,963 字符（预算 ≤68,000）。
- 版本号提升到 0.31.0（文档、README、版本徽章同步）。

### Verified

- 办公套件 + 搜索相关测试 **448 项全绿**：docs 104、sheets 149、slides 139、shell-a11y 11、foundation 7、trash 10、search-integration 9、search 5、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增引用容器/阅读态、打印面板分页预览与运行、打印主题、快捷键总览等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.31.0，套件 Agent 工具 107 正常。

## 0.30.0 — 2026-12-09

### Added

- **飞书对标 Batch 15：在线文档**
  - **标题 H1–H6 + 标题折叠**：heading `level` 扩到 1–6（规范化/大纲/TOC/HTML/DOCX/Markdown/Word 导入/演示分页全同步）；编辑器标题折叠按钮（隐藏更深层级子块、显示折叠计数、会话级不写库、键盘可用），Slash/`#` 快捷均支持 H1–H6。
  - **页面设置**：`pageSetup`（页眉/页脚/页码/起始页），编辑器弹层自动保存；打印 CSS 页边距/页码计数器、HTML 导出页眉页脚容器、DOCX Header/Footer + PAGE 域 + 起始页，Markdown 导出提示忽略。
- **飞书对标 Batch 15：在线表格**
  - **隐藏行列/分组折叠补齐**：分组 `level` 1–7 与 `outline` PATCH、隐藏/折叠可见性统计、CSV/TSV 跳过隐藏行列 + warning、XLSX 原生 outlineLevel；前端层级条 + 隐藏提示/一键显示全部。
  - **查找替换增强**：`GET /find`、`POST /replace` 支持正则/大小写/整格/范围（A1:D20、Sheet!A1、A:A、1:5），正则捕获组替换、公式跳过、逐个/全部、命中上限；工具 `sheets_find`/`sheets_replace` 扩展参数。
  - **复制子表审计补测**（既有能力，含隐藏/分组/图表/透视源重映射）。
- **飞书对标 Batch 15：在线演示**
  - **自定义版式**：`customLayouts`（≤20，基于 8 内置版式，可复制/新建/删除/改名，使用页删除回退 base）；版式面板管理；PPTX 映射 base + warning；新增 `slides_manage_layout` 工具（27 个）。
  - **备注视图增强**：演讲者计时器开始/暂停/重置、备注字号小/中/大与折叠、换页滚动同步；备注打印字号参数与校验。

### Changed

- 内置插件 50 个 / 工具总数 **202 → 203**；办公套件工具 **106 → 107**（docs 30、sheets 43、slides 27、core 7），spec 合计 64,640 字符（预算 ≤68,000）。
- 版本号提升到 0.30.0（文档、README、版本徽章同步）。

### Verified

- 办公套件 + 搜索相关测试 **421 项全绿**：docs 100、sheets 144、slides 132、foundation 7、trash 10、search-integration 9、search 5、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增页面设置/标题折叠、隐藏行列提示、查找正则、自定义版式/备注字号等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.30.0，套件 Agent 工具 107 正常。

## 0.29.0 — 2026-12-09

### Added

- **飞书对标 Batch 14：在线文档**
  - **评论富文本**：评论/回复支持受限 Markdown（粗体/斜体/删除线/行内代码/链接 + 换行，与 @提及/图片附件共存），服务端 `parseCommentRichText` 统一解析、存储保持原文、读取返回 `segments`；前端格式工具条（作用于选区）、按段安全渲染（无 innerHTML）、链接新窗口打开；评论作者可编辑正文（PATCH，支持 expectedRevision）。
- **飞书对标 Batch 14：在线表格**
  - **趋势线扩展**：`polynomial`（2–3 阶）、`exponential`、`logarithmic`，最小二乘/正规方程拟合，退化时中文警告并退回线性；图表面板新增类型/阶数，图例显示 R² 与「已退回线性」。
  - **透视层级展开/折叠**：多行字段返回 `hierarchy`，父级聚合行 + 缩进子行 + ▸/▾ 切换，`expanded[]` 持久化，全部展开/折叠；CSV/预览与 XLSX warning 同步。
- **飞书对标 Batch 14：在线演示**
  - **动画「同时/之后」编排**：`startMode:"after"|"with"`，时间轴逐行切换；播放计划/HTML/PPTX 均按绝对开始时间，PPTX 导出与导入可还原。
  - **录制剪辑**：录制停止后起止滑杆（0.1s 步进、最少 0.5s）、video 预览/播放、canvas + MediaRecorder 重新导出裁剪 webm；不支持时回退原始录制。

### Changed

- 内置插件 50 个 / 工具总数 **202**（办公 106：docs 30、sheets 43、slides 26、core 7），spec 合计 63,156 字符（foundation 预算上调至 ≤68,000）。
- 版本号提升到 0.29.0（文档、README、版本徽章同步）。

### Verified

- 办公套件 + 搜索相关测试 **407 项全绿**：docs 97、sheets 140、slides 125、foundation 7、trash 10、search-integration 9、search 5、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增评论格式工具条/编辑、趋势线选项、透视层级切换、动画同时/之后等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.29.0，套件 Agent 工具 106 正常。

## 0.28.0 — 2026-12-09

### Added

- **飞书对标 Batch 13：在线文档**
  - **与文档对话（Ask AI）**：`POST /docs/:id/ask` —— 确定性关键词检索选出 ≤5 个引用块（覆盖正文/列表/代码/表格/分栏/脚注/提醒），模型只依据引用回答并标注 `[n]`，回答附引用列表；支持选区问答与最近 6 轮多轮上下文；前端聊天面板（气泡/Enter 发送/清空/引用点击定位高亮/插入文末或光标后/复制）；只读不推进 revision，未配置模型/超长/失败均有中文错误。
- **飞书对标 Batch 13：在线表格**
  - **透视字段高级设置与刷新**：`fieldOptions`（行/列字段排序、值筛选、TopN 1–100）进入计算引擎（与计算字段/页筛选组合、中文自然排序），`POST .../pivot-tables/:pid/refresh` 只读重算并返回刷新时间；面板新增字段设置区与刷新按钮、最后刷新时间/结果行数。
  - **单元格评论图片附件**：评论/回复支持 ≤4 张图片（缩略图/大图预览），服务端校验数量/大小/MIME/URL，`sheets_comment` 工具支持 attachments。
- **飞书对标 Batch 13：在线演示**
  - **幻灯片评论图片附件**（≤4 张、预览层、工具支持）。
  - **元素锁定**：`SlideElement.locked` —— 不可拖动/缩放/旋转/删除/双击编辑，批量操作跳过并提示，复制保留锁定；放映/打印/HTML/PPTX 导出不受影响；属性面板与 L 快捷键锁定/解锁。

### Changed

- 内置插件 50 个 / 工具总数 **202**（办公 106：docs 30、sheets 43、slides 26、core 7），spec 合计 62,790 字符（预算 ≤64,000）。
- 版本号提升到 0.28.0（文档、README、版本徽章同步）。

### Verified

- 办公套件 + 搜索相关测试 **390 项全绿**：docs 92、sheets 135、slides 118、foundation 7、trash 10、search-integration 9、search 5、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增 Ask AI 面板、透视字段设置/刷新、表格/演示评论图片按钮、元素锁定等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.28.0，套件 Agent 工具 106 正常。

## 0.27.0 — 2026-12-09

### Added

- **飞书对标 Batch 12：通用集成**
  - **主搜索接入办公内容**：`GET /api/search` 新增 `office[]`（最多 8 条，更新时间倒序；不注入时保持旧结构向后兼容），全局搜索页新增「办公套件」分区（图标/标题/应用/摘要），点击直达文档/表格/演示编辑器；空查询/无数据/office.db 异常均安全降级；办公首页新增「最近打开 / 收藏」聚合条（`/api/office/overview` 扩展）。
- **飞书对标 Batch 12：在线文档**
  - **文档演示模式**：一键全屏演示，按 H1（可选 H2）或自动分页（块数/估算高度，大块不拆分并按比例缩放），只读渲染（目录/脚注按页重新编号），键盘翻页（←/→/Space/Home/End/F/?/Esc）、自动播放（5/10/20s）、进度条与帮助浮层。
- **飞书对标 Batch 12：在线表格**
  - **多列筛选叠加**：`SheetFilter.conditions[]` + AND/OR（旧单列完全兼容），表头下拉条件列表/添加到筛选/清除全部、筛选面板与筛选视图同步、`readRange` 返回隐藏行；XLSX 导出给 warning。
  - **AI 条件格式建议一键应用**：AI/确定性回退生成结构化规则建议（预览原因），`POST .../conditional-formats/apply` 批量应用（≤10 条、保护/expectedRevision 校验）；新增 `sheets_ai_format` 工具（43 个）。
- **飞书对标 Batch 12：在线演示**
  - **自动放映**：`DeckContent.autoPlay`（每页 1–120s、循环、暂停/进度），HUD 与演讲者视图同步，手动翻页暂停计时。
  - **幻灯片编号**：`showSlideNumbers`/`slideNumberStart`，放映/打印/HTML/PPTX 文本页码，`footerText` 支持 `{page}`。

### Changed

- 内置插件 50 个 / 工具总数 **201 → 202**；办公套件工具 **105 → 106**（docs 30、sheets 43、slides 26、core 7），spec 合计 62,143 字符（预算 ≤64,000）。
- 版本号提升到 0.27.0（文档、README、版本徽章同步）。

### Verified

- 办公套件 + 搜索相关测试 **377 项全绿**：docs 90、sheets 131、slides 111、foundation 7、trash 10、search-integration 9、search 3+escape 2、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增全局搜索办公分区/直达、文档演示模式、多列筛选与 AI 条件格式、自动放映/页码开关等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.27.0，套件 Agent 工具 106 正常。

## 0.26.0 — 2026-12-09

### Added

- **飞书对标 Batch 11：在线文档**
  - **整篇 AI 翻译生成副本**：`POST /docs/:id/translate`（目标语言/可选标题），保留标题层级、列表、表格、代码块、链接、公式/脚注/提醒 token；新文档继承父页面/文件夹/图标/封面/页面设置并记录 `meta.translatedFrom`，原文不变；未配置模型/超长/失败均有中文错误；新增 `docs_translate` 工具（30 个），列表与标题显示「译文」徽标并可回原文。
- **飞书对标 Batch 11：在线表格**
  - **原生 XLSX 数据透视表**：新增 `xlsx-pivots.ts`（ZIP/OOXML 后处理），生成 pivotCacheDefinition/Records + pivotTable 部件，row/column/value/page 字段与 sum/count/average/min/max 聚合映射，缓存 ≤5000 行、≤10 表；计算字段跳过 + 中文 warning；真机 Excel 16 打开验证（5 张透视表 + 原生图表同簿无修复提示）。
- **飞书对标 Batch 11：在线演示**
  - **隐藏幻灯片**：`Slide.hidden`，缩略图斜纹/眼睛角标、单页与批量隐藏/显示、放映/打印/HTML 默认跳过（页码按可见页重算）、PPTX `show="0"` 往返。
  - **分节拖拽排序**与**母版页脚占位符**（`footerText` + `placeholders.footer`，新建页自动生成页脚、布局面板可编辑、PPTX 普通文本框 + 说明）。
- **飞书对标 Batch 11：通用**
  - **跨应用回收站**：`GET /api/office/trash`、批量 `restore`/彻底 `DELETE`（逐项结果、部分失败隔离、单批 ≤200）；`office_trash` 工具（office_core 6 → 7）；套件顶部「回收站」面板（应用筛选/计数/多选/批量恢复/彻底删除二次确认/分页/深浅主题）。

### Changed

- 内置插件 50 个 / 工具总数 **199 → 201**；办公套件工具 **103 → 105**（docs 30、sheets 42、slides 26、core 7），spec 合计 60,953 字符（预算 ≤64,000）。
- 版本号提升到 0.26.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **349 项全绿**：foundation 7、docs 87、sheets 126、slides 105、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5、trash 10。
- UI E2E 全部通过（新增回收站面板、整篇翻译入口、隐藏幻灯片角标、原生透视表导出等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.26.0，套件 Agent 工具 105 正常。

## 0.25.0 — 2026-12-09

### Added

- **飞书对标 Batch 10：在线文档**
  - **目录导航组件设置**：TOC 块支持标题层级（1–4）、隐藏指定标题（≤30）、显示页码、条目样式（bullet/numbered/plain）；编辑器齿轮弹层实时预览；HTML/DOCX/打印共用同一过滤规则（HTML 打印用 `target-counter` 显示页码），Markdown 降级链接列表。
  - **智能排版**：一键整理文档——合并连续空行/删除文首文末空段落/删除空标题/清理首尾与全角空格/收敛列表缩进/删除空引用与空高亮块/可选裁剪表格末尾空行列；应用前展示排版报告（统计与变更预览），一次 PATCH + 一次撤销快照，可撤销，幂等。
- **飞书对标 Batch 10：在线表格**
  - **AI 执行动作**：确定性清洗 `POST /sheets/:id/clean`（不可见字符/全角转半角/空格/空值/日期统一/数字文本/可选百分比，带 expectedRevision 与保护校验、无变更不写库）与「撤销清洗」；「按选区生成图表」AI 返回结构化推荐（无模型/失败时确定性回退），一键创建图表。
  - **表头筛选按钮**：筛选区域表头每列下拉（升序/降序、唯一值多选 + 搜索、文本筛选包含/不包含/开头/结尾、隐藏空值、清除），已筛选列高亮、与筛选面板/筛选视图共存；`autoFilter` 持久化、XLSX 导出给出 warning。
- **飞书对标 Batch 10：在线演示**
  - **母版占位符内容继承**：8 版式默认 title/body 占位符，新建页/切版式自动生成并继承布局样式；编辑占位符保持样式、显式改样式即解除继承；布局面板可编辑占位符位置尺寸；PPTX 导出写 `<p:ph>` 占位符、导入识别还原。
  - **元素超链接 / 动作**：元素可跳转到指定页或打开 http(s) 网址（每页 ≤20、全稿 ≤200），画布 🔗 角标，放映点击跳转/打开，HTML 导出锚点与链接，PPTX hyperlink 往返（表格/图表/组合给 warning）。

### Changed

- 内置插件 50 个 / 工具总数 **199**；办公套件工具 **103**（docs 29、sheets 42、slides 26、core 6），spec 合计 59,617 字符（预算 ≤64,000）。
- 版本号提升到 0.25.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **326 项全绿**：foundation 7、docs 86、sheets 122、slides 97、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增 TOC 设置弹层、智能排版报告、表头筛选下拉、演示占位符/超链接角标等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.25.0，套件 Agent 工具 103 正常。

## 0.24.0 — 2026-12-09

### Added

- **飞书对标 Batch 9：在线文档**
  - **块多选与批量操作**：Shift+点击区间、Ctrl/Cmd+点击切换、Ctrl/Cmd+A 全选、Esc 取消；多选高亮与底部工具条；批量删除/复制/剪切/粘贴（内部剪贴板保留结构样式并生成新 id）、批量缩进 ±1、批量转正文/无序列表/待办/高亮块；Ctrl/Cmd+C/X/V、Delete、Tab/Shift+Tab；单次模型变更便于撤销与自动保存。
  - **页面树增强**：`treeOrder` 同级排序、首页树节点拖拽（成为子页面/同级前后/根，防环与深度 5、乐观更新失败回滚）、`subpage_list` 块 `showDepth`/`hideEmpty` 设置与 HTML 导出遵循。
- **飞书对标 Batch 9：在线表格**
  - **图表 11 → 15**：气泡（X/Y/大小 3 列）、瀑布（首值+增减+合计）、子弹（实际+目标）、热力（二维矩阵色阶）；原生 XLSX 导出气泡为 `c:bubbleChart`，其余降级经典图表并给中文 warnings。
  - **条件格式增强**：图标集扩到 7 种（5 箭头/5 星/3 旗标/4 交通灯等）、数据条方向/实心/边框/负值色、排名百分比；XLSX 映射与前端渲染同步。
- **飞书对标 Batch 9：在线演示**
  - **演讲者多屏**：检测多屏并选择观众窗口屏幕（主屏/副屏/自动），`window.open` + moveTo/resizeTo 定位、F 全屏、M 移至下一屏，popup 被拦截退化为同窗口；控制台显示观众窗口屏幕状态。
  - **拖拽排序**：幻灯片缩略图拖拽重排（同节内/跨节移入，失败回滚、revision 一次写）、动画时间轴行同组内拖拽重排。

### Fixed

- 本批实施过程中遇到一次编码事故（子代理用 PowerShell ANSI 读写导致 `tests/office-sheets.test.ts` 乱码损坏）与并行代理异常退出；已通过 DSH 会话事件日志逐字节恢复测试文件（损坏前后 532,549 字节完全一致）并补齐三个应用的接线、测试与文档。详见 `docs/office-suite/PLAN.md` 与各应用文档。

### Changed

- 内置插件 50 个 / 工具总数 **198**（办公 102：docs 29、sheets 41、slides 26、core 6），spec 合计 56,747 字符（预算 ≤60,000）。
- 版本号提升到 0.24.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **309 项全绿**：foundation 7、docs 83、sheets 116、slides 89、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增块多选工具条、气泡/热力图渲染、演示多屏控制台与拖拽属性等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.24.0，套件 Agent 工具 102 正常。

## 0.23.0 — 2026-12-09

### Added

- **飞书对标 Batch 8：在线文档**
  - **评论图片附件**：评论/回复可上传 ≤4 张图片（png/jpeg/webp/gif，单张 ≤5MB），缩略图预览、删除、大图查看层；服务端校验数量/大小/MIME/URL（data URL 自动落盘），Agent `docs_add_comment` 支持 `attachments`。
  - **@所有人**：评论 token `@{all}` 渲染「@所有人」胶囊，`@` 菜单可选；无通知/组织语义（已文档化）。
  - **AI 扩展**：新增「生成大纲」（Markdown 章节大纲，可插入文末）与「改写选中」（≤2000 字，可替换选中），AI 动作共 6 个；未配置模型/无选区有中文提示。
- **飞书对标 Batch 8：在线表格**
  - **原生 XLSX 图表导出**：零依赖 ZIP+OOXML 后处理，写入 `xl/charts/chartN.xml` 与 `xl/drawings/drawingN.xml`（twoCellAnchor 锚点按位置换算），column/bar/line/area/pie/scatter/radar 精确映射、combo 简化为柱+线组合、漏斗/仪表盘/树状降级为经典图表并给 warnings；≤50 图表、无图表不重写 ZIP、失败回退原文；真机 Excel COM 打开复核通过。
- **飞书对标 Batch 8：在线演示**
  - **演示 AI**：`POST /slides/:id/ai`（大纲/演讲备注/设计建议/整稿摘要），outline 返回结构化页列表并可「追加为新页面」，notes 可填入当前页备注；只读不写 deck、不推进 revision；未配置模型 400。
  - **录制摄像头画中画**：录制时可开启摄像头，canvas 合成屏幕 + 圆形摄像头小窗（四角/三档大小），输出 WebM；权限被拒自动回退只录屏幕；纯前端不写服务端。

### Changed

- 内置插件 50 个 / 工具总数 **198**（办公 102：docs 29、sheets 41、slides 26、core 6），spec 合计 55,640 字符（预算 ≤60,000）。
- 版本号提升到 0.23.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **290 项全绿**：foundation 7、docs 79、sheets 108、slides 82、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增评论图片附件/@所有人胶囊、文档 AI 大纲/改写按钮、演示 AI 面板等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.23.0，套件 Agent 工具 102 正常。

## 0.22.0 — 2026-12-09

### Added

- **飞书对标 Batch 7：在线文档**
  - **评论 @提及**：评论/回复正文支持 `@{user:名字}` / `@{doc:文档id:标题}` token，输入 `@` 弹出用户与最近文档菜单，渲染为胶囊；@文档点击跳转（先保存）；服务端纯函数解析、非法 token 降级纯文本、正文上限 4000；Agent `docs_add_comment` 可用 token。
  - **导出长图 PNG**：顶栏导出菜单新增「导出长图」，前端将只读正文序列化为 SVG `foreignObject` → canvas → PNG 下载，4000px 分页多张、2× 缩放（受边长/像素收敛）、图片转 data URL、iframe 占位、失败中文提示与 loading。
- **飞书对标 Batch 7：在线表格**
  - **表格 AI 助手**：`POST /sheets/:id/ai` 四个动作 —— 区域摘要、公式解释、自然语言生成公式、数据清洗建议（≤500×20 区域截断提示，temperature 0.2，30s 超时）；未配置模型 400 `ai_unavailable`；编辑器 AI 面板支持结果预览/复制/插入公式到当前单元格。
  - **图表数据表与趋势线**：图表配置新增 `showDataTable` 与 `trendline`（线性最小二乘 / 移动平均 2–20 期，颜色），前端 SVG 绘制数据表与趋势线、编辑面板开关，XLSX 导出给中文 warnings。
- **飞书对标 Batch 7：在线演示**
  - **PPTX 导入还原**：解析 `<p:transition>`（6 种切换）、`<p:timing>`（11 种元素动画：类型/方向/时长/延迟/顺序，best-effort 映射）与 `p14:sectionLst`（分节名称与页归属），导入响应新增 `stats {slides,transitions,animations,sections}`，工具文本展示还原摘要；与导出器形成完整往返。

### Changed

- 内置插件 50 个 / 工具总数 **198**（办公 102：docs 29、sheets 41、slides 26、core 6），spec 合计 55,516 字符（预算 ≤60,000）。
- 版本号提升到 0.22.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **279 项全绿**：foundation 7、docs 77、sheets 105、slides 76、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增评论 @提及胶囊、长图导出入口、表格 AI 面板、图表数据表/趋势线、PPTX 导入还原 stats 等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.22.0，套件 Agent 工具 102 正常。

## 0.21.0 — 2026-12-09

### Added

- **飞书对标 Batch 6：评论与标注（三个应用）**
  - **在线文档 · 图片区域评论标注**：图片工具条「框选评论」拖拽矩形 → 创建带 `anchor:{blockId,rect}` 的评论；图片上按线程顺序渲染编号标记（hover 摘要、点击定位）、已解决灰化、未解决数量徽标；评论面板显示「图片区域 n」并可定位高亮；`docs_add_comment` 支持 anchor（Agent 可指出图片具体区域问题）。
  - **在线表格 · 单元格/区域评论线程**：独立 `office_sheet_comments` 表（根评论 + 回复 + 解决/重开/删除 + 定位），单元格红色三角指示器与未解决数，评论面板按 ref 分组、回复/解决/删除与跳转；HTTP 4 端点 + `sheets_comment` 工具；评论不写工作簿、不推进 revision。
  - **在线演示 · 幻灯片/元素评论线程**：独立 `office_slide_comments` 表，按页分组的评论抽屉、当前页/选中元素快捷发表、回复/解决/删除/跳转选中元素、缩略图未解决角标、画布元素评论标记；HTTP 4 端点 + `slides_comment` 工具；删页/删元素/整稿变更级联清理孤儿评论。
- 三个应用的评论表均为模块内幂等建表，旧 office.db 平滑升级；评论均为纯文本、无 @/图片附件/多级回复（已文档化）。

### Changed

- 内置插件 50 个 / 工具总数 **196 → 198**；办公套件工具 **100 → 102**（docs 29、sheets 41、slides 26、core 6），spec 合计 54,725 字符（预算 ≤60,000）。
- 版本号提升到 0.21.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **265 项全绿**：foundation 7、docs 75、sheets 99、slides 70、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增文档图片框选评论标记、表格评论创建/指示器、演示评论面板等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.21.0，套件 Agent 工具 102 正常。

## 0.20.0 — 2026-12-09

### Added

- **飞书对标 Batch 5：在线文档**
  - **AI 写作助手**：接 Heron 已配置模型，支持摘要/续写/润色/翻译；`POST /docs/:id/ai`（可注入 runner，30s 超时）；未配置模型返回 400 `ai_unavailable`、上游失败 502、超时 `ai_timeout`；编辑器 AI 面板支持指令输入、Markdown 预览、插入文末/替换选中/复制。
  - **脚注**：行内 `footnote` span + 文末自动编号脚注区，点击编辑/删除；Markdown `[^n]` 往返、HTML 上标链接 + 列表、DOCX 上标 + 编号列表（降级说明）。
  - **日期提醒**：行内 `reminder` span（本地时间、文本、完成态），`@` 菜单插入，过期标红、点击切换完成；Markdown/HTML 往返。
- **飞书对标 Batch 5：在线表格**
  - **动态数组公式**：`UNIQUE/SORT/FILTER/SEQUENCE` 与裸区域返回矩阵，自动 spill（只读溢出单元格、`#SPILL!` 冲突、下游按值引用），CSV/XLSX/HTML 导出含溢出值。
  - **工作表复制与隐藏**：深拷贝单元格/样式/备注/合并/条件格式/验证/迷你图/图表/透视表，id 重映射；隐藏表不进标签栏但参与公式/导出；标签右键菜单与隐藏表管理。
  - **保护密码**：scrypt 加盐哈希（设置/修改/清除），`unlock` 端点签发 10 分钟 token（`X-Sheet-Unlock` 头），前端解锁对话框；无密码保护行为不变。
- **飞书对标 Batch 5：在线演示**
  - **PPTX 动画/切换写入**：零依赖 ZIP 读写后处理，将 11 种元素动画写入 `p:timing`、6 种切换写入 `p:transition`；失败自动回退原文并给 warnings；`slides_export` 支持 `includeAnimations`。
  - **PPTX 分节写入**：`presentation.xml` 写入 `p14:sectionLst`，PowerPoint 中可见分节；`includeSections` 开关。
  - **演示录制**：`getDisplayMedia` + MediaRecorder 录制（开始/暂停/继续/停止、计时、下载 webm），权限被拒中文提示；不改变服务端数据。

### Changed

- 内置插件 50 个 / 工具总数 **195 → 196**；办公套件工具 **99 → 100**（docs 29、sheets 40、slides 25、core 6），spec 合计 52,897 字符（预算 ≤60,000）。
- 版本号提升到 0.20.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **254 项全绿**：foundation 7、docs 73、sheets 95、slides 65、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增 AI 面板、动态数组溢出、工作表复制/隐藏、录制入口等检查），无控制台错误。
- PPTX 动画/切换/分节经 LibreOffice + python-pptx 真机验证；`npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.20.0，套件 Agent 工具 100 正常。

## 0.19.0 — 2026-12-09

### Added

- **飞书对标 Batch 4：在线文档**
  - **图片裁剪与蒙版**：`image` 块新增四边裁剪（0–90%）与 rect/rounded/circle 蒙版，编辑器裁剪弹层（滑杆+数字+实时预览）、重置、替换图片；HTML 导出容器裁剪 + clip-path，DOCX 说明降级。
  - **封面与图标选择器**：9 款封面预设（渐变/纯色）+ 图片 URL/上传/移除；144 个 emoji 图标 / 6 分类 + 搜索，支持大小/位置偏好；HTML/Markdown 导出同步。
  - **模板库扩充**：8 → **20 套 / 6 分类**（商务/项目管理/产品/写作/教育/个人），新建弹窗分类展示，`GET /docs/templates`。
  - **文档锁定**：`PATCH /docs {locked}`，锁定时编辑器只读（保留评论/版本/导出/复制），服务端正文写返回 403 `locked`，`forceUnlock:true` 显式解锁，解锁需确认。
- **飞书对标 Batch 4：在线表格**
  - **透视计算字段**：`PivotTableDef.calculated`（≤10），按行/列聚合值计算（`+ - * / ( )`、数字、字段名、`SUM(字段)`），额外值列输出，CSV 含计算列，面板可增删改。
  - **图表 11 种**：新增漏斗图、仪表盘、树状图（SVG 纯函数渲染 + 编辑面板 + 工具枚举），XLSX 导出给 warnings。
  - **XLSX 导入样式保真**：字体/颜色/底色/对齐/换行/边框/数字格式/列宽行高/合并/冻结/工作表顺序/公式原文，日期序列号换算；图表/图片/条件格式/数据验证给出中文 warnings。
  - **自定义数字格式**：16 种预设 + 任意格式串（千分位/百分比/货币/日期/文本后缀/多段正负），前后端同一套格式化规则，XLSX numFmt 往返。
- **飞书对标 Batch 4：在线演示**
  - **PPTX 图表导入**：解析 chart XML 与 rels，支持 7 种图表类型/系列/分类/标题/图例/数据标签/位置尺寸，解析失败降级占位 + warnings；修复散点图 PPTX 导出空图。
  - **幻灯片分节**：`DeckContent.sections`（≤50 节），左侧按节分组/折叠/重命名/页归属调整/新建/删除；HTML 导出按节分组；PPTX 忽略并 warning。
  - **表格合并单元格**：`merges` 数据 + 编辑器点击/Shift 点击合并与取消 + 属性面板简化控件，PPTX colspan/rowspan 往返。
  - **讲义/备注页打印**：每页 1/2/4/6 张讲义（可选备注）与备注页模式，`slides-print-mode` 下拉，打印 CSS 网格布局。

### Changed

- 内置插件 50 个 / 工具总数 **195**（办公 99：docs 29、sheets 39、slides 25、core 6，工具数量不变），spec 合计 51,576 字符（预算 ≤58,000）。
- 版本号提升到 0.19.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **241 项全绿**：foundation 7、docs 70、sheets 90、slides 60、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过（新增文档模板库/锁定、表格透视计算字段与树状图、演示分节与打印模式等检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.19.0，套件 Agent 工具 99 正常。

## 0.18.0 — 2026-12-09

### Added

- **飞书对标 Batch 3：在线文档**
  - **版本对比**：`GET /docs/:id/versions/:versionId/diff?against=current|<versionId>` 返回结构化 diff（added/removed/modified/same + 文本级差异 + 摘要）；前端版本面板「对比」打开双栏对比视图（删除红/新增绿/修改高亮、差异统计），可直接恢复；`docs_compare_versions` 工具。
  - **导入 Word（.docx）**：零依赖 ZIP+OOXML 解析（标题 H1–H6、加粗/斜体/下划线/删除线/行内代码、超链接、有序/无序列表、表格），`POST /docs/import-docx` + `docs_import_docx` 工具（工作区路径或 base64，≤12MB，中文 warnings）。
  - **格式刷**：复制块级（类型/对齐/缩进/代码语言）与行内格式并连续应用，Esc 取消。
  - **页面树 / 子页面**：`DocContent.parentId`（防环/深度 5），`subpage_list` 块动态列出子页面，「新建子页面」入口，文档首页页面树（折叠/展开/打开）；删除父页时子页提升为根；`GET /docs/tree` 与 `GET /docs/:id/subpages`。
- **飞书对标 Batch 3：在线表格**
  - **历史版本回滚**：模块内 `office_sheet_versions` 表，自动快照（5 分钟/显著变化）+ 手动存版 + 预览 + 恢复（恢复前自动备份、revision 兼容），每工作簿 ≤50 条；`sheets_history` 工具与版本面板。
  - **套用表格格式**：5 套预设（表头/斑马纹/边框）+ 应用到选区/移除，渲染与 XLSX 导出同步。
  - **公式能力扩展**：函数 80 → **112**（新增日期 DATEDIF/DAYS/WEEKNUM/DATEVALUE/TIME/NETWORKDAYS/WORKDAY、查找 LOOKUP/XMATCH、文本 TEXTBEFORE/TEXTAFTER/EXACT/CHAR/CODE/CLEAN、数学 PRODUCT/SIGN/TRUNC/QUOTIENT/LOG/LN/EXP/PI、逻辑 ISERROR 系列/IFS/SWITCH 等）。
  - **公式校验面板**：`GET .../validate` 检测语法错误/未知函数/缺失工作表/错误值并返回位置，前端面板可点击定位；`sheets_formula_audit` 工具。
- **飞书对标 Batch 3：在线演示**
  - **动画时间轴**：按顺序分组列出带动画元素，上移/下移重排、行内改时长/延迟、批量应用/清除，保存走整稿 PATCH + revision。
  - **放映控制增强**：**B 黑屏 / L 激光笔（红色轨迹） / T 计时显隐 / S 暂停**，HUD 与演讲者控制台双通道，观众窗口同步状态，Esc 清理。
  - **智能参考线 / 吸附**：拖动/缩放时显示画布与元素对齐参考线，6px 阈值吸附，仅在结束时保存一次。
  - **模板库扩充**：6 → **18 套 / 6 分类**（商务/科技/教育/创意/极简/数据汇报），列表页按分类展示。

### Changed

- 内置插件 50 个 / 工具总数 **191 → 195**；办公套件工具 **95 → 99**（docs 29、sheets 39、slides 25、core 6），工具名全局唯一，spec 合计 50,235 字符（预算 ≤55,000）。
- 版本号提升到 0.18.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **224 项全绿**：foundation 7、docs 66、sheets 81、slides 56、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过：新增版本对比视图、页面树、表格格式/历史/公式校验、动画时间轴、放映黑屏/激光笔、模板选择等检查；无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.18.0，套件 Agent 工具 99 正常。

## 0.17.0 — 2026-12-09

### Added

- **飞书对标 Batch 2：在线文档**
  - **行内公式 + 公式块（KaTeX 0.16.22）**：`equation` 块与行内 `equation` span，编辑弹层实时预览、`/` 菜单与格式栏 Σ 插入；Markdown `$$…$$`/`$…$` 往返；HTML 导出自带 KaTeX 内联样式；DOCX 纯文本降级。
  - **@文档 / @用户 提及**：输入 `@` 弹出文档与用户菜单，@文档 胶囊可点击跳转（先 flush 保存），@用户 胶囊展示；HTML 链接/胶囊、Markdown `[@title](mention:doc:id)` 往返、DOCX 超链接。
  - **图片增强**：宽度 25/50/75/100% 预设与拖拽、左/中/右对齐、说明文字、替代文本、换图，HTML/Markdown/DOCX 同步导出。
  - **页眉页脚**：页面设置新增页眉/页脚（支持 `{title}`/`{page}` 变量），打印时固定重复、HTML `@page` 变量、DOCX Header/Footer 与 PAGE 域；PATCH `page` 改为局部补丁。
- **飞书对标 Batch 2：在线表格**
  - **单元格图片与浮动图片**：单元格内嵌图片（点击预览）与可拖拽/缩放的浮动图片，行列增删时锚点平移；HTTP CRUD + `sheets_image` 工具 + 图片对话框；XLSX 导出浮动图片（data URL）。
  - **工作表/区域保护**：structure（禁结构变更）与 range（仅允许区域）两种模式，服务端统一 403 拦截、显式解锁通道、锁按钮/横幅/只读高亮；`sheets_protect` 工具。
  - **图表 8 类 + 编辑面板**：新增横向条形、散点、雷达、组合图；图例/数据标签/调色板/轴标题/堆叠配置；点击图表打开编辑面板可改类型/数据源/样式；`sheets_update_chart` 工具。
  - **数据工具**：分列（分隔符/固定宽度/预览）、删除重复项（按列组合保留首行）、选择性粘贴（值/格式/公式/转置）；`POST .../transform` 端点 + `sheets_transform` 工具。
- **飞书对标 Batch 2：在线演示**
  - **形状库 6 → 32 种**：星形/菱形/多边形/箭头/chevron/心形/云/加减号/流程图形状等，全量映射 pptxgenjs 并支持导出再导入还原；形状选择器分组网格。
  - **表格元素编辑 UI**：表格编辑器（单元格编辑、Tab/Enter 导航、加删行列）、属性面板列宽/表头/对齐/底色/字号；PPTX 原生表格导出与导入。
  - **图表 7 类**：新增散点、雷达、组合图（组合在 PPTX 中降级为柱状并 warning），图表配置可编辑图例/数据标签/调色板/轴标题。
  - **PPTX 母版导出**：`defineSlideMaster` 按版式生成母版（背景 + 标题/正文样式 + 强调色），导出再导入可还原布局背景；存在降级项时响应头 `x-office-warnings` / `x-office-warning-count`。
- **工程**：新增依赖 `katex@0.16.22`（仅文档应用懒加载 chunk）；新增 `FEISHU-PARITY.md` 对标清单持续更新。

### Changed

- 内置插件 50 个 / 工具总数 **187 → 191**；办公套件工具 **91 → 95**（docs 27、sheets 37、slides 25、core 6），工具名全局唯一，spec 合计 48,082 字符（预算 ≤50,000）。
- 语义变更（已文档化）：文档 `image.width` 由 px 改为 1–100 百分比；`PATCH /docs/:id {page}` 由整份覆盖改为局部补丁。
- 版本号提升到 0.17.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **193 项全绿**：foundation 7、docs 53、sheets 70、slides 49、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- UI E2E 全部通过：新增公式块渲染、页眉页脚保存、分列对话框、雷达图渲染与图表面板、形状选择器、表格编辑器等检查；无控制台错误。
- `npm run typecheck:app`、`npm run build`（含 KaTeX 打包）、`npm run check:secrets` 通过；桌面应用重启后版本 0.17.0，套件 Agent 工具 95 正常。

## 0.16.0 — 2026-12-09

### Added

- **飞书对标 Batch 1：在线文档**
  - **代码块语法高亮**：14 种语言零依赖词法高亮（关键字/字符串/注释/数字/函数/符号）、语言下拉切换、一键复制、深/浅主题配色，HTML 导出内联高亮样式，Markdown 保留语言标记。
  - **文件/附件块**：新增 `POST /api/office/uploads/file`（pdf/docx/xlsx/pptx/zip/txt/csv/md/图片等，≤20MB，随机落盘名、宽松 magic、拒绝可执行/HTML），附件块支持上传、预览、下载，HTML/Markdown/DOCX 导出降级链接。
  - **视频 / 内嵌网页块**：`embed` 块仅允许 http(s)，16:9 沙箱 iframe 渲染（支持 B站/YouTube 等视频页与可嵌入网页），导出 HTML iframe / Markdown 链接 / Word 链接提示。
  - **表格块增强**：首行/首列表头、列宽拖拽（24–800px）、单元格底色/文字色/对齐（`cellStyles`），HTML `colgroup`/`th`、DOCX 列宽/底色/对齐导出；行列上限收敛为 50×20。
  - **分栏增强**：2–5 栏 + `widthRatios` 宽度比例（归一化、预设比例），HTML flex-grow / DOCX 百分比宽度导出。
  - **文档内查找替换**：Ctrl/⌘+F 查找条，命中高亮、上一个/下一个、替换当前/全部替换（跨 span 保留样式，覆盖表格/分栏/代码等），替换后自动保存。
  - **快捷键帮助面板**：`?` 或顶栏入口打开，按分类列出真实实现的快捷键。
- **飞书对标 Batch 1：在线表格**
  - **条件格式扩展**：新增数据条、色阶（2/3 色）、图标集（3/4 图标）、排名（前/后 N）、自定义公式（服务端逐格求值）五类规则；前端渲染、XLSX 导出映射（dataBar/colorScale/iconSet/top10/expression）。
  - **迷你图**：单元格内折线/柱形/胜负图（SVG），HTTP CRUD + `sheets_sparkline` 工具 + 右键/工具栏插入；不写 XLSX 返回 warnings。
  - **筛选视图**：最多 30 份命名筛选视图，独立应用/退出而不改普通筛选，HTTP CRUD + `sheets_filter_view` 工具 + 面板管理。
  - **隐藏行列与分组折叠**：`hiddenRows/hiddenCols/groups`，行/列头分组折叠按钮、右键隐藏/分组操作、行列增删时索引平移，XLSX 导出 `hidden`/`outlineLevel`。
  - **自动填充序列**：数字等差、日期（天/工作日/月）、中文星期/月份、文本后缀数字与前导零，填充柄集成（公式仍相对引用重写）。
- **飞书对标 Batch 1：在线演示**
  - **母版/布局编辑**：按 8 种版式定义背景、标题/正文文字样式、强调色；新建/切换版式继承布局默认样式；`PATCH/DELETE /:id/layouts/:layoutId` + `slides_update_layout` 工具 + 布局编辑面板；PPTX 每页写入布局背景。
  - **演讲者视图**：P 键/按钮打开，演示者窗口显示备注、计时器（开始/暂停/重置）、下一页预览、进度；观众窗口独立全屏；BroadcastChannel + postMessage 双通道同步，popup 被拦截时退化为同窗口演示者布局。
  - **动画扩展**：进入 4 种 + 强调 4 种（脉冲/放大/旋转/变色）+ 退出 3 种，按 进入→强调→退出 顺序播放；页面切换新增 push/wipe/cover；HTML 导出 11 组 keyframes + 6 种切换。
  - **图片裁剪与蒙版**：四边裁剪（0–90%）与矩形/圆角/圆形蒙版，属性面板控制，HTML 用 CSS 保留，PPTX 写入 `<a:srcRect>`（圆形用椭圆近似）；修复 data URL 图片导出丢失的问题。
- **文档与验收**：新增 [`FEISHU-PARITY.md`](./office-suite/FEISHU-PARITY.md)（基于飞书/Lark 官方帮助中心与开放平台文档的逐项对标清单与 Batch 1/2/3 计划）；FEATURE-MATRIX/API/应用文档同步。

### Changed

- 内置插件 50 个 / 工具总数 **184 → 187**；办公套件工具 **88 → 91**（docs 27、sheets 33、slides 25、core 6），工具名全局唯一，spec 合计 44,242 字符（预算 ≤46,000）。
- 版本号提升到 0.16.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **175 项全绿**：foundation 7、docs 49、sheets 60、slides 45、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 5。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.16.0，套件 Agent 工具 91 正常。
- UI E2E 扩展覆盖 Batch 1 关键交互（代码块/查找替换/条件格式/筛选视图/布局编辑/演讲者视图等）。

## 0.15.0 — 2026-12-09

### Added

- **乐观并发控制（revision）跨三个办公应用**（COLLABORATION.md Phase 1）：office.db schema v2 为文档/工作簿/演示增加单调递增 `revision`；所有写操作在同一 SQLite 事务内校验并递增 revision，列表/搜索/详情返回版本号；写端点与 Agent 写工具支持可选 `expectedRevision`（JSON body 或 `if-match` / `x-office-revision` 头），过期写入返回 **409 `revision_conflict`**（含当前版本）且不落地任何内容；不带版本的旧调用保持 last-writer-wins 但仍递增版本。
  - **文档**：27 个工具中 18 个写工具支持 `expectedRevision`；编辑器自动保存/属性/收藏写请求携带版本，冲突时自动重载最新内容、保留滚动位置、显示「已刷新」与 toast「内容已在别处更新，已加载最新版本」，并停止用旧版本重试；顶栏显示 `vN`。
  - **表格**：42 个 mutating HTTP 端点、21 个写工具支持版本校验；多窗口/Agent 冲突时自动重载工作簿（保留活动工作表与选区）、状态栏显示「已刷新」与版本号。
  - **演示**：18 个写工具与全部写端点支持版本校验；冲突时自动重载 deck、清空过期撤销栈、状态栏显示「已刷新」与版本号。
  - 共享实现：`server/apps/revision.ts`（`assertExpectedRevision` / `bumpRevision` / `withRevisionWrite` / `readExpectedRevision`）、`server/apps/db.ts` 幂等迁移。
- **协作评估与编排文档**更新：COLLABORATION.md 标记 Phase 1 完成并给出 Phase 1b（SSE 通知/写锁）与 Phase 2（CRDT）触发条件；FEATURE-MATRIX 增加并发检测行与最新工具预算。

### Changed

- 工具仍为 **184**（办公 88），工具 spec 因 `expectedRevision` 参数增至 39,244 字符（预算 ≤41,000）；三个应用的工具 spec 预算分别调整为 docs ≤11,600 / sheets ≤15,400 / slides ≤12,200。
- 版本号提升到 0.15.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **149 项全绿**：foundation 7、docs 40、sheets 49、slides 39、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3、revision 契约 5。
- UI E2E 全部通过：新增「外部写入后本地自动保存触发 409 → 自动加载最新标题 + 冲突提示」流程；原有分栏/页面设置/透视表/动画/打印/导入等检查保持通过，无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.15.0，套件 Agent 工具 88 正常。

## 0.14.0 — 2026-12-09

### Added

- **在线文档 Round 4**：
  - **分栏块 `columns`**：2–4 栏并排内容（栏内可放普通块），`/` 菜单与块菜单插入、栏数切换/增删列、栏内直接编辑；块树操作（插入/移动/复制/删除/replace-text）、字数与大纲、搜索文本均包含栏内内容；HTML 用 flex、DOCX 用无边框表格并排、Markdown 降级为按栏分段。
  - **文档页面设置**：`DocContent.page`（纸张 A4/A3/Letter、方向、页边距窄/常规/宽），编辑器顶栏「页面设置」面板，画布宽度与 `@page` 打印样式随设置变化，DOCX 导出写入 `pgSz`/`pgMar`；`PATCH` 支持 `page`。
- **在线表格 Round 4**：
  - **数据透视表**：`PivotTableDef`（数据源区域、1–3 行字段、0–2 列字段、1–6 值字段 × 5 种聚合、过滤），独立纯函数计算引擎（过滤/分组/列展开/聚合/行合计/列合计/总计/自然排序/错误值处理），每表 ≤20 个、定义持久化；HTTP CRUD + preview + 结果 CSV 导出；Agent 工具 `sheets_pivot_table`；工具栏「透视表」面板（列表/编辑/预览/导出）与计算结果表格。10k 行数据源计算约 35–50ms。
- **在线演示 Round 4**：
  - **元素入场动画**：`SlideElement.animation`（fade/slideIn/zoomIn/flyIn、方向、100–5000ms 时长、0–10000ms 延迟、顺序），属性面板动画设置与画布徽标、编辑器内「预览动画」；放映模式按顺序播放、方向键优先播放下一个动画再翻页；HTML 导出用纯 CSS keyframes 播放；PPTX 仍不写动画（pptxgenjs 限制，数据持久化）。
- **协作与工程**：新增 [`COLLABORATION.md`](./office-suite/COLLABORATION.md)（实时协作可行性、并发写入风险与 Phase 1/2 演进路线）与 [`AGENT-PLAYBOOK.md`](./office-suite/AGENT-PLAYBOOK.md)（多步任务标准编排、参数样例、冲突与失败恢复、工具速查）。

### Changed

- 内置插件 50 个 / 工具总数 **182 → 184**；办公套件工具 **86 → 88**（docs 27、sheets 31、slides 24、core 6），工具名全局唯一，spec 合计 35,641 字符（预算 ≤38,000）。
- Playwright UI E2E 扩展：文档分栏插入/加栏、页面设置、表格透视表面板、演示元素动画设置与预览、动画持久化；原有检查全部保留。
- 版本号提升到 0.14.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **130 项全绿**：foundation 7、docs 35、sheets 45、slides 34、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3。
- UI E2E 全部通过（含 Round 4 新增检查），无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.14.0，套件 Agent 工具 88 正常。

## 0.13.0 — 2026-12-09

### Added

- **在线文档 Round 3**：
  - **打印 / 另存为 PDF**：编辑器顶栏「打印」按钮 + 专用 `@media print` 样式（隐藏聊天侧栏/套件 tab/工具栏/大纲与评论面板，正文全宽居中、块不跨页截断、代码与表格不裁切，页脚显示文档标题与页码）；浏览器/Electron 打印对话框选择「另存为 PDF」即得到 PDF。
  - **`docs_upload_image` Agent 工具**：dataUrl 或用户工作区文件（防路径穿越、白名单、magic 校验、≤8MB）→ 上传为可访问图片 URL，可直接在指定文档位置插入图片块；工作区读取做 realpath 二次校验防符号链接逃逸。
  - **目录块 `table_of_contents`**：根据 heading 自动生成可跳转目录，Markdown/HTML/DOCX 导出均输出目录（HTML 为锚点导航），`/` 菜单与块菜单可插入，大纲面板不重复统计。
  - 修复 Markdown 快捷输入（`# `、`- ` 等）转换后快捷字符残留到块内容的问题（DOM 与模型同步 + 截取方向修正）。
- **在线表格 Round 3**：
  - **XLSX 导出补全**：条件格式（cellIs/textContains/duplicate）、数据验证（list/whole/decimal/textLength + 错误提示）、单元格备注写入 XLSX 批注；无法映射的规则跳过并通过 `X-Export-Warnings` 响应头返回降级告警。
  - **单元格备注**：`Cell.note`（≤2000 字）、`GET/PUT/DELETE .../notes`、工具栏/右键备注对话框、单元格角标与悬浮内容、`sheets_cell_note` 工具、随行列增删平移。
  - **打印 / 另存为 PDF**：工具栏「打印」+ 独立可打印网格（A4 横向、表头每页重复、合并单元格保真、行不跨页拆分）。
  - **复制粘贴/填充柄公式相对引用重写**：内部粘贴按目标−来源偏移重写相对引用（`$` 锁定不动，支持区域/跨表/字符串/越界 `#REF!`），填充柄循环取源并复制样式；外部 TSV 粘贴保持原样。
- **在线演示 Round 3**：
  - **基础 PPTX 导入**：零新依赖的手写 ZIP 读取器（stored/deflate）+ OOXML 解析，导入画布尺寸、文本/形状/图片/背景/备注/组合（含旋转），返回中文 warnings（跳过图表/SmartArt/动画/表格等）；`POST /api/office/slides/import`、`slides_import_pptx` 工具、列表页导入按钮（JSON base64 与二进制直传双通道）。
  - **组合整体旋转导出保真**：组合展开为独立元素时按组中心旋转并叠加旋转角，PPTX 视觉与画布一致。
  - **打印 / 讲义视图**：打印层每页一张幻灯片、可选显示演讲者备注、A4 横向缩放，另存为 PDF。
- **工程与验收**：新增 [`docs/office-suite/FEATURE-MATRIX.md`](./office-suite/FEATURE-MATRIX.md)（UI ↔ HTTP API ↔ Agent 工具 ↔ 测试 全面对齐矩阵）、`tests/office-agent-workflow.test.ts`（Agent 端到端完成「纪要 → 预算表 → 汇报 PPT → 全格式导出」）、`tests/office-perf.test.ts`（大文档/大表格/大演示的性能护栏）。

### Changed

- 内置插件 50 个 / 工具总数 **179 → 182**；办公套件工具 **83 → 86**（docs 26→27、sheets 29→30、slides 22→23、core 6），工具名全局唯一，spec 总量约 3.33 万字符（预算 ≤3.6 万）。
- Playwright UI E2E 扩展并修复文档快捷输入问题后 **全部 41 项检查通过**。
- 版本号提升到 0.13.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **111 项全绿**：foundation 7、docs 27、sheets 39、slides 29、tools-extra 1、workbench-bridge 3、agent-workflow 2、perf 3。
- UI E2E：新增目录块插入与跳转、三应用打印按钮（stub `window.print`）、内部粘贴公式重写（A3→B3 得 `=SUM(B1:B2)` 且计算 30）、PPTX 通过列表页导入并保留文本；原有创建/编辑/保存/深链/导出/放映/主题/工作台导入弹窗全部保持通过，无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.13.0，套件「Agent 工具 86」徽标与三个应用正常。

## 0.12.0 — 2026-12-09

### Added

- **在线文档 Round 2（更贴近飞书文档）**：
  - **评论回复串**：评论支持 `parentId` 回复（一层线程），根评论可解决、回复不可单独解决；删除根评论级联删除回复；服务端幂等迁移 `parent_id`。
  - **文档大纲**：编辑器右侧大纲面板按 heading 层级生成目录，点击平滑滚动定位、滚动高亮当前章节，折叠块内标题按层级缩进；新增 `docs_get_outline` 工具。
  - **表格块合并单元格**：table block 支持 `merges`（如 `A1:B1`），规范化/越界/重叠校验，编辑器框选合并与拆分，HTML（`colspan/rowspan`）与 Word（`gridSpan/vMerge`）导出体现合并，Markdown 降级为普通表格。
  - **Markdown 颜色/高亮往返保真**：`highlight` → `<mark>`、文字色/背景色 → 内联 `<span style>`，导入时解析回 `InlineSpan`，旧 `==高亮==` 兼容。
  - **图片本地上传**：`POST /api/office/uploads`（png/jpeg/webp/gif、magic 校验、≤8MB、用户目录落盘）+ 鉴权 `GET /api/office/files/:name`（防路径穿越）；编辑器支持上传与 URL 两种插图方式，HTML 导出内联可读图片、Word 导出给出可读提示。
- **在线表格 Round 2**：
  - **行列增删公式引用平移**：插入/删除行列时按 Excel 语义平移公式引用（相对/绝对/区域/整列/跨表/引号表名；删除目标越界产生 `#REF!`，区域插入扩张、删除收缩），并连带平移命名区域、图表区域、条件格式/验证/筛选区域。
  - **条件格式**：`conditionalFormats` 规则（cellIs / textContains / duplicate）+ 样式白名单，服务层与 HTTP CRUD、`readRange` 返回相交规则、网格实时渲染、工具栏面板增删规则；新增 `sheets_conditional_format` 工具。
  - **数据验证**：`validations` 规则（list / number / textLength），编辑提交拦截（列表必须命中、数值/长度范围）、下拉箭头选择、对话框管理；新增 `sheets_set_validation` 工具。
  - **筛选持久化**：`filter` 状态随工作表保存与恢复，UI 支持按列候选值多选与隐藏空值，横幅一键清除。
- **在线演示 Round 2**：
  - **自定义画布尺寸**：16:9 / 4:3 / 16:10 / 自定义（宽 480–1920、高 360–1200）；版式引擎按画布比例自适应，画布/缩略图/放映/属性面板/PPTX 与 HTML 导出均使用真实尺寸，旧 deck 默认 960×540。
  - **元素组合 / 取消组合**：`group` 元素（3 层嵌套上限、深拷贝、级联删除），支持整体拖拽/缩放（子元素同步）、属性面板与 `Ctrl+G`/`Ctrl+Shift+G`，PPTX 导出按 z 序展开组合；新增 `slides_group_elements` / `slides_ungroup_elements` 工具。
  - **切换动画与备注导出**：transition 完整持久化；HTML 导出实现 fade/slide/zoom 三种切换与备注视图/打印开关；PPTX 侧确认 pptxgenjs 不支持写入切换动画（已文档说明）。
- **工作台 → 办公套件导入桥**：`GET /api/office/workbench-artifacts` + `POST /api/office/workbench-import` 把工作台的 Markdown / CSV / XLSX 交付物一键沉淀为可继续编辑的在线文档 / 表格（只读消费既有工作台产物，不修改、不删除原件；HTML/Word/PPT 暂不支持）；套件外壳新增「📥 工作台导入」弹窗；新增 `office_import_workbench` Agent 工具。

### Changed

- 内置插件 50 个 / 工具总数 **173 → 179**；办公套件工具 **77 → 83**（docs 25→26、sheets 27→29、slides 20→22、core 5→6），工具名全局唯一，spec 总量约 3.2 万字符（预算 ≤3.4 万）。
- 版本号提升到 0.12.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **86 项全绿**：foundation 7、docs 22、sheets 33、slides 20、tools-extra 1、workbench-bridge 3；包含评论线程/大纲、Markdown 颜色往返、表格合并与 DOCX `gridSpan`、上传安全、公式平移矩阵（40+ 断言）、条件格式/验证/筛选持久化、画布尺寸与组合、导入桥（HTTP + 工具 + 路径穿越拒绝）。
- Playwright UI E2E **32 项检查全部通过**：新增文档大纲与标题快捷输入、评论面板、表格条件格式/数据验证/筛选面板、演示 16:9→4:3 画布切换、工作台导入弹窗；原有创建/编辑/公式/自动保存/深链/导出/放映/主题/聊天回归全部保持通过，无控制台错误。
- `npm run typecheck:app`、`npm run build`、`npm run check:secrets` 通过；桌面应用重启后版本 0.12.0，套件「Agent 工具 83」徽标与三个应用正常。

## 0.11.0 — 2026-12-09

### Added

- **Heron 办公套件（Office Suite）：在线文档 / 在线表格 / 在线演示，对标飞书文档、飞书表格、飞书演示.** 左侧栏新增「创作」分区与三个入口（以及 `⌘K` 命令面板），顶层为统一的套件外壳（文档 / 表格 / 演示三个 tab、`#/office/<app>/<id>` 深链、按需懒加载，打开聊天不加载任何编辑器代码）。
  - **在线文档**：块级编辑器（标题 H1–H4 / 正文 / 有序与无序列表 / 待办 / 引用 / 高亮块 / 代码块 / 分割线 / 图片 / 表格 / 可折叠块 / 书签），行内富文本（粗体、斜体、下划线、删除线、行内代码、高亮、文字颜色、背景色、链接），`+` 菜单与 `/` 斜杠菜单、Markdown 快捷输入、块拖拽排序与缩进、800ms 自动保存与保存状态、撤销重做、字数统计、按块评论与解决、版本历史（自动版本 + 手动存版 + 恢复）、Markdown/HTML/Word 导出、Markdown 导入、8 个常用模板（空白 / 会议纪要 / 周报 / 需求文档 / OKR / 复盘 / 阅读笔记等）、云空间文件夹、收藏、回收站、全文搜索。
  - **在线表格**：多工作表工作簿（tab 增删改序）、完整公式引擎（递归下降解析 + 依赖求值 + 循环检测，80 个函数：SUM/…IF(S)/VLOOKUP/HLOOKUP/XLOOKUP/INDEX/MATCH/日期与文本函数等，错误值 `#DIV/0! #VALUE! #REF! #NAME? #N/A #NUM! #NULL! #CIRC!`）、单元格区域读写与批量格式（字体/字号/颜色/背景/对齐/换行/数字格式/边框）、列宽行高拖拽、合并单元格、行列增删（值随行列移动，公式引用平移）、冻结窗格、排序、查找替换、筛选视图、TSV 复制粘贴、虚拟滚动网格与键盘导航（方向键/Tab/Enter/F2/双击）、名称框与公式栏、SVG 图表（柱/折线/面积/饼）、多模板新建、XLSX/CSV/TSV/HTML/JSON 导出与 CSV/XLSX 导入、收藏 / 文件夹 / 回收站 / 搜索。
  - **在线演示**：16:9 960×540 画布、8 种版式（标题页/标题和内容/章节页/两栏/对比/引用页/图文页/空白）与 6 套主题、6 套多页模板（项目汇报/季度总结/产品发布/团队介绍/培训课件/极简汇报）、元素画布（文本富文本、形状、图片、表格、原生 SVG 图表）、拖拽/8 向缩放/旋转/多选/对齐吸附/层级与对齐分布、属性面板、原位文本编辑、演讲者备注、放映模式（←/→/空格/Home/End/N 备注/Esc）、缩略图增删排序、PPTX（原生版式、图表、备注）与自包含 HTML 导出、自动保存与撤销重做、收藏 / 文件夹 / 回收站 / 搜索。
- **办公套件作为 Agent 的一等能力（77 个工具）.** 新增 4 个内置插件：`office_docs`（25 工具）、`office_sheets`（27 工具）、`office_slides`（20 工具）与共享的 `office_core`（5 工具：跨应用搜索、云空间文件夹、移动归档、能力目录）。全部工具进入工具网关：可在插件页热开关、逐工具限权、写 `tool_calls` 审计、参与任务 CapabilityBundle 与预算护栏；聊天与 worker 提示词注入各应用的能力说明；`GET /api/office/capabilities` 返回机器可读的端点 + 工具（含参数 schema）目录，外部客户端/Agent 可自发现。人工在 UI 能完成的操作均有对应工具（含批量写入、格式化、排序、合并、图表、评论、版本恢复、导出等）。
- **可扩展的「第一方应用层」目录 `server/apps/` + `web/src/apps/office/`.** 每个应用自包含（模型/服务/路由/工具/导出/manifest 与前端 Home/Editor），通过 `server/apps/registry.ts` 的 `OFFICE_APPS` 注册；新增应用只需一个子目录 + 一行注册 + 一个前端 index，即自动获得套件外壳、共享路由、能力目录与 Agent 工具注册。数据按用户隔离在 `<user>/.heron/office.db`（独立 SQLite，WAL，前向迁移），随用户目录一起备份/迁移/删除。详见 [`docs/office-suite/ARCHITECTURE.md`](./office-suite/ARCHITECTURE.md) 与 [`API.md`](./office-suite/API.md)。

### Changed

- 左侧栏「创作」分区：在线文档 / 在线表格 / 在线演示三个入口（折叠状态本地记忆），当前所在应用高亮；`⌘K` 命令面板新增三个「打开在线文档/表格/演示」命令；hash 路由支持 `#/office/<app>/<id>` 刷新与前进后退。
- 工具目录从 46 个插件 / 95 个工具扩展为 **50 个插件 / 173 个工具**；办公工具 spec 经过精简（77 个工具合计约 2.9 万字符），避免显著膨胀每次请求的提示词。
- 版本号提升到 0.11.0（文档、README、版本徽章同步）。

### Verified

- 办公套件私有测试 **60 项全绿**：`tests/office-foundation.test.ts`（应用注册 / 工具唯一性 / 能力目录 / 云空间文件夹 / 跨应用搜索 / 工具 spec 预算 / 每用户 DB 路径）、`tests/office-docs.test.ts`（15 项：模型上限、块树、Markdown 双向、服务层、全 HTTP 端点成功+失败、导出、25 工具链路）、`tests/office-sheets.test.ts`（24 项：区域语法、公式引擎 80+ 断言、工作簿服务、全端点、导入导出、27 工具链路）、`tests/office-slides.test.ts`（14 项：模型、8 版式、6 主题、模板、deck/页/元素服务、PPTX/HTML、全端点、20 工具链路）、`tests/office-tools-extra.test.ts`（3 个补全人工操作缺口的工具：删除评论 / 导入表格 / 复制单页）。
- Playwright UI E2E：登录 → 在线文档（新建、输入、自动保存、API 校验、深链刷新、Markdown 下载）→ 在线表格（新建模板、单元格输入、公式计算、加粗、自动保存、刷新、XLSX 下载）→ 在线演示（模板建稿、缩略图、新增页、放映、API 校验、PPTX 下载）→ 主题切换 → 聊天入口回归，全程无控制台错误，截图见 `screenshots/office-e2e-*.png`。
- `npm run typecheck:app`、`npm run build` 通过；既有功能回归套件无新增失败。

## 0.10.1 — 2026-12-08

### Fixed

- **「新建用户」第 2 步点击「创建用户，下一步」后停留在第 2 步。** 原因：注册时前端先清空当前 bootstrap，主界面短暂渲染为「无法连接」页，导致向导被卸载并以第 2 步重新挂载（输入也被清空）。现在先拉取新用户的 bootstrap 再一次性切换状态，且首次启动 / 加载中 / 主界面三种状态下始终渲染**同一个**向导实例，注册后稳定进入第 3 步。
- **新建用户向导无法关闭。** 从「切换用户 → 新建用户」打开的向导在任意步骤都可通过右上角「取消创建 ✕ / 稍后配置 ✕」或 `Esc` 关闭；取消时不会创建用户、也不会影响当前用户。仅在 `workspace/` 中还没有任何用户的首次启动时，注册前不可关闭。
- 注册新用户时，第 3 步表单不再沿用上一个用户的模型配置。

### Changed

- **向导顶部 1–5 步骤标签可点击。** 点击已完成的步骤直接回退；点击后续步骤会执行与「下一步」相同的校验与保存（未创建用户时会提示先填写用户名），不会跳过必填项或丢失输入。注册完成后可以回到第 2 步查看当前用户。
- 向导底部「上一步 / 下一步」增加左右与底部留白和分隔线，按钮不再贴边。
- **「用户配置」页改为全宽布局。** 左侧为可点击、随滚动高亮的「配置目录」（模型与路由 / 工作区与身份 / 调度护栏与备份 / 渐进画像询问 / 桌宠形象）及当前用户卡片；右侧卡片按两列铺满（模型路由卡片内部也分为两列），窄窗口下自动降为单列；保存按钮固定在页面底部。

## 0.10.0 — 2026-12-08

### Added

- **独立透明陪伴桌宠与自定义形象工坊（Companion Desktop Pet）.** Electron 主进程新增独立无边框透明置顶桌宠窗口（`?mode=pet`），与主窗口共用同一个本地后端服务、用户画像与实时 SSE 流；支持透明边缘鼠标穿透、全桌面自由拖拽与位置持久化、原生右键菜单（和 Heron 聊天 / 更换形象 / 打开主窗口 / **隐藏桌宠**，与系统托盘勾选项实时同步）。内置白鹭 Heron 四姿态透明立绘，并支持上传单张 PNG/JPG/WebP 自动边缘连通去白底（存入 `workspace/<user>/pet/avatar.png`）；默认立绘与自定义图片共享 **7 套基础动作**（`idle / greeting / working / celebrate / care / observing / sleeping`）以及 **5 套鼠标互动动画**（悬停探头、单击三选一果冻弹跳/摘星跳跃/害羞轻晃 + 粒子飞散、双击 360° 翻转跳、拖拽摆动与落地回弹）。桌宠对话直接接入后台真实 LLM 编排器（保存为专属会话「🐾 Heron 桌宠陪伴」），采用深海蓝高对比度回复气泡，在任意桌面壁纸上清晰可读。
- **按用户完全隔离的 `workspace/<用户名>/` 目录体系.** 每个用户拥有一个独立文件夹 `workspace/<用户名>/`，集中存放该用户的**全部信息**：`.heron/`（SQLite 数据库、密钥与模型配置 `config.json`、账号 `account.json`、备份 `backups/`、运行轨迹 `traces/`、自进化 `evolution/`、自定义插件 `custom-plugins/`）、`files/`（默认工作区）、`conversations/`（每段对话实时镜像为 Markdown）、`tasks/`（每条完成的任务按日期落盘为 `tasks/YYYY-MM-DD/<id>.md`）、`checkpoints/`（任务执行断点）、`memory/`（`USER.md` 画像、关注任务进度与操作历史）、`journal/`（个人工作足迹）、`exports/`（日报/周报归档）、`workbench-files/`（工作台产物）、`pet/`（桌宠形象）。启动时自动将 v0.9 的 `data/users/<name>/` 迁移至新结构；本机打包安装的 `Setup.exe` 与源码运行 `npm run desktop` 默认共用同一个仓库 `workspace/`。
- **后台任务断点续跑（Task Checkpoints）.** 隔离 Worker 每完成一步工具调用向控制面发送进度与精简消息轨迹，原子写入 `workspace/<user>/checkpoints/<taskId>.json` 并推送 SSE 进度；进程崩溃、重启或租约超时后重新调度的同一任务自动从断点步骤继续执行，不重复已完成的工具调用。新增 `GET /api/tasks/:id/checkpoint` 与 `GET /api/checkpoints/active`，任务详情抽屉新增「执行进度与断点」面板。
- **首次启动用户注册向导与左下角用户菜单.** 当 `workspace/` 下尚无注册用户时，启动进入带 Heron 桌宠形象陪伴的 **5 步欢迎与注册向导**（认识 Heron → 创建用户 → 接入大脑 → 主动任务 → 开启工作区）；已有注册用户时重启自动进入**上次关闭时最后使用的用户**。左下角用户按钮上浮菜单统一承载 **用户配置**（整合原「模型与系统设置」）、**切换用户**（支持切换、新建用户以及二次确认后移入 `workspace/.trash/<用户名>-<时间>/` 回收站的**删除用户**）、**双引擎自进化**与**运行监控台**。
- **「AI 前沿追踪官」工作台与按需信息源组合包.** 工作台目录首位新增 `ai-frontier` 场景（共 35 个专业场景），支持一键按需启用七大 AI 实验室官方博客（Anthropic、OpenAI、Google DeepMind、DeepSeek、Qwen、ByteDance Seed、Hugging Face）与机器之心 / 量子位，以及 WeWe-RSS / RSSHub 微信公众号订阅入口；所有信息源坚持随任务按需开启。
- **个人工作足迹引擎（Activity Journal）与飞书云文档编辑监听.** SQLite schema v20 新增 `activity_logs` 表并同步落盘 `workspace/<user>/journal/YYYY-MM-DD.md`，按需感知飞书云文档编辑（`GET /open-apis/drive/v1/files`）、飞书协同消息、绑定工作区文件变更与 Git 提交，自动汇入日报、周报与桌宠上下文。

### Changed

- **左侧栏结构重构.** 从上到下依次为：**新建会话 / 新建任务** 快捷按钮 → **工作台 / 收藏** → 分界线 → **会话列表** → 分界线 → **任务列表** → 分界线 → **简报**，最底部固定对齐**当前用户菜单**。
- **全面聚焦桌面端并移除便携版产物.** 退役旧版独立 Web 守护/托盘脚本，同时移除启动解压缓慢的 Windows `Portable.exe` 构建目标，保留 `npm run desktop`（源码运行）、`npm run desktop:pack`（免安装目录）与 `npm run desktop:dist`（标准 `Setup.exe` 安装包）。

## 0.9.0 — 2026-12-04

### Added

- **工作台（Workbench）.** Agent 能力区新增与 **插件 / 自进化并列** 的 **工作台** 按钮；点击进入主界面目录，内置 **34 个专业场景**（金融投研、咨询顾问、财务分析、会计、市场营销、创意设计、电商运营、教学备课、医疗健康、科研学术、法律合规、人力资源、行政办公、产品经理、软件研发、编程开发、项目管理、数据分析、运营增长、内容写作、媒体新闻、翻译本地化、销售商务、正式材料、客户支持、求职招聘、个人助理、高校学生、新媒体创作、剧情创作、视频组装、游戏制作、出行规划、家居装修）。其中高校学生等 10 个场景参照豆包工作工作台方向补齐，**豆包 22 个工作台覆盖率 22/22**；正式材料、编程开发、会计是 11 月 23 日 22 个工作台截图核对出的三个新增独立场景，详见 [`doubao-workbench-coverage.md`](./doubao-workbench-coverage.md)。选择场景后先配置名称、工作要求和技能，再点「开启对话」进入专属会话。每个工作台预置 3–5 个快速开始任务、18 个可组合技能中的推荐组合、推荐工具与交付格式；支持置顶、复制和分享配置。
- **专属对话合并进「对话」列表.** 「开启对话」创建/复用的 chat session 会直接合并进左侧普通「对话」列表，标题下带场景小图标和「工作台 · 场景」提示，不再单独分组；消息、岗位上下文、技能和产物互相隔离，普通对话和首页聊天不会误接到工作台会话。`POST /api/chat` 新增 `workbenchId`，服务端把场景角色、工作要求和技能注入系统提示词，回复仍可一键保存为产物。
- **工作台交付物画布.** 对话旁的画布支持 Markdown、网页、CSV、Excel、Word、PowerPoint 六种格式，服务端生成后可预览、下载、删除；Agent 回复可保存为任意格式。
- **持久化与接口.** SQLite schema v17 为 `workbenches` 增加 `chat_session_id`；产物文件按用户存放在 `data/users/<name>/workbench-files/<workbenchId>/`；新增 `/api/workbench/*` 的目录、CRUD、对话、产物、预览与下载接口，下载使用 RFC 5987 中文文件名。

### Changed

- 工作台前端按需加载（`WorkbenchWorkspace` 独立 chunk），不增加首屏体积；**工作台按钮**与插件并列，创建/配置流程在主界面完成；版本号提升到 0.9.0。
- 桌面版、Web 版和打包版共享同一份工作台实现；工作台对话直接合并进对话列表（带场景图标和标题下提示），普通聊天兜底逻辑仍会避开工作台会话。
- 删除工作台会取消其活动任务并同时删除专属对话和产物。

### Verified

- 私有工作台单元/集成测试 8 项：目录完整性（34 个场景）、豆包 22 个工作台覆盖映射、6 种产物生成、Markdown/短回复解析、Service CRUD/专属会话/落盘、v16 工作台惰性建会话、HTTP API 下载头与会话隔离。
- Playwright Electron UI E2E：Agent 能力「工作台」按钮 → 目录选择场景 → 配置弹窗 → 开启对话 → 对话合并进「对话」列表并带「工作台」提示 → 发送消息 → 保存为 Word → 刷新后消息持久化 → 第二个工作台消息为空 → 无控制台错误。
- 完整私有回归套件 **822/822 通过**；`npm run typecheck`、`npm run build` 通过；打包后的 0.9.0 `Heron.exe` 验证 34 个工作台目录、专属对话与交付物可用。

## 0.8.0 — 2026-12-04

### Added

- **Desktop app (Electron 45).** `npm run desktop` opens a native window that starts the existing Express/`node:sqlite` server as a child process and loads the same React build, so chat, monitors, briefings, plugins, self-evolution and settings stay shared instead of forked. The shell adds a splash screen, saved window bounds, single-instance focus, close-to-tray with notifications, a tray menu (data/log folders, autostart, quit), sandboxed preload + context isolation, external-link routing, sender-validated IPC exports saved to the OS downloads folder, port fallback and backend crash restart. `npm run desktop:pack` / `npm run desktop:dist` produce an unpacked app, NSIS installer and portable exe under `release/`.
- **Desktop verification.** A Playwright Electron E2E covers launch, login, SSE chat, the 46-plugin catalog, settings, daily-briefing export, notifications/clipboard, close-to-tray, app quit stopping the server, restart persistence and busy-port fallback; the packaged `Heron.exe` is exercised with the same flow. Private unit tests cover window-state validation, download name de-duplication and free-port probing.

### Changed

- **The public tree is the user-facing release tree.** `tests/`, `tsconfig.test.json`, `.editorconfig` and `.nvmrc` stay in the private QA checkout instead of being published; `package.json` no longer exposes the private `test`/`build:test` scripts (`typecheck` is now an alias for the app+server check). CI runs install, secret scan, app typecheck, production build and the `/api/health` smoke on Ubuntu and Windows.
- **One source of truth for the version.** `server/version.ts` owns `VERSION` and the default `User-Agent`; the gateway, HTTP kit, outbox and 13 built-in plugins no longer carry their own `0.7.0`/`0.0.3` strings (an internal QA test fails if `VERSION` and `package.json` drift).
- **Repository hygiene.** `.gitignore` covers local env files (`.npmrc`/`.envrc`), the local test/QA tree, SQLite journals, pid files, packaged archives, editor/OS metadata and lint caches; the PowerShell entry points keep a UTF-8 BOM, which Windows PowerShell 5.1 needs to parse their Chinese strings.

### Fixed

- **Windows background tooling.** `daemon.mjs`/`desktop.mjs`/`service-status.mjs` load `.env` (a custom `PORT`/`DATA_DIR` is no longer silently overridden), `daemon.mjs` checks `dist` before importing the supervisor, the tray follows `PORT`, and `autostart:install` builds `dist` once and migrates the legacy `AlwaysOn.cmd` entry to `Heron.cmd`. The duplicated `install-service.ps1` — which pointed at the deleted `scripts/run-server.cmd` — is gone and the `service:*` aliases reuse `install-autostart.ps1`.
- **Frontend/API contract drift.** Selecting zero tools now refuses to save instead of silently granting every tool; the JSON editor accepts a downloaded share bundle; the client-only `demoMode`/`state.settings` fields the server never returns are gone; the user-facing name is unified to 关注任务.
- **Documentation accuracy.** Corrected the 46-plugin/95-tool counts and the stale "not supported" list in `docs/capability-catalog.md`, replaced the obsolete Electron/Drizzle/Zod stack in `docs/architecture.md`, removed the already-implemented pause/quiet-hours/spend limitation from `SECURITY.md`, rewrote the plugin-based "Adding a tool" flow, added the missing Privacy/Documentation sections to `README.en.md`, fixed the Feishu event location and the Memory RSI schema version, repaired all relative links, replaced the local test-count badge with a CI badge, and aligned contributor docs with the shipped user-facing tree.

## 0.7.0 — 2026-11-30

### Added

- **Plugin architecture (the "小豆-style" connector model).** Every capability is now a plugin with its own manifest: configuration fields (secrets never returned by the API), source adapters, tools, a worker prompt fragment, an optional always-on `onTick`, and a `test` hook. `server/plugins/types.ts` defines the SDK, `registry.ts` the built-in catalog, `service.ts` the hot-pluggable state (enabled / config / per-tool permissions) persisted per user. The catalog ships 46 built-in plugins (95 tools); it started with core, arXiv, RSS, calendar, WeChat/WeCom, Alipay, webhook ingress, Feishu, web, citations/GitHub and self-evolution.
- **Plugin manager UI.** A new rail entry **插件** renders the catalog grouped by source / channel / capability / always-on / built-in, with enable switches, generated config forms, connection tests, per-tool permission toggles with risk labels, and one-click source creation (push sources show their callback URL and token). Toggling or reconfiguring takes effect on the next tick — no restart.
- **Per-worker context isolation.** Worker payloads now carry `toolSpecs` resolved from their own plugins instead of a hardcoded tool list, and only the source plugin's prompt fragment is injected (capability plugins contribute tools, not instructions). A WeChat worker never sees Alipay or Feishu instructions.
- **New sources: calendar, WeChat/WeCom, Alipay.** Calendar (ICS) gets `calendar_upcoming` / `calendar_search` tools; WeChat reads local exported chat archives (or receives WeCom/official-account pushes) with `wechat_recent` / `wechat_search`; Alipay parses exported CSV bills with `alipay_transactions` / `alipay_summary` and feeds large expenses into the inbox. Personal WeChat and Alipay have no official personal APIs, and the UI/docs say so.
- **New source plugin: GitHub repository activity (`github`).** Built-in pollable source plugin (`server/plugins/builtin/github.ts`) tracking public or private GitHub repositories' Releases, Issues, Pull Requests, or all combined, with `github_repo_releases` and `github_repo_issues` tools, optional PAT secret (`secret: true`), SSRF-checked custom API base URL, timeout + bounded retry on transient 5xx/429, actionable rate-limit/auth errors, connection test hook, weekly report grouping, and Monitor editor parity. Also unified `POST /api/sources` and `POST /api/plugins/:id/sources` via `buildPluginSourceConfig` so future source plugins work on both endpoints automatically.
- **New source plugin: Hacker News (`hackernews`).** Keyless built-in pollable source plugin (`server/plugins/builtin/hackernews.ts`) powered by the official Algolia HN API, supporting Front Page, Show HN, Ask HN, latest stories, and keyword tracking with minimum points thresholds, `hn_top_stories` and `hn_search` tools, SSRF-checked custom API base URL, bounded retry on 5xx/429, connection test hook, `continuous` default volume policy, weekly report grouping, and Monitor editor parity.
- **New source plugin: Hugging Face papers & models (`huggingface`).** Built-in pollable source plugin (`server/plugins/builtin/huggingface.ts`) tracking Daily Papers, trending/popular Models, and Datasets with optional Access Token (`secret: true`), configurable mirror base URL (SSRF-checked via `assertPublicUrl`), bounded retry on 5xx/429, strict `YYYY-MM-DD` date validation, `hf_daily_papers` and `hf_search_models` tools, connection test hook, `continuous` default volume policy, weekly report grouping, and Monitor editor parity.
- **New source plugin: Local Obsidian / Markdown vault (`obsidian`).** Offline built-in pollable source plugin (`server/plugins/builtin/obsidian.ts`) watching local Markdown vaults with YAML frontmatter, `#tag` (hierarchical), `[[wikilink]]`, and open-todo parsing, content-hashed incremental dedupe keys, strict `realpathSync` containment (blocking `..` traversal and escaping symlinks), `notes_recent` / `notes_search` / `notes_read` tools, connection test hook, weekly report grouping, and Monitor editor parity.
- **New source plugin: YouTube channel & playlist updates (`youtube`).** Keyless built-in pollable source plugin (`server/plugins/builtin/youtube.ts`) using YouTube's public Atom feeds, supporting `UC...` channel IDs, `PL...` playlist IDs, `@handle` resolution, channel/playlist/feed URLs, optional Shorts filtering & keyword matching, bounded retry on 5xx/429, SSRF-checked base URL, `youtube_channel_videos` tool, connection test hook, weekly report grouping, and Monitor editor parity.
- **New source plugin: Reddit communities (`reddit`).** Built-in pollable source plugin (`server/plugins/builtin/reddit.ts`) subscribing to subreddits (`hot`/`new`/`top`/`rising`, time ranges, minimum score, keyword filter, optional stickied exclusion) with optional OAuth Bearer token (`secret: true`, auto-routing to `oauth.reddit.com`), polite User-Agent, bounded retry on 5xx/429, SSRF-checked base URL, `reddit_subreddit` and `reddit_search` tools, connection test hook, `continuous` default volume policy, weekly report grouping, and Monitor editor parity.
- **New source plugin: Notion pages & databases (`notion`).** Built-in pollable source plugin (`server/plugins/builtin/notion.ts`) powered by the official Notion REST API (`Notion-Version: 2022-06-28`), supporting workspace recent-edit tracking and specific database queries with Integration Token (`secret: true`), URL/UUID ID parsing (ignoring `?v=` view params), rich property summarization & Markdown block rendering, edit-stamped incremental dedupe keys, bounded retry on 5xx/429, SSRF-checked API base URL, `notion_search` / `notion_read_page` / `notion_query_database` tools, `/v1/users/me` connection test hook, weekly report grouping, and Monitor editor parity.
- **New source plugin: Local email archives EML/MBOX (`mail_archive`).** Offline built-in pollable source plugin (`server/plugins/builtin/mail-archive.ts`) parsing local `.eml` directories and `.mbox` files (Apple Mail, Thunderbird, Outlook, Gmail Takeout) with RFC 2047 Base64/Quoted-Printable header decoding (`utf-8`/`gb18030` etc.), recursive multipart MIME extraction (preferring `text/plain` with HTML fallback + attachment filenames), `>From ` unescaping, `Message-ID`-based dedupe keys, strict `realpathSync` containment, `mail_recent` and `mail_search` tools, connection test hook, weekly report grouping, and Monitor editor parity.
- **New source plugin: Local weather & alerts (`weather`).** Keyless built-in pollable source plugin (`server/plugins/builtin/weather.ts`) powered by Open-Meteo (geocoding + forecast), supporting city names or WGS84 `lat,lon` coordinates, WMO weather code descriptions, configurable high/low temperature, heavy rain, wind, and severe storm alerts (`alertOnly` mode or daily briefings with deterministic daily/alert dedupe keys), bounded retry on 5xx/429, SSRF-checked API bases, `weather_forecast` tool, connection test hook, weekly report grouping, and Monitor editor parity.
- **New source plugin: V2EX community (`v2ex`).** Built-in pollable source plugin (`server/plugins/builtin/v2ex.ts`) tracking V2EX hot topics, latest topics, or specific nodes (supporting slugs and `/go/<node>` URLs) with minimum reply count and keyword filtering, keyless public v1 API + optional Personal Access Token (`secret: true`) routing node queries to official API v2, bounded retry on 5xx/429, SSRF-checked base URL, `v2ex_topics` tool, connection test hook, `continuous` default volume policy, weekly report grouping, and Monitor editor parity.
- **New source plugin: Todoist tasks (`todoist`).** Built-in pollable source plugin (`server/plugins/builtin/todoist.ts`, disabled by default until Token configured) powered by the Todoist REST API, tracking due/overdue tasks, specific projects (bare IDs or web URLs), or custom filter expressions with priority/label/keyword filtering, overdue-first sorting, due-stamped dedupe keys, idempotent `X-Request-Id` POST retries on 5xx/429, SSRF-checked API base URL, `todoist_tasks` (read) and `todoist_add_task` (write) tools, `/projects` connection test hook, weekly report grouping, and Monitor editor parity.
- **New source plugin: FX rates & crypto quotes (`finance_fx`).** Keyless built-in pollable source plugin (`server/plugins/builtin/finance-fx.ts`) powered by Frankfurter (ECB fiat rates) and CoinGecko (crypto spot prices & 24h changes), supporting currency conversion, historical `YYYY-MM-DD` lookups, ticker alias normalization (`BTC`/`ETH`/`SOL`), configurable above/below/24h-volatility alerts (`alertOnly` silence vs deterministic daily/alert dedupe keys), optional CoinGecko Demo API Key (`secret: true`), bounded retries on 5xx/429, SSRF-checked API bases, `fx_rates` and `crypto_quote` tools, connection test hook, weekly report grouping, and Monitor editor parity.
- **Shared resilient plugin HTTP kit (`server/plugins/http-kit.ts`) + 23 high-reliability official-API / open-protocol / offline-export plugins (zero new npm dependencies).**
  - **Travel, Mail & Messaging Channels (A1–A6):**
    - **Amap (`amap`)**: Official Amap Web API commute traffic alert monitor, driving/transit/walking route planning (`amap_route`), POI search (`amap_search_poi`), and geocode/regeocode (`amap_geocode`).
    - **Live IMAP Mail (`imap_mail`)**: Pure `node:tls` RFC 3501 IMAP client with built-in presets for NetEase Mail Master (`163`/`126`/`yeah`/`netease_ent`, automatically sending RFC 2971 `ID` handshake), QQ, Gmail, Outlook, and custom servers; RFC 2047 decoding, CRLF injection sanitization, SSRF host check, and `imap_recent`/`imap_search` tools.
    - **DingTalk Open Platform (`dingtalk_app`)**: Official OAuth2 token caching, todo polling & creation (`dingtalk_todos`/`dingtalk_create_todo`), and HMAC-SHA256 signed group robot messaging (`dingtalk_send`).
    - **WeCom App (`wecom_app`)**: Official Corp API token caching, calendar schedule polling (`wecom_schedules`), app messaging (`wecom_send_message`), and group robot webhook (`wecom_robot_send`).
    - **Telegram Bot (`telegram`)**: Official Bot API update polling with `allowedChatIds` allowlist, token redaction in errors, and `telegram_updates`/`telegram_send_message` tools.
    - **Slack App (`slack_app`)**: Official Slack Web API channel history polling (`slack_history`), workspace search (`slack_search`), and threaded posting (`slack_post_message`).
  - **Personal Productivity & Knowledge (B1–B6):**
    - **TickTick / 滴答清单 (`ticktick`)**: Dual-region (`dida365.com` / `ticktick.com`) Open API v1 task polling & creation (`ticktick_tasks`/`ticktick_add_task`).
    - **Yuque (`yuque`)**: Official REST API v2 knowledge-base doc change tracking, search, and Markdown reader (`yuque_search`/`yuque_read_doc`/`yuque_repo_docs`).
    - **Linear (`linear`)**: Official GraphQL API assigned/team issue tracking & issue creation (`linear_issues`/`linear_create_issue`).
    - **Raindrop.io (`raindrop`)**: Official REST API bookmark polling, search, and saving (`raindrop_bookmarks`/`raindrop_add_bookmark`).
    - **Readwise & Reader (`readwise`)**: Official REST API highlight & Reader inbox tracking (`readwise_highlights`/`readwise_reader_list`).
    - **CalDAV (`caldav`)**: Standard RFC 4791 bidirectional calendar (`REPORT` calendar-query + `PUT` RFC 5545 VEVENT creation with CRLF-injection escaping, `caldav_events`/`caldav_create_event`).
  - **Developer, Ops & Security Intelligence (C1–C5):**
    - **npm / PyPI + OSV (`npm_pypi`)**: Keyless package release tracking plus Google OSV.dev CVE/GHSA vulnerability alerts (`package_info`/`package_vulns`).
    - **Uptime & TLS Cert Monitor (`uptime`)**: Keyless HTTP availability, latency, keyword checks, and native `node:tls` SSL certificate expiry alerts (`uptime_check`).
    - **GitLab (`gitlab`)**: Official REST API v4 (gitlab.com & self-hosted) MR, Issue, Release, and Pipeline tracking (`gitlab_merge_requests`/`gitlab_issues`/`gitlab_pipelines`).
    - **Sentry (`sentry`)**: Official REST API unresolved issue monitoring & detail lookup (`sentry_issues`/`sentry_issue_detail`).
    - **Jira (`jira`)**: Cloud Basic + Server/DC Bearer JQL issue tracking & ADF plain-text extraction (`jira_search`/`jira_issue`).
  - **Media, Finance, Health & Web Diff (D1–D6):**
    - **Podcast (`podcast`)**: Keyless Apple Podcasts Search API + Podcast RSS/iTunes XML parser (`podcast_search`/`podcast_episodes`).
    - **Scholar Feeds (`scholar_feeds`)**: Keyless OpenReview API v2 (ICLR/NeurIPS/ICML) + NCBI PubMed E-utilities (`openreview_papers`/`pubmed_search`, `continuous` default volume).
    - **WeChat Pay CSV + Beancount (`personal_finance`)**: Offline `realpathSync`-contained parser for WeChat Pay exported CSV bills and `.beancount` plain-text ledgers (`finance_transactions`/`finance_summary`).
    - **Apple Health (`apple_health`)**: Offline `realpathSync`-contained streaming parser for iOS `export.xml` tracking steps, sleep, resting heart rate, and body mass trends (`health_summary`/`health_metrics`).
    - **Steam (`steam`)**: Keyless Store discount alerts + Steam News API + optional recent playtime (`steam_app_details`/`steam_news`/`steam_recent_games`).
    - **Webpage Diff (`webpage_diff`)**: Strict SSRF-guarded public webpage content-hash change detector with `ETag`/`Last-Modified` and readable text diff (`webpage_snapshot`).
- **Multi-Turn Audit Round 9 — 4-Module Backend Route Decomposition, Onboarding/Task SSRF & Spend-Cap Hardening, YouTube/Podcast/Finance Fidelity & Editor UX.**
  - **Backend Route Modularization & Security:** Extracted `server/routes/plugins-ops.ts` and `server/routes/chat-tasks.ts` out of `server/user-app.ts` (-532 lines → **1,046 lines**, down **49%** from 2,039 lines, with 4 cohesive route modules under `server/routes/`); enforced `assertPublicUrlSyntax` SSRF validation on `POST /api/onboarding` RSS watch targets and `POST /api/tasks` manual URLs; rejected boolean/null/empty `everyK` in `POST /api/profile-probe/config` and `dailyCostCapUsd` in `POST /api/controls` (preventing accidental spend-cap wipe to 0); added a 32,000-char limit on `POST /api/chat` and standardized `cancel`/`retry` error codes.
  - **Plugin Parsers & Memory Safety:** Recursively preserved nested inline XML markup and `#cdata` in `youtube.ts` and `podcast.ts`; bounded `youtubeFetchText` to 1 MB via `readBoundedResponseText`, capped `handleCache` at 200 entries, stopped coercing empty `@_views=""` to `0`, and formatted fractional durations in `formatPodcastDuration`; upgraded `decodeFinanceText` (`personal-finance.ts`) to trim trailing partial UTF-8 bytes before falling back to GB18030.
  - **Frontend UX:** Added CJK IME `isComposing` Enter guard, accurate filtered hit counts, and stale-notice clearing in `web/src/MemoryRsiPanel.tsx`; updated `web/src/MonitorEditor.tsx` to emit explicit `tools: []` when all tools are selected so narrowed permissions always reset cleanly.
- **Multi-Turn Audit Round 8 — Backend Route Decomposition, UTF-8 Truncation Safety, Uptime/Obsidian/Webhook SSRF Hardening & Ops/Plugins UX.**
  - **Backend Architecture & API Hardening:** Decomposed `server/user-app.ts` (-463 lines → 1,576 lines) by extracting cohesive `server/routes/memory.ts` (Memory + Memory RSI with clamped `/rsi` & `/recall` limits) and `server/routes/feishu-owner.ts` (Feishu + Owner + Identity Card with aligned `name`/`timezone`/`aliases` sanitization on `POST /api/identity/import`); fixed `intParam` coercing empty strings / `null` / `boolean` to `0 → min` instead of fallback; enforced `assertPublicUrlSyntax` SSRF validation on monitor `output.webhookUrl` in `parseOutput`; enforced real calendar-date validation in `readHistoryJournal` (`server/memory.ts`) to reject invalid dates like `2026-99-99`.
  - **Plugin Hardening & Deduplication:** Upgraded `readBoundedResponseText` (`server/plugins/http-kit.ts`) to trim split trailing UTF-8 codepoints (zero `U+FFFD` corruption on CJK/emoji), deleted the duplicated copy from `server/plugins/builtin/webpage-diff.ts`, refreshed cached `ETag`/`Last-Modified` validators when `contentHash` matches on HTTP 200, and clamped `computeTextDiff` `maxDiffLines`; fixed `uptime.ts` string `"0"` `expectedStatus` clamping to 100 instead of any-2xx plus invalid `Date` and port-0 guards; hardened `obsidian.ts` `stripFrontmatter` against prototype pollution (`Object.create(null)` + blocked `__proto__`/`constructor`/`prototype`) and UTF-8 safe bounded reads.
  - **Frontend UX:** Auto-closed the Add Source form in `PluginsView` when disabling a plugin and cleared stale errors on toggle; fixed `OpsModal` to call `reloadMemory()` on `MemoryRsiPanel` profile updates, added CJK IME `isComposing` Enter guards to memory entry inputs, and clamped negative `dailyCostCapUsd` to `>= 0`.
- **Multi-Turn Audit Round 7 — Feishu Security & Backoff, WeChat I/O Pruning, GitHub 403/URL Hardening, Briefing Bounds & Monitor Modularization.**
  - **Feishu Security & Reliability:** Enforced `assertPublicUrlSyntax` on custom `domain` in `FeishuClient.send()` to prevent SSRF credential leakage and clamped `listMessages` (`[1, 50]`) / `searchBitableRecords` (`[1, 500]`) `pageSize` (`server/feishu.ts`); fixed `FeishuWatcher.pollOnce()` silently clearing source errors and backoff when per-chat polls failed (`server/feishu-watch.ts`); fixed `FeishuService.pendingVerification()` leaving corrupted/missing `expiresAt` (`NaN`) codes valid indefinitely, enforced strict 6-digit codes, and sanitized invalid `mode`/`pollMs` in `updateConfig` (`server/feishu-service.ts`).
  - **Plugins & Reporting:** Fixed WeChat `clampInt`/`days` treating boolean/empty/null as `0 → 1` instead of fallback and pruned `wechat_recent` file reads by `sinceMs` and `limit` before reading archives (`server/plugins/builtin/wechat.ts`); fixed empty `x-ratelimit-remaining` headers falsely masking GitHub HTTP 403 errors as rate-limits and sanitized `htmlUrl` to `http(s)` (`server/plugins/builtin/github.ts`); guarded invalid `options.now` in `buildDigest` (`server/digest.ts`), clamped `weeks` to `[1, 52]` in `buildWeeklySeries` (`server/weekly.ts`), and prevented `weekday: null/""` from coercing to `0` in `POST /api/schedules` (`server/user-app.ts`).
  - **Code Cleanliness & UX:** Extracted `MonitorWorkspace` into standalone `web/src/MonitorWorkspace.tsx` (`web/src/WorkspaceViews.tsx` now 983 lines — down 56% from 2,227 lines), removed unused `Markdown` import, added `effectiveMonitorFilter` resilience in `ResultsWorkspace`, omitted the non-applicable「写回判断标准」button in `ChatNote` for standalone tasks, and keyed source chips by `sourceId`.
- **Multi-Turn Audit Round 6 — XML Parser Fidelity, Worker Trace Provenance, Feishu Bounds & Inbox Modularization.**
  - **Parsers & Provenance:** Fixed `extractXmlText` (`server/plugins/builtin/rss.ts`) and `xmlText` (`server/plugins/builtin/arxiv.ts`) to recursively preserve inline markup (`<b>`/`<i>`/`#cdata`), added `NaN` `maxItems` fallback and RSS 1.0 `rdf:RDF` support in `parseRssItems`; exported `buildTraceForPayload` (`server/task-worker.ts`) to populate `RunTrace.provenance` on persisted run traces.
  - **Input Bounds:** Bounded `feishu_doc` `create` title (200 chars) and `append` text (20,000 chars) while rejecting boolean, negative, and fractional block `index` values (`server/feishu-tools.ts`).
  - **Code Cleanliness & UX:** Extracted `InboxWorkspace` into standalone `web/src/InboxWorkspace.tsx` (-290 lines from `web/src/WorkspaceViews.tsx`, now 1,438 lines — down 35% from 2,227 lines), cleaned unused imports, and added `effectiveSourceFilter` resilience when a filtered source is deleted.
- **Multi-Turn Audit Round 5 — HTTP Security Headers, Redirect/Config SSRF Hardening, Worker Key Isolation & Briefing Modularization.**
  - **Security:** Added baseline HTTP security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`) in `server/http.ts`; expanded cross-origin redirect secret stripping (`x-subscription-token`, `proxy-authorization`, `x-token`, `x-api-token`) and stripped `content-type`/`content-length` on POST→GET redirect downgrades in `server/plugins/http-kit.ts`; enforced `assertPublicUrlSyntax` SSRF validation on all plugin `url` source fields and rejected boolean/object values for `number` fields in `server/plugins/source-config.ts`; cleared inherited `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_OAUTH_TOKEN` when a user's explicit `overrideKey` is passed in `server/worker-env.ts`.
  - **Resilience & Code Cleanliness:** Guarded invalid `Date` in `localDayString` (`server/plugins/http-kit.ts`); extracted `BriefingWorkspace` into standalone `web/src/BriefingWorkspace.tsx` (-500 lines from `web/src/WorkspaceViews.tsx`), cleaned unused imports, and guarded stale `monitorFilter` selection if a filtered monitor is deleted.
- **Multi-Turn Audit Round 4 — Evolution Path Security, Gateway Redaction & Lineage, NFC User Lookup & Settings Modularization.**
  - **Security & Audit Hygiene:** Hardened `unsafePathReason` (`server/evolution.ts`) against case-insensitive filesystem bypasses (`.ENV`, `DATA/`, `.GIT/`, `Node_Modules/`), NUL bytes, and `.github` workflow edits while deleting dead `FORBIDDEN_PATH_PREFIXES`; expanded `redactToolArgs` (`server/gateway.ts`) to mask `api-key` / `credential` keys and redact `?token=` / `?api_key=` / `?secret=` query parameters inside URL arguments before writing SQLite audit logs.
  - **Correctness & Provenance:** Enforced the 300-char profile limit in worker `remember` (`server/gateway.ts`) and attached `taskId` + `origin:worker_remember` tags into Memory RSI; bounded `notify_user` title (200 chars) and body (4,000 chars); fixed `xmlText` (`server/gateway.ts`) to preserve inline markup text in arXiv XML titles/abstracts; normalized `UserRegistry.find()` (`server/users.ts`) with `.trim().normalize("NFC").toLowerCase()` to match `login()`.
  - **Code Cleanliness:** Extracted `SettingsModal`, `ProfileEditor`, `OwnerSettings`, `FeishuSettings`, and `ProfileProbeSettings` into standalone `web/src/SettingsModal.tsx` (-916 lines from `web/src/App.tsx`, now 1,231 lines — down 62% from 3,265 lines), and removed 19 unused imports plus dead `TASK_FILTERS` / `timeLabel` / `relativeTime` code.
- **Multi-Turn Audit Round 3 — Sandbox, Budget, Atomic Archive, Source SSRF Hardening & Frontend Modularization.**
  - **Correctness & Resilience:** Fixed Windows drive-letter case / symlink `realRoot` mismatch in `listFiles` & `readTextFile` (`server/fs-tools.ts`); upgraded `exportDay` (`server/archive.ts`) to atomic `.tmp` + rename writes; guarded invalid `Date` inputs in `pushDigestEvent` (`server/digest-push.ts`) and `inQuietHours` (`server/schedules.ts`); hardened `RunBudget.addStep`/`addUsage` (`server/budget.ts`) against negative or `NaN` step/token/cost poisoning.
  - **Security:** Enforced `assertPublicUrlSyntax` SSRF validation on RSS and calendar source creation across `POST /api/sources` (`server/user-app.ts`) and `add_source` / `add_calendar_source` / inline `create_monitor` (`server/pi.ts`).
  - **Code Cleanliness & UX:** Extracted `MonitorsModal` into standalone `web/src/MonitorsModal.tsx` (-431 lines from `web/src/App.tsx`, now 2,147 lines), added inline `"已复制"` visual feedback when copying webhook callback URLs, removed an orphaned JSDoc comment in `App.tsx`, and merged duplicate `./export.js` imports in `server/user-app.ts`.
- **Multi-Turn Audit Round 2 — Provenance Completeness, SSRF Hardening & Frontend Modularization.**
  - **Provenance & Journal Coverage:** `cloneMonitor`, `importMonitorBundle` (`server/portable.ts`), and `applyTemplate` (`server/templates.ts`) now persist `originType` (`clone` / `import` / `template`), `intentSource`, `originChatSessionId` inheritance, and `provenanceTags`, with matching disk journal entries in `server/user-app.ts`; `buildExport` (`server/export.ts`) now preserves full provenance metadata in both Markdown and JSON outputs; `get_task` (`server/pi.ts`) reports trigger provenance.
  - **Security & Input Validation:** Added synchronous `assertPublicUrlSyntax` (`server/net.ts`) to reject loopback, private IPv4/IPv6, `localhost`, and cloud metadata URLs during portable bundle import; tightened `list_tasks` `day` validation (`server/pi.ts`) to reject malformed or impossible calendar dates; normalized legacy imported `notify` values strictly to `always | approval`; added PascalCase WeCom webhook field support (`Content`, `MsgId`, `CreateTime`) in `server/webhook.ts`; scrubbed a personal name from a comment example in `server/identity.ts`.
  - **Code Cleanliness:** Extracted `ChatPanel`, `MessageBubble`, `ProcessTrace`, `TraceRow`, `SLASH_COMMANDS`, and `nextTurnSuggestion` into standalone `web/src/ChatPanel.tsx` (-659 lines from `web/src/App.tsx`), removed unused `Task` import in `server/export.ts` and dead `slashHint` variable.
- **Repository Hygiene, Code Cleanliness & Multi-Turn Audit Round 1.**
  - **Clean GitHub Release Tree:** Moved `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` into `.github/`, moved `CHANGELOG.md` and `THIRD_PARTY_NOTICES.md` into `docs/`, and excluded dev-only `tests/`, `tsconfig.test.json`, raw AIGC exploration assets, and QA scripts from the public GitHub tree while keeping them locally for automated testing; updated `.github/workflows/ci.yml` to run secret scan, app typecheck, production build, and live `/api/health` smoke check.
  - **Code & Bug Fixes:** Hardened `update_monitor` tool validation (`server/pi.ts`), persisted `monitor_updated` journal provenance (`server/runtime.ts`), expanded global search to cover task `instruction` and `provenance_tags_json` (`server/search.ts`), fixed standalone task group labels in `ResultsWorkspace` (`web/src/WorkspaceViews.tsx`) and Sidebar active-state highlight (`web/src/Sidebar.tsx`), removed dead `DigestModal.tsx`, extracted `LoginScreen.tsx` and `OnboardingChat.tsx` (with CJK IME `isComposing` fix) out of `web/src/App.tsx`.
- **Three-tier Sidebar IA, Per-Task Sub-tree, First-Class Daily/Weekly Briefing Workspace & End-to-End Provenance Persistence (SQLite Schema v15).**
  - **Sidebar hierarchy (`web/src/Sidebar.tsx`, `web/src/styles.css`):** Reorganized the left rail into three distinct product tiers — **核心工作区** (`对话`, `任务` with per-task expandable `收件箱` & `处理结果` children plus standalone `定时与一次性任务`, `简报` with `日报` & `周报`, and `收藏`), **Agent 能力** (`插件`, `自进化`), and **系统** (`运行台`, `设置`).
  - **Daily & Weekly Briefing workspace (`server/digest.ts`, `server/weekly.ts`, `server/pi.ts`, `web/src/WorkspaceViews.tsx`):** Promoted daily/weekly summaries from a buried footer modal to a first-class `BriefingWorkspace` with Day/Week switching, date/week navigation, Mon–Sun daily breakdown, 4-week cadence comparison, source split, weekly cost & bookmarked highlights, per-task filter, Markdown copy/export, and the new `weekly_digest` chat tool.
  - **Full upstream provenance & on-disk history/memory tags (`server/db.ts` v15, `server/store.ts`, `server/events.ts`, `server/memory.ts`, `server/memory-rsi.ts`, `server/runtime.ts`, `server/user-app.ts`):** Added `origin_type`, `origin_chat_session_id`, `trigger_kind`, `schedule_id`, `event_id` (including preservation across `pending_items` flush), and `provenance_tags_json` on `monitors`, `schedules`, `tasks`, `memory_items`, and `RunTrace`; added append-only daily provenance journal (`memory/journal/YYYY-MM-DD.md` + `GET /api/memory/journal`), provenance-tagged `PROGRESS.md`, Inbox ↔ Result reverse lookup (`routedTasks`), clickable `ProvenanceChips` across all views, and a Chat top lineage strip (`本对话产生`).
- **4-Layer Memory RSI Engine (`server/memory-rsi.ts`, SQLite Schema v14, `docs/memory-rsi.md`).** Adds persistent `memory_items`, `memory_retrievals`, and `memory_feedback` tables with L0/L1/L2/L3 hierarchy, deterministic exact matching (`boundaries`, `entityKeys`, `#tags`, `monitorId`), bilingual CJK/English BM25 + sparse/dense semantic hybrid recall, automatic canonical-hash reinforcement, near-duplicate merging (`>= 0.72`), contradiction superseding (`superseded_by`), L1 → L2 → L3 `USER.md` consolidation, Ebbinghaus salience decay archival, bounded online RSI weight tuning, `memoryPack` integration (`[MEMORY_RSI]`), and `/api/memory/rsi/*` control-plane endpoints.
- **Stitch-ready Heron Precision Web UI & Flagship SVG Brand / README Redesign.** Added minimalist geometric tech SVG brand assets (`assets/brand/heron-logo.svg`, adaptive `heron-banner-dark.svg` / `heron-banner-light.svg`, `web/public/heron-mark.svg`, inline SVG `HeronGlyph.tsx`), Stitch design system specification (`docs/design/DESIGN.md`), Porcelain Light & Obsidian Dark dual theme with explicit Topbar theme switcher, live Always-On status pill, `⌘K` Command Palette (`web/src/CommandPalette.tsx`), and completely rewritten high-star GitHub `README.md` & `README.zh.md`.
- **Periodic profile questions ("定时询问").** After every K user turns (default 5, configurable 2–50) Heron asks one multiple-choice question (3 options + skip + turn-off) generated from the current conversation and `USER.md`, with an offline template fallback. The first question explains why it exists; **关闭询问** disables the feature, and Settings → 画像询问 re-enables it and sets K. Answers are versioned profile writes.
- **Self-evolution (training-free RSI), on by default.** An always-on plugin polls the web for training-free recursive-self-improvement methods (web search, arXiv fallback), analyses fitness for this harness, experiments inside an isolated `git worktree` + `evolution/<id>` branch (`git stash create` baseline, never touching the user's tree), runs typecheck/tests, and files a proposal with diff, source, risk and evidence. The **自进化** page reviews proposals: approve applies the patch to the working tree via `git apply --check` then `--3way` (no auto-commit), conflicts are reported per file, batch merge continues past conflicts, and failed explorations delete their branches.
- **`USER.md` is now the profile filename.** `memory/USER.md` replaces `PROFILE.md`; existing installs are migrated automatically on first read. Onboarding answers, `remember`, manual edits and probe answers all land in the same file.
- **New endpoints:** `GET/PATCH /api/plugins`, `POST /api/plugins/:id/test`, `POST /api/plugins/:id/sources`, `GET /api/profile-probe`, `POST /api/profile-probe/config`, `POST /api/profile-probe/answer`, `GET /api/evolution`, `POST /api/evolution/run`, `POST /api/evolution/proposals/:id/approve|reject`, `POST /api/evolution/merge`.
- **Docs:** [`docs/sources.md`](sources.md) (source/library statistics and limits), [`docs/plugins.md`](plugins.md) (SDK and permission model), [`docs/evolution.md`](evolution.md), [`docs/profile-probe.md`](profile-probe.md).
- **Brand icon: an AIGC heron watching still water.** The project now has a real mark instead of a CSS gradient orb: a cream heron (long neck, dagger beak, two crest plumes) with a cut-out eye, on a deep-teal gradient tile with two faint "always watching" rings. The heron shape is AI-generated (FLUX.1-schnell; the prompt/seed file and the `scripts/brand-from-aigc.py` generator are kept as local source material outside the published tree) and restyled deterministically by that script; `assets/brand/` holds the source render, full PNG/ICO set, a transparent terracotta glyph for the in-app shell and warm/dark/light alternatives. The top bar, login/boot screens, browser favicon, apple-touch icon, README headers and the Windows tray icon all use it, and the brand guide documents palette and usage rules.

### Changed

- `Source` is now "a plugin-provided adapter"; connectors are derived from the plugin catalog instead of a hardcoded list. Chat and worker prompts list only the plugins that are actually enabled.
- Chat replies can be followed by a `probe` SSE event; probe questions are persisted on the chat message (`chat_messages.probe_json`, schema v13) so a reload keeps them answerable.
- The chat system prompt's capability section is generated from enabled plugins rather than naming every possible integration.

### Fixed

- **Default monitor bundles no longer leak unrelated plugin prompts into workers.** `PluginService.workerInstructionsFor()` previously appended `workerInstructions` from every plugin whose tool appeared in the unrestricted default bundle (so a WeChat or arXiv worker received Alipay/Feishu instructions). It now scopes instructions to the source plugin unless a Monitor explicitly narrows its tool list (`explicitTools: true`).
- **Chat orchestrator dynamically exposes enabled plugin tools.** `chatTools()` previously hardcoded legacy tools — omitting `calendar_upcoming`, `calendar_search`, `wechat_recent`, `wechat_search`, `alipay_transactions`, `alipay_summary`, `citations_lookup`, and `github_search_code`, while still exposing tools from disabled plugins. `Runtime` now passes resolved `pluginTools` from enabled plugins so Chat stays strictly in sync with plugin & per-tool toggles.
- **Calendar ICS nested `VALARM` fields no longer overwrite event titles/descriptions, and calendar tools fall back to calendar sources.** `parseIcsEvents` now skips nested components (`BEGIN:VALARM ... END:VALARM`), and `resolveCalendarUrl` falls back to the first configured `calendar` source URL when plugin-level `icsUrl` is unset (matching WeChat and Alipay).
- **RSS/Atom parser handles multi-`<link>` entries and typed text elements.** Extracted `parseRssItems` to select `rel="alternate"` hrefs and unwrap `#text` objects instead of stringifying them as `[object Object]`.
- **`POST /api/plugins/:id/sources` validates required fields, URL schemes and multi-type selection.** Webhook/platform plugins now honor `type`/`platform`, and required fields / `http(s)` URLs / numeric ranges are validated before creating a source.
- **`describeMonitor` and `toolListLabel` match the v0.7 plugin and Feishu delivery model.** Feishu output channels are described accurately instead of as the local list, and default tool labels reflect all enabled plugins.
- **Settings provider switch and per-user worker API keys.** `Runtime.updateSettings` no longer overwrites the new provider's default model with a stale model from the old provider, and `spawnWorker` forwards the user's own `store.apiKeyFor(provider)` override into `workerEnv`.
- **Worker trace tool outputs are readable instead of `[object Object]`.** Added `formatToolResultForTrace` in `server/task-worker.ts` to unpack Pi `{ content: [{ type: "text", text }] }` blocks.
- **Deleting a Monitor kills any in-flight worker immediately.** `DELETE /api/monitors/:id` now cancels active tasks via `runtime.cancelTask(..., "monitor_deleted")` instead of only updating the database row.
- **Completed one-off and scheduled tasks now deliver to outbox, and `store.searchTasks` escapes `LIKE` wildcards.** `Runtime.runTask` calls `recordTaskResult` for non-monitor tasks as well, and `store.searchTasks` escapes `!`, `%`, `_` with `ESCAPE '!'`.
- **Legacy `memory/PROFILE.md` migration restored.** `LEGACY_PROFILE_FILE` in `server/memory.ts` had been overwritten to `"USER.md"` during the rename, skipping one-time migration from `PROFILE.md`; restored to `"PROFILE.md"` so existing profiles migrate cleanly without loss.
- **Self-evolution path guard blocks `.env.*` secrets and nested `.git`/`node_modules`.** `unsafePathReason` in `server/evolution.ts` now blocks `.env`/`.env.*` (except `.env.example`) and nested `.git`/`node_modules` segments while stopping false-positive blocks on legitimate filenames starting with `data`/`dist`/`logs` (e.g. `database.ts`).
- **Monitor bundle export/import preserves `maxSummaryChars` and validates RSS/calendar URLs.** `buildMonitorBundle` and `importMonitorBundle` now round-trip `maxSummaryChars` and reject imported `rss`/`calendar` sources missing an `http(s)` URL.
- **Onboarding watch extraction and `/api/onboarding/skip` state sync.** `maybeCreateWatch` now strips trailing CJK/ASCII punctuation from pasted URLs and creates an arXiv watch when the user enters a keyword during the fallback watch prompt; `POST /api/onboarding/skip` now marks `onboarding:state.done = true` via `skipOnboarding()`.
- **Skipping or dismissing a profile probe consumes its stored question.** `recordProbeAnswer` now removes `profile_probe:q:<id>` from `meta` on `skip`/`dismiss` so skipped questions cannot leak or be answered later.
- **Feishu verification codes use cryptographic randomness and digit-boundary matching.** `FeishuService` now generates codes with `crypto.randomInt` and requires standalone 6-digit boundaries (`(?<!\d)code(?!\d)`) so order IDs/URLs containing those digits cannot hijack owner verification.
- **Feishu `doc` append index coercion and wiki links in `bitable`/`sheet`.** Empty/null `index` on `feishu_doc` append stays `undefined` instead of coercing to `0` (top of doc), and `feishu_bitable` / `feishu_sheet` now resolve Feishu `wiki` URLs via `resolveWikiNode`.
- **Weekly schedule weekday validation and negative modulo normalization.** `nextOccurrence` normalizes negative weekday offsets and rejects `NaN`, and `store.addSchedule` rejects non-finite weekday inputs instead of producing `NaN` schedules.
- **Hardened `GET /api/runs/:id/trace` against path traversal.** Resolved trace paths are now verified via `realpathSync` containment inside `<store.dir>/traces` before reading.
- **Hiding escaping symlinks in `listFiles` and immediate draining of approved outbox messages.** `listFiles` omits entries whose `realpathSync` resolves outside `FILES_ROOT`; `drainOutbox` delivers human-approved messages (`approved_at IS NOT NULL`) immediately without waiting for the 90s aggregation window, and `POST /api/outbox/:id/approve` wakes the runtime.
- **Hardened SSRF guard for IPv6 brackets, hex IPv4-mapped IPv6, `fe80::/10`, and multicast.** `assertPublicUrl` now strips `[...]` IPv6 brackets before IP checks, and `isPrivateIp` expands compressed IPv6 addresses to catch hex-encoded IPv4-mapped loopback/metadata (`::ffff:7f00:1`, `::ffff:a9fe:a9fe`), full `fe80::/10` link-local, `ff00::/8` multicast, and expanded `::1`.
- **Fixed cross-monitor `lastBatchAt` contamination in `flushPendingMonitors`.** Rate-limited monitors now advance `lastBatchAt` only when *their own* batch created tasks (`createdIds.length > 0`) instead of checking the loop-global counter.
- **Frontend Monitor editor and JSON config now support all 21 v0.7 plugin tools.** Added `calendar_*`, `wechat_*`, `alipay_*` (and Feishu tools in `MonitorEditor.tsx`) so editing a Monitor never rejects or strips plugin tools on save.
- **`normalizeOwner` safely handles malformed/duplicate bindings.** Non-object entries and unknown binding kinds are ignored without crashing, and duplicate `(kind, id)` bindings are deduplicated.
- **Strict calendar date validation in `buildDigest`.** Rejects rolled-over invalid dates (`2026-02-31`) and non-`YYYY-MM-DD` strings instead of rolling into March or passing unsafe characters into download headers.
- **Long-horizon `same_item` history in `findRelatedTasks`.** Exact `external_id` matches are always included even when older than the latest 80 finished tasks.
- **Webhook `dateValue` ignores unparseable date strings.** Invalid `publishedAt` strings return `undefined` so fallback fields (`timestamp`, `created_at`) still resolve.
- **Distinct platform labels for push connectors and weekly report grouping for WeChat/Alipay.** `CONNECTORS` now exposes distinct labels (`通用 Webhook`, `Slack`, `邮件入站`, `企业微信`, `钉钉`, `如流`), and `weekly.sourceLabel` groups `wechat` (`微信归档`) and `alipay` (`支付宝账单`).
- **Disabling a plugin cancels its source polling timer immediately.** `ensureSourceTimers` now accepts an `isSourceEnabled` filter passed from `Runtime`, cancelling timers for disabled plugins and restoring them when re-enabled.
- **arXiv monitor templates now carry topic-specific queries.** `agent-papers`, `multimodal-retrieval`, and `safety-alignment` in `server/templates.ts` now persist distinct arXiv `query` filters instead of falling back to the generic default query.
- **Run budget env parsing rejects `NaN`/non-positive values.** `DEFAULT_BUDGET` and `budgetFromEnv` in `server/budget.ts` validate numeric env overrides so typos (`RUN_MAX_STEPS=abc`, `RUN_MAX_COST_USD=Infinity`) fall back to safe defaults instead of silently disabling budget limits.
- **Memory deduplication preserves ASCII identifiers, hardens `replaceProfileSection`, and blocks `monitorId` path traversal.** `normalizeProfileText` keeps ASCII letters/digits (with differing-number awareness so distinct numbered facts don't collide), `replaceProfileSection` rejects bullet-only blank rewrites and bounds entry length, and `progressPath` validates `monitorId`.
- **`notify_user` tool honors the Monitor's output channel, target, and approval policy.** `runNotify` in `server/gateway.ts` now inherits `feishu`/`webhook` routing and `notify: "approval"` from the task's Monitor instead of always queuing unapproved local messages.
- **Feishu `post` rich-text and `@mention` parsing fixes.** `messageText("post", ...)` now extracts top-level and nested locale-wrapped (`zh_cn`/`en_us`) rich-text payloads; `parseMentions` keeps individual `open_id` mentions when `@_all` is present and replaces longer placeholder keys (`@_user_10`) before shorter prefixes (`@_user_1`).
- **Frontend result clustering and saved-view sorting hardening.** `clusterTasks` in `web/src/thread-model.ts` no longer merges unrelated tasks with empty `externalId`, and `sortSaved` uses finite-safe timestamp parsing.
- **Digest inbox title matches date semantics, Prometheus metrics guard `NaN`/escaping, and source health clamps `days`.** `pushDigestEvent` labels yesterday/today/historical dates as `昨日摘要`/`今日摘要`/`每日摘要`; `renderMetrics` guards non-finite gauges and escapes label strings; `buildSourceHealth` safely clamps invalid `days`/`now` values.
- **WeChat archive parser supports `[time] sender` headers and sorts newest-first before capping.** `parseWechatPlainMessages` now matches `[YYYY-MM-DD HH:mm:ss] 发送者` headers before inline colons (and requires matching brackets in `TXT_TIMED_INLINE`), and `listArchiveFiles` scans up to 2,000 entries before sorting by `mtimeMs` descending.
- **Alipay CSV parser ignores single-column preamble mentions, recognizes classic `交易号`, and scans newest bills past 30 files.** `isHeaderRow` requires ≥ 3 columns with distinct `time` and `amount` indices, `mapColumns` recognizes `交易号`, `listBillFiles` scans up to 500 CSVs before sorting newest-first, and `parseDateArg` computes DST-safe end-of-day timestamps.
- **arXiv Atom XML parser unwraps attribute-bearing `<title>`/`<summary>` nodes and clamps `maxItems`.** Extracted `parseArxivFeed` with `xmlText()` to avoid `[object Object]` on typed XML elements and guard `NaN` `maxItems`.
- **`PluginService.update` protects secrets on blank patches and normalizes numbers, booleans, and selects cleanly.** Blank secret patches no longer wipe stored credentials; empty number strings (`""`) revert to `field.default` instead of clamping `0` to `min`; `"false"`/`"0"` coerce to `false`; invalid `select` options fall back to the field default.
- **Hardened `originGuard`, `buildExport`, and `searchAll` against invalid inputs.** `originGuard` now requires `http:`/`https:` schemes on local hostnames; `buildExport` safely falls back on `NaN`/non-positive `days`; `searchAll` clamps `limit` to `1..100` so negative limits cannot trigger SQLite unlimited scans.
- **Task queue session lifecycle & cancel-race protection, Markdown list/code fixes, and `rankPending` date fallback.** `reconcileTasks` now refreshes parent `Session` status on lease expiry, `completeTask` refuses to overwrite already-cancelled tasks, `web/src/markdown-model.ts` + `Markdown.tsx` separate adjacent `ul`/`ol` blocks and prioritize inline code over `**`, and `rankPending` falls back to `discoveredAt` when `publishedAt` is malformed.
- **Outbox keeps distinct Feishu `reply_to` threads separate and clamps `listOutbox` limits.** `recordTaskResult` now matches `IFNULL(reply_to, '')` during aggregation so two Feishu message replies never merge into the wrong thread; `listOutbox` clamps `limit` to `1..200`, and env durations guard `NaN`.
- **Feishu watcher cursor stability, error recovery, and WS event sanitization.** `FeishuWatcher` stops drifting cursors on empty polls, guards `NaN` message timestamps, honors `chatCacheMs` for `watchChats`, and clears stale `feishu:last_error` after a clean poll; `messageFromEvent` rejects blank ids, guards `NaN` `create_time`, and falls back `user_id`/`union_id` for `senderId`.
- **Balanced JSON parsing for onboarding LLM and Node 24 test-count parsing for self-evolution.** `parseTurn` scans fenced/balanced JSON objects instead of a greedy brace regex; `normalizeEvolutionConfig` handles empty/null numeric strings without clamping to `1`, and `parseTestCounts` reads Node 24's `ℹ pass` / `ℹ fail` summary lines.
- **Hardened supervisor backoff, intent notes, settings persistence, sidebar activity timestamps, and user recovery.** `decideRestart` guards negative/`NaN` inputs; `appendIntentLine`/`appendIntentNote` avoid leading newlines and strictly respect `max`; `store.updateSettings` sanitizes negative/`Infinity` `dailyCostCapUsd` and invalid quiet-hour times; `sidebar-model` falls back to `createdAt` when `finishedAt` is malformed; `validateUsername` normalizes Unicode NFC and `UserRegistry` clears `loadFailures` on successful recovery login.
- **Hardened resident chat orchestrator tools (`server/pi.ts`).** `add_source` now requires non-empty names and `http(s)` URLs; `create_monitor` no longer coerces `null`/`""` `maxSummaryChars` to `0`; `update_monitor` validates `tools`/`sourceIds` arrays and positive `maxSummaryChars`; `update_profile` allows multi-bullet `replace` up to 2,000 chars while keeping the 300-char single-append cap; `route_inbox_item` rejects empty monitor names instead of matching the first monitor; `list_tasks` falls back to `createdAt` when `finishedAt` is invalid.
- **Gateway `arxiv_search` and `citations_lookup` query & XML fixes.** `buildArxivSearchQuery` avoids double-prefixing explicit `cat:`/`ti:`/`abs:` arXiv queries with `all:`, `formatArxivSearchXml` unwraps attribute-bearing XML text nodes cleanly, and `normalizeArxivId` accepts `arXiv:` prefixes plus `/abs/` and `/pdf/` URLs.
- **Profile-probe JSON parsing, calendar ICS unescaping & ongoing events, and weekly date safety.** `profile-probe` extracts balanced JSON objects amidst prose braces, reverts empty `everyK` to default `5`, and rejects unknown actions; `calendar` uses single-pass ICS unescaping (preserving `\\n`), skips empty `VEVENT` blocks, includes ongoing multi-hour events in `calendar_upcoming`, and sorts finite dates safely; `weekRange` and `pushWeeklyEvent` guard `NaN`/negative offsets and invalid `Date`s.
- **Frontend `diffWords` OOM protection and RFC 5987 download filename parsing.** `web/src/intent-diff.ts` trims common prefix/suffix tokens and falls back above 500k LCS cells; `web/src/download-filename.ts` prefers `filename*=UTF-8''...` and safely handles literal `%` characters without throwing `URIError`.
- **Hardened HTTP API validation and atomicity in `server/user-app.ts`.** `POST /api/identity/import` validates `card.profile` before mutating `owner` (returning 400 cleanly); `POST /api/controls` validates `HH:MM` quiet hours and wakes the runtime when resuming from pause; `POST/PATCH /api/monitors` dedupe `sourceIds`, accept `group`/`maxSummaryChars` on `POST`, and reject empty `sourceIds` on `PATCH`; `GET /api/outbox` validates status filters and `POST /api/tasks/:id/retry` refreshes the parent `Session`; `PATCH /api/chat/sessions/:id` applies `pinned` + `title` together and returns 400 on blank titles; `POST /api/feishu/config` ignores blank `appSecret`/`pollMs`; `POST /api/onboarding` avoids double-prefixing arXiv field queries, saves timezone without name, and syncs `onboarding:state.done = true`; `POST /api/hooks/:sourceId` skips empty token headers and trims Bearer whitespace.
- **Worker deadline cost accounting and SQLite nested savepoints.** `server/task-worker.ts` now reports `steps`/`inputTokens`/`outputTokens`/`costUsd` on wall-clock deadline timeouts (so timed-out runs still count toward daily spend caps) and normalizes blank cancel reasons; `server/db.ts` supports re-entrant nested transactions via `SAVEPOINT`, preserves original errors on rollback, and orders migrations ascending.
- **Runtime lifecycle, plugin sync, cost accounting, and summary guard fixes.** `server/runtime.ts` now parses numeric env overrides safely (`parseEnvNumber`), preserves `pollMs` and `watchEnabled` when disabling the `feishu` plugin, synchronously reconciles source timers and resets chat agents in `updatePlugin`, guards `tick()`/`wake()` after `stop()`, wakes immediately when chat `decide_message` approves an outbox item, refuses to overwrite terminal tasks in `cancelTask`, records spend on cancelled runs, clamps demo summaries to `monitor.maxSummaryChars`, and estimates chat cost via `estimateCostUsd` when providers omit `usage.cost.total`. `server/core.ts` guards `NaN`/non-positive `maxChars` in `validateSummary` and `clampSummary`.
- **FeishuService WebSocket allowlist, secret rotation, and async lifecycle hardening.** `server/feishu-service.ts` now checks generation after `teardown()` in `bringUp()` (preventing `stop()` races from starting polling), tracks `stop()` in `whenSettled()`, returns the `handleMessage` promise to `FeishuWsClient`, enforces `config.watchChats` in WebSocket mode while preserving owner verification, rebuilds `FeishuClient` on `appSecret` rotation, degrades cleanly when `userName()` throws permission errors, and filters `NaN` `createTime` in `checkSilentSocket`.
- **Inbox isolation, timer/schedule/archive/retention resilience, Feishu client & tool guards, and self-evolution safety hardening.** `server/events.ts` sanitizes `NaN` pagination, isolates `monitorId` inbox queries by `(source_id, dedupe_key)`, and removes routed items from `pending_items`; `server/timers.ts` guards `NaN` `intervalMs`/`failureCount`/`fireAt`, validates `scheduleFollowup` dates, and tolerates corrupt `payload_json`; `server/feishu-tools.ts` rejects empty `values: []` in `feishu_sheet`, validates unknown sheet actions first, blocks array `fields`/`filter`/`records` in `feishu_bitable`, and ignores blank/`null` `limit`; `server/feishu.ts` wraps non-JSON token responses into `FeishuError`, guards `NaN` `expire`/`create_time`/`startTime`/`endTime`, honors injectable `now` in `userName()`, and clears lookup timeout timers; `server/archive.ts` and `server/store.ts` guard `NaN`/negative keep/retention bounds, use DST-safe calendar yesterday, preserve bookmarked tasks during retention pruning, atomically link `taskIds` in `createSession`, and deduplicate/count real updates in `reorderBookmarks`; `server/evolution.ts` blocks `.env`/nested `.git`/`node_modules` in `resolveInside`, re-validates both `proposal.files` and unified diff target paths in `approve()`, and fails worktree test verification on non-zero/timed-out `node --test` exits even with `0` parsed failures; `server/schedules.ts` rejects invalid baseline dates in `nextOccurrence`.
- **Hourly P0 Round 1 — Closed-loop Memory RSI wiring, Chat recall, 46-plugin search/filter UX, and Memory RSI Inspector.** Worker `remember` (`server/gateway.ts`), Chat `appendProfile`/`updateProfile` (`server/runtime.ts`), `POST /api/memory/append`, and positive task bookmarks (`server/user-app.ts`) now automatically feed `memory_items` and `Runtime.maintain()` runs throttled 6-hour `consolidateMemoryRsi` sweeps; `chatSystemPrompt` injects turn-specific `[Memory RSI]` recalled context and exposes `recall_memory` tool; `PluginsView.tsx` adds instant search + category & status filter chips across all 46 plugins; `MemoryRsiPanel.tsx` inside `OpsModal.tsx` exposes live hybrid recall testing, adaptive weights, 👍/👎/outdated feedback, and 1-click consolidation.
- **Hourly P0 Round 2 — Decimal source threshold preservation, Chat Orchestrator 47-source / 95-tool Monitor parity, Profile Probe → Memory RSI dual-write, and Monitor Editor tool picker UX.** Extracted `buildPluginSourceConfig` (`server/plugins/source-config.ts`) and removed unconditional `Math.round()` truncation so decimal thresholds (e.g. `finance_fx.belowThreshold: 7.15`, `apple_health.minSleepHours: 6.5`) persist accurately; upgraded Chat `create_monitor`/`update_monitor` (`server/pi.ts`) to dynamically validate and accept all 47 `pluginSourceTypes()` (with structured `config`) and all 95 `allMonitorToolNames()`; wired `recordProbeAnswer` (`server/profile-probe.ts`) to dual-write confirmed profile probe choices into L1 `core` Memory RSI items; added real-time tool search, `"仅看已选"` toggle, and a bounded scroll container (`.editor-tools-scroll`) in `web/src/MonitorEditor.tsx`.
- **Hourly P0 Round 3 — Portable Monitor bundle parity for all pollable plugin sources & tools, Memory RSI consolidation chain & scale recall integrity, Onboarding/Identity-Import → Memory RSI seeding, and Global Search / Brand / Trace UX.** Upgraded `server/portable.ts` (`buildMonitorBundle` / `importMonitorBundle`) to safely export/import all non-local-path pollable plugin sources (exporting only non-secret `sourceFields` and validating via `buildPluginSourceConfig`, omitting push webhooks & local paths) and all 95+ plugin tools, while preserving `group` and `maxSummaryChars` in `cloneMonitor`; fixed `consolidateMemoryRsi` (`server/memory-rsi.ts`) to stop comparing superseded outer items (`if (drop.id === a.id) break;`) and synchronize in-memory `kept` fields, and ordered `recallMemories` active loading by `pinned` / `boundaries` / `layer` / `updated_at DESC` so critical memories are never starved past 1,000 rows; wired conversational onboarding (`server/onboarding.ts`), `POST /api/onboarding`, and `POST /api/identity/import` (`server/user-app.ts`) to seed Memory RSI `core` items; fixed `SearchWorkspace` empty-state bug when only chat messages match, replaced legacy `home-orb`/`AO` marks with unique-ID `<HeronGlyph />` SVG marks, and added Chinese trace labeling for `recall_memory`.
- **Hourly P0 Round 4 — HTTP Monitor API 95-tool validation fix, `USER.md` edit/delete/restore → Memory RSI ghost-prevention sync, single-pass Chat `memory_rsi` turn trace, and Memory RSI Panel error/filter UX.** Upgraded `parseTools()` in `server/user-app.ts` to validate against `GATEWAY_TOOLS` plus all `BUILTIN_PLUGINS` tools so `POST`/`PATCH`/`PUT /api/monitors` (and saving inside `MonitorEditor`) work with all 95+ tools; added `syncProfileDiffToMemoryRsi` in `server/memory-rsi.ts` and wired it into `PATCH/DELETE /api/memory/entry`, `POST /api/memory/revisions/:name/restore`, `PUT /api/memory`, and `Runtime` `moveProfileEntry`/`updateProfile(replace)` so deleted or edited profile entries archive old `memory_items` (clearing `pinned`) and never linger as ghosts; updated `Runtime.runChat` to compute `recalledMemory` once per turn, record `"memory_rsi"` in `context.memoryFiles`, and pass it into `getChatAgent` without double-counting retrievals; upgraded `web/src/MemoryRsiPanel.tsx` + `web/src/api.ts` with `role="alert"` error visibility, instant pruning of archived items from recall hits, and L1/L2/L3 layer filter chips.
- **Hourly P0 Round 5 — Plugin HTTP redirect-SSRF / cross-origin credential / OOM hardening, Switch-Account logout reset fix, MonitorsModal error banners, and Worker `remember` monitor affinity & supersede archival.** Added `fetchWithSafeRedirects` + `readBoundedResponseText` to `server/plugins/http-kit.ts` and wired them into `pluginRequestText`, `probeSiteUptime` (`server/plugins/builtin/uptime.ts`), and `fetchWebpageSnapshot` (`server/plugins/builtin/webpage-diff.ts`) to re-check `assertPublicUrl` on every redirect hop, strip sensitive headers cross-origin, cap redirect loops, and bound response bodies (default 4 MiB); fixed `handleSwitchAccount` (`web/src/App.tsx`) to reset session state and return immediately to `LoginScreen`; added inline error alerts to `MonitorsModal.create`/`addSource` and updated stale source hints; updated `runRemember` (`server/gateway.ts`) and `appendProfile` (`server/runtime.ts`) to persist `monitorId` affinity and archive superseded natural-language Memory RSI rows.
- **Hourly P0 Round 6 — Complete redirect-SSRF & credential protection across all remaining 10 API plugins, `DigestModal` historical export/error/Escape fixes, `OpsModal` embedded Escape & live Memory tab refresh, and Worker crash spend accounting.** Migrated `github`, `hackernews`, `huggingface`, `notion`, `reddit`, `todoist`, `v2ex`, `weather`, `youtube`, and `finance-fx` onto `fetchWithSafeRedirects` (achieving 100% redirect-SSRF + cross-origin credential protection across all 46 built-in plugins) and cancelled redirect response bodies in `server/net.ts`; fixed `DigestModal` (`web/src/DigestModal.tsx`) to export the viewed historical `date`, reset stale `error` on navigation, and close on `Escape`; fixed `OpsModal` (`web/src/OpsModal.tsx`) to disable global `Escape` navigation in `embedded` workspace mode, refresh `memory` on tab activation, and show immediate-delivery approval copy; hoisted `RunBudget` and added `buildFailedResult` + `try/finally` deadline cleanup in `server/task-worker.ts` so crashed runs still report spent tokens/cost toward daily spend caps.
- **Hourly P0 Round 7 — Authenticated multi-user file exports, PluginsView decimal/multi-type/secret-revocation support, XSS URL sanitization across webhooks & UI, and graceful async shutdown.** Replaced unauthenticated `<a href="/api/...">` export links in `SavedWorkspace` (`web/src/WorkspaceViews.tsx`) and `DigestModal` (`web/src/DigestModal.tsx`) with `downloadFile()` buttons sending `x-user`; added `step="any"` for decimal numeric inputs, multi-type source `<select>`, and `clearSecrets` secret-revocation flow across `web/src/PluginsView.tsx`, `server/plugins/service.ts`, `server/runtime.ts`, and `PATCH /api/plugins/:id`; sanitized non-`http(s)` URLs in `server/webhook.ts` (`normalizeWebhookPayload`) and rendered external links in `WorkspaceViews.tsx` / `EvolutionView.tsx` to block `javascript:`/`data:` XSS; added `UserRegistry.shutdownAsync()` + store-close rollback on `instantiate()` failure (`server/users.ts`) and async signal shutdown in `server/index.ts`.
- **Hourly P0 Round 8 — Per-user plugin credentials for `web_search` & `github_search_code`, safe Markdown links & fenced code blocks, Sidebar/SavedWorkspace non-monitor bookmark access, and RSS/ICS URL sanitization.** Added optional secret config fields + connection `test` hooks to `webPlugin` (`tavilyApiKey`/`braveApiKey`) and `researchPlugin` (`githubToken`), and updated `runWebSearch`/`runGithubSearch` (`server/gateway.ts`) to resolve per-user plugin configs (reusing `github.token` when set) with `.env` fallback; extended `web/src/markdown-model.ts` + `Markdown.tsx` + `styles.css` to render safe `http(s)` `[label](url)` links (keeping `javascript:` literal) and fenced ` ``` ` code blocks; added a「全部」Saved view shortcut in `web/src/Sidebar.tsx` and fixed dead clicks on non-monitor bookmarks in `Sidebar.tsx` & `SavedWorkspace`; sanitized non-`http(s)` URLs in `parseRssItems` (`rss.ts`) and `parseIcsEvents` (`calendar.ts`).
- **Hourly P0 Round 9 — Multi-user LLM API key isolation, worker source-config credential redaction, arXiv feed URL sanitization + test hook, and Results/Monitor/Inbox Workspace UX fixes.** Removed global `process.env` API key mutation from `Store.applyConfig()` (`server/store.ts`) and `Runtime.updateSettings()` (`server/runtime.ts`), aligned `store.apiKeyFor("anthropic")` with `ANTHROPIC_AUTH_TOKEN`/`ANTHROPIC_OAUTH_TOKEN`, and wired per-store `getApiKey` into all four in-process Pi `Agent` call sites (`server/pi.ts`, `server/onboarding-llm.ts`, `server/profile-probe.ts`, `server/evolution.ts`); added `sanitizeSourceConfigForWorker` (`server/runtime.ts`) to strip all sensitive credential keys (`secret`/`token`/`password`/`apiKey`/`cookie`/`auth`/`privateKey`) before spawning workers; hardened `parseArxivFeed` (`server/plugins/builtin/arxiv.ts`) to accept only `http(s)` URLs and added `testArxivConnection` + `arxivPlugin.test`; restored the `.result-status-bar` & reset action in `ResultsWorkspace`, fixed the dead empty-query state in `MonitorWorkspace`, added action error banners on `cancel`/`retry`, and fixed `InboxWorkspace` stale `targetId` reconciliation, stuck error clearing, and immediate post-handoff reload (`web/src/WorkspaceViews.tsx`).
- **Hourly P0 Round 10 — Chat session overwrite & SSE composer-lock fixes, Settings/Search/Account-Switch isolation, `fs-tools` symlink-escape & Windows drive-relative hardening, and `EvolutionView`/`CommandPalette` UX resilience.** Added `shouldSyncBootstrapChat` (`web/src/thread-model.ts`) and wired `slashOverlayRef`, `onSession`, post-turn `syncActiveSession`, and `finally { stopStreaming(); }` in `web/src/App.tsx` + `web/src/api.ts` so the 2.5s bootstrap poll no longer wipes older opened conversations, blank "New Chat" drafts, or local slash-command output and dropped SSE streams never lock the composer; added `SettingsModal` save/clear-key error alerts & busy guards, cancellation/loading-reset guards on global search, and full per-user UI state reset in `resetSessionState()`; hardened `resolveInsideRoot` (`server/fs-tools.ts`) against Windows drive-relative paths (`C:foo`) and pre-existing leaf symlink escapes on `mustExist = false`; separated `EvolutionView` `actionError` from background poll `loadError`, pruned completed selection IDs, disabled `立即探索` while running, and added `CommandPalette` clamped `activeCursor` plus global `Escape` dismissal (`web/src/EvolutionView.tsx`, `web/src/CommandPalette.tsx`).
- **Hourly P0 Round 11 — Empty-`externalId` related-task contamination fix, `PUT /api/monitors/:id` full-replace reset semantics, Onboarding/Identity-Import/ProfileEditor sync & error handling, and `MonitorsModal` source-ID & validation fixes.** Hardened `findRelatedTasks` (`server/related.ts`) to require non-empty trimmed `externalId` before classifying a match as `same_item` (stopping unrelated manual/scheduled tasks from cross-contaminating worker prompts); updated `PUT /api/monitors/:id` (`server/user-app.ts`) to reset omitted `tools` to `[]` (unrestricted) and omitted `output` to `DEFAULT_MONITOR_OUTPUT` so JSON Editor resets take effect; updated `OnboardingChat` to preserve user input on error and trigger `refresh()` on completion, synced `timezone` and sibling `ProfileEditor` reload (`profileVersion`) on identity-card import, added `busy`/`try/catch` error reporting to `OwnerSettings`/`FeishuSettings` unbind buttons and `Enter`/`Escape` + blank guard to `ProfileEditor`, fixed `MonitorsModal` `[""]` source-ID poisoning & explicit RSS/ICS validation errors (`web/src/App.tsx`), and replaced `window.alert` with inline error display in `web/src/MonitorConfigCard.tsx`.
- **Hourly P0 Round 12 — Gateway egress redirect-SSRF/bounded-body & audit credential redaction, Chat `list_inbox`/`list_tasks` ID exposure, WeChat/Alipay `realpath` symlink containment, and Sidebar bulk-intent error & highlight fixes.** Migrated the remaining 5 bare `fetch()` calls in `server/gateway.ts` (`runCitations`, `runGithubSearch`, `runArxivSearch`, `runWebSearch`) onto `fetchWithSafeRedirects` + `readBoundedResponseText`, and added recursive `redactToolArgs()` so sensitive argument keys are masked as `"[REDACTED]"` before writing to SQLite `tool_calls`; included `[id: ...]` in `list_inbox` and `list_tasks` outputs (`server/pi.ts`) so `route_inbox_item` and `get_task` tool chaining works deterministically; upgraded `wechat.ts` (`resolveWechatInsideRoot`) and `alipay.ts` (`resolveAlipayInsideRoot`) to verify `fsp.realpath` containment with Windows case normalization; added inline `intentError` feedback to `Sidebar.tsx` bulk-intent editing and fixed dual-active Monitor/Inbox highlight.
- **Hourly P0 Round 13 — `MonitorEditor` continuous-preset & prompt-bloat fixes, `OpsModal` live-tab/memory/timer fixes, central inbox & manual-task URL scheme guards, and Chat `create_monitor`/`add_calendar_source` validation.** Fixed `MonitorEditor.tsx` so editing continuous `topK` vs `maxTasksPerDay` preserves the other field, guarded `NaN` in `sanitize()`, and omitted `tools` when all 95 tools are selected so editing a Monitor never dumps all 46 plugins' `workerInstructions` into workers; updated `OpsModal.tsx` to cancel overlapping `flash()` timers, reload structured `USER.md` entries after raw save, block blank entry edits, parallelize `load()`, and live-refresh active `sources`/`runs`/`tools` tabs; added `sanitizeEventUrl` at central `ingestItems()` (`server/events.ts`) and `http(s)` validation on `POST /api/tasks` (`server/user-app.ts`) + Chat `create_task` (`server/pi.ts`); hardened Chat `create_monitor` (validating non-empty `name`/`intent` and tool names before creating inline sources + deduplicating `sourceIds`) and `add_calendar_source` (`server/pi.ts`).
- **Hourly P0 Round 14 — Memory RSI plain-prose correction superseding & layer promotion, Plugin password masking / `canTest` / `onConfigChanged` hot-plug hook, `PluginsView` save-before-test & draft-sync UX, and local plugin `..*` filename containment fix.** Upgraded `recordMemoryItem()` (`server/memory-rsi.ts`) so natural-language user corrections without structured entity keys supersede conflicting memories instead of being swallowed by near-duplicate merge, and promoted `layer`/`decay_rate`/global scope on exact-hash and near-duplicate upgrades (`episodic` → `semantic`/`core`); unified `field.secret || field.type === "password"` masking & blank-PATCH protection in `PluginService` (`server/plugins/service.ts`), exposed `canTest` on `PluginView` (`server/plugins/types.ts`, `web/src/types.ts`), and wired `Runtime.reconcilePlugin()` (`server/runtime.ts`) to invoke `plugins.notifyChanged(id)` for all plugins; updated `web/src/PluginsView.tsx` to auto-save dirty config before testing (`保存并测试`), hide the test button when `canTest === false`, sync external refreshes into clean drafts, and guard `NaN` numeric serialization; added shared `isRealPathContained()` (`server/plugins/http-kit.ts`, reused by `obsidian.ts` and `mail-archive.ts`) using exact path-segment checks + Windows case normalization so legitimate `..*` filenames (e.g. `...thoughts.md`) work while traversal and escaping symlinks stay blocked.
- **Hourly P0 Round 15 — DingTalk & WeCom token-cache secret isolation & error redaction, IMAP buffer OOM/timeout/GBK hardening, Outbox aggregation cap & draft isolation + CalDAV entity/floating-time fixes, and `ProfileProbeSettings`/`SettingsModal` UX rollback & sync.** Keyed DingTalk (`server/plugins/builtin/dingtalk-app.ts`) and WeCom (`server/plugins/builtin/wecom-app.ts`) OAuth token caches by full SHA-256 of `(base, id, secret)` with a 64-entry cap, redacted live `access_token` on WeCom send/schedule errors, and wired `onConfigChanged` cache purges; capped `ImapClient` socket buffering at 4 MiB (`BUFFER_OVERFLOW`), attached the missing TLS idle `timeout` handler, and normalized `gb2312`/`gbk` → `gb18030` & `utf8` → `utf-8` in `decodeMimeWords` (`server/plugins/builtin/imap-mail.ts`); capped `recordTaskResult()` outbox aggregation at 3,600 chars (preventing permanent >4,000-char Feishu delivery failures) and excluded `approved_at IS NOT NULL` / `attempts > 0` drafts from merges (`server/outbox.ts`); guarded out-of-range XML numeric entities against `RangeError` and fixed floating local `DTSTART` parsing in `server/plugins/builtin/caldav.ts`; reverted `ProfileProbeSettings` optimistic toggle on save error and synced external provider/model updates, `clearSavedKey` draft clearing, and modal `Escape` in `SettingsModal` (`web/src/App.tsx`).
- **Hourly P0 Round 16 — Identity-import Memory RSI ghost-archival sync & RSI API enum validation, Amap `apiKey` error redaction, Webpage Diff multi-user cache isolation, and Chat `onError`/race/double-send UX fixes.** Switched `POST /api/identity/import` (`server/user-app.ts`) to reconcile `before`/`after` profile diffs via `syncProfileDiffToMemoryRsi` so removed profile facts/boundaries are archived instead of persisting as active ghosts, and validated `sourceKind`/`matchedVia`/finite scores on `/api/memory/rsi/record` & `/feedback`; redacted `apiKey` across all non-`PluginHttpError` catch paths (including `SafeFetchError`) in `server/plugins/builtin/amap.ts`; added `store?: Store` to `SourceFetchContext` (`server/plugins/types.ts`, `server/plugins/service.ts`) and scoped `webpage-diff.ts` `snapshotCache` by `${store.dir}::${source.id}` (plus cancelling non-OK response bodies) so multi-user/multi-source monitors on the same URL never swallow each other's baselines or diffs; fixed `web/src/App.tsx` Chat `onError` not to immediately wipe `[错误]` messages via `syncActiveSession()`, guarded `send()` against concurrent streams, and prevented `openChat()` out-of-order stale overwrites.
- **Hourly P0 Round 17 — Uptime TLS cert trust/SNI check, Runtime worker `tool_calls.run_id` audit link & Session crash refresh, TickTick/Linear mutation idempotency + Yuque enterprise links, and Chat Composer CJK IME / slash-argument Enter UX fixes.** Updated `server/plugins/builtin/uptime.ts` to inspect `socket.authorized`/`authorizationError` (alerting on self-signed/hostname-mismatched certs instead of reporting `ok: true`) and omit SNI `servername` for literal IP/IPv6 hosts; fixed `server/runtime.ts` to pass active `payload.runId` into `handleToolRequest` (populating `tool_calls.run_id`), refresh parent `Session` status on worker crash in `runTask`'s `catch`, and guard lease heartbeats during shutdown; disabled automatic retries (`maxRetries: 0`) on non-idempotent POST/GraphQL mutations in `ticktick.ts` and `linear.ts` to prevent duplicate tasks/issues, and derived Yuque enterprise `webOrigin` from `apiBaseUrl` in `yuque.ts`; fixed `web/src/App.tsx` Composer to ignore CJK IME `isComposing`/`keyCode === 229` Enter events, hide slash autocomplete once a space is typed (stopping `/pause MyMonitor` from being wiped on Enter), and support `Escape` dismissal for autocomplete menus and `MonitorsModal`.
- **Hourly P0 Round 18 — External write-mutation duplicate-retry guards, out-of-range timestamp `RangeError` hardening, `MonitorConfig` strict JSON validation & `MonitorConfigCard` Escape/busy UX, and `streamChat` SSE framing/error fixes + `PORT` validation.** Defaulted `maxRetries: 0` on all 7 non-idempotent external write mutations across `raindrop.ts`, `telegram.ts`, `slack-app.ts`, `dingtalk-app.ts`, and `wecom-app.ts` to stop duplicate messages/bookmarks/todos on transient 502/503/504 errors; added shared `safeIsoFromMs`/`safeIsoFromSec` in `server/plugins/http-kit.ts` and applied them in `scholar-feeds.ts`, `steam.ts`, `telegram.ts`, `slack-app.ts`, and `wecom-app.ts` so out-of-range upstream timestamps never throw `RangeError`; hardened `web/src/monitor-config.ts` to reject boolean coercion on `maxSummaryChars`/`volume.*` numbers and allow exported `schemaVersion`, and updated `web/src/MonitorConfigCard.tsx` with `Escape` cancel inside JSON edit mode, `busy` guard on `toggleHistory`, and `disabled={busy}` on Share; updated `web/src/api.ts` `streamChat()` to unwrap JSON `{ error }`, handle CRLF SSE framing, flush trailing `TextDecoder`/buffer frames on EOF, and release `reader` in `finally`, plus validated `PORT` in `server/index.ts`.

### Tests

- 709 tests (was 370), adding Round 1–10 checkup suites (`tests/checkup-r1.test.ts` .. `tests/checkup-r10.test.ts`), 35 dedicated plugin unit test suites (`tests/plugin-*.test.ts`) covering all 46 built-in plugins, `tests/memory-rsi.test.ts`, and `tests/p0-r1.test.ts` .. `tests/p0-r18.test.ts` (Hourly P0 optimization regression suites). `npm run ui:smoke` walks the plugin catalog, self-evolution page and profile-question settings.

### 0.7.0 detailed notes

#### Added

- **Feishu results answer in the thread.** A task that came from a Feishu message now delivers its result as a threaded reply to that message instead of a loose group message: the outbox remembers the message id (`outbox.reply_to`, schema v12), `recordTaskResult` fills it from the task's Feishu message id, and delivery uses `im/v1/messages/:id/reply`. Approval still applies — approving the parked message sends the reply. `POST /api/feishu/send` also accepts `replyToMessageId` for ad-hoc replies, and Ops shows 回复原消息 on those rows.
- **Local accounts and owner identity, in two layers.** Every data directory now carries an `account.json` with an immutable `userId` (usernames can change; the id cannot) and the username for display. The owner profile in `config.json` gains `bindings[]` — one entry per external identity (Feishu `ou_...`, email, WeCom, Slack) with a `verified` flag, a `displayName`, and how it was established. Old configs that stored a bare `feishuOpenId` are normalised on read, so there is no migration step.
- **Name resolution has one rule, applied everywhere.** Inside an app the app's name wins (the name Feishu shows), then the Heron-level name, then the local username. One resolver (`server/identity.ts`) feeds the chat prompt, the worker prompt, inbox labels and the Settings page, so they cannot drift apart. The prompts also state when an app uses a different name for the same person.
- **First-run onboarding is a short conversation that follows up.** The fixed eight-question form is gone. Heron asks two things (what to call you, what you do) and then digs into whatever you said: "我是程序员" leads to a question about your stack, not to a checklist. Follow-ups are one small model call each (`server/onboarding-llm.ts` returns `{dimension, note, nextQuestion}` as strict JSON), capped at three; without a provider key it degrades to a single optional "先盯着点什么" and finishes, so identity capture never blocks on a model. Answers are persisted the moment they arrive (`onboarding:state`), so a closed tab resumes; a URL mentioned during the conversation becomes the first monitored source. Finishing shows a recap and marks `onboardedAt`; "整个先跳过" marks it done without inventing answers.
- **Recorded facts are editable.** Settings → 我的资料 lists the entries per PROFILE.md dimension with inline edit/delete through the existing memory API (and its revision history), so the agent's understanding is reviewable rather than write-only.
- **Proven identity binding.** `POST /api/owner/verify` issues a six-digit code (ten-minute TTL, one active code). The code must arrive from the Feishu account being claimed; the always-on watcher then writes a `verified: true`, `method: "code"` binding with the sender's open_id and resolved name, and consumes the code. Verification messages are not ingested as content, a wrong code is, and an expired code is discarded. This replaces "whoever spoke first is the owner" with a round-trip the account owner can actually pass.
- **Identity cards.** `GET /api/identity/export` writes a versioned card (account id, owner, bindings, `PROFILE.md`); `POST /api/identity/import` applies it on another install. API keys and app secrets are deliberately excluded. Settings exposes both as 导出身份卡 / 导入身份卡.

- **Feishu / Lark as a standing capability, not just an inbound webhook.** A self-built app's credentials (App ID + App Secret) are configured once in Settings → 飞书 and stored in `data/users/<name>/config.json`; the control plane then owns everything else:
  - **Always-on watch.** The primary transport is the Feishu **long connection** (WebSocket through `@larksuiteoapi/node-sdk`): events arrive without a public URL, tunnel, callback address or polling quota. When the socket cannot be established — a proxy blocking `wss`, credentials not yet published — Heron falls back to polling the bot's chats (default 15s) and records why; Settings can pin `auto`, `ws`, or `poll`. Both transports share one inbox entry point, dedupe by message id, skip the bot's own messages, and keep a per-chat cursor in SQLite so polling resumes instead of replaying.
  - **Delivery.** A Monitor's output channel can be `feishu` with a target `chatId`, so results land in a real chat through the app's bot instead of a Slack-shaped webhook payload. Approval-before-send still applies.
  - **Tools** (gateway so they are audited and bundle-governed, available to workers and to chat): `feishu_list_chats`, `feishu_read_messages`, `feishu_send_message`, `feishu_doc` (read / blocks / append / create), `feishu_bitable` (tables / fields / search / create / update) and `feishu_sheet` (sheets / read / append / write). Doc and wiki links are accepted directly; bitable/sheet links carry their `table=`/`sheet=` parameters.
  - Endpoints: `GET /api/feishu/status`, `POST /api/feishu/config`, `POST /api/feishu/test`, `GET /api/feishu/chats`, `POST /api/feishu/poll`, `POST /api/feishu/send`.
  - **Configured in the web UI, not on a terminal.** Settings → 飞书 holds App ID / App Secret / default chat / transport, with 测试连接, 读取会话 and 立即拉取 buttons; the new-monitor dialog links straight to that block. Chat can also answer "飞书接好了吗" via `feishu_status` and save the non-secret half (App ID, default chat, transport) via `feishu_configure` — the App Secret is deliberately refused in chat so it never lands in the conversation log.
  - The tenant token is cached and refreshed once on an expired-token error; Feishu error codes are translated into actionable hints (missing scope, bot not in chat, rate limited). The app secret never reaches a worker process.

#### Changed

- **Settings is one card per concept, with no duplicated fields.** 我是谁 now holds only the Heron-level identity (称呼, 时区, the local account, and a read-only list of bound identities) plus the identity-card actions; the Feishu open_id, the claim button and the verification code moved into 飞书 / Lark → 我的飞书身份, where the app they belong to lives. The provider/key block and 我的资料 use the same card layout (title, description, label-column rows, actions on their own line), and PROFILE entries are listed as rows with inline 编辑/删除. `POST /api/owner` now takes an explicit `displayName`, so claiming a sender no longer overwrites the Heron-level name.

#### Fixed

- **A connected-but-silent Feishu socket never fell back.** The long connection can authenticate and stay up while Feishu delivers nothing (event subscription missing or configured for a callback URL). `auto` mode used to trust the socket forever, so messages sat unread even after the read scope was granted. A watchdog now reads the default chat every minute: two consecutive observations of "messages newer than anything we received" mean the socket is silent, so `auto` switches to polling and records why, while a pinned `ws` keeps the user's choice and surfaces the check to run (event subscription + publish).
- **A Feishu bot that could not read messages looked identical to a quiet group.** The connected long connection plus zero events was indistinguishable from "nobody is talking". `POST /api/feishu/diagnose` now probes the actual read path and Answers the real reason (`230027 need scope: im:message.group_msg`), the Settings block gained a 检查权限 button that shows it, and the 230027 error text names the two scopes to add (`im:message.group_msg` for every group message, `im:message.group_at_msg:readonly` for @-mentions) plus the reminder to publish a new version.
- **The bot's name was never shown.** `bot/v3/info` answers with `{code, msg, bot}` at the top level, not under `data`, so the client always fell back to "飞书机器人". It now reads the envelope and tolerates both shapes.
- **Platform webhook sources were invisible in the UI.** Creating a Feishu / Slack / Email / WeCom / DingTalk / Ruliu source returned a callback endpoint, but the webhook list only rendered `type === "webhook"`, so the URL and token could not be copied and the channel could not be connected. The list now covers every user-configurable push source, shows the platform label and (for platform sources) a hint about `PUBLIC_BASE_URL`/tunnels. `scripts/ui-smoke.mjs` now creates a Feishu source and fails if its callback URL is not visible.
- **Source polling bypassed the SSRF guard.** RSS / ICS / arXiv polling used a bare `fetch`, so a source URL could read loopback, LAN or cloud-metadata endpoints even though the docs promised the same guard as webhook delivery. Polling now goes through `safeFetchText()` (protocol, literal host, resolved address and every redirect hop are checked) and a regression test covers loopback/private/metadata/non-HTTP targets.
- **Encrypted Feishu payloads failed with a generic error.** A body containing only `encrypt` now returns `400 encrypted_payload_unsupported` with a hint to disable the Encrypt Key or send plaintext events, instead of "no recognizable items"; a normal envelope with an extra `encrypt` field is still processed.
- **A corrupt user database returned a raw SQLite error on login.** Opening the store now logs `user_db_open_failed` and returns a Chinese hint to restore `alwayson.db` from a backup; `/api/health` still reports the user under `degraded`/`failed`.
- **Profile snapshots could not be restored from the app.** The backend kept 20 `PROFILE-*.md` revisions but no route exposed them. Added `GET /api/memory/revisions` and `POST /api/memory/revisions/:name/restore` (400 invalid name, 404 missing, path traversal rejected); a restore creates its own undo point. The memory panel now shows a "历史版本" list with restore buttons.
- **The hourly cost metric ignored chat.** `systemStatus().runs.costLastHourUsd` (used by `/api/system` and `alwayson_cost_last_hour_usd`) summed only `runs`; it now adds chat usage for the same hour, while `runs.lastHour` still counts runs only.
- **Tiny cost caps silently disabled the cap.** `POST /api/controls` rounded `dailyCostCapUsd` down to cents, so `0.0001` became `0` — which means "no ceiling". Positive values now round up to the next cent; `0` still disables the cap.
- **Chat spend was invisible to the daily cost cap.** Chat usage was stored only in `chat_messages.usage_json`, while the cap summed `runs`, so a long chat could exceed the ceiling without stopping background tasks. The cap (and the today-cost view) now adds chat usage via `json_extract`; the per-hour metric still reports runs only.
- **A deleted database was silently replaced by an empty one.** If `alwayson.db` disappeared but `config.json`/`memory/` remained, boot created a fresh empty DB and login succeeded with zero history. The user directory is now refused at mount time with a "restore from backup" error, `/api/health` reports it via `degraded`/`users.failed`, and no empty DB is created.
- **A corrupt user database looked healthy.** `/api/health` stayed `ok:true` with no signal while the affected user could not log in. The health payload now includes `degraded` plus `users: { loaded, failed }` so monitoring can see which directories failed to open at boot. Login/fail-fast behaviour for the broken user is unchanged.
- **The "can't reach the local service" screen had no way forward.** When `/api/bootstrap` failed the UI showed only the raw error (`boom`, `Failed to fetch`) with no retry action. It now shows Chinese guidance plus a focusable 重试 button that re-runs the bootstrap load, and no longer renders the raw error text.
- **The daily cap notice repeated after a restart.** The once-per-day guard lived only in process memory, so restarting the app re-sent "已达到每日花费上限". The notified local day is now stored in SQLite meta (`cost_cap_notice_day`), so a restart stays quiet and a new local day still notifies once.
- **Search treated `%` and `_` as wildcards.** The global search box and the events list query interpolated the query into `LIKE '%…%'`, so searching `%` returned every task/event/message. Both paths now escape `! % _` and use `ESCAPE '!'`; literal `%`/`_` searches work and normal substring search is unchanged.
- **Weekly schedules showed the wrong weekday.** The Ops schedule list rendered `周${(weekday ?? 1) + 1}`, so Friday appeared as "周6" and Sunday as "周1", and there was no way to pick a weekday at all. The form now has a 周一..周日 picker for weekly schedules and the list uses the real labels.
- **The weekly report's trend sentence called last week "this week".** `buildTrend` always said `本周完成…/比上周…` even though `buildWeeklyReport` reports the previous week by default, so the summary contradicted its own date range. The sentence now uses neutral `该周/前一周` wording (valid for both the default last-week report and `weeks=0`).
- **Importing a monitor bundle silently changed its notification channel.** Export kept `output.webhookUrl`, but import wrote only `channel`/`notify`, so the URL was dropped and the output fell back to `local`. Import now keeps a valid `http(s)` webhook URL and rejects a webhook output without one; it also validates `tools` against `GATEWAY_TOOLS` instead of accepting arbitrary names.
- **Malformed webhook payloads were reported as a 500.** `express.json()` tags bad JSON as 400 and the 1 MB limit as 413, but the shared error handler always answered 500, so senders treated a client-side format error as a server outage (and might retry). The handler now preserves the 4xx status with a stable message and a `payload_too_large` code; all other errors still return 500.

## 0.6.1 — 2026-11-29

### Changed

- **Full tool permissions by default.** A task created without an explicit tool list (every new Monitor, every one-off task, every scheduled task) now receives the whole gateway tool set instead of the three read-only network tools. The old default made half the product look broken: a Monitor could not read local files, search arXiv, remember something or notify the user unless the tools were hand-picked. Narrowing the bundle per Monitor still works and is still enforced (out-of-bundle calls are refused and audited).
- The Monitor editor starts with every tool checked, so what the UI shows is what the worker gets.

### Fixed

- **Source polling goes through the SSRF guard.** RSS and ICS sources used a bare `fetch`, so a source URL could read loopback, LAN or cloud-metadata endpoints and feed the response into the inbox and the model context. Polling now uses the same guarded fetch as `web_fetch` and webhook delivery (protocol allowlist, resolved-IP checks, per-hop redirect validation).
- **Platform webhook sources show their callback URL.** The source list filtered on `type === "webhook"`, so Feishu / Slack / WeCom / DingTalk / Ruliu / Email sources were created but their endpoint was never displayed. The smoke run now asserts a Feishu endpoint is visible after creation.

### Verified

261 tests, typecheck, build and the UI smoke run are green.

## 0.6.0 — 2026-11-28

The release where Heron can be told *when* to work, not only *what* to watch.

### Added

- **One-off tasks.** `POST /api/tasks` and the chat tool `create_task` queue a job with the user's own instruction — no Monitor, no source. The worker receives the instruction as the authoritative request (not as scraped content), can use the same tools, and the result lands in the results list.
- **Schedules.** `POST /api/schedules` and `schedule_task` run an instruction at a local `HH:MM` on `once` / `daily` / `weekdays` / `weekly`; a fired schedule becomes an ordinary manual task, so it inherits the worker budget and audit trail. `list_schedules`, `cancel_schedule`, and `GET/PATCH/DELETE /api/schedules` manage them.
- **Automation controls.** Global pause (`paused`), quiet hours (`quietStart`/`quietEnd`, wrapping midnight) and a daily cost ceiling (`dailyCostCapUsd`) with a one-time warning per day. Pause stops dispatch without deleting work; quiet hours hold delivery, not work.
- **Ops panel**: pause toggle, quiet-hours window, daily ceiling, and a schedule list with add / pause / delete.
- `schedules` now appear in `/api/bootstrap` state; the schema moves to version 11 (`tasks.instruction`, `schedules` table).

### Changed

- `Task` can carry its own `instruction`; the worker prompt distinguishes "filter this item against a Monitor" from "do what the user asked".
- The manual source type is push-only, so it never schedules polls.

### Verified

258 tests (new: scheduling maths, schedule → task → demo worker, pause, cost ceiling, manual-task prompt framing), typecheck, build, and the UI smoke run on both an empty and a populated instance.

## 0.5.0 — 2026-11-28

The release that makes the project publishable.

### Added

- **Product name: Heron.** The UI, prompts, package name and documentation now use it. Internal identifiers (`alwayson.db`, the `alwayson_*` metrics prefix, the `alwayson:` localStorage key) keep the working name so existing data does not need a migration; that cleanup is tracked for 1.0.
- **Bilingual documentation.** `README.md` (English) and `README.zh.md` (Chinese) with identical structure: introduction, quick start, architecture (control plane / task plane / five primitives / domain model / tools), security model, configuration, data layout, testing, status and roadmap.
- **`CHANGELOG.md`** with per-release entries, and updated Chinese release notes.
- **CI** (`.github/workflows/ci.yml`): install, typecheck, test and build on Ubuntu and Windows.
- **Community files**: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue and pull-request templates.
- `.nvmrc`, `.editorconfig`.

### Changed

- Pi dependencies are pinned to exact versions (`1.6.0`) instead of `^1.6.0`. As an application, reproducibility beats automatic minor upgrades; upgrade deliberately and let the faux-provider tests validate the contract.
- `package.json`: real description, `license`, `keywords`.
- `ui-smoke` resolves Chrome/Edge via `CHROME_PATH` and platform default paths instead of Windows-only hardcoding.

### Removed

- The 610 MB `vendor/pi` reference checkout is no longer tracked (4,765 of 4,978 files). It was never referenced by the build; the dependency is the npm package. The directory stays on disk, ignored.
- 58 unreferenced screenshots, the generated `docs/autotest-report.md` and a DSH-specific helper script (`scripts/audit/asar.mjs`) were deleted before the first public archive. The screenshots still referenced by the release notes are kept.

## 0.4.0 — 2026-11-28

### Added

- **New home screen**: centered composer, workspace/model/running-state chips, starter prompts and the three most recent results, so opening the app answers "what happened while I was away". Falls back to the familiar bottom composer once a conversation has content.
- **Tool surface**: `arxiv_search`, `web_search` (Tavily or Brave, with automatic provider fallback), `read_file`, `list_files`, `remember`, `notify_user` — all behind the tool gateway, so they inherit the capability bundle, audit row and budget guard. Chat gained `read_file`, `list_files`, `arxiv_search`, `web_search` and shares the gateway for page fetches.
- **Chat memory**: the system prompt now carries the rendered profile, the last 12 turns, the local time and an explicit precedence rule (boundaries > output preferences > monitor intent). The chat agent is rebuilt each turn, so a restart no longer erases context.
- **Profile revisions**: every profile write keeps a timestamped snapshot (last 20 kept) and can be restored.
- **Resilience tests**: lease ownership, queue starvation, outbox crash-mid-send, concurrent drains, SSRF, file sandbox.

### Changed

- Corrections supersede the fact they negate ("不要每周五发日报" now replaces "每周五发日报" instead of being dropped as a duplicate).
- Profile prompt rendering is per-dimension with newest-first eviction, so boundaries survive a long interests list.
- `reconcileTasks` renews the lease of a task this process still owns instead of requeueing it; the dispatch slot can no longer leak on a database error.
- Cancelling a task kills its worker.
- Outbox claims rows atomically and reclaims interrupted sends; delivered messages can no longer be lost in `sending`.
- Queue eligibility is filtered in SQL, so one monitor's backlog cannot starve another.
- Webhook delivery and source polling are SSRF-guarded; numeric query parameters can no longer produce 500s; export and config downloads authenticate properly.
- Design tokens: `--radius` defined, global `:focus-visible`, AA contrast for tertiary text and primary buttons, responsive header fixes.

### Fixed

- 全部结果 / 收件箱 / 今日摘要 were unreachable from the UI despite existing as views.
- "New chat" created an empty session on every click; empty sessions no longer appear.

## 0.3.0 — 2026-11-28

### Added

- **Local multi-user**: login is registration. A username becomes the data directory (`data/users/<name>/`) with its own database, memory, traces and backups; users are isolated and rehydrated on restart.
- Per-user API identity via `x-user`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`.
- Structured logs, request ids, `/api/metrics`, `/api/ready`, graceful SIGINT/SIGTERM.

## 0.2.0 — 2026-11-28

### Added

- Continuous analysis: analyze whenever something new arrives, at most `topK` per batch, with a daily cap.
- Results grouped by batch into sessions.
- Five-dimension profile (`PROFILE.md`) injected into every run.
- Per-run traces (`data/traces/<runId>.json`) and per-turn usage/cost in chat.
- Tool gateway in the control plane: workers request tools over IPC, credentials stay in the parent.

## 0.1.0 — 2026-11-25

### Added

- First runnable prototype: a web UI over a JSON state file, driven by in-process `setInterval`.

### Known limitations

- State lived in one JSON file, timers were not durable, a crash left `running` tasks stuck, there was no memory layer and no budget.

