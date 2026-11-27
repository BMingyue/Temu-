# 明月工作台（Temu 运营工作台）

面向 Temu 半托管运营的本地 Windows 工作台，围绕 **巡店 / 维护 / 上新** 三大板块构建，并原生对接上级目录的 `18030` 自动生图工作台（`automated-image-pure`）。本仓库仅保存纯净源码、浏览器扩展与构建脚本；所有账号登录、采集数据库、任务记录、Cookie 与本地配置均保存在各自电脑的 `data/` 目录中，绝不入库。

## 核心能力（2026-11-27）

- **皓月清风古风界面与护眼调试**：默认柔和低眩光「青岚护眼」色调，支持通过浏览器扩展实时切换 4 套预设（青岚护眼 / 古卷护眼 / 松烟夜月 / 素月清辉）及亮度、暖色降蓝光、古风小摆件浓淡。
- **直达上新工作台（18030 自动生图画布）**：点击左侧「上新」直接进入内嵌的 `18030` 画布；当本目录位于 `automated-image-pure/mingyue-workbench/` 时，自动定位上级目录 `app.py`，服务未启动时支持页面内一键后台无窗拉起。
- **静默自动采集与巡店红点 Windows 桌面实时推送**：统一助手 `v0.22.0` 后台静默巡航不抢焦点；客服咨询、取消订单、退货退款红点实时推送至 Windows 桌面通知，未处理默认每 10 分钟提醒一次，在工作台点击「确认已处理」立即停止并清除通知。
- **精简扩展弹窗 + 原生「强制重启工作台」**：点击浏览器红色「月」印扩展图标即可查看版本与 `5173`/`18769` 端口状态、一键打开工作台、调节护眼色调，或在端口异常时一键强制重启恢复服务（免管理员权限自动注册本机 HKCU Native Messaging Host）。

## 同事快速启动（与自动生图同仓库）

1. 克隆或拉取仓库并切换到本分支：
   ```bash
   git checkout feature/mingyue-workbench
   ```
2. 双击本目录 **`启动明月工作台.cmd`**（会自动复用上级目录 `.venv` 或本机 Python，补齐 `requirements.txt` 依赖，首次源码启动时自动安装前端依赖，并自动注册扩展强制重启通道后打开 `http://127.0.0.1:5173/`）。
3. **浏览器扩展加载**：
   - 推荐：直接在工作台「采集任务中心」点击打开专用采集浏览器（自动加载本目录扩展并免手动配置）。
   - 自用 Chrome / Edge：打开 `chrome://extensions` 或 `edge://extensions`，开启开发者模式，点击「加载已解压的扩展程序」，选择本目录下的 `browser_extension/` 文件夹即可（无需额外手工注册，启动工作台时已自动绑定该路径的扩展 ID）。
4. **自定义 18030 路径（可选）**：若自动生图目录不在上级目录，可在未跟踪的 `data/studio-dir.txt` 中写入 `automated-image-pure` 绝对路径，或设置环境变量 `TEMU_IMAGE_STUDIO_DIR`。

## 便携版构建与同事安装包分发

```powershell
# 1. 构建便携版前端至 dist-portable/
node node_modules/vite/bin/vite.js build --config release/vite.portable.config.ts

# 2. 重新打包三端浏览器扩展 (release/Temu-data-collector-*-<ver>.zip/.xpi)
python release/package_chromium_extension.py
python release/package_firefox_extension.py

# 3. 打包完整同事版 / 增量更新包
python release/build_workbench_bundle.py --help
python release/build_delta_update.py --help
```

> 分发给同事时请仅转发源码仓库分支或纯净构建的原始安装 ZIP，切勿直接复制运行过的含 `data/` 目录的文件夹。
