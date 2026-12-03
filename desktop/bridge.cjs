'use strict';

const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const {imageDelivery} = require('../renderer/conversation.js');
const {providerEnvironment} = require('./provider-runtime.cjs');
const {checkAccountRoute, launchChatGPTTurn} = require('./chatgpt-turn.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');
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
    imageDirectory: path.join(userData, 'turn-images'),
    providerDirectory: path.join(userData, 'provider-sessions'),
    installer: path.join(packaged ? bundled : path.join(root, 'scripts'), 'provision-harness.ps1'),
    env: { ...process.env, COGNIX_HARNESS_DIR: bundled,
      COGNIX_USER_HARNESS_DIR: path.join(userData, 'harnesses') },
  };
}

// The local Codex catalog describes model modalities independently of the CLI
// accepting --image. An absent catalog or unknown model leaves support unknown.
function codexImageModels(env) {
  try {
    const filename = path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    if (fs.statSync(filename).size > 8 * 1024 * 1024) return {};
    const {models} = JSON.parse(fs.readFileSync(filename, 'utf8'));
    return Object.fromEntries(models.filter(m => typeof m?.slug === 'string' &&
      Array.isArray(m.input_modalities) && m.input_modalities.length)
      .map(m => [m.slug, m.input_modalities.includes('image')]));
  } catch { return {}; }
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

async function installationVersion(item) {
  let version = item?.version || '';
  if (item?.versionManifest) {
    try {
      const stat = await fs.promises.stat(item.versionManifest);
      if (stat.isFile() && stat.size <= 512 * 1024) {
        const metadata = JSON.parse(await fs.promises.readFile(item.versionManifest,'utf8'));
        if (path.basename(item.versionManifest) === 'package.json' || metadata.id === item.id) version = metadata.version;
      }
    } catch { /* Unknown versions keep the existing CLI route. */ }
  }
  return typeof version === 'string' && version.length <= 100 && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version) ? version : '';
}

async function supportsInteractiveCodex(paths) {
  try {
    const env = {...paths.env};
    delete env.COGNIX_MODEL_API_KEY;
    delete env.ACCESS_TOKEN;
    const {stdout} = await exec(paths.executable,['codex-info'],{env,windowsHide:true,timeout:6500,maxBuffer:16384});
    const item = JSON.parse(stdout);
    return item.available && await installationVersion(item) === '0.117.0';
  } catch { return false; }
}

async function listHarnesses({executable, env}) {
  try {
    if (!executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
    const { stdout } = await exec(executable, ['probe'], {
      env, windowsHide: true, timeout: 25000, maxBuffer: 512 * 1024,
    });
    const catalog = JSON.parse(stdout).harnesses;
    if (!Array.isArray(catalog)) throw new Error('Rust 桥接程序返回了无效的检测结果。');
    const verifiedVersions = {codex:'0.117.0', gemini:'0.71.1', qwen:'0.28.6', stepcode:'0.1.8'};
    return Promise.all(harnesses.map(async id => {
      const item = catalog.find(entry => entry.id === id);
      const available = item?.available === true;
      const version = await installationVersion(item);
      const source = String(item?.source || (available ? item.detail : '') || '');
      return {id, available, detail: String(item?.detail || ''), source,
        ...(id === 'codex' ? {imageModels:codexImageModels(env)} : {}),
        version, versionVerified:available && version === verifiedVersions[id]};
    }));
  } catch (error) {
    return harnesses.map(id => ({id, available: false, detail:error.message, source:'', version:'', versionVerified:false}));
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
  if (request.researchMode !== undefined && (request.harness !== 'codex' ||
      !['live','disabled'].includes(request.researchMode))) throw new Error('当前适配器仅支持 Codex 的实时检索或关闭检索。');
  if (request.cwd != null && typeof request.cwd !== 'string') throw new Error('工作目录无效。');
  if (request.images !== undefined) {
    if (!Array.isArray(request.images) || request.images.length > 5) throw new Error('每轮最多添加 5 份附件。');
    if (request.images.length && request.harness !== 'codex') throw new Error(imageDelivery(request.harness).note);
  }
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
function launchTurn(paths, request, cwd, emit, provider) {
  validateRun(request);
  if (!paths.executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
  const privacy = createTurnPrivacy(emit,provider?.apiKey);
  paths = {...paths,privacy};
  emit = privacy.emit;
  if (provider) {
    if (provider.kind === 'chatgpt') checkAccountRoute(request, provider);
    paths = {...paths, env:providerEnvironment(paths, request.harness, request.model, provider),
      providerProtocol:provider.protocol, chatGPTAccount:provider.kind === 'chatgpt'};
  }
  if (request.images?.length) {
    const capability = imageDelivery(request.harness, request.model, codexImageModels(paths.env));
    if (!capability.allowed) throw new Error(capability.note);
  }
  if (request.images?.length || (request.harness === 'codex' && paths.interactiveCodex)) return prepareTurn(paths, request, cwd, emit);
  return spawnTurn(paths, request, cwd, emit, []);
}

const preparedImageDirectories = new Map();
function prepareImageDirectory(directory) {
  if (!preparedImageDirectories.has(directory)) {
    const ready = (async () => {
      await fs.promises.mkdir(directory, {recursive:true, mode:0o700});
      // The application holds its single-instance lock. Before this process's
      // first turn, any previous run directories belong to interrupted turns.
      for (const entry of await fs.promises.readdir(directory, {withFileTypes:true})) {
        if (entry.isDirectory() && /^run-[a-zA-Z0-9]{6}$/.test(entry.name)) {
          await fs.promises.rm(path.join(directory,entry.name), {recursive:true, force:true, maxRetries:3});
        }
      }
    })().catch(error => {
      preparedImageDirectories.delete(directory);
      throw error;
    });
    preparedImageDirectories.set(directory, ready);
  }
  return preparedImageDirectories.get(directory);
}

function prepareTurn(paths, request, cwd, emit) {
  let child, stopping = false;
  const closed = (async () => {
    let directory;
    try {
      if (request.harness === 'codex' && paths.interactiveCodex) {
        paths = {...paths, interactiveCodex:await supportsInteractiveCodex(paths)};
        if (request.browserTool && !paths.interactiveCodex) {
          throw new Error('当前 Codex 版本未通过内置标签工具验证。请切换到随包 Codex 0.117.0，或取消本轮标签授权。');
        }
      }
      if (request.images?.length) {
        await prepareImageDirectory(paths.imageDirectory);
        directory = await fs.promises.mkdtemp(path.join(paths.imageDirectory, 'run-'));
      }
      const imagePaths = [];
      for (const candidate of request.images || []) {
        if (stopping) break;
        const image = candidate?.imageHash && !candidate.dataUrl && paths.loadImage
          ? await paths.loadImage(candidate)
          : require('./files.cjs').validateAttachment(candidate);
        if (stopping) break;
        if (image.kind !== 'image') throw new Error('图片附件格式无效。');
        const filename = path.join(directory, String(imagePaths.length + 1) + '.' + image.mime.slice(6));
        const data = Buffer.from(image.dataUrl.slice(image.dataUrl.indexOf(',') + 1), 'base64');
        await fs.promises.writeFile(filename, data, {mode:0o600});
        imagePaths.push(filename);
      }
      if (stopping) emit({type:'cancelled'});
      else {
        child = spawnTurn(paths, request, cwd, emit, imagePaths);
        await child.closed;
      }
    } catch (error) {
      emit(stopping ? {type:'cancelled'} : {type:'error', message:error.message});
    } finally {
      if (directory) await fs.promises.rm(directory, {recursive:true, force:true, maxRetries:3}).catch(() => {});
    }
  })();
  return {
    closed,
    control(action) {
      if (!child?.control || stopping) throw new Error('此轮尚未准备好或不支持交互。');
      return child.control(action);
    },
    async stop() {
      stopping = true;
      if (child) await child.stop();
      await closed;
    },
  };
}

function spawnTurn(paths, request, cwd, emit, imagePaths) {
  if (request.harness === 'codex' && (paths.chatGPTAccount || paths.interactiveCodex)) {
    return launchChatGPTTurn(paths, request, cwd, emit, imagePaths, killTree);
  }
  const args = ['run', '--harness', request.harness];
  if (request.researchMode) args.push('--web-search',request.researchMode);
  if (paths.ephemeral && request.harness === 'codex') args.push('--ephemeral');
  if (paths.providerProtocol) args.push('--provider-protocol', paths.providerProtocol);
  if (request.model) args.push('--model', request.model);
  if (request.sessionId) args.push('--session', request.sessionId);
  for (const filename of imagePaths) args.push('--image', filename);
  const decode = require('../native/events.cjs').createDecoder(request.harness,{
    goalCommand:request.harness === 'qwen' && /^\/goal(?:\s|$)/.test(request.prompt.trim()),
  });
  const child = spawn(paths.executable, args, {cwd, env: paths.env, windowsHide: true,
    detached: process.platform !== 'win32', shell: false, stdio: ['pipe', 'pipe', 'pipe']});
  let diagnostic = '';
  let failure = '';
  let completed;
  let stopping = false;
  let stopPromise;
  const lines = readline.createInterface({input: child.stdout, crlfDelay: Infinity});
  lines.on('line', line => {
    if (!line || stopping || failure) return;
    try {
      for (const event of decode(JSON.parse(line))) {
        if (event.type === 'done') completed = event;
        else if (event.type === 'error') failure = String(event.text || '运行失败。');
        else if (event.type === 'text' && typeof event.text === 'string') emit({type:'delta', text:event.text});
        else if (event.type === 'activity' && typeof event.text === 'string') emit({type:'status', text:event.text});
        else if (event.type === 'session' && validId(event.id)) emit({type:'session', sessionId:event.id});
        else if (event.type === 'fileChange' || event.type === 'step' || event.type === 'research') emit(event);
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
      else if (failure || code !== 0 || !completed) {
        emit({type:'error', message:failure || diagnostic.trim() || 'Rust 桥接进程异常结束。'});
      } else if (completed.emptyText) {
        emit({type:'error', reason:'emptyReply', message:'CLI 已退出，但未返回助手文本。请检查 CLI 版本和登录状态。'});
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

module.exports = {bridgePaths, installHarness, listHarnesses, openHarnessLogin, prepareImageDirectory, launchTurn, validateRun};
