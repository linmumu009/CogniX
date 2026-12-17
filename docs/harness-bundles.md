# 按需下载和更新 CLI

从 0.36.0 起，Windows x64、macOS Apple 芯片和 Intel 默认包只带辅助 Node 和安装工具。首次配置或在输入框选择智能体后，点击「下载并安装」，也可以到「桌面设置 → 智能体管理」操作。启动或切换智能体不会自动下载。

下载的 CLI 存在当前档案的 `harnesses` 目录中，默认路径为 `%APPDATA%\CogniX\harnesses` 或 `~/Library/Application Support/CogniX/harnesses`。默认发行包仅使用受管副本。用户原来单独安装到 CogniX 的 CLI 可以继续使用，原先随旧包提供的 CLI 需要按需下载一次。

## 更改安装位置

从 0.41.0 起，Windows 安装版、便携版和两种 macOS 架构都可以在「桌面设置 → 智能体管理」查看本机安装目录、已安装数量和文件大小（含回滚版本）。单击「打开文件夹」在资源管理器或访达中查看。

1. 等待对话和更新结束，关闭独立 CLI 登录窗口。选择「更改位置」，指定本机可写的空文件夹，例如 D 盘新建的 CogniX-Agents。不要选择已有的 CLI 安装、应用目录或档案目录。
2. 核对目标位置和迁移大小后确认。目标磁盘需要能容纳一份完整副本。CogniX 校验每个文件的 SHA-256，成功切换后再清理旧副本。空间不足、校验失败或取消时继续使用原目录。
3. 后续下载、解包、更新和回滚使用新位置。选择「恢复默认」可将程序迁回当前档案的默认目录。独立登录档案仍在原目录的 .profiles 中，模型连接、聊天记录、偏好和资料库都留在当前用户档案内。请保留原档案目录。

安装位置仅在本机的当前档案生效，同一档案升级后沿用。磁盘断开或安装目录标记丢失时，将暂停使用该目录。优先重新连接原磁盘并重新检测。如果明确选择在磁盘离线时恢复默认，旧盘文件会保留，智能体需重新下载。

## CLI 分类与分发

分类依据是 CogniX 在本机实际启动的 CLI。模型 API、模型权重、登录的账号和通信协议有各自的使用条件。下表列出本版维护的 Windows 和 macOS 运行时。已有便携包的实际版本见其 `distribution.json`。

| 本机 CLI | 分类 | 官方源码和许可依据 | CogniX 默认分发 |
| --- | --- | --- | --- |
| Codex 0.173.0（`codex.exe`） | 开源 | [Rust CLI](https://github.com/openai/codex/tree/rust-v0.173.0/codex-rs) · [Apache-2.0](https://github.com/openai/codex/blob/rust-v0.173.0/LICENSE) | 仅用户主动安装 |
| Gemini CLI 0.71.1（`gemini`） | 开源 | [CLI 源码](https://github.com/google-gemini/gemini-cli/tree/v0.71.1/packages/cli) · [Apache-2.0](https://github.com/google-gemini/gemini-cli/blob/v0.71.1/LICENSE) | 仅用户主动安装 |
| Qwen Code 0.28.6（`qwen`） | 开源 | [CLI 源码](https://github.com/QwenLM/qwen-code/tree/v0.28.6/packages/cli) · [Apache-2.0](https://github.com/QwenLM/qwen-code/blob/v0.28.6/LICENSE) | 仅用户主动安装 |
| Step Code 0.1.8（`step.exe`） | 开源 | [Step Code 源码](https://github.com/stepfun-ai/Step-Code/tree/main/packages/coding-agent) · [许可说明](https://github.com/stepfun-ai/Step-Code/blob/main/LICENSE-STATUS.md)。第一方代码采用 MIT，保留 Pi 与第三方声明。 | 仅用户主动安装 |
| ZCode Agent CLI 0.18.0（`zcode.cjs app-server`） | 开源 | [ZCode 4.0.0 的 Agent CLI 源码](https://github.com/zai-org/ZCode/tree/v4.0.0/apps/zcode-cli) · [Apache-2.0](https://github.com/zai-org/ZCode/blob/v4.0.0/LICENSE) · [第三方声明](https://github.com/zai-org/ZCode/blob/v4.0.0/NOTICE.md) | 仅用户主动安装 |
| DeepSeek Harness 0.2.3-alpha.3 | 开源 | [DeepSeek 官方仓库与 MIT 许可](https://github.com/deepseek-ai/deepseek-harness) · [独立运行包](https://pypi.org/project/deepseek-harness-runtime-bin/) | 仅用户主动安装 |
| Claude Code 2.1.345 | 闭源 | [Anthropic 许可声明](https://github.com/anthropics/claude-code/blob/main/LICENSE.md) · [安装说明](https://code.claude.com/docs/en/setup) | 仅用户从官方源按需下载 |
| Antigravity 1.5.28（`agy.exe acp`） | 闭源 | [官方发行仓库](https://github.com/google-antigravity/antigravity-cli/tree/1.5.28)发布二进制、文档与示例，未提供该运行时的开源许可。[Google 使用条款](https://antigravity.google/terms/) | 仅用户主动安装 |

## 0.40.0 新增智能体

- DeepSeek Harness 以官方 PyPI 独立运行包为版本来源，按系统和架构核对文件名与 SHA-256，直接解包运行，无需安装 Python。目前该来源只有预览版，Mac 需要 macOS 14 或更新版本。可添加 DeepSeek (Messages) 连接，例如 `https://api.deepseek.com/anthropic/v1`。从 0.43.0 起，也可通过[官方自定义供应商接口](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md)使用 Chat Completions、Responses 和 Gemini API。详见[智能体与协议](user-guide.md#智能体与协议)。
- Claude Code 使用 Anthropic 的 Stable 和 Latest 发行通道，按官方清单核对 SHA-256。从 0.41.1 起，主站连接失败时改用 Anthropic 发布的对应平台 npm 包，核对包的 SHA-512 和已知的程序 SHA-256。校验失败会停止安装。点击「打开独立 CLI 登录」完成授权，或选择 Anthropic Messages 连接。API 连接与 CLI 登录使用不同的配置目录。Claude Code 的使用、账号和计费受 [Anthropic 条款](https://code.claude.com/docs/en/legal-and-compliance)约束。
- 两者均在 CogniX 内保持独立安装、会话和配置。普通项目对话可续聊，执行工具时以原生 CLI 实际发出的审批请求为准。DeepSeek Harness 0.2.3-alpha.3 和 0.3.0-rc.2 按启动配置设置文件读写范围。「请求批准」和「仅工作区」共用工作区沙箱，后者自动拒绝额外授权。「只读」和「完全访问权限」各使用独立的原生会话目录。切换范围时用最近的对话文字接续，避免恢复已固定的原生权限。Claude Code 支持请求批准、自动批准编辑和计划模式，以及图片输入。两者暂不支持临时聊天。

## 使用者登录

CogniX 的「桌面设置 → 模型设置」可添加 API 供应商、为 Codex 授权 ChatGPT 账号，或通过本机官方 Qwen 服务连接 Plus／Pro 订阅。下文的终端命令用于沿用官方 CLI 原有配置。桌面订阅连接有自己的档案，详见[操作说明](user-guide.md#使用-qwen-订阅运行-qwen-code)和[逐项授权依据](account-integrations.md)。

「智能体管理」分别提供官方更新、随此客户端验证的维护版本和恢复操作。更新只改变 CogniX 下次启动的 CLI。使用中的 CLI 要等本轮结束后再更新。

在 `CogniX.exe` 所在目录打开 PowerShell，按使用的 CLI 选一条运行。登录由上游 CLI 完成，随后可返回 CogniX 进行对话。

首次下载 Codex 推荐 0.117.0，支持内置标签读取和扩展管理。可单独选择 0.173.0 使用普通对话、续聊和批准。

重新安装同一版本会保留上一不同版本。若原 CLI 来自随包、npm 或 PATH，恢复前还会核对来源、路径和启动版本。旧记录缺少这些信息、原版本改变或无法启动时，当前受管版本会继续可用。

从智能体管理、首次配置或随包的 `login.ps1` 打开的登录窗口可以跨 CogniX 重启继续运行。要更新或恢复同一个 CLI，请先关闭这个窗口。Windows 和 macOS 会在进程退出时释放锁。通过外部系统终端自行启动的 CLI 由该终端管理。

```powershell
.\resources\harnesses\login.ps1 claude
.\resources\harnesses\login.ps1 codex
.\resources\harnesses\login.ps1 gemini
.\resources\harnesses\login.ps1 qwen
.\resources\harnesses\login.ps1 stepcode
```

Codex 和 Step Code 启动各自的 `login` 流程。Gemini CLI 打开交互界面完成认证。Qwen Code 打开后输入 `/auth`。使用系统安装的 CLI 时，在终端运行 `codex login`、`gemini`、`qwen` 或 `step login`。

## 官方更新与回退

1. 从 0.37.0 起，在「桌面设置 → 智能体管理」为每个 CLI 单独选择「稳定版」或「预览版」。切换时自动检查，可点击「检查官方更新」再次查询。CogniX 会记住已安装的渠道。没有当前平台的预览包时可切回稳定版。ZCode 同时列出产品发行号和其中的 Agent CLI 版本。
2. 未经 CogniX 兼容性验证的版本可自行安装。点击带有版本号的安装按钮后，会重新核对所选版本、适用于当前平台和架构的官方文件及其摘要。Codex 使用 npm 的 SHA-512，其余使用发布者的 SHA-256。下载、解包和启动检查均通过后才启用受管副本。安装时无需更新 CogniX，也不会运行全局 npm 安装。批准方式、思考强度和内置工具仍取决于本机适配层对该版本的支持。
3. 预览版可随时切换到官方稳定版，即使稳定版的版本号较低。如果有可恢复的版本，可以使用同一行的「恢复」。受管副本保存在用户档案内。回退到原随包或系统 CLI 时，必须仍能在记录的位置启动相同版本。换过便携包目录后，旧记录可能无法确认原随包版本，此时会保留当前受管版本。

Codex 预览版查询 npm 的 alpha 标签，Gemini CLI 查询 preview 标签。Qwen Code 另查官方 GitHub 的 1.x 预览发布。Step Code、Antigravity、ZCode 根据官方预发布记录和平台文件判断预览版是否可用。

**Qwen Code 1.0 Preview** 采用独立的原生程序和会话格式。使用 OpenAI Chat 或 OpenAI Responses 连接新建文本对话。CogniX 0.37.1 起可直接沿用百炼的 Responses 连接。从 CogniX 0.44.0 起，独立安装的 1.0.0-preview.2 可在普通聊天中向支持视觉的 Chat 或 Responses 模型发送图片。旧的 0.x 会话、千问订阅和 PDF 原件请切回兼容的 0.x 版本。切换不会转换或清除已有会话。开发者仍可使用 `npm run package:win -- --qwen-preview` 制作专用离线便携包。

**维护适配清单。** 对同一安装格式的新版本，在目标平台上核对官方文件和摘要，并用现有适配层验证启动、基本对话及原生续聊。验证通过后可单独更新 `main` 的 `desktop/harness-releases.json`，保留匹配的 `adapterContract`，更新版本、官方 URL 和摘要。Windows 使用顶层字段，Mac 使用每项的 `macos` 字段和 `arm64`、`x64` 两个校验值。ZCode 还须记录外层 `releaseVersion`。清单为对应版本提供兼容性标记。未收录的发行版依然从官方渠道获取下载地址和摘要。如果发布者更换打包格式、协议或命令参数，请先调整并验证适配层。线上清单无法添加任意下载主机或启用尚未验证的交互能力。

**Windows 复验。** 将 `COGNIX_PLAYWRIGHT_ROOT` 指向装有 Playwright 的目录，`COGNIX_REVIEW_EXE` 指向新解压的 `CogniX.exe`。

- 运行 `node scripts/verify-portable-upgrade.cjs "<前一便携版的 CogniX.exe>" "<已安装的 harnesses 目录>"`。前一包须含 Step Code 并支持独立安装。脚本只复制 Antigravity 与 ZCode 的程序，使用新建的测试档案和本地模型服务。可额外用 `COGNIX_LEGACY_EXE` 指向 0.33.0，验证旧版保存的字号、资料和项目。
- 运行 `node scripts/verify-cli-maintenance.cjs --official-update`。脚本查询、下载并恢复 Codex，再用维护版本 0.173.0 检查续聊与审批。
- 运行 `node scripts/verify-qwen-preview.cjs "<CogniX.exe 的路径>" --managed`。脚本用独立临时档案下载 Qwen 预览版与稳定版，检查新对话、取消、续聊、渠道切换及回退。

## 独立安装 Antigravity 与 ZCode

在 Windows 或 macOS 的「桌面设置 → 智能体管理」点击「下载并安装」。CogniX 从发布者下载固定版本，校验 SHA-256，确认 CLI 能启动后再启用。程序、配置、登录和原生会话均存放在 CogniX 用户数据目录，重装程序保留独立配置。

| CLI | Windows 验证版本 | 官方发行来源 |
| --- | --- | --- |
| Antigravity | 1.5.28 | [Google 官方 Windows CLI ZIP](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.28)。通过 [官方 ACP](https://antigravity.google/docs/ide/extensions/acp/) 接入。 |
| ZCode Agent CLI | 0.18.0 | 从 [ZCode 4.0.0 官方 Windows x64 发行文件](https://github.com/zai-org/ZCode/releases/tag/v4.0.0)提取 Agent CLI、相应配置和声明，复用 CogniX 随包 Node。ZCode 全量安装程序不执行。 |

Mac 从同一版本的 Antigravity tar.gz 或 ZCode ZIP 提取所选架构的 CLI，ZCode 只保留 Agent CLI、供应商配置和声明。

首次安装后，在该行点击「打开独立 CLI 登录」。Antigravity 的官方运行时把本次登录保存在专用文件中。两者的用户数据保存在 `harnesses/.profiles` 下各自的目录，不复用旧版手动指定的 CLI 和它们的原生会话。CogniX 保留已有的聊天内容。普通聊天支持原生续聊和单次工具审批，Antigravity 也可通过 ACP 发送原图。

要复验智能体设置，可在 Windows x64 运行 `node scripts/verify-agent-settings.cjs "<已有安装的 harnesses 目录>"`。脚本使用临时档案，仅从指定目录复制两个 CLI 的程序文件，不读取独立账号和会话。它先检查全新用户，再验证已有安装、CLI 暂时不可用和重启后恢复偏好。用 `COGNIX_PLAYWRIGHT_ROOT` 指定已安装 Playwright 的项目，用 `COGNIX_REVIEW_EXE` 可对便携版执行同样的检查。

## 可选的 Windows 离线包

在 Windows x64 构建机上安装 Node.js 22+、npm、Rust 工具链和 MSVC。构建机需要能访问 npm、GitHub 以及 StepFun 的官方下载地址。

```powershell
npm run bundle:harnesses
npm run package:win -- --offline
```

默认发行包无需运行上述命令，直接运行 `npm run package:win:installer` 即可。要只准备部分 CLI，可以指定 ID 并传 `--available` 打包。例如 `npm run bundle:harnesses -- --only codex,qwen`。工具按 CLI 更新 `build/harnesses`。Windows 打包只收录允许随包的四项中已准备的 CLI 及其依赖、启动器、Node 与许可文件。即使缓存中留有 Antigravity、ZCode 或独立账号目录，也不会纳入便携包。

| ID | 默认获取的发行版 | 上游项目与许可证 |
| --- | --- | --- |
| codex | npm `@openai/codex@0.173.0`，带 Windows 原生组件 | [OpenAI Codex](https://github.com/openai/codex)，Apache-2.0 |
| gemini | npm `@google/gemini-cli@0.71.1` | [Gemini CLI](https://github.com/google-gemini/gemini-cli)，Apache-2.0 |
| qwen | npm `@qwen-code/qwen-code@0.28.6` | [Qwen Code](https://github.com/QwenLM/qwen-code)，Apache-2.0 |
| stepcode | StepFun 发布的 `0.1.8` Windows x64 压缩包，按 SHA-256 校验 | [Step Code](https://github.com/stepfun-ai/Step-Code)，第一方代码 MIT，附带组件见 [LICENSE-STATUS](https://github.com/stepfun-ai/Step-Code/blob/main/LICENSE-STATUS.md) |

三个 npm 入口从包自身的 `bin` 字段解析。构建时保存 npm 锁文件并保留依赖目录。Step Code 使用原生 `step.exe`。打包前从隔离的 PATH 执行每个 CLI 的 `--version`，并检查 Gemini CLI 支持 `stream-json`。实际模型调用还需要对应提供方的凭据与网络访问。

## 使用已有的官方发行文件

离线构建可从明确指定的发行文件导入。在 `build/local-input.json` 记录构建机路径，使用 `npm run bundle:harnesses -- --input build/local-input.json --only codex`。下面用示例路径表示已核对版本和来源的 Node 与上游 npm 安装目录。npm 目录需要包含运行所需的依赖。

```json
{
  "node": "D:/vendor/node/node.exe",
  "nodeLicense": "D:/vendor/node/LICENSE",
  "codex": {
    "package": "D:/vendor/node_modules/@openai/codex",
    "license": "D:/vendor/codex-notices/LICENSE",
    "notices": ["D:/vendor/codex-notices/NOTICE"]
  }
}
```

对 Step Code 可使用 `"stepcode": {"zip":"D:/vendor/step-0.1.8-windows-x64.zip","notices":["D:/vendor/step-notices/LICENSE","D:/vendor/step-notices/NOTICE","D:/vendor/step-notices/THIRD_PARTY_NOTICES.md"]}`。提供本地 ZIP 时执行相同的 SHA-256 检查。

如果上游发行单文件 JavaScript 或可执行程序，可在对应 ID 下提供 `file`、`version`、`url`、`license`、可选的 `companions` 与 `notices`。文件必须来自上游，附属文件应保持相对于入口的布局。只传构建产物路径，配置和登录数据由 CLI 在终端用户账户下管理。
