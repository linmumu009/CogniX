# ZCode 原生文字引导

CogniX 在普通桌面对话中支持 [ZCode 4.0.0](https://github.com/zai-org/ZCode/releases/tag/v4.0.0) 随附的 CLI 0.18.0。Windows x64、macOS Apple 芯片与 Intel 使用同一适配器。审计时[官方发行列表](https://github.com/zai-org/ZCode/releases)未见独立预览包。[开发分支对应 CLI 0.18.4](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/package.json#L1-L5) 只核查了[引导准入逻辑](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/packages/core/src/runtime/methods/prompt-admission.ts#L52-L121)。未验证版本继续使用桌面排队。

## 使用边界

- 点击「引导」后，CogniX 等待本轮主任务向桌面请求输入。若正等待你回答问题或确认操作，文字可以立即送入。你仍需单独回答或批准。引导不会代答、授权或中止工具。
- 若工具结束后才出现可用的请求，ZCode 可能在下一次模型请求之后才读取这条引导。纯文字回答可能直接结束。等待 60 秒或本轮结束仍没有机会送入时，文字保留为未发送。
- 已交给 CLI 但未确认消费时，标为投递未确认。请先核对当前回复和历史，再决定是否重发。原生确认表示文字已经进入本轮输入，无法保证模型一定采纳。
- 每次限一条最多 8,000 字符的普通文字。附件、以 `/` 或 `!` 开头的命令、已识别的本轮凭据、临时对话和压缩操作不走这条路径。

## 实现和依据

1. 每轮只发一次 [`session/send`](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts#L2267-L2289)。普通消息被接受且对应的 `turn.started` 到达后，桌面才开启引导。
2. [V4 sendText](https://github.com/zai-org/ZCode/blob/v4.0.0/packages/shared/src/zcode-protocol-v4/command.ts#L139-L149) 支持 `requestedDelivery: "guide"`，但未提供目标轮次条件。[会话空闲时可能直接进入新轮次](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/core/src/runtime/methods/prompt-admission.ts#L52-L121)。因此只在同轮问题、权限请求或[主任务读取回复语言](https://github.com/zai-org/ZCode/blob/v4.0.0/docs/i18n/agent-reply-language.md)等待桌面响应时发送一次 `v4/command`。不改语言设置，保留用户原先的权限决定。确认入队最多暂缓响应 1.2 秒，短于语言读取的 2 秒期限。
3. [命令回执可能只显示 queue](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/commands/handlers/session-flow.ts#L242-L301)。适配器核对命令回执和 `turn.steerQueued` 后立即放行宿主响应。仅在同一会话、同一轮收到 `turn.steerDrained` 且客户端、命令、队列项、正文、注入消息 ID 均匹配时确认送达。[ZCode 会把消费的引导追加到下一次模型请求](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/core/src/runtime/methods/turn-guide-drain.ts#L15-L50)。超过 120 秒仍未确认、意外断开或提前结束时，已投递文字不自动补发。

## 复现验证

运行 `node --test desktop/zcode-guidance.test.cjs desktop/zcode-acp-session.test.cjs` 可验证协议、并发操作、错误回执、超时、断开及既有分支和压缩流程。

准备开发环境的 Rust 桥和共享模块后，运行 `node scripts/verify-zcode-guidance.cjs "<受管 CLI 库目录>"`。目录中应有 `zcode/distribution.json` 和对应的 `zcode/resources`。脚本使用隔离临时档案与本机模拟模型，经过实际版本探测、Rust 桥、桌面适配器及官方 CLI，无需模型账号。

| Windows 真实 CLI 0.18.0 场景 | 模型请求数 | 各次请求中引导文字的出现次数 |
| --- | ---: | --- |
| 等待问答，测试明确取消问题 | 2 | 0、1 |
| 等待写文件权限，测试明确拒绝并确认未写入 | 2 | 0、1 |
| 读取文件，等待工具结束后的语言请求 | 3 | 0、0、1 |
| 纯文字结束，没有新的输入机会 | 1 | 0，明确未发送 |
