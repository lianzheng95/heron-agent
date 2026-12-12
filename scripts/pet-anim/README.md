# 桌宠动画生成管线（Pet Animation Pipeline v2）

本目录是 Heron 桌宠 **50 个场景动画**（全部为 Seedance 透明视频；其中 10 个第一代逐帧场景于 2026-12-12 复用原首帧升级为视频）的生成、后处理与验收脚本。
产物位于 `assets/pet/animations/`，运行时由 `web/src/PetAnimation.tsx` 读取 `manifest.json` 播放。
总览与验收见 [docs/pet-animations.md](../../docs/pet-animations.md)，场景剧本见
[docs/pet-animation-catalog.md](../../docs/pet-animation-catalog.md)，批次/成本见
[docs/pet-animation-batch-notes.md](../../docs/pet-animation-batch-notes.md)。

## 目录

| 文件 | 作用 |
|------|------|
| `ark.mjs` | 极简 Ark 客户端（读 `.env`、images/generations、contents/generations/tasks） |
| **视频管线（v2）** | |
| `gen-keyframes.mjs` | Seedream 5.0 Pro：4 张既有立绘多参考 + 绿幕 → 40 张首帧（`--dry-run` / `--yes` 门禁） |
| `compose_plates.py` | 首帧 → 768×1024 纯绿背景板（Seedance i2v 首帧） |
| `gen-video-batch.mjs` | Seedance 2.5 flash i2v 批量生成（480p/4s/24fps；`--yes` 门禁 + 预算上限） |
| `process-videos.py` | 色键透明化 → 裁剪 1-5s → 循环窗口选优 → 整片段静态取景 → VP9-alpha WebM + poster + clip-meta |
| `build-manifest.py` | 帧场景 + video-ready 场景 → `manifest.json` v2（含分类） |
| `overview_sheet.py` | 50 场景总览图 `screenshots/pet-anim/all-50-scenes.png` |
| `showcase_video.py` | 50 动画带场景标签的展示 MP4 |
| `video_qc_metrics.py` / `video_contact_sheet.py` / `spot_frames.py` | 视频质检：透明度/循环/抽样帧 |
| **逐帧管线（v1，保留）** | |
| `gen-scenes.mjs` / `assemble.py` / `montage.py` | Seedream 精灵表 → 6 帧透明动画 → manifest |
| `render_catalog.py` | 由 `catalog.json` 渲染 50 场景清单/剧本 Markdown |
| `keyframe_sheet.py` | 40 张首帧定妆图审阅大图 |
| **验收** | |
| `verify-ui.mjs` | 无头 Chrome 验收（需先启动服务） |
| `verify-electron.mjs` / `verify-electron-chat.mjs` | 真实 Electron 桌面端/对话验收 |
| `gen-seedance.mjs` / `video_to_frames.py` | 第一代单条视频升级脚本（历史保留） |

## 常用命令

```bash
# 1) 首帧（Seedream）：先免费预览提示词，确认后加 --yes 生成
node scripts/pet-anim/gen-keyframes.mjs --dry-run
node scripts/pet-anim/gen-keyframes.mjs --only search,coffee --yes --concurrency 2

# 2) 绿幕板
python scripts/pet-anim/compose_plates.py

# 3) 视频（Seedance i2v）：先 dry-run 看批次，确认后 --yes
node scripts/pet-anim/gen-video-batch.mjs --dry-run --category leisure --limit 3
node scripts/pet-anim/gen-video-batch.mjs --category leisure --limit 10 --yes --max-cost-cny 25

# 4) 后处理：透明裁剪 + VP9-alpha WebM
python scripts/pet-anim/process-videos.py --all

# 5) 清单 + 总览图 + 展示视频
python scripts/pet-anim/build-manifest.py
python scripts/pet-anim/overview_sheet.py
python scripts/pet-anim/showcase_video.py

# 6) 验收
node dist/server/index.js          # 起服务
node scripts/pet-anim/verify-ui.mjs
node scripts/pet-anim/verify-electron.mjs
```

## 重要约束与经验

- **Seedance 2.5 flash i2v 最短 4s**（2s/3s 会被 API 拒绝），统一按 4s 生成再裁剪到用户要求的 1-2s；
  4s 480p 实测 39,820 tokens ≈ ¥1.83。i2v 不支持 `camera_fixed` 参数。
- 视频模型不接受 alpha：首帧必须是纯绿背景板；生成后色键回透明并 despill。
- 视频里不要让模型生成热气/雨滴/星星/音符等**半透明特效**（色键会绿边），这类氛围由前端叠加。
- 循环场景由 `process-videos.py` 自动挑「首尾轮廓最相似」的窗口，减少循环接缝。
- **取景必须对整条片段用同一个变换**（按中位身高缩放 + 统一地面线）：逐帧按 bbox 归一化会把跳跃/被拎起钉在地面，
  还会让角色大小随动作「抽动」；只有坐下→站起这类需要脚不离地的场景（`PER_FRAME_GROUND`）才逐帧贴地。
- 一次性场景的 `seconds` 要按动作真实落点定（如点击 3.4s 收在落地害羞笑、开场 4s 收在站立欢呼），
  否则会在半空/半蹲时硬切回 idle。`clipStartMs` 可跳过生成片段开头的起跳，用于「拖拽」这类空中循环。
- 首帧用「4 姿态多参考 + 纯绿背景」比透明模式单参考人物 ID 更稳；个别道具（水杯/提灯）会被 i2v 自动补出。
- 生成脚本都有 `--yes` 审批门禁与 `--max-cost-cny` 预算上限；`--dry-run` 永不调用 API。
- `assets/pet/animations/raw/`、`keyframes/`、`sheets/`、`videos/**/contact.jpg` 等生成源不进入安装包
  （见 `electron-builder.yml`）；运行时只需要 `manifest.json` + `scenes/<id>/` + `videos/<id>/` + `reference/`。
