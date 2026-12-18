# 八个智能体的原生能力核对与使用说明

CogniX 0.44.0 · 2026-12-17

本文记录已发布的 0.44.0。0.45.0 的分支默认行为和手动压缩支持范围见[八个智能体的原生会话生命周期](session-lifecycle.md)。

CogniX 调用对应 CLI 执行模型请求、工具调用和原生续聊。CLI 自己的自动压缩、上下文选择和工具策略仍由它管理。桌面端负责传递模型声明、选择通信方式、显示请求和回传决定。命令行界面里的快捷操作、交互问答、计划、会话分支以及扩展管理，需要逐项对接。仅凭 CLI 启动成功或版本号无法确认这些能力。

## 逐项结果

下表是本轮检查过的样本和接口范围。没有独立发行渠道或没有可测样本的地方明确标出。相同版本号也可能因平台、登录状态、供应商和工作区信任配置而有差异。

| 智能体 | 稳定渠道或旧版样本 | 预览或其他渠道样本 | 已接入及仍有的限制 |
| --- | --- | --- | --- |
| Codex | 0.117.0、0.173.0、0.178.0 | 0.180.0-alpha.2 | Windows 四个样本验证了受限读写和续聊。后两条新版本路径支持原生分支和手动压缩。0.180.0-alpha.2 只开放已验证的交互请求入口，未从分支测试推断完全访问或自动批准。内置标签页读取仍受版本限制。 |
| DeepSeek Harness | 本轮没有独立稳定版样本 | 0.2.3-alpha.3、0.3.0-rc.2 | Messages、Chat Completions、Responses 和 Gemini 路径传入窗口和最大输出值，两个版本分别验证首轮和续聊。设置输出上限不能让模型获得超出服务端的额度。 |
| Claude Code | 2.1.345 | 最新版渠道 2.1.348 | 自定义 Messages 连接可选择更多内置工具。两个版本均对比了精简和增强模式，确认提问、接收答案及续聊。工具注册数随版本变化，未验证所有工具的任务效果。 |
| Qwen Code | 0.28.6、0.30.3、0.30.5 | 1.0.0-preview.2 | 四个样本均通过单选、多选回传测试。0.x 解析工具提问，1.x 解析 ACP 表单。0.30.5 补齐批准选项。预览版普通聊天在支持视觉的 Chat 和 Responses 连接上通过图片首发与续发。 |
| Gemini CLI | 0.71.1、0.74.0 | 0.75.0-preview.0 | 0.74.0 与该预览版可选计划模式。验证计划中拒绝普通文件写入、续聊、切回请求批准。原生待办有时仅报告数量，界面按实际事件展示。 |
| Step Code | 0.1.8、0.2.0 | 未取得单独预览样本 | 保留扩展交互。两个样本的内置 `clarify_user` 需要终端界面，桌面 RPC 不能完成。显示原问题和失败原因，0.1.8 取消已识别的无效确认。 |
| Antigravity | 1.5.31 | 未取得单独预览样本 | ACP 握手通过。新会话要求登录，本轮没有使用真实账号，登录后的提问和计划未验证。通用协议支持不能证明此客户端会发出相应事件。 |
| ZCode | CLI 0.18.0 | 未取得单独预览样本 | 保留已有问答通道，复用单选、多选和自填验证，回传 CLI 的原始选项值。已做协议回归，未用真实账号跑在线对话。产品包版本和内置 CLI 版本分别看待。 |

## 如何使用

### 让分支带上 Codex 自己保存的历史

点击回复下的分支按钮，仍直接打开新对话。默认使用最近最多四轮已完成问答的文字节选。在 Codex 0.178.0 或 0.180.0-alpha.2 的合格新分支上，首次发送前可选「改用 Codex 原生历史（含工具记录）」。点击同一位置可以切回。原生历史可能包含工具读到的文件内容，发送前应确认愿意在新线程中继续使用这些内容。

- 入口只出现在同一窗口刚创建的分支。要求来源是当前最新、已完成且具有原生轮次标识的回复，模型、已保存连接、连接修订和工作目录保持一致。纯 CLI 默认连接、旁聊、带附件、含敏感问答或曾登记浏览器工具的来源不开放。重载窗口后恢复文字节选。
- 首次发送时，主进程从来源记录取会话和轮次，核实返回的新 ID、来源 ID 和分叉位置，不重复拼接节选。原会话仍可独立续聊。来源变化或验证失败时停止本次原生操作。
- 在同样两个版本的普通、可续聊对话中，单独发送 `/compact`，也可以在输入框键入 `/comp` 选择命令。先移除附件和网页授权。压缩由 Codex 执行，CogniX 保留本地可读聊天，仅在原生事件确认后提示完成。自动压缩事件也会进入运行记录。

接口依据见 [Codex App Server](https://developers.openai.com/codex/app-server/)。Windows 短路径修复只对能够确认是同一目录的路径规范化，拒绝无法核对的重定向，不提高权限。其他沙箱错误仍需根据错误信息判断。

### 模型与工具

- **DeepSeek Harness** 在「模型设置」的模型参数里分别填写上下文窗口、最大输入和「最大输出 token 数」。输出上限不能超过窗口。模型目录可以提供这些值。原生 Messages 路径只知道窗口且窗口小于 512,000 token 时，用半窗作为输出预算，给输入留空间。其他适配路径缺省时沿用原生预算。其他智能体保留各自的输出设置。
- **Claude Code** 在 Anthropic Messages 连接的「Claude Code 模型分配」展开「启用更多 Claude Code 内置工具」。默认关闭。启用后使用 `--safe-mode` 与 `--strict-mcp-config`，不自动加载用户的项目钩子或 MCP 服务。配置变更会切换会话配置。测试时模型请求中的工具项由 3 个增至 15 个，实际清单依版本与设置而定。参见 [CLI 参数](https://code.claude.com/docs/en/cli-reference)和[交互问答](https://platform.claude.com/docs/en/agent-sdk/user-input)。
- **Qwen Code** 在智能体管理中独立安装 1.0.0-preview.2。选用 OpenAI Chat 或 OpenAI Responses，确认模型已声明支持图片。Windows 实测 32×32 PNG 可以随消息传给模型，CLI 可能自行缩放或压缩历史。原始 PDF、千问订阅、临时聊天及续聊 0.x 原会话仍请使用兼容的 0.x 版本。
- **Gemini CLI** 在支持的两个版本选择「计划模式」。文字和附件都走 ACP，当前会话未声明或拒绝该模式时停止发送。原生计划可写入专用计划区，不能把它当作系统只读沙箱。
- **扩展** 对已有管理适配以外、能辨认配置格式的 Codex、Qwen、Gemini 和 Step 0.x 版本，只列出本地声明。查看列表不会启动服务器、授权、执行助手或写入配置。只有原本支持管理的版本保留变更操作。Qwen 1.x 不读 0.x 的扩展档案。
- **交互** 问答和执行批准分别处理。选择某个答案不会自动授予命令权限。通用 ACP 表单按字段校验，选填项可跳过，无法安全显示的表单不自动作答。收到原生计划时按最新列表更新，缺失的计划明细不会由桌面补写。

## 下一步建议

在「桌面设置 → 快捷键与系统入口」分别打开 Codex、Claude Code、ZCode 或 Qwen Code 的「下一步建议」。四个开关默认关闭，已有的 Codex 偏好保持不变。普通文字对话中，手动发送消息后，空白输入框可能出现一条灰色建议。按 Tab 或点击输入框内的 Tab 按钮填入可编辑草稿，按 Esc 忽略。只在你主动发送后，建议才成为新的用户消息。

开启后，智能体可能向当前模型服务另发包含会话上下文的请求。即使忽略建议，也可能产生费用。Claude Code 还可能自行重试。回答下的用量不能视为完整账单。CogniX 不会把草稿交给建议接口，未采纳的文字只暂存在内存中。CLI 自身的日志和服务商的用量记录由各自管理。

- **Claude Code** 在主回复结束后等待原生建议事件。短会话、缓存条件不满足或智能体跳过时，输入框保持原样。
- **ZCode** 从第二轮起在原会话上请求空框预测。只显示原生判断可展示且置信度至少为 0.8 的第一条候选。输入中的草稿不会被补写。
- **Qwen Code** 在兼容的 0.x 版本中可选择「请求批准」「自动批准编辑」等交互模式。沿用 CLI 默认权限、显式拒绝、计划模式、千问订阅及斜杠命令均跳过。CogniX 不会为建议切换批准方式。使用独立的临时设置关闭预执行和工具缓存共享，保留原设置。若系统设置无法解析或临时文件无法写入，CogniX 跳过展示，CLI 仍按自身配置运行。部分旧版 CLI 此时可能自行请求建议。
- **Codex** 在输入框仍空闲时最多请求一次额外采样。
  在支持的版本上使用 [`thread/sample`](https://github.com/openai/codex/blob/88157066aad9ea246dda3a4c3e2efa13bf3cbc64/codex-rs/app-server/src/thread_sample.rs#L142-L231)。CogniX 提供预测指令，Codex 用已有会话的原生上下文生成一次独立结果。预测指令和未采纳的文字不写入正式对话。模型尝试调用工具、未返回有效文字、源轮次不匹配或超时都不显示建议。失败时不转为普通续聊。
- 临时聊天、侧聊、定时任务、压缩、排队发送和重试均跳过。带附件、已登记内置网页工具、含私密问答记录的会话也会跳过。已有草稿时不覆盖。切换对话、开始输入或关闭开关会丢弃迟到的结果，已发出的请求仍可能计费。

### 验证范围

在 Windows 上使用真实 CLI 和本机模拟模型，分别验证 Claude Code 2.1.345、ZCode 0.18.0、Qwen Code 0.28.6 和 Codex 0.173.0 的桌面预览、按 Tab 采纳及未采纳建议与聊天记录隔离。没有使用真实付费模型，未验证 macOS 或建议质量。

- Codex 0.173.0、0.178.0、0.180.0-alpha.2 通过桌面交互与续聊隔离验证。
- Claude Code 2.1.345、2.1.348、2.1.351 分别验证精简与增强模式，另测建议请求失败时仍交付正文。
- ZCode 0.18.0 跨进程续聊时会在正文完成后补发版本标记，预测使用请求发出前最新的会话版本。
- 下表五个 Qwen Code 0.x 版本均通过三轮续聊测试，确认有建议时不携带工具，正常关闭后不再为建议额外请求。1.0.0-preview.2 在相同用例中保持正常续聊。

### 八个智能体的下一句预测核查

2026-12-17 按能否在空白输入框中建议完整下一句话核对。CogniX 根据实际 CLI 版本启用建议，安装渠道只作为参考。没有单独预览版时，表内列出可核对的公开渠道。新版本需要单独核对建议协议，不影响 CLI 的安装和更新。

| 智能体 | 稳定版或其他公开样本 | 预览版或其他渠道 | 原生能力与接入判断 |
| --- | --- | --- | --- |
| Codex | 0.173.0、0.178.0 | 0.180.0-alpha.2 | 这三版的 [采样接口](https://github.com/openai/codex/blob/88157066aad9ea246dda3a4c3e2efa13bf3cbc64/codex-rs/app-server-protocol/src/protocol/v2/thread_sample.rs#L12-L59) 已验证。`thread/prediction/request` 在所查[稳定版](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server/src/message_processor.rs#L1650-L1652)和[预览版](https://github.com/openai/codex/blob/rust-v0.180.0-alpha.2/codex-rs/app-server/src/message_processor.rs#L1650-L1652)仍返回未实现。 |
| Claude Code | stable 2.1.345 | latest 2.1.351，另查 2.1.348，未见独立预览渠道 | [原生建议](https://code.claude.com/docs/en/interactive-mode#prompt-suggestions)已通过 `--prompt-suggestions` 和流式 JSON 启用。收到 `result` 后接收可选的 `prompt_suggestion`。短会话可能跳过。 |
| Qwen Code | 0.28.6、0.30.0、0.30.3、0.30.5 | npm preview 0.30.2-preview.0，另查 1.0.0-preview.2 | [0.x ACP](https://github.com/QwenLM/qwen-code/blob/v0.30.5/packages/cli/src/acp-integration/session/Session.ts#L6865-L7005) 已接收 `qwen/notify/session/prompt-suggestion`。参见[费用和预执行开关](https://github.com/QwenLM/qwen-code/blob/v0.30.5/docs/users/features/followup-suggestions.md)。[1.x 内部会话](https://github.com/QwenLM/qwen-code/blob/v1.0.0-preview.2/packages/cli/src/thread-manager/thread-session/query/sessionQueryRunner.ts#L1031-L1070)有 `prompt_suggestion`，当前 [ACP](https://github.com/QwenLM/qwen-code/blob/v1.0.0-preview.2/packages/cli/src/acp/acpSessionHost.ts#L250-L296) 和 [打印模式](https://github.com/QwenLM/qwen-code/blob/v1.0.0-preview.2/packages/cli/src/headless/headlessSession.ts#L742-L763)在本地模拟服务中均未收到建议。实测该发行包的 [`--sdk`](https://github.com/QwenLM/qwen-code/blob/v1.0.0-preview.2/packages/cli/src/sdk/sdkServer.ts) 也明确提示不支持，CogniX 不会另开会话替代。 |
| ZCode | 4.0.0 内置 CLI 0.18.0 | 未找到独立预览样本 | [v4/conversation/inputPrediction](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/input-prediction-handler.ts#L185-L206) 已接入空框预测，核对会话、请求 ID 和版本标记。空框至少两轮输入，会另发[预测请求](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/core/src/runtime/methods/input-prediction-sidecar.ts#L12-L28)。 |
| Gemini CLI | 0.71.1、0.74.0 | 0.75.0-preview.0 | [稳定版](https://github.com/google-gemini/gemini-cli/blob/v0.74.0/packages/cli/src/ui/hooks/usePromptCompletion.ts#L47)和[预览版](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.0/packages/cli/src/ui/hooks/usePromptCompletion.ts#L47-L114)有停用的草稿补全逻辑，需要已有输入。[ACP](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.0/packages/cli/src/acp/acpRpcDispatcher.ts#L180-L250)未见空框预测或独立采样。 |
| DeepSeek Harness | [所查发行渠道](https://pypi.org/project/deepseek-harness-runtime-bin/)未见正式版 | 0.2.3-alpha.3、0.3.0-rc.2、GitHub 0.3.0-rc.3 | [ACP](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/acp/acp/src/index.ts#L377-L395) 和 [headless](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/bundle/headless/README.md#L77-L79) 可发起正常任务，未找到同类预测接口。 |
| Step Code | 0.1.8、[0.2.0](https://static-openapi.stepfun.com/stepcode/latest.json) | 未找到独立预览样本 | [RPC 的 follow_up](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/docs/rpc.md#L102-L122) 将已给出的文本排入任务队列。两个 Windows 发行包静态检查均未发现常见预测方法。 |
| Antigravity CLI | 1.5.31、[1.5.32](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.32) | 未找到独立预览样本 | [ACP 分支](https://antigravity.google/docs/ide/extensions/acp/#sessions)仍可执行任务。[无界面运行](https://antigravity.google/docs/cli/headless/#permissions-in-headless-mode)也可能运行命令。未确认独立采样能力，未登录实测。 |

## 验证与边界

本轮使用 Windows 真实 CLI、独立临时档案、本地模拟模型和 Electron。验证重点是模型最终收到的请求、工具结果、权限边界和会话标识。没有调用真实付费模型，未在 Mac 上执行本轮测试。没有比较模型答题质量，也没有修改底层智能体的压缩算法。

开发复测先运行 `npm test`。以下脚本接收含对应 CLI 子目录和发行记录的 CogniX 专用目录，各版本分别执行。

| 脚本 | 重点 |
| --- | --- |
| [verify-codex-workspace.cjs](../scripts/verify-codex-workspace.cjs) | Windows 路径别名、同一会话续聊、工作区内写入与越界阻断 |
| [verify-codex-prediction.cjs](../scripts/verify-codex-prediction.cjs) | 隔离的 Electron 档案和本机模型服务，检查建议的展示、采纳、取消及续聊。可通过 `COGNIX_ELECTRON` 指定 Electron 程序，`COGNIX_PLAYWRIGHT_ROOT` 指向安装 Playwright 的项目目录 |
| [verify-qwen-prediction.cjs](../scripts/verify-qwen-prediction.cjs) | 分别指定受支持的 0.x 和 1.0 预览版目录，核对续聊、建议通知、额外请求及关闭开关 |
| [verify-codex-history.cjs](../scripts/verify-codex-history.cjs) | 原生分支携带前文，原线程不混入子线程消息，压缩后仍可续聊 |
| [verify-claude-tools.cjs](../scripts/verify-claude-tools.cjs) | 同一 CLI 的精简与增强模式、答案回到模型 |
| [verify-acp-questions.cjs](../scripts/verify-acp-questions.cjs) | 两代 Qwen 的单选与多选回传 |
| [verify-gemini-plan.cjs](../scripts/verify-gemini-plan.cjs) | 计划模式、阻止工作区文件写入和切回普通模式 |

[DeepSeek 协议测试](../scripts/verify-managed-agents.cjs)和[Qwen 预览版图片测试](../scripts/verify-qwen-preview.cjs)复用现有验证入口。发布前仍应在 macOS 两种架构复测，并对需要账号的工具完成授权后的验证。
