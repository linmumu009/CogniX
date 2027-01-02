# 工程试验 03 离线复验

[主结果](RESULTS.md) · [采集约定](PROTOCOL.md) · [核账口径](recount/README.md) · [结构化比较](TABLES.md)

本批已关闭。以下操作使用封存的回执，不读桌面模型配置，不需要私人账本，不会发起模型调用。请在仓库的 `standalone-agent` 目录下运行，保留上一级的 `desktop/providers.cjs` 供协议摘要校验。实测环境为 Python 3.11.7、Node.js 24.19.0。工作区已有 [engineering 的锁定依赖](../engineering/package-lock.json)。新环境仅在缺少依赖时先用 `npm ci --prefix engineering` 安装。

## 完整复验

```powershell
python -X utf8 -B -S -m unittest discover -s feedbacktrial -t . -q
python -X utf8 -B -S -u -m feedbacktrial.replay
```

第二条命令会执行候选程序，在隔离的临时副本里逐次检查。正常结束时应看到 `offline verified 552 endpoints 487 requests`。独立核账、首稿与终稿实际读数、固定输入库、主表、数值附表、CSV 和交互页都须与已保存结果一致。计时只能核对采样次数、输入结果绑定和统计值，重跑不会要求机器耗时相等。默认读取并核对历史引擎报告的覆盖关系，另一个引擎需要以下扩展命令。

```powershell
python -X utf8 -B -u -m feedbacktrial.replay --v8
python -X utf8 -B -m feedbacktrial.check_view
```

扩展命令需要本机已有 Python Playwright 和 Chrome。使用断网、沙箱开启的临时浏览器，不连接用户浏览器。首条包含基础复验，再逐项核对 V8、QuickJS 及生成输入复查。记录的 Chrome 为 159.0.8154.113。期待复现 7,482 项中的 15 项判定分歧，以及 44,486 个版本与输入组合中的 90 项状态差异，原因见[引擎复核](EVIDENCE.md)。有分歧时保留两个结果。若新环境得到不同结果，将报告差异，不自动更新封存文件。第二条检查五种宽度、明暗主题、两档上限、条件暂缓、全部终点和样例链接。

## 只检查发布表和交互页

```powershell
python -X utf8 -B -S -m feedbacktrial.publication
python -X utf8 -B -S -c "from feedbacktrial.viewer import verify; verify()"
```

这组快检只验证已生成的数据和展示，未重新执行候选代码。可直接打开[逐稿对照](RESULTS.html)，在下拉框选择原始条件。点每张稿件卡片上的短编号可进入定位链接。链接展示该配对的扩展档原始结果。选择三次上限后，第三次才交的稿件按事前约定回到 P。完整编号见[逐端点表](batch/paths.csv)。

## 怎样回到证据

| 想核对的事实 | 文件与方法 |
| --- | --- |
| 这次允许改变什么 | [登记快照](batch/seal.json)绑定 92 项文件摘要和 156 个采样组。[校准](batch/calibration.json)包含三种模式的公开检查和推理量。 |
| 同组是不是同一前缀 | [记录](batch/records.json)中按组号查 `base`、`calls`、`rows` 与 `measure`。同组内的 `call` 是物理请求下标，`shared` 指向共用回答的首个分支。 |
| 匿名评分是否与这个版本一致 | [评分锁](batch/scoring.json)、[评分](batch/scores.json)与 [score.py](score.py)。评分方输入只有任务、匿名编号、动作、文件和询问。388 个提交终点实际执行主验收。其余终点按询问或未交判定。 |
| 用量会不会重复计算 | [独立核账](batch/recount.json)和[主分析](batch/analysis.json)使用两份实现核对请求身份、预算、组别及各臂成本。原始扣账文件不上库，离线复验能核对回执内部一致性，无法独立证明供应商账单金额。 |
| 证据是修稿前还是修稿后 | [逐点记录](batch/points.json)先按组号再按文件摘要取值，区分起点、指定来源和当前版本。没有授权的读数不参与拦截。 |
| 对新点是否仍然成立 | [独立断言](batch/additional.json)与[未测输入](batch/unseen.json)保留各稿检查及首个失败的单独重测。[跨引擎主表](batch/engines.json)和[事后补查](batch/portability.json)另存。 |
| 触发造成了什么 | [策略表](batch/policies.csv)中的 `trigger` 为 always、K 或 A。列 `gate_wrong`、`gate_good` 为终稿冲突暂缓后的剩余数。条件策略的复测成本仅指决定是否复查的过程，核对全部终稿的点数另见[复算表](TABLES.md)。 |
| 统计以什么为单位 | [逐项差值](batch/effects.csv)的 `plus`、`minus` 对应试验项相对基项新增或失去这个事件的配对数。对误交而言，新增意味着变差。按仓库合并净差再逐个删除和符号翻转。 |
| 谁判断提问有用 | [语义复核](interpreted/README.md)使用按题和问题正文摘要去重的 12 条询问，只看公开材料。[复核意见](interpreted/questions.json)与主分数分开。重放核对编号、覆盖和原主判，不声称程序能重新作出独立语言判断。 |

## 封存顺序

- `08585ef` 固定采样规则、12 个新项目、旧稿抽取和匿名验收。
- `4a9f0fa` 固定独立校准，两部署均采用默认和 none。
- `629d9a7` 在主采样期间、查看成绩前登记补测、计时及盲审。
- `4043579` 保存所有注册回执和匿名评分，再揭盲比较。匿名输入摘要以 `8481cc61a87a` 开头，评分摘要以 `a46ad257d8cc` 开头。

整批离线重放通过 [replay.py](replay.py) 串行核对这些环节。实测输入与回执可重放，不能保证重新抽样的模型一定给出相同回答。封存批次不提供追加额度。
