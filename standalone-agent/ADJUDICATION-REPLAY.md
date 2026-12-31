# 第八阶段 · 如何复核一次交付决定

[结论](ADJUDICATION.md) · [离线查看器](ADJUDICATION.html) · [原始比较](checks/duty/PROTOCOL.md) · [变更委托](checks/authority/PROTOCOL.md) · [补充复核](checks/duty_review/REVIEW.md) · [仓库断言](checks/duty_review/CONSUMERS.md)

在 `standalone-agent` 目录运行。所有重放入口都只读已封存的回执，不连接桌面端、不调用模型、不写产品工作区。查看器可以直接在浏览器本地打开，点选裁决路径、原件和委托。原件右侧显示的是版本摘要前 12 位，可以对照原始记录中的完整摘要。

## 三种复核深度

1. 只用 Python 3.11 或更高版本检查[文件清单](checks/duty_review/index.json)、两份预注册清单、回执摘要、评分汇总、费用、两版连续裁决、模拟委托、数值门槛和记录的引擎差异。此模式信任归档的实验读数。摘要可供核对改动，可信的 Git 版本须另行确认。

```powershell
python -X utf8 -B -S -m checks.duty_review --tables-only
```

2. 加上 Node 24，重新构造模型补丁，在 QuickJS 中执行实验、修复和保留验收，复核第七阶段的三次事故、排序压力测试、两组仓库断言和页面。离线包包含执行依赖。从 Git 检出且缺依赖时按[准备方法](RESPONSIBILITY.md#重新执行决策和测试)在独立目录安装，安装阶段可能访问 npm。这里的 JS 包版本与第七阶段相同。

```powershell
python -X utf8 -B -S -u -m checks.duty_review
```

3. 已有本地 Python Playwright 和 Chrome 时，可再用新建的离线浏览器环境验证两批交付与仓库断言。引擎共享了一部分测试代码。两者一致能排查一部分运行差异，不能证明判据编写正确。Chrome 版本不同时须保留并解释差异。

```powershell
python -X utf8 -B -u -m checks.duty_review --browser
```

单独检查已有查看器及两种屏宽可用 `python -X utf8 -B -m checks.duty_review.browser`。单独执行第八阶段单元测试和两套已有 JS 桥接测试可用以下命令。

```powershell
python -X utf8 -B -S -m unittest tests.test_adjudication tests.test_duty tests.test_authority tests.test_duty_review tests.test_consumers tests.test_duty_report tests.test_review_extension tests.test_path_shapes tests.test_noise
node --test tests/discovery.test.cjs tests/engineering.test.cjs
```

## 如何核对证据

- [主试验回执](checks/duty/receipts.jsonl)和[调用方回执](checks/authority/receipts.jsonl)均为一行一个计划起点。`data.trial.key` 是查看器中的编号。`calls` 记物理请求目的、请求摘要、延时、用量和可用提案或错误。相同起点的不同机制共用同一首问与对照修复。含反例的修复请求若相同也共享。不根据成绩更换回答。
- 主试验 `start` 是入组候选的代码摘要。`decisions` 保留覆盖、缺口、模型预测与观测、受托字段反例和停止原因。完整事件能从读数摘要和代码重建。`arms` 是修复或暂缓后的决定，`requests` 指向本路径使用的物理请求，`steps` 指向本地测量记录。[外部评分](checks/duty/grades.json)按版本核对，`clean` 是主口径，`upstream` 只要求公共与上游，`strict` 还要求整个输入网格有效且无反例。
- 调用方试验 `attempts` 含原件和拟替换版本的审查事件。`roles` 按[委托列表](checks/authority/clients.py)从零编号，每个客户使用同一原件。`possible` 按客户编号以二进制位表示尚未排除的委托，`trace` 每步的第二个值表示客户是否拒绝该校准示例。`status` 与 `outcome` 分别给出判断和实际交付。没有自动处置权、仍有疑点的原件在本试验中保留。另看[独立评分](checks/authority/grades.json)与[继续澄清的复核](checks/duty_review/roles.json)。
- [真实断言复验](checks/duty_review/reality.json)用第二批完全相同的模型产物。记录重启与扩展的旧断言、保留文档、追加调查及相同修改机会。详情见[适用范围](checks/duty_review/CONSUMERS.md)。
- [父对象调查](checks/duty_review/PATHS.md)按输入中已存在的路径长度，复核一份修复为何造成八次漏放。[补充结果](checks/duty_review/path_shapes.json)用 `leaf` 和 `tree` 区分是否授权新增父对象，`extra` 汇总不参与该决定的另外一组数据检查。
- [稳定错误](checks/duty_review/NOISE.md)是对委托证据的离线故障模拟。`false_clear` 是错误地判定原件无需处置。`bad` 还包括未决照常放出的原件与失败的替换件。运行 `python -X utf8 -B -S -m checks.duty_review.noise` 单独复核。
- [漏放调查](checks/duty_review/BOUNDARY.md)包含源文件与补丁声明相反的输入，以及追加责任时的保序压力测试。[额外输入](checks/duty_review/contrast.json)按任务和版本摘要列出比较结果。`difference` 指目标字段与上游不同，`other` 只有辅助字段不同，`unreadable` 单列读数不全。未入组或暂缓的版本不计入交付分母。
- [归因](checks/duty_review/impact.json)与[费用核算](checks/duty_review/costs.json)分别重算观察、处置和交付。每条策略按独立运行记价。十二种模拟客户的请求总数除以 12 是等权抽一类客户时的期望。物理总量包含初稿、失败、截断和未入组请求。时长以微秒记录，模型往返和本地执行分开，未折算人民币。

## 最小裁决链

[责任](adjudication/mandate.py)把任务、调用端、有效期、范围和可受约束的字段绑定。模型可以建议新试验，不能改变它。没有正常对照、实测缺失或不稳定时，[审查](adjudication/review.py)记录缺口。只有可重复且与受测路径有关的事实，才进入责任核对。多个受权要求在同一字段上冲突时不能用该字段阻止交付。

[委托核对](scope_agent/decision.py)保留全部与证据相容的候选约定。只要有些约定要求处置、另一些不要求，便查还有没有能改变判断的客户示例。授权范围无人保证完整时，即使全部已知约定同意也不自动否决。初始授权及来源独立性仍是外部前提。

[修复](adjudication/release.py)只接受绑定到当前版本的证据，并在新版本上复验。新版本的差异可能改变应核实的问题。[补充试验](checks/duty_review/renew.py)只沿用同一委托下与代码无关、已经核实的客户回答。每次重新测量候选。未解决的证据缺口不能使已拦下的原件自动恢复交付。

## 可选的来源复算

保留完整的本地上游 Git 历史、CogniX Git 历史以及对应依赖时，以下命令会重新提取并核对历史文件、原始行号和许可证。仅运行离线包无需这些历史仓库。

```powershell
python -X utf8 -B -S -m checks.duty.source
python -X utf8 -B -S -m checks.authority.archive
python -X utf8 -B -S -m checks.duty_review.consumers
python -X utf8 -B -S -m checks.duty_review.boundary --source
```
