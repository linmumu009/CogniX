# CogniX CLI bridge

Electron 为每轮请求启动一个 Rust 进程。Rust 选择官方 CLI，设置工作目录并管理进程树。普通 CLI 模式从标准输入读取提示词，Electron 将 CLI 事件转换为文本、工具活动、会话 ID 和错误。Codex 的 ChatGPT 账号连接使用下表中的 app-server 协议。

| Harness | 命令与传输 | 有会话 ID 时 | 用户可见文本 |
| --- | --- | --- | --- |
| Codex · ChatGPT 账号 | `codex app-server` 的 stdio JSON-RPC，依次初始化、启动线程和轮次 | `thread/resume` 后执行 `turn/start` | 消息增量和已完成的助手消息 |
| Codex | `codex exec --json --skip-git-repo-check -` | `exec resume --json --skip-git-repo-check <id> -` | 完成的助手消息 |
| Gemini CLI | `gemini --output-format stream-json`，通过管道输入 | `--resume <id>` | 助手消息分块 |
| Qwen Code | `qwen --output-format stream-json`，通过管道输入 | `--resume <id>` | 完整的助手消息文本块 |
| Step Code | `step --mode json`，通过管道输入 | `--session <id>` | 文本增量或完成的助手消息 |

原生 CLI 路线接受可选的 `--model <id>`。留空时采用 CLI 当前配置。桌面模型连接由主进程校验协议、提供商地址和所选模型，再交给对应的官方 CLI。ChatGPT 授权的目标固定为 OpenAI Responses，app-server 每轮使用当前账号的有效访问令牌。CogniX 仅采用明确返回的会话 ID 继续对话。Step Code 需要输出包含该 ID 的会话头才能使用原生恢复。

对于可识别的写入工具，Electron 在成功事件后核对产物路径。Codex 使用完成的文件变更项，其他适配器按调用编号配对写文件请求与成功结果。CLI 通过 shell 生成文件时，可以在回答中给出工作目录内的 Markdown 文件链接；Windows 桌面会与本轮目录变动核对。工具也可按需创建环境变量 `COGNIX_OUTPUT_DIR` 指定的本轮交付目录并写入成果。每轮最多登记 64 个文件。

Codex 的新回合与恢复回合均可重复传入 `--image <绝对路径>`，每轮最多五张。Electron 从用户确认的附件快照生成本轮临时文件，Rust 将每个文件作为独立参数传给 Codex，文字仍走标准输入。回合结束或取消后清理临时目录。其他三个适配器目前接收文本附件及文档提取结果。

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
