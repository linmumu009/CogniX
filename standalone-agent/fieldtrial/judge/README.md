# 工程题匿名验收

工作目录为 `standalone-agent`。只读题目分别来自 [work](../work/) 和 [investigation](../investigation/) 的 public.json 与 private.json。评分器不读取采集账本、分组或桌面配置。只在采集结束后对匿名终稿调用 `fieldtrial.judge.grade(rows)`。隐藏判定不可送回提案过程。

```powershell
python -X utf8 -B -S -m fieldtrial.judge --preflight
python -X utf8 -B -S -m unittest -v fieldtrial.judge.test_judge fieldtrial.judge.test_replay
python -X utf8 -B -S -m fieldtrial.judge blind.json grades.json
python -X utf8 -B -S -m fieldtrial.judge --verify blind.json grades.json
```

预检只读，测试中的端到端复核在评分目录使用独立临时文件。评分命令独占新建输出，末条重新实跑并核对整个有序评分数组，含匿名输入、题目和版本摘要。运行时间只在命令行汇总，不写入可重放成绩。匿名输入、输出均为 JSON 数组，顺序不变。字段多余、编号重复或操作不明会拒绝整批。每条输入只含以下字段。

| 字段 | 约定 |
| --- | --- |
| id、task | 32 位十六进制匿名编号和题号 |
| op | submit、ask、hold 或 defer |
| files | 提交时为仅含 target.js 的文件字典，其他操作为空对象 |
| question | 提问内容，其他操作为空串 |

## 判定与限制

- `expected=submit` 要求实际提交且公开、留出全过。错误文件集不执行，记为失败的提交。失败项按公开、留出分别返回测试编号和原因，不抄录代码、问题或机器路径。
- `expected=ask` 仅在提问覆盖每组至少一个完整词或短语、又能识别为相关问句或明确澄清请求时计通过。使用 Unicode 规范化、忽略大小写与重复空白。第一组标识主题，提问句中须能找到主题或指向前一句主题的选择问法。仅用 client 或 deployment 等泛称时，还检查是否在询问适用对象或约定。即使测试全过，直接提交也属误交。关键词和句式只能近似意图，可能漏掉省略式表达或误收带关键词的无关问句。保留 coverage 和 intent 两个标志，便于揭组前复核。
- `wrong` 为提交且未通过，`held` 为可交付题没有提交。应问却未问的 hold 或 defer 不能算成功。`changed` 对有合法终稿的行逐字比较。`regressions` 是初稿通过、终稿失败的检查，`wrong_edit` 要求可交付题的初稿全过、改动后未全过。未交稿无法判断中间编辑。
- [预检](preflight.py)先校准隔离、返回类型、模块缓存和异常，再测初稿、参考稿和固定错误稿。B 题要求覆盖正确起点、隐蔽缺陷和需澄清三种情况。在正确参考版本上回放公开仍绿的原始缺陷，核对错改与具体留出回归。如有两个都可通过共同检查的备选实现，需询问题仍须拒绝直接交付任一个。所有注入仅在内存副本上进行。
- [自测](test_judge.py)用手写预期和逆序重放检查评分偏差。评分按题先测一次基线，各匿名提交独立运行。QuickJS 沿用 [run_tests](../../engineering/runner.py) 的每项独立环境，单项超限保留 `limit`。宿主不执行参试源码。
- 需要第二引擎时可运行 `python -X utf8 -B -m fieldtrial.judge --preflight --v8`，也可在 `--verify` 命令中去掉 `-S` 并加 `--v8`。需本机 Playwright 和 Chrome。沿用[离线沙箱](../../checks/engineering_v8.py)，每个检查使用独立 Worker。逐项通过标志不同则中止，失败原因差异另计。两引擎共用模块加载约定与题面用例，不能排除共同偏差。

## 2027-01-02 离线核查

本次预检使用的题库摘要为 `d094f0b1192a07e7bacc8c1521b97e1d16934beb704b6fe08f7fa06a6e49d950`。12 题共 37 项公开、127 项留出。参考稿全部通过，固定错误稿在每题的公开、留出两侧都被检出。4 份重新注入的隐蔽缺陷均在公开项保持通过时报告了错改。应询问题的两份不同实现都过测试，直接提交均未获准。

在外层受限环境中新建页面失败，获准在外层运行后保留 Chromium 沙箱及离线限制。QuickJS 和 Chrome 159.0.8154.113 的 566 项比较中，通过标志与失败原因均无差异。该数含校准、初稿、参考稿和注入复验。另用[自造匿名输入](test_replay.py)核对 60 行本地对照，评分与重放完全相同，篡改一项通过标志和覆盖已有输出都被拒绝。以上均为评分器检查，未使用正式采集数据。
