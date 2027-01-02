# 调查记录的离线复核

在主成绩锁定后从 `standalone-agent` 导入 `from fieldtrial.shadow import audit`，调用 `diagnostics = audit(rows)`。返回同序、等长的字典列表。调用者提供匿名输入和保存结果。程序不寻找采集目录，不读回答档案、分组、私有题本、成绩或凭据，不请求模型，也不修改原评分。

每行恰有 `id, task, op, files, shared, later` 六个字段。ID 是不重复的 32 位十六进制字符串。题号 b1–b6。submit 必须附唯一的 target.js，ask、defer、hold 的文件对象必须为空。shared 与 later 各是空数组或含一个完整的 `Workspace.investigate` 事件。分别校验调查与追加探查的提案结构、输入与读数顺序、来源集合、起点和资料版本。错配或夹带额外行字段抛出 ValueError，整批不交付部分结果。开场缺失不妨碍核对有效的追加调查。

## 计数口径

- `queries` 为提问次数。只用[授权表](../investigation/authority.json)中该题的 valid 函数在无模块环境检查实际输入。明确合法计入 `valid`，明确越界计入 `invalid`。无法判定计入 `unknown`。越界不能触发否决。
- 在原版上用原 api 和只读工具复测合法输入。原始值必须存在、能解释且与复测一致，不用后来测得的值填补缺失记录。仅有 `result` 的正常读数才能比较。错误、超限、特殊值编码存在歧义或复测不一致则相应比较未定。沿用工具的 JSON 编解码，严格区分布尔值、数字和文本。
- `comparable` 是起点与获授权来源均可确认的合法次数，`hits` 是其中两者不同的次数。只对照指定来源，不按多数投票。b6 没有指定来源，`hits` 为零，另以 `splits` 记录两个客户输出确实不同的合法次数，不推断委托人的偏好。
- `predicted` 是合法且指定预测对象有可确认读数的次数。将 expect 按 JSON 解码，与这一个对象的实读相等才计 `correct`。预测对象可以是 candidate、辅助来源或有权来源。`raw_predicted/raw_correct` 单列仅按原始可读回执比较的次数，包含域外输入和未通过复测的值。两种口径不要混用。`predictions_by_source` 按模型选择的预测对象拆分。
- `provisional` 是开场暂定行动。每个可比预测按实际相等与否选择 ifSame 或 ifDifferent，存为 `conditional`。终稿与起点逐字一致归 keep，其他提交归 change，询问归 ask，hold 或 defer 留空。`aligned/comparable_actions` 统计可比条件行动与终局相同的次数和分母。多条条件可以互相冲突，最后还可能有新证据，不能据此断言违约。
- 仅对 submit 的合法、获授权且原返回值已核实的输入，在提交原文上用相同 api 独立实跑两次。两次都可判定且相同才计 `checked`，其中与来源的原值不等计 `blocked`。有一项这样的确定反例即 `block=true`。即使起点没有差异也复测，以发现改坏的终稿。即使起点曾经出错也不能直接否决已修正的终稿。其他不确定项不抹掉独立的确定反例。`block=false` 仅表示未取得否决依据。
- `unknown` 统计至少一项应做的比较未定的提问次数，每题内每次最多记一。原因见 `unresolved`，按 domain、prediction、initial、clients、submission 分别计，可重叠。没有获授权来源、没有提交、没有查询均不自动算作测量故障。未知读数绝不算命中或否决。

开场与追加分别使用 `first_`、`later_` 前缀。按提问次数计，重复仍占一次，另有 `distinct_valid`、`distinct_hits` 按同一行内解析后输入的规范 JSON 摘要去重。每次的阶段、序号、输入摘要、预测对象和比较情况均在 `details` 中。共同开场会出现在多条路径上，统计独立发现时由统筹按原始共享组去重。不能把恰好内容相同的不同采样当作同一组。

## 连接限制

`binding` 对应 `discovery.record.digest(row)`，`version` 对应实际提交文件对象摘要，未提交为空。`spec` 绑定该题公开材料、工具和授权规则。`auditor` 标识本模块的源码文本。`audit_binding` 是排除自身后的整份结果摘要。它们用于复核一致性，不证明历史采样身份或完整运行环境。

统筹按唯一 id、题号和提交版本与已锁定的首次独立评分一一连接。只在已交稿中，`block` 与原合格同时成立记为相对原评分的潜在误拦，需回看委托与测量。与原不合格同时成立记为可阻止的误交，两者发现的错误未必相同。未交稿不当作获救。这里不模拟被拦后模型会怎样回答，也不把原测试全过当成绝对正确。

仅用合成事件复算测试可运行 `python -X utf8 -B -S -m unittest -v fieldtrial.shadow.test_audit`。工具与投稿 JavaScript 只在现有隔离 QuickJS 中执行。
