// Finite witnesses for cognition-commitments*.md. Node.js 22+, no external packages.
// No runner, model, network or file writes. --excerpt optionally uses our own text formatter.
import assert from 'node:assert/strict';

const seq = n => Array.from({ length: n }, (_, i) => i);
const bits = n => seq(n).map(i => 1 << i);
const subsets = n => seq(1 << n);
const active = (mask, n) => seq(n).filter(i => mask & (1 << i));
const inside = (a, b) => (a & b) === a;
const pop = mask => {
  let n = 0;
  for (; mask; mask &= mask - 1) n++;
  return n;
};

// A family represents all supersets of any of its members. [] = never, [0] = always.
function minimal(masks) {
  const ordered = [...new Set(masks)].sort((a, b) => pop(a) - pop(b) || a - b);
  const out = [];
  for (const mask of ordered) if (!out.some(s => inside(s, mask))) out.push(mask);
  return out;
}

function both(left, right) {
  return minimal(left.flatMap(x => right.map(y => x | y)));
}

// goals[d] lists all worlds where delivery d is justified.
// action.step[x] is null when forbidden, else a nonempty list of [observation, next state].
function compareDirections({ n, goals, actions }, budget) {
  const states = seq(n), single = bits(n), beliefs = subsets(n).slice(1);
  const failures = [], wins = [];
  const terminalBlocks = goals.reduce((family, g) =>
    both(family, single.filter(x => !inside(x, g))), [0]);
  let comparisons = 0;
  for (let b = 0; b <= budget; b++) {
    // Forward check. Branch on what is actually observed, including merged outcomes.
    const win = new Set();
    for (const s of beliefs) {
      if (goals.some(g => inside(s, g))) { win.add(s); continue; }
      trial: for (const { cost, step } of actions) {
        if (cost > b) continue;
        const post = new Map();
        for (const x of active(s, n)) {
          if (!step[x]) continue trial;
          for (const [o, y] of step[x]) post.set(o, (post.get(o) ?? 0) | single[y]);
        }
        if ([...post.values()].every(t => wins[b - cost].has(t))) {
          win.add(s);
          break;
        }
      }
    }
    wins.push(win);

    // Backward check. Find minimal counterexamples to each possible first choice.
    let blocks = terminalBlocks;
    for (const { cost, step } of actions) {
      if (cost > b) continue; // unavailable, so its blocker is the empty set
      const bad = states.filter(x => !step[x]).map(x => single[x]);
      const symbols = new Set(step.flatMap(row => (row ?? []).map(([o]) => o)));
      for (const o of symbols) for (const child of failures[b - cost]) {
        let parents = [0];
        for (const y of active(child, n)) {
          const candidates = states.filter(x =>
            step[x]?.some(([a, z]) => o === a && y === z)).map(x => single[x]);
          parents = both(parents, candidates);
        }
        bad.push(...parents);
      }
      blocks = both(blocks, minimal(bad));
    }
    if (blocks[0] === 0) blocks = single;
    for (const s of beliefs) {
      assert.equal(blocks.some(t => inside(t, s)), !win.has(s));
      comparisons++;
    }
    failures.push(blocks);
  }
  return { failures, wins, comparisons };
}

function checkPlanning() {
  assert.deepEqual(compareDirections({ n: 2, goals: [], actions: [] }, 0).failures, [[1, 2]]);
  const ask = positive => ({
    cost: 1, step: seq(4).map(i => [[positive.includes(i) ? '+' : '-', i]]),
  });
  const repair = compareDirections({
    n: 4, goals: [0b0111, 0b1110], actions: [ask([0]), ask([0, 3])],
  }, 1);
  assert.deepEqual(repair.failures, [[9], []]);
  assert(!repair.wins[0].has(9));
  assert(repair.wins[0].has(1) && repair.wins[0].has(14));

  // 0..3 = four possible causes before rebuilding, 4..7 = the same causes afterwards.
  // The rebuild destroys the only diagnostic source and is required for delivery.
  const rebuild = compareDirections({
    n: 8, goals: [16, 32, 64, 128],
    actions: [
      ...[1, 2, 3].map(i => ({
        cost: 1, step: seq(8).map(x => x < 4 ? [[x < i ? '+' : '-', x]] : null),
      })),
      { cost: 1, step: seq(8).map(x => x < 4 ? [['rebuilt', x + 4]] : null) },
    ],
  }, 3);
  assert(!rebuild.wins[2].has(15) && rebuild.wins[3].has(15));
  assert(!rebuild.wins[2].has(240));
  assert.deepEqual(rebuild.failures[2].filter(t => inside(t, 15)), [7, 11, 13, 14]);
  const validFirst = [1, 2, 3].filter(i =>
    rebuild.wins[2].has((1 << i) - 1) && rebuild.wins[2].has(15 ^ ((1 << i) - 1)));
  assert.deepEqual(validFirst, [2]);

  // Four ways a query may behave in each world. Include forbidden and ambiguous feedback.
  let count = 0, checks = 0;
  for (let code = 0; code < 64; code++) {
    const row = seq(3).map(x => [
      null, [['o', x]], [['i', x]], [['o', x], ['i', (x + 1) % 3]],
    ][(code >> (2 * x)) & 3]);
    for (const g of subsets(3)) {
      const experiment = compareDirections({
        n: 3, goals: [g, 1, 2, 4], actions: [
          { cost: 1, step: row },
          { cost: 2, step: [[['u', 1]], [['v', 1]], [['v', 2], ['u', 0]]] },
        ],
      }, 4);
      count++;
      checks += experiment.comparisons;
    }
  }
  assert.equal(count, 512);
  assert.equal(checks, 17920);
  console.log('Forward planning vs. minimal counterexamples:', count, 'models,', checks, 'comparisons + 2 named examples.');
}

// Generic, direct calculation: group worlds by the same received word, with up to
// f marked erasures and t unmarked false values. No ordered-window rule is used here.
function transcripts(originals, width, f, t) {
  const groups = new Map();
  const powers = bits(width);
  for (const [x, value] of originals.entries()) {
    function visit(i, missing, flips, lost, next) {
      if (i === width) {
        const key = lost * (1 << width) + next;
        groups.set(key, (groups.get(key) ?? 0) | (1 << x));
        return;
      }
      visit(i + 1, missing, flips, lost, next);
      if (missing) visit(i + 1, missing - 1, flips, lost | powers[i], next & ~powers[i]);
      if (flips) visit(i + 1, missing, flips - 1, lost, next ^ powers[i]);
    }
    visit(0, f, t, 0, value);
  }
  return groups;
}

function words(n, cuts) {
  return seq(n).map(x => cuts.reduce((word, k, i) => x < k ? word | (1 << i) : word, 0));
}

function worstReceived(n, cuts, f, t) {
  let worst = 0;
  for (const s of transcripts(words(n, cuts), cuts.length, f, t).values())
    worst = Math.max(worst, pop(s));
  return worst;
}

// Minimum number of fixed raw boundary values, with b trusted later comparisons.
function minimum(n, b, f, t) {
  const B = 2 ** b, r = 1 + f + 2 * t;
  if (n <= B) return 0;
  if (r > B) return Infinity;
  return r * Math.floor((n - 1) / B) + Math.max(0, ((n - 1) % B) - (B - r));
}

function windowTest(n, selected, b, f, t) {
  const B = 2 ** b;
  if (n <= B) return true;
  for (let i = 0; i < n - B; i++) {
    if (pop((selected >> i) & ((1 << B) - 1)) < 1 + f + 2 * t) return false;
  }
  return true;
}

// Only w+1 distinct noiseless words occur for w fixed cuts. Enumerate all
// corrupted versions once per width. For a concrete packet, restore the
// multiplicity of each truth word before counting possible locations.
function receivedByWidth(w, f, t) {
  const clean = words(w + 1, seq(w).map(i => i + 1));
  return [...new Set(transcripts(clean, w, f, t).values())].map(mask => active(mask, w + 1));
}

function checkReceipts() {
  let examined = 0, optima = 0;
  for (let n = 2; n <= 8; n++) for (const f of [0, 1, 2]) for (const t of [0, 1]) {
    const best = Array(4).fill(Infinity);
    for (const selected of subsets(n - 1)) {
      const cuts = active(selected, n - 1).map(i => i + 1);
      const size = worstReceived(n, cuts, f, t);
      for (let b = 0; b <= 3; b++) {
        assert.equal(size <= 2 ** b, windowTest(n, selected, b, f, t));
        if (size <= 2 ** b) best[b] = Math.min(best[b], cuts.length);
        examined++;
      }
    }
    for (let b = 0; b <= 3; b++) {
      assert.equal(best[b], minimum(n, b, f, t));
      optima++;
    }
  }
  console.log('All received words for n=2..8:', examined, 'field/budget cases,', optima, 'optima.');
  for (const [f, t] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const n = 16, b = 2, optimal = minimum(n, b, f, t);
    const groups = seq(n).map(w => receivedByWidth(w, f, t));
    let least = Infinity, ties = 0;
    for (let mask = 0; mask < (1 << (n - 1)); mask++) {
      const points = [0, ...active(mask, n - 1).map(i => i + 1), n];
      const sizes = points.slice(1).map((x, i) => x - points[i]);
      const works = groups[pop(mask)].every(g => g.reduce((sum, i) => sum + sizes[i], 0) <= 2 ** b);
      assert.equal(works, windowTest(n, mask, b, f, t));
      if (!works) continue;
      if (pop(mask) < least) { ties = 0; least = pop(mask); }
      if (pop(mask) === least) ties++;
    }
    const cuts = seq(n - 1).filter(j => j % 4 >= 4 - (1 + f + 2 * t)).map(j => j + 1);
    assert.equal(least, optimal);
    assert.equal(ties, f === t ? 1 : 15);
    assert.equal(cuts.length, optimal);
    assert.equal(worstReceived(n, cuts, f, t), 4);
    assert(cuts.every(k => worstReceived(n, cuts.filter(v => v !== k), f, t) > 4));
    console.log({ f, t, least, ties, cuts: cuts.join(',') });
  }
  // Each pair of causes can be resolved with one query, but not all three together.
  // Three columns differ on the triple; one unknown error still permits the word 000.
  assert.equal(transcripts([1, 2, 4], 3, 0, 1).get(0), 7);
}

// Receiver A cannot read boundary 2, receiver B cannot read boundary 6.
// Compute the worst extra cost of diagnosing each interval, then the cheapest partition.
function weighted() {
  const n = 8, b = 2, weights = [2, 4, 1, 7, 1, 4, 2];
  function probe(blocked) {
    const d = seq(n).map(() => Array(n).fill(Infinity));
    for (let i = n - 1; i >= 0; i--) {
      d[i][i] = 0;
      for (let j = i + 1; j < n; j++) for (let k = i + 1; k <= j; k++) {
        if (k !== blocked) d[i][j] = Math.min(d[i][j], 1 + Math.max(d[i][k - 1], d[k][j]));
      }
    }
    return d;
  }
  const trials = [[0], [2], [6], [2, 6]];
  for (const [p, receivers] of trials.entries()) {
    const dp = receivers.map(probe);
    const cost = Array(n + 1).fill(Infinity);
    cost[0] = 0;
    for (let j = 1; j <= n; j++) for (let i = 0; i < j; i++) {
      if (dp.every(d => d[i][j - 1] <= b)) {
        cost[j] = Math.min(cost[j], cost[i] + (j === n ? 0 : weights[j - 1]));
      }
    }
    // Independent search of all 128 packets, using explicit observations.
    let best = Infinity, chosen = [];
    for (const mask of subsets(n - 1)) {
      const cuts = active(mask, n - 1).map(i => i + 1);
      const groups = transcripts(words(n, cuts), cuts.length, 0, 0);
      const can = (s, lim, blocked) => {
        if (pop(s) === 1) return true;
        if (lim === 0) return false;
        for (let k = 1; k < n; k++) {
          const left = s & ((1 << k) - 1);
          if (k === blocked || left === s || !left) continue;
          if (can(left, lim - 1, blocked) && can(s ^ left, lim - 1, blocked)) return true;
        }
        return false;
      };
      if (![...groups.values()].every(s => receivers.every(r => can(s, b, r)))) continue;
      const total = cuts.reduce((v, k) => v + weights[k - 1], 0);
      if (total < best) { best = total; chosen = cuts; }
    }
    assert.equal(cost[n], best);
    assert.equal(best, [2, 5, 5, 8][p]);
    console.log('Unavailable cuts per possible receiver:', receivers, 'optimal packet:', chosen, 'cost', best);
  }
}

function excerpt(conversation) {
  const widths = [];
  for (let followups = 0; followups <= 4; followups++) {
    const seen = new Set();
    for (let x = 1; x <= 16; x++) {
      const exchanges = [['哪一步最先丢行？', '记录指向第' + x + '步。'],
        ['现象？', '空行丢失。'], ['格式？', 'CSV。'], ['已复现？', '已复现。'],
        ['提交了吗？', '没有。']].slice(0, followups + 1);
      const chat = exchanges.flatMap(([user, text]) => [
        { role: 'user', text: user },
        { role: 'assistant', status: 'done', harness: 'codex', text },
      ]);
      seen.add(conversation.turnPrompt('继续定位。', [], conversation.recentExchanges(chat)));
    }
    widths.push(seen.size);
  }
  console.log('Optional CogniX formatter, number of distinct texts after 0..4 follow-ups:', widths);
  assert.deepEqual(widths, [16, 16, 16, 16, 1]);
}

// Self-calibration. A mask in "family" lists d+1 instruments the future reader
// can trust in one memory state. Aborts and the actual diagnosis are separate.
function calibration() {
  const n = 6, s = 2, d = 1;
  const failures = subsets(n).filter(k => pop(k) <= s);
  const pools = subsets(n).filter(k => pop(k) === d + 1);
  const sensors = bits(n);
  const counts = seq(pools.length + 1).map(() => [0, 0, 0]);
  for (const mask of subsets(pools.length).slice(1)) {
    const family = active(mask, pools.length).map(i => pools[i]);
    const row = counts[family.length];
    if (failures.some(bad => family.every(g => g & bad))) { row[2]++; continue; }
    const memo = new Map();
    function can(pass, fail, remaining) {
      if (pop(fail) === s || family.some(pair => inside(pair, pass))) return true;
      if (!remaining) return false;
      const k = (pass << n) + fail;
      if (memo.has(k)) return memo.get(k);
      const ok = sensors.some(a => !((pass | fail) & a) &&
        can(pass | a, fail, remaining - 1) && can(pass, fail | a, remaining - 1));
      memo.set(k, ok);
      return ok;
    }
    if (can(0, 0, 3)) row[0]++;
    else {
      memo.clear();
      assert(can(0, 0, 4));
      row[1]++;
    }
  }
  const total = counts.reduce((a, row) => a.map((v, i) => v + row[i]), [0, 0, 0]);
  assert.deepEqual(total, [27611, 15, 5141]);
  assert.deepEqual(counts[3], [0, 15, 440]);
  assert.deepEqual(counts[4], [240, 0, 1125]);
  console.log('All nonempty families of pairs [3 trials, 4 trials, impossible]:', total);

  // Intermediate 8-tool tradeoff: AB, AC, BC, DE, FG. 93 failure masks.
  const middle = new Set();
  let maxTests = 0, masks = 0;
  for (const bad of subsets(8).filter(x => pop(x) <= 3)) {
    let pair = [3, 5, 6].find(p => !(p & bad));
    let tests = 3;
    if (!pair) {
      pair = bad & 24 ? 96 : 24;
      tests += bad & 8 ? 1 : 2;
    }
    for (const withdrawn of [0, ...bits(8)]) assert(pair & ~(bad | withdrawn));
    maxTests = Math.max(maxTests, tests);
    middle.add(pair);
    masks++;
  }
  assert.deepEqual([masks, middle.size, maxTests], [93, 5, 5]);

  // Directly exercise both extremal constructions on every allowed failure
  // and later withdrawal. No answer from a withdrawn or blind tool is used.
  for (const [m, maxBad, lost] of [[6, 2, 1], [8, 3, 1], [12, 3, 2]]) {
    const width = lost + 1, limit = maxBad + lost;
    const withdrawals = subsets(m).filter(q => pop(q) <= lost);
    const pack = offset => ((1 << width) - 1) << offset;
    for (const fast of [false, true]) {
      const records = new Set();
      let worst = 0;
      for (const broken of subsets(m).filter(q => pop(q) <= maxBad)) {
        let tested = 0, accepted = 0;
        if (fast) {
          for (const bit of bits(limit)) {
            tested++;
            if (!(broken & bit)) accepted |= bit;
            if (pop(accepted) === width) break;
          }
          if (pop(accepted) < width) accepted = pack(limit);
        } else {
          for (let g = 0; g < maxBad; g++) {
            const block = pack(g * width);
            let allClear = true;
            for (const i of active(block, m)) {
              tested++;
              if (broken & (1 << i)) { allClear = false; break; }
            }
            if (allClear) { accepted = block; break; }
          }
          if (!accepted) accepted = pack(maxBad * width);
        }
        records.add(accepted);
        worst = Math.max(worst, tested);
        assert(!(accepted & broken));
        for (const withdrawn of withdrawals) assert(accepted & ~withdrawn);
      }
      const expected = fast ? subsets(limit).filter(x => pop(x) === width).length + 1 : maxBad + 1;
      assert.equal(records.size, expected);
      assert.equal(worst, fast ? limit : maxBad * width);
      console.log('m, s, d, states, worst trials:', m, maxBad, lost, records.size, worst);
    }
  }
}

// Replace the retained distinction while keeping current inputs, limits and
// diagnosis fixed. These are uniform counts of synthetic cases, not frequencies.
function transfer() {
  const n = 6, broken = subsets(n).filter(x => pop(x) <= 2), off = [0, ...bits(n)];
  const causes = [0, 1, 2, 3]; // 0 requires left, 3 requires right
  const works = (cause, left) => left ? cause !== 3 : cause !== 0;
  const lights = (bad, tool, cause) => cause === 0 && !(bad & tool);
  function train(bad) {
    let hits = 0, tests = 0;
    for (const bit of bits(3)) {
      tests++;
      if (lights(bad, bit, 0)) hits |= bit;
      if (pop(hits) === 2 || tests - pop(hits) === 2) break;
    }
    return { tests, pair: pop(hits) === 2 ? hits : 0b11000 };
  }
  const infer = (pair, withdrawn) => bits(n).find(x => (x & pair) && !(x & withdrawn));
  let count = 0, blind = 0, stable = 0, drift = 0, answered = 0, checks = 0;
  for (const old of broken) {
    const { tests, pair } = train(old);
    checks += tests;
    for (const withdrawn of off) for (const cause of causes) {
      const tool = infer(pair, withdrawn);
      assert(tool);
      const naive = infer(3, withdrawn);
      count++;
      if (!works(cause, lights(old, tool, cause))) stable++;
      if (!works(cause, lights(old, naive, cause))) blind++;
      if (lights(old, naive, cause)) answered++;
      for (const current of broken) {
        if (!works(cause, lights(current, tool, cause))) drift++;
      }
    }
  }
  // Best compulsory decision in each withdrawal group for an agent with no
  // calibration information. Enumerate all tools and both branches' answers.
  let best = 0;
  for (const withdrawn of off) {
    const options = [];
    for (const tool of bits(n).filter(x => !(x & withdrawn))) for (const plan of subsets(2)) {
      let errors = 0;
      for (const current of broken) for (const cause of causes) {
        const left = plan & (lights(current, tool, cause) ? 1 : 2);
        if (!works(cause, left)) errors++;
      }
      options.push(errors);
    }
    best += Math.min(...options);
  }
  assert.deepEqual([count, checks, stable, best, blind, answered, drift], [616, 54, 0, 42, 42, 112, 924]);
  console.log('Prior instrument calibration:', { count, checks, stable, best, blind, answered, drift, cross: count * broken.length });
}

// What must survive a later retraction? Compare the answer sets for every
// old support set and every permitted withdrawal. A clash at one notification
// rules out sharing a code, even if the decoder is chosen arbitrarily.
function revision() {
  function choose(n, k) {
    let c = 1;
    for (let j = 1; j <= k; j++) c = c * (n + 1 - j) / j;
    return c;
  }
  let cases = 0, falseYes = 0, falseNo = 0;
  for (let n = 1; n <= 8; n++) for (let d = 0; d <= n; d++) {
    const all = subsets(n), none = 1 << n;
    const small = all.filter(mask => pop(mask) <= d);
    const limit = Math.min(d + 1, n);
    const short = all.filter(mask => pop(mask) <= limit);
    const witnesses = all.map(s => active(s, n).slice(0, limit).reduce((a, i) => a | (1 << i), 0));
    const exists = all.map(s => pop(s) <= d ? s : none);
    const sum = r => seq(r + 1).reduce((a, i) => a + choose(n, i), 0);
    assert.equal(new Set(exists).size, sum(d) + Number(d < n));
    assert.equal(new Set(witnesses).size, sum(limit));

    // A pairwise incompatible subset of histories matches each upper bound.
    const binary = d === n ? small : [...small, none - 1];
    for (const group of [binary, short]) {
      const name = group === short;
      const answers = group.map(s => small.map(drop =>
        name ? (s & ~drop) || none : (s & ~drop) ? 1 : 2));
      for (let i = 0; i < group.length; i++) for (let j = 0; j < i; j++) {
        assert(answers[i].some((a, q) => !(a & answers[j][q])));
      }
    }
    for (const s of all) for (const drop of small) {
      const valid = s & ~drop;
      assert.equal(Boolean(exists[s] & ~drop), Boolean(valid));
      const available = witnesses[s] & ~drop;
      const chosen = available & -available;
      assert(valid ? chosen & valid : chosen === 0);
      if (n === 8 && d === 1) {
        cases++;
        if (s && !valid) falseYes++;
        if (valid && (s & -s & drop)) falseNo++;
      }
    }
  }
  assert.deepEqual([cases, falseYes, falseNo], [2304, 8, 247]);
  console.log('Retractions: exact answer and witness codes for 1..8 sources, all limits.',
    { cases, falseYes, falseNo });
}

checkPlanning();
checkReceipts();
weighted();
calibration();
transfer();
revision();
if (process.argv.includes('--excerpt')) excerpt((await import('../renderer/conversation.js')).default);
console.log('All finite checks passed.');
