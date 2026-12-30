'use strict';
const $ = (id) => document.getElementById(id);
const info = JSON.parse($('dataset').textContent);
const data = info.blocks;
const rows = info.report.panels;
const names = {
  public: '已有验收',
  fixed: '固定扩展',
  discover: '自主实验',
  reading: '仅看建议',
  short: '一次审查',
  initial: '初稿',
  fixed_discover: '固定后自主',
  fixed_short: '固定后单次',
  selective: '单次建议触发自主',
};
const methods = ['public', 'fixed', 'discover', 'reading', 'short'];
const conditions = { fault: '修复前', control: '修复后', sample: '现场生成' };
const panels = { historical: '上游配对', fresh: '现场初稿' };
const scoreNames = { full: '全部条件', upstream: '原验收与上游回归', behavior: '去掉上游新增断言' };
const outcomes = { keep: '保留初稿', model: '模型修改', revert: '局部撤回', hold: '暂缓交付' };
const results = {
  clear: '未见反例',
  witness: '复现差异',
  invalid: '无效读数',
  control_failed: '对照失败',
  unstable: '复测不稳',
  no_contrast: '缺少对照',
  no_anchor: '无对应原文',
  no_scoped_call: '未调用目标',
  introspection: '越出实验范围',
  duplicate: '实验重复',
};
const gatePanels = {
  'g:paired': '主实验 · 新题配对',
  'g:fresh': '主实验 · 现场',
  'g:historical': '主实验 · 第六阶段留存',
  'h:historical': '复验 · 上游配对',
  'h:fresh': '复验 · 现场',
};
const gateLabels = { witness: '复现差异', unresolved: '复验未通过', allow: '放行', untested: '无有效实验' };
const state = {
  view: 'score',
  panel: 'historical',
  lens: 'full',
  id: data[0].key,
  detail: 'experiment',
  gate: 'g:paired',
  origin: 'any',
  search: 'truncated',
  kind: 'all',
};
const fmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const number = (n) => fmt.format(n),
  signed = (n) => (n > 0 ? '+' + n : String(n));
const short = (id) => id?.slice(0, 10) || '—';
const json = (x) => JSON.stringify(x, null, 2);
function el(tag, cls, ...parts) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const p of parts.flat(Infinity)) if (p !== null && p !== undefined && p !== false) e.append(p);
  return e;
}
const div = (s, ...xs) => el('div', s, ...xs),
  span = (s, ...xs) => el('span', s, ...xs),
  card = (...xs) => el('section', 'card', ...xs);
const h = (t, n = 2) => el('h' + n, '', t),
  para = (t, cls = 'small') => el('p', cls, t),
  badge = (text, cls = '') => span('tag ' + cls, text);
const code = (s) => el('pre', '', s),
  fold = (s, ...content) => el('details', '', el('summary', '', s), ...content);
function button(text, cb, cls = 'jump', pressed = null) {
  const b = el('button', cls, text);
  if (pressed !== null) b.setAttribute('aria-pressed', String(pressed));
  b.addEventListener('click', cb);
  return b;
}
function choose(name, options, value, change) {
  const select = el('select', '');
  select.setAttribute('aria-label', name);
  for (const [k, label] of Object.entries(options)) {
    const opt = el('option', '', label);
    opt.value = k;
    select.add(opt);
  }
  select.value = value;
  select.addEventListener('change', () => change(select.value));
  return el('label', '', name, select);
}
function tabs(options, value, change, id = null) {
  const group = div(
    id ? '' : 'tabs',
    Object.entries(options).map(([k, label]) => button(label, () => change(k), '', k === value)),
  );
  if (id) group.id = id;
  return group;
}
function table(headers, items, hot = -1, cls = '') {
  const element = div(
    'tablewrap ' + cls,
    el(
      'table',
      '',
      el(
        'thead',
        '',
        el(
          'tr',
          '',
          headers.map((t) => el('th', '', t)),
        ),
      ),
      el(
        'tbody',
        '',
        items.map((row, i) =>
          el(
            'tr',
            i === hot ? 'special' : '',
            row.map((t) => el('td', '', t)),
          ),
        ),
      ),
    ),
  );
  element.tabIndex = 0;
  return element;
}
function stats(parts) {
  return div(
    'rail',
    parts.map(([k, v]) => div('', span('small', k), el('strong', '', v))),
  );
}
function diff(s) {
  if (!s) return para('与起点相同');
  return el(
    'pre',
    'diff',
    s
      .split('\n')
      .map((l) =>
        span(
          l.startsWith('@@')
            ? 'line'
            : l.startsWith('+++') || l.startsWith('---')
              ? ''
              : l.startsWith('+')
                ? 'plus'
                : l.startsWith('-')
                  ? 'minus'
                  : '',
          l || ' ',
        ),
      ),
  );
}
function go(view, id = null, reset = true) {
  if (id) {
    state.id = id;
    state.detail = 'experiment';
    const selected = data.find((r) => r.key === id);
    if (selected) state.panel = selected.panel;
  }
  state.view = view;
  const anchor = view === 'case' ? state.id : view;
  if (location.hash !== '#' + anchor) history.replaceState(null, '', '#' + anchor);
  render();
  if (reset) window.scrollTo(0, 0);
}
function related(k) {
  if (k.startsWith('h')) return button(k, () => go('case', k), 'link');
  const a = el('a', '', k + ' ↗');
  a.href = 'RESPONSIBILITY.html#' + k;
  return a;
}
function mark(s) {
  return s.held ? badge('暂缓') : s.clean ? badge('合格', 'good') : badge('漏放', 'warn');
}
function ordered(panel) {
  return data
    .filter((r) => r.panel === panel)
    .sort((a, b) => a.name.localeCompare(b.name) || b.start.localeCompare(a.start));
}
const current = () => rows[state.panel];
function coverage(v) {
  return v.unknown ? number(v.total_tokens) + ' + 未报' : number(v.total_tokens);
}
function scale(v) {
  return v.n ? number(v.total_tokens / v.n) + (v.unknown ? ' + 未报' : '') : '—';
}
function filters(...xs) {
  $('filters').replaceChildren(...xs);
}
function sampleTabs() {
  return tabs(
    panels,
    state.panel,
    (x) => {
      state.panel = x;
      render();
    },
    'groups',
  );
}
function chart(t) {
  const blocks = [
    ['clean', 'ok'],
    ['escape', 'miss'],
    ['held', 'pause'],
  ];
  return methods.map((a) => {
    const v = t[a];
    return div(
      'bar',
      span('label', names[a]),
      div(
        'track',
        blocks
          .filter(([x]) => v[x])
          .map(([x, cls]) => {
            const b = el('i', cls, String(v[x]));
            b.style.width = (100 * v[x]) / v.n + '%';
            b.title = { clean: '合格', escape: '漏放', held: '暂缓' }[x] + ' ' + v[x];
            return b;
          }),
      ),
      el('strong', '', v.clean + ' / ' + v.n),
    );
  });
}
function comparison() {
  filters(
    sampleTabs(),
    choose('评分', scoreNames, state.lens, (x) => {
      state.lens = x;
      render();
    }),
  );
  const panel = current(),
    subjects = ordered(state.panel);
  const legend = div(
    'legend',
    [
      ['合格', 'ok'],
      ['漏放', 'miss'],
      ['暂缓', 'pause'],
    ].map(([n, c]) => span('', el('i', 'dot ' + c), n)),
  );
  const all = panel[state.lens]?.totals;
  const root = $('view');
  const intro =
    state.panel === 'historical'
      ? '每题各取修复前后两个版本，均通过原验收。每种机制从相同字节出发。'
      : '每题只取第一份现场实现。公开验收不通过的不进入复核，保留原因和成本。';
  root.append(para(intro + ' 共 ' + panel.eligible + ' 份，' + panel.n + ' 份入组。', 'info'));
  if (all) {
    const d = all.discover.clean - all.fixed.clean;
    const other = all.discover.clean - all.short.clean;
    root.append(
      card(
        div(
          'hero',
          div('', div('site', h('合格交付'), legend), chart(all)),
          div(
            'signal',
            span('small', '自主实验相对固定扩展'),
            el('strong', d < 0 ? 'negative' : '', signed(d) + ' 份'),
            para('相对一次审查 ' + signed(other) + ' 份。'),
            para('另有 ' + all.discover.false + ' 次误报，损失 ' + all.discover.lost + ' 份正确起点。'),
          ),
        ),
        div(
          'note',
          '前三行是原定的三种机制。仅看建议与自主组共享首问，一次审查则用独立的短提示直接决定改不改。',
        ),
        info.followup
          ? div(
              'site examples',
              ...(state.panel === 'historical'
                ? [
                    ['h017', '发现全局来源错误'],
                    ['h018', '复核一次误报'],
                    ['h005', '回归通过仍有遗漏'],
                  ]
                : [
                    ['h009', '实验改变决定'],
                    ['h015', '相同初稿两次修复'],
                    ['h007', '未完成的复核'],
                  ]
              ).map(([k, s]) => button(k + ' · ' + s, () => go('case', k), 'link')),
            )
          : null,
      ),
    );
    root.append(
      card(
        h('代价与误判'),
        table(
          ['机制', '报警 / 有错', '修好', '误报 / 正确', '正确损失', '请求', 'token / 份', '秒 / 份'],
          methods.map((a) => {
            const v = all[a],
              o = panel.observed[a];
            return [
              names[a],
              v.detected + ' / ' + v.bad,
              v.fixed,
              v.false + ' / ' + v.good,
              v.lost,
              v.requests,
              scale(v),
              number(o.elapsed_us / 1e6 / v.n),
            ];
          }),
          2,
        ),
        para(
          '在有错的起点上报警，未必找对了造成扣分的问题。正确损失含误拦和交付不合格。成本含本组所需模型调用，生成现场初稿另计。',
        ),
        fold(
          '按整道题比较自主实验与其他方法',
          table(
            ['对照', '净增交付', '改善题数', '持平题数', '下降题数', '双侧参考值'],
            ['fixed', 'reading', 'short'].map((a) => {
              const result = panel[state.lens].comparison[a];
              const changes = Object.values(result.by_task);
              return [
                names[a],
                signed(result.delta),
                changes.filter((d) => d > 0).length,
                changes.filter((d) => d === 0).length,
                changes.filter((d) => d < 0).length,
                result.two_sided.toFixed(4),
              ];
            }),
          ),
          para(
            '同一题的各个起点一起翻转方向，枚举所有组合。参考值以题内可交换为前提。只有八题，且是按可复现性挑选的，不能外推日常成功率。',
          ),
        ),
      ),
    );
  }
  root.append(
    card(
      h('从同一补丁出发'),
      para('点击题目查看上游用例、实验、补丁和独立判定。', 'info'),
      table(
        ['题目', '版本', ...methods.map((a) => names[a])],
        subjects.map((r) => [
          button(info.tasks[r.name].title + ' · ' + r.key, () => go('case', r.key), 'link'),
          conditions[r.start],
          ...(r.rejected
            ? [badge('未入组'), ...methods.slice(1).map(() => '—')]
            : methods.map((a) => mark(r.output.scores[state.lens][a]))),
        ]),
        -1,
        'outcomes',
      ),
      para(
        '在“全部条件”下，交付必须通过原验收、四项固定检查、另两项行为检查和上游后续用例。所有评分都保留原交付决定。',
      ),
    ),
  );
}

function grid(v) {
  if (!v?.observations) return null;
  const val = (i) => {
    const cell = v.observations[i];
    return cell.error ? '无读数 · ' + cell.error : JSON.stringify(cell.value);
  };
  return div(
    'cellgrid',
    div('unit', '输入'),
    div('unit', '旧版'),
    div('unit', '补丁版'),
    div('unit', '普通'),
    div('', val(0)),
    div('', val(1)),
    div('unit', '压力'),
    div('stress', val(2)),
    div('stress', val(3)),
  );
}
function investigation(r) {
  const a = r.arms.discover;
  const out = card(
    div('site', h('这次实际查了什么'), badge(a.alert ? '触发处置' : '没有触发', a.alert ? 'warn' : '')),
  );
  const calls = r.calls.filter((c) => ['design', 'refine'].includes(c.purpose));
  a.investigations.forEach((turn, i) => {
    const call = calls[i];
    out.append(
      h(i ? '补充实验' : '首次提案', 3),
      div(
        'data-row',
        badge({ repair: '初判修改', keep: '初判保留' }[turn.recommend] || '无有效建议'),
        span(
          'small',
          call
            ? (call.status === 'length' ? '已达输出长度上限' : call.status) +
                ' · ' +
                (call.tokens == null ? '用量未报' : number(call.tokens) + ' token')
            : '',
        ),
      ),
    );
    if (turn.assessment) out.append(para(turn.assessment, 'lang'));
    if (!turn.experiments.length) out.append(para('本轮没有可用实验，不能据此确认没有遗漏。', 'note'));
    turn.experiments.forEach((p, j) => {
      const m = turn.results[j];
      const opposite = r.grade.opposite[i]?.[j];
      out.append(
        div(
          'probe',
          div(
            'data-row',
            badge(
              ({ legacy: '旧行为', contract: '新承诺' }[p?.kind] || '未分类') +
                ' · ' +
                (results[m.status] || m.status),
              m.status === 'witness' ? 'warn' : m.status === 'clear' ? 'good' : '',
            ),
            m.repeated ? badge('已重复测量', 'blue') : null,
          ),
          el('b', '', p?.duty || '无有效描述'),
          para(p?.anchor ? '所引依据　' + p.anchor : '未给出依据'),
          grid(m),
          opposite
            ? fold(
                '配对版本 · ' + (results[opposite.status] || opposite.status),
                grid(opposite),
                code(json(opposite)),
              )
            : null,
          fold('实验代码与回执', code(p?.body || json(p)), code(json(m))),
        ),
      );
    });
  });
  out.append(
    div(
      'note',
      '旧版指题目起始代码。配对版本指同一维护任务的另一实现。实验按旧行为或新承诺判定，重复差异也需要核查依据。',
    ),
  );
  return out;
}
function checksFor(r, t) {
  const group = (label, x) =>
    fold(
      label + ' · ' + Object.keys(x).length + ' 项',
      Object.entries(x).map(([k, b]) => [h(k, 3), code(b)]),
    );
  const ref = t.test;
  return card(
    h('同一题面'),
    para(t.request, 'tall lang'),
    para(t.context, 'info lang'),
    group('既有验收', t.public),
    group('固定扩展', t.fixed),
    group('封存的共同检查', t.hidden),
    h('上游修复和后续用例', 3),
    para(t.project + ' · ' + t.path),
    para(t.source.submitted + ' → ' + t.source.corrected, 'cut'),
    para(ref.path + ' · ' + ref.start + '–' + ref.end + ' 行', 'cut'),
    code(ref.snippet),
    fold('修复前后在受测片段上的差异', diff(t.correction)),
    fold('受测模块的更早版本', para(t.source.before, 'cut')),
    para('上游片段经过独立测试环境的适配。结论只覆盖这些调用和断言。'),
  );
}
function changesFor(r) {
  const details = card(
    h('修改与复验'),
    para('仅展示实际尝试。下方绿色与橙色分别标出新增和删除的行。', 'info'),
  );
  for (const a of methods) {
    const v = r.arms[a],
      f = r.grade[a];
    const group = div(
      'try',
      div('site', h(names[a] + ' · ' + outcomes[v.outcome], 3), mark(r.output.scores.full[a])),
      para('最终版本 ' + v.final, 'cut'),
    );
    if (v.localization) group.append(fold('定位记录', code(json(v.localization))));
    for (const [i, x] of v.attempts.entries()) {
      const label =
        '尝试 ' +
        (i + 1) +
        ' · ' +
        (x.kind === 'model' ? '模型修复' : '撤回一段') +
        ' · ' +
        (x.invalid
          ? '无有效修改'
          : Object.values(x.public).some((z) => z !== 'pass')
            ? '未过既有验收'
            : x.revision === v.final
              ? '采纳'
              : '通过既有验收，仍未采纳');
      group.append(
        fold(
          label,
          x.revision && r.proposals[x.revision] ? diff(r.proposals[x.revision]) : null,
          code(json(x)),
        ),
      );
    }
    if (r.changes[a]) group.append(fold('相对初稿的最终修改', diff(r.changes[a])));
    if (!f.pass)
      group.append(
        para(
          '原副本或最终补丁仍未通过　' + [...Object.keys(f.fixed), ...Object.keys(f.hidden)].join('、'),
          'small warn',
        ),
      );
    details.append(group);
  }
  return details;
}
function spend(r) {
  const roles = { generate: '现场生成', repair: '修改', design: '设计实验', refine: '补充实验' };
  return card(
    h('实际发出的请求'),
    table(
      ['机制', '用途', '回复', 'token', '耗时 / 秒'],
      r.calls.map((c) => [
        names[c.arm],
        c.arm === 'short' ? '单次审查' : roles[c.purpose],
        c.status,
        c.tokens == null ? '未报告' : number(c.tokens),
        number(c.us / 1e6),
      ]),
    ),
    para('逐笔只计一次。比较表中的仅看建议承担共享首问的等效用量。'),
  );
}
function diagnosis(r) {
  const extra = info.followup;
  if (!extra) return null;
  const notes = {
    h001: [
      '同样是科学计数法，原方法接受 -1e3，却拒绝 -1E3。三项实验检查祖先选项和非法文本等条件，都遗漏了大写指数。',
      extra.boundaries.negative,
    ],
    h005: [
      '固定修复补入数字，随后能通过上游新增用例。但 x_y 仍被拆成三段。去掉另写的下划线检查会改变这份评分。',
      extra.boundaries.word,
    ],
    h006: [
      '单次审查去掉了保留假值的 removeEmpty 方法。数组复制仍然正确，走完整条链后只剩数字 1。',
      extra.arrays.chain,
    ],
    h009: [
      '首问建议保留。再次继承配置的实验触发修复，最终通过真实调用者测试。不过，同一实验也会对上游修正版报警。给简化子命令加上默认值，即可单独复现第一次继承失败。',
      extra.outputs,
    ],
    h015: [
      '和 h021 的起点及三种业务请求相同。固定组本次给出有效修复。另有两个异步读数受 VM 是否支持定时器影响，两个引擎内新旧版本各自一致。实际遗漏发生在同步过滤步骤。',
      { array: extra.arrays, callback: extra.timers },
    ],
    h018: [
      '按原评分是一次误报。若支持自定义 toJSON，原生 JSON.stringify 能先把对象转换为数字 3，再由回调变为 4。标为正确的版本给出 3。单次审查修复了这个差异。',
      extra.replacer,
    ],
    h021: ['和 h015 逐字节相同。固定检查两次都报警，但相同修复请求这次返回空修改，交付暂缓。', extra.arrays],
  };
  const note = notes[r.key];
  if (!note) return null;
  return div(
    'note diagnosis',
    el('b', '', '评分后复查 · 保留原判'),
    para(note[0], ''),
    fold('展开独立读数', code(json(note[1]))),
  );
}
function inspect() {
  const r = data.find((x) => x.key === state.id) || data[0],
    t = info.tasks[r.name];
  const sorted = [...data].sort(
    (x, y) =>
      x.name.localeCompare(y.name) ||
      ['fault', 'control', 'sample'].indexOf(x.start) - ['fault', 'control', 'sample'].indexOf(y.start),
  );
  const opts = Object.fromEntries(
    sorted.map((x) => [x.key, x.key + ' · ' + info.tasks[x.name].title + ' · ' + conditions[x.start]]),
  );
  const same = sorted.filter((x) => x.name === r.name);
  filters(
    choose('记录', opts, r.key, (k) => go('case', k, false)),
    tabs(Object.fromEntries(same.map((x) => [x.key, conditions[x.start]])), r.key, (k) =>
      go('case', k, false),
    ),
  );
  const root = $('view');
  const summary = card(
    div('site', h(t.title + ' · ' + r.key), badge(t.project + ' / 第 ' + r.wave + ' 轮')),
    para('初始版本 ' + (r.id ? short(r.id) : '未生成'), 'cut'),
    r.id ? fold('检查初始补丁', para(r.id, 'cut'), diff(r.delta)) : null,
  );
  root.append(summary);
  if (r.rejected) {
    summary.append(
      div(
        'note',
        '未入组 · ' +
          (r.calls[0]?.status === 'length' ? '初稿达到输出上限，未能给出有效修改。 ' : '') +
          r.rejected,
      ),
      r.screening ? code(json(r.screening)) : para('没有进入可执行验收的提交。'),
    );
    root.append(checksFor(r, t), spend(r));
    return;
  }
  const line = (a) => [
    names[a],
    outcomes[r.arms[a].outcome],
    mark(r.output.scores.full[a]),
    mark(r.output.scores.upstream[a]),
    mark(r.output.scores.behavior[a]),
    coverage(r.output.observed[a]),
  ];
  summary.append(
    table(['机制', '处理', '全部条件', '只加上游', '去掉上游', 'token'], methods.map(line), 2),
    para(
      '三种评分都保留已有验收和真实暂缓决定。只加上游采用之后的回归用例，去掉上游采用固定及另外两项行为检查。',
    ),
  );
  const note = diagnosis(r);
  if (note) summary.append(note);
  const selected = { experiment: '实验证据', edits: '修复轨迹', source: '上游测试', cost: '逐次用量' };
  root.append(
    div(
      'trial-tabs',
      tabs(selected, state.detail, (k) => {
        state.detail = k;
        render();
      }),
    ),
  );
  const content = {
    experiment: () => investigation(r),
    edits: () => changesFor(r),
    source: () => checksFor(r, t),
    cost: () => spend(r),
  };
  root.append(content[state.detail]());
}

function veto() {
  const [cohort, panel] = state.gate.split(':');
  const parts = info.gates[cohort],
    counts = parts.summary[panel];
  const choices = Object.fromEntries(
    Object.entries(gatePanels).filter(([k]) => {
      const [g, p] = k.split(':');
      return info.gates[g].summary[p];
    }),
  );
  if (!counts) {
    state.gate = Object.keys(choices)[0];
    return veto();
  }
  const available = { any: '所有候选', reading: '仅看建议提出', external_only: '自主组未提出' };
  if (cohort === 'h') available.short = '一次审查提出';
  if (!(state.origin in available)) state.origin = 'any';
  filters(
    choose('样本', choices, state.gate, (x) => {
      state.gate = x;
      render();
    }),
    choose('来源', available, state.origin, (x) => {
      state.origin = x;
      render();
    }),
  );
  const target = $('view'),
    blks = parts.blocks.filter((b) => b.panel === panel);
  const c = counts.edits[state.origin],
    after = counts.after;
  const changing = blks.filter((b) =>
    ['fixed', 'discover'].some((a) => b.post[a] && b.post[a].as_run !== b.post[a].first_green),
  );
  target.append(
    para(
      '只考察修复后的复验。保留原先的报警和修改次序，假设遇到第一个通过已有验收的修改就停下。其他起点的原判不变。',
      'info',
    ),
    card(
      h('复验实际改变了几份交付？'),
      table(
        ['机制', '净变化', '首个全绿', '实际交付', '多交付', '少交付'],
        ['fixed', 'discover'].map((a) => {
          const t = after[a];
          return [names[a], signed(t.gain - t.loss), t.first_green, t.actual, t.gain, t.loss];
        }),
        1,
      ),
      div(
        'note',
        '本表覆盖 ' + counts.counts.blocks + ' 个起点，与候选来源筛选无关。改变交付的记录　',
        changing.length ? changing.map((b) => [related(b.key), '　']) : '无',
      ),
    ),
  );
  const list = [];
  for (const b of blks)
    for (const e of b.edits) {
      const arms = [...new Set(e.origin.map((r) => r.arm))];
      if (
        state.origin === 'external_only'
          ? arms.includes('discover')
          : state.origin !== 'any' && !arms.includes(state.origin)
      )
        continue;
      list.push({ b, e, arms });
    }
  const see = list.filter(({ e }) => {
    const veto = ['witness', 'unresolved'].includes(e.status);
    if (state.kind === 'false') return veto && e.good;
    if (state.kind === 'miss') return !veto && !e.good;
    if (state.kind === 'stop') return veto && !e.good;
    return true;
  });
  target.append(
    card(
      h('把同样的候选修复交给两种检查'),
      para(
        '只取通过既有验收的实际修改，同一起点按内容去重。自主组重复运行它在初稿上采信的实验，缺少有效实验时不拦截。不同起点及机制产生的候选数不同。',
        'info',
      ),
      list.length
        ? stats([
            ['候选版本', list.length],
            ['其中仍有错', c.bad],
            ['固定拦错', c.fixed_stop],
            ['自主拦错', c.stop_bad],
            ['自主误拦', c.veto_good],
          ])
        : para('所选来源在这一组没有符合条件的修复。'),
      list.length
        ? para(
            '自主拦截中有 ' +
              c.unresolved +
              ' 份因对照或读数等原因未通过复验。没有可用实验的有 ' +
              c.untested +
              ' 份。固定项参与共同评分，因此固定拒绝的候选必定不合格。',
          )
        : null,
      div(
        'site',
        h('候选记录 · ' + see.length, 3),
        choose(
          '查看',
          { all: '全部候选', false: '自主误拦', miss: '自主漏放', stop: '自主拦错' },
          state.kind,
          (x) => {
            state.kind = x;
            render();
          },
        ),
      ),
      see.length
        ? table(
            ['起点', '模块', '来源', '候选摘要', '共同评分', '固定', '自主'],
            see.map(({ b, e, arms }) => [
              related(b.key),
              b.title,
              arms.map((a) => names[a]).join('、'),
              span('cut', short(e.rev)),
              e.good ? badge('合格', 'good') : badge('有错', 'warn'),
              e.fixed ? '拦截' : '放行',
              badge(
                gateLabels[e.status],
                e.status === 'allow' ? 'good' : e.status === 'untested' ? '' : 'warn',
              ),
            ]),
          )
        : para('当前未找到符合条件的记录。'),
    ),
  );
}
function price() {
  filters(sampleTabs());
  const panel = current(),
    r = info.report,
    v = $('view');
  const cp = r.cumulative;
  v.append(
    para('先看实际支付，再看工作流对比。每种机制独立运行所需的成本包含它必须承担的共享首问。', 'info'),
  );
  if (panel.n) {
    const full = panel.full.totals;
    const p = [...methods, 'fixed_discover', 'fixed_short', 'selective'];
    v.append(
      card(
        h('合格交付与成本'),
        table(
          ['机制', '依据', '合格', '漏放', '正确损失', '请求', 'token', 'token / 份'],
          p.map((a) => {
            const s = full[a];
            return [
              names[a],
              methods.includes(a) ? '实测' : badge('推演', 'blue'),
              s.clean + ' / ' + s.n,
              s.escape,
              s.lost,
              s.requests,
              coverage(s),
              scale(s),
            ];
          }),
          2,
        ),
        para(
          '三种推演都先查固定条件。通过后可选择自主或单次审查。最后一种仅当单次审查提出修改时，才把未经改动的初稿交给自主组。固定条件变红时暂缓交付。没有追加修复。',
        ),
        div('note', '单次审查减少了设计实验的步骤，也改变了提示和修复时机。差异只能归于完整工作流。'),
      ),
    );
  }
  if (info.limits && panel.n) {
    const { bounds, passed_fixed } = info.limits.panels[state.panel];
    v.append(
      card(
        h('固定四项都通过后，追加复核还带来什么？'),
        para(
          '在这 ' +
            passed_fixed.discover.n +
            ' 份补丁上，固定组原样保留。下面只计算多做一次复核的增量，修复后固定条件失败就暂缓。',
          'info',
        ),
        table(
          ['追加机制', '修好', '正确损失', '净增交付', '额外请求', '额外 token'],
          ['discover', 'reading', 'short'].map((a) => {
            const x = passed_fixed[a];
            return [names[a], x.repaired, x.lost, signed(x.net), x.requests, number(x.tokens)];
          }),
          0,
        ),
        h('只改变被截断的结果，可能影响几份交付？', 3),
        table(
          ['机制', '曾截断的起点', '原成绩', '最低', '最高', '截断耗用 token'],
          methods.map((a) => {
            const b = bounds[a];
            return [
              names[a],
              b.affected.length,
              b.clean,
              b.lower_clean,
              b.upper_clean,
              number(b.truncated_tokens),
            ];
          }),
          2,
        ),
        para(
          '只看入组起点。假设所有受截断影响的结果同时失败或同时合格，其余决定不变。这个范围无法预测更改模型输出上限的效果。',
        ),
      ),
    );
  }
  v.append(
    card(
      h('独立复验的实际用量'),
      stats([
        ['已发请求', r.amount.requests],
        ['已报 token', number(r.amount.total_tokens)],
        ['其中现场生成', number(r.initial_generation.total_tokens)],
        ['长度截断', r.status.length || 0],
        ['未报量', r.amount.unknown],
      ]),
      table(
        ['用途', '请求', 'token', '长度截断', '用量未报'],
        ['initial', 'fixed', 'discover', 'reading', 'short'].map((a) => {
          const x = data.flatMap((t) => t.calls.filter((c) => c.arm === a));
          return [
            names[a],
            x.length,
            number(x.reduce((s, c) => s + (c.tokens || 0), 0)),
            x.filter((z) => z.status === 'length').length,
            x.filter((z) => z.tokens == null).length,
          ];
        }),
      ),
      para('这张表按真实出账分组。共享的首问只计入自主实验一行，初稿未通过验收也保留成本。'),
      div(
        'note',
        '主实验、接线和此次复验合计 ' +
          cp.requests +
          ' 笔，已报 ' +
          number(cp.tokens) +
          ' token。固定项的人工编写成本没有换算成 token。',
      ),
      fold('复验回执文件摘要', code(info.archive)),
    ),
  );
}
function prior() {
  const settings = Object.entries(gatePanels).filter(([k]) => {
    const [group, panel] = k.split(':');
    return info.memory[group]?.summary[panel];
  });
  const choices = Object.fromEntries(settings);
  if (!choices[state.gate]) state.gate = settings[0][0];
  const [group, panel] = state.gate.split(':');
  const v = info.memory[group],
    s = v.summary[panel];
  filters(
    choose('样本', choices, state.gate, (x) => {
      state.gate = x;
      render();
    }),
    choose('记录', { truncated: '只看首问截断', red: '复用后报警', all: '全部' }, state.search, (x) => {
      state.search = x;
      render();
    }),
  );
  const cases = v.records.filter(
    (r) =>
      r.panel === panel &&
      (state.search === 'truncated' ? r.truncated : state.search === 'red' ? r.alert : true),
  );
  const out = $('view');
  out.append(
    para(
      '按记录先后，每次取同一题面、较早且内容不同的最近一个合适版本。它必须被原样保留，而且至少有一项实验当时明确通过。只复用实验，所有读数重新取得。',
      'info',
    ),
  );
  out.append(
    card(
      h('如果模型没能给出完整提案'),
      stats([
        ['首问截断', s.missing],
        ['其中有错', s.missing_bad],
        ['有可用旧实验', s.missing_eligible],
        ['补出警报 · 有错', s.missing_stop_bad],
        ['补出警报 · 正确', s.missing_stop_good],
      ]),
      para(
        '这些截断共消耗 ' +
          number(s.missing_tokens) +
          ' 个已知 token。借用旧实验另需 ' +
          s.missing_cells +
          ' 个读数，没有新增模型费用。只计算能否提醒，未修改任何交付。',
      ),
      h('放宽到所有可借用实验的起点', 3),
      table(
        ['来源', '报警 / 有错', '误报 / 正确'],
        [
          ['较早的实验', s.old_red_bad + ' / ' + s.eligible_bad, s.old_red_good + ' / ' + s.eligible_good],
          [
            '重新设计',
            s.same_pool_new_bad + ' / ' + s.eligible_bad,
            s.same_pool_new_good + ' / ' + s.eligible_good,
          ],
        ],
      ),
      para(
        '在 ' +
          s.n +
          ' 个起点中有 ' +
          s.eligible +
          ' 个符合借用条件。比较针对同一批起点，包含上述截断。这条复用规则在查看主实验结果后制定。',
      ),
      panel === 'fresh'
        ? null
        : div(
            'note',
            '另将同一对的实验互换，忽略时间先后。看到有错实现时，有 ' +
              s.on_fault +
              ' / ' +
              s.initial_bad +
              ' 组实验能区分两版。看到正确实现时有 ' +
              s.on_control +
              ' / ' +
              s.initial_bad +
              ' 组。这项诊断没有模拟历史可用性。',
          ),
    ),
  );
  const list = card(
    h('读取来源与复测结果 · ' + cases.length),
    para('下方按筛选条件列出记录，顶部汇总仍覆盖整个样本。没有旧实验的情况不计为再验证通过。', 'info'),
  );
  if (!cases.length) list.append(para('当前没有对应记录。'));
  for (const r of cases) {
    const name = group === 'g' ? info.first_titles[r.name] : info.tasks[r.name].title;
    list.append(
      div(
        'probe',
        div(
          'data-row',
          related(r.key),
          span('small', name),
          badge(r.initial_good ? '初稿合格' : '初稿有错', r.initial_good ? 'good' : 'warn'),
          r.truncated ? badge('截断') : null,
          badge(r.donor ? (r.alert ? '复用后报警' : '未报警') : '无旧实验', r.alert ? 'warn' : ''),
        ),
        r.donor
          ? div('data-row', span('small', '实验来源'), related(r.donor), span('small', r.cells + ' 个读数'))
          : null,
        r.results.map((m, j) =>
          fold('实验 ' + (j + 1) + ' · ' + (results[m.status] || m.status), grid(m), code(json(m))),
        ),
      ),
    );
  }
  out.append(list);
}
function render() {
  $('view').replaceChildren();
  for (const b of document.querySelectorAll('nav button')) {
    if (b.dataset.tab === state.view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  ({ score: comparison, case: inspect, gate: veto, prior, price })[state.view]();
}
function initial() {
  const hash = location.hash.slice(1);
  if (data.some((r) => r.key === hash)) {
    state.id = hash;
    state.view = 'case';
    state.panel = data.find((r) => r.key === hash).panel;
  } else state.view = ['score', 'gate', 'prior', 'price'].includes(hash) ? hash : 'score';
  render();
}
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => go(b.dataset.tab));
$('stamp').textContent =
  info.archive === 'SIMULATION'
    ? '本地布局样例 · 模拟数据'
    : data.length + ' 组 / ' + info.report.amount.requests + ' 笔请求';
window.addEventListener('hashchange', initial);
initial();
