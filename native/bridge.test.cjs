'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { launchTurn } = require('../desktop/bridge.cjs');

const exe = process.platform === 'win32' ? '.exe' : '';
const bridge = process.env.COGNIX_VERIFY_BRIDGE_EXE || path.join(__dirname, 'target', 'release', 'cognix-bridge' + exe);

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

test('on-demand packages ignore leftover bundles and PATH but use an existing managed installation',t=>{
  const launch=installFixture(t,"console.log('codex-cli 0.117.0')");
  const dir=launch.cwd, user=path.join(dir,'managed');
  fs.writeFileSync(path.join(dir,'.on-demand'),'');
  fs.copyFileSync(process.execPath,path.join(dir,'codex'+exe));
  launch.env.COGNIX_USER_HARNESS_DIR=user;
  launch.env.PATH=dir;
  const probe=()=>JSON.parse(spawnSync(bridge,['codex-info'],{...launch,encoding:'utf8'}).stdout);
  assert.equal(probe().available,false);
  fs.mkdirSync(path.join(user,'codex'),{recursive:true});
  fs.copyFileSync(path.join(dir,'launchers','codex.cjs'),path.join(user,'codex','launch.cjs'));
  assert.equal(probe().detail,'已安装到 CogniX');
});

function isLive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code !== 'ESRCH') throw error; return false; }
}

const processTree = `
  const fs = require('node:fs');
  const {spawn} = require('node:child_process');
  const [role,bridge,cli] = process.argv.slice(2);
  if (role === '--version') {console.log('codex-cli 0.117.0');return;}
  const fork = args => spawn(process.execPath,[__filename,...args],{stdio:'ignore',windowsHide:true});
  if (role === 'leaf') {
    fs.writeFileSync('tree.tmp',JSON.stringify({bridge:Number(bridge),cli:Number(cli),worker:process.ppid,leaf:process.pid}));
    fs.renameSync('tree.tmp','tree.json');
  } else if (role === 'worker') fork(['leaf',bridge,cli]);
  else fork(['worker',process.ppid,process.pid]);
  setInterval(()=>{},60000);`;

for (const [transport,cancel] of [['exec',true],['exec',false],['app-server',true],['app-server',false]]) {
  test(`Windows ${transport} reclaims the full task tree after ${cancel ? 'desktop cancellation' : 'unexpected bridge exit'}`,
    {skip:process.platform !== 'win32',timeout:25000},async t => {
      const {cwd,env} = installFixture(t,processTree);
      const events = [];
      const turn = launchTurn({executable:bridge,env,interactiveCodex:transport==='app-server'},
        {chatId:'task-tree',runId:'task-tree',harness:'codex',prompt:'Wait for cancellation'},cwd,event=>events.push(event));
      let pids;
      try {
        const report = path.join(cwd,'tree.json');
        for (let retry=0;retry<100 && !fs.existsSync(report) && !events.length;retry++) await wait(100);
        assert.ok(fs.existsSync(report),JSON.stringify(events));
        pids = JSON.parse(fs.readFileSync(report,'utf8'));
        const all = Object.values(pids);
        assert.ok(all.every(pid=>Number.isSafeInteger(pid) && pid>0));
        assert.equal(new Set(all).size,4);
        assert.ok(all.every(isLive),'all four fixture processes must be alive before interruption');
        if (cancel) await Promise.all([turn.stop(),turn.stop()]);
        else process.kill(pids.bridge);
        await turn.closed;
        for (let retry=0;retry<50 && all.some(isLive);retry++) await wait(100);
        assert.deepEqual(all.filter(isLive),[],'bridge teardown left running descendants');
        assert.deepEqual(events.filter(event=>['done','error','cancelled'].includes(event.type)).map(event=>event.type),
          [cancel ? 'cancelled' : 'error']);
        t.diagnostic(`bridge, CLI, worker and leaf exited; terminal event ${events.at(-1).type}`);
      } finally {
        await turn.stop().catch(()=>{});
        // A failed job regression must still shut down the processes created by this fixture.
        if (pids) for (const pid of Object.values(pids).reverse()) if (isLive(pid)) process.kill(pid);
      }
    });
}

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
  fs.writeFileSync(path.join(entry, 'launch.cjs'), 'console.log(process.argv.includes("--version") ? "codex-cli 0.117.0" : JSON.stringify({from:"user"}))');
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
  assert.deepEqual(installed, {id:'codex', available:true, detail:'已安装到 CogniX',version:'0.117.0'});
  assert.equal(run(), 'user');
  fs.unlinkSync(path.join(entry, 'launch.cjs'));
  assert.equal(run(), 'package');
});

test('Antigravity and ZCode use only the managed executable and their own credentials directories', {
  skip:process.platform !== 'win32',
}, t => {
  const launch = installFixture(t,'');
  const user = path.join(launch.cwd,'managed');
  const otherHome = path.join(launch.cwd,'outside');
  fs.mkdirSync(otherHome);
  for (const name of ['agy.exe','zcode.exe']) fs.copyFileSync(process.execPath,path.join(otherHome,name));
  Object.assign(launch.env,{COGNIX_USER_HARNESS_DIR:user,PATH:otherHome,USERPROFILE:otherHome,HOME:otherHome,
    COGNIX_AGY_PATH:path.join(otherHome,'agy.exe'),COGNIX_ZCODE_PATH:path.join(otherHome,'zcode.exe'),
    GEMINI_HOME:otherHome,AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'0',ZCODE_DATA_BASE_DIR:otherHome,
    ZCODE_PERSONAL_PROVIDER_CONFIG_FILE:path.join(otherHome,'existing-config.json')});
  for (const id of ['antigravity','zcode']) {
    // Simulate someone copying an opt-in distribution next to an older app.
    const stale = path.join(launch.env.COGNIX_HARNESS_DIR,id);
    fs.mkdirSync(stale);
    fs.writeFileSync(path.join(stale,'distribution.json'),JSON.stringify({id,version:'0.0.1'}));
    if (id === 'antigravity') fs.copyFileSync(process.execPath,path.join(stale,'antigravity.exe'));
    else {
      for (const file of ['resources/glm/zcode.cjs','resources/config/provider/zcode-builtin.json']) {
        fs.mkdirSync(path.dirname(path.join(stale,file)),{recursive:true});
        fs.writeFileSync(path.join(stale,file),'{}');
      }
    }
    // Exercise both legacy discovery and a desktop with a relocated runtime.
    if (id==='zcode') launch.env.COGNIX_HARNESS_PROFILE_DIR=path.join(launch.cwd,'profile','harnesses','.profiles');
    const home = path.join(launch.env.COGNIX_HARNESS_PROFILE_DIR || path.join(user,'.profiles'),id);
    const absent = spawnSync(bridge,[id+'-info'],{...launch,encoding:'utf8',timeout:10000});
    assert.equal(absent.status,0,absent.stderr);
    const item = JSON.parse(absent.stdout);
    assert.equal(item.available,false);
    assert.match(item.detail,/CogniX 专用 CLI/);
    assert.equal(item.source,undefined);
    assert.equal(fs.existsSync(home),false,'probe must not create an opt-in profile for a fresh user');
    const candidate = path.join(user,id);
    fs.mkdirSync(candidate,{recursive:true});
    fs.writeFileSync(path.join(candidate,'distribution.json'),JSON.stringify({id,version:'0.0.1'}));
    const code = `const {HOME,USERPROFILE,APPDATA,GEMINI_HOME,AGY_CLI_FORCE_FILE_TOKEN_STORAGE,AGY_CLI_DISABLE_AUTO_UPDATE,
      ZCODE_DATA_BASE_DIR,ZCODE_BUILTIN_PROVIDER_CONFIG_FILE,ZCODE_PERSONAL_PROVIDER_CONFIG_FILE}=process.env;
      console.log(JSON.stringify({HOME,USERPROFILE,APPDATA,GEMINI_HOME,AGY_CLI_FORCE_FILE_TOKEN_STORAGE,AGY_CLI_DISABLE_AUTO_UPDATE,
      ZCODE_DATA_BASE_DIR,ZCODE_BUILTIN_PROVIDER_CONFIG_FILE,ZCODE_PERSONAL_PROVIDER_CONFIG_FILE}));`;
    const provider = path.join(candidate,'resources','config','provider','zcode-builtin.json');
    if (id === 'zcode') {
      fs.mkdirSync(path.dirname(provider),{recursive:true});
      fs.writeFileSync(provider,'{}');
      const script = path.join(candidate,'resources','glm','zcode.cjs');
      fs.mkdirSync(path.dirname(script),{recursive:true});
      fs.writeFileSync(script,code);
    } else {
      fs.copyFileSync(process.execPath,path.join(candidate,'antigravity.exe'));
      fs.writeFileSync(path.join(launch.cwd,'acp'),code);
    }
    const protocol = id === 'zcode' ? 'zcode-app-server' : 'antigravity-acp';
    fs.mkdirSync(home,{recursive:true});
    fs.writeFileSync(path.join(home,'account-and-session-sentinel'),'prior profile');
    const turn = spawnSync(bridge,[protocol],{...launch,encoding:'utf8',timeout:10000});
    assert.equal(turn.status,0,turn.stderr);
    assert.equal(fs.readFileSync(path.join(home,'account-and-session-sentinel'),'utf8'),'prior profile');
    const runtime = id === 'zcode' ? {ZCODE_DATA_BASE_DIR:home,ZCODE_BUILTIN_PROVIDER_CONFIG_FILE:provider} :
      {AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'1',AGY_CLI_DISABLE_AUTO_UPDATE:'true'};
    const actual = JSON.parse(turn.stdout);
    if (actual.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE)
      actual.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = path.normalize(actual.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE);
    assert.deepEqual(actual,{HOME:home,USERPROFILE:home,APPDATA:home,...runtime});
    if (id==='zcode') assert.equal(fs.existsSync(path.join(user,'.profiles',id)),false);
  }
});
