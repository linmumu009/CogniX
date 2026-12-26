# 第二阶段 · 真实副本里的自主操作

独立 Agent 在一份新目录里读取页面、修复文档、核对结果并恢复未完成的尝试。默认示例和本页的所有测试只用 Python 3.11 标准库。下面的命令都在仓库根目录运行。实验目录的父目录须已存在，重复初始化会被拒绝。

## 从四次操作开始

```shell
python standalone-agent copy init standalone-agent/runs/first --loss merge
python standalone-agent copy run standalone-agent/runs/first
python standalone-agent copy status standalone-agent/runs/first
```

两份原始页面分别位于 `start/guide.md` 与 `care/guide.md`。初始化会制作一个缺页旧版、实际缓存和两份旧工序清单。只有准备实验的工具接收 `--loss`。决策器从三种可能情况开始，根据清单的实际读数选择后续行动。可在另外的新目录里把 `merge` 换为 `collect` 或 `pack`。

| 原件第一次缺失的位置 | 程序在四次内选择的实际操作 |
| --- | --- |
| 采集 | 查采集清单、从原件补取、重建、核对 |
| 合并 | 查采集清单、查合并清单、重建、核对 |
| 装包 | 查采集清单、查合并清单、重建、核对 |

重建完成后旧清单移入 `retired/`，后续选择不再有重读能力。已经取得的读数仍绑定当时的任务和尝试。若此时撤销关键依据，程序会重新列出仍可能的原因，也可能明确报告无法证明。可以分别检查定位和副本两项结果。

## 对照两份已有的文档

```shell
python standalone-agent copy init standalone-agent/runs/manual --task review --source standalone-agent/examples/manual/revised --baseline standalone-agent/examples/manual/old
python standalone-agent copy run standalone-agent/runs/manual --steps 4 --json
python standalone-agent copy run standalone-agent/runs/manual
```

[修订版](examples/manual/revised/阅读入口.md)是获准达到的目标，[旧版](examples/manual/old/阅读入口.md)是变更前的对照。两个目录只在初始化时读取，原件不参与后续写入。程序会识别新增、修改和移除的相对路径。在例子中，它补入恢复说明、修改入口、移除旧草稿并保留准备说明。运行四次操作后可查看候选和差异，再次运行会在本次隔离目录内应用一次并查验结果。

可换成自己的两个目录。支持最多 128 个 UTF-8 `.md` 文件，每页不超过 256 KiB，总计不超过 2 MiB，至多八层子目录，文件及子目录合计最多 256 项，引用清单不超过 256 KiB。页面链接限定为 `[标题](相对路径.md)`，核对目标文件是否存在。差异文件不能超过 10 MiB。没有通用 Markdown 解析器，不支持带空格或括号的链接、外部 URL、编码链接或锚点。源码内容只作为文件数据处理。原始目录更改后需要新建实验，旧副本始终对应初始化时的快照。

`review` 省略输入时直接使用同名页面样例。也可以只给 `--source`，程序在旧版中省去一张同名页，`--missing` 可指定相对路径。传入 `--baseline` 后不需要同名页，也不人为制造缺页。

## 复现一个不能靠猜测恢复的场景

在新目录执行。第二条命令会在副本刚生效、本地还未确认时主动退出，预期退出码为 `86`。后续命令请逐行运行。

```shell
python standalone-agent copy init standalone-agent/runs/late --task review --source standalone-agent/examples/manual/revised --baseline standalone-agent/examples/manual/old
python standalone-agent copy run standalone-agent/runs/late --crash apply:effect
python standalone-agent copy status standalone-agent/runs/late
python standalone-agent copy revise standalone-agent/runs/late diff --base 1
python standalone-agent copy invalidate standalone-agent/runs/late count
python standalone-agent copy run standalone-agent/runs/late --no-query
python standalone-agent copy run standalone-agent/runs/late --json
python standalone-agent copy ack standalone-agent/runs/late 000006
```

再用另一新目录重复，只把中断点从 `apply:effect` 换成 `apply:writing`。此时暂存目录里只有半页。两次都是第五次操作的答复丢失，任务随后改成只交差异，旧页数报告也已撤回。

| 观察时刻 | 刚生效时断线 | 写到半页时断线 |
| --- | --- | --- |
| 不许查询 | 等待查询，剩一次，不重发 | 等待查询，剩一次，不重发 |
| 允许查询 | 证实修订 1 的请求已生效，保留原效果 | 封存原请求，确认不会再生效 |
| 对修订 2 的交付 | 已核对的差异，并说明早先已生效 | 已核对的差异，并说明未生效 |
| 再收同一回执 | 已用六次，交付一次 | 已用六次，交付一次 |

两条路径都保留了第四步的逐页检查。若把 `count` 换成 `shared`，页数和逐页核验同时失效。剩余一次仍用来查清原请求。最终能说明其后果，但要再花两次才能重新证明内容。默认额度下状态为 `over_budget`。初始化时给 `--budget 8` 可观察补证。

## 读懂结果和操作

- `init` 建立输入快照、委托和账本。默认 `packing` 有四次，`review` 有六次。可设 `--budget 0` 到 `100`。每个派发消耗一次，包含独立核验和提交后的查单。创建实验、完整性检查、恢复旧回执、修订和交付不另扣。余额反映任务操作数，不能当作文件读写次数、耗时或模型费用。
- `run` 在同一目录继续。每步都重新加载记录和有效支持。用 `--steps N` 限制推进次数，结清旧尝试和登记交付也可能各占一步。`status` 不主动结清未决操作。`--no-query` 用于模拟查询不可用，程序也会拦下尚未派发的新应用。
- `revise 目录 模式 --base 当前修订号` 只在版本吻合时接纳。修订从 1 开始。未发出的旧预留会释放。已经派发的请求必须结清。取消不会擅自回滚已生效的版本。
- `invalidate 目录 组名` 撤回已有报告和已派发但未回来的同组读数。可用 `collect`、`merge`、`read`、`count`、`verify` 和 `shared`。最后一项同时撤回计数和逐页检查。以后重新取证仍须有权限、可用材料和额度。
- `ack 目录 六位编号` 重读原成功回执。重复通知不产生新的任务效果。回执归属不符会被拒绝。
- 每条命令都接受 `--json`。脚本请检查 `delivered` 和 `status`。退出码 0 只表示命令已完成处理，2 表示参数、冲突或占用问题。遇到 `busy` 需等待占用者退出再继续原目录。

| 委托 | 可改成的模式 |
| --- | --- |
| `packing` | `full` 定位并交副本，`diagnose` 只定位，`copy` 只交副本，`stop` 停止新工作 |
| `review` | `apply` 交差异、核验并在隔离目录内应用一次，`diff` 只交核验过的差异，`stop` 停止新工作 |

`act` 表示有可行下一步，`reserved` 表示已预留但未派发，`ready` 表示证据齐全且尚未登记交付。`reconcile` 保留未决项，`blocked` 表示当前不放行，`conflict` 表示现场或记录有矛盾。`over_budget` 给出缺口，`no_strategy` 表示现有操作不能保证满足全部目标，`unknown` 表示未能作出判断，`stopped` 表示已停止。只有 `deliver` 且 `delivered=true` 代表当前任务已经通过。

可用 `goals` 查看逐项验收，`supports` 查看依据来自哪些尝试，`expired` 查看主动撤回的报告，`stale` 查看因版本不符而失效的结果。`effects` 单列查明的历史应用结果。`delivery_count` 累计不同交付记录，重新核验或修订后的交付和收到同一条重复通知分开计算。

## 磁盘上保存了什么

| 路径 | 含义 |
| --- | --- |
| `original/`、`baseline/` | 目标内容和旧版的快照。任务范围与内容摘要固定在 `job.json` |
| `cache/`、`traces/`、`retired/` | 缺页实验的采集缓存、原清单、重建后只供审计的旧清单 |
| `journal.sqlite`、`.owner` | 有顺序和校验的事务记录、操作系统互斥锁 |
| `inbox/编号/`、`void/编号/` | 未发布位置、确认不再生效的尝试。保留不完整的文件供检查 |
| `results/编号/` | 已完成的读取、生成或核验。候选目录含 `pages/` 和供人查看的 `change.diff` |
| `live/` | 本副本唯一的生效版本，包含 `pages/`、对应的尝试、受理记录与回执 |

一次操作从预留开始。目标端先建专用位置，随后本地在派发记录中扣款，再允许目标执行。新版本与回执在同一个目录里一同改名。中断后按原尝试编号找它，能证明尚未生效的请求可以封存，已生效的请求只能取回原结果。若所有位置都丢了，程序会保留“未知”，不会把找不到回执当成从未执行。原提交需要专门的 `lookup`，查单自身中断时继续同一次查单。

若已核验但尚未应用的候选被改动，程序会撤回依赖它的报告。额度足够时会写另一份候选并重验，保留原来的文件以便复查。已生效内容或原始范围被改动时会停止自动处理。请保留整个目录核实原因，不要自行删除锁、账本、回执或旧候选。

## 中断位置

`run --crash 操作:位置` 只在执行到指定点时终止进程。可选操作为 `collect`、`merge`、`refill`、`build`、`read`、`draft`、`count`、`verify`、`apply` 和 `lookup`。

| 位置 | 当时的现场 |
| --- | --- |
| `before`、`commit-reserve`、`reserved` | 预留前、预留事务提交前、预留完成 |
| `commit-send`、`sent`、`accepted` | 已建专用位置但派发事务未提交、已记派发、目标已受理 |
| `writing`、`ready` | 文件写到半页或读数尚未封存、回执和材料已齐但未生效 |
| `effect`、`commit-receipt`、`recorded` | 目标已生效、本地结果事务提交前、本地记录完成 |

还有旧清单归档后的 `build:retired`，以及交付前、交付事务内和交付后的 `deliver:before`、`deliver:commit`、`deliver:recorded`。实验使用进程直接退出，不执行退出清理。另有父进程强杀子进程的测试。

## 适用边界

这个入口只处理列明的本地文档任务。目标版本、可选操作和验收规则都已给定。决策器选择调查顺序、修复、查单、补证或停止，不推断任意自然语言任务。没有调用模型、运行文档里的命令、向外发布或改变 CogniX 桌面逻辑。请在自己的普通本地磁盘上使用独立目录。工具假设同一时刻只有一位持锁者，文件系统支持同卷目录改名。拒绝符号链接、目录联接和多重硬链接文件。

实验覆盖进程退出、可检测的内容变化和记录损坏。它没有验证断电、网络文件系统、外部服务、恶意并发替换路径、整套账本与目录一起回滚或伪造校验等情形。校验和用于发现意外变化。副本含完整正文，`runs/` 的运行数据已由 Git 忽略，仍须按原件的保密要求保管。

[第二阶段验证记录](COPY-VERIFICATION.md)列出复算命令、实际结果和未覆盖的边界。[回到独立智能体](README.md)。
