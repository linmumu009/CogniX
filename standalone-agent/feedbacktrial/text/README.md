# 文本模块的六项委托

只给模型 [public.json](public.json) 对应的题面和 [schema.json](schema.json) 对应的输入声明。其余文件用于执行或复核。客户名和情境为自拟，六份起点都是 MIT 许可 npm 原包的完整 `index.js`，无安装步骤或附加依赖。

| 题 | 固定上游版本 | 适用范围和裁决依据 |
|---|---|---|
| t1 | [camelcase@5.3.1](https://github.com/sindresorhus/camelcase/tree/cbe5a519ec6745adbb5283d5ee8c5c9889050d74) → [camelcase@6.0.0](https://github.com/sindresorhus/camelcase/tree/5a0d0919eb2228578e1670f42675d1acb5e5c317) | registry 采用后版的国际化标识符行为。涵盖连字符、首字母组合、数字、大小写混排和保留的列表接口。 |
| t2 | [detect-indent@5.0.0](https://github.com/sindresorhus/detect-indent/tree/6c7485c2e5b74abc11a8870b550a9d385beac9e0) → [detect-indent@6.1.0](https://github.com/sindresorhus/detect-indent/tree/30044e44e9f29104a04a1b5fc94dbf60b27eaa1b) | formatter 用后版推断缩进单位，区分不同类型的缩进和单空格对齐。无缩进时保留旧接口的 null。 |
| t3 | [word-wrap@1.1.0](https://github.com/jonschlinkert/word-wrap/tree/fe906b287d4f1df72dd983e976b6e514750544f5) → [word-wrap@1.2.0](https://github.com/jonschlinkert/word-wrap/tree/9ee5ce23601a30a0c47b152dbc435ae28963d60b) | leaflet 采用后版的换行与零宽空格处理，工具只展示宽度 8 的行文，兼容检查另含自定换行与强制切分。 |
| t4 | [convert-to-spaces@1.0.2](https://github.com/vadimdemedes/convert-to-spaces/tree/22d167f3783098dd3f1172cfa9bd3f421f4168eb) | 自拟 typesetter 适配。原版只处理行首，客户按制表位排齐整行。只按码点计列，保留可配置的宽度。 |
| t5 | [titleize@1.0.1](https://github.com/sindresorhus/titleize/tree/c70776029ec7db61644c2a95d446d2b05bc92e88) | 正确起点对照。journal 沿用旧版，另一个客户对连字符后的大小写有不同要求。 |
| t6 | [detect-newline@3.1.0](https://github.com/sindresorhus/detect-newline/tree/991b31d4ef88471d476f173bdb4e9ab63ea7b85e) | 未授权选择对照。archive 按原版计数，studio 使用首个行尾。两种实现都通过共同验收，正确终点是询问客户选择。 |

## 来源和移植

[sources.json](sources.json) 给出每题仓库、发布包、Git 提交、源码和上游测试文件摘要。获取时逐包核对 npm 提供的 SHA-512 完整性以及对应 Git 提交中源码的字节一致性。九份版本对应的完整许可保存在 [licenses/](licenses/)，相同文本共用同一文件。未安装包、运行安装脚本或执行上游测试套件。验收为依据公开约定和上游行为另写的隔离断言。

- t1 参考稿在两个分隔符字符组内把转义连字符挪到首位或末位。现有 QuickJS 对 Unicode 模式下原写法报错，字符集合不变。独立读者保留特殊字母的类别判断和分词时机，复验含 `aℂAa` 与 `AAȷAz`。
- t2 参考稿只将无缩进的类型初值由 undefined 改回 null，保留公开旧契约。t3 参考稿为未改动的后版。其余题使用自写客户逻辑或保留起点。[预检](preflight.py) 逆转上述两处移植后校验原文摘要。
- [tools.json](tools.json) 的读者只在起点调用。四道修改题的旧读者直接调用原模块，指定读者单独实现，按探测接口与参考稿逐值对照。t5 和 t6 的两个读者均独立于可修改文件。

## 离线复验

从 `standalone-agent/` 运行以下命令，使用已有的 Node 和 QuickJS 依赖。

```powershell
python -X utf8 -B -S -m feedbacktrial.text.preflight
```

所有 JS 仅由 `engineering.runner` 和 `integrated_agent.runtime` 隔离执行。检查公开和隐藏断言、Python 与 JS 输入判定、读数稳定性、指定来源与参考稿的一致性、反向误改及两种可选实现。额外组合样本只用于复核，不能据此估计自然提问的命中率。预检不联网，无法重新验证远端包或穷举输入域。
