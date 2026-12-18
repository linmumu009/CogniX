# Qwen Code 与 Gemini CLI 的原生会话

仅限本机普通聊天。下表记录 Windows x64 上用真实 CLI、临时配置和本地模拟模型核对的行为。模型账户登录、订阅、macOS 和真实模型的摘要质量均未验证。

| 样本 | 续聊 | 分支与回退 | 手动压缩 |
| --- | --- | --- | --- |
| Qwen Code 0.28.6、0.30.3、0.30.5、0.30.6 和 0.30.2-preview.0 | ACP `session/load` | 可从带检查点的历史回复分支，原会话保留 | 输入 `/compact`，调用原生 `/compress` |
| Qwen Code 1.0.0-preview.2 | ACP `session/resume` | 仅可从仍能续聊的最新回复分支 | ACP 未声明压缩命令 |
| Gemini CLI 0.71.1、0.74.0、0.74.1、0.75.0-preview.0、0.75.0-preview.1 | ACP `session/load` | `session/fork` 返回 `-32601`，继续支持文字节选 | ACP 未声明压缩命令 |

## 操作边界

- Qwen 0.x 在回复完成时保存 `_meta["qwen.branchPoint"].checkpointUuid`。先加载原会话，再用 `qwen/control/session/branch` 的 `atRecordId` 指定检查点，加载返回的独立会话后才发送新问题。用助手消息的 `assistantRecordUuid` 代替检查点，实测会被拒绝。旧记录没有检查点时不猜测分支点。
- 0.x 的原生分支和压缩要求支持交互审批的 `ask`、`auto-edit` 或 `auto` 模式，并受已安装版本的批准菜单限制。千问订阅和临时聊天不使用此路径。客户端等到 CLI 公告 `compress` 才发命令，收到 `contextCompression.phase=done` 和本轮结束后才认定成功。压缩可能产生模型费用。
- Qwen 1.0 使用独立会话格式。客户端检查握手中的 `sessionCapabilities.fork`，调用 `session/fork`，用新 ID 续聊。供应商连接继续使用原来的档案目录。返回的用户消息 ID 不能用作助手回复检查点。0.x 和 1.0 之间不转换会话。
- Gemini 的交互终端和 ACP 提供的命令不同。实测 ACP 只公告 memory、extensions、init、restore、about、help 及其子命令。`restore` 可能恢复文件，不能拿来替代对话分支。两个智能体均保留 CLI 自身的自动上下文管理，不改写原会话文件，也不以破坏性回滚模拟分支。
- 供应商、连接版本、协议、地址及模型参与本机档案隔离。模型或连接变化时不跨档案复用原生 ID。原生分支只发送新问题，文字节选路径可预览将发出的内容。若已请求原生分支但握手、来源或分支点失效，本轮停止，不会在后台改发节选。

## 复测

构建共享代码和 Rust 桥接后，使用包含所选智能体的 CogniX 托管目录。以下脚本不安装 CLI，不使用个人密钥。

```sh
node --test desktop/qwen-session.test.cjs
node scripts/verify-qwen-gemini-sessions.cjs "<harnesses 目录>" qwen ask
node scripts/verify-qwen-gemini-sessions.cjs "<harnesses 目录>" gemini ask
```

测试在原会话发送 A、B。Qwen 0.x 从 A 分支，子会话收到 A、C、D。1.0 从 B 分支，子会话收到 A、B、C、D。另行续聊原会话只收到 A、B、E。0.x 再执行压缩并确认下一次请求不再逐轮携带旧提问。Gemini 检查第二轮保留首轮内容与原会话 ID。正式会话中，压缩后保留哪些历史由 CLI 和模型决定。

参考 [Qwen Code ACP 实现](https://github.com/QwenLM/qwen-code/blob/v0.30.5/packages/cli/src/acp-integration/acpAgent.ts)、[Qwen Code 1.0 Preview.2](https://github.com/QwenLM/qwen-code/releases/tag/v1.0.0-preview.2)、[Gemini CLI 会话文档](https://geminicli.com/docs/cli/session-management/)、[Gemini ACP 命令实现](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.0/packages/cli/src/acp/acpCommandHandler.ts)与 [ACP 会话规范](https://agentclientprotocol.com/protocol/session-setup)。
