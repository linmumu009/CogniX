# Gemini CLI 的本轮引导

在 Gemini CLI 执行期间发送的新消息继续由 CogniX 排队，当前任务和待批准操作保持原状。Windows 和 macOS 采用相同判断。交互审批、计划和附件使用 ACP，普通非交互任务使用单次执行，两条通道都不启用本轮引导。

## 原生能力

Gemini 的[终端引导](https://geminicli.com/docs/cli/model-steering/)由实验开关 `experimental.modelSteering` 控制。开启后，终端界面会[接收执行中的输入](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.1/packages/cli/src/ui/AppContainer.tsx#L1627-L1676)，存入进程内的 [InjectionService](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.1/packages/core/src/config/injectionService.ts#L41-L51)，再由[工具结果处理流程](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.1/packages/cli/src/ui/hooks/useGeminiStream.ts#L2377-L2384)取用。

[ACP 分发器](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.1/packages/cli/src/acp/acpRpcDispatcher.ts#L203-L211)直接调用会话的 `prompt`。同一会话已有任务时，[稳定版](https://github.com/google-gemini/gemini-cli/blob/v0.74.1/packages/cli/src/acp/acpSession.ts#L339-L347)和[预览版](https://github.com/google-gemini/gemini-cli/blob/v0.75.0-preview.1/packages/cli/src/acp/acpSession.ts#L339-L347)都会先取消上一条请求。检查 SDK、扩展和 hooks 后，也没有找到能把外部引导交给这个正在运行的 ACP 任务并确认接收的原生接口。CogniX 不改写模型请求或工具结果。

上游仍在[讨论 ACP 引导](https://github.com/google-gemini/gemini-cli/issues/30048)。检查时，[提案 #29901](https://github.com/google-gemini/gemini-cli/pull/29901) 和 [提案 #30354](https://github.com/google-gemini/gemini-cli/pull/30354) 均已关闭，未合并。以后若协议有变，需要验证当前轮次绑定、接收回执，以及任务已结束时不会误发为新一轮。

## 隔离复测

Windows x64 使用真实 CLI、临时工作区和本机模拟模型，未使用真实账号。下表中的重叠请求仅用于一次性诊断会话，不会在正常对话中发送。

| 版本 | 开启终端引导后调用 `_session/steering` | 同一会话并发发送两条 `session/prompt` | CogniX 拦截后 |
| --- | --- | --- | --- |
| 项目固定版 0.71.1 | 方法不存在 | 首条取消，第二条完成 | 原轮读取文件并完成 |
| 稳定版 0.74.1 | 方法不存在 | 首条取消，第二条完成 | 原轮读取文件并完成 |
| 预览版 0.75.0-preview.1 | 方法不存在 | 首条取消，第二条完成 | 原轮读取文件并完成 |
| 夜间版 0.76.0-nightly.20261218.gd2cc59adf | 方法不存在 | 首条取消，第二条完成 | 原轮读取文件并完成 |

在项目根目录执行 `node --test desktop/gemini-guidance.test.cjs`，验证审批期间的引导尝试不发送额外请求，也不会替用户回答审批。

Windows 和 macOS 的真实 CLI 复测先执行 `npm run build:shared` 和 `npm run native`，再执行 `node scripts/verify-gemini-guidance.cjs <受管安装库目录> [...]`。每个目录应包含可信来源的 `gemini/distribution.json`、`gemini/launch.cjs` 和对应 CLI。脚本核对握手版本、方法错误码 `-32601`、两次请求的 `cancelled` 和 `end_turn` 回执，并检查工具确实读取了随机测试内容、引导文字未发给模型。
