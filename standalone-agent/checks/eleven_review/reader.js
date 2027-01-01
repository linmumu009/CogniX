"use strict";
const $ = (id) => document.getElementById(id);
const data = JSON.parse($("data").textContent);
const labels = {
  direct: "直接交付",
  coverage: "按覆盖度",
  decision: "多步决策",
  greedy: "贪心分歧",
  dispute: "只查分歧",
};
const arms = Object.keys(labels);
const escapeText = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[x],
  );
const fmt = (x) =>
  `<code>${escapeText(JSON.stringify(x).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")))}</code>`;
const point = (x) => fmt(Object.keys(x).length === 1 && "s" in x ? x.s : x);
const cell = (c) => (c.value ? fmt(c.value.result) : `<code>异常 · ${escapeText(c.error)}</code>`);
const ids = (l) => l.map((i) => i + 1).join("、") || "无";
const number = (i) => (i == null ? "暂缓" : `候选 ${i + 1}`);
const pill = (txt, cl = "") => `<span class="pill ${cl}">${txt}</span>`;
const btn = (k, v, txt, state = false, kind = "", off = false) =>
  `<button data-${k}="${v}" ${off ? "disabled" : ""} ${state === null ? "" : `aria-pressed="${state}"`} class="${kind}">${txt}</button>`;
const table = (head, rows, cl = "", focus = -1) =>
  `<div class="scroll"><table class="${cl}"><thead><tr>${head.map((x) => `<th scope="col">${x}</th>`).join("")}</tr></thead><tbody>${rows.map((r, i) => `<tr ${i === focus ? 'class="hot"' : ""}>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const units = (n) =>
  `<span aria-label="剩余 ${n} 点">${[1, 2, 3].map((i) => `<i class="dot ${i <= n ? "on" : ""}"></i>`).join("")}</span>`;
let topic = 0,
  mode = 0,
  arm = "decision",
  step = 0,
  show = true,
  manual = false,
  own;
const current = () => data.topics[topic],
  config = () => current().configs[mode],
  track = () => config().arms[arm];
function reset() {
  own = { live: [...config().arms.direct.initial], left: 3, log: [], selected: null, end: false };
  step = 0;
  show = true;
}
function present() {
  const t = current();
  $("topic").value = topic;
  $("config").innerHTML = [0, 1].map((i) => btn("config", i, `配置 ${i + 1}`, i === mode)).join("");
  $("mode").innerHTML =
    btn("view", "trace", "看实验记录", !manual) + btn("view", "play", "自己选问", manual);
  const hint = Object.keys(t.points[0]).length === 1 ? "　输入简写为 x.s 的值" : "";
  $("brief").innerHTML =
    `<strong>${escapeText(t.desc)}</strong> <span class="quiet">· ${escapeText(config().id)}${hint}</span>`;
  $("arms").hidden = manual;
  $("arms").innerHTML = arms.map((a) => btn("arm", a, labels[a], a === arm)).join("");
  if (manual) play();
  else trace();
  $("source").innerHTML =
    `<div class="lower"><details><summary>原题与 3 个公开例子</summary><p lang="en" class="sub">${escapeText(t.text)}</p>${table(
      ["输入", "输出"],
      t.points.slice(0, 3).map((p, i) => [point(p), fmt(config().target[i])]),
    )}</details>
  <details><summary>模型实际给出的 4 份代码</summary><small>按模型给出的顺序编号。这里仅展示文本。</small>${t.drafts.map((b, i) => `<details><summary>${number(i)}　<code>${t.versions[i].slice(0, 10)}</code></summary><pre>${escapeText(b)}</pre></details>`).join("")}</details></div>`;
}
function predictions(before, after, index, revealed) {
  return `<div class="ledger">${before
    .map((i) => {
      const keep = after.includes(i);
      return `<div class="answer ${revealed ? (keep ? "keep" : "removed") : ""}"><div class="spread"><strong>${number(i)}</strong>${revealed ? pill(keep ? "保留" : "撤回", keep ? "pass" : "fail") : pill(i === before[0] ? "首选" : "备选")}</div>${cell(current().predicted[i][3 + index])}</div>`;
    })
    .join("")}</div>`;
}
function why(p) {
  const s = p.plan,
    o = s.options.find((v) => v.index === s.index);
  switch (s.why) {
    case "outcome_value":
      return `假设正确实现在候选中。现在停下，最多能选对权重为 ${s.stop} 的一种。先问这一题，后续根据回答选择，能选对的分支权重合计可达 ${o.mass}/${s.total}。并列时优先预期花费少的路线。`;
    case "coverage":
      return `按输入结构与已知样例的最小距离除以价格排序。此题距离为 ${o.novelty}，不使用候选间的分歧选问。`;
    case "pair_split":
      return `此题可分开的候选对权重之和为 ${o.pairs}，价格 ${o.price} 点。优先选每点能分开更多候选的输入。`;
    default:
      return "剩下的候选在买得起的输入上没有分歧。按覆盖度补问，希望能发现它们一起犯的错。";
  }
}
function options(s) {
  const dp = s.plan.why === "outcome_value";
  const choices = s.plan.options;
  return `<details><summary>比较本轮可选的 ${choices.length} 个输入</summary><p class="sub">候选按顺序获得 4、3、2、1 的相对权重。分歧值是预测不同的各对候选的权重乘积之和。距离越大，形状越新。${dp ? "可保权重考虑后续询问，分不出时按立即停止计。这些权重未经概率校准。" : ""}</p>${table(
    ["输入", "价格", "分歧值", "距离", ...(dp ? ["可保权重"] : [])],
    choices.map((o) => [
      point(current().points[o.index + 3]),
      o.price,
      o.pairs,
      o.novelty,
      ...(dp ? [o.mass] : []),
    ]),
    "wide",
    choices.findIndex((o) => o.index === s.plan.index),
  )}</details>`;
}

function finish(chosen, manualRun) {
  const g = config(),
    a = track(),
    t = current();
  const misses = chosen == null ? [] : g.errors[chosen];
  const pass = chosen != null && !misses.length;
  const first = misses[0];
  const cut = {
    before: "写前退出，查明没有写入后重试",
    after: "写后回执遗失，确认已写入后复验",
    "": "正常写入",
  };
  const result =
    chosen == null
      ? "没有剩余实现，暂缓交付"
      : pass
        ? `${number(chosen)} 通过全部 31 项`
        : `${number(chosen)} 仍有 ${misses.length} 项错误`;
  const comparisons = t.points.map((p, i) => [
    i < 3 ? "公开" : i < 15 ? "可问" : "留出",
    point(p),
    fmt(g.target[i]),
    ...t.predicted.map(
      (v, j) => `<span class="${g.errors[j].includes(i) ? "fail" : ""}">${cell(v[i])}</span>`,
    ),
  ]);
  const bad = misses.length
    ? `<p>首个不符出现在${first < 15 ? "可问范围" : "留出范围"}。输入 ${point(t.points[first])}，实现返回 ${cell(t.predicted[chosen][first])}，期望 ${fmt(g.target[first])}。</p>`
    : "";
  const detail = manualRun
    ? `<p class="sub">模拟只从四个初稿中选择。没有运行新代码、真实写入或请求模型。</p>`
    : `<p>${cut[g.cut]}。副本验收检查了 ${a.verified} 个已知输入。</p>
     <details><summary>查看交付操作与版本</summary><p>目标版本 <code>${t.versions[chosen]}</code></p><p>委托标识 <code>${a.bound}</code></p>${table(
       ["动作", "回执"],
       a.actions.map((v) => v.map(escapeText)),
     )}</details>`;
  const path = manualRun
    ? `多步决策在同一配置选了 ${number(g.arms.decision.choice)}，${g.arms.decision.ok ? "通过全部评分" : "仍有错误"}。`
    : `选中 ${number(chosen)}，实际花费 ${a.cost} 点。`;
  return `<div class="result"><div class="spread"><h3>${manualRun ? "模拟结果" : "副本交付与独立评分"}</h3>${pill(manualRun ? "离线推演" : "真实记录")}</div>
    <div class="msg ${pass ? "pass" : "fail"}"><strong>${result}</strong>${bad}<p>${path}</p></div>
    <div class="label">评分后揭晓 · 四个初稿中${g.good.length ? `完全通过的是候选 ${ids(g.good)}` : "没有一份完全合格"}。</div>${detail}
    <details><summary>逐项比较 31 个输入和 4 份候选</summary><p class="sub">作决定之前看不到留出输入。红色表示返回值与预期不一致。</p>${table(["范围", "输入", "期望", "候选 1", "候选 2", "候选 3", "候选 4"], comparisons, "grid")}</details></div>`;
}
function trace() {
  const a = track(),
    ss = a.steps,
    s = ss[step];
  const line = `<div class="spread timeline"><div class="steps">${ss.map((x, i) => btn("step", i, `第 ${i + 1} 问`, step === i)).join("")}${btn("step", ss.length, "交付与评分", !s)}</div><small>${ss.length} 次询问　·　共 ${a.cost} 点</small></div>`;
  if (!s) {
    const end =
      a.end === "direct"
        ? "跳过询问。按顺序选择首个通过公开例子的实现。"
        : a.end === "agreement"
          ? "已没有能区分剩余候选且付得起的输入。按原次序选第一个。"
          : "剩余额度不足以继续询问。按原次序选第一个未被推翻的候选。";
    $("stage").innerHTML =
      line + `<div class="msg"><strong>${end}</strong><p>本次可选候选为 ${ids(a.live)}。</p></div>`;
    $("under").innerHTML = finish(a.choice, false);
    return;
  }
  const after = s.after,
    ix = s.plan.index;
  const result = s.moved
    ? `首选从 ${number(s.live[0])} 改为 ${number(after[0])}。`
    : `${number(s.live[0])} 仍是首选。`;
  const whyRemoved = s.removed.length
    ? `候选 ${ids(s.removed)} 的预报与实测冲突，独立重跑后仍不符。`
    : "这次实测未推翻现有预测。";
  $("stage").innerHTML =
    line +
    `<div class="work" style="margin-top:17px">
    <div class="pane"><div class="spread"><b>先选输入</b>${units(s.left)}</div><div class="big">${point(s.input)}</div>
      <div class="spread">${pill(`花 ${s.price} 点`)}<span>询问前还剩 ${s.left} 点</span></div><hr>
      <strong>为什么先问它？</strong><p>${why(s)}</p><p class="quiet">询问前首选为 ${number(s.live[0])}。</p></div>
    <div><div class="spread between"><strong>已登记的执行预测</strong>${btn("action", "toggle", show ? "只看询问前" : "揭晓实测", null, show ? "small" : "primary")}</div>
    ${predictions(s.live, after, ix, show)}
    ${
      show
        ? `<div class="msg pass"><div class="call"><strong>旧接口两次都返回</strong>${fmt(s.actual)}</div><p>${whyRemoved}${result}</p></div>
     <div class="spread" style="margin-top:12px"><small>公开对照通过 · 余额 ${s.left - s.price} 点</small>${btn("step", step + 1, step + 1 === ss.length ? "看交付与评分 →" : "看下一问 →", null, "primary")}</div>`
        : `<div class="msg quiet">预测已随任务和版本登记。此时还没有使用本次查询的答案。</div>`
    }</div></div>`;
  $("under").innerHTML =
    options(s) +
    `<details><summary>查看预测凭据</summary><p class="sub">下面是询问前保存的输入、方案、预测及预算的摘要。${show ? `已在新环境复核的候选编号为 ${ids(s.retested)}。` : ""}</p><code>${s.forecast}</code></details>`;
}
function play() {
  const t = current(),
    g = config(),
    s = own;
  const done = (i) => s.log.some((x) => x.i === i);
  const j = s.selected;
  const unavailable = s.end || !s.live.length || !t.prices.some((p, i) => !done(i) && p <= s.left);
  const history = s.log.map((v, i) => [
    i + 1,
    point(t.points[3 + v.i]),
    fmt(g.target[3 + v.i]),
    ids(v.removed),
    v.price,
  ]);
  const top = `<div class="spread"><strong>你有 ${s.left} 点 · 首选 ${number(s.live[0])}</strong><div class="row">${units(s.left)}${btn("action", "reset", "重新开始", null, "small")}</div></div>`;
  const intro = `<p class="sub">从 12 个已授权输入里选一个，先查看候选的预测，确认询问后才会扣点。可以随时停止。模拟会按原顺序选第一份仍有效的实现。</p>`;
  const grid = `<div class="manualmenu">${t.prices.map((p, i) => btn("offer", i, `${point(t.points[3 + i])}<span>${done(i) ? "已问" : `${p} 点`}</span>`, j === i, "", done(i) || p > s.left)).join("")}</div>`;
  const last = s.log.at(-1);
  const feedback = last
    ? `<div class="msg pass">上一次输入 ${point(t.points[3 + last.i])}，旧接口返回 ${fmt(g.target[3 + last.i])}。${last.removed.length ? "排除候选 " + ids(last.removed) : "所有预测均符合"}。</div>`
    : "";
  const inspect =
    j !== null
      ? `<div class="spread between"><strong>当前预报　${point(t.points[3 + j])}</strong>${btn("action", "ask", `花 ${t.prices[j]} 点询问`, null, "primary")}</div>${predictions(s.live, [], j, false)}`
      : "";
  const action = `<div class="spread"><span>仍可选择候选 ${ids(s.live)}</span>${btn("action", "end", "停止并揭晓评分 →", null)}</div>`;
  $("stage").innerHTML =
    top +
    feedback +
    (unavailable
      ? ""
      : `<div class="body" style="padding:12px 0 0">${intro}${grid}<div>${inspect}</div>${action}</div>`);
  $("under").innerHTML =
    (history.length ? table(["步骤", "输入", "实测", "排除", "花费"], history, "wide") : "") +
    (unavailable ? finish(s.live[0] ?? null, true) : "");
}
function ask() {
  const t = current(),
    s = own,
    i = s.selected;
  if (s.end || i === null || s.log.some((v) => v.i === i) || t.prices[i] > s.left) return;
  const before = s.live,
    expected = JSON.stringify(config().target[3 + i]);
  s.live = before.filter((k) => {
    const c = t.predicted[k][3 + i];
    return c.value && JSON.stringify(c.value.result) === expected;
  });
  s.left -= t.prices[i];
  s.log.push({ i, removed: before.filter((k) => !s.live.includes(k)), price: t.prices[i] });
  s.selected = null;
}

function budget() {
  const n = Number($("budget").value);
  $("shown").textContent = n + " 点";
  const stats = data.credits[n];
  $("costTable").innerHTML = table(
    ["策略", "合格", "误选", "暂缓", "询问", "花费"],
    arms.map((k) => {
      const v = stats[k];
      return [labels[k], v.ok, v.wrong, v.held, v.questions, v.spend];
    }),
  );
}
function extras() {
  const rows = [
    ["full_dispute", "初稿齐全 · 只查分歧"],
    ["full_residual", "再查已排除者暴露的分歧"],
    ["full_expanded", "另获授权，扩展输入"],
    ["full_combined", "再尝试局部组合"],
    ["missing_dispute", "撤掉一份 · 只查分歧"],
    ["missing_combined", "撤掉一份 · 三项全做"],
  ];
  const grid = table(
    ["补测步骤", "起点", "合格", "误交", "暂缓", "询问", "花费"],
    rows.map(([k, v]) => {
      const a = data.extra[k];
      return [v, a.n, a.ok, a.escaped, a.held, a.queries, a.spend];
    }),
    "wide",
  );
  const probes = [
    ["seen_full", "原题 · 齐全"],
    ["seen_missing", "原题 · 去一份"],
    ["cross_full", "规则交叉 · 齐全"],
    ["cross_missing", "规则交叉 · 去一份"],
  ];
  const t = table(
    ["起点", "组数", "原有误交", "每种再问", "可找到反例", "覆盖拦住", "邻近拦住"],
    probes.map(([k, v]) => {
      const a = data.guard[k];
      return [
        v,
        a.n,
        a.stop_escaped,
        a.neighbor_questions,
        a.recoverable_error,
        a.coverage_caught,
        a.neighbor_caught,
      ];
    }),
    "grid",
  );
  $("extra").innerHTML =
    `${grid}<p class="sub">前三行及第五行记录当时所选实现的成绩。包含局部组合的两行经过真实副本验收。原题先识别缺少合格实现的情况，再尝试补救。撤掉候选后仍有一份新组合错误地通过已知检查。</p>
   <div class="subtle"><h3>只剩一次机会，该追查刚才的反例吗？</h3><p class="sub" style="margin:10px 0">把六类接口的两条规则交叉组合，再对比立即停止、问覆盖面最广的一个输入和问最像最近反例的一个输入。后两种策略只能在原预算有余额、还有待验收实现时追加询问。</p>
   ${t}<p class="note">最后一步只允许拦截，不能再改代码。两种方法都没有拦错。新组合中邻近复查多拦住一次，这一次却取决于两个同分输入的顺序。原题去掉一份候选后，邻近法拦住的数量也会随并列选择在 2 到 5 之间变化。</p>
   <p class="sub">交叉配置的 12 个完整起点中，10 组合格，1 组误交，1 组暂缓。仅有共享证据时，多个实现完全同意也可能一起出错。</p></div>`;
}
function independent() {
  const key = $("setting").value;
  const x = data.witnesses[key].trials[Number($("block").value)];
  const item = (label, out) =>
    `<div class="answer"><div class="quiet">${label}</div>${cell(out)}</div>`;
  const view = x.corrected
    ? `<div class="pane"><div class="call"><strong>用一点问这个输入</strong>${point(x.input)}</div><p><code>${x.codepoints}</code></p></div>
    <div class="ledger">${item("原稿预报", x.leader)}${item("标准实现预报", x.standard)}</div>
    <div class="msg pass"><div class="call"><strong>旧接口两次均返回</strong>${fmt(x.answer)}</div>
    <p>对照通过，复现了原稿的错误，换用其他候选。在完整 815 项上，不符项由 ${x.initial} 降到 ${x.final}。</p></div>
    <details><summary>${x.agree ? "四份原始模型代码都给出了同一个错误结果" : "四份原始模型代码在这个输入上有分歧"}</summary>
    <div class="ledger">${x.drafts.map((c, i) => item(number(i), c)).join("")}</div></details>`
    : `<div class="msg pass"><strong>本组不用提问。</strong><p>原稿与仍然符合已知事实的标准实现，在这 16 个输入上预测一致。保留原稿，未消耗旧接口额度。后续评分通过了全部 815 项。</p></div>`;
  $("observation").innerHTML =
    view +
    `<p class="sub">真实副本验收 ${x.verified} 个已知输入 · 旧接口调用 ${x.calls} 次 · 版本 <code>${x.version.slice(0, 12)}</code></p>`;
}
function additional() {
  $("wideTable").innerHTML = table(
    ["起点", "新增全过", "可查出", "按输入", "按分歧", "输入与输出", "其中共同错误命中"],
    ["decision", "combined"].map((k) => {
      const d = data.wider[k];
      return [
        k === "decision" ? "主决策终稿" : "补测终稿",
        d.new_ok + "/24",
        d.opportunities,
        d.input,
        d.dissent,
        d.joint,
        d.input_shared + d.dissent_shared + d.joint_shared,
      ];
    }),
    "grid",
  );
  $("block").innerHTML = Array.from(
    { length: 16 },
    (_, i) => `<option value="${i}">第 ${i + 1} 组</option>`,
  ).join("");
  for (const id of ["setting", "block"]) $(id).addEventListener("change", independent);
  independent();
}
function setup() {
  $("chart").innerHTML = arms
    .map((k) => {
      const r = data.totals[k];
      const ticks = Array.from(
        { length: 24 },
        (_, i) => `<i class="${i < r.ok ? "hit" : ""}"></i>`,
      ).join("");
      return `<button class="bar ${["decision", "dispute"].includes(k) ? "main" : ""}" data-chart="${k}" aria-label="查看${labels[k]}，合格 ${r.ok}，询问 ${r.queries} 次"><span>${labels[k]}</span><span class="ticks" aria-hidden="true">${ticks}</span><span>${r.ok}</span><span>${r.queries}</span></button>`;
    })
    .join("");
  $("topic").innerHTML = data.topics
    .map(
      (t, i) =>
        `<option value="${i}">${String(i + 1).padStart(2, "0")}　${escapeText(t.title)}</option>`,
    )
    .join("");
  $("topic").addEventListener("change", (e) => {
    topic = Number(e.target.value);
    reset();
    present();
  });
  $("budget").addEventListener("input", budget);
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    const d = b.dataset;
    const focus = [...b.attributes].find((a) => a.name.startsWith("data-"));
    if ("demo" in d || "chart" in d) {
      if (d.demo) {
        topic = data.topics.findIndex((t) => t.name === d.demo);
        mode = Number(d.demo === "csv" || d.demo === "query");
        arm = "decision";
      } else arm = d.chart;
      manual = false;
      reset();
      present();
      $("lab").scrollIntoView();
      $("topic").focus({ preventScroll: true });
      return;
    }
    if ("config" in d) {
      mode = Number(d.config);
      reset();
    }
    if (d.view) {
      manual = d.view === "play";
      reset();
    }
    if (d.arm) {
      arm = d.arm;
      reset();
    }
    if ("step" in d) {
      step = Number(d.step);
      show = true;
    }
    if ("offer" in d) own.selected = Number(d.offer);
    if (d.action === "toggle") show = !show;
    if (d.action === "reset") reset();
    if (d.action === "ask") ask();
    if (d.action === "end") own.end = true;
    present();
    const dest =
      d.action === "ask" || d.action === "end"
        ? $("stage")
        : focus && $("lab").querySelector(`button[${focus.name}="${focus.value}"]`);
    if (dest) {
      if (dest.id === "stage") dest.tabIndex = -1;
      dest.focus({ preventScroll: true });
    }
  });
  reset();
  present();
  budget();
  extras();
  additional();
}
setup();
