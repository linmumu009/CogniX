'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {EventEmitter} = require('node:events');
const releases = require('./harness-releases.json');
const target = process.platform === 'darwin' ? 'darwin-'+process.arch : 'windows-x64';
function catalogVersion(id,missing=false) {
  const row = releases[id];
  if (missing && row.initial) return row.initial.version;
  return (process.platform === 'darwin' ? row.macos : row).version;
}

const runs = new Map();
const inspections = new Set();
const maintenance = new Map();
let relocation, cleaningHistory = false;
const results = new Map();
const progress = new EventEmitter();
let revision = 0;

function maintenanceState() {
  const activeIds = relocation ? ['storage'] : [...maintenance.keys()];
  return {revision,activeId:activeIds[0],activeIds,operations:[...results.values()]};
}

// Keep new CLI processes, updates and relocation out of the short file move.
async function withIdleHarnesses(work) {
  requireIdleStorage();
  // A startup model/quota probe can outlive the initial settings render.
  // Drain only those short reads. New work must win over a waiting cleanup.
  if (inspections.size) {
    await Promise.allSettled(inspections);
    requireIdleStorage();
  }
  if (maintenance.size || runs.size) throw new Error('请等智能体结束运行或更新，并关闭 CLI 登录窗口后再清理会话。');
  cleaningHistory = true;
  try { return await work(); } finally { cleaningHistory = false; }
}

function requireIdleStorage() {
  if (cleaningHistory) throw new Error('正在整理原生会话，请稍后重试。');
  if (relocation) throw new Error('正在迁移智能体，请稍后重试。');
}

function relocateHarnesses(work) {
  requireIdleStorage();
  const busy='智能体正在使用或更新，请等任务结束并关闭 CLI 登录窗口后重试。';
  if (maintenance.size || (runs.size && !inspections.size)) throw new Error(busy);
  // A model list or quota read can still be finishing just after startup.
  // Drain these short probes, without waiting on a live chat or sign-in.
  relocation = Promise.allSettled(inspections).then(() => {
    if (runs.size) throw new Error(busy);
    return work();
  }).finally(() => {
    relocation = undefined;
    revision++; progress.emit('change',maintenanceState());
  });
  revision++; progress.emit('change',maintenanceState());
  return relocation;
}

async function inspectHarness(id,work) {
  if (relocation) await relocation.catch(()=>{});
  const reading=withHarnessInUse(id,work);
  inspections.add(reading);
  try { return await reading; } finally { inspections.delete(reading); }
}

function acquireHarness(id) {
  requireIdleStorage();
  if (maintenance.has(id)) throw new Error('此智能体正在安装或恢复，请稍后重试。');
  runs.set(id,(runs.get(id) || 0) + 1);
  return () => {
    const count = runs.get(id) - 1;
    if (count) runs.set(id,count);
    else runs.delete(id);
  };
}

async function withHarnessInUse(id, work) {
  const release = acquireHarness(id);
  try { return await work(); } finally { release(); }
}

function maintain(id, action, work, version) {
  requireIdleStorage();
  const current = maintenance.get(id);
  if (current) {
    if (current.action === action && current.version === version) return current.work;
    throw new Error('此智能体正在安装或恢复，请稍后再试。');
  }
  if (runs.has(id)) throw new Error('此智能体正在运行，请等任务结束或停止后再更新。');
  function report(update) {
    results.set(id,{id,action,...update});
    revision++;
    progress.emit('change',maintenanceState());
  }
  const promise = Promise.resolve().then(() => work(report)).then(value => {
    maintenance.delete(id);
    report({phase:'done'});
    return value;
  },error => {
    maintenance.delete(id);
    report({phase:'failed',error:error?.message || String(error)});
    throw error;
  });
  maintenance.set(id,{action,version,work:promise});
  report({phase:action==='rollback' ? 'restoring' : 'preparing'});
  return promise;
}

function parseInstallerProgress(line) {
  const phase = /^COGNIX_PROGRESS (verifying|installing|starting)$/.exec(line);
  if (phase) return {phase:phase[1]};
  const match = /^COGNIX_PROGRESS download (\d+) (\d+)$/.exec(line);
  if (!match) return;
  const received=Number(match[1]), total=Number(match[2]);
  if (Number.isSafeInteger(received) && Number.isSafeInteger(total) && (!total || received<=total))
    return {phase:'download',received,total};
}

function compareVersion(actual, target) {
  const parse = v => /^(\d+)\.(\d+)\.(\d+)(?:-([a-zA-Z0-9.-]+))?(?:\+.*)?$/.exec(v);
  const a=parse(actual), b=parse(target);
  if (!a || !b) return null;
  for (let i=1;i<=3;i++) if (+a[i]!==+b[i]) return Math.sign(+a[i]-b[i]);
  if (!a[4] || !b[4]) return Number(!a[4])-Number(!b[4]);
  const left=a[4].split('.'), right=b[4].split('.');
  for (let i=0;i<Math.min(left.length,right.length);i++) {
    const x=left[i], y=right[i];
    if (x===y) continue;
    const numeric=/^\d+$/;
    if (numeric.test(x) && numeric.test(y)) return BigInt(x)<BigInt(y) ? -1 : 1;
    if (numeric.test(x)!==numeric.test(y)) return numeric.test(x) ? -1 : 1;
    return x<y ? -1 : 1;
  }
  return Math.sign(left.length-right.length);
}

async function metadata(file) {
  try {
    if ((await fs.stat(file)).size > 512 * 1024) return;
    return JSON.parse(await fs.readFile(file,'utf8'));
  } catch { return undefined; }
}

function externalIdentity(value) {
  return Boolean(value && ['bundle','npm','path'].includes(value.kind) && typeof value.version === 'string'
    && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(value.version)
    && typeof value.location === 'string' && path.isAbsolute(value.location));
}

function sameExternal(expected, actual) {
  return externalIdentity(expected) && externalIdentity(actual) && expected.kind === actual.kind &&
    expected.version === actual.version && (process.platform === 'win32'
      ? expected.location.toLowerCase() === actual.location.toLowerCase() : expected.location === actual.location);
}

async function describeUpdate(item, env) {
  const targetVersion = catalogVersion(item.id,!item.available && !item.source && !item.version);
  const cmp = compareVersion(item.version,targetVersion);
  const state = !item.available ? (item.source ? 'incompatible' : 'missing') : cmp === null ? 'unknown' :
    cmp < 0 ? 'update' : cmp > 0 ? 'newer' : 'current';
  let releaseVersion;
  let channel = (item.version || targetVersion)?.includes('-') ? 'preview' : 'stable';
  let canRollback = false, previousVersion = '', external = null, unconfirmedExternal = false;
  if (item.source === '上一个受管版本') { canRollback = true; previousVersion = item.version; }
  if (env?.COGNIX_USER_HARNESS_DIR && ['已安装到 CogniX','重装前的受管版本'].includes(item.source)) {
    const directory = env.COGNIX_USER_HARNESS_DIR;
    const [old, active] = await Promise.all([
      metadata(path.join(directory,'.previous-'+item.id,'distribution.json')),
      metadata(path.join(directory,(item.source === '重装前的受管版本' ? '.repair-' : '')+item.id,'distribution.json')),
    ]);
    if (active?.id === item.id && active.version === item.version && active.channel) {
      channel = active.channel === 'preview' ? 'preview' : 'stable';
      releaseVersion=active.releaseVersion;
    }
    if (old?.id === item.id && typeof old.version === 'string') {
      canRollback = true; previousVersion = old.version;
    } else if (active?.id === item.id && active.externalFallback) {
      if (externalIdentity(active.externalFallback)) {
        canRollback = true;
        external = active.externalFallback;
      } else unconfirmedExternal = active.externalFallback === true;
    }
  }
  return {state,channel,releaseVersion,targetVersion,canRollback,previousVersion,external,unconfirmedExternal};
}

module.exports = {withIdleHarnesses,inspectHarness,relocateHarnesses,waitForRelocation:() => relocation?.catch(()=>{}),acquireHarness,withHarnessInUse,maintain,describeUpdate,releases,externalIdentity,sameExternal,maintenanceState,progress,parseInstallerProgress,compareVersion,target,catalogVersion};
