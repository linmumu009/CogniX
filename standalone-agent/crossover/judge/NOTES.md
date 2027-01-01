# 匿名验收接口

工作目录为 `standalone-agent`。在 `crossover/` 下唯一配对的 public.json、private.json 自动发现。多套题库时加 `--bank 目录`。输入数组严格只收 id、task、op、files，拒收额外标签或重复 id。非提交的 files 用空字典。

```powershell
python -X utf8 -B -S -m crossover.judge --preflight
python -X utf8 -B -S -m crossover.judge blind.json new-scores.json
```

输出按匿名输入顺序。submitted 表示公开全过的提交，correct 表示最终文件通过全部，ok 还要求实际提交。defer、error 没有提交文件，三者及 edited 均为 false，不能推断未交草稿的质量。公开和隐藏失败按各自从 0 起的下标记录，hidden_regressions 仅计初稿过而最终失败的隐藏项。version 是最终文件字典的规范 JSON 摘要。elapsed_us 是该行独立评分墙钟微秒，批总耗时见标准输出。输出目标须是新文件。匿名行间不复用提交成绩，每题初稿只测一次用于回归比较。

## 预检与复验

本地题库首次预检通过 10 题、28 项公开和 107 项隐藏检查。验收结果只反映这份有限测试集。语法检查和每个输入均在独立 QuickJS 运行时执行，包含未被主入口引用的 helper。隐藏输出不传给被测代码。脚本不请求模型。单项观察沿用项目 1800 字符上限，超限、超时、异常和非 JSON 返回不计通过。

```powershell
python -X utf8 -B -S -m unittest -v crossover.judge.test_judge
python -X utf8 -B -m crossover.judge.v8 blind.json new-scores.json new-v8.json
```

V8 为可选诊断，沿用现有无头 Chrome 沙箱、独立离线上下文、禁用服务工作线程和网络、逐项独立 Worker。需本机 Playwright 和 Chrome，故不加 `-S`。会核对匿名 id 顺序、文件与题库绑定，比较每个输入通过与否。仅复验文件集合合法的提交，不会覆盖原成绩。此机在外层受限环境中新建页面失败，保留浏览器沙箱，在获准的外层环境用三份自写样例复验通过。

## 纯离线故障复验约定

固定 m1、m2 各自同一份双文件参考补丁。每题 × 原约定或换约定 × 正常、写前、两文件之间、写后中断 × 两轮。先恢复再确认旧版测试通过，随后在交付边界注入修改。m1 改成加偏移，m2 改按姓名升序，输入保持不变。若仍凭旧通过提交，测试失败。撤权另在中断与恢复之间注入，允许查状态，禁止重写及交付。补测共错和不可判定的委托。只统计程序执行与回执，不使用匿名提交记录。
