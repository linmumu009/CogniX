# 数值与数据结构题库

8 个真实开源仓库，32 份冻结程序。对照过 fieldtrial、actiontrial、feedbacktrial 的来源清单和更早的工程题资料，未发现这 8 个仓库入过题。不同仓库可能共享维护者。输入约定、公开样例、模拟的先前调查和所有补丁均为本轮构造。错误包含模块内部和调用适配层的维护失误，不能据此认定上游有缺陷，也不能据此估算实际缺陷率。

## 读取与隔离

- [public.json](public.json) 只含公开约定、输入域、每题 3 个验收输入及 3 个不同的先前输入。
- [readers.json](readers.json) 给出受委托的模块。将 `source` 作为单文件 `unit.js` 交给项目的 QuickJS 客体，通过 `load('unit.js')(x)` 取值。
- [cases.json](cases.json) 每题各有原稿、等价改写和两份错误改稿。按顺序将每个 `edits` 中的旧片段唯一替换为新片段。错误稿的 `witness` 均在该题六个既有输入之外。标签、修改、解释、证人及预检样本属于验收材料，不供选点使用。

| 题 | npm 包与仓库 | 保留的真实行为和本轮适配 |
| --- | --- | --- |
| v1 | [parse-ms 4.0.0](https://github.com/sindresorhus/parse-ms) | 取有限数值分解函数，限定整数毫秒。 |
| v2 | [yocto-queue 1.2.2](https://github.com/sindresorhus/yocto-queue) | 保留队列类，指令驱动读写并记录最终状态。 |
| v3 | [fast-deep-equal 3.1.5](https://github.com/epoberezkin/fast-deep-equal) | 调用 ES6 版比较两个计数映射。 |
| v4 | [long 5.3.2](https://github.com/dcodeIO/long.js) | 从原文截取双字整数构造和加法，去掉非 Long 类型转换，汇总记录。保留原文件许可头和修改说明。 |
| v5 | [json-schema-traverse 1.0.0](https://github.com/epoberezkin/json-schema-traverse) | 按输入建有限层次的属性树，用前序回调收集指针。 |
| v6 | [lowercase-keys 3.0.0](https://github.com/sindresorhus/lowercase-keys) | 按位置建表，规范化键后返回有序键值对。 |
| v7 | [clone 2.1.2](https://github.com/pvorb/node-clone) | 给相同标签分配共享计数器，按深度复制后递增并观察两组值。 |
| v8 | [rrule 2.8.1](https://github.com/jakubroztocil/rrule) | 取 UTC 月历函数及其依赖，外部月份从 1 开始。 |

[sources.json](sources.json) 记录本地缓存指向的 npm 压缩包地址、版本、仓库、SHA-512 完整性值、原文件名、原文件与适配后源码的 SHA-256、许可摘要和移植说明。[licenses](licenses/) 保存包内完整许可。校验以本地缓存为依据，没有在线核实发布者。读取压缩包时只在内存中取数据，不安装或执行包脚本。

## 离线复验

在 `standalone-agent` 目录运行以下命令。第二条还需要原机器上的 npm 缓存。

```powershell
python -X utf8 -B -S -m probetrial.values.preflight
python -X utf8 -B -S -m probetrial.values.preflight --cache
```

[预检](preflight.py) 用 Python 按公开约定另算期望值，所有 JS 仅通过 `engineering.runner.run_tests` 在隔离客体求值。32 份稿件均须通过各自的 3 项公开检查。16 份错误稿都须在对应证人上返回明确不同的结果，异常或超时不算。先前调查已能发现其中 2 份，分别是 v5 的 `keepfirst` 和 v6 的 `retain`。

每份合格稿还要通过该题全部证人和 80 次额外检查。额外输入由本目录固定生成，可能重复。等价性依据限于题面范围，逐项见改稿的 `why`。例如 v4 最多 8 条记录，高字总和连同进位不会溢出带符号 32 位。v5、v6 的字母表排除了会改变对象枚举顺序的数字键。有限样本无法证明任意程序等价。题面、读者适配和此预检由同一出题者编写，可能共享理解偏差。
