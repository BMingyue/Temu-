# 明月工作台 · 古风素材与字体扩展目录

本目录为后期视觉扩展预留，用于放置自定义背景画卷、皓月/祥云装饰素材以及中文字体文件。

## 目录建议
- `bg.webp` / `bg.png`：全局淡雅背景画卷（水墨远山、宣纸暗纹、皓月云烟等）
- `sidebar-art.png`：左侧边栏底部水印插画（松枝、祥云、圆月等）
- `mingyue-icon.png`：Windows 桌面通知与品牌徽标图标（已内置默认皓月图标）
- `milestones/obelisk-01..08-*.webp`：单品全生命周期里程碑 8 阶段宋代工笔汝窑青瓷方尖碑透明素材（底座→施工→筑至八成→金顶成爆→十单徽印→登峰极盛→雷劫摧毁→荒碑生苔）
- `fonts/`：后续引入的古风中文字体（`.woff2` / `.ttf`，如霞鹜文楷、思源宋体、方正清刻本悦宋等）

## 快速启用方式
在 `app/mingyue-theme.css` 顶部的 `:root` 中取消注释或修改对应变量即可全局生效：
- `--mingyue-bg-image: url('/assets/mingyue/bg.webp');`
- `--mingyue-bg-opacity: 0.18;`
- `--font-display: '你的古风标题字体', 'LXGW WenKai', 'KaiTi', 'FangSong', serif;`
- `--font-sans: '你的正文字体', 'PingFang SC', 'Microsoft YaHei UI', sans-serif;`
