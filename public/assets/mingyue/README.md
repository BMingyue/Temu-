# 明月工作台 · 古风素材与字体扩展目录

本目录为后期视觉扩展预留，用于放置自定义背景画卷、皓月/祥云装饰素材以及中文字体文件。

## 目录建议
- `bg.webp` / `bg.png`：全局淡雅背景画卷（水墨远山、宣纸暗纹、皓月云烟等）
- `sidebar-art.png`：左侧边栏底部水印插画（松枝、祥云、圆月等）
- `mingyue-icon.png`：Windows 桌面通知与品牌徽标图标（已内置默认皓月图标）
- `milestones/temple-01..10-*.webp`：单品全生命周期里程碑 10 阶段古代皇家祈福祭坛（天坛祈年殿）透明素材（奠基初坛→筑坛立柱→殿身初成→殿成祈福→香火宫灯→双鹤瑞光→凤凰飞舞[日出50单]→龙凤齐鸣[日出100单]；以及天雷震殿→荒殿生苔）
- `milestones/layers/` 存放 35 张透明 WebP（约 385.8 KiB）。奠基、香火、双鹤、天雷使用 360×355 画布，凤凰、龙凤使用 420×406 画布。透明留白用于对齐台基、灯钩、翼肩和尾根，请保留整幅尺寸与原图。仅香烟、两条凤尾和金龙使用 Canvas2D，开启减少动态效果时显示静态图层。分发便携版时请一并包含此目录。
- `fonts/`：后续引入的古风中文字体（`.woff2` / `.ttf`，如霞鹜文楷、思源宋体、方正清刻本悦宋等）
- `sanctuary/` 存放巡店首页「爆品瑞兽台」的 25 张透明 WebP，随便携版分发。
  - Google Flow 的 5 组 16:9 无缝循环动画和静态首帧共 10 张，分别是金龙断鳞浴血（`dragon-declining`）、御风盘游（`dragon-steady`）、龙啸金霖（`dragon-surging`）、朱雀浴火涅槃（`phoenix-surging`）和丹顶仙鹤增量「青云直上」（`crane-surging-anim.webp` 与 `crane-surging-poster.webp`）。可见且允许动效时使用 `*-anim.webp`，初始、离屏、后台和减弱动效时使用 `*-poster.webp`。
  - 原有 15 张包括金龙 3 层（260×260）、朱雀 4 层（280×220）、仙鹤 3 层（280×210），以及火龙珠、金鳞、断鳞、火羽与落羽。保留透明留白以对齐肩部和尾根。当前分层动画用于朱雀稳态和掉量、仙鹤稳态和掉量，掉量朱雀另用落羽。

## 快速启用方式
在 `app/mingyue-theme.css` 顶部的 `:root` 中取消注释或修改对应变量即可全局生效：
- `--mingyue-bg-image: url('/assets/mingyue/bg.webp');`
- `--mingyue-bg-opacity: 0.18;`
- `--font-display: '你的古风标题字体', 'LXGW WenKai', 'KaiTi', 'FangSong', serif;`
- `--font-sans: '你的正文字体', 'PingFang SC', 'Microsoft YaHei UI', sans-serif;`
