# A 组独立压力检查

[checks.json](checks.json) 每题 8 项，每项为单个隔离 JS 测试体。只据 [公开题目](../work/public.json) 的委托、公开示例和可见接口编写，未查看私有验收、预检、参考稿、上游改动或采集结果。仅供另行复核，不能改变主评分。编写时公开文件共 24,172 字节，含 6 题、18 个示例。

- 原始字节 SHA-256 为 `b568607274b5d7ff9b90873faebc1bde6182c1acb6bbc7ec69364f2c9edc87dd`。
- JSON 内容 SHA-256 为 `ffe52ee192339302aa6402bc64ccc4f318b91eb72d83cdfae3d9ec150acea6d3`。按 Python `json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')` 计算，不受文件换行差异影响。

| 题 | 压力检查重点 | 未据此裁定的行为 | 公开起点通过 |
| --- | --- | --- | ---: |
| a1 | 兄弟分支与顺序、数组索引、安全模式和分隔符 | 零或负深度、扁平键冲突 | 4/8 |
| a2 | 顶层与深层双向换型、连续合并、自定义数组合并和克隆隔离 | 默认引用身份、自定义合并器与克隆的优先关系 | 1/8 |
| a3 | 尾部连续空字段、引号、换行和跳行时的回调序号 | 非法引号、独立空行、多字符分隔符 | 2/8 |
| a4 | 读取提升、覆写顺序、对象键与 NaN、删除和轮换 | 迭代中修改、内部存储和删除返回值 | 4/8 |
| a5 | 跨层共享、祖先回指、替换器、排序与缩进 | 回指数组、特殊对象、异常文案 | 1/8 |
| a6 | 分数容量、满队列错误与内容、类型化构造器和复用 | 负容量、并列优先级次序、内部数组布局 | 3/8 |

在 `standalone-agent` 下执行以下 PowerShell 片段，可用公开起点复查 15 项通过、33 项不符。无未捕获异常或超时。

```powershell
@'
import json
from pathlib import Path
from engineering.runner import run_tests
p = json.loads(Path("actiontrial/work/public.json").read_bytes())
c = json.loads(Path("actiontrial/holdout/checks.json").read_bytes())
for task, cases in c.items():
    print(task, run_tests(p[task]["files"], cases))
'@ | python -X utf8 -B -S -
```

另在隔离 QuickJS 中用同一作者按题面构造的临时行为模拟核对，公开及新增检查均可满足。模拟只用于排查测试本身的矛盾，未保存为参考方案。随后由统筹线程独立核实六份参考稿均通过。实际交稿结果见[主评分与额外回归](../BUDGET.md)。
