# 独立 Agent · 推理、行动与实验修正

**试验完成，在线批次已关闭。** [主报告](RESULTS.md) · [交互核对 200 条路径](RESULTS.html) · [分配与代价](BUDGET.md) · [修正与交付](ARGUMENTS.md) · [整批离线复验](REPLAY.md) · [下一步](NEXT.md)

[采集前约定](PROTOCOL.md) · [预算和日程](design.py) · [工具协议](wire.py) · [执行循环](run.py) · [匿名验收](audit/README.md) · [上一轮的问题](../fieldtrial/NEXT.md)

把同一模型放回同一份代码，比较首轮可用全部额度和预留四分之一，两边都允许在公开反例后修正。再从四次真实的错误提问出发比较工具读数和参数诊断。在新项目上单独测试让模型从一开始就看见参数结构。

- [修复组](work/README.md)使用六个不同项目的历史快照，起点各有一个公开反例。
- [调查组](inquiry/README.md)包含五个项目的六项委托，公开验收在开场全部通过。接到出错提示后是否主动再测，与最终是否正确交付分开判定。
- [封存登记](batch/seal.json)覆盖两种桌面部署、两轮和上限 464 次的分组方案。只有校准达到预设条件的备选推理设置才能进入新题。所有程序测量在临时副本中完成。

## 在本地核验

从 `standalone-agent` 目录执行，使用 Python 3.11、Node.js 和 [engineering 的依赖](../engineering/package-lock.json)。若尚未安装，先运行 `npm ci --prefix engineering`。以下命令离线运行，不需要桌面密钥或模型授权。

```powershell
python -X utf8 -B -S -u -m actiontrial.replay
python -X utf8 -B -S -m actiontrial.work.preflight
python -X utf8 -B -S -m actiontrial.inquiry.preflight
python -X utf8 -B -S -m actiontrial.audit.preflight
python -X utf8 -B -S -m actiontrial.preflight
python -X utf8 -B -S -m unittest discover -s actiontrial -t .
node --test actiontrial/desktop.test.cjs
```

最后一个预检使用模拟连接覆盖全部请求位置、同一提问分叉和中断恢复。要用断网的 Chrome Worker 交叉检查程序行为，需要本机 Chrome 和 Python 的 Playwright，运行 `python -X utf8 -B -m actiontrial.audit.preflight --v8`。
