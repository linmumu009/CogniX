# 第七阶段 · 验收全绿后的独立复核

实验回答一个有限的问题。给定一个已经通过题面检查的补丁，固定再查四项，与按需设计针对这次改动的实验，谁能让更多补丁最终合格交付？同一副本有时会引出多个反例，计分仍然只有一份。暂缓交付、放过故障、修坏正确实现都要记录。

## 先看证据

- [上游历史复验](RESPONSIBILITY-HISTORY.md)把 jsdiff、Commander、yaml 的八次真实修复作为独立考题。可打开[复验查看器](RESPONSIBILITY-HISTORY.html)，对照同一题的修复前、修复后和现场版本，按编号定位，如 `#h001`。可以逐份查看初稿差异、已获得的四格读数、修改尝试、真实上游断言和逐次费用。未入组初稿保留失败记录。评分切换不会改变当时的决定。
- 两个查看器都能直接在本地打开。复验页还可[检查修复是否被正确放行](RESPONSIBILITY-HISTORY.html#gate)，或[沿时间顺序查看实验复用](RESPONSIBILITY-HISTORY.html#prior)。[复验交付表](checks/delivery_review/decisions.csv)保留未入组的初稿。[复验评分](checks/lineage/grades.json)中 `report.amount` 为复验物理用量，`report.cumulative` 另含主实验和接线。
- [第七阶段报告](RESPONSIBILITY-VERIFICATION.md)汇总配对、现场和历史三类结果。评分后用于定位误差的人工干预见[测量复核](checks/green_review/diagnosis.json)。完整离线重放会复测它们和[引擎异常](checks/green_review/exceptions.json)。
- 用浏览器打开 [RESPONSIBILITY.html](RESPONSIBILITY.html)。不需要启动服务。“交付对照”切换新题配对、现场初稿与历史补丁。切换评分可检查结论对仓库原测试和追加行为反例的敏感性。
- “逐份复查”可按编号、项目或任务筛选。URL 末尾附 `#g001` 打开对应起点。查看初稿相对旧版的改动、复核相对初稿的改动、实验四格读数、另一成员的读数及正式评分。只有部分实验会触发整组重复。模型提案和补丁只按文本显示。
- “实验复用”复测在正确版本上通过的实验。“成本推演”只改变入组补丁中实际有错的占比。“方法与账目”列出现场初稿未入组原因、全体真实请求、局部定位消融和判据用反的反例。
- [主实验交付表](checks/green_review/decisions.csv)按起点和机制排列。[现场初稿表](checks/green_review/screening.csv)保留该批所有初稿的去向。[分层统计](checks/green_review/findings.json)中的 `account.total` 给出主实验 264 笔实际请求的用量。阅读消融共享第一次模型提案，不要将四行请求直接相加。
- [正式回执](checks/responsibility/receipts.jsonl)保留设计、实际执行、修复与成本，[统一评分](checks/responsibility/grades.json)保留逐条失败。正式回答只保留业务提案、结构化用量或失败状态，不需要桌面凭据就能复核。

## 离线重放

所有命令在 `standalone-agent` 目录运行。建议使用 Python 3.11 或更新版本。下面的命令不会拨用模型，也不会写入 CogniX 源码。重放中的临时副本按受测文件名独立创建，原始回执只读。

### 只用 Python 复算

```powershell
python -X utf8 -B -S -m checks.delivery_review --tables-only
```

这会核对[主实验清单](checks/green_review/inventory.json)、[复验清单](checks/delivery_review/inventory.json)、原条件和回执摘要，按另一种区间替换顺序重建补丁，核算每种机制和共享调用，重新生成并逐项比较统计、CSV 与 HTML。它使用已归档的 JS 读数，不会重新执行 JS。独立下载的清单需要与可信 Git 提交核对。只看主实验时可改用 `python -X utf8 -B -S -m checks.green_review --tables-only`。

### 重新执行决策和测试

使用 Node 24。离线复核压缩包已带受测版本的执行器及上游调用模块。Git 检出目录需要先安装本地执行器。若根目录没有相同版本的上游发布物，可在 `checks/green_review` 的局部依赖目录准备它们，保持产品依赖不变。以下两条安装命令在缓存缺失时会访问 npm。

```powershell
npm ci --prefix engineering --ignore-scripts --no-audit --no-fund
npm install --prefix checks/green_review --ignore-scripts --no-save --no-package-lock --no-audit --no-fund yaml@2.9.1 commander@15.1.0 diff@8.0.4
```

准备好后执行下面的命令。完整重放会创建许多短生命周期的隔离 VM，耗时较长。

```powershell
python -X utf8 -B -S -u -m checks.delivery_review
```

上述命令同时覆盖两次研究、[候选复验与按序复用](checks/delivery_review/REVIEW.md)以及截断影响区间。单独重放主实验含补充评估可用 `python -X utf8 -B -S -u -m checks.green_review`，只看正式部分用 `python -X utf8 -B -S -m checks.responsibility`。单独重放[历史复验](checks/lineage/PROTOCOL.md)用 `python -X utf8 -B -S -u -m checks.lineage`。重放时逐笔核对请求，按原顺序使用已归档的回答，重新执行实验、诊断和修改，给交付物打分并在另一份配对补丁上复验。

需要在第二引擎重做复核时，本机另需 Python Playwright 和 Chrome。运行 `python -X utf8 -B -u -m checks.delivery_review --browser`，会使用断网的临时浏览器环境。只验证两个查看器可分别运行 `python -X utf8 -B -m checks.green_review.browser_check` 和 `python -X utf8 -B -m checks.delivery_review.browser`。尝试不同浏览器版本可能得到差异。请保留差异，勿覆盖原始评分。

### 可选的历史来源核对

普通重放不需要 Git 仓库。若要从原提交再提取材料，需具备[提取器](checks/green_review/source.py)所列本地 Git 对象及对应发布版本。在 `runs/upstream-green` 下的 `yaml`、`commander`、`diff` 仓库中要有对应标签、较早版本、修复版本及其父提交。主仓库也要含原 CogniX 提交。以下命令只读，比对源码、断言、行号和许可，不下载或改写归档。

```powershell
python -X utf8 -B -S -m checks.responsibility.sources
python -X utf8 -B -S -m checks.green_review.source
python -X utf8 -B -S -m checks.lineage.source
```

## 沿代码追踪一次决策

| 环节 | 从哪里看 | 对交付的约束 |
| --- | --- | --- |
| 初始材料 | [排程和任务](checks/responsibility/campaign.py)与[原始模块](checks/responsibility/sources.json) | 一次装载，同一组使用相同文件内容、调用者和既有检查 |
| 提案 | [模型接口](responsibility/proposals.py) | 只给题面允许的材料，不能看同伴、固定扩展与隐藏评分 |
| 观测 | [对照控制](responsibility/lab.py)和 [VM](responsibility/observe.cjs) | 旧、新 × 普通、压力。读数无效、缺少依据或复测不一致均不能授权修改 |
| 定位 | [片段试验](responsibility/localize.py)调用[第五阶段 Inquiry](inquiry/agent.py) | 有效相反的端点才触发至多三次中间测量，定位只影响尝试顺序 |
| 处置 | [独立控制器](responsibility/agent.py) | 最多四次单片段撤回及一次模型修复，不能削弱已经通过的受理条件。仍未解决就暂缓 |
| 记账 | [封存、续采与回执](checks/responsibility/ledger.py) | 现场无效输出和截断不重抽，存在未决扣账就停止，不把用量未知解释成免费 |
| 结算 | [正式评分](checks/responsibility/grading.py)和[补充复核](checks/green_review/PROTOCOL.md) | 归档后才使用共同评分，任何补测都不能回流给正式参测者 |

[正式实验约定](checks/responsibility/PROTOCOL.md)与[封存清单](checks/responsibility/seal.json)记录了原始范围。该实验独立于 CogniX 的应用架构。模型只按受限协议提出问题和编辑，不能自己声明已经通过。这里也没有评测完整桌面的 UI、跨仓库检索、数据迁移或长期维护收益。
