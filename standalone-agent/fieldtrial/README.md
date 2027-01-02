# 真实工程原型 01

[主报告](RESULTS.md) · [交互查看](RESULTS.html) · [分层核账](EVIDENCE.md) · [参数反例](INPUTS.md) · [完整复验](REPLAY.md) · [下一版取舍](NEXT.md)

**本批已封存。** 265 次模型请求，168 条主路径和 8 条校准路径。保留一次本地超时和未决用量。直接交付基线和按需修复各有 10/24 次合格交付。有效调查记录很少，尚不能确认重排历史有益。事后单独验证了[工具参数检查](arguments.py)和[公开值域约束](public_args/README.md)，没有修改主成绩。

[采集前约定](PROTOCOL.md) · [登记摘要](batch/seal.json) · [历史变更](work/README.md) · [资料与调用者](investigation/README.md) · [评分规则](judge/README.md)

[揭盲前复核办法](AUDIT.md) · [附加修复检查](extension/README.md) · [调查读数复核](shadow/README.md) · [预算分析](budget.py) · [中断与恢复](RECOVERY.md)

本实验把[单循环架构](../minimal/README.md)用于获得授权的开源模块片段和受控 JS 副本。保留上游版本、许可与必要移植说明，不代表整个仓库的构建或线上验收。

- [任务与提示](contract.py)只取可见清单。A 组直接、失败后再修、自由准备和指定计划使用一致的交付接口。B 组在同一次模型调查后，分别用完整工具对话、最近一条回执或单独的观察记录继续。
- [执行循环](engine.py)用实际计量分配下一步的输出额度。[副本与工具](workspace.py)在每份新目录读回真实文件，在隔离的 QuickJS 内运行候选。只有明确提交且通过当下全部公开检查，才能让受控 SQLite 副本和回执一起生效。资料查询不授予交付权。
- [采集器](campaign.py)使用原有的先扣账后发出机制，锁定两个部署、会话、请求和版本。额度记录属于这个批次。缺回执不能重发。评分端只接收匿名终点，不读模型身份或提示策略。

## 离线检查

从 `standalone-agent` 目录执行。本机使用 Python 3.11、Node 24 及 engineering 下固定的 quickjs-emscripten 0.31.0，初次安装可用 `npm ci --prefix engineering`。下列命令均不使用桌面配置。

从仓库重建完整结果，执行 `python -X utf8 -B -S -u -m fieldtrial.replay`。下列命令分别检查题库、模拟试验和连接层。

```powershell
python -X utf8 -B -S fieldtrial/work/preflight.py
python -X utf8 -B -S -m fieldtrial.investigation.preflight
python -X utf8 -B -S -m fieldtrial.judge --preflight
python -X utf8 -B -S -m unittest fieldtrial.test_field fieldtrial.judge.test_judge fieldtrial.judge.test_replay
node --test fieldtrial/desktop.test.cjs
python -X utf8 -B -S -m fieldtrial.rehearse
```

最后一行是模拟传输的满额排练。它使用临时账本并复算每轮输入和测量。评分器的可选 `--v8` 检查另需本机 Python 环境的 Playwright 与受隔离的 Chromium，运行时不加 `-S`。协议文件与题库在采集前封存。真实采集与离线命令分开，已有的额度不能用于另一轮。
