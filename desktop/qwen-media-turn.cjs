'use strict';

const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {parse} = require('jsonc-parser');
const {cliCapabilities} = require('../build/shared/model-capabilities.js');
const {launchAcpMediaTurn} = require('./acp-media-turn.cjs');
const {canPromptAcp} = require('./approval-modes.cjs');
const {qwenGuidance} = require('./qwen-guidance.cjs');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const suggestionMethod = 'qwen/notify/session/prompt-suggestion';
const notifications = new Set(['qwen/notify/session/goal-changed','qwen/notify/session/last-user-prompt',
  'qwen/notify/session/recency',suggestionMethod]);

function canSuggest(paths,request) {
  return paths.qwenPrediction === true && typeof paths.onPredictionReady === 'function' &&
    canPromptAcp(paths,request.approvalMode) && ['ask','auto-edit','auto','qwen-yolo'].includes(request.approvalMode) &&
    !request.images?.length && !request.prompt.trimStart().startsWith('/') && !paths.privacy?.contains(request.prompt);
}

// Headless mode would silently start an unrelated chat or forward /compact.
function validateHistory(paths,request,capabilities) {
  const source = paths.nativeFork;
  if (!request.forkFrom && !source && !request.compact) return;
  const valid = request.compact
    ? capabilities.compact && !source && !request.forkFrom && uuid.test(request.sessionId) && request.prompt === '/compact'
    : capabilities.fork === 'turn' && request.forkFrom && !request.sessionId && uuid.test(source?.threadId) &&
      uuid.test(source?.lastTurnId) && !request.prompt.trimStart().startsWith('/');
  if (!valid || request.images?.length || !canPromptAcp(paths,request.approvalMode) ||
      !['ask','auto-edit','auto','qwen-yolo'].includes(request.approvalMode))
    throw new Error('当前 Qwen Code 会话、输入或批准方式无法执行原生历史操作。');
}

// These ACP builds can start an extra memory extraction or suggestion query
// for every delegated message. Restrict the override to the checked schema.
const quietThreadVersions = new Set(['0.28.6','0.30.9','0.35.1','0.36.0']);

// Called once under the desktop's single-instance lock, before accepting
// turns. Concurrent windows can still be using these files during a session.
const runId = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const runSetting = new RegExp('^(?:cognix-qwen-'+runId+'\\.json|'+runId+'\\.json(?:\\.'+runId+'\\.tmp)?)$');
async function cleanupQwenRunSettings(data,env=process.env) {
  if (typeof data !== 'string' || !path.isAbsolute(data)) return;
  const base = path.resolve(data);
  if (path.dirname(base) === base) return;
  const providers = path.join(base,'provider-sessions');
  const directory = path.join(providers,'run-settings');
  try {
    for (const folder of [base,providers,directory]) if (!(await fs.lstat(folder)).isDirectory()) return;
    const expected = path.join(await fs.realpath(base),'provider-sessions','run-settings');
    if (path.relative(expected,await fs.realpath(directory))) return;
    const keep = new Set(Object.entries(env).filter(([key,value])=>
      /^QWEN_CODE_SYSTEM_(?:SETTINGS|DEFAULTS)_PATH$/i.test(key) && typeof value === 'string'
    ).map(([,value])=>path.basename(value).toLowerCase()));
    for (const name of await fs.readdir(directory)) {
      if (!runSetting.test(name) || keep.has(name)) continue;
      const file = path.join(directory,name);
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.nlink !== 1 || path.relative(expected,await fs.realpath(file)) !== name) continue;
        // Legacy overlays and effortDefaults() use bare UUIDs. Require the
        // generated settings shape before removing these less distinct names.
        if (!name.startsWith('cognix-qwen-') && name.endsWith('.json')) {
          if (stat.size > 4*1024*1024) continue;
          const settings = JSON.parse(await fs.readFile(file,'utf8'));
          if (!(settings?.ui?.enableSpeculation === false && settings.ui.enableCacheSharing === false) &&
              typeof settings?.model?.reasoningEffort !== 'string') continue;
        }
        const current = await fs.lstat(file);
        if (current.isFile() && current.nlink === 1 && current.dev === stat.dev && current.ino === stat.ino &&
            current.ctimeMs === stat.ctimeMs) await fs.unlink(file);
      } catch { /* Leave unknown, changed or busy files alone. */ }
    }
  } catch { /* No previous runs, or the private directory is unavailable. */ }
}

// Qwen 0.x starts follow-up generation itself on ACP end_turn, even when
// the client ignores the notification. Give just this process its own UI
// override. Keep operator settings and their original defaults location.
// The headless CLI has different permission rules: never switch transports.
async function prepareQwenSuggestions(turn,version) {
  const {paths,request} = turn;
  const capabilities = cliCapabilities('qwen',version);
  validateHistory(paths,request,capabilities);
  const acp = request.images?.length || (canPromptAcp(paths,request.approvalMode) &&
    request.approvalMode && !/^\/goal(?:\s|$)/.test(request.prompt.trimStart()));
  const quiet = paths.projectThreadTurn === true && quietThreadVersions.has(version);
  if (!acp || paths.qwenSubscription || (!capabilities.prediction && !quiet)) {
    paths.qwenPrediction = false;
    return;
  }
  paths.qwenPrediction = !quiet && canSuggest(paths,request);
  try {
    await applySuggestionSettings(turn,quiet);
  } catch {
    // Never replace a policy we cannot parse, or block the main chat when
    // a temporary override is unavailable. Leave the original CLI in charge.
    paths.qwenPrediction = false;
  }
}

async function applySuggestionSettings({paths,cwd,cleanup},quiet) {
  const systemDir = process.platform === 'win32' ? 'C:\\ProgramData\\qwen-code' :
    process.platform === 'darwin' ? '/Library/Application Support/QwenCode' : '/etc/qwen-code';
  const env = {...paths.env};
  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) {
      if (/^QWEN_CODE_SYSTEM_(SETTINGS|DEFAULTS)_PATH$/i.test(key) && key !== key.toUpperCase()) {
        env[key.toUpperCase()] ??= env[key];
        delete env[key];
      }
    }
  }
  const file = path.resolve(cwd,env.QWEN_CODE_SYSTEM_SETTINGS_PATH || path.join(systemDir,'settings.json'));
  let settings = {};
  try {
    const errors = [];
    settings = parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''),errors,{allowTrailingComma:true});
    if (errors.length || !settings || typeof settings !== 'object' || Array.isArray(settings) ||
        (settings.ui != null && (typeof settings.ui !== 'object' || Array.isArray(settings.ui)))) {
      throw new Error('Qwen Code 系统设置无效。');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (quiet) {
    if (settings.memory != null && (typeof settings.memory !== 'object' || Array.isArray(settings.memory)))
      throw new Error('Qwen Code 记忆设置无效。');
    // Preserve project instructions, explicit files and all unrelated operator
    // settings. Never persist a preference or change a later manual turn.
    settings.memory = {...settings.memory,enableManagedAutoMemory:false};
  } else if (settings.ui?.enableFollowupSuggestions === false) {
    paths.qwenPrediction = false;
    return;
  }
  // Share no tools with the side query. An explicit CLI or project opt-out
  // still wins when suggestions are enabled in the desktop.
  settings.ui = {...settings.ui, enableSpeculation:false, enableCacheSharing:false,
    ...(!paths.qwenPrediction && {enableFollowupSuggestions:false})};
  const directory = path.join(paths.providerDirectory,'run-settings');
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const overlay = path.join(directory,'cognix-qwen-'+randomUUID()+'.json');
  const handle = await fs.open(overlay,'wx',0o600);
  cleanup.push(()=>fs.rm(overlay,{force:true}));
  try { await handle.writeFile(JSON.stringify(settings)); }
  finally { await handle.close(); }
  env.QWEN_CODE_SYSTEM_DEFAULTS_PATH ||= path.join(path.dirname(file),'system-defaults.json');
  env.QWEN_CODE_SYSTEM_SETTINGS_PATH = overlay;
  paths.env = env;
}

// 0.28 emits one string. 0.30 can instead return a list for Web Shell.
// Never use this extension as a command, reply delta, or conversation event.
function readSuggestion(message,sessionId) {
  const p = message?.params;
  if (message?.method !== suggestionMethod || message.id != null || p?.v !== 1 ||
      p.sessionId !== sessionId || typeof p.promptId !== 'string' || !p.promptId.startsWith(sessionId+'########')) return;
  if (typeof p.suggestion === 'string' && p.suggestion) return p.suggestion;
  if (Array.isArray(p.suggestions) && typeof p.suggestions[0] === 'string') return p.suggestions[0];
}

function validateCapabilities(caps, attachments) {
  const images = attachments.filter(file => file.mime.startsWith('image/'));
  const limits = caps._meta?.imageCapability;
  if (Number.isSafeInteger(limits?.maxImagesPerTurn) && images.length > limits.maxImagesPerTurn) {
    throw new Error('当前 Qwen Code 每轮最多接收 '+limits.maxImagesPerTurn+' 张图片。');
  }
  if (Number.isSafeInteger(limits?.maxBytes) &&
      images.some(file => Buffer.byteLength(file.data,'base64') > limits.maxBytes)) {
    throw new Error('图片超过当前 Qwen Code 声明的大小限制。');
  }
}

function validateSession(result,request,attachments,paths) {
  // The handshake describes the CLI. Only the active model entry describes
  // the modalities used by its wire converter; unsupported blobs become text.
  const models = result?.models;
  const selected = models?.availableModels?.find(model => model.modelId === models.currentModelId);
  const info = selected?._meta;
  if (!info || (request.model && request.model !== info.baseModelId && request.model !== selected.modelId)) {
    throw new Error('Qwen Code 未确认所选模型的原生输入能力，材料尚未发送。');
  }
  const route = {openai:'openai-chat', 'openai-responses':'openai-responses',
    anthropic:'anthropic-messages', gemini:'gemini'}[info.authType];
  if (paths.providerProtocol && route !== paths.providerProtocol) {
    throw new Error('Qwen Code 返回的模型连接与所选供应商协议不一致，材料尚未发送。');
  }
  if (attachments.some(file => file.mime.startsWith('image/')) && info.modalities?.image !== true) {
    throw new Error('当前 Qwen Code 模型未声明原图输入能力。请切换到支持图片的模型。');
  }
  if (attachments.some(file => file.mime === 'application/pdf')) {
    // 0.28.6 preserves the PDF on these wires. Its Responses converter emits
    // an unsupported-media placeholder even when the model advertises PDF.
    const supported = route === 'anthropic-messages' || route === 'gemini' ||
      (route === 'openai-chat' && paths.providerProtocol === 'openai-chat');
    if (!supported || info.modalities?.pdf !== true) {
      throw new Error('此 Qwen 模型或连接未确认可接收原始 PDF。请使用提取文字，或选择支持 PDF 的 Anthropic、Gemini 或明确的 OpenAI Chat 连接。');
    }
  }
}

function promptBlocks(prompt, attachments) {
  // Qwen processes slash commands separately, before it delivers the media.
  if (/^\/[\w:-]+(?:\s|$)/.test(prompt.trimStart())) {
    throw new Error('请切换到 CLI 默认后单独发送 Qwen 斜杠命令，或改用普通文字提问。');
  }
  // The CLI scans each text block for @absolute-image-path and extension
  // mentions. Splitting immediately after @ keeps literal text while allowing
  // only the attachments explicitly selected in the desktop composition.
  const blocks = prompt.split(/(?<=@)/u).map(text => ({type:'text',text}));
  // The ACP resolver appends embedded resources after standalone images.
  // One representation for a mixed turn keeps the user's source order.
  const mixed = attachments.some(file => file.mime === 'application/pdf');
  for (const [index, file] of attachments.entries()) {
    if (!mixed && file.mime.startsWith('image/')) {
      blocks.push({type:'image',mimeType:file.mime,data:file.data});
    } else if (file.mime === 'application/pdf' || file.mime.startsWith('image/')) {
      blocks.push({type:'resource',resource:{
        uri:'cognix-attachment://local/'+(index+1)+'/'+encodeURIComponent(file.name),
        mimeType:file.mime,blob:file.data,
      }});
    } else throw new Error('Qwen 原生附件仅支持图片或 PDF。');
  }
  return blocks;
}

function launchQwenMediaTurn(paths,request,cwd,emit,attachments,killTree) {
  return launchAcpMediaTurn(paths,request,cwd,emit,attachments,killTree,{
    label:'Qwen Code',agentName:'qwen-code',command:'qwen-acp',useProviderProtocol:true,
    branchMethod:'qwen/control/session/branch',
    branchArgs:ref => ({sessionId:ref.threadId,atRecordId:ref.lastTurnId}),
    compactCommand:'compress',
    compactConfirmed:update => update?._meta?.source === 'slash_command' && update._meta.contextCompression?.phase === 'done',
    readNativeTurnId(message) {
      // The extension accepts the checkpoint, not the assistant record UUID.
      const id = message.result?._meta?.['qwen.branchPoint']?.checkpointUuid;
      if (message.result?.stopReason === 'end_turn' && typeof id === 'string' && uuid.test(id)) return id;
    },
    desktopApprovals:canPromptAcp(paths,request.approvalMode),
    createGuidance:!request.prompt.trimStart().startsWith('/') &&
      ['ask','auto-edit','auto','qwen-yolo'].includes(request.approvalMode)
      ? (agentInfo,emit) => qwenGuidance(paths.harnessVersion,agentInfo,emit,paths.privacy) : undefined,
    approvalMode:mode => ({ask:'default','qwen-yolo':'yolo'}[mode] || mode),
    validateCapabilities,validateSession,promptBlocks,notifications,
    readSuggestion:!attachments.length && canSuggest(paths,request) ? readSuggestion : undefined,
  });
}

module.exports = {launchQwenMediaTurn,prepareQwenSuggestions,cleanupQwenRunSettings};
