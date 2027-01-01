# 在本地反驳这套设计

[先看结论](RESULTS.md) · [交互结构图](architecture.html) · [操作和角色](README.md)

以下命令从 `standalone-agent` 运行。验证时使用 Python 3.11.7、Node 24.19.0 和 [engineering/package-lock.json](../engineering/package-lock.json) 固定的 quickjs-emscripten 0.31.0。首次安装 JS 依赖可执行 `npm ci --prefix engineering`。安装后所有实验均可离线运行，无需读取桌面配置。实验输出写到终端，临时副本回收，以下命令不会覆盖历史记录。

## 快速试验

```powershell
python -X utf8 -B -S -m minimal
python -X utf8 -B -S -m minimal.exercise
python -X utf8 -B -S -m minimal.view
python -X utf8 -B -S -m unittest minimal.test_design
```

- 第一行比较单次提交、不同查证输入、两种或三种解释、只读信息在跨回合可见或被遮蔽的情形。脚本在同一候选集合内选问。隐藏判据在受控提交之后运行。
- 第二行应输出 01 至 20 全部 OK。[独立情境格式](challenge/README.md)是出题时保留的说明。[适配器](exercise.py)只对这些结构化任务有效。第三行核对 HTML 内嵌的操作和结果。图可直接在浏览器打开，说明文字来自出题人。
- 第四行覆盖同一副本与跨副本授权、试跑和提交、回执身份、冲突、预算、重复查证、反例对照、误标模型、旧验收和故障。有限状态枚举只检验允许提交的集合，判断顺序另由情境和单元测试约束。

## 先分开复现实测、回放和推演

```powershell
python -X utf8 -B -S -m minimal.atomic
python -X utf8 -B -S -m minimal.paired
python -X utf8 -B -S -m minimal.history
python -X utf8 -B -S -m minimal.labels
python -X utf8 -B -S -m minimal.replay
python -X utf8 -B -S minimal/environment/check.py
python -X utf8 -B -S minimal/environment/audit.py
python -X utf8 -B -S minimal/bounds/bounds.py
python -X utf8 -B -S -m crossover.audit
```

| 模块 | 对照文件 | 应该核到什么 |
| --- | --- | --- |
| atomic | [中断和竞争](atomic.json) | 20 次子进程强制退出，20 组竞争，数据库中观察不到半份更新 |
| paired | [复用对照](paired.json) | 64 种状态的判断一致。三种选择分别新增 64、63、61 次 JS 检查 |
| history | [上游修复和现场稿](history.json) | 重做 21 份绿灯稿件的试验和四种本地放行。逐项比对历史响应，另核 3 个缺稿编号 |
| labels | [追加实验](labels.json) | 5 份现场初稿的实验换上游版本重跑。另 146 份仅重算已存记录 |
| replay | [路径结果](replayed.json) | 两版各回放 132 条，复用同一批 177 个回答。每版都留下 15 条没有后续回答的路径 |
| environment/check | [手写样例](environment/results.json) | 固定的小项目分别在原生 Node 与受隔离的两种加载逻辑上运行。只让 Node 直接运行手写样例 |
| environment/audit | [逐次核对](environment/AUDIT.md) | 对 106 份封存文件的 5,067 项逐一跟踪，214 项差异来自省略后缀 |
| bounds | [条件推演](bounds/REPORT.md) | 假设只补救准备失败，在原评分和兼容复验分别计算上限，按题和模型检查 |
| crossover.audit | [前轮复核说明](../crossover/REPLAY.md) | 原档案摘要、模型回报、消耗、评分与历史复验相符 |

历史候选只能由原来的隔离执行器运行。不要抽出候选直接交给宿主 Node。若复核报错，先检查原记录、依赖版本、运行器状态和输入范围。缺回执或换分支后不得拿另一条记录补齐。

## 回归测试

```powershell
node --test cognix/connection.test.cjs crossover/desktop.test.cjs
python -X utf8 -B -S -m unittest discover
```

Node 两组用模拟连接。若只跑相关 Python 模块，可执行下面这行。

```powershell
python -X utf8 -B -S -m unittest minimal.test_design crossover.test_protocol crossover.test_supplement crossover.judge.test_judge crossover.judge.test_portability crossover.analysis.test_summarize tests.test_model_agent tests.test_conditional
```

完整复核依赖同一仓库内的 [lineage](../checks/lineage/)、[responsibility](../checks/responsibility/)、[crossover](../crossover/) 和 [engineering](../engineering/)。不提供通过这些命令续跑在线批次的选项。
