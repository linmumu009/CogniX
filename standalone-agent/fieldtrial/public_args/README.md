# 公开参数校验

只按六个接口的 `input` 和 `api` 编写。Python 3.11 标准库，运行时不读题库、文件、配置或网络。测试数据手写。以 `standalone-agent` 为导入根目录。

```python
from fieldtrial import public_args

assert public_args.validate("b6", {"bytes": -0.25}) is None
assert public_args.validate("b3", {"value": True}) == "value"
```

返回 `None` 表示未发现公开参数错误。若有多个问题，只返回先遇到的短码。不会修改传入对象、调用 JS、解释返回值或推断哪个来源正确。

| 范围 | 错误码和边界 |
| --- | --- |
| 全部 | `task` 未知接口，`object` 外层非对象，`fields` 缺必填字段或多出字段。可选字段缺省合法，显式 null 仍须符合类型。 |
| b1 | `value` 有限且绝对值至多 10¹²。`options` 须为对象，`option_fields` 表示有额外选项。其他错误直接返回选项名。单位只允许规定的 ASCII 拼写，空格仅指 U+0020。 |
| b2 | `args` 须为数组，`depth` 为其内超过六层参数数组，`argument` 为单项类型或数值不合规，`class_name` 为空键。非空键不裁空白。对象值是任意 JSON 标志，其中的容器不再按参数列表解释。 |
| b3 | `value` 须为绝对值至多 10¹⁰ 的整数，`long` 只收布尔值。 |
| b4、b5 | `value` 表示数值单元非有限，`text_length` 表示文本单元超过 100 个 UTF-16 码元。允许空值、布尔、数组和对象，不解析文本内容。 |
| b6 | `bytes` 须为绝对值至多 10⁸ 的有限数，允许负数和小数。 |

## 解释边界

- 以已解码的普通 JSON 树为前提。JS 数值接口按数值判断整数，故 `2.0` 合法，布尔值不冒充数值。直接传给数值接口的整数若转成双精度数会溢出，则视为非有限。无额外安全整数限制。
- b4、b5 的“一个单元”按直接的 `value` 理解。内部子串和键不另设 100 码元上限。b2 标志与 b4、b5 容器的非法 JSON 子值返回 `json`，包括非有限浮点数。未保证容器内每个大整数经 JS 序列化都能精确往返。
- 公开说明没有规定原始 JSON 重复键、传输大小、引擎的参数个数上限、容器资源限制或文本规范化。校验器不补这些规则，不处理有环的 Python 对象，也不能保证实际引擎一定接收任何合法输入。

在 `standalone-agent` 下运行 `python -B -S -m unittest -v fieldtrial.public_args.test_public_args` 即可复核。
