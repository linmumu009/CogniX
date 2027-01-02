# 首稿之后，多一次行动还是多一份证据

独立工程试验 03 已封存 · [主结论](RESULTS.md) · [交互对照](RESULTS.html) · [配对与成本](TABLES.md) · [失败样例](EVIDENCE.md) · [完整复验](REPLAY.md) · [后续设计](NEXT.md)

[采集前约定](PROTOCOL.md) · [上一轮的证据](../actiontrial/RESULTS.md) · [文本项目](text/README.md) · [值与集合项目](values/README.md) · [匿名验收](audit/README.md)

同一个模型从一份通过公开检查的稿件出发，比较保留首稿、自主复查、复测已有冲突和复测全部有效点。比较前三次调用内能做到什么，并单独核算多给一次行动所带来的变化。未形成首稿的情况也进入总分母。

- [计划](design.py)定义新题、旧稿去重、余额和校准。两个模式在新任务上交叉，各做两轮。
- [循环](loop.py)控制临时副本和四种分支。模型选输入和修法。相同的复查请求在同一个配对组中只采一次。
- [观察](observations.py)把输入和读数绑定到当前委托及版本。客户未指定时，两个读者都没有自动否决权。
- [采集和重放](campaign.py)把请求与预登记逐个核对，在没有桌面连接的情况下能重新执行每次实验和公开验收。

新题 96 组，历史交稿路径 42 条，两项合计 552 个匿名终点。共登记 487 次模型请求，批次已关闭。三次调用以内保留原流程交对 36 份，三种全面复查都交对 34 份。额外机会下，仅在首稿仍有冲突时提示模型，按主验收多交对 1 份。随后若以旧反例为依据放行，比只核对首稿多漏 2 份误交。当前继续保留短循环与独立验收。

## 离线自检

在 `standalone-agent` 下运行。需要 Python 3.11、Node.js 24 和 [engineering 的锁定依赖](../engineering/package-lock.json)。首次缺依赖时可用 `npm ci --prefix engineering` 准备。以下命令不连接模型。

```powershell
python -X utf8 -B -S -m unittest discover -s feedbacktrial -t .
python -X utf8 -B -S -u -m feedbacktrial.replay
python -X utf8 -B -S -m feedbacktrial.text.preflight
python -X utf8 -B -S -m feedbacktrial.values.preflight
python -X utf8 -B -S -m feedbacktrial.audit.preflight
python -X utf8 -B -S -m feedbacktrial.validation
python -X utf8 -B -S -m feedbacktrial.preflight
```

[来源复核](validation.py)从固定随机种子生成 6,400 个合法输入，单独核对指定来源与参考稿。它们从不进入参试模型的提问和回执。有限样本的吻合不能排除实现共同出错。

最后一项用模拟回答走完分组。它会在临时目录中分别模拟校准、主组两轮和历史组的恢复，并核对重复启动不会额外发出请求。模拟只能证明工具与预算行为。
