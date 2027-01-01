# 第十阶段 · 怎样查证一次交付

[研究结论](INTEGRATED-RESULTS.md) · [对照设计](checks/tenth/PROTOCOL.md) · [诊断方法](checks/tenth_review/PLAN.md) · [独立程序与自备任务](INTEGRATED.md) · [交互查看器](INTEGRATED.html)

## 从一条记录追到原始材料

一组指同一任务、同一起点与同一中断安排。主程序依次轮换，组内只有独立程序的不同开关能复用同一轮的同一完整请求。`b01-4e126a7-independent` 表示第 1 组、上游提交 `4e126a7`、完整版本。把这段标识附到 `INTEGRATED.html#` 后可直接查看该次操作。

| 要查的事 | 记录 |
| --- | --- |
| 预先约定的条件 | [封存清单](checks/tenth/seal.json)提供运行顺序、模型路由摘要、程序、预算和文件哈希。初始 Git 提交为 `0273a28` |
| 上游修复的来源 | [refs.json](checks/tenth/corpus/refs.json)中的 `base` 与 `fix` 对应父提交和上游修复，`tree` 与 `delta` 指向 [Git 文件内容](checks/tenth/corpus/blobs.jsonl)。各项目[许可原文](checks/tenth/corpus/licenses)随源码保留 |
| 模型看到了什么 | [任务](checks/tenth/tickets.py)及[公开标签](checks/tenth/visible.json)。工作区返回的代码窗口可从文件及记录重建。CLI 系统文本只留长度和摘要 |
| 谁请求了哪次操作 | [逐条回执](checks/tenth/receipts.jsonl)中的 `trial.key`、`stages[].actions`、`model_actions` 和 `decisions`。`calls[].ref` 对应[物理请求](checks/tenth/calls.jsonl)的 `run-stage-turn`。`shared` 表示同一组内共享回答 |
| 实际改了什么 | `delta` 中的 SHA-256 对应[去重后的源文件](checks/tenth/patches.jsonl)。`io` 是写入意图、子进程退出、实测状态与补写记录。`pending` 表示写入未确认 |
| 如何判分 | [原始断言适配](checks/tenth/upstream.py)、[保留输入](checks/tenth/reserve.py)、[参考输出](checks/tenth/reserve.json)与[两种引擎的校准](checks/tenth/preflight.json)。[评分表](checks/tenth_review/grades.json)按短提交号加副本摘要检索 |
| 如何解释差异 | [配对结果](checks/tenth_review/paired.json)、[触发与分歧](checks/tenth_review/mechanisms.json)、[请求去向](checks/tenth_review/costs.json)、[范围复查](checks/tenth_review/coverage.json)、[写入压力测试](checks/tenth_review/recovery.json)和[配对计时](checks/tenth_review/timing.json) |

查看交付和成本时，请区分模型请求、实际工具操作与沙箱观测。各方案的成本包含其共享的回答，直接加总会重复计费。[整批核账](checks/tenth_review/account.json)按唯一物理凭证计算。单笔可能报告错误或未报告用量。总 token 不能直接换算成人民币。共用答复的时长按原始等待时间补回，用于估算每种方案单独运行的等待，不等于整批墙钟时间。

## 第 21 组的中断

纯模型第 2 段的第 2 笔请求登记后，外层收集进程中断，服务端是否完成未知。[现场清单](checks/tenth_review/interruption.json)记录了中断时所有 454 笔登记和 453 份已知回执的独立摘要。原始请求没有重发。唯一缺口用本地标记 `origin=local_gap_marker` 和 `error=interrupted_no_receipt` 关闭，不填 token，`us=0` 仅作耗时未知的占位。物理登记数包含这笔，不宣称全部已获服务端确认。

同组精简版和取消换题先验收两个开关走到完全相同的请求。因此三个受影响的对照都按未取得完整提交回执处理，不能将其归因为模型或控制策略错误。这三条路径用量和耗时不完整。四方主路径均未使用这笔请求。[敏感性分析](checks/tenth_review/sensitivity.json)对所有方案一起排除了该组，再算一次配对差。

第 33 组在 `b33-a7ab13a-no-recheck-1-1` 登记了传输错误。工作环境重启后，455 条完整路径、725 份登记与终止记录逐笔吻合，没有悬空扣账，没有重发这笔请求。传输错误与第 21 组缺失回执分开计。`sensitivity.json` 的 `fully_metered_blocks` 再剔除任何一方存在未报用量的整组，便于比较成本。

## 额外诊断

[读码位置](checks/tenth_review/reading.json)以段落为单位，统计首轮修改前看到过的历史改动位置。[写入收尾](checks/tenth_review/handoff.json)在真实中断处对照同一组简化规则，单列原本未能收尾的副本。两项诊断都是查看过操作记录后增加的，解释见[诊断说明](checks/tenth_review/DIAGNOSTICS.md)。正式分数仍使用原始的现场结果。

[失败稿补测](checks/tenth_review/SECOND-EDIT.md)另有[实验清单](checks/tenth_review/second_seal.json)、[完整记录](checks/tenth_review/second_receipts.json)、[双引擎验收](checks/tenth_review/second_grades.json)及[分组对照](checks/tenth_review/second_review.json)。补测与四方现场交付分开计分。两批合计用量见最后一份记录的 `joint`。

### 补测重放的字段顺序

首次补测重放在第二次提案前因请求摘要不匹配而停止。原因是 `second_receipts.json` 导出时按键名排序，而工具调用历史中的参数是一段 JSON 文本。比如同样的操作，将 `op` 和 `files` 先后顺序互换，数据值相等，模型输入的字节却会改变。主实验的逐行归档保留了字段顺序。

[原封存记录](checks/tenth_review/second_receipts.json)与 `655a206` 保持一致。逐项对照现场文件和物理回执后，[附加清单](checks/tenth_review/second_order.json)只记下 46 份提案的键顺序和文本摘要，其中 13 份进入了后一次请求。使用下方 `second_order` 命令为工作内存中的副本还原字段顺序，再调用原有请求核对及执行逻辑。它拒绝更改字段、增删内容或变更任何数据值。原封存的 `second_review replay` 直接使用排序后的记录，会在这类请求处停下，故这里使用修正入口。评分使用落盘文件，与工具参数的字段顺序无关。

## 评分后的反例与精简检验

[额外边界核对](checks/tenth_review/BOUNDARY.md)是正式评分后的同补丁分析。对照[新输入与真实输出](checks/tenth_review/boundary_results.json)，`references` 为上游版本，`copies` 按任务和副本摘要存放差异，`controls` 为原本已知的两次误交。

[逐格复查](checks/tenth_review/diagnosis.json)保留两引擎的舍入、超限和三方输入输出。以 [B13](INTEGRATED.html#b13-6522f86-independent) 为例，`6522f86-ca5c435e…` 出现丢失前后缀的行为。`licensed` 是该输入代入原兼容判据的结果，`hypothetical` 是在明确保护这两个默认格式串时的结果。这一项只能说明权限范围，实际拦截还需要选择该输入并重复验证。

[定向调用](checks/tenth_review/callers.py)在看过真实错误后增加 18 个新输入。`observed` 与 `licensed` 均由人选择，后者加入兼容要求。`fixed` 和 `contrast` 在相同的扩大范围和额外要求下自动选择。程序临时替换选样函数来实现人工选择，其余检查仍走原程序，全部保留公开验收与复现规定。[原始结果](checks/tenth_review/callers.json)中每个索引均从 0 开始。人工设计的 18 项输入同时用两引擎核对，原控制器在 QuickJS 执行。

[组合精简](checks/tenth_review/reduced.py)是一次事后反事实重放，不能代替新任务的现场运行。对主试验和复测固定使用完整组，对失败稿固定使用保留旧窗口组。只有请求完整匹配才能继续。`reduced.json` 存放锚点、公开操作摘要、必需和附加观测数。综合检查从原始记录复算这些字段。要实际新建副本、检查问题能否复用、对照所有写入及结果，用下方 `reduced` 命令。

## 快速核验

从离线包解压后进入 `standalone-agent`。只读核对已有材料需要 Python 3.11 标准库。以下命令不会访问模型服务，也不读取桌面密钥。建议先运行最后一条综合检查。

```powershell
python -X utf8 -B -S -m checks.tenth
python -X utf8 -B -S -m checks.tenth_review account
python -X utf8 -B -S -m checks.tenth_review compare
python -X utf8 -B -S -m checks.tenth_review.second_review compare
python -X utf8 -B -S -m checks.tenth_review.verify
```

综合检查核对已封存的工作材料和分析清单，重新计算账目、配对统计与查看器内容。它不重新调用大模型，也不重新执行全部补丁。文件哈希用于检查重放所需的字节和上下文一致性，不能替代独立见证。

## 重新执行

离线包自带 QuickJS 的 WebAssembly 依赖和 TypeScript 5.9.3 转换器，另需 Node 24。使用 Git 工作副本时先按[依赖说明](INTEGRATED.md)准备环境。重放会创建新的临时副本、启动短命写入子进程并重演故障，故所需时间明显长于快速核验。

```powershell
python -X utf8 -B -S -m unittest tests.test_tenth tests.test_tenth_review
python -X utf8 -B -S -m checks.tenth.calibrate
python -X utf8 -B -S -m checks.tenth_review replay --workers 2
python -X utf8 -B -S -m checks.tenth_review stress
python -X utf8 -B -S -m checks.tenth_review.second_order
python -X utf8 -B -S -m checks.tenth_review.reduced
python -X utf8 -B -S -m checks.tenth_review timing
```

回放将保存的提案重新交给控制器。独立程序核对完整请求，三款原生 CLI 核对可重建的业务历史与留存的现场事件。不会伪造已经丢弃的原生系统提示。`timing` 校验记录、输入和顺序，不要求另一台机器跑出相同微秒数。

若装有 Python Playwright 和本机 Chrome，可在无网络的临时浏览器会话重跑评分、公开范围的穷举复查和查看器测试。以下命令需要能导入已安装的 Playwright，故保留站点包。

```powershell
python -X utf8 -B -u -m checks.tenth_review grade
python -X utf8 -B -u -m checks.tenth_review coverage
python -X utf8 -B -u -m checks.tenth_review.handoff
python -X utf8 -B -u -m checks.tenth_review.second_review grade
python -X utf8 -B -u -m checks.tenth_review.boundary_review
python -X utf8 -B -u -m checks.tenth_review.diagnose
python -X utf8 -B -u -m checks.tenth_review.callers
python -X utf8 -B -m checks.tenth_review.ui_check
```

评分对所有实际终局副本和接受过终局验证的不同中间补丁运行。穷举复查只看公开验收已通过的不同终局候选。各自分母不同。复查采用同样的六次额外输入上限做策略对照，另穷举委托声明的有限域来解释漏检。事后得到的答案从未反馈给参测程序。
