'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {providerProfile,supportsConnection,supportedProtocols} = require('./provider-runtime.cjs');
const {nativeAssistants,changeNativeAssistant} = require('./native-assistants.cjs');
const {locations} = require('./cli-extensions-catalog.cjs');
const {subscriptionId} = require('./qwen-subscription-profile.cjs');

const actions = new Set(['add','edit','acknowledge','install','update','enable','disable','remove','reconnect','authorize','cancelAuth','logout']);
const extensionAdapters = new Set(['codex','gemini','qwen','stepcode']);

// These 0.x families share recognizable local declaration formats. Inspect
// the files, without using chat/approval compatibility to grant write access.
// In particular, native Qwen 1.x uses a different profile from Qwen 0.x.
function supportsDeclarations(harness,version) {
  return extensionAdapters.has(harness) && /^0\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version);
}

async function readOnlyCatalog(base,env) {
  const {harness,workspace} = base;
  const rows = await require('./cli-extensions.cjs').localDeclarations(harness,env,workspace);
  const notices = ['仅显示本地声明，未启动扩展或检查连接。此版本尚不支持在 CogniX 中更改或调用扩展。'];
  if (harness === 'gemini' || harness === 'qwen') {
    const assistants = await nativeAssistants(harness,env,workspace);
    rows.push(...assistants.items);
    notices.push(...assistants.notices);
  }
  // Whitelist metadata, dropping write actions, invocation text, full
  // assistant prompts and revisions even for formats we normally manage.
  const items = [...new Map(rows.map(item=>[item.id,item])).values()].map(
    ({id,kind,name,source,scope,description,registration,permissions})=>({
      id,kind,name,source,scope,description,registration,permissions,discovery:'local',
      enabled:null,status:'已发现本地声明，实际状态由 CLI 确认',actions:[],
    }));
  return {...base,readOnly:true,items,addKinds:[],notices};
}

function workspaceKey(harness,cwd) {
  const directory = path.resolve(cwd);
  return JSON.stringify([harness,process.platform === 'win32' ? directory.toLowerCase() : directory]);
}
function profileKey(request) {
  return JSON.stringify(request.providerId ? [request.harness,request.providerId,request.model] : [request.harness]);
}

// Configuration and catalog operations have no need for the model key or
// ChatGPT grant. Keep native home and executable resolution identical to turns.
function managementPaths(paths,home) {
  const env = {};
  for (const [key,value] of Object.entries(paths.env)) {
    if (/^(?:PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|SystemDrive|PROCESSOR_ARCHITECTURE|LANG|LC_.+|TZ|TEMP|TMP|TMPDIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|XDG_(?:CONFIG|DATA|STATE|CACHE)_HOME|HTTPS?_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|COGNIX_(?:(?:USER_)?HARNESS_DIR|HARNESS_PROFILE_DIR|MANAGED_ONLY)|CODEX_HOME|GEMINI_CLI_HOME|GEMINI_CLI_TRUSTED_FOLDERS_PATH|QWEN_HOME|STEP_CODING_AGENT_(?:DIR|SESSION_DIR))$/i.test(key)) env[key] = value;
  }
  return {...paths,env:{...env,...home}};
}

class ExtensionCenter {
  constructor({bridge,read,runDirectory,installed,providerList,isRunning,isWorkspaceRunning,openExtensionAuth,onExtensionAuthChanged}) {
    Object.assign(this,{bridge,read,runDirectory,installed,providerList,isRunning,isWorkspaceRunning,openExtensionAuth,onExtensionAuthChanged});
    this.pending = Promise.resolve();
    this.changing = new Set();
    this.changingWorkspaces = new Set();
  }
  checkStart(request,cwd) {
    if (this.changing.has(profileKey(request))) throw new Error('此连接正在更改扩展配置，完成后可重试。');
    if (cwd && this.changingWorkspaces.has(workspaceKey(request.harness,cwd))) throw new Error('正在更改此工作区的助手，完成后可重试。');
  }
  change(context,operation) {
    if (!actions.has(operation?.type)) throw new Error('未知的扩展操作。');
    const result = this.pending.then(() => this.catalog(context,operation));
    this.pending = result.catch(() => {});
    return result;
  }
  async list(context) {await this.pending;return this.catalog(context,{type:'list'});}
  async cancelAuthorization(providerId) {
    await this.pending;
    await require('./codex-extensions.cjs').cancelCodexExtensionAuth(providerId);
  }
  async catalog(context,op) {
    const harness = context?.harness;
    if (!Object.hasOwn(supportedProtocols,harness)) throw new Error('请选择扩展所属的智能体。');
    const chat = (await this.read()).chats.find(c => c.id === context?.chatId);
    if (!chat || chat.sealed) throw new Error('请打开未锁定的对话后查看扩展。');
    const cwd = await this.runDirectory(chat);
    const selection = chat.harness === harness ? chat : {harness};
    if (selection.providerId === subscriptionId)
      throw new Error('千问订阅通过独立的 Qwen Code 档案运行，此连接不加载扩展或自定义助手。');
    let scope = 'CLI 默认配置', home, directory;
    const paths = this.bridge();
    if (selection.providerId) {
      const provider = (await this.providerList(selection.providerId)).find(row => row.id === selection.providerId);
      if (!provider || provider.connected === false || (selection.providerRevision && selection.providerRevision !== provider.revision) ||
          !provider.models.some(m => m.id === selection.model && m.enabled !== false) ||
          !supportsConnection(harness,{...provider,model:selection.model}))
        throw new Error('本次对话的模型连接已变化，请重新选择后查看扩展。');
      ({home,directory} = providerProfile(paths,harness,selection.model,provider));
      scope = provider.name + ' · ' + selection.model;
    }
    const profile = profileKey(selection);
    const scopeKey = createHash('sha256').update(JSON.stringify([profile,cwd,directory])).digest('hex');
    const info = (await this.installed()).find(item => item.id === harness);
    const base = {scope,scopeKey,harness,workspace:cwd,available:!!info?.available,
      manageable:!!info?.available && !!info.versionVerified && extensionAdapters.has(harness),version:info?.version || ''};
    const supportsAssistants = harness === 'gemini' || harness === 'qwen';
    const assistantChange = supportsAssistants && op.kind === 'agent';
    if ((op.type === 'edit' || op.type === 'acknowledge' || op.kind === 'agent') && !assistantChange) throw new Error('此操作仅适用于支持的工作区助手。');
    const writing = op.type !== 'list';
    if (!base.manageable) {
      if (writing) throw new Error('此 CLI 版本尚无可用的扩展适配。');
      if (base.available && supportsDeclarations(harness,base.version))
        return readOnlyCatalog(base,managementPaths(paths,home).env);
      return {...base,items:[],addKinds:[],notices:[info?.available ? '当前 CLI 版本尚未验证扩展管理。' : '请在智能体管理中安装此 CLI，然后刷新。']};
    }
    if (writing && op.scopeKey !== scopeKey) throw new Error('扩展配置范围已变化，请刷新后重试。');
    const key = assistantChange ? workspaceKey(harness,cwd) : profile;
    const changes = assistantChange ? this.changingWorkspaces : this.changing;
    if (assistantChange && this.isWorkspaceRunning?.(key)) throw new Error('请先结束此智能体在本工作区的任务，再更改助手。');
    if (writing && !assistantChange && !['reconnect','authorize','cancelAuth'].includes(op.type) && this.isRunning(profile)) throw new Error('请先结束此模型连接中正在运行的任务，再更改扩展。');
    if (writing) changes.add(key);
    try {
      if (directory) await fs.mkdir(directory,{recursive:true,mode:0o700});
      const effective = managementPaths(paths,home);
      if (harness === 'qwen') base.qwenSettings = path.join(locations(harness,effective.env,cwd).user,'settings.json');
      effective.extensionProviderId = selection.providerId || '';
      effective.openExtensionAuth = this.openExtensionAuth;
      effective.onExtensionAuthChanged = this.onExtensionAuthChanged;
      if (assistantChange) await changeNativeAssistant(harness,effective.env,cwd,op);
      const catalog = harness === 'codex' ? await require('./codex-extensions.cjs').codexExtensions(effective,cwd,op)
        : await require('./cli-extensions.cjs').cliExtensions(harness,effective,cwd,assistantChange ? {type:'list'} : op);
      if (supportsAssistants) {
        const assistants = await nativeAssistants(harness,effective.env,cwd);
        catalog.items.push(...assistants.items);
        catalog.notices.push(...assistants.notices);
        catalog.addKinds = [...catalog.addKinds,...assistants.addKinds];
      }
      const items = [...new Map(catalog.items.map(item => [item.id,item])).values()];
      // Skill shorthand names cannot address two active declarations individually.
      const skills = new Map();
      for (const item of items) if (item.kind === 'skill' && item.insertText) {
        const name = item.name.toLowerCase();
        if (!skills.has(name)) skills.set(name,[]);
        skills.get(name).push(item);
      }
      for (const group of skills.values()) if (group.length > 1) for (const item of group) {
        item.ambiguous=true;
        delete item.insertText;
      }
      return {...catalog,...base,items};
    } finally {if (writing) changes.delete(key);}
  }
}

module.exports = {ExtensionCenter,profileKey,workspaceKey,managementPaths};
