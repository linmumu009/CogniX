'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {promisify} = require('node:util');
const {setTimeout:delay} = require('node:timers/promises');
const {bridgePaths, openHarnessLogin, installHarness} = require('../desktop/bridge.cjs');
const exec = promisify(execFile);
const root = path.resolve(__dirname,'..');
const system = path.join(process.env.SystemRoot,'System32');
const ps = path.join(system,'WindowsPowerShell','v1.0','powershell.exe');
const portable = process.env.COGNIX_REVIEW_EXE;

function pathsFor(profile) {
  const resources = portable ? path.join(path.dirname(path.resolve(portable)),'resources') : '';
  const paths = bridgePaths(root,Boolean(resources),resources,profile);
  const env = {};
  for (const key of ['SystemRoot','WINDIR','OS','ComSpec','PROCESSOR_ARCHITECTURE','PATHEXT','NUMBER_OF_PROCESSORS']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  paths.env = {...env, PATH:system, HOME:profile, USERPROFILE:profile, APPDATA:profile, LOCALAPPDATA:profile,
    TEMP:profile, TMP:profile, QWEN_HOME:path.join(profile,'.qwen'), CODEX_HOME:path.join(profile,'.codex'),
    GEMINI_CLI_HOME:profile, STEP_CODING_AGENT_DIR:path.join(profile,'.stepcode'),
    COGNIX_USER_HARNESS_DIR:path.join(profile,'harnesses'), COGNIX_HARNESS_DIR:path.join(profile,'resources','harnesses'),
    HTTPS_PROXY:'http://127.0.0.1:1', HTTP_PROXY:'http://127.0.0.1:1'};
  if (portable) paths.env.COGNIX_REVIEW_EXE=path.resolve(portable);
  return paths;
}

async function worker(action,profile) {
  const paths = pathsFor(profile);
  if (action === 'open') return openHarnessLogin(paths,'qwen',path.join(profile,'project'));
  if (action === 'rollback') return installHarness(paths,'qwen',action);
  const blocked = action.slice('blocked-'.length);
  await assert.rejects(installHarness(paths,'qwen',blocked), /官方登录窗口/);
}

async function waitFor(action) {
  const end = Date.now()+15000;
  do { const result = await action(); if (result) return result; await delay(150); } while (Date.now()<end);
  throw new Error('Timed out waiting for the isolated official login process');
}

async function verify() {
  assert.equal(process.platform,'win32');
  const runtime = path.resolve(process.env.COGNIX_VERIFY_QWEN_DIR || path.join(root,'build','provider-test-harnesses'),'qwen');
  const version = JSON.parse(await fs.readFile(path.join(runtime,'distribution.json'),'utf8'));
  const source = path.join(runtime,'launch.cjs');
  await fs.access(source);
  const profile = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-login-lock-'));
  const paths = pathsFor(profile);
  const managed = paths.env.COGNIX_USER_HARNESS_DIR, bundled = paths.env.COGNIX_HARNESS_DIR;
  const cwd = path.join(profile,'project'), active = path.join(managed,'qwen'), previous = path.join(managed,'.previous-qwen');
  const marker = path.join(profile,'foreground.json');
  const args = {windowsHide:true,timeout:60000,cwd,env:paths.env};
  const run = action => exec(process.execPath,[__filename,action,profile],args);
  const kill = pid => exec(path.join(system,'taskkill.exe'),['/PID',String(pid),'/T','/F'],{windowsHide:true}).catch(()=>{});
  let cliPid, bridgePid, shortcut;
  try {
    await Promise.all([cwd,active,previous,bundled,path.join(profile,'resources','bin')].map(dir=>fs.mkdir(dir,{recursive:true})));
    await fs.copyFile(paths.executable,path.join(profile,'resources','bin','cognix-bridge.exe'));
    const launcher=portable ? path.join(path.dirname(paths.installer),'login.ps1') : path.join(root,'scripts','harness-login.ps1');
    await fs.copyFile(launcher,path.join(bundled,'login.ps1'));
    await fs.copyFile(process.execPath,path.join(bundled,'node.exe'));
    await fs.writeFile(path.join(active,'distribution.json'),JSON.stringify(version));
    await fs.writeFile(path.join(previous,'distribution.json'),JSON.stringify({id:'qwen',version:'0.0.1'}));
    await fs.writeFile(path.join(previous,'launch.cjs'),"console.log('0.0.1')\n");
    // Record only the owning PIDs and isolated cwd, then execute the unmodified
    // official launcher, which starts the actual Qwen TUI in its own child.
    await fs.writeFile(path.join(active,'launch.cjs'),
      "if (!process.argv.slice(2).length) require('fs').writeFileSync("+JSON.stringify(marker)+
      ",JSON.stringify({cli:process.pid,bridge:process.ppid,cwd:process.cwd()}));\nrequire("+JSON.stringify(source)+");\n");

    for (const entry of ['desktop','powershell']) {
      await fs.rm(marker,{force:true});
      if (entry==='desktop') await run('open'); // The first desktop host has completely exited.
      else {
        shortcut = exec(ps,['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(bundled,'login.ps1'),'qwen'],args)
          .then(()=>{},()=>{}); // Forced termination in teardown is expected.
      }
      const ids = await waitFor(async () => {
        try { return JSON.parse(await fs.readFile(marker,'utf8')); } catch { return null; }
      });
      cliPid=ids.cli; bridgePid=ids.bridge;
      assert.equal(path.resolve(ids.cwd).toLowerCase(),path.resolve(cwd).toLowerCase());
      assert.ok(Number.isSafeInteger(cliPid) && cliPid>0 && Number.isSafeInteger(bridgePid) && bridgePid>0);
      // Verify the real publisher program is a live child of the discovered launcher.
      await waitFor(async()=> {
        const {stdout} = await exec(ps,['-NoProfile','-Command',
          'Get-CimInstance Win32_Process -Filter "ParentProcessId = '+cliPid+'" | Select-Object -ExpandProperty CommandLine'],args);
        return stdout.includes('cli-entry.js');
      });
      await Promise.all([run('blocked-update'),run('blocked-rollback')]);
      if (entry==='desktop') {
        process.kill(bridgePid); // A supervisor crash must not release a live foreground CLI.
        bridgePid=undefined;
        await run('blocked-rollback');
      }
      await kill(cliPid); cliPid=undefined;
      if (shortcut) { await shortcut; shortcut=null; }
      bridgePid=undefined;
      assert.ok((await fs.stat(path.join(managed,'.install-qwen.lock'))).isFile());
    }
    await run('rollback');
    assert.equal(JSON.parse(await fs.readFile(path.join(active,'distribution.json'),'utf8')).version,'0.0.1');
    console.log('Qwen Code '+version.version+' Windows login: desktop restart, supervisor crash, PowerShell shortcut, blocked update/rollback, and recovery passed.');
  } finally {
    if (cliPid) await kill(cliPid);
    if (bridgePid) await kill(bridgePid);
    if (shortcut) await shortcut;
    await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

(process.argv[2] ? worker(process.argv[2],process.argv[3]) : verify()).catch(error => {
  console.error(error.message);process.exitCode=1;
});
