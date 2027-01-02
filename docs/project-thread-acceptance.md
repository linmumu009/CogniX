# 桌面协作与更新源验收

使用隔离档案、项目和本机模拟模型。真实 CLI 测试检查启动、实际收到的请求、会话关联、回传及请求次数，不评价云端模型的回答质量。各次测试都有独立的用例集合，不把用例数、配对数和模型请求数相加。

## 复测原先发现的三个问题

1. **分工**。输入「用 Codex 和 Claude Code 新建两个线程，分别让前者写提纲、后者核对数据」。检查每个任务框、修改计划、取消和只批准一条。再批准两条，核对实际送出的正文分别为「写提纲」「核对数据」。两个工作副本可以写同名文件，不能覆盖原件。
2. **从发送到停止与恢复**。分别测试空白项目首次提问和有草稿的对话。注入一条失败，汇总时仍需显示成功 1、失败 1。只重试失败项时检查成功方没有再次收到请求。另一轮让一个目标等待批准，另一个继续运行。从输入框点停止仅结束等待，两个目标仍在。取消整组确认不改变状态，确认后等到两条停止回执再显示已停止 2。
3. **文件交付**。两条线程同时监看一个目录，A 报告写入、B 链接同一份报告。检查聊天卡、右栏摘要、输出列表、主线程汇总和交接文件。B 能打开引用，成果数为零。A 确认保留 42 万的交付副本，原件改成 38 万后切换两个版本。重启并在原位置放入同名替代文件，检查旧副本仍可另存，清理副本不影响替代文件。另测撤销预检与确认之间发生编辑，整批文件必须保持原样。

## 0.58.0 源码复验

分工、停止、只重试失败项和文件交付按上面三个场景复现。保留交付版本需明确选择「交付并保留副本」。撤销只处理预检通过的整批文件，后续编辑或不明来源的改动会拦截恢复。计划审阅与 CLI 工具授权分别生效。

Windows x64、Apple 芯片 Mac 和 Intel Mac 各验证了下面的 136 组真实 CLI 配对与 28 批分工、同名模型和恢复场景。[两种 Mac 的复验日志](https://github.com/linmumu009/CogniX/actions/runs/53240281009)记录了实际 CLI 构建、配对与桌面交互。首轮 Intel Mac 检查发现目录变更通知漏报，补充无通知、跨轮、同名替换测试后重新通过。Windows 复现多个 Git 工作树并发移除时登记文件丢失的问题。将同一仓库的登记和清理改为排队后，16 轮四线程取消测试全部通过。临时副本中后来添加或修改的文件会保留。

在 0.57.0 仍为最新正式版时，GitHub 匿名版本接口实际返回 HTTP 403 且配额为零。此时用开发版的更新逻辑从官方发行页获取版本，对照已核验的 GitHub 元数据，四种客户端的完整更新包和差量文件名、长度、摘要均匹配。Windows 安装版、便携 ZIP、两种 Mac DMG 的官网与 GitHub 续传抽样再次一致。

## 先看用户能否完成任务

| 情形 | 如何验收 |
| --- | --- |
| 指定三款不同 CLI，并排除 Antigravity | 从项目对话输入「新建3个线程，每个的cli都不一样，分别询问你是谁，不要antigravity」。确认前零请求。Codex、Qwen Code、Claude Code 各收到一次「你是谁」，已安装的 Antigravity 收到零次。仅 Codex 额外汇总一次。三个新线程都能从左栏打开。 |
| 给两个智能体分工 | 让 Codex 写提纲、Claude Code 核数。检查两处网关收到的正文，确认任务没有互换或串入。取消不发请求。两条任务使用不同供应商的同名模型时也能分别送到原连接。 |
| 一条在执行，另一条待批准 | 停止等待后两条目标保持原状态。停止本次全部要确认并等待两条回执。准备副本时取消应保留草稿、清理临时目录，不发请求。 |
| 一条成功，一条失败 | 在本机给指定目标注入 HTTP 400。更换连接凭据后，原目标必须重新选择连接。确认后仅重跑失败项，保留原成功答复和后续追问。只重做汇总时，仅发起者增加一次请求。 |
| 同名文件和合稿 | 两个工作副本同时写同名文件，原件不变。Git 工作树从选定提交检出，不带入本地未提交修改。合稿按序号分开输入，不覆盖原件。两个窗口编辑同一副本时，两份草稿均可找回。 |
| 只读协作 | 让两条 DeepSeek Harness 目标线程、首次汇总及关联追问各尝试在临时项目写入一份文件。四次都必须收到原生只读拒绝，并核对文件没有生成。工具不存在或参数出错不能算通过。 |
| 判断文件来源 | A 写入、B 引用，不能据此把 B 标成写入方。保留交付副本后，原件从 42 万改为 38 万，重启仍可分别查看，清除副本不能删除原件。 |
| 两处更新源 | 使用临时签名密钥测试双源一致、仅一源可达、冲突、过期、回退、取消和续传。覆盖 Windows 安装版、便携版以及两种 Mac 架构。检查正式服务器时仅读取公开数据。 |

[操作说明](project-thread-batches.md) · [工作目录的限制](project-thread-workspaces.md) · [交付版本的容量与保护](artifact-delivery.md) · [更新源的启用条件](client-update-sources.md)

## 版本与覆盖范围

| 智能体 | 稳定版样本 | 预览版样本 |
| --- | --- | --- |
| Codex | 0.180.0 | 0.181.0-alpha.34 |
| Claude Code | 2.1.352 | 2.1.358 |
| Qwen Code | 0.36.0 | 1.0.0-preview.2 |
| Gemini CLI | 0.74.1 | 0.75.0-preview.1 |
| DeepSeek Harness | 仅模拟 | 0.3.0-rc.2 |
| ZCode | 0.18.0（桌面包 4.0.0） | 仅模拟 |
| Step Code | 0.3.1 | 仅模拟 |
| Antigravity | 1.6.7 | 仅模拟 |

- 两种渠道分别用 8 × 8 组真实桌面 IPC 和模拟执行事件检查界面、派发和回传。仅模拟的四个位置在本次受管源中没有独立可测构建。三路排除测试中始终安装 Antigravity 1.6.7 作为排除项。
- 12 个已取得的构建按「原对话 → 目标」计数。允许同款同版，不能同时启用同款的两个版本。四款各有两个版本，因此每个平台有 12 × 12 − 4 × 2 = 136 组。每组要求首问和汇总各一次请求，其他连接没有请求。
- 每个平台另测 12 批分别分工（29 条目标任务）、12 组同一 CLI 下两个供应商使用相同模型 ID，以及 4 组失败恢复。指定失败的目标分别是 Codex、Claude Code、Qwen Code 和 DeepSeek Harness。检查了 12 种构建都能担任发起者。
- 工作副本和工作树用于分开常规写入，不能当作系统沙箱。只读选项仅对经过核验的原生只读能力开放。两批含 Step Code 0.3.1 的任务无法核验并行所需的权限模式，检查确认按钮不可用后，另外选择并确认逐个执行。具体规则见[工作目录](project-thread-workspaces.md)。

## 复验步骤

按[开发与验证](development.md#开发与验证)准备 Electron、原生桥、共享类型和 Playwright。在源码目录按顺序运行，使用临时项目和测试连接。

~~~sh
npm test
node scripts/verify-project-thread-ui.cjs
node scripts/verify-project-threads.cjs --all-pairs
node scripts/verify-project-threads.cjs --batch-controls
node scripts/verify-project-threads.cjs --rewind
node scripts/verify-artifact-delivery.cjs
node scripts/verify-turn-files.cjs
node scripts/verify-client-updates.cjs --delta --signed
~~~

在 Windows 上，把下列两个示意目录换成包含上述 12 个受管构建的实际库目录。每个目录下按智能体名称存放各自的 `distribution.json` 和可执行文件。可以传入多于两个库。缺少指定样本会使测试失败。

~~~powershell
$libraries = @('C:\QA\stable\harnesses', 'C:\QA\preview\harnesses')
node scripts/verify-managed-thread-batch.cjs --channels @libraries
node scripts/verify-project-thread-pairs.cjs --channels @libraries
node scripts/verify-managed-thread-assignments.cjs @libraries
node scripts/verify-project-thread-desktop.cjs @libraries
node scripts/verify-cli-file-evidence.cjs @libraries
~~~

桌面测试按检测到的构建分别运行。DeepSeek Harness 0.3.0-rc.2 及兼容性样本 0.2.3-alpha.3 会额外检查只读拒绝。旧版样本不计入 136 组配对。Mac 可用 `focus=deepseek` 单独复验这两版。文件测试按原生能力核对写入、拒绝或仅可审阅，ZCode 0.18.0 另用 `verify-zcode-guidance.cjs` 的 `--rewind` 检查原生预检。

Mac 可通过 [Project threads on macOS](../.github/workflows/project-threads.yml) 的 `focus=all` 和 `real_pairs=true` 在 Apple 芯片和 Intel 上分别运行。[最初一轮 Mac 日志](https://github.com/linmumu009/CogniX/actions/runs/53145810488)分为桌面回归和真实配对。重新下载官方构建需要网络，模型端点只用本机回环地址。

在 0.57.0 为最新正式版时运行 `node scripts/verify-update-sources.cjs 0.56.0 0.57.0 --ranges`。模拟 GitHub REST 限流，核对四种客户端各自的完整文件及差量元数据，再从两处读取两种 Windows 文件和两种 Mac DMG 的末尾 1 KiB。两处均返回 HTTP 206，文件长度、内容区间及抽样字节一致。Mac 自动更新首选 ZIP，此处的线上区间比对仅覆盖官网已有的 DMG。抽样不能替代完整文件校验。

验收不创建安装包，不使用正式签名私钥，不改变官网或 GitHub 发布状态。Windows 未提供编译器时跳过五项 Inno Setup 检查。此次显式提供编译器运行了这五项，POSIX 符号链接检查在两种 Mac 上运行。安装、重启和实际生产签名通道应在发布阶段单独验证。
