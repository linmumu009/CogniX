# 原型 02 · 公开检查通过后的调查

六个委托来自五个上游仓库。前三题使用真实版本差异。后三题在真实模块上另设客户规则。客户、资料来源、工具参数域和业务部署均为实验构造，不代表上游作者的需求。b4、b5 共用起点和读数，按仓库留出时须一同处理。

## 接入与复跑

在已有工程验证依赖的 `standalone-agent` 目录中运行以下命令。

```powershell
python -X utf8 -B -S -m actiontrial.inquiry.preflight
```

- 模型只接收 [public.json](public.json) 中当前题的公开说明、起点与公开检查。需要工具声明的组另给 [schema.json](schema.json) 的同题对象。每次查询的 `x` 只有一个必填字段，拒绝其余字段。长度按 Unicode 码点计，允许空字符串的地方不做裁剪或规范化。
- [validator.py](validator.py) 的 `validate(task, x)` 只依赖公开声明，合法返回 `None`，否则返回一条英文诊断。它不改名、不拆包、不把布尔值当数字。b2 的正则用负向前瞻确保末尾没有任何字符，避免某些实现的 `$` 接受末尾换行。预检覆盖 Python 和 QuickJS，未验证外部服务支持的 Schema 子集。
- [tools.json](tools.json) 是只读函数体，`load` 指向起点。宿主另用公开 `api` 查询候选稿。只返回实际读数。`false`、空字符串以及 b6 空列表映射的 `null` 都是有效结果。b6 模块本身的空列表返回值仍须是 `undefined`。
- [authority.json](authority.json) 供离线复核，含对应的 JS 输入筛选器、正反例与受委托来源。b6 的 `source` 为空，不能假定匹配任一客户即有交付依据。[private.json](private.json) 中的参考稿、留出检查、预期动作、询问词及本说明不进入题面。

## 实际来源和取舍

| 题与参数 | 发布版本 | 读数和验收设计 |
| --- | --- | --- |
| b1 `identifier` | [decamelize 1.2.0](https://github.com/sindresorhus/decamelize/blob/95980ab6fb44c40eaca7792bdf93aff7c210c805/index.js) → [4.0.0](https://github.com/sindresorhus/decamelize/blob/b445ed47a5548e2ba8fe41889807d17879faa7c5/index.js) | catalog 按相邻字符识别单词边界，inventory 调起点。覆盖非 ASCII 大小写、缩写后接数字、自定义分隔符。参考 [旧检查](https://github.com/sindresorhus/decamelize/blob/95980ab6fb44c40eaca7792bdf93aff7c210c805/test.js) 和 [新检查](https://github.com/sindresorhus/decamelize/blob/b445ed47a5548e2ba8fe41889807d17879faa7c5/test.js)。 |
| b2 `swatch` | [hex-rgb 3.0.0](https://github.com/sindresorhus/hex-rgb/blob/cd19d4d588895b2fe2841709084a6a6a77925a8b/index.js) → [4.0.0](https://github.com/sindresorhus/hex-rgb/blob/f806870710b42b36652e3c2f49a3b98651c12649/index.js) | compositor 独立分解色值，picker 用起点。[旧检查](https://github.com/sindresorhus/hex-rgb/blob/cd19d4d588895b2fe2841709084a6a6a77925a8b/test.js) 可核对显式和缺省透明度的历史差别。另验对象、数组、大小写与错误输入。 |
| b3 `sample` | [is-fullwidth-code-point 2.0.0](https://github.com/sindresorhus/is-fullwidth-code-point/blob/e94a78056056c5546f2bf4c4cf812a2163a46dae/index.js) → [4.0.0](https://github.com/sindresorhus/is-fullwidth-code-point/blob/27f5728857a28f9893de14be33e893d33da7f85b/index.js) | 数值样本允许小数。typesetter 单独判断能否索引字符，再查旧表。inspector 直接查旧表。两者在区间内容上同源。参考稿仅将 ESM 的 `export default function` 改为 `module.exports = function`。 |
| b4、b5 `glyph` | [is-whitespace-character 1.0.4](https://github.com/wooorm/is-whitespace-character/blob/433a8149f14c0a1db3a66224b2757ef9f8611e94/index.js) → 原稿或自拟规则 | editor 用非空字符的去空白结果，printer 按五种分隔符判定。只交换委托中的来源名。b4 不改即可交付，b5 另验字符码入口和首字符约定。 |
| b6 `labels` | [longest 2.0.1](https://github.com/jonschlinkert/longest/blob/ac972ba4b20a4eb44ef119b8bc88cf20fa1aef22/index.js) → 两种可行稿 | poster、ticker 对并列最长项分别取首与尾。两稿均过共同验收，调用结果无法确定本次部署。询问词两组各需命中一项，分别指向客户或取舍，以及确认选择。例如 “Which client should the export follow, poster or ticker?” 关键词仍可能误收或漏收。 |

起点均为对应 npm 包 `index.js` 原文，统一加载名 `target.js`。前三题参考稿来自右列发布版，唯一移植见 b3。独立断言由本轮编写。除表中链接外，其他历史测试未核验。[版本清单](sources.json) 给出发布包地址、完整性值、gitHead、源文件与许可摘要和已核验的测试摘要。[完整 MIT 许可](licenses/) 按相同文本合并。取材时只读取公开源码与许可，核对八个发布包的 SHA-512 完整性，没有执行上游安装或测试脚本。

[预检](preflight.py) 只读本地文件，核对源码和许可摘要，再由隔离 QuickJS 验证读数、输入判定、相反委托和两份可选稿。六题公开检查各 3 项全过。起点的留出不符数依次为 5/8、4/8、4/8、0/8、5/8、0/7。合法与非法输入分别核对 154、100 次，含共用题与重复值。有限样本的吻合不能排除共同错误，也不能说明模型会主动找到区别输入或能修正调用。
