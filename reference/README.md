# 桌面端源码参考与 CogniX 改造清单

独立理论研究 · [一个能持续纠错的智能体，最少需要什么](cognition-foundations.md) · [形式定义与证明](cognition-proofs.md) · [反例与边界](cognition-critique.md) · [合订阅读版](../output/pdf/cognition-foundations.pdf)

理论续篇 · [在知道什么重要以前，智能体怎样开始认识世界？](cognition-origins.md) · [什么区别非保留不可](cognition-relevance.md) · [第一条判据究竟从哪里来](cognition-norms.md) · [图解阅读版](../output/pdf/cognition-origins.pdf)

理论第三篇 · [世界的一部分，何时有了自己的成败与错误？](cognition-subject.md) · [从局部变化到可以核对的预期](cognition-subject-proofs.md) · [把“它自己的”逐次拿来受检](cognition-subject-objections.md) · [图解阅读版](../output/pdf/cognition-subject.pdf)

理论第四篇 · [一个智能体凭什么决定下一步？](cognition-commitments.md) · [二十四个命题及证明](cognition-commitments-proofs.md) · [三方源码对照与反驳](cognition-commitments-review.md) · [有限模型复算](cognition-commitments-check.mjs) · [图解阅读版](../output/pdf/cognition-commitments.pdf)

架构设计第一稿 · [一个按承诺工作的智能体](agent-architecture.md) · [一项决定怎样成立](agent-decision-spec.md) · [三方源码对照、反例与第一版验收](agent-architecture-review.md) · [图解阅读版](../output/pdf/agent-architecture.pdf)

关于智能体运行时，另见[Codex、DeepSeek Harness 与 ZCode 的版本演进和调用路径](harness-study.md)，以及[跨智能体任务交接提案与实验](harness-design.md)。提案不改变现有 CLI 的执行方式。

下文是已完成的第一轮架构改造。下一轮对照入口、布局和使用流程，见[桌面体验改造清单](desktop-experience-roadmap.md)。

对照日期为 2026-12-08，CogniX 基线为 0.32.0（`6f3d65b`）。本次对照阅读了三方源码和已有验收脚本。下列验收条件用于后续实施，当前记录的是设计建议。

| 官方源码 | 本地入口 | 固定版本 | 根许可证 |
| --- | --- | --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/da0d9842537f4ce472691d53ad9467eaa5a0b0a8) | [桌面壳](deepseek-harness/apps/desktop/) · [桌面 Host](deepseek-harness/apps/desktop-host/) · [前端包](deepseek-harness/packages/client/) | 桌面包 `0.2.3-alpha.4` · `da0d9842` | [MIT](deepseek-harness/LICENSE) |
| [ZCode](https://github.com/zai-org/ZCode/tree/82a618d43999f50b22115cfba5d602ec2c6b9e8b) | [桌面端](ZCode/packages/desktop/) · [业务服务](ZCode/packages/services/) · [供应商模块](ZCode/packages/provider/) · [共享 UI](ZCode/packages/ui/) | `4.2.0` · `82a618d4` | [Apache-2.0](ZCode/LICENSE) |

源码以两个可选 Git 子模块保存。新检出的 CogniX 可在根目录运行下列命令，获取本次审阅的同一份源码。日常开发、测试和 Windows 打包均可直接使用原有命令。

```sh
git submodule update --init --depth 1 -- reference/deepseek-harness reference/ZCode
```

## 架构决定

建议把 TypeScript 引入共享数据类型、协议适配和 Electron 业务逻辑，从最常变的模型与审批开始。CogniX 已经有可用的供应商、模型选择器、交互审批和 Windows 进程桥，投入应放在让同一轮对话从界面到 CLI 遵循同一份能力判断。两个上游都自带 Agent；CogniX 继续调用用户选择的官方 CLI，推理、工具执行和会话恢复仍由各自的 harness 实现。

保留 Rust 管理 Windows 任务进程。ZCode 自己将 TypeScript 宿主与持有 Windows Job 句柄的原生 helper 分开。DeepSeek 也单独发布面向操作系统的原生组件，其中包含 Linux 启动器和 POSIX 文件锁。两者解决的平台问题不同，对 CogniX 直接有参考价值的是 ZCode 的进程树退出条件。[ZCode Windows 宿主约定](ZCode/packages/services/src/windows-runtime-host/CONTRACT.md) · [DeepSeek 原生模块](deepseek-harness/native/README.md) · [CogniX 的 Job Object](../native/src/windows_job.rs)

## 按顺序实施的八项改造

| 顺序 | CogniX 现状与拟改动 | 对照的上游实现 | 完成条件 |
| --- | --- | --- | --- |
| 01 · 共用模型能力与思考档位 | 已实现。独立的 [TypeScript 模型能力模块](../shared/model-capabilities.ts)为模型设置、[聊天选择器](../renderer/chat-model-picker.js)和 Electron 发送返回同一套可选档、默认值和有效发送值。 | DeepSeek 允许分别声明等级名称与协议值，ZCode 区分用户保存的选择和当前能执行的选择。[档位编辑](deepseek-harness/packages/client/ui-settings-models/src/client/ModelReasoningEfforts.tsx) · [实际模型选择](ZCode/packages/provider/src/effective-model-selection.ts) | 同一模型切换供应商、协议或 CLI 版本，菜单与实际请求一致。保留低、中、高、极高四个展示位置，按支持情况显示；有 medium 优先 medium，再选 high，保留 Kimi 例外、关闭思考和单档模型。沿用[协议实测](../scripts/verify-reasoning-wire.cjs)。 |
| 02 · 账号供应商与模型目录 | [ChatGPT 账号](../desktop/chatgpt-accounts.cjs)、[OAuth](../desktop/chatgpt-oauth.cjs)和 [API 供应商](../desktop/providers.cjs)已有实现。为设置和聊天统一提供连接状态、认证方式与可用目录，将登录回调、凭证保存、目录加载三个结果分别反馈给界面。 | ZCode 有独立的账号供应商状态，并在计算可用模型时检查连接。[账号状态](ZCode/packages/provider/src/account-provider-state.ts) · [供应商解析](ZCode/packages/provider/src/effective-model-selection.ts) | 账号登录集中在模型设置。未登录时账号模型不可选；登录成功后可发起对话；目录请求失败可单独重试；退出账号后 API 供应商和历史会话原选择仍在。 |
| 03 · 各 harness 的启动与续聊适配 | 已实现。[适配器](../desktop/harness-adapters.cjs)按当前能力选用原有命令行、app-server、ACP 或 RPC，[执行生命周期](../desktop/harness-turn.cjs)共用准备、原会话续聊、取消和清理。 | DeepSeek 将 ACP 的会话、模型控制与协议翻译拆开。ZCode 分开定义应用端与 CLI 端的会话控制接口。[ACP 实现](deepseek-harness/packages/acp/acp/src/) · [会话控制](ZCode/packages/session-control/src/contract.ts) | [四 CLI 实跑](../scripts/verify-harness-turns.cjs)逐一核对新会话、相同会话 ID、原生附件、取消和恢复。协议回归注入未知请求、通知和回包，正常回复继续，运行记录保留诊断。 |
| 04 · 版本能力与单次审批 | [审批模式](../desktop/approval-modes.cjs)按版本、临时聊天和附件判断，[交互卡片](../renderer/approval.js)已可直接操作。把已验证的版本能力和实际会话返回的选项汇总后传给界面；每个待批请求关联同一个请求 ID，直到答复、取消或失效。 | DeepSeek 用同一 ID 关联提出审批与最终决定；ZCode 区分允许一次、持续允许、拒绝和自定义选项。[审批类型](deepseek-harness/packages/interaction/user-approval/src/types.ts) · [选项呈现](ZCode/packages/ui/src/lib/permissionRequest.ts) | 随包版和已验证的更新版 Codex 都显示正确模式；仅在 CLI 提供相应操作时显示持续允许；按一次即可答复，双击或迟到事件不会重复执行。临时聊天仍遵循自身策略。[现有审批验收](../scripts/verify-approval-bar.cjs) |
| 05 · 主进程与 preload 的接口 | 已实现。[TypeScript IPC 契约](../shared/desktop-ipc.ts)覆盖模型、账号、对话和审批的请求、结果、错误与事件。[主进程](../desktop/main.cjs)检查窗口来源后应用契约，[preload](../desktop/preload.cjs)继续逐项暴露调用。 | ZCode 将 RPC 通道与业务接口分开，DeepSeek 为各类窗口拆分 preload。[RPC 通道](ZCode/packages/rpc/src/channels.ts) · [桌面 preload](deepseek-harness/apps/desktop/src/preload-app.ts) | [独立契约测试](../desktop/desktop-ipc.test.cjs)验证缺少可选字段的响应、错误及事件。[Electron 首次配置验收](../scripts/verify-first-connection.cjs)覆盖非法 IPC 请求和正常模型配置。 |
| 06 · 对话事件与回复阅读 | 已实现。[回复模型](../renderer/conversation-turn.js)归并文本增量、工具、审批、来源和终态。正文、执行摘要和侧栏读取同一条回复，重开沿用现有消息和附件格式，跨窗口未读由主进程保存。 | ZCode 将协议事件归并为会话状态，DeepSeek 把输入提交建模成一次带有会话、模型和运行状态的操作。[事件归并](ZCode/apps/zcode-cli/packages/contracts/src/events/event-reducer.ts) · [输入提交](deepseek-harness/packages/client/ui-conversation/src/client/contract/composer-submission.ts) | [录制验收](../scripts/verify-composer-approvals.cjs)用 `--recorded-turn` 对比实时、重放及重开，核对后台未读和重复终态。[阅读位置验收](../scripts/verify-thread-view.cjs)确认流式期间向上阅读和停止都保留阅读位置。 |
| 07 · 输入框工具栏与表单交互 | 已实现。[输入区](../renderer/shell.css)按实际可用宽度收起推理档位、审批标签和智能体名称，极窄时把网页、媒体和发送放到下一行。[模型设置](../renderer/provider-settings.js)保留图片与 PDF 的单击选择，字段按表单宽度排列。 | ZCode 的输入工具栏定义了控件收缩顺序和纯图标模式，可用于决定宽度不足时先收起什么。[工具栏布局约定](ZCode/packages/ui/src/composer-toolbar-layout/CONTRACT.md) | Windows Electron 测试覆盖浅深主题、1240 和 390 像素，以及 306 像素极窄窗。用[审批验收脚本](../scripts/verify-composer-approvals.cjs)加 `--toolbar-layout` 测试一键允许与四份附件发送，用[设置验收脚本](../scripts/verify-settings-ui.cjs)加 `--focus-inputs` 核对鼠标、键盘焦点及输入类型。 |
| 08 · CLI 更新与进程退出验收 | 已实现。[更新模块](../desktop/harness-updates.cjs)保留进度和维护锁，[安装脚本](../scripts/provision-harness.ps1)分别报告下载、校验、安装和启动检查。可交互性由实际对话和审批验收确认。 | DeepSeek 分开管理宿主启动/重试和跨重启的更新记录；ZCode 定义 Windows 进程组清空才完成退出的条件。[宿主控制](deepseek-harness/apps/desktop/src/backend-controller.ts) · [更新记录](deepseek-harness/apps/desktop/src/update-journal.ts) · [Windows 宿主](ZCode/packages/services/src/windows-runtime-host/CONTRACT.md) | [下载验收](../scripts/verify-harness-download.cjs)覆盖中断、校验失败和重试。[便携版验收](../scripts/verify-cli-maintenance.cjs)覆盖 Codex 更新、回退、新对话、续聊与审批。[Rust 桥验收](../native/bridge.test.cjs)检查主动取消和桥进程异常退出后的子孙进程回收。[登录窗口验收](../scripts/verify-harness-login-lock.cjs)核对独立生命周期和维护锁。 |

## 第一批交付范围

先做 01，用现有行为作为基线，在当前 CommonJS 工程中加入一个可类型检查、可编译供两端使用的模块。优先走通「选择供应商和模型 → 显示可用档位 → 发送 → 核对 CLI 实收参数」，再接 02 的账号模型目录。第 03、04 项从 Codex 验证成熟后逐个扩展。第 08 项新补的发布验收应与现有下载、审批和登录验收一起运行；前面各项落地时也应随改动运行对应的已有验收。

本轮保留 Electron、Rust 进程桥、官方 CLI、现有会话数据以及 CogniX 自己的界面。引入 React、迁移数据库、搭建独立 HTTP 服务或自建智能体团队均没有当前需求支撑。
