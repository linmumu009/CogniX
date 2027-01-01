# 在本地复核这一批

从仓库根目录进入 `standalone-agent`。本批使用 Windows、Python 3.11.7、Node 24.19.0 和 engineering 下的 quickjs-emscripten 0.31.0。首次准备依赖可用 `npm ci --prefix engineering`。以下复核命令不需要真实模型、Electron 或供应商密钥。不要把提交代码抽出来在宿主 Node 中执行。

## 复核主成绩和汇总

```powershell
node crossover/fixtures/build.cjs
node crossover/holdout/check.cjs
node crossover/desktop.test.cjs
python -X utf8 -B -S -m unittest crossover.test_protocol crossover.test_supplement crossover.judge.test_judge crossover.judge.test_portability crossover.analysis.test_summarize
python -X utf8 -B -S -m crossover.judge --preflight
python -X utf8 -B -S -m crossover verify
python -X utf8 -B -S -m crossover.supplement
python -X utf8 -B -S -m crossover.compatibility
python -X utf8 -B -S -m crossover.audit
python -X utf8 -B -S -m crossover.judge.faults
```

- 两个 Node 脚本只执行出题者编写的固定参考及初稿，检查题库、边界和重复输入。单元测试用模拟回执，错误和未决请求都不能免费重试。
- `verify` 从[事前分组](batch/seal.json)和[结构化回执](batch/records.json)重建每次请求、准备与交付状态，按匿名顺序重新执行 QuickJS。除耗时外逐项比较[原始验收](batch/grades.json)，再核对[带标签的统计输入](batch/scored.json)。缺行、错版本与封存文本漂移都会阻止通过。
- `crossover.supplement` 重跑 216 个额外检查在六题所有已返回实现上的结果，比较[补充记录](batch/secondary.json)，并核对仅首稿公开失败时取另一次答案的重放。详见[补测约定](SUPPLEMENT.md)。
- `crossover.compatibility` 放宽两种合法本地相对导入的后缀要求，在原始源码上复跑[包含新边界的兼容性复验](batch/compatible-extra.json)。这是揭分后的敏感性检查。
- `crossover.audit` 对齐两种引擎、兼容性、预算、模型回报、诊断和表格，在新临时目录从逐行成绩重算并逐字比较[中文统计报告](batch/analysis/REPORT.md)和[完整统计量](batch/analysis/summary.json)。计量对为已知总量、缺失请求数。最后一条命令在新工作副本复跑[故障试验](judge/RESULTS.md)。
- 这些校验可发现内部不一致。封存使用本机时间和摘要，不能解决全部记录被一起替换、同一实现产生系统性偏差或远程服务以后换版的问题。QuickJS 有单项执行时限，机器负载导致的漂移应另行记录。

## 用新目录复跑匿名核查

以下命令不覆盖原记录。V8 复验另需 Python Playwright 和本机 Chrome，保持浏览器沙箱与离线网络限制。离线复验不需要解锁桌面连接。

```powershell
$work = Join-Path "runs" ([guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work -Force | Out-Null
python -X utf8 -B -S -m crossover mask "$work/blind.json"
python -X utf8 -B -S -m crossover.judge "$work/blind.json" "$work/grades.json"
python -X utf8 -B -S -m crossover.judge.portability "$work/blind.json" "$work/portability.json"
python -X utf8 -B -m crossover.judge.v8 "$work/blind.json" "$work/grades.json" "$work/v8.json"
python -X utf8 -B -S -m crossover.analysis.summarize crossover/batch/scored.json "$work/analysis"
```

原始评分阶段只交给验收端四个字段，分别为匿名标识、题号、操作与文件。评分完成后协调者按编号和文件、题本摘要合并。归档后所有材料可相互关联，不能再把这些题充作新的盲题。

## 采集边界

[在线入口](__main__.py)受本批固定模型、封存文件、桌面配置和本机账本约束。已封账的目录在进入桌面连接前拒绝二次采集。每次付费尝试先用独占文件记账，按题、轮、组和步骤绑定请求。主机遇到未决结果不能再发送该请求。原始路由绑定和本机账本留在忽略目录，不随实验发布。回执只记录结构化产物、用量、错误和耗时等字段，不保存身份凭据、地址、私人消息、模型内部推理或原始 HTTP 响应。新批次需独立授权、重新封题并使用新账本。
