# CogniX-CLI 需要多少编排

2027-01-01 · 第一线程独立调研 · 供下一线程反驳的初稿

**建议先试单会话、短常驻指令、按需取证。把强制分阶段、逐轮评审和预载全部工具作为可以撤掉的实验变量。** 最能动摇此建议的是同一项消融中的两个结果。去掉显式计划，弱模型可能根本没动手，强模型也可能为重复验证付出更多成本。模型能自行规划，不代表它能从对话中知道一次中断的写入是否生效。

这里将“更强”限定为在独立校准题、相同工具和预算下有更高一次验收通过率。“更简单”分开量度常驻输入量、主机强制的阶段和模型调用数、随时可见的工具数。每项都可能把工作转移给模型、检索、执行环境或恢复逻辑。本文按原文与官方记录查证，日期指文章、发布或注明的源码提交日，版本是观察点。未运行新模型实验，也不根据变更推断厂商动机。

## 第一轮　寻找支持简化的证据

### 先看改动前后能否少做一步

| 一手记录 | 当时要解决的问题与可见变化 | 对 CogniX 的推论与代价 |
| --- | --- | --- |
| Anthropic [上下文工程，2025-09-29](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) → Claude Code [2.1.7，2026-01-14](https://github.com/anthropics/claude-code/releases/tag/v2.1.7) | Claude Code 预载项目指令，用 glob、grep 临时找文件。后者把 MCP 工具搜索默认设为自动，描述超过窗口的 10% 才延迟加载。 | 保留不可丢的约束，大目录只放入口。搜索增加一次往返和漏选风险。10% 是当版策略，未证实为通用阈值。 |
| Anthropic 工程实验 [2025-11-26](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) → [2026-03-24，Removing the sprint construct](https://www.anthropic.com/research/harness-design-long-running-apps) | 早期跨窗口应用构建会过早报完工，用初始化、功能清单和增量测试应对。后文从 Opus 4.5 换到 4.6 后取消固定冲刺，把逐段评估移到末尾，构建者能连续工作两小时以上。 | 可单独消融固定拆解。作者也增加了构建 AI 功能的专项提示，困难部分仍受益于评估。任务、模型和提示同时改变，不能归因为模型升级，也不能当作 Claude Code 已删除此功能的发行记录。 |
| pi 作者[初版设计，2025-11-30](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/) → [1.9.1，2026-12-10](https://github.com/earendil-works/pi/blob/0bf1039d2114805fbbc88d9f5493b70205f55398/packages/coding-agent/CHANGELOG.md#191---2026-12-10) | 作者当时默认给 read、write、edit、bash，称系统提示与工具定义共不足千 token。后续修正导出用量遗漏工具结果、预热、压缩与分支摘要的问题。 | 证明小接口可实现。命令组合、环境隔离和完整计费仍有成本，不能用系统提示长度估算整次任务。 |
| StepCode（Step Code）[引入 ToolSearch](https://github.com/stepfun-ai/Step-Code/commit/e0117e877a7cc0a5b0e52d2cad0eefe299a5ce3d) → [保留常用编排入口](https://github.com/stepfun-ai/Step-Code/commit/762e8730c44bd3d245fbfbd0f58af7c62fcdf841)，均为 2026-12-22 提交 | 增加本地和供应商原生的延迟加载，随后移除重复的 `find_tools`，让计划、任务、子代理、工作流、目标和定时工具常驻。 | 只延迟长尾能力。工具发现、别名解析和供应商兼容仍需维护。两个提交不能说明上线效果或节约比例。 |
| Kimi Code [2.12.0，2026-12-30](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/release-notes/changelog.md#2120-2026-12-30) 与[变更 #6769](https://github.com/MoonshotAI/kimi-code/pull/6769) | 新会话的图片、视频读取并入 `Read`。原来匹配 `ReadMediaFile` 的权限与钩子要迁移。 | 合并工具可减少选择，但策略必须仍能区分资源与行为，旧会话需单验。 |
| OpenAI [使用 Codex 的内部工程案例，2026-02-11](https://openai.com/index/harness-engineering/) | 冗长的 `AGENTS.md` 挤掉任务信息且难以检查。团队改用约百行索引指向分层文档，以检查器和持续集成校验结构与链接。 | 常驻提示可以缩短，前提是知识可定位，且有人维护。百行来自单一仓库，不能转成 CLI 的硬上限。 |

### 直接检验假设的 arXiv 原文

按实验是否直接改变设计排序。以下按预印本使用，会议与奖项另在第二轮核对。

1. [Fan 等，2026-09，§3.1–3.2、表 3–4](https://arxiv.org/html/2609.20804v1#S3)固定循环，在 SWE-bench Verified（500 题）和 Terminal-Bench 2.1（89 题）上更换四种模型。只看前者 128k、T4 上下文管理、完整工具，**关闭 → 开启计划**，Nemotron-3 30B 从 13.6% 到 25.2%，550B 从 67.8% 到 65.8%，后者每题估价从 3.31 到 2.33 美元。弱模型的通过率增益显著，强模型的小差异未证成等效。这里改变的是显式计划机制，没有移除基础循环和停止规则。
2. [Brilliantov 等，2026-09，图 1、§4–5](https://arxiv.org/html/2609.40303v1)在相同基座、硬件和时间预算下，用 Malena 单会话对比四套开源机器学习工程系统，复杂外层搜索未显示稳定优势。图 1 用固定 30 题、24 小时预算。简版仍给剩余时间、验证环境和回合结束后的继续提示。等时不等于等费，有验证分数的竞赛不能代表需求含糊的仓库迁移。
3. [Evaluating AGENTS.md，2026-02，§1、表 2](https://arxiv.org/html/2602.11988v1)区分开发者文件与模型生成文件。两类设置中作者报告平均表现分别约升 4% 和降 3%，推理成本增加超过 20%。可先去掉机器生成的重复仓库简介。两类文件涉及不同样本，不能由此删除用户明确给出的约束，也没有识别提示长度与模型能力的交互。

## 第二轮　主动寻找会使首版失败的证据

### 对照版本，寻找不能由模型代替的工作

| 官方观察点 | 问题、改动与复杂性去向 |
| --- | --- |
| Codex [0.20，2025-08-09](https://github.com/openai/codex/releases/tag/rust-v0.20.0) → [0.40，2025-09-23](https://github.com/openai/codex/releases/tag/rust-v0.40.0) → [GPT-5.1-Codex-Max，2025-11-19](https://openai.com/index/gpt-5-1-codex-max/) | Windows 的 npm 启动入口由旧 TypeScript 回退切到 Rust。0.40 的 GPT-5-Codex 到 220k token 触发自动压缩。随后 Codex-Max 专门训练跨压缩窗口工作。运行时统一、触发策略、模型训练是三个不同变化。不能用后者解释前两者。 |
| Codex [循环说明，2026-01-23](https://openai.com/index/unrolling-the-codex-agent-loop/) → [0.140，06-15](https://github.com/openai/codex/releases/tag/rust-v0.140.0) → [0.180，12-23](https://github.com/openai/codex/releases/tag/rust-v0.180.0) | 推理与工具反馈反复交替。后续允许从 rollout 重建损坏的 SQLite 状态库，压缩判断又纳入即将提交的提示，减少新输入导致的超窗。简短的循环旁仍要保存可重建的事实，预算须覆盖下一请求。 |
| Claude Code [2.1.16，2026-01-22](https://github.com/anthropics/claude-code/releases/tag/v2.1.16) 与 Kimi Code [2.11.0，2026-12-23](https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/release-notes/changelog.md#2110-2026-12-23) | 前者新增任务依赖跟踪，后者修复工具中断后压缩再重开或分叉丢失最新指令。可以把任务图做成可选能力，最新生效的用户指令却不能只存在于模型摘要。 |
| DeepSeek Harness [0.2.1-rc.1，2026-10-17](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-rc.1) → [0.2.2-rc.1，11-04](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.1) | 团队消息直投目标 Inbox，去掉独立发件箱、自动重试和重发去重。调用方不能继续假定这些保证。另一处 `sdk-minimal` 在模型请求和工具执行前先存恢复记录，保存失败就停。后者只适用于该配置，保存意图本身也不能证明动作成功。 |
| ZCode [3.14.3，2026-09-24](https://github.com/zai-org/ZCode/blob/v3.14.3/apps/zcode-cli/packages/core/src/runtime/methods/prompt-admission.ts#L15-L45) → [3.17.2，11-04](https://github.com/zai-org/ZCode/blob/v3.17.2/apps/zcode-cli/packages/core/src/runtime/methods/prompt-admission.ts#L15-L52) 与 [4.2.0，12-07 源码](../../../reference/ZCode/apps/zcode-cli/packages/core/src/runtime/methods/tool-result-settlement.ts#L124-L142) | 异步等待可能使“忙”变“闲”，临时模型选错轮次。新增 `requireQueue` 将排队意图带到运行时。4.2.0 快照另见工具结果整批同步进入两份内存历史，注释明确恢复仍依赖持久化。后者在 3.17.2 [已经存在](https://github.com/zai-org/ZCode/blob/v3.17.2/apps/zcode-cli/packages/core/src/runtime/methods/tool-result-settlement.ts#L49-L69)。 |

### 按奖项与发表类别复核原文

**顶会最佳论文，仅作间接约束。** 本轮核到的获奖工作没有在同一批仓库任务上交叉改变模型、提示长度和编排。

- [Nemotron-Cascade 原文](https://arxiv.org/abs/2512.13607)获 [NeurIPS 2026 主赛道 Best Paper](https://blog.neurips.cc/2026/12/08/neurips-2026-best-paper-awards/)。经分领域强化学习的 14B 模型在三项 LiveCodeBench 评测超过其监督微调教师。应以目标任务的实测能力分层，参数量或发布日期不足以分层。训练和竞赛题结果无法裁定 CLI 要几个工具。
- [Artificial Hivemind 原文](https://arxiv.org/abs/2510.22954)获 [NeurIPS 2025 Best Paper](https://blog.neurips.cc/2025/11/26/announcing-the-neurips-2025-best-paper-awards/)，属[数据集与基准赛道](https://proceedings.neurips.cc/paper_files/paper/2025/hash/754d5a526a5ee5a47220664a0eb92751-Abstract-Datasets_and_Benchmarks_Track.html)。在开放式回答中，同模型重复采样和不同模型之间都可出现趋同。评审实验要测重复漏错率，不能按票数假设独立。原文没有测代码补丁的共错率。

**大厂顶会与直接相关的会议论文。**

- [Google DeepMind](https://deepmind.google/research/publications/48252/) 的 [Huang 等原文](https://arxiv.org/abs/2310.01798)，[ICLR 2024](https://proceedings.iclr.cc/paper_files/paper/2024/hash/8b4add8b0aa8749d80a34ca5d941c355-Abstract-Conference.html)。缺少外部反馈时，推理自纠有时变差。优先给失败输入、实测输出和版本，再比较纯文字反思。研究对象和模型年代限制了外推，不能据此否定带执行反馈的复审。
- [SWE-agent 原文，表 1、3](https://arxiv.org/pdf/2405.15793#page=6)，[NeurIPS 2024](https://proceedings.neurips.cc/paper_files/paper/2024/hash/5a7c947568c1b1328ccc5230172e1e7c-Abstract-Conference.html)。同用 GPT-4 Turbo，SWE-bench Lite 上 Shell-only 解决 11%，专用交互界面达到 18%。这是多项接口变化的合计。更近的 [Fan 等表 3](https://arxiv.org/html/2609.20804v1#S3)也给出反例。完整工具换成以 bash 为主的工作区接口，550B 为 65.8% → 69.4%，Mistral 为 68.6% → 45.4%。两者完整工具成绩相近，删工具的影响却相反。该实验仍保留计划和上下文辅助工具。
- [SWE-MeM 原文](https://arxiv.org/abs/2606.28434)列在 [EMNLP 2026 SAC Highlights 第 13 项](https://2026.emnlp.org/program/awards_papers/#sac-highlights)，不计入最佳论文。它训练模型决定何时压缩、压缩什么，同时保留记忆工具。可开放主动整理上下文，但专门训练过的能力不能直接假定普通模型也具备。

**补充技术报告与实作反例。**

- [Pairing Matters，2026-10](https://arxiv.org/abs/2610.32131)用 6 套运行系统、3 个轻量模型和 100 道 SWE-bench Verified 题做 1,800 次评测。同一模型跨系统解决率最大相差 44 个百分点，系统排名随模型改变。它比较整套系统，无法把差额归到某条提示。至少应按模型报告结果。
- [Towards a Science of Scaling Agent Systems](https://arxiv.org/abs/2512.08296)在可分解财务任务和串行规划上得到方向相反的协作效果，未直接评估本仓库。[Anthropic 编译器实作，2026-02-05](https://www.anthropic.com/research/building-c-compiler)中 16 个代理曾集中修同一处内核构建故障并覆盖彼此改动，借 GCC 混合编译定位不同故障后才得以分工。并行应先有可拆的验收对象和写入边界。该案例没有等费单代理对照。
- [SpecBench，2026-05](https://arxiv.org/abs/2605.21384)将 30 个系统编程任务的公开单项测试与隐藏组合测试分开，公开成绩接近饱和仍有隐藏缺口。差距本身不能说明模型有意投机。[本项目已有反例](../../MODEL-AGENT.md)也能用一个输入选出唯一通过稿，再用第二个输入推翻它。若唯一依据稳定地给错答案，重复读取或追问同一依据都无法建立独立验收。

## 供下一线程推翻的最小架构

**只设一个决策循环。** 每轮给模型目标与最新修订、允许范围、剩余预算、最近观测和取证入口。模型可选择查证、修改候选、请求验收或暂缓，自行决定先后。默认无固定角色链、逐轮自评和全量仓库简介。可先沿用[现有单文件实验](../../MODEL-AGENT.md)的副本与来源查询，通用终端只是一项待测工具。

**主机只承诺它能核实的事。** 行动前按当前授权、版本和预算校验，给可能产生副作用的请求记下标识与意图。行动后记录实际回执，回执丢失先查状态，无法判明就暂缓。摘要可替换，最新指令、未决动作与强制验收记录可单独找回。验收绑定实际候选版本，改稿后重验。区分“通过已知检查”和“已证明满足全部需求”。

### 待测预测与推翻条件

在独立校准集划分能力后，用同一批未见任务、初始副本、工具权限、模型快照、预算和验收器做配对比较，重复采样并按任务聚类报告差值区间。公开检查用于反馈，隐藏组合题只供末次评分。另列误交、错改、漏交、暂缓、总 token、每个正确交付的总成本和耗时，计入失败、摘要和所有子调用。以下均为预测。

| 可推翻的预测 | 最小区分试验与反证 |
| --- | --- |
| P1　模型更强时，强制计划对正确交付的增益缩小 | 交叉比较两档模型 × 开关显式计划，提示其余部分一致。若强档增益稳定地同样大或更大，推翻趋势。若准确率相近而计划更省，仍应保留廉价计划选项。 |
| P2　短提示主要节省重复背景的成本 | 固定编排，比较仅给必需约束、追加重复简介、按需检索简介。另设关键构建命令仅在文档深处的任务。若短版因额外查找更贵或漏掉关键约束，预载该类信息，再复测。 |
| P3　单循环足以处理串行修改，独立评审的增益取决于新证据 | 同预算比较单循环、同证据复审、额外独立测试反馈。将串行修改与可拆故障分开。若同证据复审也稳定降低隐藏误交，撤回默认省略评审的建议。 |
| P4　压缩后的对话不足以恢复写入事实 | 用脚本注入“写成功但回执丢失”和“写前中断”，给两条轨迹相同摘要，再插入撤销授权。若无状态查询也能可靠区分两者，追查额外信息从何而来。任何重复写入、撤权后新写入或错版交付都淘汰该实现。 |

**证据缺口。** 尚缺同一任务族跨代模型、提示长度、工具形态和编排强度的交叉实验。先测 P1、P2 的交互，再决定能否合并简化。先约定业务可接受的误交上限与非劣界，样本不足时保留未决。版本记录只能说明曾经改变了什么，不能替代这组实验。
