# 迁移复核 · 文本与格式

四个公开模块来自本地 npm 缓存，对照前几轮的工程来源和本轮原有 16 个项目后另选。每题包含原始读者、一份等价改写和两份边界遗漏。**改写及错误都为本次自拟，不代表原包存在这些问题。** 两个 jshttp 模块只保留内存中的列表合并与语言排序，不处理请求或响应。

[public.json](public.json) 含全部输入约定、三项公开检查和三项先前调查。每题六项互不重复。[readers.json](readers.json) 存放单文件 CommonJS 程序，每份可作为 `unit.js` 加载。[cases.json](cases.json) 存放依序应用的唯一片段替换、正确性标签和证人输入。作者的证人、标签及预检期望只用于核对，不能作为选点输入。

| 题 | 缓存发布包 | 原行为与移植 | 完整域大小 | 两份错误稿分别偏离的输入数 |
|---|---|---|---:|---:|
| f1 | lydell/js-tokens 4.0.0 | 用原正则及词元分类读取短片段，仅返回类型与原文，不执行片段 | 781 | decimal-end 53，spread 9 |
| f2 | sindresorhus/figures 6.1.0 | 保留特殊符号表及替换函数，将终端能力改成显式参数 | 800 | first-only 100，alias-order 141 |
| f3 | jshttp/vary 1.1.2 | 提取字段名规则、解析函数与追加函数，去除外部对象接口 | 780 | store-spelling 102，leading-star 160 |
| f4 | jshttp/negotiator 1.1.0 | 直接传入结构化语言偏好与固定版本列表，保留原匹配、优先级与排序 | 343 | quality-first 40，edition-order 16 |

## 复验

从 `standalone-agent/` 运行。第二条命令额外要求本地 `runs/npm-cache/_cacache`，重新核对缓存索引、压缩包 SHA-512、版本、许可和移植结果。

```powershell
python -X utf8 -B -S -m probetrial.replica.forms.preflight
python -X utf8 -B -S -m probetrial.replica.forms.preflight --cache
```

[upstream.py](upstream.py) 只从缓存归档中读取清单、原文件和 [MIT 许可](licenses/)，不安装或执行包。各项摘要和移植范围见 [sources.json](sources.json)。缓存核对以现存索引为依据，无法验证远端发布者身份。

[preflight.py](preflight.py) 从公开 schema 完整枚举 2,704 个分题输入，用按契约独立编写的 Python 期望对照隔离 QuickJS 的结果。16 份程序各不相同，共检查 10,816 组程序与输入。四份原稿和四份等价改写均与契约一致。所有错误稿都通过公开及先前检查，每稿另有不重合的证人证实输出差异。任何异常、超限或缺少读数都会使预检失败。

完整性只覆盖给定字母表、长度、组合和选项。表中计数描述冻结错误在有限域上的覆盖范围，不能解释为真实负载下的发生率或任何选点方法的成功率。
