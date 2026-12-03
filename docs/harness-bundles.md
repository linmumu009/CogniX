# 随应用分发 CLI

Windows x64 版优先使用用户通过「智能体管理」安装的 CLI，其次查找安装目录 `resources/harnesses` 中的随包 CLI，最后检查系统里的对应命令。每个受 CogniX 管理的 CLI 的 `distribution.json` 记录实际版本、来源及校验值。在「智能体管理」中可重新检测。

## 使用者登录

CogniX 的「智能体管理」可以为兼容的 harness 配置模型供应商，也可在 Codex 下直接连接 ChatGPT 账号。下文的终端命令适用于希望沿用官方 CLI 个人配置的用户。桌面连接独立保存，操作流程见 [README](../README.md#添加模型供应商)。

未安装的 Gemini CLI、Qwen Code、Step Code 可在智能体管理中点击安装。CogniX 按固定版本下载官方发行文件，验证 SHA-256 和启动版本，再把 CLI 保存到当前用户的应用数据目录。Gemini 和 Qwen 使用对应 GitHub Release 的 SHA-256，Step Code 使用固定的归档摘要。安装需要网络，不需要在用户电脑上安装 npm 或 Rust。下载或校验失败时可以重试。

在 `CogniX.exe` 所在目录打开 PowerShell，按使用的 CLI 选一条运行。登录由上游 CLI 完成，随后可返回 CogniX 进行对话。

```powershell
.\resources\harnesses\login.ps1 codex
.\resources\harnesses\login.ps1 gemini
.\resources\harnesses\login.ps1 qwen
.\resources\harnesses\login.ps1 stepcode
```

Codex 和 Step Code 启动各自的 `login` 流程。Gemini CLI 打开交互界面完成认证。Qwen Code 打开后输入 `/auth`。使用系统安装的 CLI 时，在终端运行 `codex login`、`gemini`、`qwen` 或 `step login`。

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
