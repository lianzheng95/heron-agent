# Heron 品牌资源

一只**苍鹭（heron）**：长颈、匕首长喙、两缕冠羽。它不追着鱼跑，而是安静地盯着水面——这正是 Heron 的工作方式：常驻观察、只挑值得看的、长期记住一个人。眼睛是镂空的，所以它总在"看"。

图标用 AIGC（FLUX.1-schnell）生成主体造型，再脚本化重上品牌色、裁切、输出全套尺寸。生成参数与 prompt 在 [`prompts.json`](./prompts.json)，原始生成图在 [`source/`](./source/)。

## 文件

| 文件 | 用途 |
|---|---|
| `source/aigc-warm-heron.png` | AIGC 原始生成图（未处理的 FLUX 输出），用于追溯与重新输出 |
| `heron-icon-1024.png` / `512` / `256` / `128` / `64` / `32` / `16` | 主图标（圆角、透明角）：深青渐变底 + 奶油色苍鹭 + 两道淡"监测"环 |
| `heron-icon-square-1024.png` / `256` | 满幅方形版，给需要系统自行裁切的应用图标 |
| `heron-glyph.png` / `512` | 透明背景单色标志（品牌 terracotta），用于应用顶栏/登录页 |
| `heron.ico` | Windows 托盘/应用图标（16–256 多层） |
| `alternatives/warm-512.png`、`dark-512.png`、`light-512.png` | 备选配色（贴合现有暖色界面 / 深色科技 / 浅色纸张），未接入应用 |
| `../../web/public/heron-icon.png`、`favicon-16/32.png`、`apple-touch-icon.png` | Web 侧实际引用的图标 |

## 颜色

| Token | 值 | 用途 |
|---|---|---|
| Deep teal | `#1c5c5c → #0d2f34` | 主图标背景（渐变） |
| Cream | `#f6f3ee` | 图标主体、浅色画布 |
| Terracotta | `#b4532f` | 界面 accent；单色标志使用 |
| Ink | `#191817` | 深色底 |
| Cyan（备选） | `#57e0d8` | 深色备选配色中的主体 |

## 使用规则

- 最小尺寸 **16px**（favicon 使用加大的简化版）；小于 24px 只放图标，不叠加字标。
- 图标四周留白不少于边长的 **1/8**；不要拉伸、不要改变鸟的朝向、不要重画眼睛。
- 应用内（顶栏/登录页）用 `heron-glyph.png`（terracotta），让外壳保持暖色；应用图标/任务栏/favicon 用主图标（deep teal）。
- 不要用 emoji、其它鸟或渐变圆球替代品牌标志。

## 重新生成

```bash
# 从 AIGC 原图重新裁切、换色、输出全部尺寸（Pillow + numpy）
python scripts/brand-from-aigc.py
```

想换主色/换造型：修改 `scripts/brand-from-aigc.py` 顶部的颜色常量，或用 `prompts.json` 里的参数重新生成一张 AIGC 图替换 `source/aigc-warm-heron.png`，再跑脚本。生成后刷新浏览器（favicon 有缓存）。
