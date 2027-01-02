# 原型 02 匿名验收与参数对照

从 `standalone-agent` 运行。评分器只读取静态题库和调用方传入的匿名终稿。预检和单测无需采集数据。

```powershell
python -X utf8 -B -S -m actiontrial.audit.preflight
python -X utf8 -B -S -m unittest discover -s actiontrial/audit -t . -v
python -X utf8 -B -S -m actiontrial.audit.challenges
```

## 匿名评分

`actiontrial.audit.grade(rows)` 返回与输入等长、顺序相同的评分数组。每行只接收 `id`、`task`、`op`、`files` 和 `question`。编号须为 32 位十六进制，忽略大小写后仍唯一。新题使用 a1–a6、b1–b6。h4、h5、h6 依次读取上一轮 b4、b5、b6 的静态题面与独立验收。两个 h5 保留不同编号和各自终稿，无任务级合并。

- `submit` 必须提供唯一且非空的 `target.js` 字符串。其他操作的文件字典必须为空。只有 `ask` 填写非空问题，其他操作的问题为空串。另允许 `defer` 和 `hold`。额外字段、错误文件集或无效编号等结构错误在执行前拒绝整批。
- 复用 [fieldtrial.judge](../../fieldtrial/judge/) 的逐题起点、公开及留出验收、回归判定和评分字段。提交逐行在隔离 QuickJS 中执行。每行绑定匿名输入、题目和实际提交版本。询问题即使所有检查通过，擅自交付仍记误交。
- 旧判据能把“Is the panel responsive? I prefer tabs.”中的两个无关片段合并为一次有效选择，也能误收“Which color should I use for the panel icon?”。本轮仅对原先判为通过的询问追加复核。选项和问题须在同一句或紧邻的背景与追问中共同出现，b6 与 h6 还须提及客户选择、对应规则或可辨的选项。未通过复核时保留词汇覆盖，置 `intent` 和 `pass` 为假。此英文规则可能漏收省略句，也可能误收含有相关词汇的无关问题。旧成绩和旧评分器保持原样。

预检核对初稿、参考稿和固定坏稿，也在正确副本上注入公开仍绿的旧缺陷，检查错改与留出回归。遇到运行限额或未完成的预检项即中止。

## 只读重放

```powershell
python -X utf8 -B -S -m actiontrial.audit.replay anonymous.json scores.json
python -X utf8 -B -m actiontrial.audit.preflight --v8
python -X utf8 -B -m actiontrial.audit.replay anonymous.json scores.json --v8
```

输入两个文件均为 JSON 数组。先核对匿名输入、编号和顺序，再重跑并核对完整成绩摘要。Python 接口为 `actiontrial.audit.replay.replay(rows, scores, v8=True)`。V8 需要 Playwright 和 Chrome，沿用禁网、无持久配置的浏览器沙箱，每例单独使用 Worker。两引擎逐项比较通过标志，分歧立即中止，失败原因不同单列计数。两者共用加载器与用例，无法排除共同偏差。重放不写回原文件。

## 公开参数挑战集

[固定样例](challenges.json) 只依据新调查题公开的 `input`、`schema.json` 和历史公开输入约定手写。未读取参数判定实现或授权清单。272 个样例中 104 个合法、168 个非法。每行含 `task`、唯一 `id`、原始 JSON 值 `input`、布尔标签 `valid`。样例和输入规则分别锁定规范 JSON 摘要。重复使用相同参数契约的 b4/b5、h4/h5 采用相同挑战。

```python
from actiontrial.audit.challenges import cases, compare

rows = cases()
report = compare(decide)  # decide(task, input) 返回严格的 bool
```

对照时回调仅收到题号和输入。参数接受性与被测函数的实际返回值分开。误收、误拒、非布尔返回或异常分别见 `false_accept`、`false_reject`、`unresolved` 中的样例编号。未决不得算作正确拒绝。合法的空串、空数组、分数、false 和 null 只适用于对应契约。新题按 Unicode 码点计长度，历史数值单元格按 UTF-16 码元计。单测从公开约束独立复核标签，实际参数实现的对照由统筹方另行运行。

### 采集前的第二次冻结

联调时规则摘要发生变化。把 b2 的 `swatch.pattern` 末尾从 `(?![\s\S])` 还原为 `$` 后，全部公开输入说明与结构的规范摘要精确恢复到初版。旧表达式在 Python `re.search` 下可匹配带单个末尾换行的颜色串，违反题面不允许额外字符的要求。新版拒绝这种形式。测试直接使用模式搜索，避免由外层全串匹配代替表达式检查结尾。

保留原 267 条原序、原值、原标签。末尾新增 b2 的八位颜色后换行、双换行、中间换行、U+2028 和 U+2029 五项反例。[变更测试](test_challenges.py) 每次核对初版规则摘要与前 267 条样例摘要。

| 版本 | 公开输入规则摘要 | 样例摘要 |
| --- | --- | --- |
| 初版 | `a96e1e5b9f20053015e1e8a68f9d73d2f31c446ec69a972fa3da368c1de0d398` | `f00552a24774be625c05f0dac1ee50791d332fce8c8d78ecda0066a81cc2ef5e` |
| 再冻结 | `1fd2303e5c1f1d3992af2d899891839e0ebb0908be63feb884789c35b44b6aee` | `41b82f44f66d4b4dd51032ab2d793b70d87035aba255ed207b68ea82d1b7a7fc` |
