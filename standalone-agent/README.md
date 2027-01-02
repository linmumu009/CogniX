# 独立智能体

给它目标、可用操作、限制和已知事实，它决定下一步。给它这一步的回执，它重新判断剩余目标、证据和花费。它可以说“还差一次”“这条路无法保证完成”或“原请求结果未明，先别重发”。

**默认离线运行，基础示例只需 Python 3.11 标准库。** 整个目录可以单独复制。第一阶段在内存中推演，第二阶段在独立目录内实际读写和核验，第三阶段让模型提出可检验的解释、实验和修法。工程副本还需要 Node 和相关 JS 依赖。任务文件是受信的规则说明，程序无法自行发现说明中的事实错误。在线调用需要显式授权，相关命令行使用 `--cognix`，部分研究接口使用 `ledger=Path(...)`，沿用桌面端保存的连接。

## 怎样选择下一步，怎样发现自己判断错了

[首稿复测与交付](feedbacktrial/RESULTS.md) · [逐稿对照](feedbacktrial/RESULTS.html) · [误交与漏验](feedbacktrial/EVIDENCE.md) · [离线复算](feedbacktrial/REPLAY.md) · [下轮设计](feedbacktrial/NEXT.md)

[推理与行动预算](actiontrial/README.md) · [主要结果](actiontrial/RESULTS.md) · [交互核对](actiontrial/RESULTS.html) · [离线复验](actiontrial/REPLAY.md) · [采集前约定](actiontrial/PROTOCOL.md) · [历史修复](actiontrial/work/README.md) · [工具调查](actiontrial/inquiry/README.md) · [独立评分](actiontrial/audit/README.md)

[真实工程原型](fieldtrial/README.md) · [主要结论](fieldtrial/RESULTS.md) · [交互对照](fieldtrial/RESULTS.html) · [复验](fieldtrial/REPLAY.md) · [四种修复流程与三种记录方式](fieldtrial/PROTOCOL.md) · [上游变更](fieldtrial/work/README.md) · [调查情境](fieldtrial/investigation/README.md) · [独立验收](fieldtrial/judge/README.md)

[单循环架构设计](minimal/README.md) · [交互查看 20 个决策情境](minimal/architecture.html) · [实验与反例](minimal/RESULTS.md) · [上游修复对照](minimal/HISTORY.md) · [复核命令](minimal/REPLAY.md)

从一次模型提案开始。查证得到的读数可供下轮思考，只有明确授权的来源才能增加验收条件。在本目录执行 `python -X utf8 -B -S -m minimal`，观察相同的公开样例如何导向不同选择。此示例需要工程目录的 JS 依赖，使用脚本代替模型。

[双模型交叉盲测](crossover/README.md) · [事前约定](crossover/PROTOCOL.md) · [逐题配对分析](crossover/batch/analysis/REPORT.md) · [离线复验](crossover/REPLAY.md)

[新模型还需要旧的提示和流程吗？](research/harness/README.md) · [七个项目和论文](research/harness/EVIDENCE.md) · [架构设计与反驳](research/harness/DESIGN.md) · [换模型后的对照试验草案](research/harness/MODEL-UPGRADE.md)

[第十二阶段模型主导的循环](MODEL-AGENT.md) · [本地参考函数示例](model_agent/conditional/example.json) · [在线试验约定](checks/twelve/PROTOCOL.md)

模型可以自己出题、提出两个实现、查看实测反例并改稿。授权冲突由主机拦截，已确认的行为成为后续版本的必测项。还可以试用事后新增的条件交付动作，让模型在观测前明确委托一次选择。两项离线示例均只写入新副本。

[第十一阶段结果](DELIBERATION.md) · [逐条看改判或自己选问](DELIBERATION.html) · [重放、示例与证据索引](DELIBERATION-REPLAY.md) · [事先约定](checks/eleven/PROTOCOL.md)

以独立控制器为核心，隔离运行多份候选，按声明顺序接收并发预测。主盲测含 12 题和 24 个部署。直接取首选、按输入覆盖度问、多步决策分别通过 10、18、22 组。只查分歧同样通过 22 组，少问 32 次。扩大输入后，四份模型代码仍有共同错误。[检索词专项](checks/eleven_witness/PLAN.md)给出人工提供另一种实现后，由控制器自己选问、复现反例和重新交付的例子。

在本目录运行 `python -X utf8 -B -S -m checks.eleven_review.verify` 可离线核对第十一阶段记录。按[工程依赖说明](INTEGRATED.md)准备 QuickJS 与 TypeScript 后，运行 `python -X utf8 -B -S -m deliberation deliberation/example.json --policy dispute --out runs/catalog-first` 试用只查分歧。请用新目录。查看 `steps.jsonl` 中预先登记的预测与复查，`src-copy/port.js` 是实际副本。示例完全离线，验收只保证已观察的调用。

已知两处漏放后的[补充实验](checks/eleven_extra/PLAN.md)另用 `python -X utf8 -B -S -m challenge_agent challenge_agent/example.json --out runs/challenge-first`。示例在原有预算内查出两处不同的错误，尝试从三份都不合格的实现中组合新稿。只有另列 `extension.allowed` 才能询问原清单以外的输入。

如需用余额再检验一次待交付版本，运行 `python -X utf8 -B -S -m review_choice deliberation/example.json --rule neighbor --out runs/guard-first`。也可以选 `coverage` 或 `stop`。三者共享同一条[补测选择和修订流程](checks/eleven_guard/PLAN.md)，只改变交付前的最后一步。

## 在真实副本中独立工作

[独立程序与示例](INTEGRATED.md) · [四种 Agent 的原子流程图](AGENT-LOOPS.html) · [第十阶段结果与取舍](INTEGRATED-RESULTS.md) · [交互查看任务和补丁](INTEGRATED.html) · [核验与重放](INTEGRATED-REPLAY.md) · [预先固定的规则](checks/tenth/PROTOCOL.md)

用浏览器打开 `AGENT-LOOPS.html`，即可离线对照独立 Agent、DeepSeek Harness、ZCode 和 Codex CLI 0.117.0 的主循环。点击 A 到 I 的色标对齐四方共有的职责，点击「读取示例」追踪工具从启动到回填的路径。数字 1、2、3 表示单独画出该职责的图数。单图可见不代表其他产品缺少这项能力。页面支持单图 SVG 导出和整页打印。点击节点可查看输入、输出及源码位置，访问 GitHub 上的源码需要联网。

工程 Agent 在隔离副本中定位、修改和验证。运行它需要 Node、QuickJS 和 TypeScript。相同桌面模型下与 Codex、DeepSeek Harness、ZCode 的 32 组主比较中，四方分别合格 29、22、21、23 次。另有 8 组复测与失败稿补测。查看器可离线查看每份补丁，包括事后发现的格式回归。实验统一工具和模型，结果无法直接推断默认产品的表现。

## 哪些前提从未单独检验过？

[第九阶段实测](PREMISES.md) · [查看每份反例与修复](PREMISES.html) · [首轮分组和成本](PREMISES-RESULTS.md) · [离线复核及自定义调用](PREMISES-REPLAY.md)

[独立检验程序](premise_agent/review.py)从已有调用里找出总是一起变化的条件。模型可以提出其他实验。可否阻止交付由委托范围和可复现的实测结果决定。四个库的首轮对照与新增现场组分别计分。整个实验没有接入产品发布路径。

在本目录运行 `python -X utf8 -B -S -m probe_premises` 可以查看本地实验计划。准备好[重放依赖](PREMISES-REPLAY.md)后增加 `--preserve-all`，可以按明确的全范围兼容要求检验独立副本。参数值已全部列明时，可以用 `--all-combinations` 比较修复前后哪些输入从正确变成了错误。运行 `python -X utf8 -B -S -m probe_premises --fold current --feedback --preserve-all` 可重现一份评分后才发现的漏放。[组合对照示例](PREMISES-REPLAY.md#重现现场漏放与新增错误)也能检查修复新引入的限制。这些命令都不请求模型。

## 有差异就该阻止交付吗？

[第八阶段报告](ADJUDICATION.md) · [交互查看裁决](ADJUDICATION.html) · [重放与核账](ADJUDICATION-REPLAY.md) · [仓库断言复验](checks/duty_review/CONSUMERS.md)

在本目录运行 `python -X utf8 -B -S -m checks.duty_review --tables-only` 核对两批封存回执、评分和用量。查看器能切换同一份修改的调用约定。所有否决只影响实验副本。

[第八阶段实验约定](checks/duty/PROTOCOL.md)用 16 组上游修复检验继续调查与阻止交付的条件。[裁决程序](adjudication/review.py)只对受委托的输入和结果做决定。准备好[离线依赖](RESPONSIBILITY.md)后，在本目录运行 `python -X utf8 -B -S -m checks.duty check` 核对输入和验收。该命令不需要模型。

[调用方约定复验](checks/authority/PROTOCOL.md)将同一份配置变更交给不同模拟客户。[裁决程序](scope_agent/decision.py)选择能改变处置的检查。运行 `python -X utf8 -B -S -m checks.authority check` 可离线核对两套规划算法、来源失效和调用者样例。

## 现有验收通过后，还需要继续检查吗？

[第七阶段报告](RESPONSIBILITY-VERIFICATION.md) · [主实验 146 个起点](RESPONSIBILITY.html) · [上游复验](RESPONSIBILITY-HISTORY.md) · [查看复验 24 份记录](RESPONSIBILITY-HISTORY.html) · [重放与核账](RESPONSIBILITY.md)

在有意构造的 96 份配对起点上，已有验收、固定扩展、自主实验分别合格 48、66、93 份。32 份现场初稿对应 26、26、25 份。自主组曾拒交正确实现，没有通过预定的零损失门槛。运行 `python -X utf8 -B -S -m checks.delivery_review --tables-only` 可用 Python 离线核对两批数据，不需要模型或桌面凭据。

[第七阶段实验约定](checks/responsibility/PROTOCOL.md)在同一份合格补丁上比较直接交付、固定扩展检查和自主实验。使用第六阶段的 Node 24 与 QuickJS 依赖。运行 `python -X utf8 -B -S -m checks.responsibility check` 可核对封存条件和 19 对补丁，不调用模型。

[补充复核](checks/green_review/PROTOCOL.md)用原仓库测试、真实调用路径和上游测试加强入口，分开测量实验复用与定位成本。

[历史复验](checks/lineage/PROTOCOL.md)选取八次真实的上游修复，用后来增加的断言复核交付。修复前后共 16 份，三种机制分别合格 8、9、9 份。另有 8 份现场初稿中 5 份通过入口，分别合格 2、3、3 份。可对照[相同修复的复验与旧实验复用](checks/delivery_review/REVIEW.md)。准备好[离线依赖](RESPONSIBILITY.md)后，运行 `python -X utf8 -B -S -u -m checks.delivery_review` 重放两项研究。

## 在真实工程任务上能节省什么？

[第六阶段比较报告](ENGINEERING-VERIFICATION.md) · [逐步查看 168 份副本](ENGINEERING.html) · [逐次数据](checks/engineering_review/attempts.csv)

同一模型、同一工作台的 12 项真实模块任务各运行三次。独立 Agent、Codex 和 ZCode 均合格 36 次，DeepSeek Harness 合格 27 次。请求数分别为 54、90、93、89。去掉首次读取和写入恢复，独立组与 Codex 的请求差距在主比较对应子集内消失。另有一份通过正式验收的独立组补丁改变了队列推进的时机。

[第六阶段实验约定](checks/engineering/PROTOCOL.md)给出四方同模型比较、纯模型消融和独立复测的具体条件。工程实验额外使用 Node 24 与 QuickJS，依赖和临时文件留在本目录内。在这里运行 `npm ci --prefix engineering --ignore-scripts --no-audit --no-fund`，再用 `python -X utf8 -B -S -m checks.engineering check` 离线检查封存清单。

[第六阶段复核说明](ENGINEERING.md)介绍如何还原每次操作，区分原有测试、预先登记的验收与额外边界检查，以及在两个执行引擎中检查同一份文件。

## 如果两个解释一直都对，为什么还要继续查？

[第五阶段 D 使用说明](DISCOVERY.md)介绍怎样构造新的表示、允许模型提出建议、验证候选并学习何时值得再查。查看[验证记录](DISCOVERY-VERIFICATION.md)了解前两次失败、第三次通过、离线追加验证和仍会漏掉的变化。

先运行 `python -X utf8 -B -S -m checks.cache_files`。它在临时目录实查文件，重放一份真实模型回执。看智能体如何从旧错误中学到新的抽查条件，在交付证据不变时随风险和费用改变决定。

最新的独立接口是 `from reflection import Agent, work`。`python -B -S -m checks.short_tables` 可离线重算[追加验证](checks/short_tables/PROTOCOL.md)，`python -B -S -m checks.short_tables.coverage` 穷举小表的两个方向。`python -B -S -m checks.tie_review` 比较同价时选择不同输入会漏掉哪些反例。

运行 `python -B -S -m checks.window_proof`，检查已学会的 77 条公式在固定出题规律下能否适用于任意长度至少为 4 的输入。只有复核程序知道生成规律，智能体仍须从实测中决定何时应该怀疑。

[第三次试验](checks/relations/PROTOCOL.md)把新表示的形成、主动抽查与撤回放到同一条记录上。`relations.agent.work(owner, brief, observer)` 使用本地组合，显式传入 `ledger=Path(...)` 才允许通过桌面端提案。

运行 `python -X utf8 -B -S -m checks.relations demo --round E --family turn` 查看一份真实提案如何变成可迁移的规则。用 `--round F --family exception` 查看一个没有学会的案例。运行 `python -X utf8 -B -S -m checks.relations` 可离线重算[第三次结果](checks/relations/summary.json)。

在浏览器打开本地 [DISCOVERY.html](DISCOVERY.html)。固定同一份学习经历、验收证据和后续任务，把单价从 10 调到 11，观察智能体什么时候多查一项，再揭晓环境变化。运行 `python -B -S -m checks.doubt_demo` 可离线逐项复核。

修订版的独立入口是 `python -B -S -m synthesis --help`。先在本地从观测中归纳可移用的片段，检查缩短输入能否保留现有区别。仅在仍需要解释且得到了明确授权时调用桌面模型。[修订试验](checks/synthesis/PROTOCOL.md)区分原题重放和新关系复核。

在本目录运行 `python -B -S -m checks.discovery blind`。给它一个模型曾建议的局部特征，另一个解释由智能体自己构造。两种解释对已有记录和下一整批输入的预测完全一致。观察它还能提出什么问题，权限不足时又如何停止。

[第五阶段 D 实验约定](checks/discovery/PROTOCOL.md)列出新特征、重新组合和主动抽查的验证方法。`python -B -S -m discovery --help` 提供独立任务接口。读取和重放默认离线。调用模型必须显式授权。

运行 `python -B -S -m checks.discovery demo --family both_pairs` 查看从两种相邻关系构造新判断的记录。`python -B -S -m checks.transfer_review` 重建一项补充验证，检查同一份经验能否驱动主动抽查、撤回和重学。

## 上一次学到的区别，换个任务还管用吗？

在本目录运行 `python -X utf8 -B -S -m checks.concept_files`，观看智能体在临时目录里核对文件、自行设计实验并在处理方式改变后重学。加 `--job 34` 可查看一次撤回的实测依据。

[第五阶段 C](CONCEPTS.md)让智能体从记录中归纳一个可执行的规则，预先写下预测，再用另一批数据核对。旧经验可以决定先查哪里，每次交付仍须本题实测。下面先从旧记录学习，再给一个与预期不符的读数。最后一条从空白经验开始，验收后让它自己决定下一次实验。

```powershell
python -B -S -m concepts learn
python -B -S -m concepts inspect --past examples/concepts/past.json --see 0
python -B -S -m concepts run --widths 2 3 4 5 --research-budget 18 --see 0 1
```

[验证报告](CONCEPTS-VERIFICATION.md)还原了一个连做三项正确交付、却漏看 22 个预测错误的例子。运行 `python -B -S -m checks.concepts` 重放两轮正式计分，`python -B -S -m checks.concept_review` 复查补充实验。

## 已有经验都吻合，还要问什么？

[第五阶段离线实验](INQUIRY.md)从已复核的记录、当前做法和目标出发。智能体可以追查一次错误，也能在旧解释仍说得通时，找出两种解释会做出不同决定的地方。它会列出依据、预计费用和每种回答的后果。全程不读取桌面配置，不调用模型。

在本目录运行。前两条用同一份历史，第三条让智能体从一次判断失败中连续提出两轮对照问题。这里的读数由操作者模拟。

```shell
python -B -S . inquire
python -B -S . inquire --see 0
python -B -S . inquire examples/inquiry/contrast.json --see 0 1
```

[验证记录](INQUIRY-VERIFICATION.md)列出两轮正式结果、每次提问的代价和给错前提时的失败例。运行 `python -X utf8 -B -S -m checks.inquiry_chain` 可重放一次连续纠错，`python -B -S -m checks.inquiry` 可复算封存实验。

## 比较一次决定的收益和代价

[第四阶段结论](COMPARISON.md)对照了专用算法、同一份模型提案的两种处理方式，以及 Codex、DeepSeek Harness、ZCode 的真实 CLI。[逐题证据](COMPARISON.html)可在浏览器离线打开，筛选失败、查看预测和实测，或切换实验观察第三种解释何时被遗漏。

在本目录执行以下命令。第一条核对[预先约定](checks/field/PROTOCOL.md)与逐条证据，第二条复算统计，第三条在全新目录保留第 1 题的实际副本。均不调用模型。

```shell
python -B -S -m checks.field_audit
python -B -S -m checks.field_stats
python -B -S -m checks.field_replay t01 checked runs/see-t01
```

[复核说明](checks/field/REPLAY.md)列出全量重建、故障对照、三种客户端版本和真实运行的条件。新实验入口为 `python -B -S -m comparison.study --help`。只有 `run` 同时提供 `--cognix` 和请求额度时才会发起真实模型调用。

## 观察一次反证怎样改变修法

在仓库根目录运行。用同一份提案，分别测试两个能解释原样本的导出器。程序先记录预测，再根据实际读数决定撤回或保留原解释，最后核对两份真实修改。此命令只做离线回放，不产生 API 费用。

```shell
python standalone-agent study replay standalone-agent/runs/see-revision --tape standalone-agent/checks/studies/revised/round-1.json
```

[第三阶段操作说明](STUDY.md)按文件列出推翻原解释的证据，以及用桌面模型试新样本的方式。[验证记录](STUDY-VERIFICATION.md)保留首批失败、整批复验、错误提案对照和中断恢复。

## 在真实副本上试一次

在仓库根目录运行。第一次初始化需要一个全新的目录。中断后对同一目录再运行第二条。

```shell
python standalone-agent copy init standalone-agent/runs/demo --loss collect
python standalone-agent copy run standalone-agent/runs/demo
```

程序自己选择读哪份清单、是否补取、怎样生成候选和何时交付。也可提供两个已有的 Markdown 目录，让它对照新旧内容，实际生成并核对修订版。所有效果都留在本次副本内。

[第二阶段操作说明](COPY.md)包含真实手册、半页写入时中断、撤回证据和更改任务的复现命令。另见[第二阶段验证记录](COPY-VERIFICATION.md)。下面的推演和模型咨询入口仍可单独使用。

## 在内存中做一次决定

在仓库根目录运行。复制本目录后，在它的上级目录执行同样命令。

```shell
python standalone-agent
python standalone-agent --interactive
```

默认任务是[修复缺页的副本](examples/packing.json)。可能在采集、合并或装包时丢页。必须说清第一次丢失的位置，还要核对新副本。只有四次操作，重建会清掉旧清单。**交互时你只扮演环境，选择看到的结果，程序自己选动作。** 回车结束。

| 环境给出的读数 | 程序选出的路径 | 已用 |
| --- | --- | ---: |
| 已丢 → 成功 → 成功 → 通过 | 查采集 → 补取 → 重建 → 核对 | 4 |
| 仍在 → 已丢 → 成功 → 通过 | 查采集 → 查合并 → 重建 → 核对 | 4 |
| 仍在 → 仍在 → 成功 → 通过 | 查采集 → 查合并 → 重建 → 核对 | 4 |

先查合并也有机会成功。但若读到“已丢”，采集与合并仍都有可能。最坏还要一次定位、一次补取、重建和核对，共需五次。运行时可以直接看到这条反例。

下面的命令均在本目录执行。一次调用从头开始。三个输入模式 `--see`、`--interactive`、`--events` 互斥。

```shell
cd standalone-agent
python . --see 仍在 已丢 成功 通过
python . examples/missing-signal.json --read-cost 1
python . examples/route.json --see 境内 已制单 吻合
python . --events examples/receipt.jsonl
python . examples/review.json --events examples/review.jsonl --json
```

- [缺少可靠观察](examples/missing-signal.json)把额外工作移到中间。预算四次，最坏需要五次。若有价格为一的新读数，它必须能把合并与另外两种原因分开。`--read-cost` 仅分析这个假设，不会添加工具、放宽信任或扣费。
- [选择运单路线](examples/route.json)的廉价读数可能模糊。程序会选原件。境内标准与加急无需继续细分。
- [等待回执](examples/receipt.jsonl)包含重复读数、已发出的重建和提案者更换。结果是 `reconcile`，余一次。
- [副本复核](examples/review.json)搭配[事件记录](examples/review.jsonl)，撤销提交权并撤回旧计数依据。独立逐页检查仍然有效，最后一次留给原受理单的结果查询。

## 可选地使用 CogniX 已保存的模型

以下是第一阶段的一次动作咨询。第三阶段的多轮请求额度和中断规则单列在[提案实验](STUDY.md)中。

在已有桌面端开发环境的仓库根目录运行。第一条只核对连接信息，第二条**最多请求模型一次，可能产生 API 费用**。

```shell
python standalone-agent --cognix-info
python standalone-agent --cognix
```

默认使用桌面端当前选中对话已保存的 API 供应商、协议、模型和连接版本。可在任一命令后加 `--connection 供应商ID 模型ID` 指定桌面端保存的组合。已停用、未授权或版本过期的连接会被拒绝。此入口只用桌面 API 供应商，不读取订阅账号或原生 CLI 的登录态，也不会借用另一家供应商的密钥。

- **输入**　程序先独立做决定。请求只包含固定说明和编号化的剩余情况、事实、目标、可用权限和可信来源允许的动作、费用、条件与可能结果。编号保留任务结构，仍须确认该结构允许交给所选供应商。不会发送对话正文、文件内容、原始名称、完整回执、路径或本地计算出的答案。
- **输出**　模型只能建议一个动作编号或弃权。JSON 中的 `cognix.choice` 为建议，顶层 `choice` 始终由本地决策器确定。两者可能一致，也可能是可行备选或未通过核验。模型不能直接调用工具、修改权限、替代证据或更改预算。
- **计费**　`--see` 与 `--events` 先在本地重放，再就当前状态咨询一次。`--interactive` 只在首次决定时咨询。已能交付、等待处理、存在冲突、达到搜索上限或没有候选时跳过请求。模型服务费用与模拟操作额度分开。超时、错误及无效回答均不自动重试。连接或请求失败时退出码为 3，推演结果仍可查看。
- **连接**　[适配器](decision_agent/cognix.py)仅在显式启用时启动[无窗口进程](cognix/desktop.cjs)，通过桌面端已有的 [ProviderStore](../desktop/providers.cjs) 和 Electron 的 [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 使用凭据。密钥只在桌面侧用于所选服务的认证。程序不把它写入 Python、进程参数或任务文件。请求禁止重定向。Responses 请求设置 `store=false`。有明确且受支持的推理档位时沿用该档位，未指定且支持 `none` 时本次短答用 `none`，不改写设置。[百炼 Responses 参数说明](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-responses)

在线入口依赖仓库的 `desktop/`、`build/shared/` 和桌面开发构建缓存的 Electron。首次准备可按[开发说明](../docs/development.md)构建桌面端。单独复制本目录仍可离线运行。连接模块的本地模拟测试在本目录执行 `node --test cognix/connection.test.cjs`，不接触真实档案，也不请求模型。

## 怎样读结论

`--json` 给出完整结果。进程退出码 0 表示成功生成判断，是否交付看 `status`。输入错误返回 2。

| `status` | 含义 |
| --- | --- |
| `act` | `choice` 为推荐行动，`feasible` 列出所有能保证按预算完成的首步 |
| `deliver` | 所有当前目标均有依据，且没有未决尝试。只表示模拟任务达到标准 |
| `over_budget` | 有保证方案，`minimum` 给出最低最坏费用，`slack` 的负值显示缺口 |
| `no_strategy` | 在当前规则下，即使增加预算也无法保证所有分支成功 |
| `unknown` | 搜索触及上限，未得出可行性结论，`feasible` 为 `null` |
| `reserved` / `reconcile` | 已预留未派发，或已模拟派发、尚待核实原尝试 |
| `conflict` | 记录与规则不相容或有效性无法确认。冻结选择，须重新核实现场 |

每项 `goals` 分开报告证据不足、支持、反驳或正反证据并存。某个未决动作可能推翻既有结论时，该项标为待定。程序能记住原因但拿不出规定的凭据，这时 `answer` 有值而 `met` 仍为假。

在 `options` 下查看每个候选。被挡住的动作列出缺失的许可、来源或条件。可执行但无法保证交付的动作给出一条不利读数 `witness`。每条 `outcomes` 都列出剩余情况、事实、预算、最低费用和能否继续。只有余量足够且仍需行动时才推荐后续步骤。

## 写一份自己的任务

将下面内容用 UTF-8 保存为 `switch.json`，运行 `python . switch.json`。任务只给出可能情况，没有正确答案字段或指定首步。把预算改成 0 或移除受信来源，可以分别看到额度不足和没有可靠方案。

```json
{
  "scope": "device@1",
  "budget": 1,
  "cases": ["开", "关"],
  "permissions": ["读"],
  "trusted": ["面板"],
  "goals": [{"id": "开关状态", "identify": true}],
  "actions": [{
    "id": "看灯", "kind": "observe", "cost": 1,
    "permissions": ["读"], "sources": ["面板"],
    "outcomes": [
      {"label": "亮", "cases": ["开"]},
      {"label": "灭", "cases": ["关"]}
    ]
  }]
}
```

[任务解析](decision_agent/model.py)会拒绝重复 JSON 键、未知字段、空的初始目标集、缺少可能读数的情况及非正行动费用。

| 字段 | 约定 |
| --- | --- |
| `scope`、`budget`、`cases` | 对象及版本标识、非负整数额度、非空的可能情况列表。一次任务中真实情况固定，程序看不到它 |
| `permissions`、`trusted`、可选 `initial` | 授权、可信来源、初始公开事实。初始事实是本次推演的前提，可由明确的动作移除 |
| `goals` | 每个目标有唯一 `id`。所有目标须在同一个可见状态同时成立 |
| `identify: true` 或 `answers` | 前者要求唯一定位，后者将每种情况映射到答案。剩余情况给出相同答案即可 |
| `evidence`、`against` | 支持与反对证据。每个内层列表要求全部具备，外层列表满足一组即可。答案条件与正证据同时声明时两者都要满足。任何反证成立都阻止该项通过 |
| `actions` | 每项须有 `id`、`kind`、正整数 `cost`、`permissions`、非空 `sources` 和 `outcomes`。所需权限、来源须全部可用 |
| 可选 `requires`、`unless`、`needs_if` | 分别要求事实全部具备、列出的事实都未持有、某组情况仍有任一可能时须持有指定事实，例如 `{"已补取":["采集"]}` |
| `outcomes` | 每个 `label` 在动作内唯一。可选 `cases` 默认为全部。各读数可重叠，合起来须覆盖全部情况。同一读数只能产生一套公开的事实变化 |
| 可选 `add`、`remove` | 增加或移除事实。能使事实消失的操作须为 `change`，其余可为 `observe`。会产生外部效果的步骤应标为 `change` |
| 可选 `wait` | 非负整数，仅用于等价首步之间的比较。没有模拟真实时间或期限 |

每个目标至少应有答案条件或正证据要求。事实是明确命名的记录，缺失不自动构成反证。`unless` 只测试当前记录，若需证明某事从未发生，必须另设正面凭据。操作的启动条件与回执的证明来源分别声明。两项检查若共同依赖某份原件，须把它列入两者的 `sources`。

## 决策规则

[选择器](decision_agent/planner.py)以“剩余可能情况和公开事实”为状态。先检查每个动作是否在所有剩余情况下都允许，再按**可见读数**分支。同一读数背后可能仍有多个原因，后续决策必须能同时处理它们。

完成状态的费用为零。其他状态的最低保证费用满足

```text
动作费用 = 该动作的成本 + 各种可能读数中最大的后续费用
状态费用 = 所有合法动作费用的最小值
```

程序先枚举可达状态，再从完成状态逆向计算。某个动作的所有结果都能完成，才可用它证明当前状态能完成。成本严格为正，所以能保证完成的最优路径费用逐步下降。一个只靠“下次大概会成功”才能脱出的环无法取得保证。费用相同时，先剔除要求严格更多权限的动作。其余动作若都给出了等待上限，优先选等待最短的，最后按声明顺序打破平局。

默认每次搜索最多 12,000 个状态和 120,000 条带读数的转移，可用 `--max-states` 与 `--max-transitions` 调整。额外读数分析另限 10 种剩余情况。它会列出付费后仍不能一起解决的最小组合，尝试给出一个能拆开全部组合的二值划分。是否真有这种读数，仍需独立核实。

## 事件、重放与接入边界

[会话](decision_agent/session.py)一次只接纳一个在途尝试。JSONL 每行一条来自受信宿主的事件。行动回执中的普通文字永远按读数处理。

| 事件 `type` | 其余字段及效果 |
| --- | --- |
| `reserve` / `begin` | `id`、`action`。动作名用来核对当下选择，不能覆盖它。前者预留，后者预留并模拟派发 |
| `release` / `dispatch` | `id`。释放未派发的预留，或将预留转为已用 |
| `receipt` | `id`、`scope`、`label`。相同回执只算一次。错版读取仍计费。错版回执无法结清可能生效的变更 |
| `no_effect` | `id`。宿主确认原请求没有且不再可能生效。已用费用保留，超时本身不构成这种确认 |
| `revise` | `base`、`goals`、`permissions`。从修订 1 开始，只能在原任务内重新指定目标和权限子集。释放旧预留，保留已用和未决项 |
| `withdraw` | `source`。撤销来源，重算相关读数。已确认变更的语义失效时冻结，不能自行假定世界已复原 |
| `proposer` | `name`。只改提案者标识，不授予能力 |

Python 调用方可以完全省略动作名。下面的 `begin` 会自行选择并模拟第一步。

```python
from pathlib import Path
from decision_agent import Problem, Session
from decision_agent.model import parse_json

task = parse_json(Path("examples/packing.json").read_text(encoding="utf-8"))
agent = Session(Problem.read(task))
print(agent.begin("r1"))                       # 查采集
agent.receive("r1", agent.problem.scope, "仍在")
print(agent.decide()["choice"])              # 查合并
```

重放会重新核对每一步是否符合当前选择规则。它用于复现实验，不提供断电恢复、身份认证或对外部服务的调用保证。状态空间可能随事实数指数增长。当前实现只优化明确任务内的最坏操作费用，不对开放环境、平均性能或三种现有 CLI 的相对水平作推断。

## 核验

在本目录执行。最后一行通过 UTF-8 管道把完整状态图交给独立核验器。它只核验给定有效任务的**初始决定**，有历史的会话由另行回放核对。达到搜索上限或存在未决尝试时没有完整证明。

```shell
python -B -S -m unittest discover
python -B -S -m checks.sweep --limit 25
python -B -S -m decision_agent examples/packing.json --proof | python -B -S -m checks.certificate examples/packing.json -
```

见[第一阶段验证记录](VERIFICATION.md)中的完整命令、逐题结果、发现的问题和下一阶段边界。
