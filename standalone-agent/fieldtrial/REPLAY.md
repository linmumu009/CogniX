# 只用本地材料复验

从仓库的 `standalone-agent` 目录执行。测试环境使用 Python 3.11、Node.js 24 和 [engineering 的依赖锁](../engineering/package-lock.json)。若尚未安装受控 JS 运行时，先执行 `npm ci --prefix engineering`。安装依赖与复验分开。复验不读取桌面模型配置，无需运行目录、API 密钥或模型额度。

## 一条命令核验整批

```powershell
python -X utf8 -B -S -u -m fieldtrial.replay
```

[复验入口](replay.py)使用仓库提供的原始回执，逐轮重建输入并实跑隔离工具。末行应为 `offline replay OK`。这只复现已经发生的回答与局部作用，不能重现服务端推理，也不能证明模型再次采样会作出相同决定。

| 环节 | 可以核对的内容 |
| --- | --- |
| [登记](batch/seal.json) 与 [暂停](batch/stops/) | 文件摘要、题号、调用次序、模型标识、分段限额、超时终止和已登记的请求。详见[恢复记录](RECOVERY.md)。 |
| [执行归档](batch/records.json) | 依据真实请求、计量、回执、输入、文件与用户授权的检查，在全新副本复算各条路径和生效状态。 |
| [匿名锁定](batch/scoring.json) | 重建匿名终点，与[任务成绩](batch/scores.json)和[独立校准](batch/calibration.json)逐行对照。 |
| [附加修复](batch/extended.json) 和 [调查回放](batch/shadow.json) | 复跑每份交付的额外压力题，核对每次实际提问的有效域、读数与授权依据。 |
| [分组结果](batch/analysis.json) 与 [独立复核](batch/review.json) | 按模型、题、轮次配对，重算总账、分支账、同一请求及有效调查组。 |
| [预算诊断](batch/budget.json) 和 [取证对照](batch/authority.json) | 核对后续机会与未用限额。对同一组终稿改用固定输入或不同的否决依据，保留实际主成绩。 |
| [参数实验](batch/inputs.json) 与 [边界复验](batch/boundary.json) | 对比真实调用、预设控制和单独编写的新题，单列事后补齐字段的诊断。 |
| [交互查看](RESULTS.html) | 比较展示数据与已核对的摘要。页面只嵌入结果字段，脚本不向外请求资料。 |

## 可选的第二解释器

```powershell
python -X utf8 -B -u -m fieldtrial.replay --v8
python -X utf8 -B -m fieldtrial.verify_view
```

这两条需要 Python 的 Playwright 和本机 Chrome。额外核验在断网的临时浏览器上下文中进行。第一条对比 QuickJS 与 V8 在任务、校准和追加检查上的通过判定，核对[首次比较的覆盖数](batch/engines.json)。逐题数量包括评分器为已提交任务复测的起点，同一个检查可以对应多个稿件。观测来源本身仍在 QuickJS 运行。两个解释器复用模块加载器和断言，无法排除共同的加载器或出题错误。第二条操作分组、模型和轮次筛选，检查五种窗口宽度下的路径编号、费用和交互选择。

## 局部排查

```powershell
python -X utf8 -B -S -m fieldtrial.recovery verify
python -X utf8 -B -S -m fieldtrial.analysis
python -X utf8 -B -S -m fieldtrial.budget
python -X utf8 -B -S -m fieldtrial.authority_check
python -X utf8 -B -S -m fieldtrial.input_replay
python -X utf8 -B -S -m fieldtrial.boundary
python -X utf8 -B -S -m fieldtrial.review
python -X utf8 -B -S -m fieldtrial.view
python -X utf8 -B -S -m unittest discover -s fieldtrial -t .
node --test fieldtrial/desktop.test.cjs
```

局部子命令只核对各自的输入。完整复算以第一条整批命令为准。评分器的模拟测试会在自身目录短暂创建临时文件，和登记目录检查顺序执行。更多题库与故障对照见[实验说明](README.md)。

## 复核的边界

超时的原始证据含本地计时，不含服务端身份或用量。中断前 174 笔本地费用位置的合并摘要在快照内，后续按分组表与归档核对。原始本地配置、连接指纹、个人目录和服务端账户明细不进仓库。未保存模型内部推理。无法从归档验证完全漏记的外部请求、还原未知用量或计算实际货币费用。
