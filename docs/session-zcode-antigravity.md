# ZCode 与 Antigravity 的原生会话

2026-12-18 核查。测试使用 Windows x64 的隔离目录。ZCode 接入本机模拟模型，Antigravity 仅测试未登录的官方进程和模拟协议。未使用用户账号、聊天记录或付费密钥，未在 macOS 复测。

| 会话操作 | ZCode CLI 0.18.0 | Antigravity CLI 1.5.28、1.5.31、1.6.0 |
| --- | --- | --- |
| 续聊 | `session/resume` 后订阅指定会话 | 优先 `session/resume`，必要时 `session/load`，忽略回放 |
| 分支 | `session/fork` 按助手消息 ID 定位，可选历史回复 | 仅对仍可续聊的最新回复调用已声明的 `session/fork` |
| 模型切换 | `session/setModel`，核对返回的会话和模型 | 按会话声明使用 `session/set_config_option` 或 `session/set_model`，拒绝明确不符的回执 |
| 手动压缩 | `session/compact`，校验命令回执、压缩边界和本轮完成事件 | 未接入。ACP 上的 `session/compact` 返回方法不存在 |
| 回滚 | 不改写原记录，也不回退文件 | ACP 上的 `session/rewind`、`session/rollback` 均返回方法不存在 |

## ZCode

[官方发行版 4.0.0](https://github.com/zai-org/ZCode/releases/tag/v4.0.0) 内含 CLI 0.18.0。核查时[发行列表](https://github.com/zai-org/ZCode/releases)未提供独立预览包。另参考 [ZCode 4.2.0 源码中的原生分支](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts#L2635) 和[协议说明](https://github.com/zai-org/ZCode/blob/82a618d43999f50b22115cfba5d602ec2c6b9e8b/docs/zcode-protocol.md#L73)。该源码已移除 `session/rewind`，重试、编辑和文件回退是独立操作。源码版本不计作已验证的预览包。

每轮重新启动官方进程，通过 CogniX 适配器依次发送 A、B，从 A 的助手回复创建分支再发送 C，压缩原会话后发送 D，最后回到分支发送 E。检查本机模型收到的消息，C 只有 A 及其回复作历史，压缩输入只有 A、B 两轮，D 能看到压缩摘要，E 能看到 A、C 两轮。父子会话 ID 不同，两种本地模型均按选择生效。这里的切换验证限于适配器，桌面端仍需核对来源、连接和工作区。

分支点取自 `model.streaming` 的 `assistantMessageId`。只有原会话、目标消息和新会话快照全部匹配，才会在分支上设置模式、切换模型并发送。缺少定位标识时不会改用最近一条。压缩不会把摘要作为助手回复或下次分支点。

## Antigravity

[官方发行列表](https://github.com/google-antigravity/antigravity-cli/releases)核查时最新稳定版为 1.6.0，未发现独立预览包。三个实测版本均声明加载、恢复和分支能力。恢复、分支和切换模型时未登录返回 `-32000`，压缩与回滚的上述 RPC 返回 `-32601`。[交互终端命令](https://antigravity.google/docs/cli/reference/)和 [ACP 能力](https://antigravity.google/docs/ide/extensions/acp/)分开判断，尚未确认 ACP 能可靠执行压缩命令。

[官方更新日志](https://antigravity.google/docs/changelog/)从 1.5.28 起记录了按消息分支的扩展。在 `session/fork` 参数中嵌套 `_meta.jetbrains.air.fork.messageId`，三版均会拒绝格式错误的 ID（`-32602`）。形式如 `step-7` 的 ID 在 1.5.31、1.6.0 上通过格式检查后仍需登录。未能核查登录后分支是否确实排除了后续轮次，因此未开放历史定位。最新回复分支也需要真实账号进一步验证，模拟测试已覆盖握手缺失、认证失败、返回原会话 ID 和模型回执不匹配等拒绝路径。

可运行 `node --test desktop/zcode-acp-session.test.cjs desktop/external-harness-turn.test.cjs desktop/zcode-prediction.test.cjs` 复核协议和回归用例。
