'use strict';

// The candidate runs in WebAssembly QuickJS with no host functions or native
// require. Each case has its own runtime. The parent process owns all files.
const {getQuickJS} = require('quickjs-emscripten');
const {readFileSync} = require('node:fs');

function guest(sources, body) {
  let serial = 0;
  const modules = Object.create(null);
  const allowed = Object.keys(sources);
  const Module = Function;
  function load(key) {
    if (key === 'node:crypto') return {randomUUID:()=> 'local-' + (++serial)};
    if (key.startsWith('./')) key = key.slice(2);
    if (!allowed.includes(key)) throw new Error('not a workspace module');
    if (modules[key]) return modules[key].exports;
    const module = modules[key] = {exports:{}};
    new Module('module','exports','require',sources[key])(module,module.exports,load);
    return module.exports;
  }
  function same(a,b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== b.length)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every(k => Object.prototype.hasOwnProperty.call(b,k) && same(a[k],b[k]));
  }
  function rejects(f) { try { f(); return false; } catch { return true; } }
  const test = new Module('load','same','rejects','return (async()=>{'+body+'\n})()');
  return test(load,same,rejects);
}

function one(Q, files, body) {
  const rt = Q.newRuntime();
  rt.setMemoryLimit(24 * 1024 * 1024);
  rt.setMaxStackSize(512 * 1024);
  let ticks = 0;
  const deadline = Date.now() + 800;
  rt.setInterruptHandler(()=> ++ticks > 2500 || Date.now() > deadline);
  const vm = rt.newContext();
  let status = 'exception';
  try {
    const code = '('+guest.toString()+')('+JSON.stringify(files)+','+JSON.stringify(body)+')';
    const result = vm.evalCode(code, 'test.js', {type:'global'});
    if (result.error) {
      result.error.dispose();
    } else {
      try {
        const jobs = rt.executePendingJobs(256);
        if (jobs.error) jobs.error.dispose();
        const state = vm.getPromiseState(result.value);
        if (state.type === 'fulfilled') {
          try { status = vm.eq(state.value, vm.true) ? 'pass' : 'mismatch'; }
          finally { if (!state.notAPromise) state.value.dispose(); }
        } else if (state.type === 'rejected') state.error.dispose();
        else status = 'unfinished';
      } finally { result.value.dispose(); }
    }
  } finally {
    vm.dispose();
    rt.dispose();
  }
  return ticks > 2500 || Date.now() > deadline ? 'limit' : status;
}
async function main() {
  const {files, cases} = JSON.parse(readFileSync(0,'utf8'));
  const Q = await getQuickJS();
  const out = cases.map(source => one(Q, files, source));
  process.stdout.write(JSON.stringify(out));
}
main().catch(()=>{ process.exitCode=1; });
