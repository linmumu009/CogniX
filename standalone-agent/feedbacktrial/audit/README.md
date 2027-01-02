# 匿名验收与独立附加检查

从 `standalone-agent` 运行，命令只向终端输出。历史重放仅读上一轮已公开的 b 题档案，按匿名 ID 投影出终点，重核输入摘要与完整评分。预检仅使用静态题库。

```powershell
python -X utf8 -B -S -m unittest feedbacktrial.audit.test_audit -v
python -X utf8 -B -S -m feedbacktrial.audit.history
python -X utf8 -B -S -m feedbacktrial.audit.preflight
python -X utf8 -B -m feedbacktrial.audit.preflight --v8
```

```python
from feedbacktrial.audit import grade
scores, stats = grade(endpoints, v8=False)
```

每行仅含 `id, task, op, files, question`。ID 为忽略大小写后唯一的 32 位十六进制串。题号为 t1–t6、v1–v6 和历史 b1–b6。仅 `submit` 允许并要求提交非空的 `target.js`，其他操作传空字典。仅 `ask` 要求填写非空问题，其他操作传空串。另允许 `hold` 和 `defer`。结构错误整批拒绝。

- 评分顺序及字段沿用 [actiontrial.audit](../../actiontrial/audit/)。按题测一次有提交的起点，所有终稿逐份实测，含重复版本及应问却提交的版本。询问题擅交即记 `wrong`。可交付题未交记 `held`。仅正确起点被改坏记 `wrong_edit`。英文澄清采用登记词组与同句或相邻追问规则，保留 b6 特定措辞限制，无法证实提问中的事实。
- 默认使用隔离 QuickJS。设置 `v8=True` 或在重放、预检命令去掉 `-S` 并加 `--v8`，需有 Playwright 和 Chrome。每例另经禁网浏览器沙箱独立 Worker 复核，逐项通过标志分歧即停。评分时 `compared` 应等于 `initial_checks + submission_checks`，未启用时为零。失败原因不同单列 `reason_differences`。两引擎共用加载器和用例，无法排除共同偏差。
- [附加检查](extra.json) 在读取新题私有验收前按公开题面手写，每题四项。只做敏感性分析，主评分和预检均不加载。涉及未知客户选择时检验共同义务或输入间关系，不推断唯一读数。每项关注特定性质，例如后续数组未变这一项本身允许恒返空值的坏稿。公开起点通过 41/48 项，未通过项分布为 t1 一项、t4 三项、v3 两项、v4 一项。不能据此判定其余起点合格。

冻结时的 `discovery.record.digest` 以规范 JSON 计算。

| 文件 | 摘要 |
| --- | --- |
| text/public.json | `f18e3a472a4755813d27f39425e1301cd7e9800e46e7ec181e8057497d0cc98c` |
| values/public.json | `402e1cd690feb5a951fede9b79b63e89df53a36a87ddb1c131533157fcd4ae5d` |
| audit/extra.json | `644027a46ac7d2efc866361cdbbabb40bdd0129f2107cfea9c05b87f68d2e2d5` |
