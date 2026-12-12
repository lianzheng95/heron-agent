"""Render docs/pet-animation-catalog.md from assets/pet/animations/catalog.json.

Usage: python scripts/pet-anim/render_catalog.py
"""
from __future__ import annotations

import json
import os
from datetime import datetime

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CATALOG = os.path.join(ROOT, "assets", "pet", "animations", "catalog.json")
OUT = os.path.join(ROOT, "docs", "pet-animation-catalog.md")

CAT_ORDER = ["agent", "interaction", "leisure", "emotion"]
KIND_LABEL = {"loop": "循环", "once": "一次性"}


def money(v: float) -> str:
    return f"¥{v:,.0f}"


def main() -> None:
    data = json.load(open(CATALOG, encoding="utf-8"))
    scenes = data["scenes"]
    cats = data["categories"]
    done = [s for s in scenes if s["status"] == "done"]
    planned = [s for s in scenes if s["status"] != "done"]

    # rough cost model: measured 480p 16:9 5s = 48,437 tokens x 46 CNY/M tokens = 2.21 CNY
    # tokens scale linearly with duration and pixels; portrait 448x512 at "480p" is a bit
    # smaller than 16:9 854x480, so 0.35-0.50 CNY/s is a safe range.
    video_seconds = sum(int(s["videoParams"]["seconds"]) for s in planned)
    video_low, video_high = video_seconds * 0.35, video_seconds * 0.50
    keyframe_low, keyframe_high = len(planned) * 0.6, len(planned) * 1.2
    retry = (video_low + video_high) / 2 * 0.15
    total_low = video_low + keyframe_low + retry
    total_high = video_high + keyframe_high + retry

    today = datetime.now().strftime("%Y-%m-%d %H:%M")
    lines: list[str] = []
    add = lines.append
    ready = [s for s in scenes if s["status"] == "video-ready"]

    add("# 桌宠动画 50 场景清单与剧本（已生成并接入）")
    add("")
    add("> 目标：为 Heron 白鹭桌宠设计 **50 个场景动画** = 已交付 10 个逐帧 + 已生成 40 个 Seedance 视频；")
    add("> 完整流程「剧本 → 首帧图 → 图生视频 → 色键透明化 → 接入/验收」已经执行完毕。")
    add(">")
    add(f"> 生成时间：{today} · 角色参考：`{data['character']['reference']}` · "
        f"总场景 {len(scenes)}（逐帧 {len(done)} / 视频 {len(ready)}）")
    add("")
    add("---")
    add("")
    add("## 0. 生成结果速览")
    add("")
    add("| 产物 | 位置 |")
    add("|------|------|")
    add("| 50 场景总览图 | `screenshots/pet-anim/all-50-scenes.png` |")
    add("| 验收画廊截图 | `screenshots/pet-anim/final-gallery-top.png` / `final-gallery-full.png` / `final-gallery-section-0..3.png` |")
    add("| 50 动画展示视频（带标签） | `screenshots/pet-anim/50-scenes-showcase.mp4` |")
    add("| 透明视频资产 | `assets/pet/animations/videos/<id>/<id>.webm` + `poster.png` |")
    add("| 运行时清单 | `assets/pet/animations/manifest.json`（50 场景，10 逐帧 + 40 视频） |")
    add("| 生产/成本记录 | `docs/pet-animation-batch-notes.md` |")
    add("")
    add("**验收方式**：`npm run desktop` 呼出桌宠 → 抽屉「场景」chips 可预览 50 个；或浏览器打开")
    add("`http://127.0.0.1:8787/?mode=pet-gallery` 查看分类画廊（进度「已就绪 50 / 目标 50」）。")
    add("")
    add("---")
    add("")
    add("## 0.1 为什么先出首帧图（image-first）")
    add("")
    add("**不是 API 的硬性要求，但强烈建议先出首帧图**，原因：")
    add("")
    add("1. **锁人物 ID**：Seedance 文生视频每条都是独立采样，40 条纯文生会出现脸型/发型/服装漂移；")
    add("   用 Seedream 生成每个场景的「首帧定妆图」，再图生视频（i2v），角色会跟着首帧走。")
    add("2. **先审后付费**：首帧图约 ¥0.9/张，视频约 ¥1.83/条（480p·4s）。先批量出 40 张首帧图，")
    add("   不满意只改图，避免视频返工（视频返工成本是图的 2 倍）。")
    add("3. **首帧还决定构图**：角色大小、朝向、道具位置、留白都由图确定，视频只负责动作，稳定性最高。")
    add("4. **管线已跑通**：Seedream 绿幕多参考首帧 → Seedance i2v → 色键回透明 → VP9 alpha WebM，")
    add("   与现有 10 个逐帧场景共用同一播放器与画廊。")
    add("")
    add("> 结论：本项目采用 **剧本 → 首帧图（40 张）→ 视频（40 条，4s 生成后裁剪到 1-4s）→ 抠像接入**。")
    add("")
    add("---")
    add("")

    # --------------------------------------------------------------- workflow
    add("## 1. 生产流程（已执行）")
    add("")
    add("```text")
    add("阶段 1  剧本：50 个场景与逐场景分镜（catalog.json）")
    add("阶段 2  首帧：Seedream 5.0 Pro，多参考 + 绿幕，40 张定妆图")
    add("阶段 3  视频：Seedance 2.5 flash i2v，480p/4s/24fps（模型 i2v 最短 4s）")
    add("阶段 4  后处理：色键透明化 → 裁剪到 1-4s → 循环窗口选优 → VP9 alpha WebM")
    add("阶段 5  接入：manifest v2（10 逐帧 + 40 视频）→ 播放器/状态机/画廊/闲时轮播")
    add("```")
    add("")
    add("**质检标准**：人物 ID 一致 / 动作连贯不穿模 / 首尾能接循环或接 idle / 道具清楚；")
    add("只重跑不合格项，合格素材不返工。实测结果与经验见 `docs/pet-animation-batch-notes.md`。")
    add("")
    add("---")
    add("")

    # ------------------------------------------------------------------ stats
    add("## 2. 场景总览（50 个）")
    add("")
    add("| 分类 | 数量 | 说明 |")
    add("|------|------|------|")
    for c in CAT_ORDER:
        n = len([s for s in scenes if s["category"] == c])
        add(f"| {cats[c]['cn']} | {n} | {category_hint(c)} |")
    add(f"| **合计** | **{len(scenes)}** | 逐帧 {len(done)} + 视频 {len(ready)} |")
    add("")

    # ------------------------------------------------------------- overview
    for c in CAT_ORDER:
        group = [s for s in scenes if s["category"] == c]
        add(f"### {cats[c]['cn']}（{len(group)} 个）")
        add("")
        add("| No | 场景 | 类型/时长 | 触发 | 一句话剧本 |")
        add("|----|------|-----------|------|------------|")
        for s in group:
            mark = "✅ " if s["status"] == "done" else ("🎬 " if s["status"] == "video-ready" else "")
            add(
                f"| {s['no']} | {mark}{s['name']} | {KIND_LABEL.get(s['kind'], s['kind'])} / "
                f"{s['seconds']}s | {s['trigger']} | {s['oneLine']} |"
            )
        add("")

    # --------------------------------------------------------------- details
    add("---")
    add("")
    add("## 3. 逐场景剧本（分镜 / 首帧 / 运镜提示）")
    add("")
    add("> 每条的 `视频提示词` 都可以直接投喂 Seedance i2v；`首帧` 用于 Seedream 生成定妆图。")
    add("")
    for c in CAT_ORDER:
        add(f"### {cats[c]['cn']}")
        add("")
        for s in [x for x in scenes if x["category"] == c]:
            done_tag = (
                "（已交付逐帧版）"
                if s["status"] == "done"
                else ("（已生成透明视频）" if s["status"] == "video-ready" else "")
            )
            add(f"#### {s['no']}. {s['name']} · `{s['id']}`{done_tag}")
            add("")
            add(f"- **类型/时长**：{KIND_LABEL.get(s['kind'], s['kind'])} · 约 {s['seconds']}s")
            add(f"- **触发时机**：{s['trigger']}")
            add(f"- **一句话**：{s['oneLine']}")
            if s.get("props"):
                add(f"- **道具**：{'、'.join(s['props'])}")
            if s.get("fx"):
                add(f"- **前端特效**：{'、'.join(s['fx'])}")
            add("")
            add("分镜节拍：")
            add("")
            for b in s["beats"]:
                add(f"- {b}")
            add("")
            add(f"- **首帧画面**：{s['firstFrame']}")
            if s.get("promptExtra"):
                add(f"- **额外约束**：{s['promptExtra']}")
            add("")
            add("<details><summary>Seedance 视频提示词</summary>")
            add("")
            add("```text")
            add(s.get("videoPrompt", ""))
            add("```")
            add("")
            add("</details>")
            add("")
            add(f"- **接入映射**：{s.get('integration', '')}")
            add("")
        add("")

    # ------------------------------------------------------------------ cost
    add("---")
    add("")
    add("## 4. 实际成本（已发生）")
    add("")
    add("| 项目 | 单价/用量 | 数量 | 花费（估算） |")
    add("|------|-----------|------|--------------|")
    add("| Seedream 5.0 Pro 首帧（2K 绿幕） | 约 ¥0.9/张 | 40+ 张 | 约 ¥36 |")
    add("| Seedance 2.5 flash i2v（480p·4s） | 39,820 tokens ≈ ¥1.83/条 | 40 | 约 ¥73 |")
    add("| 早期测试/误触（5s 480p） | ≈ ¥2.21 | 1-2 条 | 约 ¥2-4 |")
    add("| **合计** | | | **约 ¥110-120** |")
    add("")
    add("> 实际以火山方舟控制台账单为准。视频统一按 4s 生成（i2v 最短 4s），再裁剪为 1-2s（复杂场景 3-4s）。")
    add("> 如果后续要做 50 个全部视频化（现有 10 个逐帧升级），约再加 ¥18-25。")
    add("")
    add("---")
    add("")

    # -------------------------------------------------------------- questions
    add("## 5. 验收与后续可调整")
    add("")
    add("1. **看全部效果**：打开 `/?mode=pet-gallery`，或看 `screenshots/pet-anim/all-50-scenes.png` 与")
    add("   `screenshots/pet-anim/50-scenes-showcase.mp4`（50 个动画带场景标签）。")
    add("2. **桌宠里试用**：`npm run desktop` → 抽屉「场景」chips 逐个预览；真实触发可建带关键词的任务")
    add("   （如「搜索资料」「写周报」「订机票」）看对应动画。")
    add("3. **想调整的方向**：如果某些场景动作太快/太慢、道具不清楚、想要更呆萌/更优雅等，按序号告诉我，")
    add("   我只重做对应的那几条（不整批返工），并把偏好写进风格校准记录。")
    add("4. **下一步可选**：把现有 10 个逐帧场景也视频化（约 ¥18-25）、或新增更多场景/节日彩蛋。")
    add("")
    add("---")
    add("")
    add("## 6. 与现有系统的关系")
    add("")
    add("- 现有 10 个场景（逐帧版）保持原样并继续工作；40 个新场景以透明视频接入同一 manifest 与播放器；")
    add("- 播放器同时支持「逐帧」与「透明视频」两条路径，画廊/场景 chips/闲时轮播/状态机全部数据驱动；")
    add("- 所有动画保持 **448×512 透明画布 + 脚底对齐**，人物 ID 以 `reference/master-ref.png` 为准；")
    add("- 源数据：`assets/pet/animations/catalog.json`（场景/时长/提示词/生成状态）。")
    add("")

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"rendered {OUT} ({len(lines)} lines, {len(scenes)} scenes)")


def category_hint(c: str) -> str:
    return {
        "agent": "系统正在思考/回复/执行任务/订票等 Agent 状态的外化",
        "interaction": "鼠标、键盘、聊天等用户操作反馈",
        "leisure": "没事干的时候陪在桌面上的小生活",
        "emotion": "情绪、节日、天气等氛围彩蛋",
    }[c]


if __name__ == "__main__":
    main()
