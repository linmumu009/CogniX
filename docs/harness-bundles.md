# 随应用分发 CLI

Windows x64 版优先使用用户通过「智能体管理」安装的 CLI，其次查找安装目录 `resources/harnesses` 中的随包 CLI，最后检查系统里的对应命令。每个受 CogniX 管理的 CLI 的 `distribution.json` 记录实际版本、来源及校验值。在「智能体管理」中可重新检测。

## 使用者登录

CogniX 的「桌面设置 → 模型设置」可添加 API 供应商，也可选择内置的 ChatGPT 供应商，为 Codex 登录账号。下文的终端命令适用于希望沿用官方 CLI 个人配置的用户。桌面连接独立保存，操作流程见 [README](../README.md#添加模型供应商)。

在「智能体管理」中可为四个 CLI 单独安装或更新。管理面板显示正在使用的版本和本版 CogniX 验证的官方维护版本。下载地址、版本及固定摘要记录在[维护清单](../desktop/harness-releases.json)。Codex 校验 Windows x64 npm 包的 SHA-512，另外三家校验 SHA-256。安装器在暂存目录中检查版本、启动和所需命令参数，通过后才切换。用户可以重试失败的安装，或恢复上一受管版本；首次覆盖随包或系统 CLI 后可恢复原来源。用户配置、模型凭据及对话存储在独立目录。使用中的 CLI 要等本轮结束后再更新。

在 `CogniX.exe` 所在目录打开 PowerShell，按使用的 CLI 选一条运行。登录由上游 CLI 完成，随后可返回 CogniX 进行对话。

0.20.0 Windows x64 便携包保留 Codex 0.117.0 及已验证的内置标签、审批和运行中交互。可按需更新到 0.173.0 使用普通对话和会话恢复。这些版本均从独立测试档验证。下表是从头准备 CLI 时使用的版本，已有便携包的实际内置版本可查看根目录的 `distribution.json`。

重新安装同一版本会保留上一不同版本。若原 CLI 来自随包、npm 或 PATH，恢复前还会核对来源、路径和启动版本。旧记录缺少这些信息、原版本改变或无法启动时，当前受管版本会继续可用。

从智能体管理、首次配置或随包的 `login.ps1` 打开的登录窗口可以跨 CogniX 重启继续运行。要更新或恢复同一个 CLI，请先关闭这个窗口。Windows 会在进程退出时释放锁。通过外部系统终端自行启动的 CLI 由该终端管理。

```powershell
.\resources\harnesses\login.ps1 codex
.\resources\harnesses\login.ps1 gemini
.\resources\harnesses\login.ps1 qwen
.\resources\harnesses\login.ps1 stepcode
```

Codex 和 Step Code 启动各自的 `login` 流程。Gemini CLI 打开交互界面完成认证。Qwen Code 打开后输入 `/auth`。使用系统安装的 CLI 时，在终端运行 `codex login`、`gemini`、`qwen` 或 `step login`。

## 本机 Antigravity 与 ZCode

这两个 CLI 由用户安装和更新。CogniX 从系统 PATH 查找 `agy.exe` 和 `zcode.exe`。也可以在「桌面设置 → 智能体管理」点「选择本机 CLI」。

| CLI | Windows 验证版本 | 可选择的本机文件 |
| --- | --- | --- |
| Antigravity | 1.5.28 | 官方 `agy.exe` 或下载包中的 `antigravity.exe`。通过 [Antigravity 支持的 ACP](https://antigravity.google/docs/ide/extensions/acp/) 接入。 |
| ZCode | 0.18.4 | 官方 CLI 可执行文件，或 ZCode 桌面安装目录中的 `resources/glm/zcode.cjs`。使用 `.cjs` 时需要 Node.js，便携版可使用随包 Node。CogniX 保留该入口对相邻官方资源的引用。详见 [ZCode Agent Server 协议](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/design/v2/zcode-protocol-agent-server.md)。 |

文件被识别后，使用该行的登录按钮完成官方认证。普通聊天支持原生会话恢复和单次工具审批。Antigravity 可通过 ACP 发送原图。两者的模型与供应商配置由官方 CLI 管理，CogniX 发行包内置的四种 CLI 见下一节。

## 构建 Windows 发行包

在 Windows x64 构建机上安装 Node.js 22+、npm、Rust 工具链和 MSVC。构建机需要能访问 npm、GitHub 以及 StepFun 的官方下载地址。

```powershell
npm run bundle:harnesses
npm run package:win
```

要只分发部分 CLI，可以指定 ID。例如 `npm run bundle:harnesses -- --only codex,qwen`。工具按 CLI 更新 `build/harnesses`。已有的其他 CLI 会被保留。打包程序将准备好的目录连同 Node、厂商依赖及许可文件一起复制到安装目录。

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
