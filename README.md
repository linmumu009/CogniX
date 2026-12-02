# CogniX

CogniX 是一个用 Electron 和 Rust 构建的中文桌面对话工作台。可以为每段对话选择 Codex、Gemini CLI、Qwen Code 或 Step Code，并指定该 CLI 支持的模型。工具调用、模型请求和账户认证都由选中的官方 CLI 执行。

![CogniX 新对话界面](docs/preview.png)

后续按模块完善桌面体验。范围、当前进度及各部分的验收场景见[桌面功能总表](docs/desktop-feature-map.md)。

## 使用

Windows x64 便携版需要解压整个目录，然后打开 `CogniX.exe`。首次使用时，进入「智能体管理」查看 CLI 状态。可点击「获取官方 CLI」安装缺少的 Gemini CLI、Qwen Code 或 Step Code，再用「打开官方 CLI」按厂商的流程登录。实际能选择的模型取决于所用账户和提供方配置。

1. 新建对话，在输入框下方选择智能体。模型留空会沿用 CLI 配置，也可以填写账户可用的模型 ID。
2. 需要让智能体阅读项目时，点击右上方选择工作目录。只想讨论几份文件时，可以通过输入框的加号附上 UTF-8 文本或代码。每条消息最多 5 份，总计 256 KiB。
3. 输入消息并按 Enter 发送，Shift+Enter 换行。回复支持代码块、复制和停止生成。原生 CLI 的事件粒度决定文本是逐段出现还是在消息完成后出现。
4. 在已发消息下方点击「编辑消息」，或在回答下方点击「重试回复」。原版本会保留，可用消息旁的箭头切换并恢复该版本之后的对话。编辑或重试会以新 CLI 会话再次执行，使用该轮之前的文字节选。
5. 点击某条回答下方的「从这里继续」，预览即将带入的问答，再选智能体和模型。新对话首次发送时才会将预览里的文字交给所选 CLI。已有消息后在输入区更改智能体或模型，也可以选择带上问答或打开空白对话。原附件和原生会话 ID 留在原对话。
6. 通过侧栏恢复对话，或使用 Ctrl+K 搜索。当前版本可续接时优先使用其 CLI 会话 ID；切回已经在原生会话中被继续过的旧轮次时，会标明并带上最近最多四组成功问答的文字节选，每条至多 3,000 个字符。

对话记录保存在本机的 Electron 用户数据目录。新发送的文本附件也随消息保存在本机，以便在原对话中编辑或重试时重新发送。旧记录只有附件名称，编辑或重试前会提示确认。发送的消息和附件正文会交给所选 CLI，并依照该 CLI 的配置传给模型服务。各家 CLI 保留自己的登录态、工具权限与会话文件。

## 开发与验证

Windows x64 开发需要 Node.js 22 或更高版本、Rust stable 和 MSVC C++ 构建工具。应用层及 Rust 桥接不需要从 npm 或 crates.io 安装依赖。

```powershell
npm test
npm start
```

`npm start` 编译桥接程序，然后启动 Electron。首次启动会下载固定版本的 Windows 运行时并校验 SHA-256。在离线环境可以将 `COGNIX_ELECTRON_ZIP` 指向同版本的官方压缩包。[Electron v45.6.0 发布页](https://github.com/electron/electron/releases/tag/v45.6.0)

## 打包 Windows 版

```powershell
npm run bundle:harnesses
npm run package:win
```

输出位于 `dist/`，包括可执行目录和 ZIP 便携包。应用按用户在 CogniX 中安装的版本、随包版本、系统 PATH 的顺序查找 CLI。默认打包会检查四个官方 CLI 均已准备。传入 `--available` 可制作只包含已准备 CLI 的便携包，`--system-only` 可制作调用本机 CLI 的开发包。发行目录中的 `distribution.json` 记录实际内置的版本。官方来源及离线打包方法见[分发说明](docs/harness-bundles.md)。

## 项目结构

| 位置 | 职责 |
| --- | --- |
| `renderer/` | 对话、搜索、模型选择、Markdown、附件与生成状态 |
| `desktop/` | Electron 主进程、受限 preload 接口、窗口、文件选择与本地存储 |
| `native/` | Rust 进程管理、CLI 发现、取消与四种上游事件的适配 |
| `scripts/` | 运行时校验、CLI 准备和 Windows 打包 |

新增智能体时，应先确认上游提供的非交互输入、事件结构和会话恢复方式，再添加对应适配。现有命令及其接口依据见[桥接说明](native/README.md)。每次修改按[项目约定](AGENTS.md)提交并同步至 GitHub，并记录在[更新日志](CHANGELOG.md)。
