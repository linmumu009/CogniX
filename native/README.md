# CogniX CLI bridge

Electron 为每轮请求启动一个 Rust 进程。Rust 选择官方 CLI，设置工作目录并管理进程树。普通 CLI 模式从标准输入读取提示词。Electron 将 CLI 事件转换为助手文本、工具步骤、输出、会话 ID 和错误。

扩展管理复用同一套 CLI 定位。Codex 通过独立的 app-server 读取目录和管理 MCP、技能及插件。其他 CLI 的原生包操作通过 `extension-cli --harness <id>` 调用。Rust 按智能体限定支持的管理子命令，直接传递参数，在 Windows 上用独立作业对象管理子进程。管理进程使用当前连接的配置目录，模型密钥和 ChatGPT 访问令牌只在推理路径上提供。

| Harness | 命令与传输 | 有会话 ID 时 | 用户可见文本 |
| --- | --- | --- | --- |
| Codex 0.117.0 桌面对话、Codex 的 ChatGPT 账号连接 | `codex app-server` 的 stdio JSON-RPC，依次初始化、启动线程和轮次 | `thread/resume` 后执行 `turn/start` | 消息增量和已完成的助手消息 |
| Codex 其他版本的 CLI／自定义供应商对话、自定义连接模型测试 | `codex exec --json --skip-git-repo-check -` | `exec resume --json --skip-git-repo-check <id> -` | 完成的助手消息 |
| Gemini CLI | `gemini --output-format stream-json`，通过管道输入 | `--resume <id>` | 助手消息分块 |
| Qwen Code | `qwen --output-format stream-json`，通过管道输入 | `--resume <id>` | 助手消息文本块与原生 `/goal` 的目标状态 |
| Step Code | `step --mode json`，通过管道输入 | `--session <id>` | 文本增量或完成的助手消息 |

Codex 的实时检索与显式关闭分别使用 `web_search=live`、`web_search=disabled`。对 app-server，主进程在本轮的 `thread/start` 或 `thread/resume` 上传入配置。对 exec，Rust 桥接接受 `--web-search live` 或 `--web-search disabled`；省略时沿用 CLI 设置。0.117.0 的新线程还会登记 `cognix_read_page` 客户端工具。每次读取或页内定位都要通过主进程对本轮所选标签与当前授权的检查。MCP 的启停沿用对应连接的原生配置。

原生 CLI 路线接受可选的 `--model <id>`。留空时采用 CLI 当前配置。桌面模型连接由主进程校验协议、提供商地址和所选模型，再交给对应的官方 CLI。ChatGPT 授权的目标固定为 OpenAI Responses，app-server 每轮使用当前账号的有效访问令牌。CogniX 仅采用明确返回的会话 ID 继续对话。Step Code 需要输出包含该 ID 的会话头才能使用原生恢复。

选定推理强度后，Codex exec 使用原生的 `model_reasoning_effort`，app-server 使用 `turn/start.effort`，Step Code 使用 `--thinking`。Qwen Code 读取本次进程的设置文件，保留更高优先级的管理策略。Gemini CLI 0.71.1 使用自身默认值。受管 CLI 更新时，`verify-cli <id>` 可在切回随包或系统版本前验证候选程序能够启动。

已核实版本的 app-server 支持 `turn/steer`、`turn/interrupt`、单次命令与文件修改审批，以及补充回答。文件和网络权限请求会显示完整范围，允许后在本轮有效。CLI 提供的计划、工具输出和子任务状态均可回看。Qwen 的持续目标保存在其原生会话里，桌面解码 `goal_state` 的状态、目标说明、消耗及暂停原因。

在 Codex 0.117.0，CogniX 初始化时声明 `capabilities.experimentalApi=true`，以接收可用决策和额外权限等扩展字段。默认模式的补充回答由 `features.default_mode_request_user_input=true` 启用。已用该版 CLI 验证，关闭 experimentalApi 后，开启这一功能仍能收到问题并将答案传回模型。标为私密的回答会交给官方 CLI，桌面任务记录会遮盖已知私密值和已配置的供应商密钥。官方 CLI 单独管理其原生会话文件。

对于可识别的写入工具，Electron 在成功事件后核对产物路径。Codex 使用完成的文件变更项，其他适配器按调用编号配对写文件请求与成功结果。CLI 通过 shell 生成文件时，可以在回答中给出工作目录内的 Markdown 文件链接。Windows 桌面会与本轮目录变动核对。工具也可按需创建环境变量 `COGNIX_OUTPUT_DIR` 指定的本轮交付目录并写入成果。每轮最多登记 64 个文件。

Codex 的新回合与恢复回合每轮最多接收五张图片。Electron 从用户确认的附件快照生成本轮临时文件，app-server 通过 `localImage` 输入传递每份图片，exec 模式为每份图片添加一个 `--image <绝对路径>` 参数。回合结束或取消后清理临时目录。其他三个适配器目前接收文本附件及文档提取结果。

## 运行和验证

在项目根目录执行：

```powershell
cargo test --manifest-path native/Cargo.toml
cargo build --release --manifest-path native/Cargo.toml
node --test native/events.test.cjs native/bridge.test.cjs
.\native\target\release\cognix-bridge.exe probe
```

`probe` 返回 `{harnesses:[{id,available,detail}]}`。先查找连接管理器安装到用户目录的 CLI，然后查找发行包和系统 PATH。用户安装版本优先，因此可以单独升级已随包提供的工具。按 CLI 独立发布的 `<id>/launch.cjs` 入口可以复用发行包中的 Node。Windows 上识别原生程序与官方 npm 包，直接通过 Node 加载包声明的入口。Gemini CLI 还会检查帮助信息中是否存在流式输出与恢复会话选项。检测成功表明本机可定位该工具，服务端账号和网络状态在发送时检查。

`run --harness <id> [--model <model>] [--session <id>]` 通过 stdout 发送逐行 JSON，原始供应商事件包装成 `{type:"record",line}`。退出时发送 `{type:"done"}` 或 `{type:"error",text}`。解码器验证最终退出状态及助手文本，错误不会产生成功标记。单条上游事件的大小限制为 8 MiB。Windows 每个回合在创建 CLI 前绑定专用 Job Object，结束桥接程序后 Windows 自动终止其 CLI 与后代进程。Unix 由 Electron 结束对应进程组。

## 上游接口

- [Codex 非交互接口](https://developers.openai.com/codex/noninteractive/)
- [Gemini CLI 非交互输出](https://geminicli.com/docs/cli/headless/)及[会话参数](https://geminicli.com/docs/cli/cli-reference/)
- [Qwen Code 非交互接口](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)
- [Step Code CLI 参数](https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/usage.md)及[JSON 事件](https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/json.md)

## 从桌面打开登录终端

用户点击登录后，Electron 运行 `login --harness <id>`。Windows 桥接进程打开可交互的控制台并将其输入输出直接连接到官方 CLI。Codex 使用 `codex login`，其他三个 CLI 打开自身的交互界面，用户可在其中执行 `/login`。桌面端通过 `ready` 握手确认 CLI 进程已经启动，账号验证结果由官方 CLI 显示。

## 工作区终端

每个集成终端使用自己的 `terminal-host` 桥接进程。Windows Job Object 管理 PTY 宿主、Shell 和派生进程。宿主用 node-pty 连接 Windows ConPTY，把输入、大小调整、输出和最终退出状态交给 Electron。xterm.js 显示终端，面板或窗口的关闭不会结束后台命令。停止会话或退出 CogniX 会结束该进程组。
