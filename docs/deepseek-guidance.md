# DeepSeek Harness 运行中引导

CogniX 保留自己的排队列表。点击“引导”后，桌面端把这一项交给当前 DSH 智能体的 `agent.steer`。正在生成的内容或正在执行的工具会继续运行，补充文字在同一轮的下一个步骤进入模型。未点击的排队项仍由 CogniX 管理。

## 版本与依据

- [官方发行记录](https://github.com/deepseek-ai/deepseek-harness/releases)在本次核查时没有独立的正式版。CogniX 原有适配样本 `0.2.3-alpha.3` 和 [PyPI 运行时](https://pypi.org/project/deepseek-harness-runtime-bin/)的 `0.3.0-rc.2` 均已通过 Windows 真机验证。只有这两个版本加上 `deepseek-harness-acp 0.0.1` 握手及当前轮插件就绪信号才会显示引导。
- [0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4) 已核对源码。该 GitHub 发布没有附带二进制包，本次查询的 PyPI 运行时也没有该版本，保持普通 ACP 与排队。新版本需要通过相同的集成验证再加入名单。
- [DSH 会话控制器](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/api/session-controller/src/commands.ts#L390-L404)可直接调用原生引导。[ACP 服务](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/acp/acp/src/index.ts#L373-L397)没有开放同样的 RPC。[重复提交检查](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/acp/acp/src/session.ts#L223-L229)在两个实测版本上均返回 `-32602`。CogniX 全程只发送一次 `session/prompt`。

## 引导怎样进入当前轮

1. 桌面端保留原有 `cognix.yml`，在相同配置目录原子写入 `cognix-guidance.yml`，其中只额外加载由本应用内置的固定 [Cordis 插件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/webhook-github/examples/github-review/cordis.yml#L4-L10)。两种启动方式沿用相同的模型、批准策略、沙盒和原生会话目录。临时对话、非交互场景和未通过版本检查的 CLI 仍使用原配置。
2. 当前进程在收到首条原生用户消息的提交事件后，才通过 ACP `session/update` 的 `_meta` 宣布就绪。`_cognix/steer` 是应用和插件之间的私有通知，复用双方已有的标准输入输出管道。每个子进程独占自己的通道，配置文件不包含引导正文、密钥或会话标识。
3. 插件校验原生会话 ID、轮次、首条用户消息 ID 和唯一的补充消息 ID。只在智能体处于运行状态且取消信号未触发时调用 [`agent.steer`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/agent-loop/src/agent.ts#L168-L187)。轮次开始收尾、取消或结束时停止接收，避免唤醒新一轮。
4. 只有同一个智能体在[当前轮取走消息](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/agent/src/runtime-types.ts#L319-L329)，并[写入内容一致的用户消息](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/core/agent-loop/src/agent.ts#L445-L456)后才确认。该回执表明 DSH 已采纳输入，无法保证模型随后一定成功返回。写入管道后若超时、取消或未获回执，按送达情况未知处理，避免自动重发。

每次仅允许一条待确认的普通文字引导，最长 8,000 字符。附件、命令以及识别出的凭据不进入这条通道。

## 复测方法

准备匹配当前系统和处理器的 CogniX 托管库，根目录下应有 `deepseek/distribution.json`。使用已编译的开发版 Rust 桥，从项目根目录运行以下命令。

```sh
node --test desktop/deepseek-guidance.test.cjs
node scripts/verify-deepseek-guidance.cjs <托管库根目录>
node scripts/verify-deepseek-guidance.cjs --all-protocols <托管库根目录>
```

脚本支持 Windows 和 macOS。每次创建独立工作目录、临时用户配置及本机模拟模型服务，使用真实 CLI 和开发版桥。默认测试 Anthropic Messages 下的请求批准、同会话改为自动批准、只读和完全访问四种情况。续聊还会调用原生 `read` 工具读取临时文件，检查工具结果与引导能否同时到达下一步。加上 `--all-protocols` 会额外验证 OpenAI Chat、OpenAI Responses 和 Gemini 各自的新会话与续聊。每例均要求只有一次桌面完成事件，首次模型请求不含本次引导，第二次请求中仅出现一次该引导，角色为用户。
