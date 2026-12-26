# 独立智能体 · 第一阶段

给它目标、可用操作、限制和已知事实，它决定下一步。给它这一步的回执，它重新判断剩余目标、证据和花费。它可以说“还差一次”“这条路无法保证完成”或“原请求结果未明，先别重发”。

**运行只需 Python 3.11 标准库。** 整个目录可以单独复制。程序没有大模型、网络客户端或命令执行器。所有操作与收费都在内存中模拟。任务文件是受信的规则说明，程序无法自行发现说明中的事实错误。

## 先做一次决定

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
