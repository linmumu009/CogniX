'use strict';

// One fresh QuickJS runtime per cell. Neither the candidate nor the probe is
// loaded into Node. Only a bounded JSON observation is returned to the agent.
const fs = require('node:fs');
const path = require('node:path');
const engineering = path.join(__dirname, '..', 'engineering');
const { getQuickJS } = require(require.resolve('quickjs-emscripten', { paths: [engineering] }));
const source = fs.readFileSync(path.join(engineering, 'guest.cjs'), 'utf8');
const loader = source.slice(source.indexOf('function guest('), source.indexOf('function one('));

function observe(Q, files, body) {
  const rt = Q.newRuntime();
  rt.setMemoryLimit(24 * 1024 * 1024);
  rt.setMaxStackSize(512 * 1024);
  let ticks = 0;
  const deadline = Date.now() + 900;
  rt.setInterruptHandler(() => ++ticks > 2500 || Date.now() > deadline);
  const vm = rt.newContext();
  let result = {error:'exception'};
  try {
    const code = '(' + loader + ')(' + JSON.stringify(files) + ',' + JSON.stringify(body) + ')';
    const evaluated = vm.evalCode(code, 'experiment.js', {type:'global'});
    if (evaluated.error) {
      evaluated.error.dispose();
    } else {
      try {
        const jobs = rt.executePendingJobs(256);
        if (jobs.error) jobs.error.dispose();
        const state = vm.getPromiseState(evaluated.value);
        if (state.type === 'fulfilled') {
          try {
            result = {error:'observation'};
            if (vm.typeof(state.value) === 'string') {
              const raw = vm.getString(state.value);
              if (raw.length <= 1800) {
                try { result = {value:JSON.parse(raw)}; } catch {}
              }
            }
          } finally { if (!state.notAPromise) state.value.dispose(); }
        } else if (state.type === 'rejected') state.error.dispose();
        else result = {error:'unfinished'};
      } finally { evaluated.value.dispose(); }
    }
  } finally {
    vm.dispose();
    rt.dispose();
  }
  return ticks > 2500 || Date.now() > deadline ? {error:'limit'} : result;
}

async function main() {
  const Q = await getQuickJS();
  const {revisions, jobs} = JSON.parse(fs.readFileSync(0, 'utf8'));
  process.stdout.write(JSON.stringify(jobs.map(([i,src]) => observe(Q, revisions[i],src))));
}
main().catch(() => { process.exitCode = 1; });
