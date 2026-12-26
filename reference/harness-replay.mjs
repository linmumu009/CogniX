// Finite thought experiment for harness-design.md. No CLI, model or user data.
import assert from 'node:assert/strict';
import conversation from '../renderer/conversation.js';

// Exercise the actual 0.48.0 excerpt builder with synthetic completed turns.
function excerpt(firstAnswer, followups) {
  const messages = [
    ['补丁应用到哪一步了？', firstAnswer],
    ['改的是哪个功能？', '导出。'],
    ['涉及几个文件？', '一个。'],
    ['复现输入是什么？', '空行。'],
    ['候选版本测过吗？', '测试通过。'],
  ].slice(0, followups + 1).flatMap(([user, text]) => [
    { role: 'user', text: user },
    { role: 'assistant', harness: 'codex', status: 'done', text },
  ]);
  return conversation.turnPrompt('继续。', [], conversation.recentExchanges(messages));
}
const unsent = '尚未提交写入请求。';
const unknown = '写入请求已发出，回执未收到。';
assert.notEqual(excerpt(unsent, 3), excerpt(unknown, 3));
assert.equal(excerpt(unsent, 4), excerpt(unknown, 4));
console.log('CogniX 0.48.0 excerpts: distinct after 3 follow-ups, identical after 4.');

// A test starts on an immutable snapshot before these events. In parallel a
// reviewer approves a single update of the local "verified" indicator.
const after = { A: [], P: [], E: [], R: ['A'], D: ['A', 'P'] };
function* schedules(prefix = '') {
  if (prefix.length === Object.keys(after).length) yield prefix;
  for (const [event, required] of Object.entries(after)) {
    if (!prefix.includes(event) && required.every(e => prefix.includes(e))) {
      yield* schedules(prefix + event);
    }
  }
}

// The fixture's true read set includes a transitive input. The simulated
// runtime can only see the declared read set and whether coverage is known.
const edits = ['source', 'config', 'notes'];
const manifests = [
  { complete: true, reads: ['source', 'config'] },
  { complete: false, reads: ['source'] },
];
const policies = {
  'ever-approved': s => s.approved && s.passed,
  'last-event': s => s.allowed && s.green,
  'whole-workspace': s => s.allowed && s.passed && !s.edit,
  'declared-only': (s, m) => s.allowed && s.passed && !m.reads.includes(s.edit),
  'scoped-or-whole': (s, m) => s.allowed && s.passed &&
    (m.complete ? !m.reads.includes(s.edit) : !s.edit),
};

function replay(order, edit, manifest) {
  const s = { approved: false, allowed: false, passed: false, green: false, edit: null };
  for (const event of order) {
    switch (event) {
      case 'A': s.approved = s.allowed = true; break;
      case 'R': s.allowed = false; break;
      case 'P': s.passed = s.green = true; break;
      case 'E': s.edit = edit; s.green = false; break;
      case 'D': return Object.fromEntries(Object.entries(policies)
        .map(([name, decide]) => [name, decide(s, manifest)]));
      default: assert.fail(event);
    }
  }
  assert.fail('No dispatch');
}

// Independent oracle on the trace, evaluated exactly at dispatch. Later edits
// or revocations cannot retroactively change that decision.
function validAtDispatch(order, edit) {
  const before = order.slice(0, order.indexOf('D'));
  return before.includes('A') && before.includes('P') && !before.includes('R') &&
    (!before.includes('E') || edit === 'notes');
}

const orders = [...schedules()];
assert.equal(orders.length, 25);
assert.equal(new Set(orders).size, orders.length);
const counts = Object.fromEntries(Object.keys(policies)
  .map(name => [name, { falseAllow: 0, falseHold: 0 }]));
let valid = 0;
for (const order of orders) {
  for (const edit of edits) {
    for (const manifest of manifests) {
      const expected = validAtDispatch(order, edit);
      if (expected) valid++;
      const decisions = replay(order, edit, manifest);
      for (const [name, allowed] of Object.entries(decisions)) {
        if (allowed && !expected) counts[name].falseAllow++;
        if (!allowed && expected) counts[name].falseHold++;
      }
      if (manifest.complete) assert.equal(decisions['scoped-or-whole'], expected);
      else assert.equal(decisions['scoped-or-whole'], decisions['whole-workspace']);
    }
  }
}
assert.equal(counts['scoped-or-whole'].falseAllow, 0);
assert.ok(counts['scoped-or-whole'].falseHold < counts['whole-workspace'].falseHold);
assert.ok(counts['declared-only'].falseAllow > 0);
assert.ok(replay('AEPDR', 'config', manifests[1])['last-event']);
assert.ok(!validAtDispatch('AEPDR', 'config'));
const cases = orders.length * edits.length * manifests.length;
assert.deepEqual([cases, valid], [150, 36]);
console.log({ orders: orders.length, cases, valid, invalid: cases - valid });
console.table(counts);

// Second experiment: find the smallest fixed subset of trusted facts needed
// for the receiver to choose the same next step as a fully informed host.
// The task, candidate, current restrictions and local tree are always known.
function nextStep({ pending, mode, tree, proof }) {
  if (pending) return 'reconcile';
  if (mode === 'preview') return 'preview';
  if (tree === 'diverged') return 'inspect-conflict';
  if (!proof) return 'verify-candidate';
  return tree === 'matches' ? 'report' : 'request-local-approval';
}

const worlds = [];
for (const mode of ['preview', 'apply'])
  for (const tree of ['matches', 'base', 'diverged'])
    for (const pending of [false, true])
      for (const proof of [false, true])
        for (const reported of [false, true])
          worlds.push({ mode, tree, pending, proof, reported });

function collision(visible) {
  const seen = new Map();
  for (const world of worlds) {
    const key = JSON.stringify(visible.map(k => world[k]));
    const previous = seen.get(key);
    if (previous && nextStep(previous) !== nextStep(world)) return [previous, world];
    seen.set(key, world);
  }
  return null;
}

function leastTransfer(local, transferable) {
  let subsets = [[]];
  for (const key of transferable) subsets = subsets.concat(subsets.map(s => [...s, key]));
  return subsets.sort((a, b) => a.length - b.length)
    .find(keys => !collision(['mode', 'tree', ...local, ...keys])) ?? null;
}

const candidates = ['pending', 'proof', 'reported'];
const handoff = {
  localTree: leastTransfer([], candidates),
  localTreeAndTests: leastTransfer(['proof'], candidates),
  sharedRecords: leastTransfer(['proof', 'pending'], candidates),
  chatClaimOnly: leastTransfer([], ['reported']),
};
assert.equal(worlds.length, 48);
assert.deepEqual(handoff, {
  localTree: ['pending', 'proof'],
  localTreeAndTests: ['pending'],
  sharedRecords: [],
  chatClaimOnly: null,
});
console.log({ worlds: worlds.length, handoff });
