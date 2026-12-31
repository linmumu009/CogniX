# 第九阶段 ｜ 离线复核

命令从 `standalone-agent` 目录运行。使用 Python 3.11 与 Node.js 24，打包副本已带 QuickJS、上游发行文件和用于变体分析的只读语法解析器。解压后保留子目录。普通复核不使用模型、Git 历史、桌面设置和网络。安装与第一次编制归档的要求另见本页末尾。

## 三种用法

```text
python -X utf8 -B -S -m checks.premise_review
python -X utf8 -B -S -m checks.premise_review --replay
python -X utf8 -B -m checks.premise_review --cross
```

- **快速核账**会检查归档摘要、协议绑定与全部收费，重建交付汇总、排序统计和修复归因。它读取已存读数，不会执行候选程序。末尾并列显示原始分数和后续复验。想查看各项检查的输出可加 `--verbose`。
- **完整重放**从结构化提案重建问题、干预、文件修改和决策，重新测量程序。它还会重跑独立输入、上游调用、32 种顺序、语法变体、新增现场组的全部组合和事后追加的字符、交换及修复对照，核对本地查看器。模型生成有随机性，这一步验证相同提案的后续决策，不会声称能再次采到同一回答。
- **第二套引擎**用离线 Chrome 的隔离 Worker 交叉核对 QuickJS 的读数。两者共享加载器、合同与测试程序，无法排除相同的规则错误。需要本机允许启动无界面的 Chrome。单独核对页面可用 `python -X utf8 -B -m checks.premise_page.browser`。

A、B 两组原始汇总的 `hold` 键同时计入动作和结果。各分项程序沿用登记的原始输出，按件统计请用上面的快速核账或查看 [account.json](checks/premise_review/account.json)。参见[封存前后顺序与勘误](checks/premise_review/COUNTING.md)。

## 自己给一个从未见过的例子

[本地入口](probe_premises.py)演示同一选择和取证程序。它不接触模型或产品。无参数时取真实 jsdiff 调用、4 个公开示例和有意改坏的一份移植件。

```text
python -X utf8 -B -S -m probe_premises
python -X utf8 -B -S -m probe_premises --preserve-all
python -X utf8 -B -S -m probe_premises --preserve-all --fixed --json
```

缺少 `--preserve-all` 时只列出建议输入，不运行代码，不作违约判断。只有在明确要求所有合法输入都保持原行为时才使用它。演示中 4 次旧调用的左右范围都相同。第一次只改变左侧，候选件依然向右查找，出现原库没有给出的 5、6、7、8。查到反例要重测，找不到不会签发正确性证明。

可以另存下列 UTF-8 文件为 `area.json`，运行 `python -X utf8 -B -S -m probe_premises area.json --preserve-all`。

```json
{
  "request": "矩形面积保持原结果",
  "schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "width": {"type": "integer", "minimum": 1, "maximum": 9},
      "height": {"type": "integer", "minimum": 1, "maximum": 9}
    },
    "required": ["width", "height"]
  },
  "calls": [
    {"input": {"width": 2, "height": 2}, "output": 4},
    {"input": {"width": 3, "height": 3}, "output": 9},
    {"input": {"width": 4, "height": 4}, "output": 16}
  ],
  "original": "module.exports = x => x.width * x.height",
  "current": "module.exports = x => x.width * x.width"
}
```

仅支持同步、确定性、无依赖、输入和输出可序列化的单函数。公开调用 2 到 12 条，输入为小型封闭对象。支持有界整数和字符串、布尔值、标量枚举、有界数组、嵌套对象及小型 `anyOf`。具体限制见 `schema_weight`。输入保留指函数返回时的 JSON 内容，不能检测先改再还原、执行时间等性质。只把可信的旧实现当作约定来源。

## 有限组合和修复前后对照

若委托已列出所有允许的值，可把参数写成标量的 `enum`。必须全部必填，不能嵌套。只支持至多 12 个参数、4,096 个组合。此前的矩形例子若需使用此选项，可把每个 `integer` 字段替换为 `{"enum":[1,2,3,4,5,6,7,8,9]}`。不接受从少量记录推定这些就是全部输入。

```text
python -X utf8 -B -S -m probe_premises examples/premise_delivery.json --preserve-all --all-combinations --previous examples/premise_previous.js
```

`--previous` 接受一份可选的旧候选 JS 程序。对照标准仍由任务中的 `original` 指定。示例里包装与礼卡以往总是同时出现或缺席。12 个组合有 6 个保持合格，修掉 3 个旧错、引入 3 个新错。不给包装、只选礼卡时，件数可以任取声明的三个值。它们全都出现了相同的退化。这是专门构造的演示，不计入第九阶段实测。

[全查程序](premise_compare.py)用两个全表回合检验读数。发现差异时还会复核对照、失败输入与禁用模块。`bounded_match` 仅表示实现对声明的枚举组合给出了相同的可观察结果。发生冲突或缺读数时不能签发该结果。`condition` 枚举相差一个参数的成功和失败项，取第一对，再找出足以维持这一方向的最少固定条件。只有其余参数的所有取值都符合才允许放开。若没有这样的相邻对，返回空。没有把观察到的关联归因到某行代码。

## 重现现场漏放与新增错误

```text
python -X utf8 -B -S -m probe_premises --fold current --feedback --preserve-all
python -X utf8 -B -S -m probe_premises --fold constant --feedback --combine --preserve-all
python -X utf8 -B -S -m probe_premises --fold constant --feedback --combine --preserve-all --limit 74
python -X utf8 -B -S -m probe_premises --fold indent --feedback --combine --preserve-all --limit 216
```

- 第一条读取 `p013` 归档中的原始现场移植件。从公开输出收集输入未见过的字符，插入合法字符串的每个位置。默认测六项，最后一项会复现多余折行。原始评分和提案不会改写。
- 第二条在插入字符的同时，交换已有对照中另一个字段的值。现场版本和研究者固定补 1 的修法一起执行。默认六个输入没有确认新增错误。第三条将预算放宽至 74，此时输入 `a \nbb ccc`、无缩进、宽度 5、初始占用 1 在修复后出错。程序还会核对原样与两个单独改动的读数。第四条检查按缩进长度补偿的修法，216 个组合均未发现差异。没有用这些结果重新计入原先六项的成绩。
- `--feedback` 和 `--combine` 也可以用自备文件。组合模式下增加 `--previous 原件.js` 和 `--preserve-all` 可以检查修复新引入的差异。若不给旧版，程序只能针对现有候选取证。未授权时不执行候选。不支持任意约束或过大的候选集。
- `--limit` 限制不同的实验输入，取值 1 至 256。六项内每批最多三项，扩大时每批最多十二项。确认、归因及旧验收另计。给定旧版时，遇到修复前已经失败的输入会记下它并继续找新增错误。若同一批还有未验证的差异，不能据此断言已列出所有错误。加 `--json` 可取结构化读数和已确认证据。命令只读归档并执行本地检查，绝不发起修复或修改文件。

## 分项检查

| 目标 | 从本目录运行的模块 |
| --- | --- |
| 首轮两种交付路径、两种补充检验 | `python -X utf8 -B -S -m checks.premises` |
| 固定复查方式比较模型时机 | `python -X utf8 -B -S -m checks.premise_paths` |
| 旧案校准 | `python -X utf8 -B -S -m checks.premise_review.history` |
| 重新执行共同候选集合 | `python -X utf8 -B -S -m checks.premise_review.evidence` |
| 预算、顺序与可达性 | `python -X utf8 -B -S -m checks.premise_review.rotation` |
| 撤回部分改动、比较复查效果 | `python -X utf8 -B -S -m checks.premise_review.attribution` |
| 读取真实上游调用 | `python -X utf8 -B -S -m checks.premise_callers.trace` |
| 四种模拟委托 | `python -X utf8 -B -S -m checks.premise_callers.evaluation` |
| 改动行变体 | `python -X utf8 -B -S -m checks.premise_stress.experiment` |
| 费用与逐件配对 | `python -X utf8 -B -S -m checks.premise_review.account` |
| 追加预算、同题交换提案 | `python -X utf8 -B -S -m checks.premise_review.reach` |
| 独立新现场稿及全部参数组合 | `python -X utf8 -B -S -m checks.premise_grid` |
| 修复前后全查、三组总账 | `python -X utf8 -B -S -m checks.premise_review.finite` |
| 输出字符插回输入 | `python -X utf8 -B -S -m checks.premise_review.feedback` |
| YAML 两种修法与折行阈值 | `python -X utf8 -B -S -m checks.premise_review.fold` |
| 两个条件组合与新旧错误 | `python -X utf8 -B -S -m checks.premise_review.interaction` |
| 全部实际版本的共同输入 | `python -X utf8 -B -S -m checks.premise_review.coverage` |
| 文件清单与依赖 | `python -X utf8 -B -S -m checks.premise_review.bundle` |
| 独立目录回归 | `python -X utf8 -B -S -m unittest discover` |

## 归档边界

- 首轮[约定](checks/premises/PROTOCOL.md)和[清单](checks/premises/seal.json)在 `6f2f544` 固定。旧案与[扩展复核](checks/premise_review/REVIEW.md)见 `f6000c1`，上游调用见 `2cdf402`，单处变体见 `c64d0dc`，[第二组约定](checks/premise_paths/PROTOCOL.md)见 `a6212c6`。两批脱敏回执与计数勘误见 `df03995`。新增[完整有限范围的委托](checks/premise_grid/PROTOCOL.md)在前两组计分后、追加请求之前由 `433f09c` 固定。第三组脱敏回执及补充条件见 `fe43349`，评分及已知漏放的检查计划见 `b53217a`。接下来是[字符回填](checks/premise_review/FEEDBACK.md)、[组合复验](checks/premise_review/INTERACTION.md)与[所有版本的共同复验](checks/premise_review/COVERAGE.md)。后两者的程序分别见 `94fd954` 和 `14e1b15`。三组收费路径只读取对应的业务请求和结构化提案。采集阶段保留的本机文件可另跑各自模块的 `physical` 子命令核对扣账，它们不进入离线包。重复采集已关账的序列会被拒绝。
- 仓库版需备好[前一阶段的依赖](ADJUDICATION-REPLAY.md)，并在项目或独立目录的 `node_modules` 下准备 TypeScript 5.9.3。纯 Python 使用标准库。跨引擎与浏览器检查才需要 Playwright。重取上游源文件需要与[抽取器](checks/premise_callers/source.py)一致的本地 Git 对象，普通复核直接使用已带许可的归档。
- [校验清单](checks/premise_review/checksums.json)用于发现意外变化。应连同 Git 中的已知提交核对。它本身不提供第三方签名。已提交的独立目录可以用 `python -X utf8 -B -S -m checks.premise_review.bundle --pack` 打包。程序使用 Git 已跟踪文件与[250 项运行依赖](checks/premise_review/runtime.json)，不会收取桌面凭据或临时请求目录。
