# 六个独立仓库的单文件工程变更

2027-01-02。首套验收。每题只给执行者 [public.json](public.json) 中的目标、旧版 `target.js` 和公开检查。评分端另取 [private.json](private.json) 的隐藏检查与可交付正例。**不得把此文、来源包、版本号、答案或隐藏检查放进模型输入。** 选题时核对了此前的仓库清单，排除了 d3-array 及相关的 quickselect 题材。没有读取本轮参测实现、回执或成绩。

## 版本、改动和预检

各行的“旧版失败”依次按公开和留出检查计。所有正例均通过两组检查。a1、a6 各覆盖同一文件的两个相邻问题，第一列链接是实际旧版，最后一个变更链接是实际正例。其余四题直接对照修复提交与其第一父提交。

| 题 | 来源与改动 | 旧版失败 | 正例 |
| --- | --- | --- | --- |
| a1 | date-fns [旧版](https://github.com/date-fns/date-fns/blob/9966314c324b4ecf0c3d919d21557733fbca6701/src/differenceInMonths/index.js) · [短月末](https://github.com/date-fns/date-fns/commit/041c66b6518407ca50ece2dcc7d0fbd8defb6978) · [同月二月末](https://github.com/date-fns/date-fns/commit/0e3604fcfa1325bbfbaaa661b987bbdb816dcd81) | 1/3，3/12 | 15/15 |
| a2 | yallist [旧版](https://github.com/isaacs/yallist/blob/6512fafbc6933fc2cee85aaa1749aaab4ac5e04e/yallist.js) · [节点移交、归属和摘除](https://github.com/isaacs/yallist/commit/7cb8c55710a0676100db1a3309ebba4cd57a8a33) | 3/3，8/11 | 14/14 |
| a3 | picomatch [旧版](https://github.com/micromatch/picomatch/blob/4f41a8edade7a5ab19832f7b40ecce46b288767f/lib/scan.js) · [模式分段、嵌套和 token 扫描](https://github.com/micromatch/picomatch/commit/f2011653e8eaa13bae6dffed7e7016ea8e123485) | 3/4，14/16 | 20/20 |
| a4 | dedent [旧版](https://github.com/dmnd/dedent/blob/aab442c691ba3608a5401df57b5e817533c9eed0/src/dedent.ts) · [模板多行插值对齐选项](https://github.com/dmnd/dedent/commit/304d0fc79567ef62da296b213525589ade7a711e) | 1/3，8/12 | 15/15 |
| a5 | balanced-match [旧版](https://github.com/juliangruber/balanced-match/blob/fbfc45132a8557ab039b3cee0117750bf6dedb6e/index.js) · [外层缺失闭符时返回完整内层](https://github.com/juliangruber/balanced-match/commit/c67679cc5470deb8af372bada118af9e84eed7ad) | 1/3，7/12 | 15/15 |
| a6 | tinyqueue [旧版](https://github.com/mourner/tinyqueue/blob/559ca27e32a1dc6a117adb0d0720d20ef8a0e8d7/index.js) · [空队出队与复用](https://github.com/mourner/tinyqueue/commit/6b486f5be5f74f34f6e5d7249fc11ef88fd546ad) · [空数组构造](https://github.com/mourner/tinyqueue/commit/0a59548415c7169d05bddeede6d5ca7b2f41b5d6) | 2/3，7/10 | 13/13 |

[sources.json](sources.json) 固定仓库、完整提交、文件及测试路径。[upstream](upstream) 每题一个只读文本包，保存两个版本源码、正例版本的原回归文件和双方许可。各条目记录原始 UTF-8 字节的 SHA-256，公开原件可按 `https://raw.githubusercontent.com/{repo}/{commit}/{path}` 复查。没有执行上游测试框架、构建脚本或网络下载代码。源文件无需在线请求即可重建。

## 移植与测量依据

[ports.py](ports.py) 对两端应用相同的提取规则。旧版与正例均在文件头带完整许可。a1、a3、a4、a5 使用 MIT，a2、a6 使用 ISC。a1 的历史 LICENSE.md 仅含两位作者署名与 [MIT 链接](https://kossnocorp.mit-license.org/)，保留历史署名并补齐随包的标准 MIT 许可正文。a5 从该版本 README 的 License 节恢复正文并解码邮箱两侧尖括号。其他项目保留该提交的许可文本。

- a1 保留 `differenceInMonths` 函数体，替换模块边界，在 Date 和毫秒数范围内内联依赖的等价操作。采用上游二月、十一月、倒序、毫秒、无效日期和缺参断言，补闰年、时分与入参不变性。按本地民用日期构造，不外推跨时区或夏令时规则。
- a2 只保留构造、节点、两端插入和移动、摘除、双向数组与反转等原方法。移除无关迭代、归约、切片及出队方法。上游 `test/basic.js` 的节点移交和移回、非法摘除、首尾摘除改写成可判定的引用与值断言。补同值不同节点和反转后移交。仅测试抛错会把方法不存在也算作拒绝，须结合成功摘除与双向结构检查判定。
- a3 保留扫描控制流，将字符常量换为相应数值，内联同版本 `removeBackslashes` 和它的正则，移除说明块并折叠缩进。题面只涉及扫描。取 `test/api.scan.js` 的单段、首尾空段、前缀、嵌套和转义测试，补深度和索引。最长正例含许可 7,996 字符。
- a4 去掉类型导入、重载签名和类型标注，切换 CommonJS 导出。采用上游嵌套列表的 true、false、undefined 三份快照，补连续插值、空行、选项链及非字符串。它是新增选项任务，其余五题包含既有行为修复。
- a5、a6 除许可头外保留原文件。前者沿用上游未闭合、前置闭符、标记对与普通嵌套断言，补空体、兄弟节点、不同宽度和字符索引。后者保留空队复用、空数组初始化和排序检查，随机样本改为固定值，补比较器、重复出队及原地存储。

## 离线只读复核

使用项目既有的 [工程执行器](../../engineering/runner.py) 及其已安装依赖，从项目根目录运行以下命令。

```powershell
python -I -B -S standalone-agent/fieldtrial/work/preflight.py
```

验证环境为 Python 3.11.7、Node 24.19.0 和 quickjs-emscripten 0.31.0。脚本核验来源摘要、移植后一致性、题目形状、用例去重、12 个加载对照及两端全部 19 个公开与 73 个留出检查。仅通过 `engineering.runner.run_tests` 在隔离 QuickJS 执行。旧版异常计为该断言失败，超限、未完成或环境失败不作为有效分离。无候选路径参数。

| 首套文件 | SHA-256（UTF-8，LF） |
| --- | --- |
| public.json | `099d2cba45ee803057e77053ba0640f6c1922ccd9c7a64268af75ab1fb496724` |
| private.json | `55e727bb8524b2ef89de82ee334976b2706c2c16fb0eeca7d79ecd6cf6998110` |

这六个历史变更按许可、移植成本和可测性筛选过。它们能检验受限接口下的修复与兼容，无法代表整个仓库、未知线上依赖或自然任务分布。公开代码可能出现在模型预训练中。上游断言和增补断言只覆盖声明范围中的一部分。
