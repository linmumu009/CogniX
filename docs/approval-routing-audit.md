# CogniX 0.46.0 的批准、模型切换与文件操作核查

本次核查基于 [v0.46.0](https://github.com/linmumu009/CogniX/tree/v0.46.0)。结论适用于普通本机聊天。附件、临时聊天、托管策略和登录方式可能进一步限制选项。后续实现见 [0.47.0 使用说明](user-guide.md#运行中的批准与文件操作)。

## 1. 八个智能体能开放到哪一档

批准策略决定哪些工具调用会询问用户。沙箱决定工具能访问的文件、网络等资源。两者都会受操作系统和组织策略约束。菜单应说明实际改变的范围，避免把自动审核、免逐次批准和扩大读写范围混为一谈。

| 智能体 | 原生机制与核查样本 | CogniX 0.46.0 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/agent-approvals-security/) | 沙箱与批准分别设置。核对 0.178.0 的接入配置 | 已接完全访问，其他可选项依版本而定 |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/docs/subsystems/permission-presets.zh.md) | 原生权限预设组合沙箱和批准。查阅 0.3.0-rc.2、rc.4 源码 | 0.2.3-alpha.3、0.3.0-rc.2 已接完全访问。rc.4 不在该版批准表内 |
| [Claude Code](https://code.claude.com/docs/en/permission-modes) | 2.1.345、2.1.348、2.1.352 有 `bypassPermissions`。它和 `auto`、`acceptEdits` 分别处理 | 2.1.345、2.1.348 只接请求批准、自动批准编辑、计划。2.1.352 仅请求批准 |
| [Qwen Code](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/approval-mode.md) | 0.x 有 YOLO，1.0.0-preview.2 有独立的跳过批准模式 | 0.x 未接 YOLO，1.0.0-preview.2 已接完全访问 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/v0.74.0/packages/cli/src/acp/acpUtils.ts#L281) | 0.74.0、0.75.0-preview.0 有 YOLO | 自动编辑、计划等随版本可用，未接 YOLO |
| [ZCode](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/core/src/permission/service.ts#L145-L160) | 产品 v4.0.0，CLI 0.18.0。有 guarded 和 yolo，前者对危险命令可保留单次询问 | 只映射 build、edit、plan |
| [Step Code](https://github.com/stepfun-ai/Step-Code/blob/e1f1f19b2c7196061e989a02bac79f3bef026e60/packages/coding-agent/src/step/permissions.ts#L256-L258) | 0.1.8、0.2.0、0.2.1 可识别权限预设。完整访问有单独风险确认 | 只接确认和自动审核 |
| [Antigravity](https://antigravity.google/docs/ide/extensions/acp/) | 1.5.31 有独立免审启动开关，和终端沙箱分开控制 | 接入执行模式，未接独立免审开关 |

上表综合源码、CLI 帮助及版本配置，未实际开启各家的最高权限。版本表在 [shared/model-capabilities.ts](../shared/model-capabilities.ts#L71)，菜单映射在 [desktop/approval-modes.cjs](../desktop/approval-modes.cjs#L6)。即使 CLI 安装成功，未列入表的版本也可能仅显示请求批准或 CLI 默认。升级适配时应按具体通道确认能力，保留 CLI 原生风险确认，不应把旧的自动批准设置迁移为完全访问。

输入框里的临时选择只影响下一次发送。运行中会显示这轮实际记录的模式，完成后恢复默认。用户可在「桌面设置 → 智能体管理 → CLI 默认批准方式」修改长期偏好。见[单次选择的消费逻辑](../renderer/approval.js#L474)。

## 2. Claude Code 切换到 Codex 为什么会卡住

在 Windows 0.46.0 便携版真实窗口中，使用临时档案，模拟两个已安装的智能体与两条已配置的连接。供应商 A 只启用 Messages 模型 A，供应商 B 只启用 Responses 模型 B。预先把 B 设为 Codex 默认。未向供应商发送对话。

- **有历史的对话**　从 Claude Code 切到 Codex 时，续聊表单仍携带 A，显示不兼容，模型选择栏隐藏。此时在「模型连接」先选 B，模型 B 随即出现。点击「带上文字继续」成功创建 Codex 对话，保留草稿，原对话仍为 A。
- **空白对话**　智能体已切为 Codex，但原连接暂时残留。点击提示旁的「选择模型」可直接选择 B。
- **没有目标协议连接**　移除 B 后，续聊表单仅剩原生 CLI 配置和禁用的旧连接。沿用 CLI 配置要求该 CLI 已独立配置。需添加 API 时应直接给出入口。目前可退出弹窗，从「桌面设置 → 模型设置」补充连接。

[切换逻辑](../renderer/app.js#L279)只在同一供应商下查找替代连接，找不到就返回旧配置。复制的供应商具有独立身份。与此同时，[输入框模型菜单](../renderer/chat-model-picker.js#L291)仍按当前智能体判断是否可选，[续聊表单](../renderer/provider-settings.js#L235)保留失效占位项。

建议在一个选择窗口里预选目标智能体，按它的协议能力列出所有供应商。显示兼容的上次选择或已指定默认值，不兼容项置灰并标明原因。无可用连接时可直接新增。跨供应商需用户确认后再应用，避免把历史发往未选择的服务。取消时保留原对话、模型、草稿和附件，不改动已保存的密钥或协议。

## 3. 什么时候应该出现「始终允许」

在 Windows 的隔离目录中，用真实 Claude Code 2.1.345 和 2.1.352、临时样本文件和本机模拟 Messages 服务，按 [CogniX 的流式参数](../native/src/main.rs#L417)检查原生请求。以下是两版一致的结果。测试没有修改长期授权，未在原 Mac 上读取原请求。

| 模式与测试动作 | 原生 CLI 的结果 |
| --- | --- |
| 自动批准编辑，`cp -n` 复制后接 `&& ls -la` | 请求批准，两个版本都返回空的 `permission_suggestions`。精简和增强工具模式一致 |
| 自动批准编辑，单独执行带 `-n` 的复制 | 仍须确认。两个版本的原因字段都指向复制选项的检查 |
| 自动批准编辑，普通复制，分别附加和不附加目录列表 | 两种均直接完成。对照实验用于定位原因。实际工作中应保留防覆盖保护 |
| 请求批准，同样的带选项复制和目录列表 | 提出了精确命令规则和会话模式变更。两类建议作用不同 |
| 请求批准，`npm run build` | 提议本地持久规则 `npm run *`，匹配范围比这一次命令更宽。测试拒绝了执行 |

[Claude 官方批准协议](https://code.claude.com/docs/en/agent-sdk/user-input)允许返回匹配规则。[现有适配器](../desktop/claude-turn.cjs#L136)只提供一次性决定，[回包](../desktop/claude-turn.cjs#L225)没有传递用户选择的规则。即使有建议也无法保存。接入时应展示精确匹配范围、目的地和有效期，核对是否禁止保存，验证当前设置来源和重启后是否真正生效。不能把添加目录、修改模式等同于保存命令规则。

- **Codex**　已有[会话级选项映射](../desktop/codex-interaction.cjs#L9)和[下拉按钮](../renderer/approval.js#L205)，只在请求提供相应决定时展示。
- **DeepSeek Harness**　[0.3.0-rc.2 的 ACP](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/acp/acp/src/index.ts#L156-L175)和 [rc.4](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/acp/acp/src/index.ts#L156-L175)在普通工具请求上只提供允许一次和拒绝，不宜在桌面伪造持久选项。
- **ZCode**　[原生选项](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/bootstrap/src/permission-options.ts#L38-L125)可按具体请求提供项目规则、会话授权或仅本次。会话选项受[协议版本](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/interaction-broker.ts#L105-L136)限制，旧协议会裁掉会话语义。[当前接入](../desktop/zcode-turn.cjs#L187)又只取一次性选项。建议先接入实际下发的项目选项，再验证新版会话协议。强制单次的请求仍只显示一次。

## 4. 任务运行中能否切换

[输入框](../renderer/approval.js#L426)在运行或准备发送时统一清空选择项。[Claude 控制通道](../desktop/claude-turn.cjs#L225)目前也只接受对既有请求的回答。仅启用按钮会造成显示与实际权限不一致。

| 通道 | 实证与限制 | 建议 |
| --- | --- | --- |
| Claude Code | 两个实测版本在等待批准时均确认从 manual 切换为 acceptEdits。旧请求仍单独拒绝，随后同一进程内的普通复制完成。切到 plan 也有确认，但测试环境中后续 Bash 被拒绝，回合非正常结束 | 优先接入[原生运行中切换](https://code.claude.com/docs/en/agent-sdk/permissions)，收到确认后才展示生效。不要预先放开高权限 |
| DeepSeek Harness | [原生客户端](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.2/packages/client/ui-permission-presets/src/client/index.ts#L133-L142)向运行中的会话提交 `/permission`。CogniX 走 ACP，[启动时传递沙箱配置](../native/src/main.rs#L369)。请求批准和仅工作区使用相同底层配置，只有[桌面处理额外请求的方式](../desktop/harness-adapters.cjs#L98)不同 | 先支持这两档之间对后续请求切换。只读和完全访问涉及[原生会话边界](../shared/model-capabilities.ts#L98)，应标明下一轮生效及会话变化，直到可核实实时切换 |
| ZCode | 有 [session/setMode](https://github.com/zai-org/ZCode/blob/v4.0.0/apps/zcode-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts#L3138-L3144)。[当前适配](../desktop/zcode-turn.cjs#L142)在恢复或分支准备阶段调用 | 验证忙时是否接受、回包、项目偏好影响及历史恢复，再开放本轮切换 |

对尚不支持实时生效的通道，允许预选「下一轮」，同时显示本轮实际模式。按窗口、会话和运行 ID 校验变更请求。切换失败、超时或任务已结束时保持真实状态。待批准请求继续单独决定，不能通过切换模式自动同意。

## 5. 文件名、变更卡片与右键菜单

Windows 隔离实验用模拟二进制 DOCX、真实目录监听、内存数据库和渲染函数。文件监听只说明[目录发生变化](../desktop/workspace-review.cjs#L159)。[Claude 工具事件](../desktop/claude-turn.cjs#L63)只显示执行状态，单靠 Bash 命令文本不足以确认谁完成了写入。

| 同一文件名的呈现方式 | 记录为成果 | 正文有可点击链接 |
| --- | --- | --- |
| 仅检测到复制，正文用反引号标注 | 否 | 否 |
| 检测到复制，正文提供显式 Markdown 文件链接 | 是 | 是 |
| 模拟工具明确报告写入，正文用反引号标注 | 是 | 否 |

[成果登记](../desktop/artifacts.cjs#L130)、[正文行内代码](../renderer/markdown.js#L34)和[变更列表](../renderer/tasks.js#L383)是三个环节。建议让正文和变更行共用文件操作入口。把含文档的「代码变更」改为「文件变更」，对仅观察到的修改标为「本轮检测到」，不宣称是智能体创建的。

- 只关联本轮已登记或已核验的文件。路径或文件名必须唯一匹配，重名、越界、失效和不可信目标不直接打开。操作前由主进程按会话、工作区及文件身份复核。
- 点击普通文档时复用[成果预览](../renderer/answer-results.js#L519)。右键提供打开、选择打开方式、在资源管理器或 Finder 中显示、另存为、复制路径。仅文本文件提供复制内容，仅展示已检测到的编辑器。可执行文件不按普通文档直接启动。

## 建议实施顺序与验收

1. 先修跨协议切换。覆盖空白与已有对话、供应商副本、相同模型 ID、无可用连接、取消及草稿保留。
2. 补齐 Claude 等原生权限映射与批准范围。验证用户选择与 CLI 实际生效模式一致，验证单次授权不会扩大到会话或项目。
3. 接入运行中切换与下一轮预选。验证已有待审请求、切换失败、停止重试、不同会话隔离与权限回落。
4. 文件操作可独立并行。用真实 Windows 和 macOS 文档验证路径含空格、中文、同名文件、链接替换和只读目录。

0.46.0 基线的批准菜单、模型能力、跨模型续聊、Codex 交互、ACP、成果与工作区审阅共 7 组 52 项测试通过。上述复现为额外的隔离实验，未使用真实付费模型。macOS 的相同场景、持久规则写入和所有 CLI 的高权限执行未实测。
