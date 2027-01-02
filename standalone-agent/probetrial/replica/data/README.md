# 迁移复核的四个有限输入域

本组从本机已有 npm 缓存选取四个 MIT 项目。核对历次工程题来源和本轮先前的 16 题，未发现入题仓库重叠。普通数据处理接口、公开输入、模拟的先前调查及改稿均由本轮构造。错误是维护式改写引入的行为差异，不代表上游缺陷。选题时未使用策略实现或试验成绩。

- [public.json](public.json) 给出约定、输入域和每题两组各 3 个不重叠的合法输入。
- [readers.json](readers.json) 中的 `source` 是指定基准，按 `unit.js` 加载，在隔离 QuickJS 内调用 `load('unit.js')(x)`。
- [cases.json](cases.json) 每题 4 稿。按顺序将每个 `edits` 的旧片段唯一替换成新片段。原稿和等价改写的 `witness` 为空。另两稿各有一个未在该题公开及先前输入中出现的反例。候选标签、原因、证人和下表只供复核。
- [sources.json](sources.json) 记录包名、版本、仓库、缓存包地址及 SHA-512、原文件和适配后源码的 SHA-256、许可和适配方式。[licenses](licenses/) 保留包内原许可。extend 副本省去末尾一个空行，校验时恢复该空行并比对原始字节。校验依据为本地缓存，未联网验证发布者。

## 基准如何适配

| 题 | 实际包和仓库 | 取用部分 | 分开计算期望值 |
| --- | --- | --- | --- |
| d1 | [@sindresorhus/is 7.2.0](https://github.com/sindresorhus/is) | 提取 `isInRange` 及其三个辅助函数，传入一对整数端点。 | Python 数值排序及闭区间比较 |
| d2 | [extend 3.0.2](https://github.com/justmoon/node-extend) | 保留原模块。给两个固定结构的对象各设置一个二进制选项数组，仅合并该数组。 | 浅模式取补丁，深模式再接未覆盖的原尾部 |
| d3 | [base64-js 1.5.1](https://github.com/beatgammit/base64-js) | 仅保留正向字符表和编码函数，把普通字节数组转为标准 Base64 文本。 | Python 标准库 `base64.b64encode` |
| d4 | [restructure 3.0.2](https://github.com/devongovett/restructure) | 取流构造、24 位读数和其依赖的 DataView 读方法，按字节序和符号选择接口。 | Python `int.from_bytes` |

## 全域复核

在 `standalone-agent` 目录运行。第二条还会用本地 npm 缓存核对包摘要、清单、原文件及许可。两条命令均不需要安装或下载。

```powershell
python -X utf8 -B -S -m probetrial.replica.data.preflight
python -X utf8 -B -S -m probetrial.replica.data.preflight --cache
```

[预检](preflight.py) 枚举输入域的笛卡尔积。每份程序对每个输入仅通过 `engineering.runner.run_tests` 在独立的 QuickJS 客体执行。输出异常、非有限数和超时会导致预检失败。下表最后两列给出各错误稿偏离期望值的输入个数。

| 题 | 域大小 | 等价改写及差异数 | 第一份错误稿 | 第二份错误稿 |
| --- | ---: | --- | --- | --- |
| d1 | 1,331 | 端点差乘积 `product` 0 | 按文本排序端点 `sort` 60 | 排除单点区间 `width` 11 |
| d2 | 450 | 切片拼接 `splice` 0 | 深合并丢尾部 `replace` 70 | 浅合并跳过清空 `skip` 14 |
| d3 | 781 | 逐字节累积 `stream` 0 | 末字节零值被忽略 `presence` 126 | 双字节尾部丢最高位 `mask` 5 |
| d4 | 500 | 按位权展开 `digits` 0 | 低字多做符号扩展 `lowword` 50 | 漏掉最小负值 `cutoff` 2 |

4 份原稿也都与期望一致。共 3,062 个题内输入、16 个不同程序版本、12,248 次检查。所有稿件均通过公开和先前输入。因此本组专门衡量既有检查遗漏的问题，不能估计实际遗漏率。上述计数也不能解释为真实用户输入频率。穷举只覆盖约定中的有限输入域。出题、适配与此预检来自同一作者，可能共享理解偏差。
