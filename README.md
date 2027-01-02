# CogniX

简体中文 | [English](README.en.md) | [下载最新版](https://github.com/linmumu009/CogniX/releases/latest)

CogniX 是一个支持 Windows 和 macOS 的桌面对话工作台。每个对话都能选择自己的 CLI 智能体、模型和工作目录，在同一个应用里处理代码、文档和研究任务。

**[下载 Windows x64 安装版 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-win-x64-setup.exe)** · [Windows 便携 ZIP 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-win-x64.zip) · [0.48.0 发行说明](https://github.com/linmumu009/CogniX/releases/tag/v0.48.0)

**macOS 预览版** · [Apple 芯片 DMG 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-macos-arm64.dmg) · [Intel 芯片 DMG 0.48.0](https://github.com/linmumu009/CogniX/releases/download/v0.48.0/CogniX-0.48.0-macos-x64.dmg)

**0.48.0 新功能**　在同一工作区切换智能体并继续对话时，可查看原来的完整消息、文件和运行记录。新 CLI 首次接收的历史仍限于最近四轮已完成的文字节选。[了解历史显示和发送范围](docs/user-guide.md#切换智能体后能看到什么)

任务运行时，可用发送键排入最多 20 条追问，在输入框上方编辑、排序或取回。Codex、Step Code、Claude Code、Qwen Code 0.x、ZCode、DeepSeek Harness 和 Antigravity 的适用版本还可点「引导」补充当前任务。Gemini CLI 使用普通排队。标为「未送入本轮」的文字可取回或改为追问。[八个智能体的版本和投递条件](docs/agent-queue-audit.md)

「桌面设置」支持预览、导入和导出主题，按浅色和深色模式自定义配色、字体及间距。界面、对话正文和代码的字号可分别调整。默认保留原字间距，行距为 1.5 倍。

开发版可在「桌面设置 → 外观与阅读 → 系统图标外观」中，让 Windows 任务栏、托盘或 Mac Dock 图标跟随客户端（默认）、跟随系统，或固定为浅色或深色。Mac 菜单栏标识自动适应背景。Windows 已固定的快捷方式可能保留原图标。

**输入历史与文件操作**　在输入框按 ↑ 逐条调出当前对话里发过的消息，按 ↓ 往回翻，按 Esc 恢复草稿。切换智能体时可一起选择目标连接与模型。支持按 CLI 能力选择批准方式、运行中调整本轮或预选下次发送的权限。点击核验过的文件可预览，右键可打开、定位、另存或复制路径。[使用说明和适用范围](docs/user-guide.md#运行中的批准与文件操作)

**从 0.47.0 或 0.46.0 升级**　启动后会自动检查更新。侧栏出现提示后可下载，完成后点击「重启以更新」。可在「桌面设置 → 客户端维护」检查更新、查看更新说明或开启自动下载。确认重启后，CogniX 会按安装方式和架构更新。**从 0.45.0 或更早版本升级，请先手动安装一次。** [更新说明](docs/user-guide.md#客户端更新)

**0.45.0 新功能**　可复制供应商，为每个模型指定可用协议。模型菜单按供应商分组，不兼容的模型置灰并说明原因。Claude Code 收到流式回复时逐段显示正文。

**会话与分支**　新分支在原回复下方用一条分隔线标明「继承自 · 来源对话名称」。五种智能体支持从指定回复分支、编辑回退和手动压缩。Codex、Claude Code 和 Step Code 的已验证版本还可在同一 API 连接内换模型续聊。「桌面设置 → 数据控制」可预览导入受管会话文字，清理和恢复未引用的记录。[查看八个智能体的版本和限制](docs/session-lifecycle.md)

在「桌面设置 → 快捷键与系统入口」可分别打开 Codex、Claude Code、ZCode 和 Qwen Code 的「下一步建议」。普通文字对话结束后，按 Tab 将灰色建议填入草稿，按 Esc 忽略。四个开关默认关闭，开启后即使未采纳也可能额外计费。Qwen Code 需要兼容的 0.x 版本和交互批准模式，1.0 Preview 暂不支持。[支持的版本与限制](docs/native-capabilities.md#下一步建议)

![CogniX 桌面版项目对话界面](docs/preview.png)

## 快速开始

1. 在 Windows 上运行安装包，从开始菜单打开 CogniX。使用便携版时，解压整个 ZIP，再打开其中的 `CogniX.exe`。在 macOS 上打开对应芯片的 DMG，将 CogniX 拖入「应用程序」后打开。
2. 点击「配置第一条模型连接」，选择智能体和已有连接，或添加自己的 API 供应商。Codex 支持连接 ChatGPT 账号，Qwen Code 支持连接 Qwen Plus／Pro 订阅。
3. 新建对话。处理项目文件时，先选择项目或工作目录，再从输入框选择 CLI、模型和批准方式。

从便携版换到安装版时，先退出正在运行的 CogniX。两种发行版在同一 Windows 账号下默认共用 `%APPDATA%\CogniX`，设置、聊天和资料库会直接接上。使用自定义档案目录时，继续用原来的 `--user-data-dir` 参数启动。卸载安装版会保留用户档案。

macOS 预览版使用临时签名，尚未完成 Apple 公证。首次打开时可能需要在「系统设置 → 隐私与安全性」中确认。[Apple 打开应用说明](https://support.apple.com/zh-cn/102445)

## 能做什么

- **组织对话与资料**。按项目管理聊天、文档和工作目录。可以搜索历史、从长对话左侧预览并跳转到某一轮，也可以从一条回复开新分支或旁聊。
- **在项目里执行任务**。按对话选择智能体和模型，使用文件预览、终端、Git 和代码审阅。需要额外权限时，可查看申请的操作和范围。
- **把资料带进对话**。从资料库、网页选文或其他聊天引用内容。完成后可回看来源、打开成果文件，或保存回答。
- **管理本机数据**。使用独立的临时聊天，或导出、备份和恢复已有资料。

## 支持的 CLI

Windows 和 macOS 均支持 8 个智能体。打开「桌面设置 → 智能体管理」，选择需要的 CLI，点击「下载并安装」。

**协议自动选择**　从聊天添加供应商或测试模型连接时，CogniX 会按智能体和 CLI 版本筛选协议，只有一种可用时自动选中。DeepSeek Harness 新增 Chat Completions、Responses 和 Gemini API，继续支持 Messages。[查看协议对照表](docs/user-guide.md#智能体与协议)

**同一供应商使用多个协议**。在「桌面设置 → 模型设置」打开已有供应商，点「＋ 添加协议」。Qwen Code 对话可以用 OpenAI Responses，Claude Code 对话可以用 Anthropic Messages。两者共用模型目录，切换对话时各自保留协议。详见[多协议配置、Claude Code 模型分配与 1M 上下文、网络检测和模型测试](docs/user-guide.md#同一供应商使用多个协议)。

**模型设置**　可先保存 API 供应商，再添加模型。点击模型旁的铅笔可限定可用协议。需要用不同域名或密钥时，点击「复制供应商」沿用地址和模型配置，重新填写密钥后保存副本。

聊天输入框的模型菜单按供应商分组显示已启用的模型。原供应商和副本各占一组。当前智能体无法使用的模型会置灰并提示原因，仍可搜索。

支持同时下载多个智能体。连接 Claude Code 主站失败时，CogniX 会尝试从 npm 下载 Anthropic 官方包。Codex 0.178.0 提供四种批准方式。DeepSeek Harness 0.3.0-rc.2 可选「请求批准」「只读」「仅工作区」和「完全访问权限」。切换读写范围时，当前聊天会用最近的文字接续。

从 0.41.0 起，在「桌面设置 → 智能体管理 → 智能体安装位置」点击「更改位置」，选择一个本机空文件夹。确认后，CogniX 会将已安装的 CLI 和回滚版本一起迁移。后续下载和更新也使用新目录，账号、设置和聊天记录保留在原处。可随时选择「恢复默认」迁回。[迁移和磁盘断开说明](docs/harness-bundles.md#更改安装位置)

**0.40.0 新增 DeepSeek Harness 和 Claude Code**，与 Codex、Gemini CLI、Qwen Code、Step Code、Antigravity 和 ZCode 一起按需提供。

- 开源组的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 使用独立的预览版运行包。在「模型设置」中添加或复用兼容的 API 连接并选择模型。Mac 需要 macOS 14 或更新版本。
- 闭源组的 [Claude Code](https://code.claude.com/docs/en/setup) 可选择稳定版或最新版。安装后可在独立 CLI 中登录，也可以添加 Anthropic Messages 连接。使用阿里云百炼按量付费时，请填对应地域的 [Messages 地址](https://help.aliyun.com/zh/model-studio/base-url)（路径为 `/apps/anthropic`），并[手动添加模型 ID](https://help.aliyun.com/zh/model-studio/anthropic-api-messages)。

两者的程序和会话由 CogniX 单独管理，支持项目对话、续聊和工具审批。

每个 CLI 都可以独立更新。在「智能体管理」中选择该 CLI 提供的发行渠道，点击「检查官方更新」后按版本号安装。未经 CogniX 兼容性验证的版本会提示风险，仍可自行安装。有上一版本时可以恢复。换包后可继续使用已下载的 CLI，原来只随旧包提供的 CLI 首次使用时需要下载一次。

CogniX 管理桌面交互、模型连接和运行记录，实际执行由对应的 CLI 完成。可用模型、账号和工具取决于所选 CLI 与连接。[CLI 分发、更新与回退](docs/harness-bundles.md)

Windows 和 macOS 均可在 Qwen Code 一行选择「预览版」安装 1.0 Preview。从 0.37.1 起，OpenAI Chat 和 OpenAI Responses 连接均可直接新建文本对话。独立安装的 1.0.0-preview.2 支持使用视觉模型发图。续聊 0.x 会话、使用千问订阅或发送 PDF 原件仍需兼容的 0.x 版本。

CogniX 会按 CLI 和版本分别保存批准方式。切回旧版本时会恢复原设置。智能体管理会列出当前版本支持的功能，具体选项还取决于连接和模型。

可在输入框上方[核对命令和回答问题](docs/user-guide.md#同时运行任务与处理审批)。选择「允许一次」仅批准当前请求。若智能体提供「允许类似命令」，可展开箭头查看范围。

从 CogniX 0.38.0 起，Qwen Code 1.0.0-preview.2 的本机文本对话默认在需要批准时显示操作卡片。可在输入框左下角切换[五种批准方式](docs/user-guide.md#qwen-code-操作批准)。选择「完全访问权限」前会提示风险。已有权限设置继续生效。

## 文档与开发

- [使用指南](docs/user-guide.md) · [桌面功能索引](docs/desktop-feature-map.md) · [账号接入说明](docs/account-integrations.md)
- [开发、打包与验收](docs/development.md) · [更新记录](CHANGELOG.md) · [报告问题](https://github.com/linmumu009/CogniX/issues)
- 架构调研 · [三个开源智能体的运行机制](reference/harness-study.md) · [跨智能体任务交接提案与实验](reference/harness-design.md)
- 理论研究 · [一个能持续纠错的智能体，最少需要什么](reference/cognition-foundations.md) · [含证明与反例的 PDF](output/pdf/cognition-foundations.pdf)
- 理论续篇 · [在知道什么重要以前，智能体怎样开始认识世界？](reference/cognition-origins.md) · [含证明与反驳的 PDF](output/pdf/cognition-origins.pdf)
- 理论第三篇 · [世界的一部分，何时有了自己的成败与错误？](reference/cognition-subject.md) · [含证明与反驳的 PDF](output/pdf/cognition-subject.pdf)
- 理论第四篇 · [一个智能体凭什么决定下一步？](reference/cognition-commitments.md) · [含数学推导与三方对照的 PDF](output/pdf/cognition-commitments.pdf) · [离线复算](reference/cognition-commitments-check.mjs)
- 架构设计 · [一个按承诺工作的智能体](reference/agent-architecture.md) · [决定规则](reference/agent-decision-spec.md) · [三方对照与第一版验收题](reference/agent-architecture-review.md) · [图解 PDF](output/pdf/agent-architecture.pdf)
- 独立智能体 · [离线推演与可选模型咨询](standalone-agent/README.md) · [第一阶段验证记录](standalone-agent/VERIFICATION.md) · `python standalone-agent --interactive` 仅需 Python 3.11 标准库。已准备桌面开发环境时，`python standalone-agent --cognix` 可用桌面端保存的 API 连接请求一次建议。
- 受控副本 · [真实读取、修订与恢复](standalone-agent/COPY.md) · [第二阶段验证记录](standalone-agent/COPY-VERIFICATION.md) · `python standalone-agent copy --help` 列出文档副本实验命令。独立运行，不改动桌面端或输入目录。
- 模型提案 · [让反证改变修法](standalone-agent/STUDY.md) · [第三阶段验证记录](standalone-agent/STUDY-VERIFICATION.md) · `python standalone-agent study --help` 列出新任务与离线回放命令。模型提出解释和实验，独立智能体决定是否采纳，沿用副本验收标准。
- 公平比较 · [第四阶段结论](standalone-agent/COMPARISON.md) · [逐题查看预测与实测](standalone-agent/COMPARISON.html) · [离线重建](standalone-agent/checks/field/REPLAY.md) · 对照专用算法、同模型的两种决策和三个原生 CLI。实验与桌面运行架构隔离。
- 主动提问 · [第五阶段离线实验](standalone-agent/INQUIRY.md) · [验证记录和失败边界](standalone-agent/INQUIRY-VERIFICATION.md) · 运行 `python -B -S standalone-agent inquire`，看智能体怎样从记录中找出缺口、挑选实验并预告两种回答会改变什么。仅需 Python 3.11 标准库。
- 概念形成与迁移 · [第五阶段 C 操作指南](standalone-agent/CONCEPTS.md) · [验证报告与失败案例](standalone-agent/CONCEPTS-VERIFICATION.md) · 在 `standalone-agent` 目录运行 `python -B -S -m concepts learn`，观察智能体怎样从不同长度的记录中提出规则、独立复核，再将经验用于新任务。交付仍须本次实测。
- 形成新表示与主动抽查 · [第五阶段 D 使用说明](standalone-agent/DISCOVERY.md) · [验证与失败记录](standalone-agent/DISCOVERY-VERIFICATION.md) · [离线演示](standalone-agent/DISCOVERY.html) · 在 `standalone-agent` 目录运行 `python -X utf8 -B -S -m checks.cache_files`，观察智能体在临时文件上重放模型提案，从错误中学习，并决定是否值得再查一次。
- 工程任务比较 · [第六阶段报告](standalone-agent/ENGINEERING-VERIFICATION.md) · [逐步查看 168 份副本](standalone-agent/ENGINEERING.html) · [实验约定](standalone-agent/checks/engineering/PROTOCOL.md) · [离线复核](standalone-agent/ENGINEERING.md) · 在同模型下与 Codex、DeepSeek Harness、ZCode 比较 12 项模块改动，追查首次读取、写入恢复节省的请求与通过验收仍遗漏的行为。
- 全绿后的独立复核 · [第七阶段报告](standalone-agent/RESPONSIBILITY-VERIFICATION.md) · [查看 146 个起点](standalone-agent/RESPONSIBILITY.html) · [离线重放](standalone-agent/RESPONSIBILITY.md) · 在相同补丁上比较已有验收、固定扩展和自主实验，分开看人工配对、现场初稿和历史遗漏的交付结果。
- 上游历史复验 · [八次真实修复与费用](standalone-agent/RESPONSIBILITY-HISTORY.md) · [查看 24 份记录](standalone-agent/RESPONSIBILITY-HISTORY.html) · 用后续回归测试复核交付，区分找到遗漏、修好问题与误拦正确修改。
- 独立工程 Agent · [命令行示例](standalone-agent/INTEGRATED.md) · [四种 Agent 的原子流程图](standalone-agent/AGENT-LOOPS.html) · [第十阶段四方实测与能力取舍](standalone-agent/INTEGRATED-RESULTS.md) · [交互查看器](standalone-agent/INTEGRATED.html) · [离线核验](standalone-agent/INTEGRATED-REPLAY.md) · 在临时副本中定位、修改、查证写入并验证交付。
- Coding Agent 架构研究 · [调研、设计与交叉试验](standalone-agent/research/harness/README.md) · [模型升级时先检查哪些提示和流程](standalone-agent/research/harness/MODEL-UPGRADE.md) · [双模型交叉盲测与离线复验](standalone-agent/crossover/README.md) · 观察强制计划、重复材料与提示措辞在不同任务上的交付效果和代价。
- 独立 Agent 的单循环设计 · [交互结构图](standalone-agent/minimal/architecture.html) · [设计与可执行规格](standalone-agent/minimal/README.md) · [历史修复对照](standalone-agent/minimal/HISTORY.md) · [离线复核](standalone-agent/minimal/REPLAY.md) · 用成对情境比较何时可直接交付、何时查证，以及哪些结果有权阻止交付。
- [首稿复测与交付](standalone-agent/feedbacktrial/RESULTS.md) · [逐稿对照](standalone-agent/feedbacktrial/RESULTS.html) · 12 个项目、两种推理设置、两个模型与两轮交叉验证。区分多一次行动、展示实测与暂缓交付的效果。
- [推理与行动预算试验](standalone-agent/actiontrial/RESULTS.md) · [逐条对照](standalone-agent/actiontrial/RESULTS.html) · [离线复验](standalone-agent/actiontrial/REPLAY.md) · 同一总额下比较首轮分配，检验模型收到工具参数错误后能否自行修正并交付。
- [真实工程盲测](standalone-agent/fieldtrial/RESULTS.md) · [交互查看](standalone-agent/fieldtrial/RESULTS.html) · [离线复验](standalone-agent/fieldtrial/REPLAY.md) · 在 11 个开源项目的受控模块副本中比较四种修复流程和三种调查记录方式，检查截断和调用参数对交付的影响。
- 模型主导的实验与交付 · [第十二阶段用法与实测](standalone-agent/MODEL-AGENT.md) · [事前约定](standalone-agent/checks/twelve/PROTOCOL.md) · 模型编写候选、构造输入并根据反证改稿。主机保留验收和预算约束。四组实测中，首轮筛选与多轮交付结论相同，另有可离线试用的条件交付动作。
- 自主决策与纠错 · [第十一阶段结果](standalone-agent/DELIBERATION.md) · [自己选问并查看改判](standalone-agent/DELIBERATION.html) · [运行与复核](standalone-agent/DELIBERATION-REPLAY.md) · [实验约定](standalone-agent/checks/eleven/PROTOCOL.md) · 同一批初稿的 24 个部署中，直接交付通过 10 组，按覆盖度通过 18 组，只查分歧通过 22 组。另查候选共同出错时，独立实现能否帮助推翻首选。
- 前提检验 · [第九阶段实测](standalone-agent/PREMISES.md) · [逐项查看](standalone-agent/PREMISES.html) · [离线复核](standalone-agent/PREMISES-REPLAY.md) · 对照真实库，验证未拆开的条件和修复新引入的限制。
- 交付裁决 · [第八阶段实测](standalone-agent/ADJUDICATION.md) · [逐件查看裁决与费用](standalone-agent/ADJUDICATION.html) · [离线重放](standalone-agent/ADJUDICATION-REPLAY.md) · 在 16 组上游修复与现场初稿上区分预测失败、实际违约和修复后的交付。
- 调用方约定 · [同一修改的 12 种委托](standalone-agent/checks/authority/PROTOCOL.md) · [仓库断言复验](standalone-agent/checks/duty_review/CONSUMERS.md) · 在独立副本中验证何时值得追问，哪些证据足以阻止交付。

在 Windows x64 上从源码启动需要 Node.js 22.13 或更新版本、Rust stable 和 MSVC C++ 构建工具。在仓库根目录运行以下命令。

```powershell
npm ci
npm start
```
