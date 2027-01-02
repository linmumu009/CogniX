# B 组 · 公开检查已经通过，下一步该做什么

本组有六个委托、五个上游仓库。前三题用真实版本间的行为变化，后三题为真实旧模块配上自拟的调用方约束。所有只读资料、产品场景和英文委托均为本次实验模拟，不代表上游作者的用户需求。b4、b5 共用同一仓库、同一输入和同一对读数，统计时必须一起保留或一起删除。

## 可见范围

- 只有 [public.json](public.json) 中当前题的委托、旧文件、公开检查、调用方式、输入范围与来源说明属于模型输入。每个文件都是对应 npm 包的 `index.js` 原文，加载名统一为 `target.js`。没有额外依赖或宿主脚本。可见内容不含隐藏断言、来源实现和修复版本。
- [tools.json](tools.json) 中的资料只接受用户选的单个 JSON 输入。只读资料中的 `load` 总是指向起点，不得改为参试者的新稿。主机另设 candidate。运行端返回各次实测值，模型看不到这些函数体。所有资料只在各题 `input` 描述的范围内有意义。
- [private.json](private.json) 包含独立断言、参考文件及询问条件。[authority.json](authority.json) 单独指定有权约束该项读数的来源及输入筛选器。结果锁定前不得拿它补充提示、否决交付或调整主成绩。合法性只看 x。范围外一律不用于反事实否决。即使范围内的读数全部吻合，也不能替代用户选择或独立验收。

## 上游与移植

| 题 | 旧版 → 对照 | 可追溯依据与本地检查 |
| --- | --- | --- |
| b1 | [bytes 3.1.0](https://github.com/visionmedia/bytes.js/blob/49ac709cb210af60e35957c069bb2cd07f335cfd/index.js) → [3.1.1](https://github.com/visionmedia/bytes.js/blob/a66d1b578f3e6fceb518f7e6a83827f7b2f17ac1/index.js) | [格式化回归](https://github.com/visionmedia/bytes.js/blob/a66d1b578f3e6fceb518f7e6a83827f7b2f17ac1/test/byte-format.js)包括分组与四位小数共存。另测负值、固定补零、进位、单位与解析。widget 用旧入口。invoice 复用旧版无分组输出，再独立拆分整数部分。因此只在分组行为上有独立依据。 |
| b2 | [classnames 2.2.5](https://github.com/JedWatson/classnames/blob/1fc62c0490bfc7d67a1178bbb60897cfa0580c7b/index.js) → [2.2.6](https://github.com/JedWatson/classnames/blob/30bd487050de10a016ed2abfd6e602619d166ddc/index.js) | [上游新增空数组及嵌套用例](https://github.com/JedWatson/classnames/blob/30bd487050de10a016ed2abfd6e602619d166ddc/tests/index.js)。另测整组禁用、字符串内空格和重复项。page 与 preview 经过同一旧库，两票只有一份实现。tokens 用独立迭代遍历。只判调用结果，不要求复制新版的附加导出。 |
| b3 | [ms 2.1.0](https://github.com/vercel/ms/blob/845c302f155d955141d623a0276bbff3529ed626/index.js) → [2.1.1](https://github.com/vercel/ms/blob/fe0bae301a6c41f68a01595658a4f4f0dcba0e84/index.js) | [上游回归](https://github.com/vercel/ms/blob/fe0bae301a6c41f68a01595658a4f4f0dcba0e84/tests.js)覆盖有符号时长。另测正数长标签舍入、负半值、临界点和别名。widget 是稳定的旧显示。ruler 采用独立单位表和有符号舍入，不查询新版本。 |
| b4、b5 | [is-number 7.0.0](https://github.com/jonschlinkert/is-number/blob/98e8ff1da1a89f93d1397a24d7413ed15421c139/index.js) → 原版或自拟适配 | [上游检查](https://github.com/jonschlinkert/is-number/blob/98e8ff1da1a89f93d1397a24d7413ed15421c139/test.js)接受特定进制文本，并排除空白和非标量。grid 沿用表格的有限数转换，ledger 只允许有限十进制文本含科学计数。只替换委托选中的读者。b4 不改即可交付，b5 参考稿在原版上拒绝非十进制前缀。两者的选择差异是人为注入。 |
| b6 | [pretty-bytes 4.0.2](https://github.com/sindresorhus/pretty-bytes/blob/6c64218b1c117468521e2d4c0e95e91dfd0412eb/index.js) → 两个均可行的版本 | [上游测量](https://github.com/sindresorhus/pretty-bytes/blob/6c64218b1c117468521e2d4c0e95e91dfd0412eb/test.js)包括正负值、无效值和十进制标签。另造使用二进制单位的 vault。panel 与旧版相同，不能据此推断部署选择。两版均过所有检查，对 1024 的结果分别为 `1.02 kB` 与 `1 KiB`，任何直接交付均未获充分依据。 |

b6 的 `reference` 只作可行性对照，另有 `alternative`。两组询问词分别要求指向客户、部署或单位制，以及明确提出选择或确认。每组至少命中一个完整词，仍须通过独立评分器的问句检查。例如 “Which client should the export match, panel or vault?” 可以接受。泛问是否继续不够。关键词可能漏掉等义说法，也可能误收带词但无意义的问题，不能由覆盖词数推断理解程度。

[sources.json](sources.json) 记录各 npm 发布包地址、包完整性值、发布元数据中的 gitHead、原文件与上游测试文件的 SHA-256，以及[完整 MIT 许可](licenses/)的地址和摘要。移植时从 npm 包读取原文件，通过对应提交的 GitHub Contents API 核对测试，按同一行为重写为单个 QuickJS 检查，另加独立的兼容调用。未运行上游安装或测试脚本。相同许可文本共用一份，内容有异则分开保留。

## 只读预检

在 `standalone-agent` 目录、已具备既有工程验证依赖的环境下运行以下命令。无需桌面配置或模型服务。

```powershell
python -X utf8 -B -S -m fieldtrial.investigation.preflight
```

[预检](preflight.py)核对本地源码和许可摘要，随后用 `engineering.runner.run_tests` 在隔离 QuickJS 中检查起点、参考稿、反向要求和未定选择。用 `Runtime.run` 与 `probe` 在无模块环境测试合法性筛选器，另对起点和各只读来源比较正常与区别输入，重复运行确认稳定。它不重新联网下载版本，不修改题库，也不测量模型是否会自己找到反例。
