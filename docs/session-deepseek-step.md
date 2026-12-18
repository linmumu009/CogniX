# Step Code 与 DeepSeek Harness 原生会话审计

2026-12-18 在 Windows x64 上测试。使用隔离配置、合成会话和本机模拟的 OpenAI Chat 接口，检查 CLI 实际发给模型的消息与模型 ID。未调用付费模型，未在 macOS 复测。结论限于 CogniX 使用的通信接口和列出的版本。

| 智能体 | 稳定版 | 预览版 | 续聊 | 从末尾或历史回复分支 | 手动压缩 |
| --- | --- | --- | --- | --- | --- |
| Step Code | 0.1.8、0.2.0、[0.2.1](https://static-openapi.stepfun.com/stepcode/latest.json) 均实测 | [发行页](https://github.com/stepfun-ai/Step-Code/releases)未找到独立预览样本 | 原生 `--session` | 原生 `clone` 或 `fork` | 原生 `compact` |
| DeepSeek Harness | [受管运行包渠道](https://pypi.org/project/deepseek-harness-runtime-bin/#history)未找到正式版 | 0.2.3-alpha.3、0.3.0-rc.2 实测，0.3.0-rc.4 只核对源码 | 原生 `session/resume` | ACP 未提供，仍使用可预览的文字节选 | ACP 未提供 |

## Step Code

- 每轮成功结束后读取 [RPC 的用户消息列表](https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/rpc.md#L655-L733)，只保存对应的原生条目 ID。历史分支截在**下一条用户消息之前**，这样所选回复会留在新分支内。没有下一条用户消息时复制当前分支。旧记录缺少原生条目 ID 时无法精确定位，按通用节选规则接续。
- 发送前核对原会话 ID、模型、新会话 ID 和完整的分支前缀 ID 顺序。扩展取消分支、返回原会话或位置不符时停止发送。没有通过重写原会话日志来回滚，也不还原磁盘上的文件。
- 实测原会话先后发送 A、B，从末尾分支追加 C，从 A 的回复分支追加 D，最后回原会话追加 E。三版模型请求分别包含 A+B+C、A+D、A+B+E，每个历史问题都带有对应的原生助手回复。分支首条新消息中没有附加文字节选。
- 在同一原生会话单独发送 `/compact`，调用 [RPC 压缩](https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/rpc.md#L395-L435)。约 18.6 万字符的合成历史在三版均返回摘要，重新启动 CLI 后续聊可见该摘要。保留哪些原始消息由 Step Code 决定。短会话可能被 CLI 拒绝压缩。0.2.1 另测了 `confirm`、`auto` 启动和扩展确认的拒绝回传。

## DeepSeek Harness

两版分别在首轮结束后重启进程，通过 `session/resume` 恢复，第二轮模型请求均带上首轮内容。ACP 握手声明的会话能力是 `close`、`list`、`resume`。直接请求 `session/fork` 均返回 `-32601 Method not found`。[0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/acp/acp/src/index.ts#L377-L395) 和 [0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/acp/acp/src/index.ts#L379-L396) 的 ACP 服务未注册分支、回滚或手动压缩方法。自动上下文管理仍交由运行时负责。切换只读、工作区、完全访问等隔离范围时沿用各自的原生会话目录。

## 模型切换与后续优化

在单独构造的同一双模型配置中，三版 Step Code 的 [`set_model`](https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/rpc.md#L240-L259) 和两版 DeepSeek Harness 的 `session/set_config_option` 都能更改下一次请求的模型 ID，并保留此前的消息。

CogniX 的 [连接配置目录](../desktop/provider-runtime.cjs) 目前按智能体、供应商、连接修订、协议、地址和模型隔离。上述实验不能保证跨配置目录能恢复原会话。本轮继续保留这些隔离，后续可在相同凭据、协议、地址和权限范围内验证多模型共用目录及并发切换，再决定是否开放原生跨模型续聊。

定向回归测试见 [分支与压缩](../desktop/step-history.test.cjs)、[原生交互](../desktop/step-controls.test.cjs) 和 [RPC 校验](../desktop/step-rpc.test.cjs)。
