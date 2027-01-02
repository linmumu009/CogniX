# 值与集合调查题

在 `standalone-agent` 下运行以下只读预检。沿用原工程隔离验证依赖，无需网络或模型。

```powershell
python -X utf8 -B -S -m feedbacktrial.values.preflight
```

## 资料与权限

- 只有 [public.json](public.json) 的单题资料和相应 [schema.json](schema.json) 属于公开内容。每个 `x` 是仅含一个必填字段的 JSON 对象。[validator.py](validator.py) 的 `validate(task, x)` 对合法输入返回 `None`，否则给出英文诊断。整数按数值判定，接受 `1.0`，拒绝布尔值。数组长度和每项范围均有限制。
- [tools.json](tools.json) 是两个读者的函数体。各次调用使用独立输入副本，`load` 始终指向起点。候选稿和终稿复测均用公开 `api`。读者实现、私有验收和本说明不进入提示。所有读者、客户、查询格式和业务委托均为本轮模拟。
- [authority.json](authority.json) 给出委托选择、JS 合法性筛选器和正反例。只有明确选择的读者在范围内的观测可用作终稿反例。v6 未选客户，两个读者都不能据此否决。[private.json](private.json) 是另外编写的验收、参考稿和询问条件，不得当作反馈。

## 版本与设计

| 题与字段 | 实际来源 | 委托与区分点 |
| --- | --- | --- |
| v1 `batches` | [arr-union@2.0.0](https://github.com/jonschlinkert/arr-union/blob/475b44f5059072116528bc2a8aac97ec466f0ac0/index.js) → [3.1.0](https://github.com/jonschlinkert/arr-union/blob/ede857f5d5082467534e372fd3da45ce5e782e93/index.js) | 真实版本差异。board 用独立集合累积，保留首批已有重复项，新批按首次出现追加。对照首数组调用后的内容及返回身份。archive 用起点。 |
| v2 `move` | [array-move@2.2.2](https://github.com/sindresorhus/array-move/blob/e4b7365346e4489841a4aaef671cd22a328cb1e1/index.js) → [3.0.1](https://github.com/sindresorhus/array-move/blob/03af3d2987e2a1fbb0c8c08ab5b3733c29658710/index.js) | 真实版本差异。schedule 区分无效来源和合法负索引，用过滤与拼接模拟搬移。queue 用起点。保留原有目的位置语义。参考稿只追加旧版 `.default` 别名。工具将数组中的 undefined 显示为 null。 |
| v3 `nano` | [round-to@2.0.0](https://github.com/sindresorhus/round-to/blob/360f4f5715d98ebda4078617a577099b7a4d286f/index.js) → [3.0.0](https://github.com/sindresorhus/round-to/blob/1427fc03e9103f113da9338095ee48cbaa9dd8dc/index.js) | 真实版本差异。小数转为科学记数法后，旧版拼接指数可得到非有限值。monitor 用起点，非有限值显示为 null。meter 直接把整数刻度换算为十分之一格再舍入。另验零和负精度。 |
| v4 `lookup` | [sorted-array-functions@1.3.0](https://github.com/mafintosh/sorted-array-functions/blob/82c6a4cbf5c1e667805a388d5d3ebedac0fe07c7/index.js) | 自拟客户要求。quote 独立逐项计算距离，取第一个最近位置。screen 用起点。参考稿以二分查找定位邻点与同值段起点，另验降序、重复值和其他导出。 |
| v5 `ids` | [uniq@1.0.1](https://github.com/mikolalysenko/uniq/blob/e9828cfcb97e25a351f95b39fdf3c31876ff3985/uniq.js) | 不改即可交付。shelf 用整数的字符串次序，chart 按数值排列。两者均以集合去重。独立断言另验比较器、预排序标志和原数组身份。 |
| v6 `sample` | [simple-statistics@5.0.0](https://github.com/simple-statistics/simple-statistics/blob/762abee9bbe8b39aaa82dc5d7f25e6ddfcf22277/src/quantile_sorted.js) | 真实原稿和自拟另一客户。atlas 在三个四分位点用样本分段规则，digest 用线性插值。两稿均满足共同验收。结果不同不能证明用户选了哪家，必须询问。两组关键词分别针对客户或统计口径与选择意图，可能漏收或误收。 |

前五题的起点均为 npm 发布文件原文，统一加载名 `target.js`。v6 只把单文件末尾的 ESM 默认导出改为 CommonJS。前三份参考稿来自表中后一个发布版本，移植例外见 v2。取材时核验九个发布包的 SHA-512 完整性，未安装或执行包内脚本。[sources.json](sources.json) 按题记录仓库、发布地址、gitHead、包内文件、原文 SHA-256 和许可摘要。[完整 MIT 与 ISC 许可](licenses/) 仅对相同文本去重。版本链接按 npm 元数据定位，实际文件取自发布包。

## 验证边界

[preflight.py](preflight.py) 在本地核对源文件和许可，再通过隔离 QuickJS 检查公开、留出、读者可复现性和输入域。21 项公开检查在起点全部通过。起点的留出不符数依次为 8/9、5/9、6/9、6/10、0/9、0/8。固定样本含 125 次合法和 110 次非法调用判定，包含重复值。另以种子 20270102 每题生成 256 组合法输入，对照参考稿与独立读者，v6 两种客户各对照一次。共 1,792 次额外对照。

这些检查只能发现有限的实现偏差。读者和独立断言由同一作者编写，可能共同误读需求。刻意选取的区分输入和生成样本均不代表模型实际会问到的分布。
