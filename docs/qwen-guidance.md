# Qwen Code 的本轮引导

在正常交互对话中点击「引导」后，CogniX 会等待 Qwen 在工具执行间隙主动取走这一条文字。纯文字回复可能全程没有拉取机会。普通排队消息仍由桌面端管理。

| 版本 | 行为 |
| --- | --- |
| 0.28.6、0.30.3、0.30.5、0.30.6、0.30.9 | 支持工具间隙引导 |
| 0.30.2-preview.0 | 同上 |
| 1.0.0-preview.2、未验证版本、握手版本不一致 | 保留桌面排队 |

## 交付边界

- 本地版本与 ACP 握手版本须一致。只在当前会话的前台请求开始后启用，忽略历史回放、子智能体、压缩、斜杠命令和非交互任务。
- 适用于「请求批准」、自动编辑、自动批准或跳过批准的交互式 ACP 通道。计划模式、非交互默认模式和订阅通道继续使用桌面排队。以 `!` 开头的命令和含已识别连接凭据的文字不会送入引导通道。
- 一次只接受一条普通文字，最多 8,000 字符，不含附件、斜杠命令和 `@session:` 会话引用。只响应同一会话的 `craft/drainMidTurnQueue`，如有 `promptId` 还须与当前轮次一致。重复拉取不会重复交付。协议见 [0.30.9](https://github.com/QwenLM/qwen-code/blob/v0.30.9/packages/acp-bridge/src/bridgeTypes.ts#L1943-L1974) 和 [0.30.2-preview.0](https://github.com/QwenLM/qwen-code/blob/v0.30.2-preview.0/packages/acp-bridge/src/bridgeTypes.ts#L1871-L1884)。
- [Qwen 主动拉取](https://github.com/QwenLM/qwen-code/blob/v0.30.9/packages/cli/src/acp-integration/session/Session.ts#L10109-L10203)后，等待同一前台轮次出现新的执行 ID 才确认交接。协议没有逐条模型回执，无法承诺模型一定遵从。CogniX 不调用可能[中断当前执行](https://github.com/QwenLM/qwen-code/blob/v0.30.9/packages/cli/src/acp-integration/session/Session.ts#L3470-L3482)的强制发送接口。
- 60 秒超时、结束、取消或断连时，未被拉取的消息标记为未发送。已经拉取但没有后续请求，或出现[输入策略拦截提示](https://github.com/QwenLM/qwen-code/blob/v0.30.9/packages/cli/src/acp-integration/session/Session.ts#L10515-L10669)时，标记为送达未确认，不自动重发。

## 独立预览版与实测

1.0.0-preview.2 的 [ACP 入口](https://github.com/QwenLM/qwen-code/blob/v1.0.0-preview.2/packages/cli/src/acp/acpServer.ts#L347-L410)给每条 `session/prompt` 建立[独立的请求生命周期](https://github.com/QwenLM/qwen-code/blob/v1.0.0-preview.2/packages/cli/src/acp/acpSessionHost.ts#L247-L274)，没有通过 `_meta` 限定当前轮次的引导接口。`session/cancel` 还会取消待处理请求。

Windows x64 隔离测试中，在 Write 审批挂起时追加第二个 `session/prompt`，等待 3.5 秒，分别拒绝和允许一次。两次模拟模型都收到了追加文字，但 35 秒内只有首个请求返回 `end_turn`，关闭输入后第二个才返回 `cancelled`。据此保留桌面排队，避免误重发。

Windows 上用上表各版真实 CLI、隔离档案和本地模拟模型复验。六个 0.x 版本均验证了纯文本未拉取、恢复同一会话及工具后仅注入一次，独立预览版验证不启用 0.x 通道。Windows 与 macOS 共用协议测试。可在项目根目录运行 `node --test desktop/qwen-guidance.test.cjs`，真实 CLI 验证使用 `node scripts/verify-qwen-guidance.cjs <包含 qwen/distribution.json 的安装库目录> [...]`。
