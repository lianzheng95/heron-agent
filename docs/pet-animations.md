# 桌宠动画系统（Pet Animations v2 · 50 场景）

> Heron 桌宠的动画系统：**50 个 Seedance 透明视频场景（24fps）= 50 个动画**，按真实智能体状态、用户交互、闲时生活、节日/天气自动切换；人物 ID 全程一致，桌面悬浮透明。
>
> 状态：**50 个场景全部为透明视频**。第一代 10 个逐帧场景已于 2026-12-12 用同一管线重制为视频（复用原有首帧，未再消耗 Seedream 首帧费用）；逐帧资产仍保留在 `scenes/<id>/` 供回退与历史对照，但 `manifest.json` 不再引用。生成资产约 450 MB，按体积不入库（见 `.gitignore`），克隆后在本仓库执行第 3 节命令即可本地生成；`manifest.json` 缺失或场景视频缺失时，桌宠自动回退到静态立绘。验收画廊 `/?mode=pet-gallery`、场景预览 chips 与截图见文末。

---

## 1. 50 个场景

完整清单、逐场景剧本、触发条件与提示词见 [pet-animation-catalog.md](pet-animation-catalog.md)（机器可读版 `assets/pet/animations/catalog.json`）；生产记录与成本见 [pet-animation-batch-notes.md](pet-animation-batch-notes.md)。

| 分类 | 数量 | 内容 |
|---|---|---|
| 智能体运作 | 19 | 待机/思考/回复/工作/订票 + 搜索/写文档/编码/读邮件/巡检/等定时/完成庆祝/失败/等待确认/重连/记忆整理/进化/多任务/夜间守夜 |
| 用户交互 | 12 | 开场/悬停/点击/拖拽 + 双击/右键/听打字/目送/欢迎回来/被夸/被批评/久坐提醒 |
| 闲时生活 | 13 | 休息打盹/起床/喝茶/看窗外/追羽毛/梳理羽毛/听歌/看书/写日记/折纸飞机/浇花/整理/晒太阳 |
| 情绪·节日·天气 | 6 | 看雨/数星星/生日/圣诞/热/冷 |

**时长**：全部 24fps 透明视频。最常用的 10 个场景为 1.75-5s（待机 4s、开场 4s、悬停 3.5s、点击 3.4s、拖拽 1.75s、思考 5s、回复 2s、工作 2s、订票 3s、休息 5s）；其余 40 个沿用 2s / 3s / 4s 的短片段（Seedance i2v 最短 4s，生成后按目录时长裁剪）。

---

## 2. 动画资产

### 视频动画（50 个）
- 资产：`assets/pet/animations/videos/<id>/<id>.webm`（**VP9 + alpha 透明视频**，448×512，24fps，约 0.3-1MB/条）+ `poster.png`；
- 播放：`web/src/PetAnimation.tsx` 的视频分支（`<video autoplay muted playsInline loop>`，poster 桥接解码、透明背景、脚底对齐、一次性 `onEnded` 回落、加载失败回退静态立绘）；
- 画廊用 IntersectionObserver 只播放可见卡片，避免 50 个视频同时解码；
- 取景：`process-videos.py` 对整条片段使用**同一变换**（按中位身高缩放 + 统一地面线），跳跃/被拎起等垂直位移被保留；开场（坐→站）改为逐帧地面吸附 + 滚动中值，避免换姿势时悬空或抖动。

### 第一代逐帧资产（历史，仍保留）
- 资产：`assets/pet/animations/scenes/<id>/frames/*.png`（448×512 透明帧）+ 动画 WebP + poster；
- 这 10 个场景（待机/开场/悬停/点击/拖拽/思考/回复/工作/订票/休息）原为 6 张关键帧、每张停留 0.85-1.1s、仅 90ms 叠化，观感接近幻灯片；2026-12-12 已全部视频化；
- 逐帧播放器（rAF 按 `frame.ms`、交叉淡化、reduced-motion 降级）仍保留，用于旧 manifest 兼容与视频加载失败时的回退。

## 3. 生成管线（从剧本到透明视频）

```text
catalog.json（50 场景剧本/时长/提示词）
  │
  ├─ gen-keyframes.mjs      Seedream 5.0 Pro：4 张既有立绘多参考 + 绿幕 → 首帧
  ├─ compose_plates.py      首帧 → 768×1024 纯绿背景板（--source existing 可直接复用逐帧 f00）
  ├─ gen-video-batch.mjs    Seedance 2.5 flash i2v，480p 4s，24fps（--yes 门禁 + 预算上限）
  ├─ process-videos.py      色键透明化 → 裁剪 1-5s → 循环窗口选优 → 静态取景 → VP9 alpha WebM + poster
  ├─ build-manifest.py      video-ready 场景 → manifest.json v2
  ├─ overview_sheet.py      50 场景总览图
  └─ showcase_video.py      50 动画带标签展示 MP4
```

命令（详见 `scripts/pet-anim/README.md`）：

```bash
node scripts/pet-anim/gen-keyframes.mjs --dry-run
python scripts/pet-anim/compose_plates.py
node scripts/pet-anim/gen-video-batch.mjs --dry-run --limit 3
python scripts/pet-anim/process-videos.py --all
python scripts/pet-anim/build-manifest.py
python scripts/pet-anim/overview_sheet.py
python scripts/pet-anim/showcase_video.py
```

**把第一代逐帧场景升级为视频**（2026-12-12 已执行，可复用）：

```bash
python scripts/pet-anim/compose_plates.py --source existing \
  --only idle,greeting,hover,click,drag,thinking,replying,working,booking,rest
node scripts/pet-anim/gen-video-batch.mjs --only idle,greeting,hover,click,drag,thinking,replying,working,booking,rest \
  --yes --concurrency 2 --max-clips 10 --max-cost-cny 30
python scripts/pet-anim/process-videos.py --only idle,greeting,hover,click,drag,thinking,replying,working,booking,rest
python scripts/pet-anim/build-manifest.py
```

**关键工程结论与成本：**

- Seedance 2.5 flash **i2v 最短 4s**（2s/3s 会被拒绝），因此统一按 4s 生成再裁剪，用户看到的仍是 1-5s 短片；i2v 不支持 `camera_fixed` 参数。
- 实测单条 4s 480p = 39,820 tokens ≈ **¥1.83**；首批 40 条约 ¥73。Seedream 首帧约 ¥0.9/张，40 张约 ¥36；首轮总成本约 **¥110-120**（以方舟账单为准）。
- 第一代 10 个场景的视频化复用原有透明首帧（`--source existing`），只付视频费用：8 条 4s ×¥1.83 + 2 条 5s ×¥2.28 = **¥19.22**；开场首版起身有单帧硬切，重生成 1 条（+¥1.83），合计约 **¥21.05**。
- 视频里不生成热气/雨滴/星星等半透明特效（色键会绿边），这类氛围由前端叠加；循环片段自动挑选首尾轮廓最相似的窗口。
- Seedream 首帧用「4 姿态多参考 + 纯绿背景」比透明模式单参考人物 ID 更稳；个别道具（水杯/提灯）由 i2v 在视频中补出。
- 取景统一后，50 个场景切换时角色身高一致；跳跃/被拎起场景保留真实离地高度（此前逐帧归一化会把跳跃钉在地面）。

---

## 4. 状态机与触发

### 服务端（`server/routes/pet.ts`）
按优先级从运行中任务/最近活动/outbox/时间推导 action：

- 运行任务：订票 → 编码 / 写文档 / 搜索 / 读消息 / 巡检 / 等定时 / 记忆 / 进化（关键词表）→ 多任务并行（≥2）→ 工作；
- 排队任务 → 等定时；有 outbox 待审批 → 等待确认；15 分钟内失败任务 → 任务失败；完成 → 庆祝；
- 夜间有监控 → 夜间守夜；其余按原有问候/关怀/睡眠/待机逻辑；
- 对话中：`Runtime.petChatMoment` 驱动思考/回复动画（SSE 实时）。
- 服务端 `/api/pet/state` 返回 25 个 action 的 `defaultSprites` 回退图。

### 客户端（`web/src/PetApp.tsx`）
优先级：拖拽 → 一次性交互 → 对话思考/回复 → 手动预览 chip → 输入监听 → 悬停 → 开场 greeting → 闲时轮播 → 服务端 action 回退。

- 交互：双击/右键/输入框 focus/blur 回来/离开/表扬词/批评词/连续活跃 90 分钟；
- **闲时轮播**：idle 且无交互时每 60-120s 从 leisure 分类里挑时段合适的场景播放（早晨起床、下午喝茶、傍晚看窗外、夜间写日记/数星星），播完回 idle，不重复最近两个；
- 抽屉场景 chips：自动 + 全部 50 场景（可滚动），一次性场景带「重播」；`localStorage` 记住预览选择。
- 主聊天窗口的表扬/批评词通过 BroadcastChannel + localStorage 跨窗口送达桌宠窗口。

---

## 5. 验收入口

| 方式 | 说明 |
|---|---|
| 桌宠本体 | `npm run desktop` → 顶栏「🐾 桌宠」呼出；抽屉「场景」chips 可预览全部 50 个 |
| 验收画廊 | `http://127.0.0.1:8787/?mode=pet-gallery`（`npm run desktop` 启动后端后）→ 分类分组、进度「已就绪 50 / 目标 50 · 视频 50 · 逐帧 0」、循环/单次角标、重播 |
| 静态总览 | [screenshots/pet-anim/all-50-scenes.png](../screenshots/pet-anim/all-50-scenes.png) |
| 画廊截图 | [final-gallery-top.png](../screenshots/pet-anim/final-gallery-top.png) / [final-gallery-full.png](../screenshots/pet-anim/final-gallery-full.png) / `final-gallery-section-0..3.png` |
| 展示视频 | [50-scenes-showcase.mp4](../screenshots/pet-anim/50-scenes-showcase.mp4)（50 个动画带场景标签，约 80s） |
| Electron 实测 | [final-electron-video-search.png](../screenshots/pet-anim/final-electron-video-search.png)、`final-electron-video-coffee.png`、`final-electron-frame-booking.png`、`final-electron-verification.json` |
| 自动化证据 | `screenshots/pet-anim/final-verification.json`（50 卡/分组/视频播放/0 错误） |
| 脚本复跑 | `node scripts/pet-anim/verify-ui.mjs`、`.tmp-qa/final-gallery-check.mjs`、`.tmp-qa/electron-final-check.mjs` |

> 说明：第一代 10 个逐帧场景（见 CHANGELOG 0.33.0）已于 2026-12-12 用 Seedance 2.5 flash 重制为透明视频并实测透明播放；当前 `manifest.json` 为 50 个视频场景、0 个逐帧场景。
