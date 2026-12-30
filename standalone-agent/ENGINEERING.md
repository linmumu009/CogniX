# 第六阶段 · 查看一次工程任务怎样完成

四组使用同一份桌面模型部署。独立 Agent 能决定哪些工作由程序直接完成。Codex、DeepSeek Harness 和 ZCode 在各自原生客户端内选步。另有一组纯模型对照，使用独立 Agent 的同一入口，关闭其本地选步。所有写入只发生在各自的临时副本中。

[比较结果与失败原因](ENGINEERING-VERIFICATION.md) · [交互查看器](ENGINEERING.html) · [主试验约定](checks/engineering/PROTOCOL.md) · [封存清单](checks/engineering/seal.json) · [代表性调用者复查](checks/engineering_review/README.md)

## 在本地查看

[ENGINEERING.html](ENGINEERING.html) 不依赖网络或服务。用浏览器打开，先比较“目录无中断”和“首屏无中断”下的请求分布。再看交接回滚、协议提示的两条恢复路径。切到“四方共同合格”可在交付结果一致时比较开销。选择不同的执行方，可展开每步明细和相对本节点开始前的代码差异。两次交付的任务可切换节点。第二次的文件保留第一版的实际改动。

“下一个未合格案例”按预先固定的运行顺序切换。模型输出截断时可能连写入都没发生。若公开通过且隐藏失败，打开失败节点看具体测试名，再对照原始[题面和检查](checks/engineering/cases.py)与[组合检查](checks/engineering/properties.py)。如发现原仓库用例不再通过，可用“下一处兼容风险”单独定位。星号表示有请求未报用量，不能把这些请求计为免费。

“下一次修正”定位到公开检查失败后又通过的节点。展开逐步记录可以分别看第一次写入与后续修订，最后的代码差异另列。用 `ENGINEERING.html#b22-docs-zcode` 这样的地址可以直接定位一次运行。“原始需求”保留了交付时的英文描述。

## 从已发布的记录重新验证

在 `standalone-agent` 中运行。使用 Python 3.11、Node 24 及 npm。依赖在 `engineering` 内单独锁定。仅安装依赖时需要访问软件包源，已有依赖时跳过。默认复查不会启动桌面程序、参测 CLI 或远程模型。

```powershell
npm ci --prefix engineering --ignore-scripts --no-audit --no-fund
python -X utf8 -B -S -m checks.engineering check
python -X utf8 -B -S -m checks.engineering
python -X utf8 -B -S -m checks.engineering_review.review
python -X utf8 -B -S -m checks.engineering_diagnosis
python -X utf8 -B -S -m checks.engineering_edges
python -X utf8 -B -S -m checks.engineering_transport
python -X utf8 -B -S -m checks.engineering_race
python -X utf8 -B -S -m checks.engineering_page
```

- `check` 比对题目、材料、运行代码、版本和排程摘要。还原源文件与校验协议时统一换行符。无需 Git 和桌面配置。
- `checks.engineering` 从起始 Git 快照重放真实修改，复现中断，重跑 QuickJS 公开及隐藏测试，核对提案输入、账目和得分。加 `--workers 1` 可串行核对。
- `checks.engineering_review.review` 用另一种行替换方式重建文件。在已提交的代码上复查原仓库用例及断言片段。对满足条件的唯一首版补丁重放三种写入过程。
- `checks.engineering_diagnosis` 复算同输入比较、请求分类、耗时拆分和逐次 CSV。`checks.engineering_edges` 核对三项任务的调用边界。`checks.engineering_page` 校验结果页是否来自相同档案。
- `checks.engineering_transport` 在新副本里让独立控制器接手各组的历史任务。每次要咨询模型时，只有原记录中存在相同业务输入才重放当时的回答。缺少匹配就停止该条回放，其余步骤不作推测。
- `checks.engineering_race` 在副本上重做揭晓后的单语句移动实验。只移动可单独识别且紧邻这段交付路径的清理语句。原始补丁、成绩和断言保持不变。

### 有原始 Git 历史时

以下两条命令额外核对所有任务和复查片段的来源。资料从指定 Git 对象读取，不使用正在编辑的产品代码。

```powershell
python -X utf8 -B -S -m checks.engineering.origins
python -X utf8 -B -S -m checks.engineering_review.source
```

### 有本地 Chrome 和 Python Playwright 时

```powershell
python -X utf8 -B -m checks.engineering_v8
python -X utf8 -B -m checks.engineering_edges --v8
python -X utf8 -B -m checks.engineering_race --v8
python -X utf8 -B -m checks.engineering_page.browser
```

第一条在无个人配置的离线 Chrome 中为每项检查创建独立的工作线程，保留浏览器进程沙箱。它使用相同的模块装载器和测试文字，改变的是 JavaScript 执行引擎、任务队列和资源上限。对照每个已到达节点的最终副本和已提交节点的附加结果。浏览器版本另列，差异不覆盖首次评分。这里没有运行整套 Electron 应用。第二、三条同法核对额外的调用边界和清理语句移动的影响。第四条检查 9 个统计范围、全部逐步记录、失败导航与手机和桌面布局。

## 怎么读这些数字

`checks/engineering/receipts.jsonl` 每行对应一次工作副本。`trial.key` 如 `b02-step-codex`，代表第 2 组的交接回滚任务及执行方。`stages` 是已实际启动的节点。每个节点包含 `calls`、`events`、`decisions` 和 `client`。

| 字段 | 含义 |
| --- | --- |
| `debit.work` | 规范化业务输入的摘要，包含题面、此前动作及对应回执。系统指令另记在 `context` |
| `debit.request` | 连同系统指令和工具定义的完整请求摘要。相同输入仍独立采样 |
| `calls[].at` | 请求发出时本节点已经完成的工具命令数。命令能在该位置找到请求才属于模型动作 |
| `events[].plan` | 工作台实际收到的命令。行号引用当前文件，所有编辑在同一版内定位 |
| `before`、`after` | 对文件名及原文计算的版本摘要。执行器可校验，未决时不向决策者透露落盘状态 |
| `elapsed_us`、`request_us`、`tool_us` | 节点总用时、含桌面连接的请求等待、工作台读写及验收时间，单位均为微秒 |
| `ms` | 服务请求等待毫秒数，包含网络。它已包括在请求等待中，不能再加到总时间上 |

`checks/engineering/summary.json` 中的 `primary` 是主比较。`directory` 和 `preloaded` 划分两种开场。`repeat` 是复测。`paired` 中的 `wins` 和 `losses` 均以独立 Agent 为参照。`joint` 只合计双方都合格的配对。未进入第二节点的试次仍留在整题分母内。

`checks/engineering_review/attempts.csv` 一行一份副本。`public` 要求所有节点公开通过，`verified` 再要求已提交的各版通过隐藏验收，`pass` 再加正常客户端闭环。`first` 单看每节点的首次补丁是否符合要求。`unseen_failures` 和 `compatibility` 给出节点序号与检查名。兼容性标记不改写主试验的通过位。`matched_commands` 和 `matched_tokens` 是观察到的本地同指令机会，仍计入原组开销。

## 哪些分析是在开跑后增加的

1. **兼容性与固定补丁复查。** 在看过初期公开回执后、运行任何正式隐藏验收之前，单独[提交复查规则](https://github.com/linmumu009/CogniX/commit/0ee9b4d11a963f123c0f928c650ce06145b770c4)。初始模块和参考修复都要校准。预期被替代的历史行为单列。
2. **同输入比较。** 在相同区组、相同节点、完全相同业务输入中与纯模型组一对一匹配。直接测量的差值只适用于匹配请求。另做估算时，只有单个系统摘要且至少两对输入的差值恒定，才将该差值用于其余请求。
3. **开销拆分。** 先拿出与本地命令完全相同的请求的全部 token。对剩余请求，按上面的条件估算系统指令、其余输入和模型输出。这四部分互不重复。存在未报用量时不做该拆分。没有假定剩余模型还能生成原补丁，也没有按 token 推算费用。
4. **局部敏感性。** 每次撤去一道题的两个起点，再比较交付、请求和用量。额外检查当前选步策略在 9 种状态、2 种已读标记和 9 档非零剩余步数下与直接条件是否相同。该枚举只覆盖本试验的状态定义。
5. **长文件续读。** 在观察到真实的分页请求后，用公开的首个缺口标记构造续读命令。只统计起始时就连续完全相等的动作，第一处不同立即停止计数。记录没有继续读取就直接提交补丁的反例。此诊断不改变工作台。
6. **执行引擎复核。** 第二引擎查找语言语义和夹具实现带来的差异，不替主试验扩充通过分母。
7. **重复采样。** 取第一节点中首次能看到文件内容的请求。把各组和自己的同起点复测配对，另将独立组和纯模型组配对。只在完整请求摘要相同时比较命令、输出差值、耗时和验收翻转。按采样前的条件配对，包含被截断和无有效指令的回答。如某次先选了不同的读取参数，即使实际看到了相同文字，也可能失去配对。
8. **调用边界。** 在看到某个队列补丁还改了交付方法后，增加下面三个[探索性反例](checks/engineering_edges.py)。对每个相关节点的所有实际公开提交使用相同检查。包括未完成整题时已经提交的第一版。未启动或无提交保留空记录，不能计为通过。所有额外检查只在正式评分完成后对参测补丁运行。

| 任务 | 如何隔离问题 | 限制 |
| --- | --- | --- |
| 队尾迁移 | 在真实交付事件中只交付队首，分别看旧回复的残留内容、条目引用和数组引用。若交付函数被修改且函数边界唯一可辨，只换回旧函数，重验正式要求、旧用例与三种差异 | 引用变化未必能被桌面用户看到。只有确认内容变化才可称为内容丢失 |
| 轮次校验 | 保持校验器相同，分别传重复顺序和错误的回答或结果。先查是否仍会拒绝，再查两种业务错误的措辞 | 旧测试的具体覆盖范围见兼容性复查。额外延伸到相邻输入的检查不进入正式评分 |
| 窗口合并 | 无并发时分别使用原版和修改版的发送端与接收端，交叉四种组合。配色及偏好为观察项，模型设置和消息为对照项 | 新旧端共存是额外假设。原题只要求同版本中跨窗口并发修改正确。没有证据表明产品会混用版本 |

## 用原生客户端复查传输

`python -X utf8 -B -S -m checks.engineering_transport --native` 还要求同一批 CLI 可执行文件，启动前核对二进制摘要。它在临时目录用原生客户端重放本组原有回答，核对重建的系统指令、完整请求摘要、MCP 往返、公开检查、写入、中断和退出状态。若系统指令随时间变化，单列变化次数。无需调用远端模型。换了 CLI 构建时，可跳过这项复查。

这是在看过部分公开回执后增加的核验。与逐步统计“指令相同”不同，只有整份副本从头到尾动作、业务输入、各步回执、文件和交付状态都相同时，才计入可整段替代的样本。本地选步从未读取原回答来决定接下来做什么。重放保留了当初系统指令下采到的回答，包括失败。这组反事实只验证能复用哪些步骤，不能预测重新采样的质量或精确省下的秒数。

## 重新采样与离线复核的区别

[首次登记点](https://github.com/linmumu009/CogniX/commit/eb84f0cebd944b840bc279809b14dfb6d4611617)在真实计分请求之前。已发布的记录能在其他机器上重做文件变更与验收，不能还原远端的随机性、原始私有配置或每次网络等待。保存的服务用量没有现金账单或缓存折扣。

本轮沿用[第四阶段的原生入口准备方式](checks/field/REPLAY.md)，具体可执行文件和连接摘要由本轮清单绑定。准备同版程序后，`python -X utf8 -B -S -m checks.engineering.preflight --native` 可以用已知补丁测试原生调用通道，不会请求大模型。线上入口必须显式选择 `--cognix` 和调用上限。已封存目录不可拿来覆盖重跑。新的正式抽样应单独建批，重新登记连接和任务。
