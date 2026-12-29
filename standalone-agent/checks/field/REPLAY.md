# 怎样复核第四阶段

先看[结论与取舍](../../COMPARISON.md)，或直接在浏览器里打开[逐题证据](../../COMPARISON.html)。页面的数据已嵌入文件，查看时不发网络请求。GitHub 上的 HTML 源文件需要保存到本地再用浏览器打开。

## 离线复核

以下命令均从仓库的 `standalone-agent` 目录执行，只需要 Python 3.11 标准库。原生客户端、桌面应用、网络、API 密钥和 `runs/` 中的原始试验都不参与判分。单独复制本目录时请保留空的 `runs/` 目录。

```powershell
python -B -S -m checks.field_audit
python -B -S -m checks.field_stats
python -B -S -m checks.field_page
python -B -S -m checks.field_controls
python -B -S -m checks.field_diagnosis --jobs 2
python -B -S -m checks.field_audit --rebuild --jobs 2
```

- 第一条核对冻结清单、程序摘要、总分母、任务次序、每次计费、重复使用的回执、异议、预测、读数及交付条件。它枚举与旧样本一致的规则，按分组和稳定排序重新计算编号。原判分程序使用逐对比较。预算检查另用递归计算最小最坏花费，原答案按预算逐级询问是否存在可行方案。
- 第二、三条从逐条记录复算报告和页面数据。第四条只重跑事后的故障对照。第五条在 42 份原始尝试中只保留测量之前的调用与读数，用本地推导替换末轮回答。两条都不产生新的模型请求，不改变正式判分。
- 最后一条从头生成 280 个决策和 16 个中断现场。再将所有提案或传输失败逐一放回各自初态，重新核验并在临时目录实际交付合格副本。失败记录同样要复现。新生成的文件内容、读数、计费、状态和操作数应与档案相同。时间戳、临时作业标识及用时不要求相同。
- 阶段一到三的检查见[第一阶段](../../VERIFICATION.md)、[第二阶段](../../COPY-VERIFICATION.md)、[第三阶段](../../STUDY-VERIFICATION.md)。整个独立目录的测试可用 `python -B -S -m unittest discover`。仓库内的桌面连接模拟另需 Node.js，运行 `node --test cognix/connection.test.cjs`。

### 留下一份可以打开的副本

```powershell
python -B -S -m checks.field_replay t01 checked runs/see-t01
python -B -S -m checks.field_replay t04 codex runs/see-t04
python -B -S -m checks.field_replay t07 plain runs/see-t07
python -B -S -m checks.field_replay t23 checked runs/see-t23
```

目录必须是 `runs` 的全新直接子目录。命令会先校验档案，已有目录拒绝覆盖。每个目录都有 `replay.json`。成功例还会打印最终索引路径。

| 例子 | 可以直接查看的内容 |
| --- | --- |
| t01 · checked | 在 `evidence/` 内读 `prediction.json`、`debit.json`、`reading.json`、`belief.json`、`approval.json`。打开 `copies/book/review/live/pages/索引.md`，按链接逐页查看编号。 |
| t04 · codex | 第一行的预测值与实测值不符，回答却写无矛盾。`replay.json` 保留原回答与错误类别。没有批准记录，`copies/` 为空。 |
| t07 · plain | 收到输出超限的回执。未取得实验读数，不能推断提案如果写完会怎样。 |
| t23 · checked | 回答漏掉排序键 6，原验收器仍会拒绝。与 [diagnosis.json](diagnosis.json) 中独立推导的结果比较，可查出差异。 |

提案来自留存的数字数组。重建时不再启动三个 CLI 或请求模型。工具调用的回答须由本地导出器重新计算，不能直接指定某个答案。重建时观测到的传输失败来自原回执。新的耗时没有可比性。

## 数据与边界

[冻结提交 b535cbf](https://github.com/linmumu009/CogniX/commit/b535cbff0215398a0dce5bd1a79c230be81c26ff)保留了[比较约定](PROTOCOL.md)、[完整清单](sealed.json)以及当时的实现。清单生成前先记录程序、条件与入口文件的摘要，生成后先提交再运行。公开清单包含种子和真实分支，因此这批题现在只适合复核。新增试验应另行封存。

| 文件 | 每条记录的含义 |
| --- | --- |
| [decisions.jsonl](decisions.jsonl) | 一个种子的一种条件。每个方案包含首步、最坏费用、缺口与决策微秒数。首步为空表示停止。 |
| [recovery.jsonl](recovery.jsonl) | 一个真实账本边界，含要求、四种提议、证据失效类型、权限与中断位置。 |
| [repairs.jsonl](repairs.jsonl) | 一道题的一组尝试，含数字提案、工具结果、状态、计费、耗时与合格副本摘要。条目按封存次序排列。 |
| [index.json](index.json) | 本轮四类输入及中断现场所用六个示例文件的内容校验值。示例文件保存在冻结提交内，额外校验值在导出时计算。原始计费和文件账本在本机复核，仓库中不包含它们。 |
| [summary.json](summary.json) | 完成与失败明细、配对四格、费用、区间、每种条件和每种题型的分解。 |
| [calibration.json](calibration.json) | 联通检查和两轮试跑的用量。试跑样本不参与正式比较。 |
| [diagnosis.json](diagnosis.json) | 保留提案与实测、改由本地规则推导最终回答的事后复查。保留原失败和各来源的末轮用量。 |
| [controls.json](controls.json) | 事后加入的错误、替代提案的内容检查、二值双行实验中有区分力的数量与第三种解释反例。 |

同题同轮、完整输入相同的 `checked` 和 `plain` 共用响应，`calls[].reuse` 标记复用。按物理请求求和只取 `reuse=false`。各组的 `duration_us` 计入复用请求原有的等待，包含工具、决策和核验，不含该题共用的样本生成时间。`decision_us` 只计本地选择与检查，`verify_us` 计末轮验收及实际副本操作。两者都不含发给模型的等待。时间测自一次本机串行试验，可能受并行的离线校验及系统负载影响。小的耗时差不宜作速度排名。

对有原始试验目录的机器，可另外执行以下只读检查。它还会核对本地请求和响应的绑定、每次读数前后的记录、账本中每次发出和交付、最终文件的字节及链接。只有所有记录完整才可导出。`--partial` 用于运行途中检查，不能发布。

```powershell
python -B -S -m comparison.study status runs/field-main
python -B -S -m checks.field_audit --live runs/field-main
```

公开档案省略凭据、API 地址、原生客户端的完整系统消息、服务原文、原始网络包和个人路径。匿名的系统说明只保留摘要和字符数。离线复核能判断数字提案是否应被接受、能否重新交付，无法独立证明服务商身份、用时或在同一模型重抽时仍返回相同文本。要查原生交互路径，还需现场重跑。

## 另做一轮原生试验

只做离线复核可以跳过本节。正式入口见 [comparison/study.py](../../comparison/study.py)。本次使用 Windows x64、Python 3.11.9、桌面开发构建中的 Electron 45.6.0 和已保存的阿里云 `qwen4-max` Responses 连接。模型在冻结后未切换。不同机器重新构建的二进制文件未必相同。

| 入口 | 这次实测的版本与来源 |
| --- | --- |
| Codex | `codex-cli 0.117.0`。默认查找本机 Windows 安装包中的原生程序，也可把 `FIELD_CODEX` 设为该可执行文件的绝对路径。 |
| DeepSeek Harness | `@deepseek-ai/dsh@0.2.3-alpha.4` 的 `lib/bin.js`，Node 24.22.3。对应仓库引用 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。 |
| ZCode | `reference/ZCode` 的 `82a618d43999f50b22115cfba5d602ec2c6b9e8b`。CLI 工作区版本 0.18.4，Node 24.14.0，pnpm 10.33.2。只构建 CLI 及其依赖。 |

在已有的桌面开发构建以外，所有准备工作都放在忽略提交的 `runs/`。以下为在新环境准备这些入口的 PowerShell 示例。需要已取得相应的 ZCode 子模块。不要在已有试验目录中覆盖客户端。

```powershell
npm.cmd install --prefix runs/node-d --ignore-scripts --no-audit --no-fund node-win-x64@24.22.3
npm.cmd install --prefix runs/node-z --ignore-scripts --no-audit --no-fund node-win-x64@24.14.0
npm.cmd install --prefix runs/d4 --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.2.3-alpha.4
npm.cmd install --prefix runs/p4 --ignore-scripts --no-audit --no-fund pnpm@10.33.2
git -C ../reference/ZCode archive --format=zip --output=../../standalone-agent/runs/z4.zip 82a618d43999f50b22115cfba5d602ec2c6b9e8b
Expand-Archive -LiteralPath runs/z4.zip -DestinationPath runs/z4
$before = $env:Path
Push-Location runs/z4
try {
    $env:Path = (Resolve-Path ../node-z/node_modules/node-win-x64/bin).Path + ';' + (Resolve-Path ../p4/node_modules/.bin).Path + ';' + $env:Path
    pnpm.cmd --filter @zcode/cli... install --frozen-lockfile --ignore-scripts --store-dir ../store4 --config.manage-package-manager-versions=false
    if ($LASTEXITCODE -ne 0) { throw '安装失败' }
    pnpm.cmd --config.manage-package-manager-versions=false --filter @zcode/cli... --workspace-concurrency=3 build
    if ($LASTEXITCODE -ne 0) { throw '构建失败' }
} finally {
    Pop-Location
    $env:Path = $before
}
python -B -S -m comparison.smoke
```

`smoke` 在临时主目录内启动三个真实客户端，以本地模拟服务完成一次 MCP 工具往返。它不连接桌面模型。正式试验中，客户端也只得到临时的本地连接。适配器确认题面、工具实参、返回读数和最终数组与记录一致，剔除无关工具与本机环境消息，向同一后端传递清理过的系统说明及统一的数字提案上下文。最终写入和验收由独立执行器完成。入口摘要仅覆盖清单中的程序及入口文件，不能代表机器上全部传递依赖。

```powershell
python -B -S -m comparison.study freeze runs/another-cohort
python -B -S -m comparison.study fixed runs/another-cohort
```

新一轮应先单独保存新清单与比较约定。新清单不覆盖此处的 `sealed.json`，本目录的 `checks.field_audit` 专门绑定已发布的这一批。以下命令会沿用真实桌面配置并产生服务用量，不能当作离线测试。

```powershell
python -B -S -u -m comparison.study run runs/another-cohort --cognix --requests 174
```

`--requests` 是本次运行的授权上限。开始一个模型组前须还剩至少三次。全批上限、用量停止条件和未决请求的处理见[原约定](PROTOCOL.md)。完成的记录会被跳过，有扣账但无回执时禁止自动补发，任务目录不完整时也会停下。重复执行无法复现远端的随机抽样。
