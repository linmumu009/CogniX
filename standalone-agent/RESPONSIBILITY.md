# 第七阶段 · 验收全绿后的独立复核

实验回答一个有限的问题。给定一个已经通过题面检查的补丁，固定再查四项，与按需设计针对这次改动的实验，谁能让更多补丁最终合格交付？同一副本有时会引出多个反例，计分仍然只有一份。暂缓交付、放过故障、修坏正确实现都要记录。

## 先看证据

- [第七阶段报告](RESPONSIBILITY-VERIFICATION.md)汇总配对、现场和历史三类结果。评分后用于定位误差的人工干预见[测量复核](checks/green_review/diagnosis.json)。完整离线重放会复测它们和[引擎异常](checks/green_review/exceptions.json)。
- 用浏览器打开 [RESPONSIBILITY.html](RESPONSIBILITY.html)。不需要启动服务。“交付对照”切换新题配对、现场初稿与历史补丁。切换评分可检查结论对仓库原测试和追加行为反例的敏感性。
- “逐份复查”可按编号、项目或任务筛选。URL 末尾附 `#g001` 打开对应起点。查看初稿相对旧版的改动、复核相对初稿的改动、实验四格读数、另一成员的读数及正式评分。只有部分实验会触发整组重复。模型提案和补丁只按文本显示。
- “实验复用”复测在正确版本上通过的实验。“成本推演”只改变入组补丁中实际有错的占比。“方法与账目”列出现场初稿未入组原因、全体真实请求、局部定位消融和判据用反的反例。
- [交付表](checks/green_review/decisions.csv)按起点和机制排列。[现场初稿表](checks/green_review/screening.csv)含所有未入组情况。[分层统计](checks/green_review/findings.json)中的 `account.total` 给出全程物理请求总量。阅读消融共享第一次模型提案，不要将四行请求直接相加。
- [正式回执](checks/responsibility/receipts.jsonl)保留设计、实际执行、修复与成本，[统一评分](checks/responsibility/grades.json)保留逐条失败。正式回答只保留业务提案、结构化用量或失败状态，不需要桌面凭据就能复核。

## 离线重放

所有命令在 `standalone-agent` 目录运行。建议使用 Python 3.11 或更新版本。下面的命令不会拨用模型，也不会写入 CogniX 源码。重放中的临时副本按受测文件名独立创建，原始回执只读。

### 只用 Python 复算

```powershell
python -X utf8 -B -S -m checks.green_review --tables-only
```

这会核对[归档清单](checks/green_review/inventory.json)、原条件和回执摘要，按另一种区间替换顺序重建补丁，核算初稿、每种机制与共享调用的关系，重新生成并逐项比较统计、CSV 与 HTML。它使用已归档的 JS 读数，不会重新执行 JS。独立下载的清单需要与可信 Git 提交核对。

### 重新执行决策和测试

使用 Node 24。离线复核压缩包已带受测版本的执行器及上游调用模块。Git 检出目录需要先安装本地执行器。若根目录没有相同版本的上游发布物，可在 `checks/green_review` 的局部依赖目录准备它们，保持产品依赖不变。以下两条安装命令在缓存缺失时会访问 npm。

```powershell
npm ci --prefix engineering --ignore-scripts --no-audit --no-fund
npm install --prefix checks/green_review --ignore-scripts --no-save --no-package-lock --no-audit --no-fund yaml@2.9.1 commander@15.1.0 diff@8.0.4
```

准备好后执行下面的命令。完整重放会创建许多短生命周期的隔离 VM，耗时较长。

```powershell
python -X utf8 -B -S -u -m checks.green_review
```

只重放正式部分可执行 `python -X utf8 -B -S -m checks.responsibility`。它核对每次业务请求摘要，按原路由重放回答、实验、局部诊断和修改，重新给交付物打分并在另一份配对补丁上复验。只检查登记条件可执行 `python -X utf8 -B -S -m checks.responsibility check`。

需要在第二引擎重做复核时，本机另需 Python Playwright 和 Chrome。运行 `python -X utf8 -B -u -m checks.green_review --browser`，会在上述流程后使用断网的临时浏览器环境。只验证查看器可运行 `python -X utf8 -B -m checks.green_review.browser_check`。尝试不同浏览器版本可能得到差异。请保留差异，勿覆盖原始评分。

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
