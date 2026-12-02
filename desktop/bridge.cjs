'use strict';

const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const exec = promisify(execFile);

const harnesses = ['codex', 'gemini', 'qwen', 'stepcode'];

function bridgePaths(root, packaged, resources, userData) {
  const name = process.platform === 'win32' ? 'cognix-bridge.exe' : 'cognix-bridge';
  const candidates = packaged
    ? [path.join(resources, 'bin', name)]
    : ['release', 'debug'].map(profile => path.join(root, 'native', 'target', profile, name));
  const bundled = packaged ? path.join(resources, 'harnesses') : path.join(root, 'build', 'harnesses');
  return {
    executable: candidates.find(file => fs.existsSync(file)),
    installer: path.join(packaged ? bundled : path.join(root, 'scripts'), 'provision-harness.ps1'),
    env: { ...process.env, COGNIX_HARNESS_DIR: bundled,
      COGNIX_USER_HARNESS_DIR: path.join(userData, 'harnesses') },
  };
}

let activeInstall;

async function installHarness({installer, env}, id) {
  if (!['gemini', 'qwen', 'stepcode'].includes(id)) throw new Error('此智能体不支持应用内安装。');
  if (process.platform !== 'win32') throw new Error('应用内安装当前支持 Windows。');
  if (activeInstall) {
    if (activeInstall.id === id) return activeInstall.work;
    throw new Error('另一个智能体正在安装，请稍后再试。');
  }
  if (!fs.existsSync(installer)) throw new Error('未找到组件安装器，请重新安装 CogniX。');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32',
    'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', installer, '-Harness', id, '-Destination', env.COGNIX_USER_HARNESS_DIR,
    '-BundledRoot', env.COGNIX_HARNESS_DIR];
  const work = exec(powershell, args, {
    cwd:path.dirname(installer), env, windowsHide:true, timeout:15 * 60 * 1000, maxBuffer:4 * 1024 * 1024,
  }).then(() => undefined).catch(error => {
    if (error.killed) throw new Error('安装超时，请检查网络连接并重试。');
    const message = String(error.stderr || error.stdout || error.message).trim().slice(-2048);
    throw new Error('安装失败。' + message);
  }).finally(() => { activeInstall = undefined; });
  activeInstall = {id, work};
  return work;
}

async function listHarnesses({executable, env}) {
  try {
    if (!executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
    const { stdout } = await exec(executable, ['probe'], {
      env, windowsHide: true, timeout: 25000, maxBuffer: 512 * 1024,
    });
    const catalog = JSON.parse(stdout).harnesses;
    if (!Array.isArray(catalog)) throw new Error('Rust 桥接程序返回了无效的检测结果。');
    return harnesses.map(id => {
      const item = catalog.find(entry => entry.id === id);
      return {id, available: item?.available === true, detail: String(item?.detail || ''),
        version: String(item?.version || '')};
    });
  } catch (error) {
    return harnesses.map(id => ({id, available: false, detail: error.message}));
  }
}

async function openHarnessLogin({executable, env}, id, cwd) {
  if (!harnesses.includes(id)) throw new Error('未知的智能体。');
  if (process.platform !== 'win32') throw new Error('请在系统终端打开官方 CLI 并登录。');
  if (!executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
  // Rust connects the official CLI directly to its console. These pipes carry
  // only the bridge launch acknowledgement and startup diagnostics.
  const child = spawn(executable, ['login', '--harness', id], {
    cwd, env, detached:true, windowsHide:false, shell:false, stdio:['ignore','pipe','pipe'],
  });
  await new Promise((resolve, reject) => {
    let output = '';
    let diagnostic = '';
    let settled = false;
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      if (error) reject(error);
      else resolve();
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('打开官方 CLI 超时。'));
    }, 15000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', data => { diagnostic = (diagnostic + data).slice(-2048); });
    child.stdout.on('data', data => {
      output = (output + data).slice(-128);
      if (/^ready\r?\n/.test(output)) finish();
    });
    child.once('error', finish);
    child.once('close', () => finish(new Error(diagnostic.trim() || '未能打开官方 CLI。')));
  });
}

function validId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(value);
}

function validateRun(request) {
  if (!request || typeof request !== 'object' || !validId(request.runId) ||
      !harnesses.includes(request.harness)) throw new Error('运行参数无效。');
  if (typeof request.prompt !== 'string' || !request.prompt.trim() ||
      Buffer.byteLength(request.prompt) > 4 * 1024 * 1024) throw new Error('消息为空或超过 4 MB。');
  if (request.model != null && (typeof request.model !== 'string' ||
      (request.model && !/^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,255}$/.test(request.model)))) {
    throw new Error('模型标识无效。');
  }
  if (request.sessionId && !validId(request.sessionId)) throw new Error('会话标识无效。');
  if (request.cwd != null && typeof request.cwd !== 'string') throw new Error('工作目录无效。');
}

async function killTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode) return;
  try {
    if (process.platform === 'win32') {
      // The bridge binds itself to a kill-on-close job before spawning its CLI.
      if (!child.kill() && child.exitCode === null && !child.signalCode)
        throw new Error('无法停止 Rust 桥接进程。');
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch (error) {
    if (child.exitCode !== null || child.signalCode || error.code === 'ESRCH') return;
    throw error;
  }
}

// Each turn owns a process tree. Renderer events are terminal only after the
// process exits so a second run cannot accidentally reuse a live session.
function launchTurn(paths, request, cwd, emit) {
  validateRun(request);
  if (!paths.executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
  const args = ['run', '--harness', request.harness];
  if (request.model) args.push('--model', request.model);
  if (request.sessionId) args.push('--session', request.sessionId);
  const decode = require('../native/events.cjs').createDecoder(request.harness);
  const child = spawn(paths.executable, args, {cwd, env: paths.env, windowsHide: true,
    detached: process.platform !== 'win32', shell: false, stdio: ['pipe', 'pipe', 'pipe']});
  let diagnostic = '';
  let failure = '';
  let sawDone = false;
  let stopping = false;
  let stopPromise;
  const lines = readline.createInterface({input: child.stdout, crlfDelay: Infinity});
  lines.on('line', line => {
    if (!line || stopping || failure) return;
    try {
      for (const event of decode(JSON.parse(line))) {
        if (event.type === 'done') sawDone = true;
        else if (event.type === 'error') failure = String(event.text || '运行失败。');
        else if (event.type === 'text' && typeof event.text === 'string') emit({type:'delta', text:event.text});
        else if (event.type === 'activity' && typeof event.text === 'string') emit({type:'status', text:event.text});
        else if (event.type === 'session' && validId(event.id)) emit({type:'session', sessionId:event.id});
        else throw new Error('未知的桥接事件。');
      }
    } catch (error) {
      failure = '无法读取 Rust 桥接事件：' + error.message;
      killTree(child).catch(() => {});
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { diagnostic = (diagnostic + data).slice(-4096); });
  child.once('error', error => { failure = error.message; });
  child.stdin.on('error', error => {
    if (error.code !== 'EPIPE') failure = error.message;
  });
  const closed = new Promise(resolve => {
    child.once('close', code => {
      if (stopping) emit({type:'cancelled'});
      else if (failure || code !== 0 || !sawDone) {
        emit({type:'error', message:failure || diagnostic.trim() || 'Rust 桥接进程异常结束。'});
      } else emit({type:'done'});
      resolve();
    });
  });
  child.stdin.end(request.prompt, 'utf8');
  return {
    closed,
    stop() {
      if (stopPromise) return stopPromise;
      stopping = true;
      stopPromise = killTree(child).then(() => closed).catch(error => {
        stopping = false;
        stopPromise = undefined;
        throw error;
      });
      return stopPromise;
    },
  };
}

module.exports = {bridgePaths, installHarness, listHarnesses, openHarnessLogin, launchTurn, validateRun};
