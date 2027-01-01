'use strict';

const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const modelCaps = require('../build/shared/model-capabilities.js');
const {modes:approvalModes,supportsMode} = require('./approval-modes.cjs');
const {adapters,runtimeCapabilities} = require('./harness-adapters.cjs');
const {readCodexModelSettings} = require('./codex-models.cjs');
const {beginTurn} = require('./harness-turn.cjs');
const updates = require('./harness-updates.cjs');
const {officialRelease,pinnedAsset} = require('./harness-publishers.cjs');
const {version:qwenPreviewVersion} = require('./qwen-preview-release.json');
const exec = promisify(execFile);
// Rust allows up to 16 s for readiness and another 4 s for --version.
// Both discovery and per-turn verification must allow the probe to finish.
const {agentEnvironment} = require('./agent-boundary.cjs');
const harnessProbeTimeout=25000;

const harnesses = modelCaps.harnessIds;

function bridgePaths(root, packaged, resources, userData, storage) {
  const directory = storage?.directory || path.join(userData,'harnesses');
  const storageError = storage?.error();
  const name = process.platform === 'win32' ? 'cognix-bridge.exe' : 'cognix-bridge';
  const candidates = packaged
    ? [path.join(resources, 'bin', name)]
    : ['release', 'debug'].map(profile => path.join(root, 'native', 'target', profile, name));
  const mac = process.platform === 'darwin';
  const bundled = packaged ? path.join(resources,'harnesses') :
    path.join(root,'build',mac ? 'harnesses-darwin-'+process.arch : 'harnesses');
  const search = mac ? {PATH:[bundled,...(process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute),
    '/opt/homebrew/bin','/usr/local/bin','/opt/local/bin','/usr/bin','/bin','/usr/sbin','/sbin'].join(path.delimiter)} : {};
  return {
    ...(storageError && {storageError}),
    executable: candidates.find(file => fs.existsSync(file)),
    imageDirectory: path.join(userData, 'turn-images'),
    providerDirectory: path.join(userData, 'provider-sessions'),
    codexPermissionFile: path.join(userData, 'codex-permissions', 'config.toml'),
    qwenPreview: packaged && process.platform === 'win32' && !fs.existsSync(path.join(bundled,'.on-demand')) &&
      !fs.existsSync(path.join(directory,'qwen','distribution.json')) && fs.existsSync(path.join(bundled,'qwen-preview','qwen.exe')),
    loginDirectory: path.join(userData,'cli-login'),
    installer: path.join(packaged ? bundled : path.join(root, 'scripts'), 'provision-harness.ps1'),
    env: { ...agentEnvironment(process.env),
      ...search, COGNIX_HARNESS_DIR: bundled,
      COGNIX_USER_HARNESS_DIR: storageError ? '' : directory,
      COGNIX_MANAGED_ONLY: storage?.custom ? '1' : '0',
      COGNIX_HARNESS_PROFILE_DIR: path.join(userData,'harnesses','.profiles') },
  };
}

async function verifyExternalRuntime(paths,id) {
  const probe = await fs.promises.mkdtemp(path.join(os.tmpdir(),'cognix-fallback-'));
  try {
    const {stdout} = await exec(paths.executable,['verify-cli',id],{cwd:probe,env:{...paths.env,COGNIX_USER_HARNESS_DIR:'',
      HOME:probe,USERPROFILE:probe,APPDATA:probe,LOCALAPPDATA:probe,XDG_CONFIG_HOME:probe,XDG_DATA_HOME:probe,
      XDG_STATE_HOME:probe,XDG_CACHE_HOME:probe,CODEX_HOME:probe,GEMINI_CLI_HOME:probe,QWEN_HOME:probe,STEP_CODING_AGENT_DIR:path.join(probe,'agent')},
      windowsHide:true,timeout:25000,maxBuffer:16384});
    const identity = JSON.parse(stdout);
    if (updates.externalIdentity(identity)) return identity;
  } catch { /* A fallback is usable only after a successful startup and identity check. */ }
  finally { await fs.promises.rm(probe,{recursive:true,force:true,maxRetries:3}); }
  return null;
}

async function checkHarnessUpdate(paths,id,channel='stable') {
  if (!Object.hasOwn(updates.releases,id)) throw new Error('未知的智能体。');
  if (!paths.executable) throw new Error('未找到 Rust 桥接程序，无法核对此机的 CLI。');
  const current = (await listHarnesses(paths,true)).find(item => item.id === id);
  return (await officialRelease(id,current,undefined,updates.target,channel)).info;
}

async function installHarness(paths, id, action = 'install', selection) {
  if (paths.storageError) throw new Error(paths.storageError);
  if (!Object.hasOwn(updates.releases,id) || !['install','update','rollback','official-update','recommended'].includes(action))
    throw new Error('不支持此智能体或维护操作。');
  const mac = process.platform === 'darwin' && ['arm64','x64'].includes(process.arch);
  if (!mac && !(process.platform === 'win32' && process.arch === 'x64'))
    throw new Error('应用内安装支持 Windows x64 和 macOS Apple 芯片或 Intel 版。');
  return updates.maintain(id,action,async report => {
    const {installer,env} = paths;
    const nativeDownload=mac || id==='deepseek' || id==='claude';
    if (!nativeDownload && !fs.existsSync(installer)) throw new Error('未找到组件安装器，请重新安装 CogniX。');
    let externalFallback = null, unconfirmedFallback = false, onlineAsset;
    if ((nativeDownload || action === 'official-update' || action === 'recommended') && !paths.executable) throw new Error('缺少本机 CLI 版本检测程序。');
    if (paths.executable) {
      const current = (await listHarnesses(paths,true)).find(item => item.id === id);
      if (action === 'official-update') {
        const {info,asset} = await officialRelease(id,current,undefined,updates.target,selection?.channel);
        if (!info.targetVersion || selection?.channel!==info.channel || selection.version!==info.targetVersion || selection.token!==info.token)
          throw new Error('可安装的官方版本或本机版本已变化，请重新检查。现用 CLI 已保留。');
        onlineAsset = {...asset,expectedActive:['已安装到 CogniX','上一个受管版本','重装前的受管版本'].includes(current.source) ? current.version : ''};
      } else if (action==='recommended') {
        if (current.update.state!=='newer' || !current.cognixInstalled || current.source==='随应用安装')
          throw new Error('本机 CLI 已变化，请重新检查。');
        onlineAsset={...pinnedAsset(id),channel:updates.catalogVersion(id).includes('-')?'preview':'stable',expectedActive:current.version};
      } else if (action==='install' && current.update.state==='missing' && updates.releases[id].initial) {
        onlineAsset = pinnedAsset(id,true);
      } else if (current.update.state === 'newer' && action !== 'rollback')
        throw new Error('当前版本高于维护目录中的目标版本，已保留现用 CLI。');
      if (action !== 'rollback' && current.available && ['系统 PATH','本机 npm','随应用安装'].includes(current.source)) {
        externalFallback = await verifyExternalRuntime(paths,id);
        unconfirmedFallback = !externalFallback;
        if (onlineAsset && unconfirmedFallback) throw new Error('未能验证原 CLI 的恢复路径，已保留现用安装。');
      }
      if (action === 'rollback' && !current.update.previousVersion) {
        if (current.update.unconfirmedExternal) throw new Error('旧记录没有保存原 CLI 的来源和版本，无法确认回退对象。');
        if (!current.update.canRollback) throw new Error('没有可恢复的上一版本。');
        externalFallback = await verifyExternalRuntime(paths,id);
        if (!updates.sameExternal(current.update.external,externalFallback))
          throw new Error('原 CLI 的来源、安装位置或版本已变化，或未能启动。已保留现用版本。');
      }
    }
    if (nativeDownload) {
      const {provisionRuntime} = require('./harness-macos.cjs');
      return provisionRuntime(paths,id,action,onlineAsset || pinnedAsset(id),externalFallback || unconfirmedFallback,report);
    }
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const args = ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',installer,
      '-Harness',id,'-Destination',env.COGNIX_USER_HARNESS_DIR,'-BundledRoot',env.COGNIX_HARNESS_DIR,
      '-Action',onlineAsset ? 'update' : action];
    if (onlineAsset) args.push('-OfficialVersion',onlineAsset.version,'-OfficialProductVersion',onlineAsset.releaseVersion,
      '-OfficialDigest',onlineAsset.digest);
    if (onlineAsset?.channel) args.push('-Channel',onlineAsset.channel);
    if (externalFallback) args.push('-ExternalFallback');
    try {
      const running=exec(powershell,args,{cwd:path.dirname(installer),env:{...env,COGNIX_VERIFIED_FALLBACK:JSON.stringify(externalFallback),
        COGNIX_EXPECTED_ACTIVE:onlineAsset?.channel ? (onlineAsset.expectedActive || 'missing') : '',
        COGNIX_UNCONFIRMED_FALLBACK:unconfirmedFallback ? '1' : ''},
        windowsHide:true,timeout:15*60*1000,maxBuffer:4*1024*1024});
      const stdout=readline.createInterface({input:running.child.stdout,crlfDelay:Infinity});
      stdout.on('line',line=>{
        const update=updates.parseInstallerProgress(line);
        if (update) report(update);
      });
      try { await running; } finally { stdout.close(); }
    } catch (error) {
      if (error.killed) throw new Error('维护超时，请重新检测当前版本。');
      if (String(error.stderr).includes('This CLI is in use.'))
        throw new Error('此 CLI 正在使用中。请关闭它的官方登录窗口，或等其他维护操作结束后重试。');
      const stdout=error.stdout?.split(/\r?\n/).filter(line=>!updates.parseInstallerProgress(line)).join('\n').trim();
      throw new Error('CLI 维护失败。'+String(error.stderr || stdout || error.message).trim().slice(-2048));
    }
  },selection?.token);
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

async function currentHarnessVersion(paths,harness,signal) {
  try {
    const env = {...paths.env};
    delete env.COGNIX_MODEL_API_KEY;
    delete env.ACCESS_TOKEN;
    const {stdout} = await exec(paths.executable,[harness+'-info'],{env,signal,windowsHide:true,timeout:harnessProbeTimeout,maxBuffer:16384});
    const item = JSON.parse(stdout);
    paths.nativeApproval = item.nativeApproval;
    return item.available ? await installationVersion(item) : '';
  } catch { return ''; }
}

async function listHarnesses(paths,strict = false,participants) {
  const {executable,env}=paths;
  const scoped=participants!==undefined;
  if (scoped && (!strict || env?.COGNIX_MANAGED_ONLY!=='1' || !Array.isArray(participants) ||
      !participants.length || participants.some(id=>!harnesses.includes(id))))
    throw new Error('请核对参与本次项目线程的受管智能体。');
  const ids=scoped ? [...new Set(participants)] : harnesses;
  try {
    if (paths.storageError) throw new Error(paths.storageError);
    if (!executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
    const { stdout } = await exec(executable, scoped ? ['probe-managed',...ids] : ['probe'], {
      env, windowsHide: true, timeout:harnessProbeTimeout, maxBuffer: 512 * 1024,
    });
    const catalog = JSON.parse(stdout).harnesses;
    if (!Array.isArray(catalog)) throw new Error('Rust 桥接程序返回了无效的检测结果。');
    if (strict && (scoped && catalog.length!==ids.length ||
        ids.some(id => !catalog.some(item => item?.id === id && typeof item.available === 'boolean'))))
      throw new Error('Rust 桥接程序未能确认所需 CLI 的状态。');
    return Promise.all(ids.map(async id => {
      const item = catalog.find(entry => entry.id === id);
      const available = item?.available === true;
      const version = await installationVersion(item);
      const source = String(item?.source || (available ? item.detail : '') || '');
      const cognixInstalled = available && ['随应用安装','已安装到 CogniX','上一个受管版本','重装前的受管版本'].includes(source);
      const row = {id, available, openSource:updates.releases[id].openSource, cognixInstalled, detail: String(item?.detail || ''), source,
        version,...runtimeCapabilities(id,available,version,paths,item?.nativeApproval),
        ...(id === 'qwen' && paths.qwenPreview && {previewVersion:qwenPreviewVersion})};
      return {...row,update:await updates.describeUpdate(row,env)};
    }));
  } catch (error) {
    if (strict) throw error;
    return harnesses.map(id => ({id, available:false, openSource:updates.releases[id].openSource, cognixInstalled:false,
      detail:error.message, source:'', version:'', versionVerified:false,
      update:{state:'missing',targetVersion:updates.catalogVersion(id,true),canRollback:false,previousVersion:''}}));
  }
}

async function openHarnessLogin({executable,env,loginDirectory,storageError}, id, cwd) {
  if (storageError) throw new Error(storageError);
  if (!harnesses.includes(id)) throw new Error('未知的智能体。');
  if (!executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
  if (process.platform === 'darwin') {
    const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
    await fs.promises.mkdir(loginDirectory,{recursive:true,mode:0o700});
    const directory = await fs.promises.mkdtemp(path.join(loginDirectory,'launch-'));
    const file = path.join(directory,'CogniX-'+id+'.command');
    const keys = ['PATH','COGNIX_HARNESS_DIR','COGNIX_USER_HARNESS_DIR','COGNIX_HARNESS_PROFILE_DIR','COGNIX_MANAGED_ONLY'].filter(k=>env[k]);
    const script = ['#!/bin/sh',...keys.map(k=>'export '+k+'='+quote(env[k])),
      'cd '+quote(cwd)+' || exit 1',
      '/bin/rm -f '+quote(file),
      '/bin/rmdir '+quote(directory),
      'exec '+quote(executable)+' login --harness '+quote(id),''].join('\n');
    try {
      await fs.promises.writeFile(file,script,{mode:0o700,flag:'wx'});
      await exec('/usr/bin/open',['-a','Terminal',file],{timeout:15000});
    } catch (error) {
      await fs.promises.unlink(file).catch(()=>{});
      await fs.promises.rmdir(directory).catch(()=>{});
      throw error;
    }
    return;
  }
  if (process.platform !== 'win32') throw new Error('请在系统终端打开官方 CLI 并登录。');
  // Rust connects the official CLI directly to its console. These pipes carry
  // only the bridge launch acknowledgement and startup diagnostics.
  const release = updates.acquireHarness(id);
  let child;
  try {
    child = spawn(executable, ['login', '--harness', id], {
      cwd, env, detached:true, windowsHide:false, shell:false, stdio:['ignore','pipe','pipe'],
    });
  } catch (error) { release(); throw error; }
  child.once('close',release);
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
      request.model.length > 256 || (request.model && !new RegExp('^'+modelCaps.modelIdPattern(request.harness)+'$').test(request.model)))) {
    throw new Error('模型标识无效。');
  }
  if ((request.compact || request.forkFrom) && (request.browserTool || request.browserToolRegistered ||
      !(request.compact ? ['codex','claude','qwen','zcode','stepcode'] :
        ['codex','claude','qwen','stepcode','zcode','antigravity']).includes(request.harness) ||
      request.images?.length || (request.compact ? !request.sessionId || request.forkFrom || request.prompt !== '/compact' :
        request.sessionId || !validId(request.forkFrom.chatId) || !validId(request.forkFrom.replyId) ||
        (request.forkFrom.replayQuestionId !== undefined && (!validId(request.forkFrom.replayQuestionId) || request.forkFrom.chatId !== request.chatId)))))
    throw new Error('原生历史操作与当前会话或输入不匹配。');
  if (request.sessionId && !validId(request.sessionId)) throw new Error('会话标识无效。');
  if (request.reasoningEffort != null && request.reasoningEffort !== '' &&
      !modelCaps.isEffort(request.reasoningEffort)) throw new Error('推理强度无效。');
  if (request.researchMode !== undefined && (request.harness !== 'codex' ||
      !['live','disabled'].includes(request.researchMode))) throw new Error('当前适配器仅支持 Codex 的实时检索或关闭检索。');
  if (request.cwd != null && typeof request.cwd !== 'string') throw new Error('工作目录无效。');
  if (request.images !== undefined) {
    if (!Array.isArray(request.images) || request.images.length > 5) throw new Error('每轮最多添加 5 份附件。');
  }
  if (request.approvalMode !== undefined && ![false,true].some(media =>
    supportsMode(request.harness,approvalModes[request.harness],false,media,request.approvalMode)))
    throw new Error('此智能体不支持所选批准方式。');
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

function launchTurn(paths,request,cwd,emit,provider) {
  validateRun(request);
  if (paths.storageError) throw new Error(paths.storageError);
  const release = updates.acquireHarness(request.harness);
  try {
    const turn = beginTurn({
      adapter:adapters[request.harness],paths,request,cwd,emit,provider,currentHarnessVersion,prepareImageDirectory,validId,
    });
    return {...turn,closed:turn.closed.finally(release)};
  } catch (error) { release(); throw error; }
}

module.exports = {bridgePaths, checkHarnessUpdate, installHarness, listHarnesses, currentHarnessVersion, openHarnessLogin, prepareImageDirectory, launchTurn, validateRun, readCodexModelSettings,
  withHarnessInUse:updates.withHarnessInUse};
