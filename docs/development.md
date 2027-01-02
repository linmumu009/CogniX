# CogniX 开发、打包与验收

[返回项目首页](../README.md)

## 开发与验证

### 项目独立线程

参见[分工、失败恢复、交付和更新源的验收步骤](project-thread-acceptance.md)。以下版本表与[配对脚本的固定样本](../scripts/verify-project-thread-pairs.cjs)对应。

先执行 `npm run build:shared` 和 `npm run native`。以下桌面测试使用独立临时档案，通过 `COGNIX_PLAYWRIGHT_ROOT` 指向安装了 Playwright 的目录。执行测试无需打包或使用付费模型。

- `node --test desktop/project-thread*.test.cjs desktop/cli-project-threads.test.cjs` 检查命令识别、精确授权、分支、回传预算、保存和恢复。
- `node scripts/verify-project-thread-ui.cjs` 检查侧栏、键盘操作、窗口宽度和中英文界面。`node scripts/verify-project-threads.cjs --all-pairs` 用真实 Electron 窗口、进程通信、项目目录和存储，模拟两个通道各 64 种智能体组合。不带参数时只遍历同智能体派发，仍覆盖跨智能体确认、多窗口竞争和重启恢复。
- `node scripts/verify-project-thread-desktop.cjs <受管目录>` 复制指定目录下的真实 CLI，在本地模型服务上验证新建、追问和会话隔离。同目录提供 Codex 和 Qwen Code 时会额外验证不同供应商的两个并行问答。`node scripts/verify-cli-project-threads.cjs <受管目录>` 单独检查 Codex、Claude Code 和 ZCode 受限工具的回执。
- Mac 上可用 `node scripts/verify-mac-project-threads.cjs --desktop --agent=codex` 单独检查一个智能体。去掉 `--agent=codex` 可检查全部已固定的版本。脚本会下载对应架构的 CLI 并校验发布方文件摘要。Windows 可设置 `COGNIX_QA_AGENT` 指定要单独检查的智能体。
- `node scripts/verify-project-thread-pairs.cjs <受管目录> [另一目录 ...]` 从指定目录为每个智能体读取最多两个不同版本，逐组验证真实桌面的提问、独立会话、回传内容、供应商隔离和左栏入口。随后用「独立子线程」追问，核对确认框选中的目标。取消后，所有模型服务的请求数都必须保持不变。加 `--channels` 会只取下表版本，缺少任意一个即失败。Mac 可用 `node scripts/verify-mac-project-threads.cjs --pairs` 下载、校验并执行相同测试。12 个版本按发起方和接收方计算共 144 组，同一智能体的两个版本不能同时启用，排除这 8 组后共 136 组。每组的新线程和汇总都使用本地测试模型。

本轮按三个平台的官方渠道查询结果选取以下测试样本。表中空缺表示本次没有查到独立的安装文件。额外回归版本和模拟通道单独计数。测试版本只用于验证，不改变客户端的推荐下载版本。

| 智能体 | 稳定通道 | 预览通道 |
| --- | --- | --- |
| Codex | 0.180.0 | 0.181.0-alpha.34 |
| Claude Code | 2.1.352 | 2.1.358 |
| Qwen Code | 0.36.0 | 1.0.0-preview.2 |
| Gemini CLI | 0.74.1 | 0.75.0-preview.1 |
| Step Code | 0.3.1 | — |
| Antigravity | 1.6.7 | — |
| ZCode | 4.0.0 内置 CLI 0.18.0 | — |
| DeepSeek Harness | — | 0.3.0-rc.2 |

### 其他桌面验证

06 的原生附件验收使用本机受控模型端点。分别运行 `node scripts/verify-step-attachments.cjs`、`node scripts/verify-gemini-attachments.cjs`、`node scripts/verify-qwen-attachments.cjs` 和 `node scripts/verify-codex-attachments.cjs` 检查随包 CLI 实际发送的请求体。运行 `node scripts/verify-native-attachment-ui.cjs` 可复验桌面选图、重启、跨窗、模型拒绝和重试。桌面脚本可用 `COGNIX_REVIEW_EXE` 指定便携版，用 `COGNIX_PLAYWRIGHT_ROOT` 指定已安装 Playwright 的项目目录。

14 的 `node scripts/verify-remote.cjs` 启动两个隔离的 Windows 应用档案，通过回环主机和随包 Codex 验证配对、断开与重连、后台主机、聊天与图片冲突、交接以及撤销。`COGNIX_REVIEW_EXE` 可指定便携版。`npm test` 还覆盖仅执行／仅同步凭据、主动断开在途同步，以及远端改名时保留原有本机回答资料。

13 的 Windows 验收使用隔离档案与本地模型服务。运行 `node scripts/verify-schedules.cjs` 可验证实际分钟触发、审批、成果和 HTTP 401。运行 `node scripts/verify-schedule-crash.cjs` 可在 CLI 已发请求时中断测试进程并检查重启防重，`node scripts/verify-schedule-restore.cjs` 可验证迁移后需要重新绑定、启用。`node scripts/verify-schedule-harnesses.cjs` 可在同一计划上切换 Qwen、Gemini、Step 并检查实际回复。均可用 `COGNIX_REVIEW_EXE` 指定便携版。

运行 `node scripts/verify-schedule-webhook.cjs` 可用独立发送方对真实回环端口投递，检查签名、撤销、应用重启和跨档案备份恢复，并通过随包 Codex 验证执行和审批。

09 的 Windows 桌面验收脚本为 `scripts/verify-media-images.cjs`、`scripts/verify-media-speech.cjs` 和 `scripts/verify-media-realtime.cjs`。分别用 Node 运行，可用 `COGNIX_REVIEW_EXE` 指定便携版。测试使用隔离数据目录、本地媒体端点、Windows 合成语音和 Chromium 虚拟音频设备。线上模型质量、真实账号额度和物理音响效果需在目标环境确认。

Windows x64 开发需要 Node.js 22.13 或更高版本、Rust stable 和 MSVC C++ 构建工具。`npm ci` 安装锁定的开发与运行依赖，便携版包含运行所需的文件。

使用 `npm run package:win` 生成便携 ZIP。安装 Inno Setup 6.7.4 后运行 `npm run package:win:installer`，用同一份程序文件生成 ZIP 和安装包。编译器也可通过 `COGNIX_ISCC` 指向 `ISCC.exe`。首次打包安装版时会下载并验证固定版本的简体中文向导翻译。[Inno Setup 6.7.4](https://github.com/jrsoftware/issrc/releases/tag/is-6_7_4)

在 Windows 上将 `COGNIX_ISCC` 指向 `ISCC.exe` 后，运行 `node --test desktop/client-update-windows.test.cjs` 可实测桌面快捷方式。测试从安装脚本读取任务和图标配置，使用临时文件、独立的应用 ID 和模拟桌面目录，调用正式更新器的静默安装流程。它会检查首次安装、取消勾选、手动删除和从旧版升级，无需构建 CogniX 发行包。

可在没有安装 CogniX 的 Windows 测试账号上执行 `node scripts/verify-windows-installer.cjs "<安装包.exe>" "<配套便携目录中的 CogniX.exe>"`，验证安装登记、开始菜单快捷方式、原档案恢复和卸载后从便携版重新打开。

```powershell
npm ci
npm test
npm start
```

`npm start` 编译共享 TypeScript 模块和 Rust 桥接程序，然后启动 Electron。测试和打包也会编译该模块。直接运行 `node scripts/verify-reasoning-wire.cjs` 等验收脚本前，可先运行 `npm run build:shared`。首次启动会下载固定版本的 Windows 运行时并校验 SHA-256。在离线环境可以将 `COGNIX_ELECTRON_ZIP` 指向同版本的官方压缩包。[Electron v45.6.0 发布页](https://github.com/electron/electron/releases/tag/v45.6.0)

02 的 Windows 桌面验收使用独立的用户数据目录。运行 `node scripts/verify-providers.cjs` 可用随包 Codex 和两个本地网关检查添加供应商、模型获取、收发、切换和重启。运行 `node scripts/verify-chatgpt.cjs` 可检查账号界面、浏览器回调与授权状态。脚本支持 `COGNIX_PLAYWRIGHT_ROOT` 和 `COGNIX_REVIEW_EXE`。真实套餐授权需由账号持有人在 OpenAI 登录页完成。

`node scripts/verify-first-connection.cjs` 验证首次配置、密钥错误后的修复、重启续用和关闭历史时的临时聊天。加 `--route-switch --screenshots` 可实测重名模型切换、Codex 和 Qwen 的实际推理档位，以及窄窗中的不兼容连接修复。对内置 Codex 0.117.0 的完整便携版加 `--update-cli`，会在测试档案中从官方源下载 0.173.0，验证更新和恢复后仍可继续原对话。设置 `COGNIX_USER_HARNESS_DIR` 指向备好的 CLI 目录后，`node scripts/verify-provider-harnesses.cjs` 可核对 Qwen、Step 和 Gemini 的实际协议请求。上述模型服务均使用回环测试端点。

Windows 便携版验收先运行 `npm run package:win`，再把 `COGNIX_REVIEW_EXE` 设为新包中的 `CogniX.exe`，运行 `node scripts/verify-cli-maintenance.cjs`。该检查通过桌面界面实际更新和回退 Codex，在两个版本上验证新对话、续聊及批准行为。更新来自官方目录，模型请求使用回环测试网关。下载中断与校验失败可用 `node scripts/verify-harness-download.cjs` 复现。将 `COGNIX_VERIFY_BRIDGE_EXE` 指向包内 `resources/bin/cognix-bridge.exe` 后，运行 `node --test native/bridge.test.cjs` 验证进程树回收。`node scripts/verify-harness-login-lock.cjs` 使用已准备的官方 Qwen CLI，复查独立登录窗口与安装锁。

03 使用 `node scripts/verify-chat-versions.cjs`。脚本支持上述两个环境变量，在隔离档案中使用随包 Codex、Qwen Code 和本地网关验证主任务与旁聊并行、预览与实际请求逐项一致、反馈隔离、旧分支重启恢复和按场景选命令。

第 05 部分另有可重复运行的桌面验收。在准备好 Electron 运行时后，执行 `node scripts/verify-projects.cjs`。此脚本使用 Playwright。可设置 `COGNIX_PLAYWRIGHT_ROOT` 指向已安装 `playwright` 的 Node 项目目录，或使用本仓库中已安装的副本。设置 `COGNIX_REVIEW_EXE` 可直接验证打包好的可执行文件。脚本使用独立的临时配置和模拟 CLI，检查实际收到的指令、材料、工作目录以及重启后的来源回跳。

运行 `node scripts/verify-workspace-ui.cjs --composer --screenshots` 可回归输入区、选择器、设置和两个小窗。脚本在独立档案中用官方 Codex 连接本机测试端点，截图输出到 `build/visual-v05/`。与项目验收脚本使用相同的 Playwright 和便携版环境变量。

运行 `node scripts/verify-startup-home.cjs --screenshots` 可回归启动等待、首次配置、三个新建预设和首轮消息。`node scripts/verify-unified-workspace.cjs` 在隔离的 Windows Electron 档案中检查统一侧栏、键盘预设、跨主题与窗口宽度、旧项目和旧对话以及真实 CLI 首轮发送。截图在 `build/qa-unified-workspace/`。

第 07 部分复用相同的 Playwright 设置。运行 `node scripts/verify-answer-results.cjs` 验证材料引用、真实文件、版本切换、另存与文件移动；运行 `node scripts/verify-page-edits.cjs` 验证选区修订、旧版本恢复和白板。两项均可针对源码或打包版运行。

第 04 部分运行 `node scripts/verify-history.cjs`，同样支持用 `COGNIX_REVIEW_EXE` 指定便携版。脚本从旧格式聊天开始，检查重启后能否恢复归档，并在窄窗口中核对跨项目搜索、同一消息中的重复命中和旧回答版本。

11 的 Windows 桌面验收使用四个 `scripts/verify-workspace-*.cjs` 脚本。文件脚本加 `--with-editor` 会实际启动隔离的 VS Code，核对文件和光标行。终端脚本检查真实 ConPTY。Git 脚本向临时 bare 远程推送。审阅脚本让两条随包 Codex 会话在同一临时仓库并行，并核对原暂存对象、批注与重启状态。各脚本支持 `COGNIX_REVIEW_EXE`。

16 的 `scripts/verify-accessible-chat.cjs` 验证纯键盘收发、回复的可访问内容、跨窗和重启。`scripts/verify-preference-appearance.cjs` 覆盖主题、对比度、动效和 Mini 缩放，`scripts/verify-localization.cjs` 检查语言切换与用户内容，`scripts/verify-maintenance.cjs` 验证更新检查、诊断预览和连接修复。均可通过 `COGNIX_REVIEW_EXE` 指定 Windows 便携程序。

01 使用独立用户数据目录验收。`node scripts/verify-quick-chat.cjs` 从另一个 Windows 前台程序发送全局快捷键，使用随包 Codex 和本地测试服务检查图片草稿、跨窗回复与重启。`node scripts/verify-navigation.cjs` 检查标签、命令、工作场景、深链接冷启动和目录授权。`node scripts/verify-system-navigation.cjs` 在隔离的当前用户注册表键和临时目录验证 Windows 注册，指定便携版时还会实际启动 `.lnk` 快捷方式。三者均支持 `COGNIX_REVIEW_EXE`。

`node scripts/verify-mini-windows.cjs` 直接检查 Windows 的置顶标志、重叠点下的窗口和前台焦点。`node scripts/verify-quick-chat.cjs --hotkey-only --default-hotkey` 检查默认快捷键的系统注册与唤起，测试窗取得前台后才发键。屏保占用前台时，可以用 `node scripts/verify-quick-chat.cjs --desktop-entry` 单独验证草稿和跨窗续聊。在已解锁、允许普通程序获得焦点的桌面运行前两个脚本，可复验实际的键盘交接。

Codex 上报子智能体身份和状态时，对话中的「子智能体」摘要会显示本轮的运行结果。点击摘要可以打开运行记录，查看与摘要对应的身份图标和单项状态。

10 的 Windows 验收用 `node scripts/verify-task-runs.cjs` 检查并行、子智能体状态、审批、追问、引导、排队、失败和重启。用 `node scripts/verify-qwen-goal.cjs --desktop` 检查 Qwen 的原生目标。两者使用随包 Codex 或本机官方 Qwen Code 0.28.6 和本地测试网关。`COGNIX_VERIFY_QWEN_DIR` 可指定包含 `qwen/distribution.json` 的 CLI 安装根目录。

17 的 Windows 验收使用 `scripts/verify-privacy-data.cjs`、`scripts/verify-privacy-memory.cjs` 和 `scripts/verify-temporary.cjs`。脚本在独立测试档案中验证双向导出/还原操作、跨窗清理、记忆选用和临时对话的磁盘边界。指定 `COGNIX_REVIEW_EXE` 可以验证打包程序。

18 的 `node scripts/verify-study.cjs` 使用独立档案、随包 Codex 和本地测试网关验证从回答到闪卡和测验。脚本覆盖失败重试、跨窗进度冲突和离线重启，可用 `COGNIX_REVIEW_EXE` 指定便携版。加 `--visual` 可生成 V21 的学习流程和本机条件样本截图，位置为 `build/visual-v21/`。

12 的桌面验收脚本为 `node scripts/verify-extensions.cjs`，支持用 `COGNIX_REVIEW_EXE` 指定便携版。`node scripts/verify-codex-extensions.cjs` 通过真实 Codex 检查本地工具回执、原生会话撤销、技能、插件和回环 OAuth。`node scripts/verify-cli-extensions.cjs` 使用另外三家官方 CLI、本地 MCP 服务和可控模型端点。

`node scripts/verify-workspace-assistants.cjs` 使用随包 Gemini 和 Qwen 验证真实子助手的读取权限、工作区隔离和停用后再启用。`node scripts/verify-native-assistants-ui.cjs` 验证桌面管理、草稿委派、失效提示和重启后的发送。

08 的 Windows 验收使用 `node scripts/verify-browser.cjs` 检查浏览器，使用 `node scripts/verify-research.cjs` 检查随包 Codex、两个本地网页、撤权和单聊迁移。`node scripts/verify-research-live-mcp.cjs` 让 Codex 向公网 OpenAI Docs MCP 发起查询、读取文档，再从报告打开原文。该脚本用本地模型测试端点选择工具和生成回答模板。以上均支持 `COGNIX_REVIEW_EXE`。`node scripts/verify-research-live.cjs --page-only` 会打开 RFC Editor 公共页面，`--live` 需要本机已登录、可用且支持联网检索的 Codex 模型连接。

### 验证客户端更新

- 开发版保留源码与发行版的对照。用本机 Electron 打开 `scripts/verify-client-updates.cjs --demo` 可以预览发行版更新界面。演示使用临时档案和模拟下载，退出后清空，请勿用于实际工作。
- 运行 `node scripts/verify-client-updates.cjs` 可自动检查更新弹窗、下载、跳过与重试、任务中断确认和交接失败。加上 `--delta` 可用小型测试文件检查增量下载、取消后续传、总传输量和节省比例。需要 Playwright，必要时用 `COGNIX_PLAYWRIGHT_ROOT` 指定其安装根目录，`COGNIX_TEST_ELECTRON` 指定开发用 Electron 可执行文件。
- GitHub Actions 的 [Client update checks](https://github.com/linmumu009/CogniX/actions/workflows/update-checks.yml) 仅手动运行。未填写 `candidate_run` 时，四台独立测试机使用已发布的 0.44.0 和 0.45.0 测试安装与回退，不生成安装包。两版均未实现启动确认，因此用测试回调模拟成功和提前退出。发布时使用下方的完整验收流程。
- 在 `codex/release-*` 分支推送候选提交，或手动运行 [Desktop release rehearsal](https://github.com/linmumu009/CogniX/actions/workflows/desktop-release.yml)。四台独立测试机先构建正式候选包，再临时构建带测试下载源的起始版本和启动时退出的故障版本。测试从应用界面发起两次更新，核对退出、回退、重新下载、进程号、启动确认和档案。只有通过验证的原始候选包会作为工作流产物上传。故障版和起始版都不得用于发布。
- 只测试开发分支更新器时，可使用 [Replay desktop updates](../.github/workflows/replay-desktop-updates.yml)。它使用固定摘要的 0.51.0 与 0.52.0 原包，在托管测试机的临时档案中运行，不构建新版本。详见[回放边界与结果](mac-update-study.md#开发分支升级回放)。
- 四个包通过回退测试后，工作流在新的测试机上安装上一版 GitHub 原包，开启自动下载。发布前仅把更新请求改到隔离的候选服务。预先在临时更新缓存里保留相同的原版安装包，核对实际传输模式和差量字节数，回退到完整包将导致增量验收失败。等待客户端自行检查、下载和校验，再从界面确认重启，检查进程、启动标记、版本、对话、草稿和偏好。发布新版本前，需核对 `scripts/verify-published-upgrade.cjs` 中的旧版版本号、大小和散列。当前基准为 0.52.0。其 Mac 客户端只识别 DMG，工作流另用新版更新器分别验证 ZIP 缓存和 DMG 转换。下次以支持 ZIP 的版本为基准时，需将旧客户端的预期自动更新目标切到 ZIP。
- 发布后手动运行 **Client update checks**，填写构建任务的运行编号 `candidate_run`，勾选 `live`。客户端通过公开 GitHub 地址自动更新，保留的候选文件用来核对实际下载的 SHA-256。填写编号但不勾选 `live` 时，复测使用隔离的候选服务。

完成四平台升级验收后，检查四个手动安装包、两个 Mac 应用内更新包 `CogniX-maczip-*` 和六个 `CogniX-delta-*` 差量。当前候选工作流要求这六种格式都产生更小的差量并通过还原校验。发布时将这 12 个文件原名上传到同一个 GitHub Release，README 仍提供四个安装入口。详见[增量更新的生成、验证和复测](incremental-updates.md)。

## 打包 Windows 版

```powershell
npm run package:win:installer
```

输出位于 `dist/`，包括可执行目录、Windows 安装包和 ZIP 便携包。只需可执行目录和 ZIP 时，运行 `npm run package:win`。默认包保留辅助 Node 和安装工具，六个 CLI 均按需下载。需要离线包时先运行 `npm run bundle:harnesses`，再运行 `npm run package:win -- --offline`。官方来源及离线打包方法见[分发说明](harness-bundles.md)。

## 打包 macOS 版

在 Apple 芯片或 Intel Mac 上安装 Node.js 24、Rust stable 和 Xcode 命令行工具，再在仓库根目录运行：

```sh
npm ci
npm run package:mac
```

输出位于 `dist/`，文件名包含 `macos-arm64` 或 `macos-x64`。按需下载 CLI 的版本还会从最终 DMG 生成同名 ZIP，用于应用内更新。手动安装时，打开 DMG 后将 CogniX 拖到 Applications。GitHub Actions 在两种架构上构建，挂载 DMG 后验证空白档案、六个 CLI 的逐个下载、Codex 更新和回退、Codex 对话与续聊、桌面启动和 Zsh 终端。

macOS 构建使用临时代码签名验证文件完整性。公开分发时如需通过 macOS 的默认首次打开检查，发行包须再使用 Apple Developer ID 签名并完成公证。Mac 默认包同样支持按需下载和独立更新。若需要离线包，先运行 `npm run bundle:harnesses`，再运行 `npm run package:mac -- --offline`。

## 发布前核对下载链接

将 `package.json` 版本号、中英文 README 的四个下载链接及发行说明链接放进同一次版本提交。打标签前，在准备发布的提交上运行 `node --test desktop/release-links.test.cjs`。这项测试也包含在 `npm test` 中。先打标签再更新主分支会让标签页和源码压缩包里的 README 继续指向上一版。

发布后核对 GitHub 发行页、标签页和主分支的中英文 README，确认四个直链下载的文件与发行清单中的 SHA-256 一致。

## 项目结构

| 位置 | 职责 |
| --- | --- |
| `renderer/` | 对话与逐轮事件归并、搜索、模型选择、Markdown、附件、项目与 Space、逐轮上下文选择 |
| `desktop/` | Electron 主进程、受限 preload 接口、窗口、文件选择与本地存储 |
| `shared/` | TypeScript 模型能力与推理档位，以及主进程和 preload 共用的 IPC 类型与校验 |
| `native/` | Rust 进程管理、CLI 发现、取消与上游事件适配 |
| `scripts/` | 运行时校验、CLI 准备和 Windows 打包 |
| [`reference/`](../reference/README.md) | DeepSeek Harness 和 ZCode 的官方源码子模块，以及对照 CogniX 的八项改造清单 |

[Harness 适配器](../desktop/harness-adapters.cjs)负责查询各 CLI 的能力，并选择原生命令行、app-server、ACP 或 RPC。新对话和续聊使用同一套[准备与进程生命周期](../desktop/harness-turn.cjs)，续聊会将准确的会话 ID 交给官方 CLI。取消会等待进程退出和本轮临时文件清理。运行记录会标出已跳过的未知协议消息。

运行 `node scripts/verify-harness-turns.cjs`，可用随包的四种 CLI 和本机测试网关复验首轮、续聊、原生附件、取消和恢复。新增智能体时，应先确认上游提供的非交互输入、事件结构和会话恢复方式，再添加对应适配。现有命令及其接口依据见[桥接说明](../native/README.md)。每次修改按[项目约定](../AGENTS.md)提交并同步至 GitHub，并记录在[更新日志](../CHANGELOG.md)。
