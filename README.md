# 织品工作台

巡店、维护、上新三个板块的本地 Windows 工作台。本仓库保存源码、扩展和模板；运行数据、账号登录、依赖和安装包留在各自电脑。

## 2026-11-13 源码更新

统一助手版本为 **0.20.25**。本次更新包括当前有效活动报名记录采集、页面消息中断重试、活动候选过期提示与毛毯类目匹配，以及消费者咨询、取消订单、退货退款的侧栏提醒采集。菜单折叠时，助手会临时展开、读取并恢复，支持两列客服菜单和侧栏滚动。无法识别或数据过期时显示待核对。

菜单回放、后端回归和前端构建已通过。折叠菜单已有一轮实机自动展开读取记录，连续多轮及实机恢复状态仍待完成核验。

同事使用 Gitee 源码目录时，在工作区干净的情况下执行 `git pull --ff-only origin main`。首次可用 `git clone https://gitee.com/bao_mingyue/temu-workbench.git`。前端按下文构建步骤更新，扩展管理页重新加载本目录的 `browser_extension`，再刷新 Temu 商家后台。拉取后端源码后需通过本机原启动入口重新启动工作台，才会加载新版后端。

菜单测试样本位于 `test_fixtures/sidebar-menus`。在具备 Node 的开发环境中可用 `npm install --no-save --package-lock=false playwright` 和 `npx playwright install chromium` 准备浏览器测试依赖，再运行 `node --test test_sidebar_alerts.cjs test_sidebar_auto_expand.cjs test_sidebar_merchant_dom.cjs test_sidebar_consult_layout.cjs`。可通过 `WB_TEST_CHROMIUM` 指定已有测试浏览器路径。

## 同事首次安装和更新

Windows 10/11 Intel/AMD 64位电脑，推荐使用[最新正式安装包](https://github.com/BMingyue/Temu-/releases/latest)。完整包带 Python 和专用 Chrome，无需系统 Python、Node 或编程环境。下载完整安装 ZIP 后全部解压，再双击其中的安装入口；自己的 Temu、ChatGPT、店小秘账号需本人登录。

如果已通过 Git 拉取本仓库，双击根目录 **从GitHub安装更新.cmd**。它自动获取同一仓库的正式 Release、匹配当前安装基线、校验 SHA256，然后打开原安装或更新器；已有安装使用保留数据的小更新，或校验完整包后进入原地更新向导，拒绝在任务运行时强制覆盖。安装版也带这个更新入口。网络受限时可转发原始离线安装 ZIP，不要转发用过的安装目录。

`git pull` 只更新源码，不能直接升级已运行的安装版。具体步骤、路径参数及仅下载模式见 [同事在线安装更新说明](maintenance/GITHUB-同事安装更新.md)。

## 第一次使用 Git

双击本目录 `Git版本管理.cmd`，可查看改动、保存版本、连接自己的仓库。首次远程配置参见 `GIT使用说明.md`。不要通过网页直接上传整个工作台文件夹。

- 本地保存：核对变更清单，填写说明并提交。
- 远程备份：连接自己的 GitHub/Gitee 仓库后推送。首次认证在 Git 自己的登录窗口完成。
- 拉取源码：工作区必须干净，只允许快进；拉取不会代替安装、构建或业务验收。
- 同事更新：双击 `从GitHub安装更新.cmd` 获取已验证的正式安装/更新包，或使用对应基线的离线小更新；同事无需 Git 或编程环境。

## 同步店小秘

双击 `同步店小秘新版.cmd`，选择纯发布目录；工具校验来源版本及全部文件后同步组件。`workbench-components.json`统一记录组件版本，账号与完成记录保留在用户目录。

独立店小秘源码在独立 Git 工作目录维护，可推送到统一远程仓库的 dianxiaomi-uploader 分支，本仓库不提交其 exe 或自带浏览器。维护人员先构建并验收独立版，再同步发布文件；源码提交不表示线上上架验证完成。

## 门廊鹅转涤纶

进入 **上新 → GPT 批量生图 → 原图一对一修复**，在模板中选择 **门廊鹅 · 绗缝/PVC转涤纶（一图一输出）**。填写原图目录和独立成品目录，扫描后选择图片，再开始转换。支持目录内及一级产品子目录的 PNG、JPG、JPEG、WEBP，无需改名或凑齐正背面；可先“仅选第一张试跑”。

每张原图独立开一个聊天，只上传该张原图、输出一张完整图片。衣裙和帽饰转为薄涤纶平面印花，保留鹅本体、原款图案、场景与拼版；仅同步修改材质相关旧文案。原图保留，成品保留产品目录和原文件名主体，扩展名按实际图片格式保存；已有同名结果不覆盖。切换模板会清除扫描选择，并分别保留本次填写的目录和提示词。

## 构建和分发

页面使用锁定依赖，执行 `node node_modules/vite/bin/vite.js build --config release/vite.portable.config.ts`。
`release/build_workbench_bundle.py`生成干净完整包；`release/build_delta_update.py`比较两份已验证完整包生成离线增量更新。完整首次安装带运行环境，后续小更新仅携带差异文件。

同事首次仍自行登录 Temu、ChatGPT、店小秘，配置真实商品目录、模板和资质。不要将使用过的安装目录作为分发包。工作台默认地址为 http://127.0.0.1:5173/ 。
