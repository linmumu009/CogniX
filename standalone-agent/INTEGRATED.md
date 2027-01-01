# 在副本里完成一个工程委托

[独立程序](integrated_agent) · [自带示例](integrated_agent/example/job.json) · [第十阶段试验设计](checks/tenth/PROTOCOL.md) · [结果与精简依据](INTEGRATED-RESULTS.md) · [交互查看器](INTEGRATED.html) · [离线核验](INTEGRATED-REPLAY.md)

这个独立 Agent 处理一组明确授权的 JS 文件。读文件、处理回执、执行检查和接受交付都有本地规则。遇到需要解释或修改的地方才请求模型提案。它只能决定该副本的状态，没有产品仓库写入或发布权限。

## 离线跑一次

在 `standalone-agent` 下，用 Python 3.11 和 Node 24。已准备 CogniX 开发环境时可直接用仓库中的 TypeScript 5.9.3，QuickJS 使用 `engineering` 自己的锁文件。单独复制后，可执行 `npm ci --ignore-scripts --prefix engineering` 并在 `integrated_agent` 目录安装 `typescript@5.9.3`。安装依赖可能需要网络，运行离线示例无需网络。

```powershell
python -X utf8 -B -S -m integrated_agent integrated_agent/example/job.json --script integrated_agent/example/plans.json --out runs/example-local
```

每次选择未使用的输出目录。`src-copy` 是真实工作副本，`intent-*.json` 记录期望写入，`writes.json` 记录哪些文件收到确认，`stage-*.json` 记录提案、执行和验证。成功出口只表示通过公开委托和本轮确认的其他要求。原文件不被改写。

## 换成自己的任务

复制示例目录，在 `files` 逐项列出相对路径，仅允许同目录或子目录内的普通 JS 文件。按路径排序后编号从 1 开始。`requests` 按序给出完整的当前委托，后一个请求继承上一个实际副本，需明确保留或撤销哪些约束。最多 8 个请求、500 个文件、每个文件 42,000 字节。支持可静态追踪的相对导入，不安装被测项目的依赖。

| 项目 | 作者需要提供的材料 |
| --- | --- |
| `text` | 模型看到的当前行为要求 |
| `examples` | 至少一个目标输入、输出 |
| `legacy` | 至少两个既有兼容调用，`examples` 与 `legacy` 合计不超过 24 项 |
| `surface.api` | 在隔离环境执行的 JS 函数体，通过 `load('目录/模块.js')` 和 `x` 调用 API，返回 JSON 可表示的观察值 |
| `surface.spec` | 有限输入域。建议使用示例中的对象和枚举 |
| `surface.stable` | 允许与初始行为比较的范围。各行取并集，一行内各字段条件同时成立 |
| `surface.promises` | 所有支持输入都必须满足的命名输出属性及其值。无此承诺则填空对象 |

`$undefined`、`$NaN`、`$Infinity`、`$-Infinity` 在观察值中保留给特殊值。清单、适配函数、期望值和范围声明由调用者负责。先验证基线，再检查生成的差异。单纯发现某个输出变了并不能推导出它违反了委托。

## 用桌面端保存的配置

仅在能读取本机桌面连接的开发环境运行下面的命令。它通过已有桥读取经核对的 `aliyun / qwen4-max` Responses 配置。`--cognix` 会把任务、选取的源码、提案和工具回执发送给模型服务，可能产生费用。仅对允许发送的文件使用。模型不接触连接凭据。带入模型之前的本地筛查无法替代人工确认源码能否外发。

```powershell
python -X utf8 -B -S -m integrated_agent integrated_agent/example/job.json --cognix --max-calls 4 --out runs/example-live
```

离线脚本按委托分组，每组是按顺序给出的工具提案，跳过本地已自行决定的动作。用脚本可以检查控制器，无需真实调用。查看第十阶段历史记录时无需启用桌面连接。

## 一项委托怎样走完

一次决定需要四份信息。当前委托说明哪些行为必须成立。工作副本给出眼下的代码版本。写入意图记录已授权但尚未确认的动作。回执告诉控制器哪些事实已经成立，预算还允许做多少次操作。模型能提出修改，不能更改这四类记录或给自己打分。

1. [定位](integrated_agent/navigation.py)只读委托和现有代码。文件名、符号、词频与静态引用用于挑选第一屏。已提供相同窗口时跳过这一步。模型可进一步搜索或请求指定片段。
2. [控制器](integrated_agent/controller.py)按当前状态行动。结果未知的写入优先处理。换委托先验证现有副本。其余需要判断的操作交给模型提议。模型请求保留当前工具历史，版本变化后可剔除过时读码窗口。
3. [工作区](integrated_agent/work.py)检查路径编号、行号和操作顺序。[写入器](integrated_agent/storage.py)先记录意图再启动子进程。若写进程退出，根据落盘内容区分全写、部分写和未写，只补缺项。检测到外部新内容时中止。这个机制只覆盖控制进程仍持有意图的情况，独立命令没有整机重启后的自动续跑入口。
4. [验证器](integrated_agent/review.py)把证据绑定到委托、基线和当前版本。必须先通过全部公开样本。额外检查可因明确的兼容条款或输出承诺而阻止交付。对照不成功、无法复现或缺少授权的行为变化都不能单独构成已证实的违约。
5. 验证失败后，控制器可回读改动，交给模型继续修复，再跑原有验收和已确认的反例。预算耗尽就停止。新请求必须完整描述当前仍有效的义务，旧请求通过的结论不会被沿用。

### 前九阶段各留下了什么

| 阶段 | 独立程序怎样使用这项成果 | 本次的边界 |
| --- | --- | --- |
| 一 · 已知事实与决策 | [规划器入口](engineering/agent.py)在可能的写入状态里找剩余步数足够的处理办法 | 限于写入状态，开放式修复仍由模型提议 |
| 二 · 真实副本 | 将逐项确认、版本约束及拒绝冲突扩展到[多文件写入](integrated_agent/storage.py) | 普通用户目录里的受控副本 |
| 三 · 提案与反证 | [工具协议](integrated_agent/tool.py)限定模型能做的动作，失败证据返回下一轮 | 不要求模型先输出文字解释 |
| 四 · 何时调用模型 | [决策次序](integrated_agent/controller.py)优先处理已知、可直接核验的事务 | 先按明示规则分流，未学习通用调用阈值 |
| 五 · 发现认知不足 | 从已有调用中寻找未被单独检验的条件，提出可执行的反例，淘汰失效证据 | 没有把早期专用表示语言、离线学习器或自我评审常驻模型放入每次循环 |
| 六 · 工程执行 | [统一桥接](engineering/bridge.py)、共享工具和原生 CLI 适配器 | 客户端对照属于外层试验，命令行本身不依赖三款 CLI |
| 七 · 主动补查 | [隔离执行](integrated_agent/runtime.py)对同一输入比较基线与当前副本 | 操作规模受约束 |
| 八 · 裁决权限 | [范围判定](scope_agent/decision.py)结合明确授权、对照和复现决定是否可阻止 | 授权与 API 适配器由任务作者给出 |
| 九 · 检查隐含前提 | [条件搜索](premise_agent/search.py)与[两项变化组合](integrated_agent/review.py)共用六个额外输入的预算 | 无法证明范围外的正确性 |

独立命令使用封存的完整策略。另有仅供离线复核的[精简重放](checks/tenth_review/reduced.py)，检查去掉强制附加检查、旧窗口清理和通用恢复规划后，历史提案能否原样复用。对照使用同一个 `Session` 并修改 `Policy`，每条路径各自在新副本里跑。评测代码只在外层持有上游测试、历史修复和保留答案。脱机回放方法见[核验说明](INTEGRATED-REPLAY.md)。
