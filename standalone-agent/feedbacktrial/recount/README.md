# 独立核账

在 `standalone-agent` 目录运行纯模拟测试。

```powershell
python -X utf8 -B -S -m unittest feedbacktrial.recount.test_recount
```

封存并锁定评分后，由统筹传入四个已解码的 JSON 对象。核账器不查找本轮结果，无网络、模型、JS 和写入操作。

```python
from feedbacktrial.recount import audit

report = audit(seal, gate, archive, scores)
assert report["binding"] == scoring  # 与另存的匿名评分锁逐字段比较
```

- `binding` 重建排序后的匿名输入及评分摘要。调用者须独立持有评分锁。核账器不重新解释隐藏测试，不替代私人扣账记录对账。
- `physical` 仅按唯一实际登记计本轮请求，包含校准和失败。按阶段、样本和部署分拆。首稿工具、整批复测与独立复查的工具计时各计一次。微秒与毫秒分列，不把并发用时之和当墙钟，不把 token 当金额。
- `groups` 以组号索引。`used` 是已占路径位置，`prefix_calls` 是本轮新付的首稿调用数，`remaining` 是复查前余额，`limits` 对应本组按物理下标排列的请求上限，`index` 是各臂对应的复查下标，`left` 为各臂期末余额。P 为原稿，S 自查，K 只看起点冲突且本次可比的点，A 看全部可比点。相同请求仅采一次。显示数为零与未给复查机会分开。
- `logical` 分 `three` 与 `extended` 两层，各自按 `n` 新题、`h` 历史和 P/S/K/A 统计。每种策略单独计算，不能跨臂或跨上限相加。三次上限下晚交稿沿用 P。历史旧请求只占 `path_requests` 的位置，不进入本轮 `requests` 和费用。逻辑工具时间只计初次操作和终稿检查。按需复测列所需点数，K 在整批计时中无法拆出精确单点耗时。
- `good` 为合格交付，`wrong` 为误交，`ask` 为全部提问，`other` 为其余未交，四项互斥。`ask_required` 为应询问题数，`required_question` 是其中确有提问的数量，`needed_ask` 还要求询问判为合格。费用字段同时给出已知量和 `*_missing` 计数。缺失记录、越界与绑定矛盾抛出异常。

仅使用标准库。重建请求时读取按计划摘要核对的公开任务、输入声明及只读工具定义。历史首稿取自上一轮已公开的去标识历史与对应旧计划，先核文件摘要再核历史去重和余额。测试使用内存构造的公开任务及存档替身。不会读取私有题库、本轮采集目录或桌面配置。
