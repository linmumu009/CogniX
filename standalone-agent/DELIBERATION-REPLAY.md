# 第十一阶段 · 离线运行、复核与证据索引

[结论与局限](DELIBERATION.md) · [交互页面](DELIBERATION.html) · [原始协议](checks/eleven/PROTOCOL.md) · [独立工程 Agent](INTEGRATED.md)

所有命令均在 `standalone-agent` 目录内执行。它们不会请求模型。只看决策时直接打开 `DELIBERATION.html`，页面自带记录，浏览器只把候选代码当成文本。点「自己选问」即可按三点预算试一次，也能在页面末尾切换 Unicode 输入组。

## 先重放一条决策

运行代码需要 Python 3.11 和 Node 24。已准备开发依赖的仓库或带运行依赖的离线包可以直接执行。新拷贝只有源码时见下方准备方法。每次 `--out` 指向一个新目录。

```powershell
python -X utf8 -B -S -m checks.eleven_review.demo --out runs/path-a replay path 0
python -X utf8 -B -S -m checks.eleven_review.demo --out runs/fold-a challenge 11 --block 0
python -X utf8 -B -S -m checks.eleven_review.demo --out runs/fold-b challenge 00 --block 4
```

第一条会先问 `//`，撤回候选 1、3，第二问又排除 4，最后选择 2。可把 `path 0` 换成 `glob 0`、`query 1` 或 `csv 1`。加 `--policy dispute` 可观察分歧消失时停止的行为。

第二条重放专项对照。四份模型实现都把 `W\u1FA2\u0300` 变成 `wω`，标准实现预测 `wωι`，实测后改判。第三条保留原版本，不消耗追加额度。配置代码的第一位 0、1 分别表示 NFD 与 NFKD，第二位 0、1 分别表示小写和完整折叠。`--block` 使用 0 到 15。页面的输入组从 1 开始。

`steps.jsonl` 保存预测和观察的先后，`result.json` 保存选择和验收，`src-copy/port.js` 是实际工作副本。重放核对与封存记录的一致性。重现一个错误交付也算重放成功，程序会保留这份错稿。独立评分见下文。

## 换成自己的离线任务

复制[目录标签示例](deliberation/example.json)。这是迁移一个接受 JSON 对象 `x` 的同步 JS 函数的实验，供调用者给出有限的可测试范围。

| 字段 | 含义 |
| --- | --- |
| `text`、`source` | 任务说明和旧接口的固定版本标识 |
| `public` | 3 至 12 个相互不同的 `input`、`output` 对 |
| `questions` | 最多 64 个不与公开样例重复的授权输入。每项有 `input`、`output` 和正整数 `cost`。离线宿主保管预期，控制器只能通过选中的输入查询 |
| `drafts` | 一至四个候选函数体，按偏好排序。每个不超过 8,000 字符，只写函数体及 `return`。隔离 JS 不提供文件、网络或外部库 |
| `budget` | 0 至 12 的整数，主试验给 3 点。每次新问题计一次价格，重复确认和已知对照另记真实调用数 |
| `repair` | 主程序可选的离线修订稿列表。全部初稿失效后才尝试。必须满足公开样例和已获实测 |
| `extension` | 仅补测和交付前复查入口支持。指定 `field`、可选 `prefix`，以及单独授权的 `allowed` 输入输出列表。范围必须与原清单不重合。缺省不扩展 |

```powershell
python -X utf8 -B -S -m deliberation deliberation/example.json --policy dispute --out runs/choose-once
python -X utf8 -B -S -m challenge_agent challenge_agent/example.json --out runs/recombine-once
python -X utf8 -B -S -m review_choice deliberation/example.json --rule neighbor --out runs/confirm-once
```

- 第一条适合有多种可用实现、想节省旧接口请求的任务。省略 `--policy` 时运行主实验的 `decision`，即没有分歧时按覆盖度继续询问。另有 `direct`、`coverage`、`greedy`。`--serial` 强制单线程预测。
- 第二条先查分歧，再检查已排除候选指出的其他区别，授权允许时试扩展输入。所有候选被推翻后，最多尝试四份由重复编辑生成的局部修订。示例在两问后把三份错误代码组合成可用实现。
- 第三条把第二条结果视为临时版本。`neighbor`、`coverage`、`stop` 控制是否用余额再问一次。最后一次问到反例会暂缓，不再改稿。若未交付，查看 `result.json` 和进程退出码，不能把仅有文件当成验收成功。

调用时请用受信的任务描述和有权检查的旧接口。文件形式用于离线模拟。若要接自己的适配器，[Session](deliberation/session.py) 接受初始提案和可选修订回调，[调查循环](deliberation/loop.py) 只接收 `lookup(point) -> (source, output)` 和绑定具体版本的重跑回调。旧接口须无副作用并能重复观察。没有可验证来源时，只能报告预测和未证实的假设。示例使用本地临时副本，不会回写原仓库。

### 运行依赖

只核对清单和已封存的数值需要 Python 3.11 标准库。专项新字母分组要求 `unicodedata` 14.0.0。实际运行 JS 还需要 Node 24、QuickJS 和 TypeScript 5.9.3。带运行依赖的离线包已经包含 JS 依赖和许可。只从 Git 拷贝源码、且机器没有这些依赖时，可按[原工程说明](INTEGRATED.md)安装。以下两条准备命令可能访问 npm。

```powershell
npm ci --ignore-scripts --prefix engineering
npm install --prefix integrated_agent --no-save --package-lock=false --ignore-scripts typescript@5.9.3
```

## 从记录重算和重新执行

先做不执行模型代码的核账。这会核对清单、请求去重、预算、预测承诺、撤回、写入恢复、双引擎评分记录、排序与预算干预、后续补测和交互页面。文件内容按 UTF-8 和统一换行做摘要。摘要用于发现归档漂移。要证明实际执行了某个程序，应使用下面的重放和引擎评分。

```powershell
python -X utf8 -B -S -m checks.eleven_review.verify
```

需要 Node 和运行依赖的重放。主重放默认串行，`--parallel` 可以核对现场的两路调度。以下 `run` 和 `score` 均只与原档比较，不覆盖原档。

```powershell
python -X utf8 -B -S -m checks.eleven replay
python -X utf8 -B -S -m checks.eleven_extra run
python -X utf8 -B -S -m checks.eleven_guard run
python -X utf8 -B -S -m checks.eleven_boundary run
python -X utf8 -B -S -m checks.eleven_witness run
python -X utf8 -B -S -m checks.eleven_review.transfer
python -X utf8 -B -S -m checks.eleven_review.timing --measure
```

最后一条在当前机器重新计时，不要求耗时与旧记录相同。若装了 Python Playwright 与 Chrome，可用下面的命令启用断网、临时的 Chromium 进行第二引擎核验。去掉 `-S` 是为了能加载 Playwright。程序不登录日常浏览器。

```powershell
python -X utf8 -B -m checks.eleven score
python -X utf8 -B -m checks.eleven_extra score
python -X utf8 -B -m checks.eleven_guard score
python -X utf8 -B -m checks.eleven_boundary score
python -X utf8 -B -m checks.eleven_witness score
python -X utf8 -B -m checks.eleven_review.ui_check
```

测试只跑本轮时可用第一条。在已有旧实验依赖的仓库里，用后两条检查整个独立目录和连接模块。

```powershell
python -X utf8 -B -S -m unittest -q tests.test_eleven tests.test_eleven_extra tests.test_eleven_guard tests.test_eleven_boundary tests.test_eleven_witness tests.test_eleven_review
python -X utf8 -B -S -m unittest discover -q
node --test cognix/connection.test.cjs
```

[本地打包脚本](checks/eleven_review/bundle.py)在有 Git 和既有依赖的仓库运行 `python -X utf8 -B -S -m checks.eleven_review.bundle`。它只打包当前提交的独立目录和[已核对的 250 项运行文件](checks/premise_review/runtime.json)，不带本机连接、原始付费目录、个人配置或 Python、Node、Chrome 可执行文件。输出位于 `runs/standalone-agent-stage11-<提交前12位>.zip`。脚本会在临时目录解压后复核并试跑。

本次环境为 Python 3.11.7、Node 24.19.0 和 Chrome 159.0.8154.113。独立目录 622 项 Python 测试、10 项连接模块模拟测试通过。页面在 320、390、768、1440 像素宽度分别重放全部 120 条主路径、251 次询问和 64 条新字母复查。在封存程序上运行 Pyflakes 时有三处未使用的导入，位于 `checks/eleven_guard/cross.py`、`tests/test_eleven_extra.py` 和 `tests/test_eleven_witness.py`。保留原样以维持采样前的程序摘要。

## 审计时看哪些文件

| 批次 | 程序和约定 | 评分前的记录 | 核对 |
| --- | --- | --- | --- |
| 主盲测 | [约定](checks/eleven/PROTOCOL.md) · [校准](checks/eleven/DESIGN.md) · [封存](checks/eleven/seal.json) | [12 笔请求和 120 条路径](checks/eleven/archive.json) | [双引擎](checks/eleven/grades.json) · [汇总](checks/eleven_review/summary.json) |
| 复核 | [登记时间及边界](checks/eleven_review/PLAN.md) | [核账程序](checks/eleven_review/audit.py) | [时序和预算](checks/eleven_review/sensitivity.json) · [小表](checks/eleven_review/mechanism.json) · [迁移](checks/eleven_review/transfer.json) |
| 残留分歧与局部组合 | [事后设计](checks/eleven_extra/PLAN.md) | [120 条](checks/eleven_extra/paths.json) | [结果](checks/eleven_extra/results.json) |
| 交付前再问一次 | [复查条件](checks/eleven_guard/PLAN.md) | [180 个起点](checks/eleven_guard/actions.json) | [复查结果](checks/eleven_guard/results.json) · [同分排序](checks/eleven_review/ties.json) |
| 扩大输入 | [组合规则](checks/eleven_boundary/PLAN.md) | [1,152 次选择](checks/eleven_boundary/choices.json) | [反例](checks/eleven_boundary/results.json) |
| Unicode 专项 | [前提和许可](checks/eleven_witness/PLAN.md) | [104 条](checks/eleven_witness/paths.json) | [双引擎结果](checks/eleven_witness/results.json) |

主程序封存于 `f6c126c`，主记录为 `cb7dd27`，之后在 `f1b7ede` 才发布主评分。四项后续程序与各自评分前记录依次为 `69a1c8e → 147f0c4`、`81f0059 → 13bd6a4`、`7e0a17c → a066b83`、`9e1277e → ea3c6e2`。这些提交都在原研究分支 `codex/system-icons`。所有模型成本按唯一实际请求计，各策略分摊不能重复加总。现场授权限 60 次，实际 12 次。重新评分、重放和页面交互均不连接模型。

核验 [Unicode 14.0.0 原表](https://www.unicode.org/Public/14.0.0/ucd/CaseFolding.txt)时，若已有原文件，可用 `python -X utf8 -B -S -m checks.eleven_witness.standard 文件路径`。程序先核对原文件摘要，再重建 C、F 项压缩表并反向展开核对。通常重放只读随包提供的[数值表](checks/eleven_witness/fold14.json)与[许可](checks/eleven_witness/LICENSE.txt)，无需上网。
