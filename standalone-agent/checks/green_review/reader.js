'use strict';
const $ = (id) => document.getElementById(id);
const data = JSON.parse($('dataset').textContent);
const names = {
  public: '已有验收',
  fixed: '固定扩展',
  discover: '自主实验',
  reading: '仅看建议',
  fixed_first: '先跑固定',
  if_suspect: '有疑问才继续',
  initial: '初稿',
};
const states = { hold: '暂缓交付', keep: '原样交付', model: '模型修改', revert: '局部撤回' };
const suites = { public: '题面', fixed: '固定', hidden: '隐藏', prior: '仓库', extra: '追加' };
const arms = ['public', 'fixed', 'discover', 'reading'];
const current = {
  view: 'compare',
  panel: 'paired',
  level: 'formal',
  wave: '',
  id: '',
  query: '',
  filter: '',
  detail: 'evidence',
  rate: 50,
};
const fmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const num = (n) => fmt.format(n);
const signed = (v) => (v > 0 ? '+' + num(v) : num(v));
const short = (text) => text?.slice(0, 12) || '—';
const ratio = (x, y) => (y ? num((100 * x) / y) + '%' : '—');
const count = (rs, predicate) => rs.filter(predicate).length;
const mean = (value, n) => (n ? num(value / n) : '—');
const time = (us) => (us < 1e6 ? num(us / 1000) + ' ms' : num(us / 1e6) + ' 秒');
const label = (k) => data.tasks[k].title;
const nfmt = (a, b) => (b ? num(a) + ' / ' + num(b) : '—');
function node(tag, cls, ...children) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  for (const x of children.flat(Infinity))
    if (x !== null && x !== undefined && x !== false) el.append(x);
  return el;
}
const box = (cls, ...args) => node('div', cls, ...args);
const span = (cls, ...args) => node('span', cls, ...args);
const tag = (s, cls = '') => span('tag ' + cls, s);
const p = (s, cls = 'small') => node('p', cls, s);
const h = (level, s) => node('h' + level, '', s);
const card = (...kids) => node('section', 'card', ...kids);
const code = (s) => node('pre', '', s);
const title = (s, sub) => box('', h(2, s), sub ? p(sub, 'caption') : null);
function button(text, fn, cls = 'jump') {
  const b = node('button', cls, text);
  b.addEventListener('click', fn);
  return b;
}
function fold(s, ...kids) {
  return node('details', '', node('summary', '', s), ...kids);
}
function pressed(b, v) {
  b.setAttribute('aria-pressed', String(v));
  return b;
}
function table(headers, rows, hot = -1) {
  const head = node(
    'tr',
    '',
    headers.map((s) => node('th', '', s)),
  );
  const body = rows.map((r, i) =>
    node(
      'tr',
      i === hot ? 'special' : '',
      r.map((s) => node('td', '', s)),
    ),
  );
  const out = box('tablewrap', node('table', '', node('thead', '', head), node('tbody', '', body)));
  out.tabIndex = 0;
  return out;
}
function rail(items) {
  return box(
    'rail',
    items.map(([name, value]) => box('', span('small', name), node('strong', '', value))),
  );
}
function deck(records, key = 'name') {
  const groups = new Map();
  for (const r of records) {
    if (!groups.has(r[key])) groups.set(r[key], []);
    groups.get(r[key]).push(r);
  }
  return [...groups.entries()];
}
function allRows() {
  return data.trials.filter(
    (r) => r.panel === current.panel && (!current.wave || current.wave === String(r.wave)),
  );
}
function active() {
  return allRows().filter((r) => !r.rejected && (current.level === 'formal' || r.strict));
}
function fail(r, a, level = current.level) {
  const tests = r.arms[a].fail;
  return [
    'public',
    'fixed',
    'hidden',
    ...(level !== 'formal' ? ['prior'] : []),
    ...(level === 'additional' ? ['extra'] : []),
  ].flatMap((n) => tests[n].map((k) => suites[n] + ' · ' + k));
}
function score(r, a, level = current.level) {
  const x = r.arms[a],
    good = !fail(r, 'public', level).length,
    held = x.action === 'hold';
  const ok = !held && !fail(r, a, level).length;
  return {
    n: 1,
    good: +good,
    bad: +!good,
    clean: +ok,
    held: +held,
    escape: +(!held && !ok),
    fixed: +(!good && ok),
    lost: +(good && !ok),
    alert: +x.alert,
    detected: +(!good && x.alert),
    false: +(good && x.alert),
    changed_good: +(good && ['model', 'revert'].includes(x.action)),
    requests: x.requests,
    total_tokens: x.total_tokens,
    unknown: x.unknown,
    elapsed_us: x.elapsed_us,
    checks: x.checks,
    cells: x.cells,
  };
}
function sum(rs, a, level = current.level) {
  const answer = {};
  for (const r of rs) {
    const x = score(r, a, level);
    for (const k of Object.keys(x)) answer[k] = (answer[k] || 0) + x[k];
  }
  return answer;
}
function totals(rs) {
  return Object.fromEntries(arms.map((a) => [a, sum(rs, a)]));
}
function validate() {
  if (new Set(data.trials.map((x) => x.key)).size !== data.trials.length) throw Error('存在重复编号');
  for (const [panel, levels] of Object.entries(data.summaries)) {
    for (const [level, summary] of Object.entries(levels)) {
      const rows = data.trials.filter(
        (r) => r.panel === panel && !r.rejected && (level === 'formal' || r.strict),
      );
      if (summary.n !== rows.length) throw Error('起点数不同');
      for (const a of arms) {
        const acc = sum(rows, a, level);
        for (const [k, v] of Object.entries(acc)) {
          if (summary.totals[a][k] !== v)
            throw Error('汇总与逐条复核不符 ' + [panel, level, a, k].join('/'));
        }
      }
    }
  }
}
const better = (r, a, b) => score(r, a).clean > score(r, b).clean;
const won = (r) => better(r, 'discover', 'fixed');
const lost = (r) => better(r, 'fixed', 'discover');
const alarm = (r) => score(r, 'discover').false;
const usable = (x) => ['clear', 'witness'].includes(x.status);
const noMeasure = (r) => !r.rounds.some((t) => t.results.some(usable));
function note(rows) {
  const n = allRows().length;
  const scope = {
    paired: '同题的带遗漏版本与正确对照成对比较。',
    fresh: '每题每轮只取首次生成的补丁，公开验收不通过则不入组。',
    historical: '第六阶段曾真实交付的补丁，问题类别事先已知。',
  };
  const screen = {
    formal: '题面全绿入组，交付需通过题面、固定及隐藏检查。',
    broader: '起点和交付都需额外通过所选仓库检查，配对题整对筛选。',
    additional: '沿用仓库入口，额外用三条行为反例复评每种初稿和交付物。',
  };
  return `${rows.length} / ${n} 份入组，共 ${deck(rows).length} 道题。${scope[current.panel]}${screen[current.level]}`;
}
function stack(rs, a, x) {
  const bar = box('track');
  bar.setAttribute('aria-label', `合格 ${x.clean}，漏放 ${x.escape}，暂缓 ${x.held}`);
  for (const [k, cls] of [
    ['clean', 'ok'],
    ['escape', 'miss'],
    ['held', 'pause'],
  ]) {
    if (!x[k]) continue;
    const n = x[k],
      part = node('i', cls, n / x.n >= 0.13 ? String(n) : '');
    part.style.width = (100 * n) / rs.length + '%';
    part.title = { clean: '合格', escape: '漏放', held: '暂缓' }[k] + ' ' + n + ' 份';
    bar.append(part);
  }
  return box('bar', span('label', names[a]), bar, node('strong', '', ratio(x.clean, x.n)));
}

function comparison(rs) {
  const s = totals(rs),
    d = s.discover,
    f = s.fixed;
  const extra = count(rs, won),
    reverse = count(rs, lost),
    delta = d.clean - f.clean;
  const legend = box(
    'row legend',
    [
      ['ok', '合格'],
      ['miss', '漏放'],
      ['pause', '暂缓'],
    ].map(([cls, k]) => span('', span('dot ' + cls), k)),
  );
  const left = box(
    '',
    box('pair', h(2, '最终交付'), legend),
    arms.slice(0, 3).map((a) => stack(rs, a, s[a])),
    p('每行从相同的 ' + rs.length + ' 份补丁出发。只有交付且通过共同评分的补丁才计入合格。', 'caption'),
  );
  const right = box(
    'signal',
    span('small', '自主实验相对固定扩展'),
    node('strong', delta < 0 ? 'negative' : '', signed(delta) + ' 份'),
    p(`自主组单独合格 ${extra} 份，固定组单独合格 ${reverse} 份。`),
    button('查看差异 →', () => inspectSubset(extra || reverse ? 'different' : ''), 'link'),
  );
  const first = card(box('hero', left, right));
  const stats = card(
    box(
      'pair',
      title('修复收益与代价', '“仅看建议”共享首次提案，屏蔽实验结果，是消融对照。'),
      button('查看误报', () => inspectSubset('false')),
    ),
    table(
      [
        '复核方式',
        '合格交付',
        '发现 / 有错',
        '修好',
        '误报 / 正确',
        '正确损失',
        '漏放',
        '暂缓',
        '请求 / 份',
        'token / 份',
      ],
      arms.map((a) => {
        const v = s[a];
        return [
          names[a],
          nfmt(v.clean, v.n),
          nfmt(v.detected, v.bad),
          v.fixed,
          nfmt(v.false, v.good),
          v.lost,
          v.escape,
          v.held,
          mean(v.requests, v.n),
          mean(v.total_tokens, v.n) + (v.unknown ? ' *' : ''),
        ];
      }),
      2,
    ),
    p(
      `自主组对 ${d.good} 份原本正确的补丁做了 ${d.changed_good} 次修改。${count(rs, noMeasure)} 份起点没有获得可采信的实验结果。` +
        (d.unknown ? ' * 该组存在未报告用量，所示为已知消耗。' : ''),
    ),
  );
  const rows = deck(rs).sort(
    (a, b) => Object.keys(data.tasks).indexOf(a[0]) - Object.keys(data.tasks).indexOf(b[0]),
  );
  const byTask = card(
    box(
      'pair',
      title('逐题检查', '选择题目查看初始改动、实验、局部撤回和最终评分。'),
      button('逐份复查 →', () => inspectSubset(''), 'push'),
    ),
    table(
      ['任务', '项目', '起点', '已有合格', '固定合格', '自主合格', '自主净增', '自主误报', '无有效实验'],
      rows.map(([k, list]) => {
        const v = totals(list),
          diff = v.discover.clean - v.fixed.clean;
        return [
          button(label(k), () => inspectSubset('', label(k)), 'link'),
          data.tasks[k].project,
          list.length,
          v.public.clean,
          v.fixed.clean,
          v.discover.clean,
          span(diff > 0 ? 'good' : diff < 0 ? 'warn' : '', signed(diff)),
          v.discover.false,
          count(list, noMeasure),
        ];
      }),
    ),
  );
  const cols = box('grid');
  const why = card(title('建议与实验证据', '模型先给初步判断，再执行实际提案。'));
  const decisions = { repair: '建议修改', keep: '建议保留', unavailable: '无有效建议' };
  why.append(
    table(
      ['首次建议', '起点', '复现反例', '最终修好', '误报'],
      Object.entries(decisions).map(([k, name]) => {
        const sub = rs.filter((r) => r.rounds[0].recommend === k);
        const x = sum(sub, 'discover');
        return [name, sub.length, x.alert || 0, x.fixed || 0, x.false || 0];
      }),
    ),
    p('看到风险不等于能复现，复现也不保证能修好。未获得读数不会自动触发修改。'),
  );
  const cost = card(
    title('实际投入', '每份入组补丁的均值，不含现场初稿和最终评分。'),
    table(
      ['复核方式', '墙钟耗时', '检查次数', '实验读数', '模型请求'],
      arms.map((a) => {
        const v = s[a];
        return [
          names[a],
          time(v.elapsed_us / v.n),
          mean(v.checks, v.n),
          mean(v.cells, v.n),
          mean(v.requests, v.n),
        ];
      }),
    ),
    p('每项实验先取四个读数。发现差异后重测，定位和验证修复也会产生读数。'),
  );
  cols.append(why, cost);
  const summary = data.summaries[current.panel][current.level];
  if (!current.wave && summary.n) {
    const q = summary.comparison.fixed;
    const six = summary.totals;
    const across = card(
      title(
        '按整道题比较',
        '每题的正反例和重复轮次共同翻转。参考值依赖题内可交换假设，不能解释成面向所有工程任务的胜率。',
      ),
      rail([
        ['净增的题', q.tasks.positive],
        ['净减的题', q.tasks.negative],
        ['持平的题', q.tasks.tie],
        ['双侧参考值', q.two_sided.toFixed(4)],
      ]),
      fold(
        '查看逐轮与离线组合',
        table(
          ['轮次', '已有合格', '固定合格', '自主合格', '仅看建议合格'],
          Object.entries(summary.waves).map(([w, v]) => [w, ...arms.map((a) => v[a].clean)]),
        ),
        h(3, '用既有路径重算的两种组合'),
        table(
          ['方式', '合格', '误报', '暂缓', '模型请求', '已知 token'],
          ['fixed_first', 'if_suspect'].map((a) => {
            const v = six[a];
            return [names[a], v.clean, v.false, v.held, v.requests, num(v.total_tokens)];
          }),
        ),
        p(
          '先跑固定检查。若失败，沿用固定组。若通过，再取自主组。修改后固定变红则暂缓。另一种组合仍要支付首问，仅当模型建议修改时才继续实验。二者均没有追加模型采样。',
        ),
      ),
    );
    return [first, stats, cols, byTask, across];
  }
  return [first, stats, cols, byTask];
}

const labels = { keep: '建议保留', repair: '建议修复', unavailable: '未获可用建议' };
const statusText = {
  clear: '未见异常',
  witness: '重复复现',
  invalid: '无效读数',
  duplicate: '重复实验',
  control_failed: '对照不成立',
  unstable: '结果不稳定',
  shape: '格式不符',
  no_anchor: '没有原文依据',
  introspection: '使用受限操作',
  no_contrast: '缺少对照',
  no_scoped_call: '调用范围不符',
};
const purpose = { design: '设计实验', refine: '补充设计', repair: '修复', generate: '生成初稿' };
const jsonText = (o) => JSON.stringify(o, null, 2);
function highlight(text) {
  if (!text) return p('没有文件变化。');
  return node(
    'pre',
    'diff',
    text
      .split('\n')
      .map((line) =>
        span(
          /^(@@|\+\+\+|---)/.test(line)
            ? 'line'
            : line.startsWith('+')
              ? 'plus'
              : line.startsWith('-')
                ? 'minus'
                : '',
          line || ' ',
        ),
      ),
  );
}
function disposition(v) {
  return v.held ? tag('暂缓') : v.clean ? tag(v.fixed ? '修好' : '合格', 'good') : tag('漏放', 'warn');
}
function observations(receipt) {
  const cells = receipt?.observations;
  if (!cells) return p('未获得四格读数。');
  const display = (n) =>
    span(
      'unit' + (n === 3 && receipt.status === 'witness' ? ' stress' : ''),
      'error' in cells[n] ? '无法观测 · ' + cells[n].error : jsonText(cells[n].value),
    );
  return box(
    'cellgrid',
    span('', '输入'),
    span('', '旧版'),
    span('', '补丁版'),
    span('', '普通'),
    display(0),
    display(1),
    span('', '压力'),
    display(2),
    display(3),
  );
}
function probe(t, i, other, n) {
  const x = t.results[i],
    exp = t.experiments[i],
    status = x.status;
  const tone = status === 'witness' ? 'warn' : status === 'clear' ? 'good' : '';
  const part = box(
    'probe',
    box(
      'row',
      span('mono', String(n).padStart(2, '0')),
      tag(statusText[status] || status, tone),
      span(
        'small',
        exp?.kind === 'legacy' ? '旧行为兼容' : exp?.kind === 'contract' ? '明确的新承诺' : '未识别类型',
      ),
    ),
  );
  part.append(p(exp?.duty || '未提供责任说明', 'prose'), observations(x));
  if (other)
    part.append(
      p(
        '相同实验在另一份配对补丁上' +
          (other.status === 'clear'
            ? '通过'
            : other.status === 'witness'
              ? '也会报警'
              : '无法形成对照') +
          '。',
      ),
    );
  if (x.repeated) part.append(fold('查看重复测量', observations({ ...x, observations: x.repeated })));
  if (other?.observations) part.append(fold('查看同伴补丁的读数', observations(other)));
  part.append(
    fold(
      '引用依据与实验代码',
      p(exp?.anchor || '无可读依据', 'prose'),
      code(exp?.body || jsonText(exp)),
    ),
  );
  return part;
}
function evidence(r) {
  const res = box('');
  let n = 0;
  for (const [i, t] of r.rounds.entries()) {
    const call = r.calls.find((c) => c.purpose === (i ? 'refine' : 'design'));
    res.append(
      box(
        'row',
        h(3, i ? '补充提案' : '初次提案'),
        tag(labels[t.recommend]),
        span('small', call.status === 'ok' ? time(call.us) : '请求状态 · ' + call.status),
      ),
    );
    if (t.assessment) res.append(p(t.assessment, 'prose'));
    if (!t.results.length)
      res.append(
        p(
          call.status === 'ok' ? '没有留存的实验。' : '未取得有效实验提案，不能据此认定没有遗漏。',
          'prose',
        ),
      );
    for (let j = 0; j < t.results.length; j++) res.append(probe(t, j, r.opposite[i]?.[j], ++n));
  }
  res.append(
    p(
      '兼容性实验要求普通输入一致、压力输入不同。新承诺要求补丁版普通输入通过而压力输入失败。二者都需要四格读数及整组复现。',
    ),
  );
  return res;
}
function versions(r) {
  const task = data.tasks[r.name];
  const list = box(
    '',
    h(3, '初始补丁'),
    p('下图以任务开始前的模块为基线。所有机制接收同一份改动。'),
    highlight(data.patches[r.diff]),
  );
  for (const a of arms.slice(1)) {
    const x = r.arms[a],
      trace = x.trace;
    list.append(
      box('row spaced', h(3, names[a]), tag(states[x.action]), span('mono', short(x.revision))),
    );
    if (trace)
      list.append(
        p(
          `共 ${trace.hunks.length} 段改动，进行 ${trace.steps?.length || 0} 次中间测量。` +
            (Number.isInteger(trace.priority)
              ? '优先尝试撤回第 ' + (trace.priority + 1) + ' 段。'
              : '没有指定优先片段。'),
        ),
      );
    if (x.diff) list.append(p('相对初始补丁的最终改动'), highlight(data.patches[x.diff]));
    else list.append(p(x.action === 'hold' ? '最终保留原副本，未交付。' : '保留原补丁。'));
    if (x.attempts.length)
      list.append(fold('查看 ' + x.attempts.length + ' 次修复记录', code(jsonText(x.attempts))));
    if (trace) list.append(fold('查看局部定位证据', code(jsonText(trace))));
  }
  for (const [file, src] of Object.entries(task.base))
    list.append(fold('任务原版 · ' + file, code(src)));
  return list;
}
function checks(r) {
  const task = data.tasks[r.name];
  const out = box(
    '',
    h(3, '每种机制结束时的失败项'),
    p('暂缓时列出保留副本的失败项。仓库和追加断言单独列出，不追溯改变正式判决。'),
  );
  for (const a of arms) {
    const failures = Object.entries(r.arms[a].fail).flatMap(([s, ids]) =>
      ids.map((i) => suites[s] + ' · ' + i),
    );
    out.append(
      box(
        'row spaced',
        node('b', '', names[a]),
        failures.length ? failures.map((f) => tag(f, 'warn')) : tag('均通过', 'good'),
      ),
    );
  }
  out.append(h(3, '行为检查原文'));
  for (const k of ['public', 'fixed', 'hidden', 'extra']) {
    for (const [id, body] of Object.entries(task[k])) {
      out.append(fold(suites[k] + ' · ' + id, code(body)));
    }
  }
  if (task.context) out.append(fold('题面提供的调用者片段', code(task.context)));
  return out;
}
function billing(rs) {
  return table(
    ['用途', '机制', '回执', '已知 token', '等待时间'],
    rs.map((x) => [
      purpose[x.purpose],
      names[x.arm],
      x.status,
      x.tokens == null ? '未报' : num(x.tokens),
      time(x.us),
    ]),
  );
}
function detail(r) {
  const task = data.tasks[r.name];
  const top = card(
    box(
      'pair',
      title(label(r.name), r.project + ' · 第 ' + r.wave + ' 轮 · ' + r.key),
      tag(
        r.rejected ? '未入组' : score(r, 'public').good ? '初稿合格' : '初稿有遗漏',
        r.rejected ? '' : score(r, 'public').good ? 'good' : 'warn',
      ),
    ),
    p(task.request, 'prose'),
    p('初稿版本 ' + short(r.initial) + (r.rejected ? '' : '  /  共同输入 ' + short(r.binding)), 'mono'),
  );
  if (r.rejected) {
    return [
      top,
      card(
        title('初始验收未通过', r.rejected),
        code(jsonText(r.screening)),
        billing(r.calls),
        highlight(data.patches[r.diff]),
      ),
    ];
  }
  const tab = box('tabs'),
    body = box('');
  const selected = card(tab, body);
  selected.classList.add('trial-tabs');
  top.append(
    table(
      ['方式', '报警', '处置', '结果', '请求', '已知 token', '墙钟时间'],
      arms.map((a) => {
        const x = r.arms[a],
          v = score(r, a);
        return [
          names[a],
          x.alert ? (v.false ? '误报' : '是') : '否',
          states[x.action],
          disposition(v),
          x.requests,
          num(x.total_tokens) + (x.unknown ? ' *' : ''),
          time(x.elapsed_us),
        ];
      }),
      2,
    ),
  );
  top.classList.add('trial-main');
  top.append(p('每次模型请求的用量与等待时间见“请求记录”。', 'small only-mobile'));
  const views = {
    evidence: ['实验读数', evidence],
    source: ['补丁与修复', versions],
    score: ['验收明细', checks],
    usage: [
      '请求记录',
      (x) =>
        box(
          '',
          p('仅看建议与自主实验共用首次提案。此处按物理请求各列一次。', 'spaced'),
          billing(x.calls),
        ),
    ],
  };
  function change() {
    for (const b of tab.children) pressed(b, b.dataset.detail === current.detail);
    body.replaceChildren(views[current.detail][1](r));
  }
  for (const [key, [name]] of Object.entries(views)) {
    const b = button(
      name,
      () => {
        current.detail = key;
        change();
      },
      '',
    );
    b.dataset.detail = key;
    tab.append(b);
  }
  change();
  return [top, selected];
}
function inspection(rs) {
  const search = node('input');
  search.type = 'search';
  search.setAttribute('aria-label', '检索起点');
  search.placeholder = '任务、项目或编号';
  search.value = current.query;
  const selector = node('select');
  selector.setAttribute('aria-label', '筛选结果');
  const filters = {
    '': ['全部入组', () => true],
    different: ['交付有差异', (r) => won(r) || lost(r)],
    plus: ['自主多交付', won],
    minus: ['固定多交付', lost],
    false: ['自主误报', alarm],
    found: ['复现反例', (r) => r.arms.discover.alert],
    escape: ['自主漏放', (r) => score(r, 'discover').escape],
    held: ['自主暂缓', (r) => score(r, 'discover').held],
    empty: ['无有效实验', noMeasure],
  };
  if (current.panel === 'fresh') filters.excluded = ['初稿未入组', (r) => r.rejected];
  for (const [value, [name, test]] of Object.entries(filters)) {
    const opt = node('option', '', name + ' · ' + count(value === 'excluded' ? allRows() : rs, test));
    opt.value = value;
    selector.append(opt);
  }
  if (!filters[current.filter]) current.filter = '';
  selector.value = current.filter;
  const stack = box('stack'),
    notice = box('small'),
    display = box('detail');
  const sidebar = box('card sidebar', search, selector, notice, stack);
  function show(r, go) {
    current.id = r.key;
    for (const b of stack.children) pressed(b, b.dataset.id === r.key);
    display.replaceChildren(...detail(r));
    $('announcer').textContent = '当前查看 ' + r.key + ' ' + label(r.name);
    if (go) {
      recordHash(r.key);
      display.scrollIntoView({ block: 'start' });
    }
  }
  function list() {
    current.query = search.value;
    current.filter = selector.value;
    const query = current.query.toLowerCase().trim();
    const allowed = current.filter === 'excluded' ? allRows() : rs;
    const filtered = allowed
      .filter(filters[current.filter][1])
      .filter((r) =>
        [r.key, r.name, label(r.name), r.project, r.initial].join(' ').toLowerCase().includes(query),
      );
    notice.textContent = '共 ' + filtered.length + ' 份 · 编号按采样顺序';
    stack.replaceChildren();
    for (const r of filtered) {
      const b = button(
        [
          span('', label(r.name), r.rejected ? tag('未入组') : disposition(score(r, 'discover'))),
          node('small', '', r.key + ' · ' + r.project + ' · 第 ' + r.wave + ' 轮'),
        ],
        () => show(r, true),
        '',
      );
      b.dataset.id = r.key;
      stack.append(b);
    }
    if (!filtered.length) {
      current.id = '';
      display.replaceChildren(
        card(
          p('没有符合筛选条件的记录。', 'empty'),
          button('清空筛选', () => inspectSubset('')),
        ),
      );
    } else {
      const picked =
        filtered.find((r) => r.key === current.id) ||
        filtered.find((r) => !r.rejected && r.arms.discover.alert) ||
        filtered[0];
      show(picked, false);
      const el = stack.querySelector('[aria-pressed=true]');
      stack.scrollTop = Math.max(0, el.offsetTop - stack.offsetTop - 14);
      stack.scrollLeft = Math.max(0, el.offsetLeft - stack.offsetLeft - 8);
    }
  }
  search.addEventListener('input', list);
  selector.addEventListener('change', list);
  list();
  return box('work', sidebar, display);
}

function scenarios(rs) {
  const good = rs.filter((r) => score(r, 'public').good);
  const bad = rs.filter((r) => score(r, 'public').bad);
  if (!good.length || !bad.length)
    return card(title('需要两类起点', '当前样本缺少原本正确或有遗漏的补丁，无法推算不同缺陷率。'));
  const known = totals(good),
    flawed = totals(bad);
  const info = box('');
  const slider = node('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '1000';
  slider.step = '1';
  slider.value = current.rate;
  slider.setAttribute('aria-label', '每千份的原始缺陷数');
  const which = span('big good');
  const opts = box('tabs');
  function set(n) {
    current.rate = n;
    which.textContent = num(n / 10) + '%';
    slider.value = String(n);
    slider.setAttribute('aria-valuetext', n + ' / 1000');
    for (const b of opts.children) pressed(b, Number(b.value) === n);
    function weight(a, k) {
      return (n * flawed[a][k]) / bad.length + ((1000 - n) * known[a][k]) / good.length;
    }
    const net = weight('discover', 'clean') - weight('fixed', 'clean');
    const saved = weight('discover', 'total_tokens') - weight('fixed', 'total_tokens');
    const unreported = weight('discover', 'unknown') + weight('fixed', 'unknown');
    const per = net > 1e-8 && !unreported ? num(Math.round(saved / net)) : '—';
    const pp = weight('discover', 'alert');
    info.replaceChildren(
      rail([
        ['净增合格 / 千份', signed(net)],
        ['自主误报 / 千份', num(weight('discover', 'false'))],
        ['自主报警命中率', pp ? ratio(weight('discover', 'detected'), pp) : '—'],
        ['每多交付一份的增量 token', per],
      ]),
      table(
        ['按千份折算', '合格交付', '漏放', '暂缓', '误报', '请求', '已知 token'],
        arms.map((a) => [
          names[a],
          ...['clean', 'escape', 'held', 'false', 'requests', 'total_tokens'].map((k) =>
            num(weight(a, k)),
          ),
        ]),
        2,
      ),
      p(
        '净增合格和新增 token 均相对固定扩展计算。净增不为正或有未报用量时不计算单位增量成本。四舍五入后可能有尾差。',
      ),
    );
  }
  for (const n of [1, 10, 50, 100, 250, 500]) {
    const b = button(num(n / 10) + '%', () => set(n), '');
    b.value = n;
    opts.append(b);
  }
  slider.addEventListener('input', () => set(Number(slider.value)));
  set(current.rate);
  return [
    card(
      box('pair', title('如果实际缺陷更少', '拖动滑块，改变每千份全绿补丁中仍有遗漏的比例。'), which),
      slider,
      opts,
      info,
    ),
    card(
      title('如何理解这些数字'),
      p(
        `保留当前样本中 ${bad.length} 份有错补丁和 ${good.length} 份正确补丁各自的平均结果，只改变两类的权重。实际工作中的任务分布、严重性、代码规模和模型延迟都可能不同。`,
        'prose',
      ),
      p(
        '误报指对原本合格的补丁报警。有的误报最终仍能合格交付，但额外审查也会花费时间。样本没有观察到的误报并不代表现实风险为零。人工设计、额外评分和初稿生成没有计入复核开销。',
        'prose',
      ),
    ),
  ];
}
function future() {
  const body = box('');
  const subset = node('select');
  subset.setAttribute('aria-label', '复用入口');
  for (const [k, label] of [
    ['all', '全部未见错误'],
    ['strict', '通过仓库检查'],
    ['left', '仓库和固定均通过'],
  ]) {
    const option = node('option', '', label);
    option.value = k;
    subset.append(option);
  }
  function update() {
    const list = data.future.filter(
      (r) =>
        subset.value === 'all' || (!r.prior.length && (subset.value === 'strict' || !r.fixed.length)),
    );
    const hits = (x) => count(x.waves, (w) => w.hits.length > 0);
    const rows = list.map((x) => {
      const task = data.tasks[x.name];
      const example = fold(
        x.issue,
        h(3, '新增改动'),
        highlight('- ' + x.before + '\n+ ' + x.after),
        h(3, '对应的行为断言'),
        code(task.extra[x.issue]),
        p('数字为相应轮次，选择后可以查看来源补丁与实际设计的实验。'),
        box(
          'row',
          x.waves.map((v) => button('第 ' + v.wave + ' 轮 · ' + v.key, () => inspectKey(v.key))),
        ),
      );
      return [
        label(x.name),
        example,
        x.prior.length ? '能检出' : '通过',
        x.fixed.length ? '能检出' : '通过',
        x.hidden.length ? '能检出' : '通过',
        tag(hits(x) + ' / 3', hits(x) ? 'good' : ''),
      ];
    });
    const n = list.length;
    body.replaceChildren(
      rail([
        ['错误种类', n],
        ['固定检出', count(list, (x) => x.fixed.length)],
        ['实验至少一轮检出', count(list, hits)],
        ['三轮都能检出', count(list, (x) => hits(x) === 3)],
      ]),
      p(
        `三轮共命中 ${list.reduce((a, x) => a + hits(x), 0)} / ${3 * n} 次。实验至少一次检出而固定未检出的共有 ${count(list, (x) => !x.fixed.length && hits(x))} 种。`,
        'prose',
      ),
      table(['任务', '变更及反例', '仓库', '固定', '隐藏', '实验检出轮次'], rows),
      p(
        '每次只引入一处错误，并要求对应的行为检查明确失败。所有补丁通过题面验收。这里没有正确补丁，无法估算误报，也没有尝试修复。',
      ),
    );
    for (const el of body.querySelectorAll('details')) {
      el.style.whiteSpace = 'normal';
      el.style.textAlign = 'left';
      el.style.maxWidth = '420px';
      el.style.minWidth = '145px';
      el.style.border = '0';
      el.style.padding = '0';
    }
  }
  subset.addEventListener('change', update);
  update();
  return card(
    box(
      'pair',
      title(
        '原先通过的实验还能抓到什么？',
        '从三轮正确补丁各取当时通过的实验，移到同题未见过的错误版本上重新执行。不再请求模型。',
      ),
      subset,
    ),
    body,
  );
}
function methods() {
  const book = data.account,
    all = book.total,
    g = data.gate;
  const s = data.summaries.paired.formal;
  const d = s.totals.discover;
  const rules = {
    wave_gain: '三轮相对固定组净增均为正',
    multi_project: '至少两个项目净增为正',
    by_task: '整题双侧参考值不超过 0.05',
    no_loss: '没有损失初始合格补丁',
    false_alarms: '误报不超过 2 / 48',
    requests: '平均请求不超过 2 次',
    known_tokens: '平均已知 token 不超过 7,000',
    reported: '自主组用量全部已报',
  };
  const codeNames = { initial: '初稿', fixed: '固定', reading: '仅看建议', discover: '自主' };
  const name = (k) => {
    const [a, b] = k.split('.');
    return codeNames[a] + ' · ' + purpose[b];
  };
  const ruleBox = card(
    title('预先登记的判断线', '只使用新题配对的 96 份起点，其他面板和消融单列。'),
    ...Object.entries(rules).map(([k, text]) =>
      box('rule', text, g.rules[k] ? tag('达到', 'good') : tag('未达到', 'warn')),
    ),
  );
  const overview = card(
    title('排程和结论边界'),
    rail([
      [
        '入组 / 尝试',
        nfmt(data.trials.length - book.screening.draws + book.screening.green, data.trials.length),
      ],
      ['主比较误报', nfmt(d.false, d.good)],
      ['每份请求', mean(d.requests, d.n)],
      ['整题检验', s.comparison.fixed.two_sided.toFixed(4)],
    ]),
    p(
      `16 个新题，每题一份构造遗漏和一份正确对照，重复三轮。3 个历史题使用此前实际交付的版本。另有 ${book.screening.draws} 份现场初稿，${book.screening.green} 份通过题面验收，涉及 ${book.screening.different} 个不同初始版本。`,
      'prose',
    ),
    p(
      '固定检查提前知道自己的四个测试，自主实验由模型按任务说明、调用者和补丁提出，Agent 验证并采纳。修复前先尝试撤回一段改动，必要时才请求模型。暂缓交付不计成功。',
      'prose',
    ),
    p(
      '版本和检查均限选定模块。沿用桌面保存的 qwen4-max 配置。作者知道题目和对照，构造错误的比例与日常工程不同，结果不能外推至整个项目。',
    ),
  );
  const money = card(
    title('物理请求总账', '按唯一请求计费。仅看建议和自主实验共享同一个首次提案。'),
    rail([
      ['正式请求', num(all.requests)],
      ['已知 token', num(all.total_tokens)],
      ['用量未报', all.unknown],
      ['请求累计耗时', num(all.us / 6e7) + ' 分钟'],
    ]),
    table(
      ['环节', '调用', '未报', '输入 token', '输出 token', '合计 token', '回执类型'],
      Object.entries(book.by_purpose).map(([k, v]) => [
        name(k),
        v.requests,
        v.unknown,
        num(v.input_tokens),
        num(v.output_tokens),
        num(v.total_tokens),
        Object.entries(v.status)
          .map(([a, b]) => a + ' × ' + b)
          .join(' / '),
      ]),
    ),
    p('超长、失败及未入组的现场初稿均保留成本。这里只记录正式采集，不含接线校准。未报用量不补零。'),
  );
  const draws = data.trials.filter((r) => r.panel === 'fresh');
  const sampling = card(
    title('现场初稿逐次记录', '包括未进入复核的请求。选择编号查看详情。'),
    table(
      ['编号', '任务', '轮次', '初稿版本', '入组', '已知 token'],
      draws.map((r) => [
        button(r.key, () => inspectKey(r.key), 'link'),
        label(r.name),
        r.wave,
        short(r.initial),
        r.rejected || '通过',
        r.calls[0].tokens == null ? '未报' : num(r.calls[0].tokens),
      ]),
    ),
  );
  const effort = card(
    title('定位步骤的额外执行', '下表只看新题配对中的实际报警。保持探针、守卫和四次尝试上限相同。'),
    table(
      ['组别', '定位改变顺序', '定位测量', '定位后尝试', '按大小尝试', '定位后合格', '按大小合格'],
      ['fixed', 'discover'].map((a) => {
        const x = data.local.paired[a].counts;
        return [
          names[a],
          nfmt(x.order || 0, x.n || 0),
          ...['diagnosis', 'deployed_tries', 'simple_tries', 'deployed_pass', 'simple_pass'].map(
            (k) => x[k] || 0,
          ),
        ];
      }),
    ),
    p(
      '定位测量在固定组以普通检查计，自主组按单格读数计。合格只计局部撤回后通过完整评分的版本。未外推另一条路径上的模型修复结果。',
    ),
  );
  return [
    box('grid', ruleBox, overview),
    money,
    effort,
    sampling,
    interpretation(),
    card(fold('许可与第三方来源', code(data.notices)), p('回执文件 SHA-256'), ' ', code(data.receipt)),
  ];
}

function interpretation() {
  const pick = node('select');
  pick.setAttribute('aria-label', '判据压力测试中的任务');
  for (const k of Object.keys(data.intent)) {
    const option = node('option', '', label(k));
    option.value = k;
    pick.append(option);
  }
  pick.value = 'number';
  const example = box('');
  let kind = 'contract';
  function draw() {
    const k = pick.value,
      item = data.intent[k],
      sample = item.readings[kind];
    const tabs = box(
      'tabs',
      Object.entries({ contract: '按新承诺判定', legacy: '误作旧行为不变' }).map(([v, name]) =>
        pressed(
          button(
            name,
            () => {
              kind = v;
              draw();
            },
            '',
          ),
          kind === v,
        ),
      ),
    );
    const valid = sample.status === 'clear';
    example.replaceChildren(
      p(data.tasks[k].request, 'prose'),
      box('row', tabs, tag(valid ? '符合预期' : '重复成立的误报', valid ? 'good' : 'warn')),
      observations(sample),
      p(
        valid
          ? '新版满足两个输入下的要求。旧版尚未实现这个功能，压力输入下返回 false 是预期内的。'
          : '如果要求压力输入下也和旧版一致，按要求完成的新功能反而会触发报警。重复执行不能解决判据选错的问题。',
      ),
      fold('查看同一段实验代码', code(item.body)),
    );
  }
  pick.addEventListener('change', draw);
  draw();
  return card(
    box(
      'pair',
      title(
        '同一组读数，为什么能得出相反结论？',
        '研究者刻意换错判据，在 16 个已知正确实现上施压。此项不计入正式误报率。',
      ),
      pick,
    ),
    example,
  );
}
function recordHash(k) {
  try {
    window.history.replaceState(null, '', '#' + k);
  } catch {
    /* Local previews may disable history. */
  }
}
function inspectKey(id) {
  const t = data.trials.find((r) => r.key === id);
  if (!t) return;
  Object.assign(current, {
    id,
    view: 'inspect',
    panel: t.panel,
    wave: '',
    level: 'formal',
    query: '',
    filter: t.rejected ? 'excluded' : '',
    detail: 'evidence',
  });
  paint(true);
}
function inspectSubset(filter = '', query = '') {
  Object.assign(current, { view: 'inspect', filter, query, id: '', detail: 'evidence' });
  paint(true);
}
function resetFilters() {
  Object.assign(current, { query: '', filter: '', id: '' });
  paint(false);
}
function paint(scroll) {
  const global = ['transfer', 'method'].includes(current.view);
  const fresh = current.panel === 'fresh',
    historical = current.panel === 'historical';
  if (fresh && current.wave === '3') current.wave = '';
  if (historical && current.level === 'additional') current.level = 'broader';
  document.querySelectorAll('[data-view]').forEach((b) => {
    if (b.dataset.view === current.view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  document
    .querySelectorAll('[data-panel]')
    .forEach((b) => pressed(b, b.dataset.panel === current.panel));
  $('level').options[2].disabled = historical;
  $('wave').options[3].disabled = fresh;
  $('wave').value = current.wave;
  $('level').value = current.level;
  $('filters').hidden = global;
  $('description').hidden = global;
  const rs = active();
  const description = note(rs);
  $('description').textContent = description;
  $('announcer').textContent = description;
  let output;
  if (!global && current.view !== 'inspect' && !rs.length)
    output = card(title('没有入组的起点', '可以更换评分范围或轮次。'));
  else
    output = {
      compare: comparison,
      inspect: inspection,
      cost: scenarios,
      method: methods,
      transfer: future,
    }[current.view](rs);
  $('body').replaceChildren(...[output].flat());
  recordHash(current.view === 'inspect' && current.id ? current.id : current.view);
  if (scroll) document.querySelector('nav').scrollIntoView({ block: 'start' });
}

function init() {
  validate();
  const pending = data.receipt === 'preview';
  $('stamp').textContent = pending
    ? '模拟数据 · 非正式结果'
    : data.trials.length + ' 组  /  ' + num(data.account.total.requests) + ' 次调用';
  $('receipt').textContent = 'SHA-256  ·  ' + short(data.receipt);
  $('sealed').append(
    node('b', '', pending ? '离线排版测试' : '来源与评分可重放'),
    span('', '4 个项目 · 16 个新题 · 3 个历史题'),
  );
  document.querySelectorAll('[data-view]').forEach((b) =>
    b.addEventListener('click', () => {
      current.view = b.dataset.view;
      paint(false);
    }),
  );
  document.querySelectorAll('[data-panel]').forEach((b) =>
    b.addEventListener('click', () => {
      current.panel = b.dataset.panel;
      resetFilters();
    }),
  );
  for (const id of ['level', 'wave'])
    $(id).addEventListener('change', () => {
      current[id] = $(id).value;
      resetFilters();
    });
  function route() {
    const hash = location.hash.slice(1);
    if (data.trials.some((r) => r.key === hash)) {
      inspectKey(hash);
      return;
    }
    if (['compare', 'inspect', 'method', 'cost', 'transfer'].includes(hash)) current.view = hash;
    paint(false);
  }
  window.addEventListener('hashchange', route);
  route();
}

try {
  init();
} catch (e) {
  $('body').replaceChildren(card(title('无法核对这份记录', e.message)));
  throw e;
}
