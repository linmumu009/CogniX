'use strict';

const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const {imageDelivery} = require('../renderer/conversation.js');
const {providerEnvironment,effortDefaults,geminiEffortAlias} = require('./provider-runtime.cjs');
const modelCaps = require('../renderer/model-capabilities.js');
const {canCountInput,checkModelInput} = require('./model-input.cjs');
const {checkAccountRoute, launchChatGPTTurn} = require('./chatgpt-turn.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');
const {verifiedVersions,approvalVersionVerified,modes:approvalModes,supportedModes} = require('./approval-modes.cjs');
const {withCodexServer} = require('./codex-extensions-rpc.cjs');
const updates = require('./harness-updates.cjs');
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
function codexCatalog(env) {
  try {
    const filename = path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    if (fs.statSync(filename).size > 8 * 1024 * 1024) return [];
    const {models} = JSON.parse(fs.readFileSync(filename, 'utf8'));
    return Array.isArray(models) ? models.filter(m => typeof m?.slug === 'string') : [];
  } catch { return []; }
}
function codexImageModels(env) {
  return Object.fromEntries(codexCatalog(env).filter(m => Array.isArray(m.input_modalities) && m.input_modalities.length)
    .map(m => [m.slug,m.input_modalities.includes('image')]));
}

function nativeModelId(value) {
  return typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.\/:@+-]{0,255}$/.test(value);
}

async function readCodexModelSettings(paths,cwd) {
  const settings={status:'unavailable',model:'',models:{},aliases:{},visibleModels:[]};
  try {
    await withCodexServer(paths,cwd,async call => {
      const {config}=await call('config/read',{cwd});
      if (nativeModelId(config.model)) settings.model=config.model;
      if (modelCaps.levels.includes(config.model_reasoning_effort)) settings.effort=config.model_reasoning_effort;
      const nativeProvider=!config.model_provider || config.model_provider==='openai';
      const cached=config.model_catalog_json || !nativeProvider ? [] : codexCatalog(paths.env);
      const models=new Map(),aliases=new Map();
      const defaults=new Set(),visible=new Set();
      if (nativeProvider || config.model_catalog_json) {
        try {
          let cursor;
          for (let page=0;page<10;page++) {
            const result=await call('model/list',{limit:100,includeHidden:true,...(cursor && {cursor})});
            if (!Array.isArray(result.data)) break;
            for (const row of result.data) {
              if (!nativeModelId(row?.model)) continue;
              models.set(row.model,modelCaps.normalize(row));
              if (row.hidden!==true) visible.add(row.model);
              if (nativeModelId(row.id) && row.id!==row.model) aliases.set(row.id,row.model);
              if (row.isDefault===true && !row.hidden) defaults.add(row.model);
            }
            cursor=result.nextCursor;
            if (!cursor) {settings.status='ready';break;}
          }
        } catch { /* Keep the effective config and any available catalog data. */ }
      } else settings.status='cli';
      for (const row of cached) {
        if (!nativeModelId(row.slug)) continue;
        if (settings.status!=='ready' && !models.has(row.slug) && row.visibility==='list') visible.add(row.slug);
        models.set(row.slug,{...modelCaps.normalize(row),...models.get(row.slug)});
      }
      settings.models=Object.fromEntries(models);
      settings.aliases=Object.fromEntries(aliases);
      settings.visibleModels=[...visible];
      if (!settings.model && !config.model && settings.status==='ready' && defaults.size===1)
        [settings.model]=defaults;
    },{signal:AbortSignal.timeout(5000)});
  } catch { /* A catalog default cannot replace unreadable effective config. */ }
  return settings;
}

async function verifyExternalRuntime(paths,id) {
  const probe = await fs.promises.mkdtemp(path.join(os.tmpdir(),'cognix-fallback-'));
  try {
    const {stdout} = await exec(paths.executable,['verify-cli',id],{cwd:probe,env:{...paths.env,COGNIX_USER_HARNESS_DIR:'',
      CODEX_HOME:probe,GEMINI_CLI_HOME:probe,QWEN_HOME:probe,STEP_CODING_AGENT_DIR:path.join(probe,'agent')},
      windowsHide:true,timeout:25000,maxBuffer:16384});
    const identity = JSON.parse(stdout);
    if (updates.externalIdentity(identity)) return identity;
  } catch { /* A fallback is usable only after a successful startup and identity check. */ }
  finally { await fs.promises.rm(probe,{recursive:true,force:true,maxRetries:3}); }
  return null;
}

async function installHarness(paths, id, action = 'install') {
  if (!Object.hasOwn(updates.releases,id) || !['install','update','rollback'].includes(action))
    throw new Error('不支持此智能体或维护操作。');
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('应用内安装当前支持 Windows x64。');
  return updates.maintain(id,action,async report => {
    const {installer,env} = paths;
    if (!fs.existsSync(installer)) throw new Error('未找到组件安装器，请重新安装 CogniX。');
    let externalFallback = null, unconfirmedFallback = false;
    if (paths.executable) {
      const current = (await listHarnesses(paths)).find(item => item.id === id);
      if (current.update.state === 'newer' && action !== 'rollback')
        throw new Error('当前版本高于维护目录中的目标版本，已保留现用 CLI。');
      if (action !== 'rollback' && current.available && ['系统 PATH','本机 npm','随应用安装'].includes(current.source)) {
        externalFallback = await verifyExternalRuntime(paths,id);
        unconfirmedFallback = !externalFallback;
      }
      if (action === 'rollback' && !current.update.previousVersion) {
        if (current.update.unconfirmedExternal) throw new Error('旧记录没有保存原 CLI 的来源和版本，无法确认回退对象。');
        if (!current.update.canRollback) throw new Error('没有可恢复的上一版本。');
        externalFallback = await verifyExternalRuntime(paths,id);
        if (!updates.sameExternal(current.update.external,externalFallback))
          throw new Error('原 CLI 的来源、安装位置或版本已变化，或未能启动。已保留现用版本。');
      }
    }
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const args = ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',installer,
      '-Harness',id,'-Destination',env.COGNIX_USER_HARNESS_DIR,'-BundledRoot',env.COGNIX_HARNESS_DIR,
      '-Action',action];
    if (externalFallback) args.push('-ExternalFallback');
    try {
      const running=exec(powershell,args,{cwd:path.dirname(installer),env:{...env,COGNIX_VERIFIED_FALLBACK:JSON.stringify(externalFallback),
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
  });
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

async function currentHarnessVersion(paths,harness) {
  try {
    const env = {...paths.env};
    delete env.COGNIX_MODEL_API_KEY;
    delete env.ACCESS_TOKEN;
    const {stdout} = await exec(paths.executable,[harness+'-info'],{env,windowsHide:true,timeout:6500,maxBuffer:16384});
    const item = JSON.parse(stdout);
    return item.available ? await installationVersion(item) : '';
  } catch { return ''; }
}

async function listHarnesses(paths) {
  const {executable,env}=paths;
  try {
    if (!executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
    const { stdout } = await exec(executable, ['probe'], {
      env, windowsHide: true, timeout: 25000, maxBuffer: 512 * 1024,
    });
    const catalog = JSON.parse(stdout).harnesses;
    if (!Array.isArray(catalog)) throw new Error('Rust 桥接程序返回了无效的检测结果。');
    return Promise.all(harnesses.map(async id => {
      const item = catalog.find(entry => entry.id === id);
      const available = item?.available === true;
      const version = await installationVersion(item);
      const source = String(item?.source || (available ? item.detail : '') || '');
      const row = {id, available, detail: String(item?.detail || ''), source,
        ...(id === 'codex' ? {imageModels:codexImageModels(env)} : {}),
        version, versionVerified:available && version === verifiedVersions[id],
        ...(available && approvalVersionVerified(id,version) && {approvalModes:approvalModes[id]})};
      return {...row,update:await updates.describeUpdate(row,env)};
    }));
  } catch (error) {
    return harnesses.map(id => ({id, available: false, detail:error.message, source:'', version:'', versionVerified:false,
      update:{state:'missing',targetVersion:updates.releases[id].version,canRollback:false,previousVersion:''}}));
  }
}

async function openHarnessLogin({executable, env}, id, cwd) {
  if (!harnesses.includes(id)) throw new Error('未知的智能体。');
  if (process.platform !== 'win32') throw new Error('请在系统终端打开官方 CLI 并登录。');
  if (!executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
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
      (request.model && !/^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,255}$/.test(request.model)))) {
    throw new Error('模型标识无效。');
  }
  if (request.sessionId && !validId(request.sessionId)) throw new Error('会话标识无效。');
  if (request.reasoningEffort != null && request.reasoningEffort !== '' &&
      !modelCaps.levels.includes(request.reasoningEffort)) throw new Error('推理强度无效。');
  if (request.researchMode !== undefined && (request.harness !== 'codex' ||
      !['live','disabled'].includes(request.researchMode))) throw new Error('当前适配器仅支持 Codex 的实时检索或关闭检索。');
  if (request.cwd != null && typeof request.cwd !== 'string') throw new Error('工作目录无效。');
  if (request.images !== undefined) {
    if (!Array.isArray(request.images) || request.images.length > 5) throw new Error('每轮最多添加 5 份附件。');
  }
  if (request.approvalMode !== undefined && !Object.values(approvalModes[request.harness])
    .some(values => values.includes(request.approvalMode))) throw new Error('此智能体不支持所选批准方式。');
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
  const release = updates.acquireHarness(request?.harness);
  try {
    const turn = launchReservedTurn(paths, request, cwd, emit, provider);
    return {...turn, closed:turn.closed.finally(release)};
  } catch (error) { release(); throw error; }
}

function launchReservedTurn(paths, request, cwd, emit, provider) {
  validateRun(request);
  if (request.approvalMode !== undefined && (!supportedModes(request.harness,paths.ephemeral,request.images?.length)
    .includes(request.approvalMode) || (request.harness === 'codex' && !paths.interactiveCodex)))
    throw new Error('当前执行通道不支持所选批准方式。');
  if (!paths.executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
  const privacy = createTurnPrivacy(emit,provider?.apiKey);
  paths = {...paths,privacy};
  emit = privacy.emit;
  if (request.reasoningEffort && (provider || request.harness !== 'codex')) {
    if (!modelCaps.available(request.harness,provider?.modelInfo,provider?.protocol,{
      model:request.model,baseUrl:provider?.baseUrl,connected:Boolean(provider),
      version:modelCaps.verifiedVersions[request.harness]?.at(-1),
    })
      .includes(request.reasoningEffort))
      throw new Error('当前智能体与模型未声明此推理强度，请重新选择或沿用默认值。');
  }
  if (request.images?.length) {
    const model = modelCaps.normalize(provider?.modelInfo);
    const imageInput = provider ? model.imageInput :
      request.harness === 'codex' ? codexImageModels(paths.env)[request.model] : undefined;
    const capability = imageDelivery(request.harness,imageInput,request.images,provider?.protocol,model.pdfInput);
    if (!capability.allowed) throw new Error(capability.note);
  }
  if (provider) {
    if (provider.kind === 'chatgpt') checkAccountRoute(request, provider);
    paths = {...paths, env:providerEnvironment(paths, request.harness, request.model, provider,request.reasoningEffort),
      providerProtocol:provider.protocol, chatGPTAccount:provider.kind === 'chatgpt',
      contextWindow:modelCaps.normalize(provider.modelInfo).contextWindow};
  }
  if (canCountInput(provider) || request.images?.length || (request.harness === 'codex' && paths.interactiveCodex) ||
      (request.harness === 'stepcode' && paths.interactiveStep) ||
      request.approvalMode !== undefined || request.reasoningEffort)
    return prepareTurn(paths, request, cwd, emit,provider);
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

function prepareTurn(paths, request, cwd, emit,provider) {
  let child, stopping = false;
  const cancel=new AbortController();
  const closed = (async () => {
    let directory,defaults;
    try {
      const {harness,approvalMode,reasoningEffort} = request;
      const checkVersion = approvalMode !== undefined ||
        (harness === 'codex' && paths.interactiveCodex) || (harness === 'stepcode' && paths.interactiveStep) || reasoningEffort;
      const version = checkVersion ? await currentHarnessVersion(paths,harness) : '';
      const verified = approvalVersionVerified(harness,version);
      if (reasoningEffort && !modelCaps.verifiedVersions[harness]?.includes(version))
        throw new Error('当前 CLI 版本未验证思考强度设置。请重新检测或沿用默认值。');
      if (reasoningEffort && harness==='codex') {
        const native=provider ? undefined : await readCodexModelSettings(paths,cwd);
        const info=provider ? provider.modelInfo : Object.hasOwn(native.models,request.model) ? native.models[request.model] : undefined;
        if (!modelCaps.available(harness,info,provider?.protocol,{version}).includes(reasoningEffort))
          throw new Error('当前智能体与模型未声明此推理强度，请重新选择或沿用默认值。');
        // Codex 0.117 gates the entire Responses reasoning object on this
        // capability, even when turn/start has an explicit effort.
        if (provider && provider.kind !== 'chatgpt' && version === '0.117.0')
          paths={...paths,env:{...paths.env,COGNIX_PROVIDER_EXPLICIT_EFFORT:'1'}};
      }
      if (request.resetReasoningEffort===true && request.sessionId && harness==='codex' && !provider && !reasoningEffort &&
          paths.interactiveCodex && modelCaps.verifiedVersions.codex.includes(version)) {
        // A resumed Codex thread can retain the previous turn's override. Restore only a known CLI default.
        const native=await readCodexModelSettings(paths,cwd);
        const selected=request.model || native.model;
        const model=Object.hasOwn(native.models,selected) || !Object.hasOwn(native.aliases,selected) ? selected : native.aliases[selected];
        const info=Object.hasOwn(native.models,model) ? native.models[model] : undefined;
        const effort=native.effort || info?.defaultReasoningEffort;
        if (modelCaps.available(harness,{reasoningLevels:[effort]},undefined,{version}).includes(effort))
          paths={...paths,defaultReasoningEffort:effort};
      }
      if (approvalMode !== undefined && !verified)
        throw new Error('CLI 版本已变化或无法确认。请重新检测后选择批准方式。');
      if (canCountInput(provider)) await checkModelInput(provider,request,cancel.signal,emit);
      if (request.reasoningEffort && request.harness==='qwen') {
        defaults=effortDefaults(paths,request.reasoningEffort);
        paths={...paths,env:defaults.env};
      }
      if (reasoningEffort && harness === 'gemini') {
        request={...request,model:geminiEffortAlias(request.model,reasoningEffort)};
      }
      if (request.harness === 'codex' && paths.interactiveCodex) {
        const supportsBrowserTool=version===verifiedVersions.codex;
        paths = {...paths,interactiveCodex:verified,codexVersion:version,
          browserTool:supportsBrowserTool ? paths.browserTool : undefined};
        if (request.browserTool && !supportsBrowserTool) {
          throw new Error('当前 Codex 版本未通过内置标签工具验证。请切换到随包 Codex 0.117.0，或取消本轮标签授权。');
        }
      }
      if (request.harness === 'stepcode' && paths.interactiveStep) {
        paths = {...paths,interactiveStep:verified,
          stepModelImages:modelCaps.normalize(provider?.modelInfo).imageInput !== false};
        if (!paths.interactiveStep && !stopping) emit({type:'capabilities',nativeQueue:false,steer:false});
      }
      if (request.images?.length && request.harness === 'codex') {
        await prepareImageDirectory(paths.imageDirectory);
        directory = await fs.promises.mkdtemp(path.join(paths.imageDirectory, 'run-'));
      }
      const imagePaths = [], blocks = [];
      for (const candidate of request.images || []) {
        if (stopping) break;
        const image = candidate?.imageHash && !candidate.dataUrl && paths.loadImage
          ? await paths.loadImage(candidate)
          : require('./files.cjs').validateAttachment(candidate);
        if (stopping) break;
        if (!['image','document'].includes(image.kind)) throw new Error('原始附件格式无效。');
        const encoded = image.dataUrl.slice(image.dataUrl.indexOf(',')+1);
        if (request.harness !== 'codex') {
          blocks.push({name:image.name,mime:image.mime,data:encoded});
          continue;
        }
        if (image.kind !== 'image') throw new Error('Codex 原生输入只支持文字和图片。');
        const filename = path.join(directory, String(imagePaths.length + 1) + '.' + image.mime.slice(6));
        const data = Buffer.from(encoded,'base64');
        await fs.promises.writeFile(filename, data, {mode:0o600});
        imagePaths.push(filename);
      }
      if (stopping) emit({type:'cancelled'});
      else {
        if (request.harness === 'stepcode' && (blocks.length || paths.interactiveStep)) {
          child = require('./step-rpc.cjs').launchStepTurn(paths,request,cwd,emit,blocks,killTree);
        } else if (blocks.length && request.harness === 'gemini') {
          child = require('./gemini-acp.cjs').launchGeminiTurn(paths,request,cwd,emit,blocks,killTree);
        } else if (blocks.length && request.harness === 'qwen') {
          child = require('./qwen-media-turn.cjs').launchQwenMediaTurn(paths,request,cwd,emit,blocks,killTree);
        } else child = spawnTurn(paths, request, cwd, emit, imagePaths);
        await child.closed;
      }
    } catch (error) {
      emit(stopping ? {type:'cancelled'} : {type:'error', message:error.message});
    } finally {
      if (defaults) await fs.promises.rm(defaults.file,{force:true});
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
      cancel.abort();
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
  if (request.approvalMode) args.push('--approval-mode',request.approvalMode);
  if (request.researchMode) args.push('--web-search',request.researchMode);
  if (paths.ephemeral && request.harness === 'codex') args.push('--ephemeral');
  if (paths.providerProtocol) args.push('--provider-protocol', paths.providerProtocol);
  if (request.harness==='codex' && paths.contextWindow) args.push('--context-window',String(paths.contextWindow));
  const effort=request.reasoningEffort || paths.defaultReasoningEffort;
  if (effort && ['codex','stepcode'].includes(request.harness)) args.push('--reasoning-effort',effort);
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

module.exports = {bridgePaths, installHarness, listHarnesses, openHarnessLogin, prepareImageDirectory, launchTurn, validateRun, readCodexModelSettings,
  withHarnessInUse:updates.withHarnessInUse};
