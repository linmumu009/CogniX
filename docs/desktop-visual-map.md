# ChatGPT 桌面界面与交互展示分区

以 2026-12-04 本机安装的 Windows x64 ChatGPT（包名 `OpenAI.Codex`，版本 **26.1123.13983.0**）为参考，以 **CogniX 0.22.0** 为改造起点。**V01 至 V21** 是后续逐项对照与视觉验收的编号。原有 01 至 18 继续用于查找产品功能与实现记录。[功能总表](desktop-feature-map.md)

## CogniX 0.25.0 桌面设置与主界面

本轮以实际运行的 0.24.0 便携版和用户提供的八张实机画面为基线。各主题取色、设置尺寸、侧栏、输入卡与各 harness 批准行为的十二项改造清单见[主界面逐项改造](desktop-ui-refinement.md)。在浅色模式复查发现，0.24.0 虽已消除鼠标外圈，输入卡自身的边线在点击时仍会变绿。0.25.0 已修复这一处，新增双主题逐态检查。

## CogniX 0.24.0 验收 · 2026-12-06

六项改动分别在 Windows Electron 窗口中截取了改前、改后及交互状态。系统缩放 125% 时，同一组数据中的首个项目从距窗顶约 740 像素移到 372 像素。单标签顶栏由 90 降至约 39 个 CSS 像素。宽窗 Codex 首页的输入框距底从约 572 个屏幕像素降至 20 像素。鼠标点击或打字时卡片边缘保持稳定，用键盘进入时仍有焦点提示。

子智能体的运行与完成取自实际 Codex 派发，溢出、失败与停止状态使用隔离存档复核。模型目录通过本机测试网关获取，选中并保存的模型由 Codex CLI 实际请求。停用、重启、窄窗和键盘操作均在对应界面复验。

最终验收另用 0.24.0 便携版的 `CogniX.exe` 启动隔离档案，实测宽窄窗、焦点与 harness 切换。将 `COGNIX_REVIEW_EXE` 指向该文件，即可用以下脚本复查[项目置顶和重启](../scripts/verify-project-tree.cjs)、[运行记录和子智能体](../scripts/verify-task-runs.cjs)（参数 `--visual`）、[获取目录至模型应答](../scripts/verify-providers.cjs)。下节记录改造前的参照画面。

## Windows 实机对照 · 2026-12-05

直接截取了当时已打开的 Codex 窗口（2048 × 1104）和 CogniX 0.23.0 的 Chat 窗口（1251 × 852）。两窗的场景和大小不同。为比较首页布局，再将用户提供的 Codex 空白项目画面（2560 × 1380）与隔离档案中实际运行的同版 CogniX Codex 场景（2560 × 1383）并排核对。下文的距离按这组深色、Windows 125% 缩放截图的图像像素计算。

| 区域 | 实机差异 | 下轮目测验收 |
| --- | --- | --- |
| 主画布、侧栏、输入框 | 三处平坦区域取色，按此顺序，Codex 为 `#17181A`、`#1B1C1F`、`#353639`，CogniX 为 `#1B1E20`、`#202526`、`#272D2E`。Codex 的输入面比侧栏亮得多，CogniX 两者更接近，且都有绿调。 | 同一深色场景并排查看主画布、侧栏、输入面的亮度层次，再检查文字、图标与选中行的对比。 |
| 侧栏与顶栏 | Codex 以窄图标栏承载主入口，旁边的「置顶」先列项目文件夹及缩进的线程，长项目可展开更多。CogniX 将功能入口逐行列出，「已置顶」收单条线程，之后才列项目与最近对话。Codex 的返回、前进与菜单同处窗口顶端，CogniX 将返回、前进放在标签栏下方的内容标题行。 | 放入有多条线程的置顶项目、普通项目及最近对话，检查顺序、缩进、未读点和展开后滚动位置。缩窄窗口后检查顶栏按钮与原生窗控的边界。 |
| 空白对话与输入焦点 | Codex 的设备和项目显示在输入框上沿，输入框距底约 20 px。CogniX 将输入框与欢迎区居中，此例距底约 560 px。CogniX 鼠标单击文本区后，整张输入卡出现 `#A4DBC8` 轮廓，实测约 2 px 厚、外移约 2 px，Tab 聚焦也可见。用户给出的 Codex 输入画面可见插入光标，卡片周围没有显眼焦点圈。 | 分别截取点击前、鼠标点击、键盘聚焦三态。鼠标输入时靠光标表明可编辑，键盘与高对比度模式保留明确的焦点提示。空草稿和多行草稿都要检查底部留白，以及 harness 和模型入口的位置。 |
| 子智能体与模型设置 | 用户提供的子智能体局部图用数枚不同颜色和形状的小图标配完成数。CogniX 将子任务列在运行时间线，用同一种叠层图标。模型设置参考图展示完整设置页内的供应商列表、模型行与能力标签，点编辑再打开高级配置。CogniX 在供应商弹层里编辑，模型能力随行展开。 | 分别打开一轮含多个子任务的运行和一个含多个模型的供应商。核对运行状态能否扫读、模型的上下文及输入能力是否一眼可见、关闭高级设置后是否回到原模型行。 |

当前 Codex 对话的右栏同时显示了正在运行的子智能体个数和已完成数；用户提供的局部图还记录了仅显示完成摘要的状态。模型设置以用户提供的 ZCode 两张图和当前 CogniX 已配置的供应商界面作对照。此次颜色与位置取样适用于上述深色画面。浅色、系统高对比度和动画时长需分别实测。

后续焦点验收使用 Windows 125% 缩放下同尺寸的 CogniX 窗口。鼠标点击和打字时保持输入卡原有细边、阴影和位置，Tab 与 Shift+F6 聚焦时显示 2 个屏幕像素的外轮廓。外观回归还在 Electron 中开启强制配色，复查鼠标、键盘和焦点切换。

模型设置用相同的隔离目录和本地网关，在 Windows 深色 125% 缩放下对照了 0.23.0 的供应商弹窗与新设置工作区。新目录在行内展示上下文和已知的图片、PDF 能力。编辑弹层支持键盘打开、Esc 取消与回到原模型行。窗口缩窄并将应用放大至 130% 后复测目录。回归覆盖获取、手动添加、保存与真实 Codex CLI 应答，以及常规和临时聊天中的停用状态。复跑使用 `node scripts/verify-providers.cjs`，设置 `COGNIX_PROVIDER_SCREENSHOTS` 保存各验收画面。

## 首轮分区依据 · 2026-12-04 起

以下三项及 V01 至 V21 各节记录首轮划分和交付时掌握的材料。各节提到的「未采样」描述当时的范围，12 月 5 日新增的 Windows 深色实机观察见上表。

- **随包 macOS 演示**。本机 `app/resources/webview.asar` 自带 `webview/assets/appshot-demo.c1972873e6.mp4`。演示中，左栏显示导航及分组，设置靠近底部。新对话的输入区位于内容区中央，附件缩略图和文件名出现在草稿上方，加号、模式、模型和发送按钮位于输入卡下沿。发送后，缩略图进入用户消息，回复在其下逐段出现，续写框留在底部。首轮用这段演示核对区域关系和状态顺序。
- **本机 Windows 界面资源**。`app.asar` 包含原生中文菜单，`webview.asar` 包含窗口入口、样式、组件及中文信息索引。下方列出部分可复查的组件键。组件能印证弹层、分屏、等待或恢复等界面形态。账号、插件、设备专属界面单独标记条件。
- **CogniX 对照基线**。仓库首页预览记录的是 CogniX。0.22.0 已调整主工作台，以下各项都可继续独立比较和验收。[CogniX 首页实图](preview.png)

## 21 个视觉部分

**CogniX 0.23.0** 汇集 21 项交付。点击各编号可查到 CogniX 的实机验收、复跑命令及参考范围。表中最后一列给出每项需要走一遍的画面变化。尺寸、间距与动效随主题、窗口和缩放一起核对。

| 编号 | 用户看见的区域 | 对照的画面和交互状态 |
| --- | --- | --- |
| [V01](#visual-v01) | **全局视觉与控件**。背景、侧栏与浮层的明暗关系，文字层级、字号、图标大小和线宽，留白、圆角、边框与阴影。 | 用同一组图标按钮、正文和表单切换深浅主题。逐项看普通、悬停、按下、选中、禁用与键盘焦点的区别，再检查高对比度和减少动态效果。 |
| [V02](#visual-v02) | **主窗口、顶栏、标签与分屏**。窗口控制区、标题、标签条、主内容、右侧面板、分隔线、可拖动区域。 | 单栏打开右栏，拖动分隔线，展开为全宽后还原。拖出标签成为独立窗口，再停靠回原处。核对标题截断、未保存标记和窄窗的收合顺序。 |
| [V03](#visual-v03) | **左侧导航与线程树**。主入口、置顶、项目、最近聊天分组，行图标、展开箭头、未读点和底部设置入口。 | 选中一个线程，悬停另一行，再用键盘打开行菜单。展开长项目、改名、拖动和折叠侧栏时，检查缩进、插入线、滚动位置及当前行。 |
| [V04](#visual-v04) | **启动、首页与新对话**。启动等待、首次使用引导、欢迎区、场景切换、建议入口和底部输入框。 | 比较首次使用、已有配置以及 Chat、Work、Codex 场景的首屏。打出首句并发送，观察欢迎区退出、输入区保持在底部和首条消息出现。 |
| [V05](#visual-v05) | **输入框与底部控制条**。多行草稿、加号、模式和模型菜单、语音、发送与停止。CogniX 的 harness、供应商和模型选择器归这里。 | 空草稿变为可发送，多行文字撑高输入框，中文候选选字后再发送。展开选择器并用键盘选项，核对长模型名、窄窗按钮优先级及运行中的停止状态。 |
| [V06](#visual-v06) | **输入材料、`@` 线程与 `/` 候选**。拖放覆盖层、图片和文件缩略图、候选分组、选中项、引用标签和移除按钮。 | 输入 `@`，从加载、无结果到选中已有线程，预览并移除引用。再观察粘贴图片、拖入多项、失败重试，以及 `/` 命令候选。发送后的引用摘要继续在 V08 验收。 |
| [V07](#visual-v07) | **对话流、滚动与消息操作**。用户消息和回答的位置、阅读宽度、消息间距、时间分隔、版本切换、分支入口和悬停工具。 | 从首条消息走到长对话。回复逐段出现时上滚阅读旧内容，察看“回到底部”、停止、重试、编辑、版本切换以及定位到原回答的高亮。 |
| [V08](#visual-v08) | **回答正文、引用与内嵌结果**。标题、列表、表格、代码、公式、图片，来源编号、线程引用摘要、文件与成果卡。 | 在同一条长回答中比较排版，横滚宽表、复制代码、聚焦或悬停来源、打开附件或成果。核对卡片加载与失败占位，以及返回回答的位置。 |
| [V09](#visual-v09) | **菜单、弹层、命令面板与即时反馈**。工具提示、下拉列表、右键菜单、子菜单、对话框、抽屉、横幅和浮动通知。 | 在窗口边缘打开菜单、进入子菜单、按 Esc 逐层退出，检查遮罩、避让、层级和焦点返回。验证提示消退后仍能找到对应操作。 |
| [V10](#visual-v10) | **搜索、项目、Space 与资料库**。搜索框、结果分组及命中片段，项目概览、资料网格或列表、筛选、排序和面包屑。 | 从有内容的项目筛到无结果，再返回列表。比较选中、置顶、归档、回收站和多选状态，打开结果后定位到具体条目。 |
| [V11](#visual-v11) | **成果预览、文档编辑与画布**。从消息旁打开的查看器、并排文稿、页面或画布工具条、批注、修订和版本区。 | 从成果卡打开预览，切换并排与全宽，选取一段文字、查看批注和修订，撤销后回到同一条消息。检查放大、溢出与未保存提示。 |
| [V12](#visual-v12) | **运行过程、工具活动与审批**。回答中的步骤折叠行、持续时间、子任务、输出、审批卡和逐题追问。 | 让一张卡从运行中进入等待输入，展开详情，选择一次允许或拒绝，再观察已决定、取消、失败、完成时哪些操作收起、哪些结果保留。 |
| [V13](#visual-v13) | **代码工作区、终端与差异审阅**。文件树、页签、行号、可拖分栏、终端区、差异块、行内评论和提交区。 | 在文件树与差异间定位同一行，展开折叠块、打开终端、拖窄面板。切换普通文件、未保存文件、无改动及冲突画面。 |
| [V14](#visual-v14) | **浏览器、网页引用与研究阅读**。浏览器标签、地址栏、页面区域、权限提示、选文操作，以及研究进度、报告和来源列表。 | 网页经历加载、成功或错误。选取一段内容，转到研究报告，从来源回看网页或引用快照，检查标签、侧栏和阅读位置的变化。 |
| [V15](#visual-v15) | **图片、语音与实时通话**。图片生成占位、结果图与查看器、编辑工具，录音按钮、麦克风状态、音频活动指示与通话控制。 | 对照图像生成中、结果、放大、编辑和失败画面。语音则走一遍连接、聆听、发言、静音、打断、结束及设备不可用的展示。 |
| [V16](#visual-v16) | **应用、扩展、技能与助手目录**。分类与搜索、图标卡片、详情页、安装按钮、连接提示、权限清单和状态标识。 | 从目录打开详情，观察未安装、安装中、缺少连接、就绪、停用和失败的按钮与提示位置。回到目录时核对选中项和筛选条件。 |
| [V17](#visual-v17) | **收件箱、任务中心与计划管理**。列表与详情、筛选、待处理标记、时间和频率表单、运行历史。 | 从空收件箱切到有待办的列表，打开一条运行，再返回原筛选。对照计划编辑、暂停、下次运行和保存错误。单次运行内的审批卡归 V12。 |
| [V18](#visual-v18) | **设置、账号与连接表单**。分类导航、分组标题、表单行、开关、账户菜单、登录引导、额度、隐私、数据、更新与诊断。 | 从分类跳到具体设置，检查修改、校验、保存、错误、重新授权和退出时的反馈。CogniX 的供应商地址、协议和模型目录表单在此验收。 |
| [V19](#visual-v19) | **分享、协作、设备与远程连接**。分享预览、链接、成员头像与角色菜单、配对向导、设备行及连接状态。 | 从分享面板复制链接或调整成员角色，检查成功与失败反馈。设备界面对照等待配对、需确认、已连接、忙碌、断线和重连。 |
| [V20](#visual-v20) | **Quick Chat、Mini 与系统入口**。紧凑窗口、浮窗、最近对话、停靠提示、托盘菜单、桌面通知和浮动伙伴。 | 唤起小窗、输入草稿、失焦后再回来，将对话送入主窗口或右栏。观察拖动停靠、置顶、通知点击后落点以及原窗口焦点。 |
| [V21](#visual-v21) | **学习与其他条件专用界面**。闪卡正反面、测验选项和成绩，以及账号可用时的商品轮播、行情图、航班卡、健康引导或设备专用控制。 | 闪卡翻面、答题、公布结果、进入下一题。其他专用卡按实际可获得的画面检查展开、切页、无数据与退出。账号、平台或设备条件随样本记录。 |

**验收顺序**。V01 建立视觉和控件规则。V02 至 V09 验收从打开应用、找到线程到发送和阅读的日常路径。V10 至 V17 验收工作页面，V18 至 V21 验收设置、连接、小窗与专用界面。相邻编号的衔接见下方的跨部分验收。

<a id="visual-v01"></a>

## V01 全局视觉与控件验收

- **参考实见**。随包演示的第 3 秒显示略暗的侧栏、较亮的主画布和用细边框与浅阴影围出的输入卡。第 10 秒显示更克制的正文层次、选中历史行和停止按钮。录像是 macOS 浅色示例。Windows 安装包的样式资源另外印证侧栏分隔、输入区表面与投影、控件尺寸和文字层级，当前 Windows 账号各主题的实际颜色和动效时长未采样。
- **CogniX 实测**。在独立 Windows 档案中，对同一篇短回答、侧栏开关、禁用的后退与发送按钮、智能体选择器和桌面设置切换深浅主题。用鼠标按住按钮，移开再释放，检查悬停与按下的填充变化。用 Tab 从已选的 Codex 移到 Gemini CLI，确认选中标记和焦点同时可辨，再用 Esc 返回原按钮。输入框通过 Shift+F6 聚焦时显示一圈外侧键盘焦点框。
- **无障碍与尺寸**。采样的新建对话、正文和已启用表单在高对比度下达到 7:1。减少动效时实测共用按钮的颜色过渡被抑制。主窗以 750 px 内容宽度及 130% 界面缩放检查设置表单，Mini 用同一档字号检查输入、发送和命令面板入口仍在视口内。测试使用应用的高对比度选项和 Electron 媒体模拟，Windows 原生对比度主题和实体读屏器未在本项操作。
- **复跑**。安装 Playwright 后运行 `node scripts/verify-preference-appearance.cjs --screenshots`，也可按 README 指定 `COGNIX_PLAYWRIGHT_ROOT`。截图写到 `build/visual-v01/`，涵盖深浅主题下的同一对话和表单、选中与焦点并存、悬停及按下，以及高对比度窄窗和 Mini。[验收脚本](../scripts/verify-preference-appearance.cjs)

<a id="visual-v02"></a>

## V02 主窗口、顶栏、标签与分屏验收

- **Windows 单标签复验**。125% 缩放下，1240 和 736 CSS 像素宽的场景中，单标签顶部由 90 CSS 像素缩至约 39 CSS 像素。侧栏开关、返回、前进、标签标题和常用操作合在同一行，右侧预留原生窗控。两枚标签恢复两行，关闭回单标签后恢复原高度。命令面板、标签快捷键、分屏、拖出和停靠均复跑。单标签前后截图可用 `node scripts/verify-workspace-frame.cjs --single-tab --screenshots` 生成，0.23.0 便携包可通过 `COGNIX_REVIEW_EXE` 和 `--baseline-single-tab --screenshots` 复拍对照。
- **参考实见**。安装包随附的 macOS 演示显示，窗口控件、短标题和右侧工具入口共用紧凑的顶区，顶栏与正文由细线分隔。另从本机 Windows 26.1123.13983.0 安装包复核了 `webview/detached-window.html`、`appShell.tabs.dragNewWindowCue` 和 `threadWorkspace.tab.restoreSplitView`。它们印证独立标签与分屏还原入口，当前个人账号的窗口位置和动画未采样。
- **CogniX 实测**。在独立 Windows 档案打开网页引用并在右栏阅读摘录，用鼠标拖动分隔线、方向键微调，验证全宽与还原保留宽度。以 1240 和 760 CSS 像素检查分屏和窄窗预览互换。Esc 关闭预览并将焦点归还到原引用。已有 Markdown、HTML 成果预览及另存流程通过回归。
- **标签与窗控**。将三枚标签中间的一枚拖入独立窗口，再用键盘停靠回去，保留标签 ID、相邻顺序和草稿。长标题有省略处理与完整悬停标题。标签圆点表示仍有未发送草稿。Windows 主窗和独立窗使用 Electron 原生窗控覆盖区域，验收核对了标签按钮和拖动留白与其边界。另检查深浅主题和 130% 缩放。截图只含应用渲染区，物理多屏、系统贴靠菜单和原生按钮的鼠标触发未实测。[Electron 窗口标题栏](https://www.electronjs.org/docs/latest/tutorial/custom-title-bar)
- **复跑**。执行 `node scripts/verify-workspace-frame.cjs --screenshots`。截图写入 `build/visual-v02/`，含分屏、全宽、窄窗、拖出和停靠后的画面。[验收脚本](../scripts/verify-workspace-frame.cjs)

<a id="visual-v03"></a>

## V03 左侧导航与线程树验收

- **参考实见**。随 Windows 26.1123.13983.0 包附带的 macOS 演示第 3 秒可看到顶部入口、置顶、项目、聊天及底部设置。Windows 包内的 `sidebar.pinned`、`sidebar.projects.optionsTooltip`、`sidebar.recents.sort` 和 `sidebar.toggle` 印证相应入口。当前 Windows 登录档案的侧栏、账号专属分组与设备入口未采样。
- **CogniX 实测**。在隔离 Windows 档案中同时展示选中行、悬停行和未读点。用 `Shift+F10` 打开行菜单，再用 Esc 回到线程行。用方向键展开和折叠 24 条记录的长项目。修改项目名及线程名后，项目保持展开，当前对话和列表滚动位置保留。窄窗以 130% 界面缩放检查抽屉焦点及底部设置。另核对了深色和应用高对比度设置。
- **拖放与保留**。使用实际鼠标操作显示目标插入线。跨项目拖放会打开原移动确认。取消保留原归属，确认移动保留草稿和当前对话。线程继续按既定排序展示。设置与智能体管理留在底部。
- **复跑**。执行 `node scripts/verify-sidebar-tree.cjs --screenshots`，截图写入 `build/visual-v03/`。原有历史与项目流程分别通过 `verify-history.cjs` 和 `verify-projects.cjs` 复查。[侧栏脚本](../scripts/verify-sidebar-tree.cjs)

<a id="visual-v04"></a>

## V04 启动、首页与新对话验收

- **参考实见**。随 Windows 26.1123.13983.0 提供的 macOS 演示中，第 2 至 4 秒的草稿处于内容区中央。第 6 至 8 秒已发材料和首条问题出现在对话上方，续写框移至底部。Windows 安装包样式另含 `--thread-composer-bottom-inset`、`--thread-content-max-width` 和 `--composer-gutter`，可核对输入区的底部留白与阅读宽度由布局控制。未采样个人登录档案的 Windows 冷启动与首次授权画面。
- **CogniX 启动与场景**。主窗首帧可显示等待状态，导航与输入在本地状态就绪后才可用。隔离档案的 Electron 测试在重载时延迟本地启动脚本，检查真实窗口的状态、键盘隔离和减少动效。Chat 显示日常建议，Work 展示所选项目及可点击的项目入口，Codex 展示工作目录和编码建议。首次连接保存回到同一草稿，切换场景再返回可找回原草稿。测试目录由夹具经原选择器返回。
- **Windows 首页贴底复验**。同一深色窗口和同一隔离目录，125% 缩放下 Codex 首页输入框底距从约 572 个屏幕像素缩为 20 个。Work 项目与 Codex 目录在输入框上方，建议任务仍可填入草稿。窄窗在应用 130% 缩放下核对长草稿滚动和选择器。Chat、Work 和 Codex 经官方 Codex CLI 访问本机测试端点，收到首轮流式回复后输入区仍在底部。
- **复跑**。执行 `node scripts/verify-startup-home.cjs --screenshots`。截图位于 `build/visual-v04/`，覆盖等待、首次使用、Work 项目、Codex 目录、已配置深色窄窗、首条消息和回复。加 `--compare-home` 可生成深色实机截图和布局测量到 `build/ui-refinement/03-home-composer/`。[验收脚本](../scripts/verify-startup-home.cjs)

<a id="visual-v05"></a>

## V05 输入框与底部控制条验收

- **参考实见**。随 Windows 安装包提供的 macOS 演示第 3 至 7 秒，附件与配置位于输入区下方，发送和停止共用右侧位置。本机 Windows 26.1123.13983.0 包中的 `--composer-editor-line-height`、`--composer-editor-max-height`、`--spacing-token-button-composer-sm` 印证输入区分级尺寸。另有 `codex.command.composer.openModelPicker`、`codex.command.composer.toggleDictation`、`codex.command.composer.startVoiceMode` 和 `chatgptConversations.composer.stop.ariaLabel` 等界面资源。当前个人账号的面板、Windows 候选窗外观和设备授权画面未采样。
- **CogniX 实测**。空草稿禁用发送，多行内容撑高输入区。加号、智能体、供应商与模型、逐轮网页模式、语音入口均在按钮邻近打开。方向键浏览智能体，原生选择框可选择供应商，Esc 将焦点交还按钮。测试覆盖 1240×820、720×545、Quick Chat 及 360×310 的 Mini。Mini 在 130% 放大时将工具分两排，发送、停止和两种选择器均保留。空间不足时模型面板改为居中滚动，仍能用 Tab 切换供应商和模型。通过官方 Codex 和本机测试端点验证发送、停止、保留下一轮草稿及重新发送。
- **输入法与设备范围**。Electron 中通过 Chromium 的组合输入接口走拼音组字与中文字提交，确认候选时不发送，下一次 Enter 才发送。隔离环境没有实测 Windows 微软拼音的原生候选窗或物理麦克风，只检查语音面板的显示与键盘返回。
- **复跑**。运行 `node scripts/verify-workspace-ui.cjs --composer --screenshots`。预览位于 `build/visual-v05/`，包含多行草稿、供应商与模型、发出后停止、深浅主题和 130% Mini。[验收脚本](../scripts/verify-workspace-ui.cjs)

<a id="visual-v06"></a>

## V06 输入材料、@ 线程与 / 候选验收

- **参考实见**。Windows 26.1123.13983.0 随包 macOS 演示第 2 至 4 秒可见草稿中的网页材料缩略图和短标签。本机 Windows 安装包中 `--composer-attachment-inset`、`--composer-attachment-border-radius` 以及 `composer.atMentionList`、`composer.slashCommands.noResults`、`composer.fileAttachment.retry` 和 `composer.dropOverlay.dropToAttach` 印证各入口、无结果、错误重试和覆盖提示。个人 Windows 档案的候选内容、远程资料加载和系统剪贴板设备未采样。
- **CogniX 实测**。在隔离 Electron 档案中用 `@` 查看查找、无匹配和分组候选，键盘选中已有线程后查看问答快照，关闭预览恢复焦点，移除卡片回到输入框。用剪贴板和拖放的测试事件添加 PNG 和多份文件，检查实际原件预览、卡片恢复和读取失败后单独重试。`/` 先展示应用命令，扩展结果到达后保留当前选项，并实测旁聊入口。覆盖浅色 1240×820 和深色 760×585、130% 界面缩放。已发引用摘要由 V08 验收。
- **复跑**。运行 `node scripts/verify-materials-ui.cjs --screenshots`，输出到 `build/visual-v06/`。夹具控制一次文件读取失败及扩展查询返回时机，附件解析与保存使用实际 IPC。[验收脚本](../scripts/verify-materials-ui.cjs)

<a id="visual-v07"></a>

## V07 对话流、滚动与消息操作验收

- **参考实见**。Windows 26.1123.13983.0 随包 macOS 演示第 6 至 10 秒可见右侧提问、左侧回答、底部续写区和回答下方的紧凑工具。Windows 安装资源中 `--thread-content-max-width`、`chatgptConversations.regenerate.previous`、`codex.userMessage.cancelEditMessage` 及回到底部控件资源印证阅读宽度、版本和编辑入口。个人 Windows 登录窗口的日期分隔、滚动阈值和高亮时长未实见。
- **CogniX 实测**。从独立档案发送首句，再打开 12 轮、两天的工作日志。用官方 Codex 接入本机可控端点，分段收到回复时保留旧段落的位置。按键或点击回到底部后恢复跟随。另核对在上方阅读时停止、切换对话再回来、重试和编辑产生的版本、版本按钮焦点、分支预览，以及从旁聊返回并高亮原回答。实测包括浅色宽窗和深色窄窗的 130% 字号及减少动效。
- **复跑**。运行 `node scripts/verify-thread-view.cjs --screenshots`，预览位于 `build/visual-v07/`。对没有可用时间记录的旧消息，继续展示原有内容。实体读屏和个人在线账号不在本项夹具范围。[验收脚本](../scripts/verify-thread-view.cjs)

<a id="visual-v08"></a>

## V08 回答正文、引用与内嵌结果验收

- **参考实见**。本机 Windows 26.1123.13983.0 随包的 macOS 演示第 9 至 12 秒可见已发送的网页缩略卡及回答正文。Windows 安装资源另含 `--markdown-line-height`、`--markdown-wide-block-max-width`、`--color-token-text-code-block-background` 和 `--citation-badge-background`。个人 Windows 登录档案中的来源浮层、线上卡片加载、表格和公式样本未实见。
- **CogniX 实测**。在独立 Electron 档案的同一条长回答内核对分级标题、列表、引文、宽表、代码、LaTeX 公式和本轮 PNG。核对 Tab 聚焦、鼠标悬停、关闭浮层、原始代码复制、已发线程快照和文件打开。成果读取经过现有 IPC 并覆盖加载、成功和磁盘文件移动后的占位。预览关闭时核对触发控件及其相对滚动位置。测试覆盖浅色 1240×820 和深色 760×600、130% 字号。
- **复跑**。运行 `node scripts/verify-answer-results.cjs --visual`，预览位于 `build/visual-v08/`。夹具经 Rust 桥接生成本地结果，系统打开和对话框在测试中记录调用。在线来源生成、真实托管和实体读屏不在本项验收范围。[验收脚本](../scripts/verify-answer-results.cjs)

<a id="visual-v09"></a>

## V09 菜单、弹层、命令面板与即时反馈验收

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的中文菜单资源包含工具提示字段，随包 WebView 样式含子菜单、浮层、工具提示、通知和模态框。CogniX 改造前的线程操作参照 V03 的实机「管理对话」画面，当时置顶、归档和分组集中在居中表单里。线上账号界面和系统通知中心未复验。
- **CogniX 实测**。在隔离 Electron 档案核对窗口边缘的提示、右键菜单、分组子菜单和输入选择器。浅色 1240×820 内容区的右键菜单向上避让，子菜单向右展开。深色 740×610 内容区、130% 界面缩放下，分组菜单向左缩窄，两级菜单保持可见。方向键和两次 Esc 可依次回到父项和对话，第三次关闭窄窗侧栏并归还焦点。另验收命令查询、键盘选中、背景点击、归档通知悬停或聚焦期间保留，以及消退后从「已归档」找回对话。
- **复跑**。执行 `node scripts/verify-surfaces.cjs --screenshots`。预览输出到 `build/visual-v09/`，含工具提示、两级菜单、命令面板、归档反馈和窄窗选择器。[验收脚本](../scripts/verify-surfaces.cjs)

<a id="visual-v10"></a>

## V10 搜索、项目、Space 与资料库验收

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的 `webview.asar` 包含 `searchThreads`、`searchResultsTitle`、`projectWorkspaceRoots`、`space.library.selectPage` 和 `library.emptyTrash.title`。这些资源用于核对搜索、项目、Space 和回收站的入口与状态。账号内的分组顺序、共享项目和云端资料库实际画面未查看。改造前的 CogniX 用独立 Electron 档案截取了平铺搜索、项目和资料库实图。
- **CogniX 实测**。在浅色 1240×820 内容区搜索重复关键词，分别核对项目与普通对话、当前对话、置顶、归档和命中片段。用方向键浏览，再用 Enter 定位到归档回答内的第二处匹配。项目资料按名称排序，筛到零项后清除筛选并回到原列表，再打开指定文件。Space 按标题筛选，打开后核对页面正文。
- **资料与窄窗**。资料库切换文件夹与收藏，预览指定资料，并从面包屑回到当前范围。键盘选中资料后保留焦点。深色 740×610 内容区、130% 缩放下将两份资料移入回收站，再选择并恢复这两份，原有回收站记录及收藏状态保持可见。另检查同尺寸下的项目和搜索。复跑 `node scripts/verify-collections.cjs --screenshots`，预览输出到 `build/visual-v10/`。[验收脚本](../scripts/verify-collections.cjs)

<a id="visual-v11"></a>

## V11 成果预览、文档编辑与画布验收

- **参考证据**。已核对本机 ChatGPT 26.1123.13983.0 的 `webview.asar`。其中 `artifactTab.docx.showRedlines`、`artifactTab.docx.hideRedlines` 和 `artifactReviewBar.moveToolbar` 印证了修订显示入口和选区工具条。账号内 DOCX 红线、在线协作文稿和服务端画布局部状态未取样。CogniX 改造前的并排成果画面使用前序的隔离 Electron 实图对照。
- **CogniX 实测**。在浅色 1240×820 窗口从本轮成果打开 Markdown，查看本机评论，放大到 150% 后在分屏与全宽间切换。编辑副本时打开选区批注、替换原文、撤销、查看旧版并恢复到草稿。未保存时，按 Esc 或返回成果均可先继续编辑。关闭成果预览后焦点回到原回答中的链接。
- **缩放与画布**。在深色 740×610 窗口使用 130% 界面字号，再将文稿或白板放大到 150%。文稿可在编辑和预览间切换，保存入口保持可见。白板实测画笔、便笺、方向键横滚、撤销与重做、未保存提示，以及保存后重启。V11 复用 Space 的本地文本修改和历史版本，DOCX 文件仍显示提取文本。复跑 `node scripts/verify-answer-results.cjs --document-workspace` 与 `node scripts/verify-page-edits.cjs --visual`，截图在 `build/visual-v11/`。[成果验收](../scripts/verify-answer-results.cjs) · [文稿与白板验收](../scripts/verify-page-edits.cjs)

<a id="visual-v12"></a>

## V12 运行过程、工具活动与审批验收

- **Windows 实机复验**。原 0.23.0 的子任务统一使用叠层图标，在运行记录中逐条展开。新版使用 Codex 原生子智能体身份，将多次派发、等待、关闭得到的状态归到同一个身份。回复旁可查看运行、完成、失败和停止的数量，按 Enter 打开明细，按 Esc 返回摘要。实测使用原生 Codex 连接隔离的回环模型服务，捕捉到同一成员由「运行中」切至「完成」。另用正常存档入口检查多项结果、超出四个图标和窄窗浅色主题。

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的 `webview.asar` 可查到 `localConversation.agentActivity.runningCommand`、`approvalRequestCard.allowOnce`、`approvalRequestCard.deny` 和逐题追问的前后导航。Windows 登录档案中的实时审批、账号限定工具、等待动画和精确尺寸未取样。调整前的 CogniX 使用独立档案截取实际审批画面，当时工具输出和审批正文同时展开。
- **CogniX 实测**。在浅色 1240×820 内容区，用真实 Codex 和本机受控模型端点验证运行计时、等待审批、用键盘折叠及展开详情、单次允许和拒绝。决定后隐藏审批控件，保留决定与命令内容。完成后可单独展开子任务输出，失败时保留以往步骤与错误原因。停止等待中的请求后显示「已失效」，重启仍可回看请求。
- **追问与兼容**。深色 740×610 内容区、130% 缩放下，实测两道原生追问前后切换、保留答案并统一提交，按 Esc 回到消息入口。另回归 Qwen 排队、停止后恢复，以及 Step Code 原生确认、输入、编辑和取消。模型请求连接本机端点，实际 Windows 通知只验证派发调用。
- **复跑**。执行 `node scripts/verify-task-runs.cjs --visual` 与 `node scripts/verify-step-interactions.cjs --desktop`。运行、审批、决定、窄窗追问、子任务、停止与失败画面输出到 `build/visual-v12/`。[任务与审批验收](../scripts/verify-task-runs.cjs) · [Step 交互验收](../scripts/verify-step-interactions.cjs)

<a id="visual-v13"></a>

## V13 代码工作区、终端与差异审阅

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的 `webview.asar` 包含 `thread.sidePanel.diffTab`、`thread.sidePanel.newTab.terminal.title`、`files.diff.navigateChanges`、`codex.review.expandOrCollapseDiffMenu.collapse` 和 `code.diffComment.addToReview`。可核对客户端有终端、差异行导航、折叠和评论入口。登录档案的活动工作区、线上 PR 评论状态和精确布局未取样。改造前的 CogniX 用临时仓库从真实 Electron 窗口截取了纵向排列的 Git 面板。
- **CogniX 交付**。文件视图和 Git 列表分栏，支持鼠标拖动及方向键调整，窄窗自动改为上下。Git 与轮次审阅区分旧、新行号和增删，按差异块折叠。文件与 Git 能往返已显示的同一工作文件行。提交区保留原有暂存文件勾选，冲突单列并提供文件和终端入口。行内批注支持 Esc 回到触发位置。终端独立显示会话、状态和操作，并跟随深浅主题。
- **复跑**。运行 `node scripts/verify-workspace-git.cjs --visual`、`node scripts/verify-workspace-review.cjs --visual`、`node scripts/verify-workspace-files.cjs` 和 `node scripts/verify-workspace-terminal.cjs`。前两项在 `build/visual-v13/` 输出实机预览。编辑器缓冲区用可控夹具模拟，验证写入磁盘前后两种预览状态。GitHub 登录后的 PR 检查、真实 WSL 发行版及上游在线评论需相应账号或环境。[Git 与视觉验收](../scripts/verify-workspace-git.cjs) · [轮次审阅](../scripts/verify-workspace-review.cjs)

<a id="visual-v14"></a>

## V14 浏览器、网页引用与研究阅读

- **参考画面与资源**。查看了本机 ChatGPT 26.1123.13983.0 安装包内的 `browser-preview.15adb50108.webp`，可辨认独立标签条、同一行的导航按钮与地址栏。`334728.54c7a8a753.js` 包含 `browserTab`、`browserPanel`。`898327.ac6199d03c.js` 包含 `browserTab`、`sourceList`，另有 `deep-research` 资源。登录账号下的真实线上深度研究、权限弹层和精确窗口尺寸未取样。旧版 CogniX 的地址栏和权限面板来自独立 Electron 档案实图。
- **浏览器实测**。在可控本机网页验证加载提示、成功后可引用、断开后显示可重试状态及重试成功。选文与批注可加入原聊天。打开和收起权限栏、在两个标签间切换时保留原网页滚动位置。关闭权限栏会归还焦点，标签可用 Home、End 与方向键导航，在网页内按 `Ctrl+L` 可回到地址栏。验证浅色及深色 130% 窄窗下工具栏、权限栏和实际网页区域对齐。
- **研究实测**。使用随包 Codex 和本机测试端点。报告显示进行中，完成后更新为正文、活动与来源。宽窗右侧分开列出回答链接和发送时的快照，740×610 内容区在 130% 缩放下可跳到文末来源。用键盘打开历史快照并按 Esc 返回，保留原按钮和报告滚动位置。打开当前网页复用相应标签，并在聊天窗保留报告。测试还验证网页变化后旧快照保持原文，以及跨档案迁移后权限仍需重新授权。线上账号研究效果和真实站点授权体验另需对应环境。
- **复跑**。执行 `node scripts/verify-browser.cjs --visual` 和 `node scripts/verify-research.cjs --visual`，截图输出到 `build/visual-v14/`。[浏览器验收](../scripts/verify-browser.cjs) · [研究与来源验收](../scripts/verify-research.cjs)

<a id="visual-v15"></a>

## V15 图片、语音与实时通话

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的 `webview.asar` 包含 `imagegen.request.sending`、`imageGeneration.error`、`dictation.setup.demo.listening` 和 `realtimeVoice.launch.microphonePermissionDenied`，`app.asar` 含 `realtimeVoice.endCall` 与 `realtimeVoice.toggleMicrophoneMute`。据此核对状态和操作入口。改造前 CogniX 的生成中、失败、录音和通话面板均取自独立 Electron 实图。参考应用的登录档案、地区限定模型、插件音色和设备控件的实际画面未取样。
- **图片实测**。用本机测试端点验证按尺寸显示生成占位、HTTP 403、取消和重试。结果可打开侧栏查看器并缩放到 150%，关闭后焦点回到原图。深色 740×610、130% 界面字号下，编辑器预览了刚生成的参考图，确认按钮保持可见。另回归生成文件的真实字节、变体、保存到资料库、加入草稿、重启和单聊备份恢复。
- **语音实测**。使用 Chromium 虚拟麦克风、Windows 合成语音和本机 WebRTC 对端。覆盖连接、聆听、检测到发言、开始播放、静音、打断、结束、设备不可用和权限拒绝。活动图案反映录音或 WebRTC 事件。深色 130% 窄窗下，Esc 将焦点归还输入栏的媒体按钮，转写失败后键盘可重试同一段录音。360×310 Mini 的媒体入口、开始通话和焦点归还也通过检查。另回归转写加入草稿、Windows 本地朗读、挂断释放设备及网页隔离。真实设备与线上供应商的声学效果需另行验证。
- **复跑**。在独立档案运行以下三个脚本并加上 `--visual`，同时输出 `build/visual-v15/` 实机截图。此前的基线可用 `--baseline` 模式采集。[图像](../scripts/verify-media-images.cjs) · [听写与朗读](../scripts/verify-media-speech.cjs) · [实时语音](../scripts/verify-media-realtime.cjs)

<a id="visual-v16"></a>

## V16 应用、扩展、技能与助手目录

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的 `webview.asar` 包含 `plugins.category.marketplace`、`plugins.detail.breadcrumb.root`、`plugins.detail.requiredAppUnavailableExplanation`、`plugins.install.connectorUnavailable`、`plugins.detail.disabledByAdminButton` 和 `skills.appsPage.marketplace.loadError.retry`。它们用于核对分类、详情返回、授权依赖、禁用和重试等入口。Windows 当前登录账号里的在线目录和服务端画面未取样。目录资格、管理员策略、地区、账号套餐及插件自身连接要求取决于参考应用和提供方。本项未使用额外设备。
- **CogniX 实测**。使用独立档案先采集改造前的目录、安装确认和窄窗连接详情。随后在浅色 1240×820 验证分类、搜索、权限清单和未安装、安装中、失败、原地重试。在深色 740×610、130% 界面字号下，详情独立显示，主操作随状态切换，并验证需要连接、就绪、停用。进入详情、返回目录、刷新或切换预设后核对选择和筛选。键盘确认、取消、失败和返回分别检查焦点。视觉状态由本机夹具经既有扩展 IPC 提供。
- **相邻流程与复跑**。运行 `node scripts/verify-extension-directory.cjs --visual`，输出位于 `build/visual-v16/`。另通过原有 MCP、斜杠菜单和预设验收，以及真实 Gemini、Qwen 工作区助手的权限审阅与委派验收。安装结果若报告额外的插件账号连接要求，当前目录展示原生提示。线上插件安装、账号授权后续页面与组织级策略未实测。[V16 视觉验收](../scripts/verify-extension-directory.cjs) · [扩展与预设](../scripts/verify-extensions.cjs) · [工作区助手](../scripts/verify-native-assistants-ui.cjs)

<a id="visual-v17"></a>

## V17 收件箱、任务中心与计划管理

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的 `webview.asar` 包含 `inbox.emptyDescription`、`inbox.automations.search`、`inbox.automations.statusFilter.paused`、`inbox.automations.nextRun.none`、`inbox.automations.updateError` 和 `automations.runs.empty`，可据此核对入口和状态。参考应用的在线收件箱、云计划及团队历史需要相应账号与服务权限，地区可用性和插件状态未核实。Windows 解锁触发需要相应设备和系统会话。独立 CogniX 档案已采集改造前的收件箱、每周编辑器和计划详情实图。
- **CogniX 实测**。浅色 1240×820 中，从空列表进入有真实待审批事项的列表。用键盘打开运行、按 Esc 返回并检查选中筛选与运行行焦点。处理请求后返回，焦点回到原筛选，运行可在「已结束」找到。在深色 740×610、130% 界面字号下测试单次与每周字段切换，提交无效时区后检查错误、焦点和原表单，再改正保存。暂停与启用会更新状态筛选和下次执行，手动执行记录可以打开原回答。任务借助官方 Codex 和本机受控端点，审批卡沿用 V12。
- **复跑**。执行 `node scripts/verify-task-center.cjs --visual`，截图位于 `build/visual-v17/`。计划定时、恢复、供应商变化和签名 Webhook 可使用原有测试复跑。解锁验收使用 Electron 模拟系统事件，物理锁屏、休眠和参考应用线上账号需另行验证。[V17 界面验收](../scripts/verify-task-center.cjs) · [计划验收](../scripts/verify-schedules.cjs) · [Webhook 验收](../scripts/verify-schedule-webhook.cjs)

<a id="visual-v18"></a>

## V18 设置、账号与连接表单

- **参考证据**。本机 ChatGPT 26.1123.13983.0 的附带演示实见侧栏底部设置入口。Windows 包的 `codex.commandMenuTitle.settings`、`codex.commandMenuTitle.logOut`、`settings.account.plan.help`、`settings.appearance.customAccent.syncError`、`settings.dataControls.archivedChats.deleteError` 和 `settings.general.openLinkInTargetPreference.saveError` 提供设置、退出及保存状态的入口线索。登录后参考客户端的具体画面、真实套餐额度、组织权限、地区和插件条件未采样。Windows 原生高对比度主题与实际读屏设备需另验。
- **CogniX 设置与供应商实测**。独立 Electron 档案的浅色宽窗为 1240×800、100%。用键盘切换分类，核对当前分类和目标标题焦点。修改通知开关并保存，再输入无效快捷键，检查错误可见。供应商表单验证不允许的 API 地址、协议对应的请求地址、目录 401、修复密钥后查找和选择模型，以及保存后密钥留空、ID 只读和当前项焦点。深色窄窗为 750×590、130%，检查供应商、隐私开关、更新失败后重试、匿名诊断和返回设置焦点。保存后可从 V05 的选择器区分两个供应商的同名模型。「配置聊天连接」另用官方 Codex 对本机测试端点实际发出消息。
- **CogniX 账号与数据实测**。使用真实回环监听器模拟授权拒绝并验证取消。本机合成授权夹具验证登录成功、模型刷新、重新授权、取消和确认断开、当前账号徽标和 Esc 关闭菜单。现有 ChatGPT 应用授权的未知额度照实显示。数值及重置时间使用专用渲染夹具验证。更新失败和恢复使用受控响应，诊断使用真实本地检查。独立档案另回归导出、导入、恢复和重启。深色高对比度下抽测主题选择框，文字与背景对比度达到 7:1。套餐权益、远端撤销和付费余额仍需对应账号验证。
- **复跑**。在现有 Electron 运行时，使用 `node scripts/verify-settings-ui.cjs --visual` 和 `node scripts/verify-chatgpt.cjs --visual`。实机截图位于 `build/visual-v18/`。首次连接和隐私数据保留各自的回归命令。[V18 设置与表单](../scripts/verify-settings-ui.cjs) · [账号验收](../scripts/verify-chatgpt.cjs) · [首次连接](../scripts/verify-first-connection.cjs) · [隐私与数据](../scripts/verify-privacy-data.cjs)

<a id="visual-v19"></a>

## V19 分享、协作、设备与远程连接

- **参考画面与资源**。本机 Windows ChatGPT 26.1123.13983.0 的配对配图 `remote-control-authorization-dialog-artwork.fedcaab624.png` 和 `dialog-artwork-ssh-remote-control-allow.5e062bcfcd.png` 展示电脑与远端设备的关系。它们是安装包插图。包内界面资源 `chatgptConversations.shareDialog.copyLink`、`chatgptConversations.shareDialog.shareCopyFailed`、`librarySharing.collaborators.confirmTitle`、`settings.remoteConnections.authorizationDialog.heading.windows` 和 `settings.remoteConnections.connect.error` 印证分享反馈、角色确认和连接失败入口。当前登录档案、参考应用的共享策略、地区、组织及插件条件未实测。
- **CogniX 分享与协作**。发布前分别勾选内容、展开预览。发布后在共享权限区区分成员链接、浏览器链接与一次性邀请。用隔离 Electron 档案实际发布和撤销回环分享，浏览器只取得已勾选的内容。剪贴板用夹具验证写入值和失败时的手动复制路径。测试通过角色菜单保存权限，再用另一修改制造权限版本冲突，核对焦点、失败反馈、未保存的选择及刷新后的权限。头像由已知成员名称生成。
- **CogniX 配对与远程连接**。两份隔离档案在同一台 Windows 机器经回环配对。实测错误码、等待确认、按权限配对、已连接、Codex 真实运行、忙碌、主动断开、重新连接和主机不可达。重连后继续刷新可见任务。主机列表只将已登记设备标为「已配对」。远端模型使用受控测试端点；SSH 隧道、公网 HTTPS、物理第二台设备与线上认证需相应环境验证。
- **复跑**。在现有 Electron 运行时执行 `node scripts/verify-collaboration.cjs --visual` 和 `node scripts/verify-remote.cjs --visual`。窗口覆盖浅色宽窗和深色 130% 窄窗，截图位于 `build/visual-v19/`。预览隐藏测试链接和配对码。原有分享的权限继承与撤销、聊天同步、历史冲突、远程交接与撤销也在两脚本中回归。[分享与协作验收](../scripts/verify-collaboration.cjs) · [远程设备验收](../scripts/verify-remote.cjs)

<a id="visual-v20"></a>

## V20 Quick Chat、Mini 与系统入口

- **参考证据**。本机 Windows ChatGPT 26.1123.13983.0 的 `webview.asar` 中，`quickChat.emptyState.recentChats`、`quickChat.dock.dragHint`、`quickChat.dock.openTab` 和 `quickChat.openCompletedResponse` 印证最近对话、拖动提示、打开标签和查看回复的入口。核对范围为安装资源。个人登录档案中对应的小窗、通知外观与账号、地区或插件相关的可用条件未采样。CogniX 改造前的两种小窗取自本机隔离 Electron 档案。
- **CogniX 实测**。浅色 Quick Chat 可通过托盘打开，键盘可浏览最近对话并用 Esc 还原焦点。两份独立草稿在失焦、切换和再打开后可找回。Mini 的停靠菜单支持左右边缘，拖动结束使用实际窗口坐标和受控 Electron 事件验收。缩放窗口或切换到 Quick Chat 会保持停靠侧。深色 Mini 在 378×310 内容区、130% 缩放下可见最近对话、停靠、模式切换、回主窗、输入和发送。回主窗后恢复同一段对话、原草稿和输入焦点。桌面伙伴支持高对比度、减少动效、Enter 唤起及 Shift+F10 菜单。
- **系统验证边界**。隔离档案使用真实托盘菜单和官方 Codex 接入本机受控端点。后台任务完成后验证了托盘通知内容，通过托盘点击事件回到对应聊天。Windows 通知中心的「打开对话」已核对生成的协议路由，实际系统弹出与用户点击未实测。Win32 探针核对了 Mini 的原生置顶位、与普通窗重叠时的层叠顺序，以及五次被动操作均保留原前台 HWND。普通测试窗未取得系统前台，物理鼠标拖停靠、全局热键和普通应用之间的焦点交接需在交互桌面复验。通知要启用任务通知，并受 Windows 通知设置影响。
- **复跑**。执行 `node scripts/verify-compact-surfaces.cjs --visual`，实机截图在 `build/visual-v20/`。相邻的跨窗附件、回复完成和官方 CLI 续聊用 `node scripts/verify-quick-chat.cjs --desktop-entry`。`node scripts/verify-mini-windows.cjs` 核对 Win32 置顶及前台，无法完整观察交互桌面时以退出码 2 标识。[小窗和系统入口](../scripts/verify-compact-surfaces.cjs) · [跨窗回归](../scripts/verify-quick-chat.cjs) · [Win32 探针](../scripts/verify-mini-windows.cjs)
- **基线复核**。通用外观脚本在本项与前一版 `7b37dd4` 均停于主窗 Shift+F6 的输入框外轮廓断言。V20 自身通过小窗菜单焦点和轮廓、主窗口输入焦点回交、窄窗及缩放验收。[通用外观脚本](../scripts/verify-preference-appearance.cjs)

<a id="visual-v21"></a>

## V21 学习与其他条件专用界面

- **参考证据**。本机 Windows ChatGPT 26.1123.13983.0 的 `webview.asar` 可核对 `chatgpt.flashcards.study.card.button.flip`、`chatgpt.flashcards.study.card.side.front`、`chatgpt.flashcards.study.card.side.back` 和 `chatgpt.flashcards.study.controls.button.shuffle`。另有 `quizAnswer` 和测验继续、保存失败入口，以及受管理的学习模式设置资源。以上来自安装包。参考客户端的登录后卡面、在线学习与组织或家庭策略未采样。
- **CogniX 学习实测**。独立档案先用 V20 基线 `1dd629a` 采集改造前卡面、选项和成绩。新版在浅色 1160×780、100% 下，从官方 Codex 及本机受控网关的文字回复进入编辑，检查闪卡翻面、判断、洗牌和只重试未记住的卡。测验支持键盘选项，提交后标明结果、所选错误答案与正确答案。确认「下一题」才换题，完成后进入逐题成绩和错题重练。保存失败可重试，跨窗冲突打开已保存进度。从 V10 资料库恢复以及 V07 回答入口的关闭焦点均在隔离档案核对。深色 748×580、130% 验证继续答题和成绩，无横向溢出。

| 条件界面 | ChatGPT 安装资源证据 | CogniX 本机样本验收与条件 |
| --- | --- | --- |
| 商品轮播 | `ProductCarousel.dil.tsx`、`chatgpt.contentReferences.productCarousel.next` | 本机样本切换两件商品，核对首尾禁用和焦点。线上由搜索账号、商家数据和地区决定，商品与购买流程未实测。 |
| 行情图 | `StockChart.dil.tsx` | 本机样本在合成趋势与空数据之间切换。线上数据源、刷新时间及插件权限未验。 |
| 航班卡 | `FlightCard.dil.tsx` | 本机样本展开行程，展示暂无实时数据。实际航班服务、实时状态、插件和跳转未验。 |
| 健康引导与设备控制 | `HealthOnboarding`、Apple Health 图标、Health Connect 资源、`settings.chatGpt.personalization.recordMode.reference` | 本机样本可展开连接条件，设备断开时操作禁用。服务开放地区、符合条件的账号、移动平台连接、实际设备授权与专属硬件功能未验。 |

- **复跑**。运行 `node scripts/verify-study.cjs --visual`，现有 Electron 会输出 `build/visual-v21/` 下的画面。专用卡样本由 CogniX 内置浏览器经回环地址打开，验证后关闭并回到原聊天。样本仅用于验收，无厂商连接与线上数据。[学习及条件样本验收](../scripts/verify-study.cjs) · [本机条件样本](../scripts/study-special-fixture.html)

## 跨部分验收

| 连续场景 | 每个部分负责的画面 |
| --- | --- |
| 新对话中选择 harness 和模型，引用一个历史线程并发送 | V04 首页 → V05 选择器 → V06 `@` 候选和草稿标签 → V07 消息出现 → V08 已发引用及回看入口 |
| 从回答中的来源或成果进入右栏，拖动分隔线，最后返回原文 | V08 来源或成果卡 → V11 文稿或 V14 网页 → V02 分屏、独立标签或还原 → V07 返回原消息 |
| 在收件箱打开一个正在运行的任务并处理审批 | V17 待办与详情 → V12 等待、决定和结果 → V09 即时反馈 → V17 回到原列表 |
| 小窗中开始一段带附件的对话，再送回主窗口 | V20 小窗与停靠 → V06 缩略图 → V05 发送 → V02 主窗接收 → V07 阅读与继续输入 |
| 添加一个供应商后，在窄窗里选择同名模型 | V18 地址、协议、模型列表与表单反馈 → V05 区分 harness、供应商及模型 → V01 长文字、悬停和焦点的可读性 |

每部分验收时记录**入口、起始画面、操作、过渡、结束画面和返回位置**。常用界面取宽窗与窄窗、浅色与深色的对照。对适用的控件检查鼠标与键盘、焦点可见、加载或空态、错误与重试。遇到动效，记录出现与消失顺序、滚动和焦点是否意外跳动。颜色、尺寸与动效时长在取样时一并记录主题、缩放与窗口大小。

## 0.23.0 Windows 便携版联合验收

- 在同一便携版、独立档案中复跑了主题与焦点、窗口和分栏、输入区、`@` 引用、回答与成果、菜单、浏览器、协作、小窗和学习十组 Electron 验收。覆盖深浅主题、窄窗、130% 缩放、减少动效、按键关闭后回到触发项，以及官方 Codex 连接本机测试端点的收发。
- 高对比度控件直接切换调色板。输入框使用一个外框。焦点描边按屏幕像素验证，窗口尺寸检查容纳 Windows 在 DPI 转换时的取整。主窗和 Mini 均通过复验。
- `npm test` 通过 289 项 Node 测试和 4 项 Rust 测试。Windows x64 ZIP 通过 CRC 检查，内含 Codex 0.117.0、Gemini CLI 0.71.1、Qwen Code 0.28.6、Step Code 0.1.8 及 Rust 桥接。仓库首页预览来自该便携版的隔离档案。[实机首页](preview.png)
- 当前登录账号的 ChatGPT 窗口、上游付费或条件页面、物理音视频设备、跨应用焦点交接、系统通知中心实点和公网协作仍需对应环境。商品、行情、航班、健康和设备条件在 V21 使用本机示例验收。

## 本机资源复核线索

| 可复查位置或短键 | 可印证的界面 |
| --- | --- |
| `app.asar/native-menu-locales/zh-CN.json`，`webview/detached-window.html`，`appShell.tabs.dragNewWindowCue`，`threadWorkspace.tab.restoreSplitView` | 原生菜单、拖出标签、独立窗口与恢复分屏 |
| `composer.atMentionList.chats.loading`，`composer.atMentionList.filesAndChats.emptyQuery`，`chatgptConversations.modelPicker.ariaLabel` | 线程候选、加载和空查询、模型入口 |
| `chatgpt.citation.hover.nextSource`，`artifactTab.docx.showRedlines`，`artifactReviewBar.moveToolbar` | 引用浮层、修订显示与选区工具条 |
| `localConversation.agentActivity.runningCommand`，`approvalRequestCard.allowOnce`，`requestInputPanel.nextQuestion` | 运行状态、审批与多步追问 |
| `thread.sidePanel.diffTab`，`files.diff.navigateChanges`，`code.diffComment.addToReview` | 代码文件差异、定位和行内评论 |
| `composer.realtime.mute.aria`，`composer.realtime.ending`，`plugins.installModal.installing`，`inbox.automations.search` | 通话控件、扩展安装和收件箱搜索 |
| `codex.sharedSnapshot.shareDialog.copyFailed`，`settings.remoteControlConnections.details.lastSeen`，`quickChat.dock.openInRightPanel` | 分享失败、设备信息、小窗与主界面的衔接 |

随包的 `onboarding-open-sidebar-*` 和 `onboarding-pin-menu-*` 图片展示浏览器扩展工具栏及置顶引导，其画面归入扩展引导。商城、健康、组织和硬件专属资源的出现条件保存在原功能总表。[专项记录](desktop-feature-map.md#part-18)
