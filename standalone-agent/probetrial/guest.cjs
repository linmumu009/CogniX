'use strict';

// Host: fixed worker. Each element of a batch gets a separate QuickJS runtime.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const root = path.join(__dirname, '..', 'engineering');
const { getQuickJS } = require(require.resolve('quickjs-emscripten', { paths: [root] }));
const src = fs.readFileSync(path.join(root, 'guest.cjs'), 'utf8');
const loader = src.slice(src.indexOf('function guest('), src.indexOf('function one('));
const now = () => process.hrtime.bigint();

function measure(Q, program, x) {
  const start = now();
  const rt = Q.newRuntime();
  rt.setMemoryLimit(24 * 1024 * 1024);
  rt.setMaxStackSize(512 * 1024);
  let ticks = 0;
  const deadline = start + 900000000n;
  rt.setInterruptHandler(() => ++ticks > 2500 || now() > deadline);
  const vm = rt.newContext();
  let outcome = { error: 'exception' };
  try {
    const body = 'const x = JSON.parse(' + JSON.stringify(JSON.stringify(x)) + ');\n' +
      'const call=(load,x)=>{\n' + program.api + '\n};\n' +
      'const value=call(load,x); const text=JSON.stringify(value);\n' +
      'if(typeof text!=="string"||!same(value,JSON.parse(text)))return null;\nreturn text;';
    const code = '(' + loader + ')(' + JSON.stringify(program.files) + ',' + JSON.stringify(body) + ')';
    const answer = vm.evalCode(code, 'local-probe.js', { type: 'global' });
    if (answer.error) {
      answer.error.dispose();
    } else {
      try {
        const jobs = rt.executePendingJobs(256);
        if (jobs.error) jobs.error.dispose();
        const state = vm.getPromiseState(answer.value);
        if (state.type === 'fulfilled') {
          try {
            outcome = { error: 'unreadable' };
            if (vm.typeof(state.value) === 'string') {
              const raw = vm.getString(state.value);
              if (raw.length <= 16384) {
                try { outcome = { value: JSON.parse(raw) }; } catch {}
              }
            }
          } finally { if (!state.notAPromise) state.value.dispose(); }
        } else if (state.type === 'rejected') {
          state.error.dispose();
        } else {
          outcome = { error: 'unfinished' };
        }
      } finally { answer.value.dispose(); }
    }
  } finally {
    vm.dispose();
    rt.dispose();
  }
  const end = now();
  if (ticks > 2500 || end > deadline) outcome = { error: 'limit' };
  return [outcome, Number((end - start) / 1000n)];
}

async function main() {
  const Q = await getQuickJS();
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let programs = [];
  for await (const line of input) {
    const payload = JSON.parse(line);
    if ('programs' in payload) {
      programs = payload.programs;
      process.stdout.write(JSON.stringify([payload.seq, programs.length]) + '\n');
    } else {
      const out = payload.calls.map(([i, x]) => measure(Q, programs[i], x));
      process.stdout.write(JSON.stringify([payload.seq, out]) + '\n');
    }
  }
}
main().catch(() => process.exitCode = 1);
