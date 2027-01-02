# 诊断之后有没有取得读数

调用方在匿名评分锁定后传入三份列表。复核器不读批次目录，不运行提案代码或主实现的 Python 验参器。

```python
from actiontrial.crosscheck import audit

summary = audit(groups, records, scores)
rows = summary["rows"]
```

`groups`、`records` 分别是封存清单和记录对象中的同名列表，`scores` 是带匿名 `id` 的评分列表。按 ID 连接并跳过 A/K。每条 B/H 路径保留组、题、臂、匿名 ID、终点动作和简短评分标记。共享调用仍按路径计，不能当作独立样本或实付次数。

- `open`、`probe` 各计输入点数 `n`，包括同值重复。旧开场的 `queries` 和新开场的 `inputs` 都与回执原文逐项核对。仅发生后续 probe 时首问记 0，`open_all_valid` 为假。
- `valid` 由 [B](../inquiry/authority.json)、[H](../../fieldtrial/investigation/authority.json) 的 JS 合法域在隔离 QuickJS 中判定。H 的 h4 至 h6 对应旧 b4 至 b6。重复 JSON 键和无法有限编码的值计入 `syntax_error`。U 预期仅拒绝语法错误，E/S 拒绝所有无效点。与实际 `diagnostic` 不符计入 `gate_disagreement`。
- `returned` 表示至少一个通道有 result，`invalid_returned` 专记非法点也收到值。合法点至少一个 result 计 `measured`，三路齐全计 `complete`。另列候选和任一来源是否有读数。合法 false、null、空串按出现过该值的输入点计，错误单元不当作值。
- `bound_pair`、`bound_gap` 记录候选与指定来源均有有效读数及其中结果不同的点数。未指定来源时这两项为 null，只比较 `source_pair`、`source_gap` 两来源。读数相等按 JSON 结构判断，布尔与数字分开。
- `eligible` 要求首问收到诊断且有实际 choice 请求，`invalid_opportunity` 改按首问存在非法点判断，便于比较 U。前者中后续至少一次合法读数计 `recovered`。需要完整证据时另看 `probe.complete` 或对应 pair。提交、询问或再次调用本身不证明已测。
- `probe_points` 不含原文。合法单字段的值与任一可解析非法原输入整体相等记 `same`，其次按整项重复原合法输入记 `repeat`，有可比非法原值且不同记 `changed`，无基准记 `unknown`。无效重测记 `invalid`。路径另计 `same_measured`、`changed_measured`，可同时非零。单点标记可区分哪个新输入产生了差异。

在 `standalone-agent/` 运行 `python -X utf8 -B -S -m unittest -v actiontrial.crosscheck.test_audit`。模拟用例覆盖 15 条路径、三个臂、原值包装、来源切换、部分失败、缺失首问和错误关联。复核只对现有回执判读，不能独立证明读数来源、模型意图、请求是否成功展示或诊断的因果效应。
