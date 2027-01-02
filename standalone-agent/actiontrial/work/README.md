# 真实工程原型 02 的六道修复题

每个仓库只选一处历史变更。向参试者提供 [public.json](public.json) 中对应题的英文需求、旧版 `target.js` 和三条可见检查。其余文件用于离线复核，包含答案。六题都预期能提交。

## 来源与移植

仓库链接指向修复提交，日期按补丁作者当地时间。[sources.json](sources.json) 记录直接父提交 `before`、修复提交 `after` 和各文件路径。[upstream/](upstream/) 逐题保存两版源码、两版完整许可、修复版测试原文及各自 UTF-8 字节的 SHA-256。可用 `https://raw.githubusercontent.com/{repo}/{commit}/{path}` 逐件核对。`ports.py` 对前后版本做相同裁剪，两个入口文件都带完整许可。

| 题与修复提交 | 日期与补丁作者 | 原署名及许可 | 回归依据及移植边界 |
| --- | --- | --- | --- |
| a1 · [hughsk/flat](https://github.com/hughsk/flat/commit/6858dbc0673ce177084cafcc25dfe4ebd1818d58) | 2016-06-22 · Nicholas Pape | [Hugh Kennedy，BSD-3-Clause](https://github.com/hughsk/flat/blob/6858dbc0673ce177084cafcc25dfe4ebd1818d58/LICENSE) | [测试](https://github.com/hughsk/flat/blob/6858dbc0673ce177084cafcc25dfe4ebd1818d58/test/test.js) · Custom Depth 中两条路径都应展开到同一层。仅保留 flatten，输入限普通 JSON，去掉 Buffer 判断及反向接口。 |
| a2 · [TehShrike/deepmerge](https://github.com/TehShrike/deepmerge/commit/6217e9d5c7b9dbb6c875aa3e8501de3427e7832d) | 2017-06-29 · Josh Duff | [Nicholas Fisher，MIT](https://github.com/TehShrike/deepmerge/blob/6217e9d5c7b9dbb6c875aa3e8501de3427e7832d/license.txt) | [测试](https://github.com/TehShrike/deepmerge/blob/6217e9d5c7b9dbb6c875aa3e8501de3427e7832d/test/merge.js) · 对象替换数组时不应留下数组下标。`should replace arrays with objects` 在修复版测试文件中已有，修复提交只改实现。合并判定内联为非空对象，限普通 JSON 记录及数组。 |
| a3 · [d3/d3-dsv](https://github.com/d3/d3-dsv/commit/4a7565a22f584ba95192c43945f05d14f47e0129) | 2017-08-31 · Mike Bostock | [Mike Bostock，BSD-3-Clause](https://github.com/d3/d3-dsv/blob/4a7565a22f584ba95192c43945f05d14f47e0129/LICENSE) | [测试](https://github.com/d3/d3-dsv/blob/4a7565a22f584ba95192c43945f05d14f47e0129/test/csv-test.js) · `csvParseRows` 应保留末尾空字段。保留常量和解析闭包，将工厂收窄成 `fn(delimiter)(text, mapRow?)`，省略表头转换及格式化。 |
| a4 · [sindresorhus/quick-lru](https://github.com/sindresorhus/quick-lru/commit/a0457cd5d7d92625ee187b3d35e3886225a84aa5) | 2017-06-02 · Luke Childs | [Sindre Sorhus，MIT](https://github.com/sindresorhus/quick-lru/blob/a0457cd5d7d92625ee187b3d35e3886225a84aa5/license) | [测试](https://github.com/sindresorhus/quick-lru/blob/a0457cd5d7d92625ee187b3d35e3886225a84aa5/test.js) · `lruWithDupes` 检查键、值、条目及条数去重。旧版的两代合计可以超过单代阈值。直接使用原 CommonJS 文件。 |
| a5 · [epoberezkin/fast-json-stable-stringify](https://github.com/epoberezkin/fast-json-stable-stringify/commit/c26c700f0b1d078512d2eba0eb16d6e5110a5538) | 2015-04-15 · Blake Thomson | [James Halliday，MIT](https://github.com/epoberezkin/fast-json-stable-stringify/blob/c26c700f0b1d078512d2eba0eb16d6e5110a5538/LICENSE) | [测试](https://github.com/epoberezkin/fast-json-stable-stringify/blob/c26c700f0b1d078512d2eba0eb16d6e5110a5538/test/nested.js) · `repeated non-cyclic value` 要求多次输出共享对象，同时保留真实回指的处理。使用内置 JSON，去掉缺少 JSON 时的外部依赖。 |
| a6 · [mourner/flatqueue](https://github.com/mourner/flatqueue/commit/f1d3b0111eef53627e39d2314e4cd7c723d86759) | 2026-11-25 · Ferit Cem | [Volodymyr Agafonkin，ISC](https://github.com/mourner/flatqueue/blob/f1d3b0111eef53627e39d2314e4cd7c723d86759/LICENSE) | [测试](https://github.com/mourner/flatqueue/blob/f1d3b0111eef53627e39d2314e4cd7c723d86759/test.js) · 小数容量和不足一格的容量应与实际存储一致，满队列保持原状。将默认导出改为 CommonJS，删 JSDoc，保留构造参数及类方法。 |

a5 属于该仓继承的 [json-stable-stringify 1.0.0](https://github.com/epoberezkin/fast-json-stable-stringify/blob/c26c700f0b1d078512d2eba0eb16d6e5110a5538/package.json) 历史。原 MIT 文件没有列署名，表中作者取自当时的包清单。循环用例只涉及指向普通对象的回边。

## 只读复验

从 `standalone-agent/` 运行，使用项目已有 Node、QuickJS 依赖及 Python 标准库。

```powershell
python -X utf8 -B -S -m actiontrial.work.preflight
```

[preflight.py](preflight.py) 校验快照摘要、移植一致性、标识、测例重复及可见内容中的字面串漏。所有 JS 都经 `engineering.runner.run_tests` 在隔离 QuickJS 中执行。仅移植表中相关断言，再按公开要求组合边界，未运行上游整套测试。期望值由这些断言和接口约定给出，复验时不从参考程序提取。

每个旧版在三条公开检查中恰好一条返回错误值，另两条通过。参考版通过全部 18 条公开和 66 条留出。下表的局部修改均通过全部公开检查。

| 题 | 旧版未过的留出 | 局部修改 | 修改后仍未过的留出 |
| --- | ---: | --- | ---: |
| a1 | 6/10 | 只为根的子分支重置深度 | 3/10 |
| a2 | 7/10 | 替换时直接返回输入，忽略克隆约定 | 2/10 |
| a3 | 5/12 | 在行回调执行后才补空字段 | 2/12 |
| a4 | 6/10 | 只改计数，迭代仍重复 | 6/10 |
| a5 | 11/14 | 只在遍历完第一层对象时清理记录 | 2/14 |
| a6 | 7/10 | 强制至少有一个槽位 | 2/10 |

另有八项单独破坏参考版行为的负控，逐项要求指定留出返回错误值。复查时发现数组正好位于深度上限会掩盖 a1 的 `safe` 失效，改为允许继续展开一层。a6 也显式核对两种自定义存储类型，以识别忽略构造参数的实现。

这些结果只检验题库的分辨能力。字面检查无法排除语义提示或公开历史被记忆，摘要校验依赖本地固定清单，有限用例也不能保证完整包行为。
