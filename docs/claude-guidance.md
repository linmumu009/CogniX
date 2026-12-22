# Claude Code 原生文字引导

生成期间点击「引导」后，CogniX 会等待本轮下一次主任务工具调用。如果工具正在执行，就在当前工具完成前尝试送入。只支持不带附件、最多 8,000 字符的普通文字。以 / 或 ! 开头的命令、已识别的本轮凭据和临时会话不走这条路径。首条输入带原始图片时也不开启，避免回放超过协议单行上限。提问和权限仍需单独处理，引导不能代替回答或授权。

- 若本轮没有工具调用，或等了 60 秒仍没有可用的工具，CogniX 不会向 Claude Code 追加用户消息。文字保留在桌面，标记为未发送。
- 一旦写入，在 60 秒内等候原生确认。连接中断、超时或本轮结束仍未确认时，按「投递未确认」处理。先检查智能体的答复和运行记录，避免重复发送。
- 原生确认表示 CLI 已接收补充文字，无法保证模型一定会采纳。若工具完成与引导写入恰好并发，无法确认的输入可能已保存在原生历史中。

## 协议依据

[Claude Code 对排队时机的说明](https://code.claude.com/docs/en/how-claude-code-works)区分工具之间的消息和普通后续轮次。[CLI 参数说明](https://code.claude.com/docs/en/cli-reference)描述了流式输入和 `--replay-user-messages`。原生字段可查 [Agent SDK 0.3.354 类型声明](https://unpkg.com/@anthropic-ai/claude-agent-sdk@0.3.354/sdk.d.ts) 中的 `SDKUserMessage`、`SDKUserMessageReplay` 和 `SDKResultSuccess`。

1. 同时检查当前安装版本和会话初始化时返回的 `claude_code_version`。通过验证的普通交互轮次为首条输入生成 UUID，收到对应主会话回放或匹配首条 UUID 的响应后才允许投递。
2. 只有主任务的 `tool_use` 开始后才发送追加帧。忽略子任务、其他会话和 `AskUserQuestion`。补充消息带独立 UUID、`priority: "next"` 和 `shouldQuery: false`，避免打断正在执行的工具或单独触发一次模型请求。
3. 同一主会话中 UUID 和正文都匹配的原生 `isReplay` 还需等到下一次模型响应开始才能确认。也可以用原轮成功结果的 `user_message_uuids` 列表确认。首个结果后关闭本轮引导，后续新轮次或输入建议不再参与确认。

## 可复现验证

本轮查询 [Claude Code 发行标签](https://registry.npmjs.org/-/package/@anthropic-ai%2fclaude-code/dist-tags) 时，`stable` 为 2.1.352，`latest` 和 `next` 都为 2.1.354。Windows 上还测试了项目固定版本 2.1.345 和先前预览版本 2.1.348。

四个版本分别用真实 CLI、隔离临时档案、Rust 桥和本地模拟模型运行以下四种场景，共 16 组通过。没有使用个人账号或付费模型。

| 场景 | 观察结果 |
| --- | --- |
| 主任务读取文件 | 初次模型请求没有引导，读完文件的下一次请求包含一份引导 |
| 纯文字回复 | 仅一次模型请求，追加文字没有写入 CLI |
| 命令等待批准 | 发送引导后另行拒绝命令，工具报告拒绝，目标文件未创建，下一次请求含引导 |
| 同轮连续两次引导 | 两次工具调用各对应一条新引导，均只在预期的模型请求中首次出现 |

在开发目录执行 `npm run native` 和 `npm run build:shared` 后，可用以下命令复查。第二条命令的参数指向含 `claude/distribution.json` 和本机可执行程序的独立测试目录。

```sh
node --test desktop/claude-guidance.test.cjs desktop/claude-prediction.test.cjs desktop/live-approvals.test.cjs
node scripts/verify-claude-guidance.cjs <managed-library>
```

第一条命令的协议测试可在 Windows 和 macOS 运行，不需要登录或安装 CLI。真实 CLI 结果仅对应上述 Windows 测试环境。
