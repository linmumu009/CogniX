# CogniX

[![许可证 Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

简体中文 | [English](README.en.md) | [下载最新版](https://github.com/linmumu009/CogniX/releases/latest)

CogniX 是一个支持 Windows 和 macOS 的桌面对话工作台。每个对话都能选择自己的 CLI 智能体、模型和工作目录，在同一个应用里处理代码、文档和研究任务。

**[下载 Windows x64 安装版 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-win-x64-setup.exe)** · [Windows 便携 ZIP 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-win-x64.zip) · [0.58.0 发行说明](https://github.com/linmumu009/CogniX/releases/tag/v0.58.0)

**macOS 预览版** · [Apple 芯片 DMG 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-macos-arm64.dmg) · [Intel 芯片 DMG 0.58.0](https://github.com/linmumu009/CogniX/releases/download/v0.58.0/CogniX-0.58.0-macos-x64.dmg)

**0.58.0 · 项目分工与验收**　让 Codex 写提纲、Claude Code 核对数据，派发前分别确认任务，执行后回到原对话查看进度和结果。仅使用安装在 CogniX 中的智能体。

**右侧栏**　点回复里的文件链接，在摘要旁打开预览标签。可拖动标签排序、切换 Markdown 源码与预览，也可用「＋」打开文件树、Git 和终端。两种 Mac 均支持在本地转换旧更新缓存。

**项目独立线程**　八个智能体都能在同一项目下新建独立线程。可并行提问、查看每条原答并继续追问，原对话会等待回复并汇总。

**文件隔离与失败恢复**　每条任务可使用独立文件副本或 Git 工作树。可单独重试失败任务、重做汇总，或选择已交付的版本合稿。[分工与恢复](docs/project-thread-batches.md) · [工作目录](docs/project-thread-workspaces.md) · [交付版本](docs/artifact-delivery.md) · [更新来源与启用条件](docs/client-update-sources.md)

分工时可以先审阅计划，只批准本次要执行的任务。展开「任务用量」可查看每次执行、重试和汇总的 token、缺报与耗时，并按实际 API 单价试算费用。

仅引用或观察到的文件单独显示，不计入线程成果。要在原件修改后查看旧版，请在文件预览中选择「交付并保留副本」。

在「审阅本轮改动」中[检查能否撤销文件改动](docs/workspace-rewind.md)。只有本轮文件都可核实时才允许整批恢复。后续手动编辑会阻止撤销，聊天记录不变。

**系统图标**　在「桌面设置 → 外观与阅读 → 系统图标外观」中，让 Windows 任务栏、托盘或 Mac Dock 图标跟随客户端（默认）、跟随系统，或固定为浅色或深色。Mac 菜单栏标识自动适应背景。Windows 已固定的快捷方式可能保留原图标。

任务运行时，可用发送键排入最多 20 条追问，在输入框上方编辑、排序或取回。Codex、Step Code、Claude Code、Qwen Code 0.x、ZCode、DeepSeek Harness 和 Antigravity 的适用版本还可点「引导」补充当前任务。Gemini CLI 使用普通排队。标为「未送入本轮」的文字可取回或改为追问。[八个智能体的版本和投递条件](docs/agent-queue-audit.md)

「桌面设置」支持预览、导入和导出主题，按浅色和深色模式自定义配色、字体及间距。界面、对话正文和代码的字号可分别调整。默认保留原字间距，行距为 1.5 倍。

**菜单显示密度**　在「桌面设置 → 外观与阅读 → 菜单显示密度」中选择紧凑、标准（默认）或宽松。智能体、模型、批准等应用内菜单会同步调整，系统原生菜单保持系统样式。

**对话历史**　在同一工作区切换智能体后，可查看原来的消息、文件和运行记录。默认按模型窗口选取完整问答并在本机摘录较早的内容。首次发送前点击「交接内容」可检查范围、选择附件或仅保留展示。在「桌面设置 → 上下文与继承」调整预算和 `@聊天` 默认范围。[了解历史显示和发送范围](docs/user-guide.md#切换智能体后能看到什么)

**切换智能体**　在输入框选择已安装且可用的 CLI。未下载的选项会置灰，可从菜单底部的「智能体管理」下载。CogniX 会保留原模型，优先复用同一供应商的兼容连接，必要时自动添加同域协议连接。尚未添加供应商时会打开填写页。自定义网关是否支持新协议，可在模型设置里测试。[切换规则](docs/user-guide.md#切换智能体后能看到什么)

例如，使用百炼的 `qwen4-max` 从 Codex 或 Claude Code 切到 Antigravity 时，CogniX 会复用或自动添加同一供应商的 Chat Completions 连接，模型名保持不变。切回原智能体可继续使用原协议。切换本身不发送模型请求。

「桌面设置 → 模型设置 → 协议与地址」下方会按 API 地址提示供应商公布的协议。百炼和 DeepSeek 都提供 Responses，官方文档暂未列出 Gemini API。DeepSeek 预设可直接选择 OpenAI Responses。[查看常见供应商与协议](docs/user-guide.md#常见供应商与协议)

**API 连接与用量**　ZCode 支持 OpenAI Chat Completions、Responses 和 Anthropic Messages，Antigravity 支持 Gemini API，也支持 OpenAI Chat Completions。两者也可沿用原生登录。生成过程中可直接阅读 Markdown。打开「桌面设置 → 账号与连接 → 账号、套餐与额度」，可按时段查看当前 API 连接在本机记录的 Token 用量。[配置与统计范围](docs/user-guide.md#智能体-api-连接与用量)

**输入历史与文件操作**　在输入框按 ↑ 逐条调出当前对话里发过的消息，按 ↓ 往回翻，按 Esc 恢复草稿。支持按 CLI 能力选择批准方式、运行中调整本轮或预选下次发送的权限。点击核验过的文件可预览，右键可打开、定位、另存或复制路径。[使用说明和适用范围](docs/user-guide.md#运行中的批准与文件操作)

**从 0.46.0 至 0.57.0 升级**　启动后会自动检查更新。侧栏出现提示后可下载，完成后点击「重启以更新」。可在「桌面设置 → 客户端维护」检查更新、查看更新说明或开启自动下载。确认重启后，CogniX 会按安装方式和架构更新。**从 0.45.0 或更早版本升级，请先手动安装一次。** [更新说明](docs/user-guide.md#客户端更新)

**增量更新与断点续传**　Windows 安装版、便携版和两种 Mac 版可复用当前版本的缓存安装包，只下载差异。更新窗口会显示下载量和节省比例。0.50.0 及更早的正式客户端仍会完整下载首次升级。[实测数据与条件](docs/incremental-updates.md)

从 0.57.0 升级到 0.58.0 时，两种 Mac 均优先使用 ZIP。有匹配的 DMG 缓存时，客户端可以在本地转换并应用差量。手动安装请下载 DMG。[旧缓存迁移实测](docs/mac-update-study.md)

**0.45.0 新功能**　可复制供应商，为每个模型指定可用协议。模型菜单按供应商分组，不兼容的模型置灰并说明原因。Claude Code 收到流式回复时逐段显示正文。

**会话与分支**　新分支在原回复下方用一条分隔线标明「继承自 · 来源对话名称」。五种智能体支持从指定回复分支、编辑回退和手动压缩。Codex、Claude Code 和 Step Code 的已验证版本还可在同一 API 连接内换模型续聊。「桌面设置 → 数据控制」可预览导入受管会话文字，清理和恢复未引用的记录。[查看八个智能体的版本和限制](docs/session-lifecycle.md)

在「桌面设置 → 快捷键与系统入口」可分别打开 Codex、Claude Code、ZCode 和 Qwen Code 的「下一步建议」。普通文字对话结束后，按 Tab 将灰色建议填入草稿，按 Esc 忽略。四个开关默认关闭，开启后即使未采纳也可能额外计费。Qwen Code 需要兼容的 0.x 版本和交互批准模式，1.0 Preview 暂不支持。[支持的版本与限制](docs/native-capabilities.md#下一步建议)

![CogniX 桌面版项目对话界面](docs/preview.png)

## 快速开始

1. 在 Windows 上运行安装包，从开始菜单或桌面快捷方式打开 CogniX。使用便携版时，解压整个 ZIP，再打开其中的 `CogniX.exe`。在 macOS 上打开对应芯片的 DMG，将 CogniX 拖入「应用程序」后打开。
2. 点击「配置第一条模型连接」，选择智能体和已有连接，或添加自己的 API 供应商。Codex 支持连接 ChatGPT 账号，Qwen Code 支持连接 Qwen Plus／Pro 订阅。
3. 新建对话。处理项目文件时，先选择项目或工作目录，再从输入框选择 CLI、模型和批准方式。

Windows 安装版首次安装时默认勾选「创建桌面快捷方式」，可取消。自动更新会保留已有的快捷方式。如果安装时未创建，或后来手动删除了快捷方式，更新时也不会重新创建。

从便携版换到安装版时，先退出正在运行的 CogniX。两种发行版在同一 Windows 账号下默认共用 `%APPDATA%\CogniX`，设置、聊天和资料库会直接接上。使用自定义档案目录时，继续用原来的 `--user-data-dir` 参数启动。卸载安装版会保留用户档案。

macOS 预览版使用临时签名，尚未完成 Apple 公证。首次打开时可能需要在「系统设置 → 隐私与安全性」中确认。[Apple 打开应用说明](https://support.apple.com/zh-cn/102445)

## 能做什么

- **组织对话与资料**。按项目管理聊天、文档和工作目录。可以搜索历史、从长对话左侧预览并跳转到某一轮，也可以从一条回复开新分支或旁聊。
- **项目独立线程**。在项目中说「帮我在这个项目下新建一个线程，问问他是谁」。点「新建线程」或输入 `/thread` 可向 1 至 4 个新线程提问，勾选「每个线程使用不同智能体」可逐一选择。只使用已安装到 CogniX 的智能体。外部调用请求在「桌面设置 → 数据控制 → 权限与安全」中管理。目标在左栏独立保存，原对话等待回答并汇总。输入 `/threads` 查看进度、原答和追问入口。[使用说明](docs/user-guide.md#项目独立线程与协作)
- **智能分工（开发分支）**。试试 `/team 开三个线程，前两个分别调研，第三个看完两份答复再核对`。选好候选后点「生成分工」才调用规划模型，批准后才创建线程。可指定不同智能体、模型或供应商，也可让它们独立回答。普通聊天不会额外调用规划模型。[分工和追问](docs/project-thread-batches.md#让模型起草分工)
- **右侧栏**。从摘要查看改动、成果和线程。点击回复中的文件链接即可并排阅读，拖动标签可调整顺序。点「＋」打开文件树、Git、终端等工具。收起后再次打开可继续阅读。[右侧栏使用说明](docs/user-guide.md#代码工作区终端与-git)
- **在项目里执行任务**。按对话选择智能体和模型，使用文件预览、终端、Git 和代码审阅。需要额外权限时，可查看申请的操作和范围。
- **把资料带进对话**。从资料库、网页选文或其他聊天引用内容。完成后可回看来源、打开成果文件，或保存回答。
- **管理本机数据**。使用独立的临时聊天，或导出、备份和恢复已有资料。

## 支持的 CLI

Windows 和 macOS 均支持 8 个智能体。打开「桌面设置 → 智能体管理」，选择需要的 CLI，点击「下载并安装」。

**协议自动选择**　从聊天添加供应商或测试模型连接时，CogniX 会按智能体和 CLI 版本筛选协议，只有一种可用时自动选中。DeepSeek Harness 新增 Chat Completions、Responses 和 Gemini API，继续支持 Messages。[查看协议对照表](docs/user-guide.md#智能体与协议)

**同一供应商使用多个协议**。在「桌面设置 → 模型设置」打开已有供应商，点「＋ 添加协议」。Qwen Code 对话可以用 OpenAI Responses，Claude Code 对话可以用 Anthropic Messages。两者共用模型目录，切换对话时各自保留协议。详见[多协议配置、Claude Code 模型分配与 1M 上下文、网络检测和模型测试](docs/user-guide.md#同一供应商使用多个协议)。

**模型设置**　可先保存 API 供应商，再添加模型。点击模型旁的铅笔可限定可用协议。需要用不同域名或密钥时，点击「复制供应商」沿用地址和模型配置，重新填写密钥后保存副本。

**推理强度**　在模型编辑页展开「推理强度」，可查看已安装智能体在各协议下能使用的档位。聊天时在模型菜单中选择「推理等级」。未选择时由 CLI 或模型决定，只有明确选择「关闭」才会要求关闭推理。无法调整时菜单会说明原因。

API 模型的推理档位在本地判断，打开菜单不会逐档调用模型。使用 Codex 原生配置时，同一工作目录的模型目录最多复用 30 秒。需要立即刷新时，在智能体管理中点击「重新检测」。

聊天输入框的模型菜单按供应商分组显示已启用的模型。原供应商和副本各占一组。当前智能体无法使用的模型会置灰并提示原因，仍可搜索。

支持同时下载多个智能体。连接 Claude Code 主站失败时，CogniX 会尝试从 npm 下载 Anthropic 官方包。

**批准方式**　点击输入框的盾牌可选择下次发送的权限。Codex 的「帮我批准」会自动审核请求。ZCode 的「自主模式」在遇到风险时可能询问你。DeepSeek Harness 的「工作区内修改」会询问是否授予额外权限，「仅限工作区」会自动拒绝额外权限。详见[批准方式说明](docs/user-guide.md#deepseek-harness-访问范围)。

从 0.41.0 起，在「桌面设置 → 智能体管理 → 智能体安装位置」点击「更改位置」，选择一个本机空文件夹。确认后，CogniX 会将已安装的 CLI 和回滚版本一起迁移。后续下载和更新也使用新目录，账号、设置和聊天记录保留在原处。可随时选择「恢复默认」迁回。[迁移和磁盘断开说明](docs/harness-bundles.md#更改安装位置)

**存储管理**　Windows 和 macOS 用户可在「桌面设置 → 存储管理」查看占用空间，统一或分别更改聊天、附件、资料库和缓存的位置。选择空文件夹并确认重启后，客户端会复制并校验已有数据。更改统一目录时，单独设置的分类和 CLI 安装位置保持不变。支持手动清理缓存或每 7 天、30 天自动清理。[迁移范围与恢复方法](docs/user-guide.md#存储管理)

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

在 Windows x64 上从源码启动需要 Node.js 22.13 或更新版本、Rust stable 和 MSVC C++ 构建工具。在仓库根目录运行以下命令。

```powershell
npm ci
npm start
```

## 开源许可与品牌

CogniX 的原创代码和文档采用 [Apache License 2.0](LICENSE)，允许商用、修改和再分发。分发修改版时，请随附许可证，标明修改过的文件，并保留适用的[版权与署名声明](NOTICE)。

CogniX 名称、Logo 和应用图标的商标权益由权利人保留。发布独立衍生产品时，请使用自己的品牌。可以如实注明「基于 CogniX 开发」。详见[品牌使用说明](TRADEMARKS.md)和[第三方许可声明](THIRD_PARTY_NOTICES.md)。
