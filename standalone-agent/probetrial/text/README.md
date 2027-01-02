# 文本与格式处理 · 离线冻结题

八个独立仓库各提供一项真实模块行为。每题有原稿、一个行为等价的改写、三个模拟维护失误的改稿。**所有改稿均为本轮自拟，不能据此认定上游有相应缺陷。** 核对了 fieldtrial、actiontrial、feedbacktrial 的来源清单，以及更早 checks 目录下的工程题来源。这八个仓库均未用作上述题目的来源。更早使用过的 eemeli/yaml 已排除，t3 来自独立的 nodeca/js-yaml。

## 输入、读者与真值

- [public.json](public.json) 给出契约、完整输入域、三项公开验收和三项先前调查。字符串长度按 Unicode 码点计，所有对象字段必填，不接受额外字段。
- [readers.json](readers.json) 保存客户指定的 CommonJS 单文件读者。每次在隔离环境内以 `unit.js` 加载，调用 `load('unit.js')(x)`，返回严格 JSON 值。
- [cases.json](cases.json) 仅用于准备候选和核验标签。每项替换在当前文本中必须恰好命中一次。错误标签附一条不在公开或先前输入内的反例。[controls.py](controls.py) 另写了 Python 期望和作者复查样本。反例、标签、作者样本及其期望不供选点程序使用。

| 题 | 本地 npm 发布包 | 原模块保留范围和必要适配 |
|---|---|---|
| t1 | toidentifier 1.0.1 | 保留完整 CommonJS 文件，检查空格分词、首字符大写及过滤顺序。 |
| t2 | strip-final-newline 4.0.0 | 原字符串及字节处理均保留，将 ESM 出口改成统一的 ASCII 文本调用。 |
| t3 | js-yaml 4.3.3 | 提取整数标量判定和数值构造，省去类型注册。无效标量返回 null。 |
| t4 | turndown 7.2.5 | 提取围栏代码块规则和重复字符函数，用文本及语言标签代替浏览器节点。 |
| t5 | @babel/code-frame 7.29.20 | 使用原位置和渲染函数，固定无颜色模式，输入片段拼成单行选区及多行上下文。 |
| t6 | fuzzysort 4.0.2 | 使用原高亮函数，略去此接口没有的键得分检查。入参位置先去重和过滤越界，保留核心排序与相邻合并。 |
| t7 | minisearch 7.3.0 | 提取 SearchableMap 建树和模糊搜索，按词首次出现顺序输出词与编辑距离。 |
| t8 | xmlchars 2.2.0 | 提取 XML 1.0 第五版的名称字符谓词，按码点组成 name 与 token 两种文本检查。 |

[sources.json](sources.json) 按题记录仓库、包版本、缓存完整性、原文件与读者 SHA-256、许可及移植说明。[licenses/](licenses/) 保存各发布包的 MIT 许可原文。源码统一为 LF，t6 许可按原包 CRLF 复核。[upstream.py](upstream.py) 对压缩包只读指定的普通文件，不安装依赖、不解包到磁盘、不执行包内脚本。

## 复验

从 `standalone-agent/` 运行。第一条只用冻结文件和现有 QuickJS 运行器。第二条还需本机 `runs/npm-cache/_cacache`，会从索引恢复 SHA-512，核验压缩包、重建读者并核对完整许可。

```powershell
python -X utf8 -B -S -m probetrial.text.preflight
python -X utf8 -B -S -m probetrial.text.preflight --cache
```

40 份候选均通过各自三项公开检查。24 份错误稿都有独立反例，先前调查能识别其中 5 份。预检按题去重合计 1,362 个输入。原稿和等价稿均与按契约计算的期望一致。错误稿需在自己的反例上返回不同的合法结果，异常或执行未决不算命中。所有程序只在工程运行器的独立 QuickJS 环境执行。

上述数据只用于核对题库。有限样本无法证明等价，也不能据此推断选点方法的效益、实际维护错误频率或真实调用分布。缓存核验以本地完整性索引为依据，不证明远程发布者身份。
