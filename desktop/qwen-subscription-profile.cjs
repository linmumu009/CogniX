'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {parse} = require('jsonc-parser');

const subscriptionId = 'qwen:subscription';
const subscriptionKind = 'qwen-subscription';
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function qwenSubscriptionDirectory(paths,revision) {
  if (typeof revision !== 'string' || !uuidV4.test(revision) || !path.isAbsolute(paths.providerDirectory || ''))
    throw new Error('千问订阅的授权档案无效。');
  return path.join(paths.providerDirectory,subscriptionKind,revision);
}

function onlyKeys(value,allowed) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => allowed.includes(k));
}

// Qwen's --bare path keeps the operator sandbox, usage statistics and model
// catalog refresh controls. We enforce an operator's account type separately.
function supportedPolicy(data) {
  if (!onlyKeys(data,['tools','privacy','model','security'])) return false;
  if ('tools' in data && (!onlyKeys(data.tools,['executionSandbox','sandbox']) ||
      ('sandbox' in data.tools && data.tools.sandbox !== 'bwrap'))) return false;
  if ('privacy' in data && !onlyKeys(data.privacy,['usageStatisticsEnabled'])) return false;
  if ('model' in data && !onlyKeys(data.model,['catalogRefresh'])) return false;
  if (!('security' in data)) return true;
  if (!onlyKeys(data.security,['auth'])) return false;
  if (!('auth' in data.security)) return true;
  return onlyKeys(data.security.auth,['enforcedType','selectedType']) &&
    Object.values(data.security.auth).every(value => value === subscriptionKind);
}

function systemSettings(paths) {
  const system = {}, base = process.platform === 'win32' ? 'C:\\ProgramData\\qwen-code' :
    process.platform === 'darwin' ? '/Library/Application Support/QwenCode' : '/etc/qwen-code';
  for (const [key,value] of Object.entries(paths.env || {})) {
    if (!/^QWEN_CODE_SYSTEM_(SETTINGS|DEFAULTS)_PATH$/i.test(key) || !value) continue;
    if (!path.isAbsolute(value)) throw new Error('千问订阅需要可核实的绝对系统策略路径。');
    system[key.toUpperCase()] = value;
  }
  const settings = system.QWEN_CODE_SYSTEM_SETTINGS_PATH || path.join(base,'settings.json');
  const defaults = system.QWEN_CODE_SYSTEM_DEFAULTS_PATH || path.join(path.dirname(settings),'system-defaults.json');
  for (const file of new Set([settings,defaults])) {
    let source;
    try {source = fs.readFileSync(file,'utf8');} catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new Error('无法核实 Qwen Code 系统策略，请在官方 CLI 中使用组织配置。');
    }
    const errors = [], data = parse(source.replace(/^\uFEFF/,''),errors);
    if (errors.length || !supportedPolicy(data))
      throw new Error('千问订阅的隔离模式无法完整应用此 Qwen Code 系统策略，请在官方 CLI 中按组织配置使用。');
  }
  return system;
}

function qwenSubscriptionPaths(paths,revision) {
  const directory = qwenSubscriptionDirectory(paths,revision);
  const policy = systemSettings(paths);
  const qwenHome = path.join(directory,'.qwen'), runtime = path.join(directory,'runtime');
  const temp = path.join(directory,'tmp');
  for (const dir of [paths.providerDirectory,path.dirname(directory),directory,qwenHome,runtime,temp]) {
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('千问订阅档案目录不能是链接。');
  }
  // QwenSubscriptionSession stores its own tokens under QWEN_HOME. The
  // account daemon and subsequent CLI processes must see this same revision.
  const env = {};
  for (const [key,value] of Object.entries(paths.env || {})) {
    if (/^(?:PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|SystemDrive|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|LC_\w+|TZ|HTTPS?_PROXY|NO_PROXY|COGNIX_(?:(?:USER_)?HARNESS_DIR|HARNESS_PROFILE_DIR|MANAGED_ONLY))$/i.test(key))
      env[key] = value;
  }
  Object.assign(env,policy,{HOME:directory,USERPROFILE:directory,APPDATA:directory,LOCALAPPDATA:directory,
    XDG_CONFIG_HOME:directory,XDG_DATA_HOME:directory,XDG_STATE_HOME:directory,XDG_CACHE_HOME:directory,
    TEMP:temp,TMP:temp,TMPDIR:temp,QWEN_HOME:qwenHome,QWEN_RUNTIME_DIR:runtime});
  return {...paths,env};
}

function checkSubscriptionTurn(paths,request,provider) {
  if (request.harness !== 'qwen' || request.providerId !== subscriptionId ||
      provider?.id !== subscriptionId || provider.kind !== subscriptionKind ||
      !request.providerRevision || request.providerRevision !== provider.revision ||
      !request.model || request.model !== provider.model || provider.models?.length !== 1 ||
      provider.models[0].id !== request.model || provider.models[0].enabled === false ||
      provider.connected === false || ['apiKey','baseUrl','protocol','accessToken','refreshToken','headers','endpoint','args'].some(k => provider[k] != null || request[k] != null) ||
      paths.providerProtocol || paths.chatGPTAccount)
    throw new Error('千问订阅仅支持 Qwen Code 与当前授权返回的模型。请重新选择该连接。');
  if (paths.ephemeral) throw new Error('临时聊天不能使用千问订阅的持久授权档案。');
  // In 0.28.6 the ACP media transport reloads per-workspace settings even on
  // session restore. Keep account turns on the isolated stream-json transport.
  if (request.images?.length) throw new Error('千问订阅连接仅接收文字。请先提取附件文字再发送。');
  if (request.reasoningEffort) throw new Error('千问订阅连接使用已激活模型的默认思考设置。');
  // Native non-interactive slash commands may load project commands and
  // override the selected model. Qwen excludes comments and paths from them.
  const prompt = request.prompt?.trimStart() || '';
  if (prompt.startsWith('/') && !prompt.startsWith('/*') &&
      !/[/\\]/.test(prompt.slice(1).trimStart().split(/\s+/u,1)[0]))
    throw new Error('千问订阅仅向已激活的模型发送文字。请在独立 Qwen CLI 中使用斜杠命令。');
}

module.exports = {qwenSubscriptionDirectory,qwenSubscriptionPaths,checkSubscriptionTurn,subscriptionId,subscriptionKind};
