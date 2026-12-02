'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');

const exe = process.platform === 'win32' ? '.exe' : '';
const bridge = path.join(__dirname, 'target', 'release', 'cognix-bridge' + exe);

function installFixture(t, script) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cognix-native-'));
  t.after(async () => {
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  });
  fs.mkdirSync(path.join(root, 'launchers'));
  fs.copyFileSync(process.execPath, path.join(root, 'node' + exe));
  fs.writeFileSync(path.join(root, 'launchers', 'codex.cjs'), script, 'utf8');
  return { cwd: root, env: { ...process.env, COGNIX_HARNESS_DIR: root, COGNIX_USER_HARNESS_DIR: "" }, windowsHide: true };
}

test('Rust forwards Unicode stdin and explicit model/session to the bundled CLI in the requested workspace', t => {
  const launch = installFixture(t, `
    let prompt = '';
    process.stdin.setEncoding('utf8').on('data', chunk => prompt += chunk).on('end', () => {
      console.log(JSON.stringify({ prompt, cwd: process.cwd(), args: process.argv.slice(2) }));
    });`);
  const prompt = '保留空格、双引号 "text" 与换行\nsecond line';
  const result = spawnSync(bridge, ['run','--harness','codex','--model','a/b','--session','abc-123'],
    { ...launch, input: prompt, encoding: 'utf8', timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout);
  const frames = result.stdout.trim().split(/\r?\n/).map(JSON.parse);
  assert.deepEqual(frames.map(e => e.type), ['record', 'done']);
  const data = JSON.parse(frames[0].line);
  assert.equal(data.prompt, prompt);
  assert.equal(fs.realpathSync(data.cwd), fs.realpathSync(launch.cwd));
  assert.deepEqual(data.args, ['exec','resume','--json','--skip-git-repo-check','--model','a/b','abc-123','-']);
});

test('terminating the Windows bridge also terminates its CLI and grandchild', { skip: process.platform !== 'win32', timeout: 16000 }, async t => {
  const launch = installFixture(t, `
    const {spawn} = require('node:child_process');
    const child = spawn(process.execPath,['-e','setInterval(()=>{}, 60000)'],{stdio:'ignore',windowsHide:true});
    child.once('spawn', () => console.log(JSON.stringify({cli:process.pid,worker:child.pid})));
    setInterval(()=>{}, 60000);`);
  const proc = spawn(bridge, ['run','--harness','codex'], { ...launch, stdio: ['pipe','pipe','pipe'] });
  proc.stdin.end('task');
  t.after(() => { if (proc.exitCode === null) proc.kill(); });
  const lines = createInterface({ input: proc.stdout });
  const [line] = await once(lines, 'line');
  const pids = Object.values(JSON.parse(JSON.parse(line).line));
  const exit = once(proc, 'exit');
  proc.kill();
  await exit;
  const live = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code !== 'ESRCH') throw error; return false; }
  };
  for (let i = 0; i < 40 && pids.some(live); i++) await wait(100);
  assert.deepEqual(pids.filter(live), []);
});

test('detached Windows login confirms spawn and gives the provider a real terminal', { skip: process.platform !== 'win32', timeout: 10000 }, async t => {
  const launch = installFixture(t, `
    require('node:fs').writeFileSync('observed.json', JSON.stringify({
      args: process.argv.slice(2), stdin: process.stdin.isTTY, stdout: process.stdout.isTTY, stderr: process.stderr.isTTY
    }));`);
  const proc = spawn(bridge, ['login', '--harness', 'codex'], {
    ...launch, detached: true, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  proc.stdout.on('data', chunk => out += chunk);
  proc.stderr.on('data', chunk => err += chunk);
  const [status] = await once(proc, 'close');
  assert.equal(status, 0, err);
  assert.equal(out.trim(), 'ready');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(launch.cwd, 'observed.json'))),
    { args: ['login'], stdin: true, stdout: true, stderr: true });
});

test('a per-ID user install overrides the packaged CLI and reuses the packaged Node runtime', t => {
  const packaged = 'console.log(JSON.stringify({from:"package"}))';
  const launch = installFixture(t, packaged);
  const user = path.join(launch.cwd, 'user-library');
  const entry = path.join(user, 'codex');
  fs.mkdirSync(entry, {recursive:true});
  fs.writeFileSync(path.join(entry, 'launch.cjs'), 'console.log(JSON.stringify({from:"user"}))');
  launch.env.COGNIX_USER_HARNESS_DIR = user;
  launch.env.PATH = ''; // Only the managed runtimes are available.
  function run() {
    const result = spawnSync(bridge, ['run','--harness','codex'],
      {...launch, input:'test', encoding:'utf8', timeout:10000});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout);
    return JSON.parse(JSON.parse(result.stdout.split(/\r?\n/)[0]).line).from;
  }
  const probe = spawnSync(bridge, ['probe'], {...launch, encoding:'utf8', timeout:10000});
  assert.equal(probe.status, 0, probe.stdout);
  const installed = JSON.parse(probe.stdout).harnesses.find(item => item.id === 'codex');
  assert.deepEqual(installed, {id:'codex', available:true, detail:'已安装到 CogniX'});
  assert.equal(run(), 'user');
  fs.unlinkSync(path.join(entry, 'launch.cjs'));
  assert.equal(run(), 'package');
});
