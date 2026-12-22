# 八个智能体的排队与引导

本次审计以 CogniX 0.47.0 之后的开发分支为基线。**普通待发消息优先保留在桌面，运行中引导按当前 CLI 实际开放的通道启用。** 写入管道、收到接受回执、模型读到输入有不同的时间点。按条删除只适用于仍由桌面持有的消息，不能用取消整轮来模拟撤回。

## 当前开发版怎么用

八个智能体共用输入框上方的待发列表。连接就绪后，按发送键可排入最多 20 条追问。只有当前轮成功并且连接未变化时，才按顺序自动发出下一条。未确认的引导会暂停整队，核对后可取回草稿或移除。

| 当前轮次 | 追问 | 运行中引导 |
| --- | --- | --- |
| Codex 支持 `turn/steer` | 桌面排队 | 支持文字 |
| Step Code 已确认原生队列 | 首条走原生，后续消息在桌面等待 | 可直接引导文字，模型和 CLI 都支持时还可从输入框带图 |
| [Claude Code](claude-guidance.md) 2.1.345、2.1.348、2.1.352、2.1.354 | 桌面排队 | 主任务调用工具时提交文字，核对原轮继续执行或结果中的消息标识 |
| [Qwen Code](qwen-guidance.md) 0.28.6、0.30.2-preview.0、0.30.3、0.30.5、0.30.6、0.30.9 | 桌面排队 | 交互式 ACP 在工具间隙拉取文字，核对同一轮后续请求 |
| [ZCode](zcode-guidance.md) 0.18.0 | 桌面排队 | 当前轮等待宿主回应时提交文字，核对原生入队和实际注入事件 |
| [DeepSeek Harness](deepseek-guidance.md) 0.2.3-alpha.3、0.3.0-rc.2 | 桌面排队 | 本轮插件就绪后可送文字，核对同一轮的领取和写入事件 |
| [Antigravity](antigravity-guidance.md) 1.5.28、1.6.1 | 桌面排队 | 生成窗口内追加文字，跟随新请求编号等待原任务完成 |
| [Gemini CLI](gemini-guidance.md)、Qwen Code 1.0 独立预览版，以及未确认原生能力的版本或运行方式 | 桌面排队 | 暂不开放 |

从列表转为「引导」限不带附件且不超过 8,000 字符的桌面待发文字。已交给 Step Code 的消息要等待原生回执，运行中不能逐条改动。

Claude Code、Qwen Code、ZCode、DeepSeek Harness 和 Antigravity 只在适用的交互轮次显示「引导」。点击后可继续写新草稿，原来的文字留在列表等待回执。Claude Code、Qwen Code 和 ZCode 等待 60 秒仍没机会提交，或提交前本轮已结束，显示「未送入本轮」。可取回、移除或手动改为追问。已交给 CLI 但无法确认结果时，显示「投递未确认」。两种状态都暂停自动续发，重启也不会自动重发。引导不能代替回答问题或审批工具。

## 发布渠道与原生能力

版本是本轮查询的快照。未见独立预览表示所查渠道没有给出另一套可核验的预览构建。终端快捷键、官方桌面交互和 CogniX 使用的控制协议分别核对。

| 智能体 | 发布渠道 | 原生队列与引导 | 撤回与附件边界 |
| --- | --- | --- | --- |
| Codex | [npm](https://registry.npmjs.org/@openai%2fcodex) latest 0.179.0，alpha 0.180.0-alpha.20 | [终端队列](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tui/src/chatwidget/input_queue.rs)与 [app-server](https://developers.openai.com/codex/app-server/) 分离。后者能向指定轮发送 `turn/steer` | 回执针对轮，未见按条撤销。[预览协议](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.20/codex-rs/app-server-protocol/schema/typescript/v2/TurnSteerParams.ts)能传多种输入，[原适配器](../desktop/chatgpt-turn.cjs)只启用文字引导 |
| Step Code | [官方清单](https://static-openapi.stepfun.com/stepcode/latest.json) 0.2.1，未见独立预览 | [RPC](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/docs/rpc.md#L80-L153) 提供 `steer` 和 `follow_up`，先消耗引导，随后续发 | `clear_queue` 清空两类待处理输入。[两种输入都能附图](../desktop/step-rpc.cjs)，须校验 CLI 与模型 |
| Qwen Code 0.x | [npm](https://registry.npmjs.org/@qwen-code%2fqwen-code) latest 0.30.9，preview 0.30.2-preview.0 | [稳定版](https://github.com/QwenLM/qwen-code/blob/v0.30.9/packages/acp-bridge/src/bridgeTypes.ts#L1943-L1968)及[预览版](https://github.com/QwenLM/qwen-code/blob/v0.30.2-preview.0/packages/acp-bridge/src/bridgeTypes.ts#L1871-L1884)都可在部分工具边界向宿主拉取输入 | 宿主持有时可撤回。协议含结构化媒体项，本次只验证文字 |
| Qwen Code 1.0 | [独立预览](../desktop/qwen-preview-release.json) 1.0.0-preview.2 | [新 ACP](https://github.com/QwenLM/qwen-code/blob/v1.0.0-preview.2/packages/cli/src/acp/acpServer.ts#L347-L399) 走独立消息提交逻辑，并发请求的结束时机受工具调用影响 | 不复用 0.x 扩展。新轮可按版本发图，未确认引导附图和按条撤回 |
| Claude Code | [npm](https://registry.npmjs.org/@anthropic-ai%2fclaude-code) stable 2.1.352，latest 与 next 均为 2.1.354 | [终端能排队](https://code.claude.com/docs/en/interactive-mode#queue-messages-while-claude-works)。[流式输入](https://platform.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)追加输入可能并入当前轮，也可能另起一轮 | [适配器](../desktop/claude-guidance.cjs)只在工具调用期间写入，独立回放不足以确认。普通新轮的图片能力单独判断 |
| DeepSeek Harness | [PyPI 运行包](https://pypi.org/project/deepseek-harness-runtime-bin/) 0.3.0rc2，[GitHub](https://github.com/deepseek-ai/deepseek-harness/releases) 0.3.0-rc.4，均为候选版 | [官方界面](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-conversation/src/client/queue/QueueDock.tsx#L134-L220)有队列与引导。[ACP](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/acp/acp/src/session.ts#L223-L229)拒绝同一会话的并发 prompt | [适配器](../desktop/deepseek-guidance.cjs)在 CLI 内调用原生 `agent.steer`，只送文字。未验证的发行包不加载插件 |
| ZCode | [桌面 4.0.0](https://github.com/zai-org/ZCode/releases/tag/v4.0.0) 内含 CLI 0.18.0，未见独立预览 | [官方 V4](https://github.com/zai-org/ZCode/blob/v4.0.0/docs/ui/chat-message-queue.md#L3-L68) 支持排队、引导。[旧协议](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts#L2268-L2289) 拒绝并发 `session/send` | [适配器](../desktop/zcode-guidance.cjs)对本轮文字引导使用 V4。等待 CLI 确认期间锁定这一项，普通追问继续由桌面管理 |
| Gemini CLI | [npm](https://registry.npmjs.org/@google%2fgemini-cli) latest 0.74.1，preview 0.75.0-preview.1 | [终端有实验性引导](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/docs/cli/model-steering.md)。[稳定版](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/cli/src/acp/acpSession.ts#L339-L343)及[预览版](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.1/packages/cli/src/acp/acpSession.ts#L339-L343) ACP 重发会中止当前请求 | 取消影响整轮。普通轮可送图或 PDF，不向活动轮重发 |
| Antigravity | [CLI 1.6.1](https://github.com/google-antigravity/antigravity-cli/releases)，未见独立预览 | [终端](https://antigravity.google/docs/cli/reference/)可选排队或立即引导。官方 [ACP 说明](https://antigravity.google/docs/ide/extensions/acp/)支持同会话追加 prompt 引导 | [适配器](../desktop/antigravity-guidance.cjs)仅在已验证的生成阶段投递文字。待批、问答和正文输出期间关闭入口。未验证登录账号路径 |

## 验证记录与可信度

Windows x64 使用独立配置和本地模拟服务，未调用付费模型。协议探测会暂缓首个回复，在同一个会话仍忙时提交带唯一标记的输入，检查返回 ID、结束原因以及后续请求中的用户消息。工具在隔离测试目录内运行。模型请求中出现标记只能证明输入到达，不能证明模型会遵从它。

新增的 Windows 适配器验证使用真实 CLI 和本机模拟服务。[Claude Code](../scripts/verify-claude-guidance.cjs) 覆盖上表 4 个版本、[Qwen Code 0.x](../scripts/verify-qwen-guidance.cjs) 覆盖 6 个版本、[ZCode](../scripts/verify-zcode-guidance.cjs) 覆盖 0.18.0。均验证了带工具时本轮送达，以及纯文字场景未送入时不追加新轮。[DeepSeek Harness](../scripts/verify-deepseek-guidance.cjs) 验证两版的四种协议、四种审批模式和会话恢复。[Antigravity](../scripts/verify-antigravity-guidance.cjs) 验证两版移交当前任务和最终回复。[Gemini CLI](../scripts/verify-gemini-guidance.cjs) 覆盖固定版、稳定版、预览版和 nightly，验证拒绝引导后原轮继续执行。[Mac 测试](../scripts/verify-mac-guidance.cjs)按架构下载并校验项目固定版本，另测 DeepSeek Harness 0.3.0-rc.2、Antigravity 1.6.1、Gemini CLI 0.74.1 和 0.75.0-preview.1。各版本分别在隔离目录中运行。

以下为原始协议探测和早期桌面联调记录。其中的并发提交用于判断协议边界，实际引导使用上表的受限投递条件。

| 验证层级 | 实测版本 | 观察 |
| --- | --- | --- |
| Windows 桌面联调 | Codex 0.117.0、Qwen Code 0.28.6、Step Code 0.1.8 | 用真实 CLI 和模拟服务验证桌面队列，另验证 Codex 和 Step Code 的原生引导。与新版协议探测分开记录 |
| Windows 适配器 | Codex 0.179.0、0.180.0-alpha.5 | 收到引导能力事件，指定活动轮的 `turn/steer` 成功，后续一次模型请求包含标记 |
| Windows 原生 RPC | Step Code 0.1.8 | [现有验证脚本](../scripts/verify-step-interactions.cjs)确认接受回执早于用户消息开始，引导早于续发，PNG、GIF、WebP 内容一致。清空后中止，已清除项未发往模型 |
| Windows 原生 ACP | Qwen 0.28.6、0.30.6、0.30.2-preview.0 | 首轮触发 `read_file` 后，CLI 请求 `craft/drainMidTurnQueue`。宿主返回一次标记，下一次请求出现用户消息，原轮正常结束。后两个版本另测纯文字轮，未收到拉取请求 |
| Windows 原生 ACP | Qwen 1.0.0-preview.2，归档 SHA-256 与项目固定值一致 | 纯文字并发时两个请求分别返回 `end_turn`。首轮调用 Read 时，后续请求读到了追加文字，35 秒内只收到首个请求的结束回执 |
| Windows 原生 stream-json | Claude 2.1.345、2.1.352 | 首轮纯文字场景收到两次 `result`。首轮调用 Read 时，后一次模型请求已含追加内容，只观察到一次 `result` |
| Windows 原生 ACP | Gemini 0.74.1、0.75.0-preview.1 | 第二次 `session/prompt` 让第一条返回 `cancelled`，第二条返回 `end_turn` |
| Windows 原生 ACP | DeepSeek Harness 0.3.0-rc.2 | 第二个请求被拒绝，错误码 `-32602`。第一条正常结束，模型只收到一轮 |
| 官方源码或文档 | 未取得对应运行包的其他版本 | 只作为实现依据。Antigravity 使用自定义模型对接本机模拟服务，未用 Google 账号实测 |

另用临时目录替换 Step Code 0.2.0 和 0.2.1 的探测未能取得 `get_state` 回执，无法据此判断二者的实际投递行为。Qwen 的 nightly 未作单独验证。macOS Apple 芯片和 Intel 共用这些控制接口，原始协议探测没有在两种 Mac 上逐项重复执行。跨平台桌面模拟测试与每个 CLI 的实机验证分别计数。

## 交付与恢复建议

- Codex 传入 `expectedTurnId`，只接纳对应活动轮的响应。Step Code 用 `queue_update`、`message_start` 及会话结束事件区分排队与送达。接受回执丢失时，不自动重发同一条内容。
- Qwen 0.x 由 CLI [主动拉取](https://github.com/QwenLM/qwen-code/blob/v0.30.9/packages/cli/src/acp-integration/session/Session.ts#L1395-L1453)。核对当前会话及可用的轮标识，只交付用户明确要求引导的消息。纯文本回包格式为 `{messages:[text]}`，没有拉取时保持桌面待发。`craft/midTurnSendNow` 仅用于提示尽快处理，不能当成投递确认。
- [ACP 的会话取消](https://agentclientprotocol.com/protocol/v1/prompt-turn)不能实现删除一条待发消息。禁止用通用的第二条 `session/prompt` 模拟所有智能体的引导。缺少可靠通道时等当前轮结束，再发下一轮。
- [常规附件校验](../renderer/conversation.js)和运行中引导分别判断。仅支持文字引导时，含图、文件或其他上下文的消息应完整留在队列，不静默剥离附件。切换模型、CLI 或会话后重新核对目标与附件支持情况。
