'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {JsonFile} = require('./storage.cjs');
const {readTextFiles} = require('./files.cjs');
const {bridgePaths, installHarness, validateRun, listHarnesses, openHarnessLogin, launchTurn} = require('./bridge.cjs');

async function tempDir(context) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cognix-desktop-test-'));
  context.after(() => fs.rm(dir, {recursive:true, force:true}));
  return dir;
}

test('overlapping saves persist the most recent complete state across restarts', async t => {
  const filename = path.join(await tempDir(t), 'state.json');
  const state = new JsonFile(filename);
  assert.equal(await state.read(), null);
  const snapshots = Array.from({length:30}, (_, i) => ({messages:['对话 ' + i]}));
  await Promise.all(snapshots.map(snapshot => state.write(snapshot)));
  assert.deepEqual(await new JsonFile(filename).read(), snapshots.at(-1));
});

test('text attachment validation uses combined UTF-8 byte length and strips local paths', async t => {
  const dir = await tempDir(t);
  const a = path.join(dir, '测试.md');
  const b = path.join(dir, 'notes.txt');
  await fs.writeFile(a, '甲'.repeat(50000));
  await fs.writeFile(b, '附件');
  const files = await readTextFiles([a,b]);
  assert.deepEqual(files.map(f => f.name), ['测试.md','notes.txt']);
  assert.equal(files[1].text, '附件');
  await fs.writeFile(b, Buffer.alloc(120000, 65));
  await assert.rejects(readTextFiles([a,b]), /256 KiB/);
  await fs.writeFile(b, Buffer.from([0xff]));
  await assert.rejects(readTextFiles([b]), /UTF-8/);
});

test('unavailable native binary reports the bundled and local harnesses', async () => {
  const list = await listHarnesses({});
  assert.deepEqual(list.map(e => e.id), ['codex','gemini','qwen','stepcode','antigravity','zcode','deepseek','claude']);
  assert.ok(list.every(e => !e.available && e.detail));
  assert.ok(list.every(e => e.cognixInstalled === false && typeof e.openSource === 'boolean'));
  assert.ok(list.every(e => e.update.state === 'missing'));
});

test('renderer input cannot supply arbitrary CLI programs or switches', () => {
  const request = {runId:'run-1', harness:'gemini', prompt:'Review these files.'};
  validateRun({...request, model:'provider/model:2026-01'});
  validateRun({...request,harness:'zcode',model:'provider/model$medium'});
  assert.throws(() => validateRun({...request,harness:'powershell'}));
  assert.throws(() => validateRun({...request,model:'--help'}));
  assert.throws(() => validateRun({...request,model:'provider/model$medium'}));
});

test('interactive login only accepts a known provider and installed bridge', async () => {
  await assert.rejects(openHarnessLogin({}, 'cmd.exe', process.cwd()), /智能体/);
  await assert.rejects(openHarnessLogin({}, 'codex', process.cwd()), /Rust|终端/);
});

test('local installer uses host-selected paths and one concurrent provisioning process per agent', {
  skip:process.platform !== 'win32',
}, async t => {
  const dir = await tempDir(t);
  const config = bridgePaths(dir, true, path.join(dir, 'resources'), path.join(dir, 'user data'));
  const destination = config.env.COGNIX_USER_HARNESS_DIR;
  assert.equal(destination, path.join(dir, 'user data', 'harnesses'));
  assert.equal(config.installer, path.join(dir, 'resources', 'harnesses', 'provision-harness.ps1'));
  await fs.mkdir(path.dirname(config.installer), {recursive:true});
  await fs.mkdir(destination, {recursive:true});
  await fs.writeFile(config.installer, [
    'param([string]$Harness, [string]$Destination, [string]$BundledRoot)',
    '[IO.File]::AppendAllText((Join-Path $Destination "$Harness-attempts.txt"), "$Harness|$BundledRoot")',
  ].join('\r\n'));
  await assert.rejects(installHarness(config, 'user-supplied-cli'), /不支持/);
  const installing = installHarness(config, 'qwen');
  const repeat = installHarness(config, 'qwen');
  await Promise.all([installing, repeat, installHarness(config, 'stepcode')]);
  for (const id of ['qwen','stepcode'])
    assert.equal(await fs.readFile(path.join(destination, id+'-attempts.txt'), 'utf8'),
      id+'|' + config.env.COGNIX_HARNESS_DIR);
});

test('a bridge child receives the prompt via stdin and sends one terminal outcome', async t => {
  const cwd = await tempDir(t);
  const script = [
    "let input = ''; process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', text => input += text);",
    "process.stdin.on('end', () => {",
    "  const event = {type:'item.completed', item:{type:'agent_message',text:input}};",
    "  console.log(JSON.stringify({type:'record',line:JSON.stringify(event)}));",
    "  console.log(JSON.stringify({type:'done'}));",
    "});",
  ].join('\n');
  await fs.writeFile(path.join(cwd, 'run'), script);
  const events = [];
  const request = {runId:'abc', harness:'codex', prompt:'两段\n--不应成为参数'};
  const turn = launchTurn({executable:process.execPath,env:process.env}, request, cwd, e => events.push(e));
  await turn.closed;
  assert.deepEqual(events, [{type:'delta', text:request.prompt}, {type:'done'}]);
});

test('cancelling a live turn emits a single cancellation and closes the process', {timeout:15000}, async t => {
  const cwd = await tempDir(t);
  await fs.writeFile(path.join(cwd, 'run'), 'setInterval(() => {}, 1000);');
  const events = [];
  const turn = launchTurn({executable:process.execPath,env:process.env},
    {runId:'stop-test',harness:'codex',prompt:'Stop'}, cwd, e => events.push(e));
  await Promise.all([turn.stop(), turn.stop()]);
  assert.deepEqual(events, [{type:'cancelled'}]);
});
