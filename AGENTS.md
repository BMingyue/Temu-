# 明月工作台（mingyueworkbench）维护入口

本项目（明月工作台 / `mingyueworkbench`）的**唯一现用源码维护目录**为本目录：`D:/gemini-workspace/mingyueworbench`。

**目录边界**：
- 严禁按照历史“织品工作台”路径去修改 `D:/Chatgpt_harness/Codex_Workspaces/2026-09-06/temu-rpa-3/outputs/temu-workbench` 或 C 盘旧副本，除非用户当次明确要求跨项目同步。
- 本仓库仅保存纯净源码、浏览器扩展与构建脚本；账号、Cookie、`data/` 本地运行数据与凭据严禁提交入库。

## 共享记忆与协作协议

每次接手、接续或切换工具时，按需读取：
1. `D:/Chatgpt_harness/Shared_Memory/INDEX.md`
2. `D:/Chatgpt_harness/Shared_Memory/PROTOCOL.md`
3. `D:/Chatgpt_harness/Shared_Memory/projects/mingyue-workbench/PROJECT.md`
4. `D:/Chatgpt_harness/Shared_Memory/projects/mingyue-workbench/STATUS.md`
5. `D:/Chatgpt_harness/Shared_Memory/projects/mingyue-workbench/handoffs/` 中与当前任务相关的最新记录。

## PM（Antigravity）× 执行工程师（Codex）协作规范

- **分工**：Antigravity 负责担任产品经理（需求拆解、任务单下发、结果验收、用通俗语言向用户汇报）；Codex（默认 **`gpt-6.3-astra` / 推理强度 `high`**，2026-12-14 用户升级）作为主力执行工程师负责代码阅读、修改实现、测试验证。
- **连续两次未修好升级规则**：同一问题若连续修复 2 次仍未修好，自动升级切换 Codex 至 **`gpt-6.3-astra` / 推理强度 `xhigh`** 进行深度根因定位与彻底修复。
- **执行边界**：严格按任务单指定的范围和权限（只读体检 / 工作区可写）执行，不擅自扩大改动范围，不自动 `git push`、不删除生产 `data/` 数据、不静默覆盖未确认改动。
- **三仓同步维护规范（2026-12-15 用户确认）**：每次经用户确认对外推送发版时，默认同步维护三处远端纯净源码（严禁带入 `data/`、Cookie、凭据或安装包）：1) 个人 Gitee 仓 `origin`（`auto/main/17806010/7a4eaf82-1`）；2) 同事共享 Gitee 仓 `automated-image-pure`（`feature/mingyue-workbench` 的 `mingyue-workbench/` 子目录）；3) GitHub 开源仓 `github`（`https://github.com/BMingyue/mingyue-workbench.git` 的 `main` 分支，按重要节点补发 GitHub Release）。
- **回报格式**：任务完成时必须清晰列出：1) 核实结论或实际修改的文件路径；2) 跑过的验证命令与真实结果（不得把未验证项写成已通过）；3) 发现的风险、待拍板事项或遗留问题。
- **交接写回**：完成有实质结果的工作后，按共享协议在 `handoffs/` 写独立交接记录。
