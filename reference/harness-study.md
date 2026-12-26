# 三个开源编程智能体如何运行一轮任务

2026-12-26 · CogniX 0.48.0 · [设计提案与反例实验](harness-design.md) · [桌面端对照](README.md)

假设你让智能体修一个导出错误。它同时读两个文件，准备写补丁。这时你补了一句“先别写，给我看差异”。测试还没回，连接又断了。重开 CogniX 换一个智能体，界面上最后一条回复是“测试通过”。

**下一步能不能写，取决于指令到了哪里、哪个版本经过测试、谁能拦住写操作。** 三个项目都有模型与工具交替的循环。真正影响这道题的，是输入、执行、持久化各自在什么时候承诺一件事已经发生。

## 比较对象与证据

CLI 是命令行入口，TUI 是终端界面。本文把能接收目标、选择行动并根据反馈继续工作的整体称为智能体（agent），把组织模型、上下文、工具、权限和恢复的运行系统称为 **agent harness**，其中反复决定下一步的控制过程称为 **agent loop**。各项目叫法有重叠，参见 OpenAI 对[循环](https://openai.com/index/unrolling-the-codex-agent-loop/)和[多客户端宿主](https://openai.com/index/unlocking-the-codex-harness/)的区分。DeepSeek Harness 是一个项目。

| 项目 | 用于拆解的固定源码 | 历史取样 |
| --- | --- | --- |
| Codex | [Rust 0.178.0](https://github.com/openai/codex/tree/1009efd55b938f3e7c7e04d2ca19e4e54b2d389d/codex-rs)，对应 CogniX 已有适配版本之一 | 从 0.2.0 到 0.180.0 抽查 18 个 Rust 标签的发行说明，针对关键行为追查源码、测试或 PR |
| DeepSeek Harness（DSH） | [0.2.3-alpha.4](https://github.com/deepseek-ai/deepseek-harness/tree/da0d9842537f4ce472691d53ad9467eaa5a0b0a8)，本地子模块 `da0d9842` | 检索 [52 条预发布记录](https://github.com/deepseek-ai/deepseek-harness/releases)，范围从 0.1.0-rc.7 到 0.4.0-alpha.1。合并说明中有重复条目 |
| ZCode | [桌面源码 4.2.0](https://github.com/zai-org/ZCode/tree/82a618d43999f50b22115cfba5d602ec2c6b9e8b)，本地子模块 `82a618d4`，[CLI 0.18.4](ZCode/apps/zcode-cli/package.json) | 对照 3.14.3、3.17.2、3.18.2、4.0.0、4.2.0 五份源码树及选定文件。公开仓库以整版同步为主 |

Codex 取样的次版本号为 2、10、20、30、40、50、65、80、100、110、120、130、140、150、160、170、178、180，均取补丁号 0。早期少数标签没有实质说明。下文挑选能解释故障机制的节点。**版本号表示有证据的观察点，不推断首次引入时间、故障频率或团队内部动机。** 表中前两列是可核对的变化，最后一列是架构解读。上游后续变化仅作历史材料，不倒推为固定快照的能力。子模块获取方式见[参考目录](README.md)。

## 一、版本演进解决了什么

### Codex 从单个终端延伸到多客户端共享线程

| 版本和证据 | 观察到的变化 | 问题发生在哪里 |
| --- | --- | --- |
| [0.10](https://github.com/openai/codex/releases/tag/rust-v0.10.0) → [0.20](https://github.com/openai/codex/releases/tag/rust-v0.20.0) | JSONL 开始记录部分 Git 状态。Windows 的 npm 入口改为运行 Rust CLI，移除旧 TypeScript 回退 | 安装入口与运行时。看似同一条命令可能进入两套实现。聊天文字也不足以标识工作现场 |
| [0.40](https://github.com/openai/codex/releases/tag/rust-v0.40.0) → [0.180 的改动](https://github.com/openai/codex/pull/68618) | 早期为指定模型按阈值自动压缩。后来连将要输入的文字也计入预算，后台摘要安装后再检查，避免因超长新消息空转 | 请求构造。过去的 token 使用量只能描述上一份输入，下一份请求还没组装完 |
| [0.65](https://github.com/openai/codex/releases/tag/rust-v0.65.0) → [0.80](https://github.com/openai/codex/releases/tag/rust-v0.80.0) → [0.100](https://github.com/openai/codex/releases/tag/rust-v0.100.0) | 改善恢复性能，开放分支端点，恢复订阅开始区分连接，修补流式重复、完成后续写与不完整响应处理 | 连接、线程、轮次的寿命不同。重连要知道从何处续订，分支要知道从哪个前缀继承 |
| [0.120](https://github.com/openai/codex/releases/tag/rust-v0.120.0) → [0.130](https://github.com/openai/codex/releases/tag/rust-v0.130.0) → [0.140](https://github.com/openai/codex/releases/tag/rust-v0.140.0) | 刷盘失败重试并上报，逐步经 ThreadStore 访问线程，损坏的本地 SQLite 状态库可据 rollout 重建 | 缓冲、持久记录与检索索引。索引能重建的前提是源记录确已保存 |
| [0.160](https://github.com/openai/codex/releases/tag/rust-v0.160.0) → [0.178](https://github.com/openai/codex/releases/tag/rust-v0.178.0) → [0.180](https://github.com/openai/codex/releases/tag/rust-v0.180.0) | 重连先处理提交结果不明的消息。权限变更未确认时暂停队列。Cloud 重新打开时区分确认过和中断的输入 | 已提交与已确认之间存在故障窗口。盲重发会重复执行，盲丢弃会丢用户意图 |
| [0.170 的转换](https://github.com/openai/codex/pull/60936)与[更新入口](https://github.com/openai/codex/pull/61134) | 旧沙箱配置与新权限表示之间拒绝有损转换，应用会话设置时保留已有拒读约束 | 策略继承。粗粒度模式名无法表示目录例外，子线程和工作目录切换尤其容易暴露差异 |

### DeepSeek Harness 把可替换插件与持久会话接起来

| 版本和证据 | 观察到的变化 | 问题发生在哪里 |
| --- | --- | --- |
| [0.1.0-rc.8](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.0-rc.8) → [0.1.2-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.2-rc.1) | 取消流式生成后保留已显示的前缀供续聊、分支使用，压缩开始考虑图片成本 | 界面显示、模型历史和计量口径。用户看到了半段回答，模型下一次也需要相应记录 |
| [0.1.5-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.5-rc.1) → [0.1.7-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.7-rc.1) → [0.2.1-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-rc.1) | 子智能体输入可排队和引导，修复重启丢待处理输入。团队消息改为直投目标 Inbox，去掉独立发件箱、自动重试和重发去重 | 消息所有权。减少两处队列间的协调，也改变了送达保证，调用方要重新处理失败 |
| [0.2.2-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.1) | `sdk-minimal` 在请求模型或执行工具前先保存恢复记录，失败时停止。切到更小窗口前先用原模型压缩，失败保留原请求头 | 两个容易倒置的顺序。先有恢复点再行动，先确认历史放得下再切模型。前者有明确配置范围 |
| [0.2.3-alpha.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.4) | 增加实验性中断续跑。程序化工具调用（PTC）在恢复或派生时重建变量和句柄，换工作区时重建环境。无效工具参数可重试模型请求 | 文本、解释器现场、目录权限具有不同寿命。纠正模型参数和重做已产生外部效果的操作必须分开 |
| [0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1) → [0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-alpha.1) | 创建和恢复统一经 `ctx.agents`，处理切模后首个请求超窗的问题，后续进一步处理摘要请求自身放不下的情况 | 构造和恢复若走不同入口，容易漏装环境。压缩也是模型调用，同样需要预算和退出条件 |

### ZCode 的问题尤其容易在异步交接处看见

[3.14.3](https://github.com/zai-org/ZCode/releases/tag/v3.14.3) 的说明提到运行中调整工作流并发、重启复用和工具占用过多上下文。后几版发行说明主要列安装包，所以下面比较可定位的源码，而不推测未公开的逐次提交。

| 桌面源码与 CLI | 观察到的变化 | 问题发生在哪里 |
| --- | --- | --- |
| [3.14.3](https://github.com/zai-org/ZCode/blob/v3.14.3/apps/zcode-cli/packages/core/src/runtime/methods/prompt-admission.ts) 0.16.9 → [3.17.2](https://github.com/zai-org/ZCode/blob/v3.17.2/apps/zcode-cli/packages/core/src/runtime/methods/prompt-admission.ts#L15-L52) 0.17.1 | 增加 `requireQueue`，把必须排队的意图带到运行时 | 外层读到忙，跨过异步等待后内层可能已空闲，临时模型因而可能装错轮次。检查和占位应由同一方执行 |
| [3.14.3 引导](https://github.com/zai-org/ZCode/blob/v3.14.3/apps/zcode-cli/packages/core/src/runtime/methods/turn-guide-drain.ts) → [3.17.2 引导](https://github.com/zai-org/ZCode/blob/v3.17.2/apps/zcode-cli/packages/core/src/runtime/methods/turn-guide-drain.ts) | 从每次最多一条改为按顺序取出等待的引导，先检查取消。已有设计就考虑纯文本结束时的消费机会 | 只在工具结束后取消息会漏掉没有工具的步骤。停止与消费争抢同一批输入 |
| [3.17.2 结果处理](https://github.com/zai-org/ZCode/blob/v3.17.2/apps/zcode-cli/packages/core/src/runtime/methods/tool-result-settlement.ts#L49-L69) → [4.2.0 对应实现](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/tool-result-settlement.ts#L124-L142) | 在异步保存前同步把整批结果写入进程内两份模型历史。源码特别区分了进程内完整与持久化成功 | 逐项保存中途失败会留下有调用、无结果的历史。内存中的配对修复不能保证重启后也完整 |
| [3.17.2](https://github.com/zai-org/ZCode/blob/v3.17.2/apps/zcode-cli/packages/core/src/runtime/methods/turn-loop.ts) → [3.18.2](https://github.com/zai-org/ZCode/blob/v3.18.2/apps/zcode-cli/packages/core/src/runtime/methods/turn-loop.ts#L300-L322) 均为 0.17.1 | 上代运行时意外中断的后台智能体通知，留到下一轮写入，避免为通知单独开轮 | 恢复状态与触发一次新推理是两个决定。两份 CLI 清单的版本相同，行为仍有变化 |
| [4.0.0](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/core/src/runtime/methods/streaming-tool-coordinator.ts) 0.18.0 → [4.2.0](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/streaming-tool-coordinator.ts) 0.18.4 | 保存工具片段时补充供应商回放信息。[工具批次](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/turn-tools.ts#L63-L81)还保留声明顺序和对应元数据 | 到达顺序可能不同于声明顺序。工具名、参数和最终文本不足以无损恢复某些模型请求 |

这些例子指向三种重复出现的错误。**把旧快照当作当前状态，把中间回执当作最终结果，把一个系统的记录当作另一个系统的权限或现场。** 这些是跨案例归纳，不能据此声称三个项目今天都有同一个缺陷。

## 二、把一轮任务拆成可以独立检查的动作

这里的“原子”按职责划分。只要两个步骤能够独立成功、失败，或由不同主体决定，就把它们拆开。粒度可以继续细化，这份分解服务于替换模型、处理并发和中断恢复。

| 动作 | 输入 → 输出 | Codex | DSH | ZCode |
| --- | --- | --- | --- | --- |
| 1 定位工作现场 | 会话引用 → 工作区、配置、原生会话 | ThreadManager / Session | profile、preset、Agent 与 Session | Bootstrap / AgentRuntime |
| 2 接纳输入 | 新请求或引导 → 带目标的待处理输入 | TurnInputQueue、轮次检查 | Inbox 的 next-turn / next-step | admitPrompt、预留轮次、命令 FIFO |
| 3 确定本步能力 | 模型与策略 → 可暴露的工具和约束 | TurnContext、ToolRouter | 作用域注册表、工具步骤 | 工具目录、过滤和搜索 |
| 4 组装上下文 | 历史、规则、结果 → 供应商请求 | 历史、采样前压缩 | Session 投影、system-prompt、压缩插件 | 微压缩、自动压缩、供应商投影 |
| 5 调用模型 | 请求 → 流、用量、终止原因 | sampling request | LLM 适配器 | model step |
| 6 识别动作 | 输出块 → 文本或带 ID 的调用 | 按响应项处理 | 从已成形的助手消息提取 | 流式协调器、块索引 |
| 7 检查权限 | 具体调用、策略 → 拒绝、询问或受限执行 | 适用工具走 orchestrator 和沙箱 | pre-execute、审批和 guard | PermissionService、broker |
| 8 调度执行 | 调用集合 → 实际尝试 | 共享锁或独占锁 | 有界并发池、独占屏障 | 合格只读调用可提前，余项再调度 |
| 9 收齐结果 | 尝试 → 带调用 ID 的结果、错误或中断 | 归并在途工具结果 | 成批完成与异常补记 | 批次结果、片段、恢复锚点 |
| 10 决定下一步 | 结果、待处理输入、预算 → 继续、等待或退出 | follow-up、待输入、扩展 | 步骤结束与 turn-stopping | TurnMachine、停止处理与续行 |
| 11 留存与恢复 | 有序记录 → 可恢复的历史 | 本地 rollout、ThreadStore | SessionEvent 日志与派生视图 | event store、session store、消息片段 |
| 12 向外发布 | 内部变化 → 客户端可见进度 | app-server 的 thread / turn / item | 事件、Web / SDK / ACP | 事件接收方、协议投影 |

第 11、12 项贯穿整轮。第 7、8 项可以交错，例如先确定可并发候选，再逐个询问授权。目标、长期记忆、子智能体、技能和 MCP 是可以挂在不同位置的扩展。一个能读文件并回答的最小闭环可以完全不启动子智能体。

### 三种组合，各看一条普通调用路径

**Codex 把线程作为可长期托管的运行单元。** 以下选的是 app-server 路径。客户端提交操作，核心以会话为单位管理任务。协议把内部事件投影为适合客户端消费的对象。

```text
客户端 → app-server → ThreadManager → Session → RegularTask
                                        ↳ run_turn ⇄ 输入队列、压缩、采样
                                             ↳ 已成形的工具项 → 并发调度 → 工具处理器
                                                → 适用的审批与沙箱 → 结果归并 → 下一次采样
会话记录 → 本地 rollout → 恢复时重建历史        会话事件 → 客户端通知
```

[普通任务](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/core/src/tasks/regular.rs#L53-L155)先使轮次可见、可中断。[主循环](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/core/src/session/turn.rs#L575-L924)综合模型后续需求与新输入。[采样流](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/core/src/session/turn.rs#L3795-L3825)能接收工具 future，[并发控制](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/core/src/tools/parallel.rs#L325-L364)区分共享和独占。[工具协调器](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/core/src/tools/orchestrator.rs)管理适用工具的审批、沙箱和升级重试。[历史重建](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/core/src/session/rollout_reconstruction.rs#L56-L175)会判断压缩点与后续记录是否属于可保留的同一段。

收益是终端、IDE 和桌面能共享线程语义。代价是每次加入新客户端，都要处理订阅、投影、重连与协议兼容。`exec` 和交互式 app-server 可见的能力也可能不同。

**DSH 把循环本身和周围的策略都做成可组合服务。** [Cordis 配置](deepseek-harness/docs/architecture.zh.md)决定装入哪些服务。[Agent 接口与默认驱动器](deepseek-harness/docs/subsystems/core.zh.md)分开。

```text
profile → 组合包与插件 → Agent / Session
Inbox → 领取输入 → pre-step → 构造请求 → 流式模型 → 助手消息
  ↑                                                   ↓
  └──── 补充上下文、下一步 ← 有序结果 ← 工具批次与策略管线
持久 Session 事件 → 请求历史与恢复         运行中 Agent 事件 → 插件
```

[默认驱动器](deepseek-harness/packages/core/agent-loop/src/agent.ts#L315-L411)分别标记 turn 和 step，收尾前再看下一步输入，失败路径尝试补记工具结果。[正常生成路径](deepseek-harness/packages/core/agent-loop/src/agent.ts#L547-L590)先形成助手消息，再交给工具批次。普通工具的[策略管线](deepseek-harness/packages/core/tools/src/pipeline.ts#L298-L345)与[并发池](deepseek-harness/packages/core/tools/src/batch.ts#L109-L208)分离，执行可交叠，结果有序归并。[Session 接口](deepseek-harness/packages/core/session/src/session.ts#L23-L39)把日志与派生历史分开。

收益是可以独立替换模型、压缩、工具策略和驱动器。代价是插件装配顺序、作用域、取消和持久格式都成为接口的一部分。只看默认循环无法回答某个 profile 是否提供某种审批或恢复保证。

**ZCode 把输入准入、轮次状态、事件及模型消息投影分开。** [设计文档](ZCode/apps/zcode-cli/docs/design/v2/loop/architecture.md)强调事件优先，实际实现还单独保存消息、片段和运行时状态。

```text
Bootstrap → admitPrompt → 预留 / 排队 / 当前轮引导 → AgentRuntime
              → turn-loop → 上下文投影 → TurnMachine → model step
                              ↑                         ├ 合格只读工具可提前执行
                              └──── 整批结果归并 ←──────┴ 其余工具按序调度
事件追加 → 必要的会话持久化 → 通知订阅者       消息与片段 → 后续请求与恢复
```

[准入](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/prompt-admission.ts#L15-L120)与[引导消费](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/steering.ts#L1397-L1430)不在同一时刻。[循环](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/turn-loop.ts#L162-L289)先处理压缩，再提交模型请求。[提前执行条件](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/streaming-tool-coordinator.ts#L399-L422)包括只读、并发安全、无需审批或交互、无副作用等。[后续调度](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/turn-tools.ts#L143-L171)排除已经执行的调用。[权限服务](ZCode/apps/zcode-cli/packages/core/src/permission/service.ts)负责策略决策。[事件发布](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/events.ts#L83-L116)与工具结果进入模型历史有不同代码路径。

收益是可以利用生成期间的空档做部分读取，并向多个客户端报告细粒度进度。代价是要维护声明顺序、完成顺序、屏幕顺序与恢复顺序之间的对应关系。

### 回到“先别写”

| 要回答的问题 | Codex | DSH | ZCode |
| --- | --- | --- | --- |
| 这条更正属于哪一轮 | CogniX 的 [app-server 请求](../desktop/chatgpt-turn.cjs#L116)携带 `expectedTurnId`。[上游测试](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/app-server/tests/suite/v2/turn_steer.rs#L45-L143)覆盖无活动轮的拒绝 | [默认入口](deepseek-harness/packages/core/agent-loop/src/agent.ts#L168-L199)区分唤醒下一步、唤醒下一轮和无唤醒注入。已取消时会重新判定目标 | 运行时内部能检查轮次，CogniX 接入的 [V4 sendText](../docs/zcode-guidance.md) 缺少同等目标条件，桌面只在受控窗口发送 |
| CogniX 看到了什么 | 接受指定轮次的回执 | [插件](../desktop/deepseek-guidance.cjs)核对同一轮领取及写入用户消息，普通 ACP 不能靠再发一次 prompt 模拟 | [适配器](../desktop/zcode-guidance.cjs#L119-L133)区分 queued 和 drained，按轮次与标识匹配 |
| 写操作会停吗 | 文字送达不能证明写已停 | 等下一步消费时，本步工具可能已经运行 | 消费新输入也不会撤销已经完成的调用 |

表中宿主行为依据 [CogniX 已有实测范围](../docs/agent-queue-audit.md)。例如 DSH 交互引导测试覆盖 0.2.3-alpha.3 与 0.3.0-rc.2，ZCode 覆盖 0.18.0。这里没有重新运行三个上游二进制。**只要宿主掌握的只是文字通道，它就该报告“更正已送达”，不能承诺“已暂停写入”。**

## 三、哪些思路已经有人做过

- Codex 有 [goal 扩展、预算与引导](https://github.com/openai/codex/tree/rust-v0.178.0/codex-rs/ext/goal)，DSH 把[持久目标](deepseek-harness/packages/goal/README.zh.md)与[自动续行](deepseek-harness/packages/goal/goal-round-driver/README.zh.md)拆开。长期目标和多轮循环已有先例。
- ZCode 具备[目标完成验证](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts#L41-L90)。这个快照中，验证器[非取消异常路径](ZCode/apps/zcode-cli/packages/core/src/runtime/methods/target-completion-verification.ts#L258-L297)会写入 `failed_closed` 事件状态，但[辅助函数](ZCode/apps/zcode-cli/packages/contracts/src/tools/target.ts#L324-L334)返回 `passed: true`，外层按 `passed` 更新目标。注释说明这样可避免验证设施偶发失败导致一直循环。**能否结束运行和是否有证据宣布达标，值得分别表示。** 这是静态分析，适用于这一路径，不泛化到所有失败或发行包。
- CogniX 已经有[按能力选择传输](../desktop/harness-adapters.cjs)、[轮次生命周期](../desktop/harness-turn.cjs)和[发送前记录引导交接](../desktop/shared-conversations.cjs#L267-L317)。[切换时显示的历史](../desktop/branch-display.test.cjs)可以比[实际发送的节选](../docs/session-lifecycle.md)更完整。已有工作足够支撑一个更窄的实验。

下一步最值得比较的是两种接手方式。一个智能体接到“上一轮说测试过了”，另一个接到“测试了哪个对象、用什么环境、还有什么结论仍然有效”。让它们面对同一次文件变化和迟到回执，再比较各自必须重做哪些工作。详见[设计提案与可运行的小实验](harness-design.md)。
