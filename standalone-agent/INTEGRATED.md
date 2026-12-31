# 在副本里完成一个工程委托

[独立程序](integrated_agent) · [第十阶段试验设计](checks/tenth/PROTOCOL.md) · [自带示例](integrated_agent/example/job.json)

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
