# 第五阶段 C　从一次区分到可撤回的经验

[上一阶段](INQUIRY.md)能问“哪两种情况值得分开”。这一步要回答“换一批对象，把上次学到的区别带过去，会让我更早拿到足够的证据吗？”

在 `standalone-agent` 目录运行以下命令。仅需 Python 3.11 标准库，不读取桌面配置，不调用模型。新入口 `concepts` 单独运行，保留前面已经计分的程序。示例的回执由操作者模拟，正式实验由另一侧按提问逐个返回实测值。

## 直接观看一次自主学习

```powershell
python -X utf8 -B -S -m checks.concept_files
python -B -S -m checks.concept_files --job 34
```

这个[文件演示](checks/concept_files.py)从空白记录开始，在临时目录反复导出三份等长的 Markdown 文件。每个开关原先把文件轮换一次，第 33 项起改为覆盖。智能体只知道每项开关输入、检查价格和验收目标，交付与研究的读数都由实际比较文件得到。它要自行选择实验。实验方不会通知它机制何时改变。运行结束后移除临时文件。

第一条展示 64 项中的关键转折。第二条也从头运行，只输出第 34 项的完整依据。`reads` 中的 `prediction` 是任务开始时写下的预测，`value` 是本次实测。`binding.rejected` 列出失效的用法，`experiments` 列出后续实验、事先预测和实际读数。用 `--json` 可以查看全部任务。

## 先看一次会出错的迁移

五份文件经过不同处理，任务是找出是否至少有一份目标页偏离原件。[新任务](examples/concepts/new.json)只提供六个二值开关、项目和检查价格。[旧复核](examples/concepts/past.json)有 2、3、4 列，名字全都不同。

```powershell
python -B -S -m concepts learn
python -B -S -m concepts inspect
python -B -S -m concepts inspect --past examples/concepts/past.json
python -B -S -m concepts inspect --past examples/concepts/past.json --see 0
python -B -S -m concepts inspect --past examples/concepts/past.json --see 0 1 --json
```

1. 空白经验先查「导言」。看过三组记录后，先查「目录」。此时即使预测为 1 也不能判定存在偏差。
2. 实测「目录」为 0。按全部六列计算的方式立即失效。略去「装订」「装包」「分页」中的任一列尚能解释这次读数，不能武断选定一列。
3. 接着查「附录」。实测为 1 才可以交付肯定结论。证据只有「附录」。任务已经解决，干扰列仍未确定。`binding.rejected` 可追溯哪次实测推翻了哪一种用法。

`--see` 每次从头按提问顺序重放。也可从保存的报告继续。下面的管道把第一条命令的回执交给第二条。只重放 `receipts`，忽略上次声称的结论。单独运行第二条时可将 `-` 换成 UTF-8 报告路径。任务、历史、提问顺序必须与出票时相同。

```powershell
python -B -S -m concepts inspect --past examples/concepts/past.json --see 0 --json |
  python -B -S -m concepts inspect --past examples/concepts/past.json --receipts - --see 1
```

## 没有教学批次时，谁来安排学习

`run` 先完成委托，之后才可用另行授予的实验额度。第一条不给研究权限。第二条授权控制 2 至 5 列的输入，付完两次验收费用后，它会主动询问实验输入 `00`。第三条提供全部模拟读数。可以在任意读数后用 `--json` 和 `--receipts` 恢复，研究许可也必须保持一致。

```powershell
python -B -S -m concepts run --see 0 1
python -B -S -m concepts run --widths 2 3 4 5 --research-budget 18 --see 0 1
python -B -S -m concepts run --widths 2 3 4 5 --research-budget 18 --see 0 1 0 1 1 0 0 1 1 0 0 1 0 1 1 0 0 1 1 0
```

最后一条中，智能体自主安排三组共 18 次观察。先花 4 次保留分歧，再花 6 次得到候选，最后在另一种长度上预报并完整核对 8 次。初次任务已经凭两次实测交付，后续研究不改写这次交付。能否收回 18 次成本，只有在之后的使用中才能检验。

对每种获准且未用过的长度 `w`，实验包含从全零到全一的每个计数，混合输入各选正反两种排列，合计 `2w` 次。尚无唯一候选时，按单位成本区分多少对解释来选。已有候选时，优先检验能让其他解释产生分歧的长度，即使已没有对手也要独立复核。预算不足以做完一组时不启动该组。研究额度以本次授权为限，跨轮总额由授权方扣减。连续实验会逐轮扣除已经使用的部分。

## 一条经验如何获得使用资格

[搜索器](concepts/machines.py)从状态 0 开始枚举一至三个状态的程序。每个状态给出读到 0 或 1 后的去向，以及在此结束时的输出。两种转移必须可交换，因此任意相邻换位保持预测。去掉状态改名、不可达状态和可合并状态后有 80 种程序。这个范围由设计者给定，程序本身由搜索产生。外部读数可以违反全部假设。

|阶段|需要的证据|允许做什么|
|---|---|---|
|积累或歧义|已测数据，可能有多个同样简单的解释|找出能令预测分叉的输入，或请求更多经历|
|候选|至少两种长度、实测过两类结果，且只有一个状态数最少的相容程序|提前写出预测，设计下一次实验|
|通过复核|新的独立长度、事前预测全部正确、完整审查、每种 1 的个数都覆盖，且有两类结果|影响同一口径下新任务的检查顺序|
|局部修正|全列用法失败，忽略恰好一列的用法至少还有一种相容|在当次任务里保留所有相容用法，下次重审|
|撤回|全列及允许的每种省略方式都有实测反例|当场停止借用，交付后另起一轮，旧支持不能给替代候选背书|
|无法解释|本批实测与当前全列程序范围不相容|保留一组再删一项便可解释的冲突记录，暂不追加同类实验|

[学习记录](concepts/learning.py)按验收口径隔离。门槛任务中偏向性挑选的局部读数可以形成或推翻候选，不能单独让它通过复核。一个通过复核的程序若在撤回前连一次有区分力的普通任务都没能按原用法正确预报已测项并提前交付，就暂停自动付费研究。新的候选需要在另一种长度上正确预测两类实测，才有机会恢复主动验证。也可以接受新的完整独立复核。提前交付只说明有节约的机会，实际盈亏要与对照计算。

[检查顺序](concepts/choice.py)优先采用通过复核且仍有区分力的预测。若没有，按本题实测过滤所有全列和单列省略用法。相同预测向量只投一票。对还差 `a` 个 1 即可肯定、还差 `b` 个 0 即可否定的任务，优先取 `(p/a + (1−p)/b) / 价格` 较高的项目。`p` 是预测为 1 的票数占比，无相容解释时取一半。这是启发式排序，未经概率校准，也不保证最省。

[交付判据](concepts/task.py)只读本题实测。有 `N` 项，已看到 `u` 个 1 和 `v` 个 0，则总数只能保证在 `[u, N−v]`。询问是否至少 `k` 项时，`u ≥ k` 才肯定，`N−v < k` 才否定。区间跨越门槛时，余项仍能分别补成两种答案。完整明细必须全部读取。任意一项都可能决定最后的答案，因此启动前要求许可和预算足以读完全部项目，实际只按已请求的项目计费。

## 哪些结论可以证明

```powershell
python -B -S -m concepts handoff examples/concepts/two.json
python -B -S -m concepts handoff
python -B -S -m concepts handoff --word 11001011
python -B -S -m concepts handoff --recover '1?001011' --tag 1
```

[交接推导](concepts/handoff.py)从上一阶段的冲突划分出发，用全零记录统一两种记号的方向。只见两列时，数 0 或数 1 的奇偶性都说得通，输入 `0` 就能分开它们。再给三列的划分，仍有两种相容程序，其中最简单的只剩一种。它在读 1 时切换状态，读 0 时保持，最后输出状态。

为何这一次可以外推到任意长度？同时运行两份程序，只允许两串在一个位置不同。记录两份状态及是否已经出现差异，共至多 `2q²` 种状态组合，`q` 是程序状态数。如果出现已经不同而输出相同的组合，就给出最短反例。若搜索完所有可达组合都没有反例，两个补全必然给出不同记号。正确保留原记号且缺失位置已知时，唯一补全由此得到保证。缺两位、位置未知、原记号出错都超出证明范围。

文件是否偏离原件由外部系统决定。即使所有已读项目都符合预测，未读项目仍可能改变。独立复核只给出有条件的使用资格。覆盖每种计数也没有覆盖每一种排列。

## 换自己的题面与保存记录

- `inspect` 或 `run` 后可接 UTF-8 任务文件。`scope` 为唯一任务版本，`criterion` 是外部给出的验收口径，`fields` 为 1 至 32 个不同的列名。每题 1 至 128 个 `items`，每项含唯一 `id`、等宽二值串 `x` 和可选正整数 `cost`，默认 1。`budget` 为非负整数。可用 `blocked` 列出禁读编号。`goal` 默认 `"detail"`，或给 `{"at_least": 1}` 一类的门槛。看[任务样例](examples/concepts/new.json)。
- `learn` 接受[完整历史复核数组](examples/concepts/past.json)，每项有版本、口径、列名和 `observations` 数组。`inspect --past` 可以直接使用。`--book` 用于已保存的记录。`propose` 只输出建议的实验与价格。各命令可用 `--help` 查看参数。
- `--save` 只向已有目录中的新文件写入完成的记录。每本上限 256 个事件。读入时由任务和原始回执重建。`revoke` 撤销一批来源后，保守清空同一口径的全部推断，其他口径不受影响。摘要校验可发现不一致，无法认证读数来源。操作者仍须保证版本、口径、测量和授权真实。
- `Book` 管理提交与撤销。`Episode` 提供 `decide()`、`receive({"ticket": ..., "value": 0})`、`result()`、`completed()`。成功后返回独立的新记录，调用方保管新版本。`--see` 只是模拟输入的便利接口，不能替代真实回执。

```powershell
python -B -S -m concepts learn --save runs/concepts-first.json
python -B -S -m concepts inspect --book runs/concepts-first.json --see 0 1
python -B -S -m concepts revoke runs/concepts-first.json 核对甲 --save runs/concepts-revoked.json
python -B -S -m concepts inspect --book runs/concepts-revoked.json
```

## 复查

见[验证报告与失败案例](CONCEPTS-VERIFICATION.md)，包括 32 条连续序列的回本时间、输出反转时的损失以及怎样发现当前程序无法解释位置差异。

[实验约定](checks/concepts/PROTOCOL.md)列出了正式计分以前固定的对照、成本和停止条件。评分器与选择器分开。正式结果发布后，`python -B -S -m checks.concepts` 重新生成材料、运行判决、在临时目录重做文件实验，逐条比对原有记录。`python -B -S -m unittest tests.test_concepts tests.test_concept_episode` 可单独验证接口、反例和中断恢复。
