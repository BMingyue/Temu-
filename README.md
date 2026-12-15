# Mingyue Workbench (明月工作台)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **English** | [中文文档](#中文文档)

A local-first Windows operations workbench and cross-browser Manifest V3 extension designed for Temu semi-managed store operations — unifying **Shop Patrol (巡店)**, **Catalog & Operations Maintenance (维护)**, and **Product Launch Workflows (上新)** in a self-hosted desktop/browser architecture.

All runtime databases, credentials, browser profiles, cookies, and logs stay strictly on the user's local machine under `data/` (excluded via default-deny `.gitignore`). This repository contains source code, the browser extension, automated test suites, and portable build scripts only.

---

## Key Features

- **Shop Patrol & Real-Time Health Monitoring**
  - Unified multi-store dashboard with health alerts, strategy/pricing monitoring, traffic anomaly watchlist, and a hot-product sanctuary view.
  - Background sidebar alert polling (customer service messages, cancellations, returns/refunds) with native Windows desktop notifications (`windows_notifier.py`) and one-click acknowledgement.
  - Long-term traffic boost exemption and 21-day passive-delist detection to reduce false positives.
- **Traffic & Advertising Analytics**
  - Side-by-side daily and same-time-of-day snapshot comparisons for store traffic and ad metrics (GMV, Spend, ROAS, ACOS) with interactive dual-axis charts (`Recharts`).
  - Historical backfill support (up to 180 days) with incremental local SQLite persistence.
- **Product Status, Pricing & Lifecycle Tracking**
  - Single-product lifecycle tracking with historical trend charts, milestone animations, and a global zero-blur `<dialog>` image preview lightbox.
  - Category-aware pricing presets, multi-tier activity/floor rules, automatic price-review assistant, and batch `.xlsx` price adjustment sheet export (auto-split into 100-row batches).
  - Concurrent browser workflow assistants for traffic boost scanning, batch delisting, site-publish follow-ups, pickup follow-ups, and compliance/qualification uploads.
- **Cross-Browser Extension (`v0.33.2`) & Native Service Control**
  - Manifest V3 extension (`browser_extension/`) supporting **Chrome**, **Edge**, and **Firefox**.
  - Collector Engine V2 with background heartbeat, multi-browser store isolation, auth circuit-breaker protection, and structured progress tracking.
  - Zero-admin-privilege Windows HKCU Native Messaging Host (`native_host.py` / `register_native_host.py`) enabling one-click service restart (`5173` / `18769`) directly from the extension popup.
- **Eye-Care Oriental UI System**
  - Four low-glare eye-care themes (Blue Mist / Parchment / Pine Ink Night / Pure Moon) with real-time brightness, warm blue-light filter, and View Transitions theme switching — completely free of GPU-heavy `backdrop-filter` glassmorphism.
  - Command palette quick navigator (`Ctrl+K`) and optional local image studio (`18030`) bridge (`image_studio_bridge.py`).

## Architecture Overview

```text
+----------------------------------------------------------------------+
|  Browser Extension (MV3, Chrome / Edge / Firefox)                    |
|  browser_extension/                                                  |
|   - Collector Engine V2, Page Bridge, Workflow Assistants            |
|   - Popup controls & Native Messaging bridge                         |
+---------------------------+------------------------------------------+
                            | HTTP (127.0.0.1:18769) & Native Messaging
                            v
+----------------------------------------------------------------------+
|  Local Python Backend & Supervisor (Windows)                         |
|  backend.py / collector.py / patrol_health.py / service_supervisor.py|
|   - Local SQLite storage in data/ (never committed)                  |
|   - Windows desktop notifications (windows_notifier.py)              |
+---------------------------+------------------------------------------+
                            | Local API
                            v
+----------------------------------------------------------------------+
|  Local Web UI (http://127.0.0.1:5173)                                |
|  app/ (React 19 + TypeScript 5.9 + Vite 8 / vinext + Tailwind CSS 4) |
+----------------------------------------------------------------------+
```

## Tech Stack

- **Frontend**: React 19, TypeScript 5.9, Vite 8 (`vinext`), Tailwind CSS 4, Recharts 3, Base UI / shadcn
- **Backend & Automation**: Python 3 (`http.server`, `sqlite3`, `psutil`, `Pillow`, `tzdata`), PowerShell/VBS launchers
- **Browser Extension**: Vanilla JavaScript Manifest V3 (`browser_extension/`)
- **Testing**: 46 Python test suites (`unittest`) + 73 Node.js / Playwright UI & extension regression suites

## Quick Start (Windows)

### Prerequisites

- Windows 10 / 11
- Python 3.10+ (`pip install -r requirements.txt`)
- Node.js >= 22.13.0 and `pnpm` (or `npm`)
- Google Chrome, Microsoft Edge, or Mozilla Firefox

### Run Locally

1. Clone the repository:
   ```bash
   git clone https://github.com/BMingyue/mingyue-workbench.git
   cd mingyue-workbench
   ```
2. Start the workbench via the launcher:
   - Double-click **`启动明月工作台.cmd`** (automatically sets up Python/frontend dependencies, registers the HKCU Native Messaging Host, starts `18769` + `5173`, and opens `http://127.0.0.1:5173/`).
3. Load the browser extension:
   - Open `chrome://extensions` or `edge://extensions`, enable **Developer Mode**, click **Load unpacked**, and select the `browser_extension/` directory.
   - Or launch the isolated collector browser directly from the workbench UI.

### Build Portable Bundles & Extension Packages

```powershell
# 1. Build portable frontend to dist-portable/
node node_modules/vite/bin/vite.js build --config release/vite.portable.config.ts

# 2. Package Chrome / Edge / Firefox extensions (release/Temu-data-collector-*-<ver>.zip/.xpi)
python release/package_chromium_extension.py
python release/package_firefox_extension.py

# 3. Build full portable bundle or delta update package
python release/build_workbench_bundle.py --help
python release/build_delta_update.py --help
```

### Running Tests

```powershell
# TypeScript type check
npx tsc --noEmit

# Python test suite example
python -m unittest discover -s . -p "test_*.py"

# Node.js / extension test example
node test_collector_v2_engine.cjs
```

## Privacy, Security & Disclaimer

- **Local-First Design**: Store snapshots, SQLite databases, cookies, and configuration files are stored strictly inside `data/` and ignored by `.gitignore`. Never copy or redistribute a populated `data/` folder.
- **Disclaimer**: This is an independent open-source productivity tool built for local store management workflows. It is not affiliated with, endorsed by, or officially connected to Temu or PDD Holdings. Users are responsible for complying with applicable platform terms of service and local laws.

## Contributing & License

Issues and Pull Requests are welcome! Please ensure changes keep `data/` and personal credentials out of version control and pass relevant unit/UI checks.

Licensed under the [MIT License](LICENSE).

---

<a id="中文文档"></a>

# 中文文档 · 明月工作台

面向 Temu 半托管运营的本地优先 Windows 工作台与三端浏览器扩展，围绕 **巡店 / 维护 / 上新** 三大核心板块构建，并支持对接可选的本地 `18030` 自动生图工作台。

本仓库仅保存纯净源码、浏览器扩展、自动化测试与构建脚本；所有账号登录态、采集数据库、任务记录、Cookie 与本地配置均保存在各自电脑的 `data/` 目录中，通过默认拒绝型 `.gitignore` 严格隔离，绝不入库。

## 核心能力

- **巡店预警与爆品监控**：多店铺聚合健康预警、策略与价格双层监控、商品流量待关注清单、爆品瑞兽台、流量长期加速豁免分区与 21 天老品被动下架识别；支持客服/订单/售后红点实时推送至 Windows 桌面通知。
- **流量与商品推广数据分析**：支持流量与商品推广（GMV / 花费 / ROAS / 费比）任意日期与昨日近同刻对比、最长 180 天历史补采及双轴组合图表。
- **商品状态、智能调价与单品全程追踪**：支持全站商品大图灯箱、单品全程指标曲线与天坛里程碑视图、类目与多档价格策略、上新自动核价助手，以及按平台 100 行上限自动分批导出的 `.xlsx` 智能调价表。
- **三端浏览器扩展（`v0.33.2`）与静默采集引擎 V2**：原生支持 Chrome / Edge / Firefox，内置多路并发流量加速、批量下架、批量催加站、催揽收及本地资质合规助手；支持免管理员权限注册本机 HKCU Native Messaging Host，在扩展弹窗一键查看 `5173`/`18769` 状态或强制重启工作台。
- **皓月清风古风护眼界面**：内置 4 套低眩光护眼主题（青岚护眼 / 古卷护眼 / 松烟夜月 / 素月清辉）、全站零毛玻璃低负载渲染、View Transitions 主题切换与青瓷玉兔全局快捷搜索（`Ctrl+K`）。
- **可选上新画布对接（`18030`）**：点击左侧「上新」可内嵌本地 `18030` 自动生图画布；支持自动定位上级目录 `app.py`，或通过未跟踪的 `data/studio-dir.txt` / 环境变量 `TEMU_IMAGE_STUDIO_DIR` 指定路径。

## 快速启动（Windows）

1. 克隆或拉取仓库并切换到 `main` 分支：
   ```bash
   git clone https://github.com/BMingyue/mingyue-workbench.git
   cd mingyue-workbench
   git checkout main
   ```
2. 双击根目录 **`启动明月工作台.cmd`**（自动复用本机 Python 环境、补齐 `requirements.txt` 依赖、首次源码启动自动安装前端依赖，并自动注册扩展强制重启通道后打开 `http://127.0.0.1:5173/`）。
3. **加载浏览器扩展**：
   - 推荐：直接在工作台「采集状态 / 任务中心」打开专用采集浏览器（自动加载本目录扩展，免手动配置）。
   - 自用 Chrome / Edge：打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择本目录下的 `browser_extension/` 文件夹即可。

## 便携版构建与安装包分发

```powershell
# 1. 构建便携版前端至 dist-portable/
node node_modules/vite/bin/vite.js build --config release/vite.portable.config.ts

# 2. 重新打包三端浏览器扩展 (release/Temu-data-collector-*-<ver>.zip/.xpi)
python release/package_chromium_extension.py
python release/package_firefox_extension.py

# 3. 打包完整便携版 / 增量更新包
python release/build_workbench_bundle.py --help
python release/build_delta_update.py --help
```

> 分发或分享时请仅转发源码仓库分支或纯净构建的安装 ZIP，切勿直接复制运行过的含 `data/` 目录的文件夹。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
