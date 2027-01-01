# 五个 CLI 的账号登录与第三方授权

核查日期为 2026-12-11。这里分别回答两个问题：账号持有人能否在官方 CLI 登录，以及 CogniX 能否作为第三方发起登录、用该账号运行模型。源码许可证决定代码如何使用。账号、客户端注册、套餐额度和模型调用还须符合服务商的授权。

作为对照，现有 ChatGPT 连接采用 OpenAI 面向本地开源应用公布的[注册与登录流程](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)和 [Codex app-server 接入方式](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)。用户在浏览器同意授权，OpenAI 签发该次注册，CogniX 为所选账号运行 Codex。其他厂商的 CLI 中即使有相似的浏览器登录按钮，也需要单独核对授权范围。

| 智能体 | 可用的官方账号或入口 | CogniX 的处理 |
| --- | --- | --- |
| Gemini CLI | 仍有有效 Code Assist 权益的组织账号；另有开发者 API 或云项目认证 | 保留原生 CLI。未接入 Code Assist OAuth，也未取得 Google AI Ultra 试点授权 |
| Qwen Code | Qwen Plus／Pro 订阅；百炼或 QwenCloud 的密钥另行配置 | **接入官方订阅授权**。本机 Qwen 服务发起登录、保管凭据并激活模型，由官方 CLI 运行 |
| Step Code | 国内或海外 Step Plan 在官方 CLI 中登录，另可配置开放平台密钥 | 保留官方 Step 运行时。未核实可独立移植 Step Plan 登录的授权 |
| Antigravity | 合资格的个人 Google 账号或获组织授权的账号在官方运行时登录 | 原生登录、[Gemini API](https://antigravity.google/docs/install/) 和开发版的 Chat Completions 连接分别使用独立配置。API 模型由 `agy` 的 ACP 目录确认 |
| ZCode Agent CLI | 已安装版本原生支持 Z.AI／BigModel 账号与相应 API Key | 保留专用原生 CLI。开发版另可通过个人供应商配置使用 Chat、Responses、Messages。Start Plan 仅限官方 ZCode 客户端 |

## Gemini CLI

CogniX 对接的 [Gemini CLI 0.71.1 源码](https://github.com/google-gemini/gemini-cli/tree/v0.71.1/packages/core)采用 [Apache-2.0](https://github.com/google-gemini/gemini-cli/blob/v0.71.1/LICENSE)。Google 的[使用条款说明](https://github.com/google-gemini/gemini-cli/blob/v0.71.1/docs/resources/tos-privacy.md)明确限制第三方软件直接访问背后的 Code Assist 服务。社区的 [opencode-gemini-auth](https://github.com/jenslys/opencode-gemini-auth) 有 MIT 许可，但它复用 CLI 登录方式访问 Code Assist，不能作为 CogniX 的账号入口。个人免费、Pro、Ultra 在旧 Gemini CLI 的服务已于 6 月 18 日结束；组织用户须核实[既有 Code Assist 合约及期限](https://docs.cloud.google.com/gemini/docs/codeassist/sunset)。见[个人版迁移说明](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals)。

Google 的 [AI Ultra 第三方编码工具试点](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) 是另一项授权，有独立额度，截至核查日仅适用于指定应用，试点公布至 2027-01-09。CogniX 不在名单中。[开发者意向登记](https://aistudio.google.com/docs/google-ai-ultra-coding-app-interest)需要 Google 审核；[Pi 的开源实现](https://github.com/earendil-works/pi/pull/12614)也说明其他应用与分支须有自己的客户端身份。已有 API 用户仍可按 [Gemini API 的项目认证说明](https://aistudio.google.com/docs/oauth)使用自己的开发者项目和适用配额。项目计费与个人订阅分开。

## Qwen Code

[Qwen Code 0.28.6](https://github.com/QwenLM/qwen-code/tree/v0.28.6) 采用 [Apache-2.0](https://github.com/QwenLM/qwen-code/blob/v0.28.6/LICENSE)。官方面向第三方客户端公布了 [qwen serve 订阅登录协议](https://qwenlm.github.io/qwen-code-docs/en/developers/qwen-serve-protocol/)与[登录、激活顺序](https://github.com/QwenLM/qwen-code/blob/v0.28.6/docs/users/qwen-serve.md)。拥有有效 Plus／Pro 订阅的用户在 Qwen 页面授权。官方进程保存并刷新凭据，返回获准的模型。订阅适用 [Qwen 服务条款](https://qwen.ai/termsservice)与[按认证方式列出的上游条款](https://github.com/QwenLM/qwen-code/blob/v0.28.6/docs/users/support/tos-privacy.md)。

CogniX 在「桌面设置 → 模型设置」提供 Qwen 订阅入口。它为这次授权创建独立的本地档案，经回环服务完成授权，仅在 Qwen Code 中提供已激活的模型。原生 CLI 中的 `/auth` 继续使用原有档案。断开会停止相关运行并清除本地专用档案；再次授权后，旧聊天需要重新选择连接。服务端授权由账号持有人管理。

本次接入使用随包或 CogniX 已安装的 0.28.6，登录和运行都会核对实际版本。支持文字和已提取的文本，使用模型默认思考设置。该版本的附件通道恢复会话时会重新加载项目配置，因此此订阅连接不发送原始图片或 PDF，也不加载自定义扩展。CLI 斜杠命令可改写模型，请在原生 CLI 中使用。无法完整执行组织策略时，连接会提示改用官方 CLI。临时聊天不载入持久订阅档案，远程主机不提供此个人订阅。

原免费 OAuth 额度已于 2026-04-15 停止。社区的 [opencode-qwen-auth](https://github.com/bad-noodles/opencode-qwen-auth) 提供 MIT 实现，面向旧免费流程；[上游对旧 OpenClaw 集成的下线说明](https://github.com/openclaw/openclaw/issues/49557)也指出其来源。本次未移植该实现。百炼 Coding Plan、QwenCloud Token Plan 等使用各自的密钥和端点，详见[现行认证说明](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/)。

**复验方法。** `npm test` 覆盖授权服务、账号档案、模型路由和取消。Windows 上可将 `COGNIX_PLAYWRIGHT_ROOT` 指向已装 Playwright 的项目，在备有开发用 Electron 的仓库运行 `node scripts/verify-qwen-subscription.cjs`。该脚本新建用户档案，只替换厂商授权的响应，检查首次配置、选择模型与断开。真实订阅推理需要账号持有人在 Qwen 页面完成授权，可能消耗套餐额度。

## Step Code

[官方 Step Code](https://github.com/stepfun-ai/Step-Code#sign-in-to-the-step-provider) 支持在 `step login` 中选择国内或海外 Step Plan 后通过浏览器登录，并在官方运行时使用其额度。第一方代码为 MIT，保留 Pi 等组件的[许可与声明](https://github.com/stepfun-ai/Step-Code/blob/main/LICENSE-STATUS.md)。[官方 SDK](https://github.com/stepfun-ai/Step-Code/blob/main/packages/coding-agent/docs/sdk.md)还提供嵌入该运行时的方式。

社区候选 [magpie-stepcode](https://github.com/1sh1ro/magpie-stepcode) 标注 MIT，使用 Step 专用登录或已有桌面登录态。未找到 StepFun 授权其他应用以其客户端身份登录的公开依据。[开放平台协议第 2 节](https://platform.stepfun.com/legal/user-agreement.html)将授权限定于平台提供的服务和使用方式。CogniX 保留通过官方 Step 进程进行的登录和对话；开放平台密钥按相应账户及 API 条款使用。

## Antigravity

[Google 发行仓库](https://github.com/google-antigravity/antigravity-cli/tree/1.5.28)提供二进制、说明及示例，未发布该版本 CLI 运行时的开源许可。Google 的[登录说明](https://antigravity.google/docs/install/)区分个人账号和组织授权。[附加条款第 6 节](https://antigravity.google/terms/)和[官方 FAQ](https://antigravity.google/docs/faq/)允许第三方界面通过受支持的接口运行未修改的官方智能体，例如 [ACP](https://antigravity.google/docs/cli/acp/)。将凭据交给其他客户端直接调用底层模型，或把原版运行时用作裸模型代理，均不在此范围内。

社区 [opencode-antigravity-auth](https://github.com/NoeFabris/opencode-antigravity-auth) 采用 MIT，目标是在其他智能体中直接使用 Antigravity 身份和额度，故不接入。CogniX 仅启动本机已安装的官方 `agy`，在其专用档案登录；模型和可用额度以 Google 对该账号、接口的实际授权为准。

## ZCode Agent CLI

这里的产品是智谱／Z.ai 的 [ZCode v4.0.0](https://github.com/zai-org/ZCode/tree/v4.0.0/apps/zcode-cli)，CogniX 使用其中的 Agent CLI 0.18.0。源码为 [Apache-2.0](https://github.com/zai-org/ZCode/blob/v4.0.0/LICENSE)，另有[第三方声明](https://github.com/zai-org/ZCode/blob/v4.0.0/NOTICE.md)。[此版本登录契约](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/docs/design/v2/auth-login.md)描述原生 Z.AI 与 BigModel 账号、各自的手工 API Key 登录。桌面产品目前[按地区关联账号与套餐](https://zcode.z.ai/cn/docs/configuration)，具体入口随版本而异。

社区 [opencode-zcode-auth](https://github.com/magpie-community/plugins/blob/main/packages/zcode/README.md) 有 [MIT 许可](https://registry.npmjs.org/@magpie-community%2Fopencode-zcode-auth/0.1.80)，使用 ZCode 的客户端身份，部分路径复用本机登录态。未找到厂商授权移植此身份的依据。[ZCode 用户协议](https://zcode.z.ai/cn/terms)与[官方 FAQ 第 11 项](https://zcode.z.ai/cn/docs/qa)说明了使用限制，体验套餐仅限官方 ZCode 客户端。GLM Coding Plan 同样有[支持的工具范围](https://docs.z.ai/devpack/tool/others)。例如厂商给 OpenCode 的[接入指南](https://docs.z.ai/devpack/tool/opencode)要求用户创建个人或团队 API Key。CogniX 不承诺独立使用这些套餐，不提取 ZCode 登录令牌或代用户签发套餐密钥。
