# 迁移复核的独立断言

[extra.json](extra.json) 是未改动的原始预期，共 8 题，每题 8 项。每项含输入、按公开契约算出的输出和依据。逐题检查合法性、唯一性，并排除公开及先前输入。未接触候选、选点或试验成绩。

## 冻结顺序

1. 只取 data 公开题面的 contract、schema、public 和 prior。先写 d1–d4 的 32 项，按闭区间、列表覆盖、标准 Base64 与 24 位字节序复算。data 预期摘要为 `e0334622763b8094eedd2fb40c55e3b86775f0e8b2def43a2331ca0db8e56f5d`。
2. 只取 forms 公开题面的同四个字段。写 f1–f4 的 32 项，用独立词元规则、字符替换、按首次拼写去重及两步排序复算。forms 预期摘要为 `f3b2f21431ea54c102b09a085c0321e83eaaed063239126dade774d687a88ffb`。合并后复核 data 摘要未变。
3. 执行一次 `--freeze`，独占创建 [draft.json](draft.json)，绑定两组公开字段和合并预期。两组一起冻结后才打开两份 readers.json。摘要均沿用 [audit](../../audit/) 的规范 JSON 规则。
4. 两次独立运行 `--verify` 的读者摘要均为 `0b676d9ad6c10d5e7e90d69ea8d9d30db26fced809269d2b2c727f62694708d4`。每轮隔离 QuickJS 核对 112 个输入，每项以新参数副本调用两次。独立预期 64/64 一致，另 24 个公开及 24 个先前输入只核对输出合法性与短期一致性。未发现分歧，无校对勘误。

## 可复核范围

从 `standalone-agent` 运行。已有冻结记录，重跑无需再次冻结。

```powershell
python -X utf8 -B -S -m probetrial.replica.judge
python -X utf8 -B -S -m probetrial.replica.judge --verify
```

这些断言只覆盖部分行为。例如 d3 用标准库 `base64.b64encode` 对公开字节表组成的 781 个合法输入独立计算，含 `+` 的结果为零。此输入域无法检验索引 62 的字符映射。这一覆盖核对未调用项目读者，也未增加或替换冻结断言。
