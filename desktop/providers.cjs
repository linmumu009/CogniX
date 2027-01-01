'use strict';

const {randomUUID} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {JsonFile} = require('./storage.cjs');
const capabilities = require('../build/shared/model-capabilities.js');

const protocols = [
  {id:'openai-chat', name:'OpenAI Chat Completions'},
  {id:'openai-responses', name:'OpenAI Responses'},
  {id:'anthropic-messages', name:'Anthropic Messages'},
  {id:'gemini', name:'Gemini API'},
];
const providerTemplates = [
  {id:'openai', name:'OpenAI', endpoints:{
    'openai-responses':'https://api.openai.com/v1','openai-chat':'https://api.openai.com/v1'}},
  {id:'deepseek', name:'DeepSeek', endpoints:{
    'openai-chat':'https://api.deepseek.com/v1','openai-responses':'https://api.deepseek.com',
    'anthropic-messages':'https://api.deepseek.com/anthropic/v1'}},
  {id:'dashscope', name:'阿里云百炼（中国内地）', endpoints:{
    'openai-chat':'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'openai-responses':'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'anthropic-messages':'https://dashscope.aliyuncs.com/apps/anthropic'}},
  {id:'anthropic', name:'Anthropic', endpoints:{'anthropic-messages':'https://api.anthropic.com/v1'}},
  {id:'google', name:'Google Gemini', endpoints:{gemini:'https://generativelanguage.googleapis.com/v1beta'}},
];

const maxModels = 8192;
const maxCatalogBytes = 8 * 1024 * 1024;
const modelIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.:@+/\-]{0,255}$/;

function providerId(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) {
    throw new Error('供应商 ID 应以小写字母或数字开头，可包含小写字母、数字、连字符和下划线，最多 64 个字符。');
  }
  return value;
}

function label(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string' || value.length > 200 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('显示名称无效。');
  return value.trim() || fallback;
}

function modelId(value, protocol) {
  if (typeof value !== 'string') throw new Error('模型 ID 无效。');
  const id = protocol === 'gemini' ? value.trim().replace(/^models\//, '') : value.trim();
  if (!modelIdPattern.test(id) || id.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('模型 ID 无效或超出 CLI 长度限制。');
  }
  return id;
}

function providerEndpoints(input, protocol, selectedModel) {
  if (!protocols.some(item => item.id === protocol)) throw new Error('请选择支持的 API 协议。');
  if (typeof input !== 'string' || !/^https?:\/\//i.test(input.trim()) ||
      input.length > 2048 || /[\s\\?#]/.test(input.trim())) {
    throw new Error('请输入不含查询参数及片段的 API 基础地址。');
  }
  let url;
  try { url = new URL(input.trim()); } catch { throw new Error('API 地址无效。'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('API 地址应使用 HTTP 或 HTTPS，请将凭据填写在密钥栏。');
  }
  if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '[::1]' &&
      !/^127\.\d+\.\d+\.\d+$/.test(url.hostname)) {
    throw new Error('远程 API 地址应使用 HTTPS，本机回环地址可以使用 HTTP。');
  }
  const version = protocol === 'gemini' ? 'v1beta' : 'v1';
  let prefix = url.pathname.replace(/\/+$/, '');
  // Accept a full endpoint pasted from a provider's documentation as well as its base URL.
  prefix = prefix.replace(/\/(?:chat\/completions|responses|messages|models(?:\/[^/]+:(?:streamGenerateContent|generateContent))?)$/, '');
  // DeepSeek documents POST /responses. Preserve an explicitly saved /v1.
  const deepseekResponses = protocol === 'openai-responses' && url.origin === 'https://api.deepseek.com' && !prefix;
  if (!deepseekResponses && !/\/v\d+(?:(?:alpha|beta)\d*)?$/i.test(prefix)) prefix += '/' + version;
  const baseUrl = url.origin + prefix;
  const paths = {'openai-chat':'chat/completions', 'openai-responses':'responses', 'anthropic-messages':'messages'};
  let resource = paths[protocol];
  if (protocol === 'gemini') {
    const id = selectedModel ? modelId(selectedModel, protocol) : 'MODEL_ID';
    resource = 'models/' + id.split('/').map(encodeURIComponent).join('/') + ':streamGenerateContent';
  }
  return {baseUrl, modelsUrl:baseUrl + '/models', requestUrl:baseUrl + '/' + resource};
}

// Keep old records readable for backup and editing, but reject mismatched
// paths before saving, resolving a key or sending a discovery request.
function checkMessagesRoute(protocol, baseUrl) {
  const route = capabilities.bailianMessagesRoute({protocol,baseUrl});
  if (route?.needsCorrection) throw new Error('百炼的 Anthropic Messages 地址应以 /apps/anthropic 结尾，请保留原域名并修改路径。');
  return route;
}

function modelSelection(input, protocol) {
  if (!Array.isArray(input) || input.length > maxModels) {
    throw new Error('模型目录无效或超过 ' + maxModels + ' 个模型。');
  }
  const models = new Map();
  for (const item of input) {
    const id = modelId(item?.id, protocol);
    if (models.has(id)) throw new Error('模型 ID 重复，请检查模型目录。');
    const list = item.protocols;
    if (list !== undefined && (!Array.isArray(list) || !list.length || list.length > protocols.length ||
        new Set(list).size !== list.length || list.some(type => !protocols.some(option => option.id === type))))
      throw new Error('模型的可用协议无效，请重新选择。');
    models.set(id, {id, name:label(item.name, id), ...capabilities.normalize(item),
      ...(list && {protocols:[...list]}),
      ...(item.reasoningLevelsSource==='catalog' && Array.isArray(item.reasoningLevels) && {reasoningLevelsSource:'catalog'}),
      ...(item.enabled === false && {enabled:false})});
  }
  return [...models.values()];
}

const claudeRoles = ['main','haiku','sonnet','opus','subagent'];

function claudeSettings(input,models) {
  if (!input) return;
  const settings = {};
  for (const role of claudeRoles) {
    if (!input[role]) continue;
    const model = models.find(item => item.id === input[role]);
    if (!model || model.enabled === false)
      throw new Error('Claude Code 使用的模型已移除或停用，请先调整模型分配。');
    if (!capabilities.modelAllowsProtocol({protocol:'anthropic-messages'},model))
      throw new Error('Claude Code 已分配此模型，请先调整分配再取消 Messages 协议。');
    settings[role] = input[role];
  }
  if (input.longContext === true) settings.longContext = true;
  if (input.nativeTools === true) settings.nativeTools = true;
  if (Object.keys(settings).length) return settings;
}

// The original ID always identifies the original protocol. Additional IDs use a
// reserved namespace so a saved conversation can never resolve to another provider.
function routeId(id,protocol) { return 'api:' + id + ':' + protocol; }
function ownerId(id) { return /^api:([a-z0-9_-]+):[a-z-]+$/.exec(id)?.[1] || id; }

// Only derive routes on the saved origin. Keep the custom gateway prefix.
// Known single-protocol hosts must never get a speculative route.
function switchEndpoint(source,protocol) {
  const {origin} = new URL(source.baseUrl);
  const template = providerTemplates.find(item => Object.values(item.endpoints).some(url => new URL(url).origin === origin));
  if (template && !template.endpoints[protocol]) return;
  const suggested = capabilities.siblingEndpoint(source.baseUrl,source.protocol,protocol);
  if (!suggested && (protocol==='gemini' || capabilities.bailianMessagesRoute({...source,protocol:'anthropic-messages'}))) return;
  const {baseUrl} = providerEndpoints(suggested || source.baseUrl,protocol);
  if (new URL(baseUrl).origin === origin) return baseUrl;
}

function portableProvider(draft) {
  const id = providerId(draft?.id);
  const protocol = draft.protocol;
  const {baseUrl} = providerEndpoints(draft.baseUrl,protocol);
  const models = modelSelection(draft.models,protocol);
  const seen = new Set([protocol]);
  const routes = [];
  if (draft.routes != null && (!Array.isArray(draft.routes) || draft.routes.length > protocols.length - 1))
    throw new Error('供应商协议列表无效。');
  for (const item of draft.routes || []) {
    const {protocol:extra,baseUrl:address} = item || {};
    if (seen.has(extra)) throw new Error('同一供应商的每种协议只能添加一次。');
    const target = providerEndpoints(address,extra);
    if (new URL(target.baseUrl).origin !== new URL(baseUrl).origin)
      throw new Error('共用密钥的协议必须使用相同的域名和端口。其他地址请单独添加供应商。');
    routes.push({protocol:extra,baseUrl:target.baseUrl});
    seen.add(extra);
  }
  const claude = seen.has('anthropic-messages') && claudeSettings(draft.claude,models);
  return {id,name:label(draft.name,id),protocol,baseUrl,models,
    ...(routes.length && {routes}),...(claude && {claude})};
}

function publicProvider(record) {
  const {id,name,protocol,baseUrl,models,revision,claude} = record;
  const routes = record.routes?.map(item => ({protocol:item.protocol,baseUrl:item.baseUrl,revision:item.revision || revision}));
  return {id,name,protocol,baseUrl,models,revision,hasKey:Boolean(record.encryptedKey),
    ...(routes?.length && {routes}),...(claude && {claude:claudeSettings(claude,models)})};
}

function connections(record) {
  const primary = publicProvider(record);
  return [primary,...(primary.routes || []).map(route => ({
    ...route,ownerId:primary.id,id:routeId(primary.id,route.protocol),
    name:primary.name+' · '+protocols.find(item => item.id === route.protocol).name,
    models:primary.models,hasKey:primary.hasKey,...(route.protocol==='anthropic-messages' && primary.claude && {claude:primary.claude}),
  }))];
}

function typedKey(draft, old, baseUrl) {
  const key = draft.apiKey ?? '';
  if (typeof key !== 'string' || key.length > 8192 || /[^\x21-\x7e]/.test(key)) {
    throw new Error('API 密钥不能包含空格、换行或控制字符。');
  }
  if (draft.clearKey === true) {
    if (key) throw new Error('清除密钥和输入新密钥不能同时进行。');
    return '';
  }
  if (key) return key;
  if (old?.encryptedKey && old.baseUrl !== baseUrl) {
    throw new Error('API 地址已变化，请重新填写用于新地址的密钥，或清除已保存密钥。');
  }
  return null;
}

async function readCatalogPage(response, remainingBytes) {
  if (Number(response.headers.get('content-length')) > remainingBytes) {
    await response.body?.cancel();
    throw new Error('模型目录太大，请手动添加需要的模型。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body || []) {
    size += chunk.byteLength;
    if (size > remainingBytes) throw new Error('模型目录太大，请手动添加需要的模型。');
    chunks.push(chunk);
  }
  try { return {payload:JSON.parse(Buffer.concat(chunks, size).toString('utf8')), size}; }
  catch { throw new Error('供应商返回的不是有效模型目录，请检查地址、协议或手动添加。'); }
}

async function fetchModels(fetchImpl, {modelsUrl}, protocol, key) {
  const headers = {accept:'application/json'};
  if (protocol === 'anthropic-messages') headers['anthropic-version'] = '2023-06-01';
  if (key) {
    if (protocol === 'gemini') headers['x-goog-api-key'] = key;
    else if (protocol === 'anthropic-messages') headers['x-api-key'] = key;
    else headers.authorization = 'Bearer ' + key;
  }
  const catalog = new Map();
  const url = new URL(modelsUrl);
  const cursors = new Set();
  const signal = AbortSignal.timeout(20000);
  const getPage = async () => {
    try { return await fetchImpl(url, {headers, signal, redirect:'manual'}); }
    catch { throw new Error('无法连接模型目录，请检查网络和 API 地址后重试。'); }
  };
  let remainingBytes = maxCatalogBytes;
  for (;;) {
    let response = await getPage();
    // Some Anthropic-compatible gateways use the same Bearer convention as Qwen Code's adapter.
    if ([401,403].includes(response.status) && headers['x-api-key'] &&
        url.origin !== 'https://api.anthropic.com') {
      await response.body?.cancel();
      delete headers['x-api-key'];
      headers.authorization = 'Bearer ' + key;
      response = await getPage();
    }
    if (!response.ok) {
      await response.body?.cancel();
      const code = response.status;
      if (code === 401 || code === 403) throw new Error('模型目录鉴权失败，请检查密钥或账号权限。');
      if (code === 404 || code === 405 || code === 501) throw new Error('供应商未提供此模型目录，可检查协议或手动添加模型。');
      if (code >= 300 && code < 400) throw new Error('模型目录发生重定向，请直接填写供应商的最终 API 地址。');
      throw new Error('获取模型目录失败（HTTP ' + code + '），请稍后重试。');
    }
    const {payload, size} = await readCatalogPage(response, remainingBytes);
    remainingBytes -= size;
    const entries = protocol === 'gemini' ? payload?.models : payload?.data;
    if (!Array.isArray(entries)) throw new Error('模型目录格式与所选协议不匹配，可检查协议或手动添加模型。');
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      if (protocol === 'gemini' && Array.isArray(item.supportedGenerationMethods) &&
          !item.supportedGenerationMethods.some(method => ['generateContent','streamGenerateContent'].includes(method))) continue;
      let id, name;
      try {
        id = modelId(protocol === 'gemini' ? item.name : item.id, protocol);
        name = label(item.display_name ?? item.displayName ?? (protocol!=='gemini' ? item.name : undefined), id);
      } catch { continue; }
      catalog.set(id, {id, name,...capabilities.normalize(item)});
      if (catalog.size > maxModels) throw new Error('模型目录太大，请手动添加需要的模型。');
    }
    if (protocol === 'anthropic-messages' && payload.has_more && !payload.last_id) {
      throw new Error('供应商缺少下一页标识，请手动添加模型。');
    }
    const next = protocol === 'gemini' ? payload.nextPageToken :
      protocol === 'anthropic-messages' && payload.has_more ? payload.last_id : undefined;
    if (!next) break;
    if (typeof next !== 'string' || next.length > 8192 || cursors.has(next) || cursors.size >= 100) {
      throw new Error('供应商的分页目录无效，请手动添加模型。');
    }
    cursors.add(next);
    url.searchParams.set(protocol === 'gemini' ? 'pageToken' : 'after_id', next);
  }
  return [...catalog.values()];
}

function dictationRoute(owner,selection) {
  const route = connections(owner).find(r => r.id === selection.providerId && r.revision &&
    r.revision === selection.providerRevision && ['openai-chat','openai-responses'].includes(r.protocol));
  if (!route || new URL(route.baseUrl).origin !== new URL(owner.baseUrl).origin) return null;
  return {providerId:route.id,providerRevision:route.revision,model:modelId(selection.model,route.protocol),
    name:route.name,baseUrl:route.baseUrl};
}

class ProviderStore {
  constructor(filename, safeStorage, fetchImpl = fetch) {
    this.file = new JsonFile(filename);
    this.secrets = safeStorage;
    this.fetch = fetchImpl;
    this.pending = Promise.resolve();
  }

  mutate(operation,shouldWrite = () => true) {
    const task = this.pending.then(async () => {
      const records = await this.records();
      const result = operation(records);
      if (shouldWrite(result)) await this.file.write(records);
      return result;
    });
    this.pending = task.catch(() => {});
    return task;
  }

  async records() {
    const data = await this.file.read();
    if (data === null) return [];
    if (!Array.isArray(data)) throw new Error('供应商配置文件格式错误。');
    return data;
  }

  async list({grouped=false} = {}) {
    await this.pending;
    const records = await this.records();
    return grouped ? records.map(publicProvider) : records.flatMap(connections);
  }

  // One explicit audio destination. It belongs to the selected API connection,
  // never to chat defaults, imported templates or copies of the provider.
  async dictation() {
    await this.pending;
    const owner = (await this.records()).find(row => row.dictation);
    return owner && dictationRoute(owner,owner.dictation) || null;
  }

  setDictation(selection) {
    return this.mutate(records => {
      const owner = selection === null ? null : this.find(records,ownerId(selection?.providerId));
      const route = owner && dictationRoute(owner,selection);
      if (owner && !route) throw new Error('听写连接已变化，请重新选择。');
      for (const row of records) delete row.dictation;
      if (owner) {
        const {providerId,providerRevision,model} = route;
        owner.dictation = {providerId,providerRevision,model};
      }
      return route;
    });
  }

  find(records, id) {
    const match = records.find(entry => entry.id === providerId(id));
    if (!match) throw new Error('供应商连接已不存在，请重新选择。');
    return match;
  }

  credentialStore() {
    if (!this.secrets?.isEncryptionAvailable() ||
        (process.platform === 'linux' && this.secrets.getSelectedStorageBackend?.() === 'basic_text')) {
      throw new Error('系统凭据保护不可用，请解锁系统密钥库后重试。');
    }
    return this.secrets;
  }

  readKey(record) {
    if (!record?.encryptedKey) return '';
    const storage = this.credentialStore();
    try { return storage.decryptString(Buffer.from(record.encryptedKey, 'base64')); }
    catch { throw new Error('无法解锁已保存密钥，请重新输入。'); }
  }

  save(draft, existingId, expected) {
    return this.mutate(records => {
      const id = providerId(draft?.id);
      const old = existingId == null ? null : this.find(records, existingId);
      if (old && old.id !== id) throw new Error('已保存供应商的 ID 不能修改。');
      if (!old && records.some(entry => entry.id === id)) throw new Error('供应商 ID 已存在。');
      if (old && expected && (old.revision !== expected.revision || old.name !== expected.name ||
          !isDeepStrictEqual(publicProvider(old).routes || [],expected.routes || []) ||
          !isDeepStrictEqual(old.models,modelSelection(expected.models,old.protocol)))) {
        throw new Error('此供应商已在其他窗口更改。请重新打开模型设置，确认最新设置后再保存。');
      }
      const data = portableProvider(draft);
      const {protocol,baseUrl,claude} = data;
      const previous = old && publicProvider(old);
      const extra = data.routes || [];
      for (const route of [data,...extra]) checkMessagesRoute(route.protocol,route.baseUrl);
      const key = typedKey(draft,old,baseUrl);
      if (key === null && old?.encryptedKey && extra.some(route =>
        !previous.routes?.some(prior => prior.baseUrl === route.baseUrl && prior.protocol === route.protocol)))
        throw new Error('API 地址已变化，请重新填写用于新地址的密钥，或清除已保存密钥。');
      let sameKey = key === null || (!key && !old?.encryptedKey);
      if (old?.encryptedKey && key) {
        try { sameKey = this.readKey(old) === key; }
        catch { /* Replacement must also work when the old key cannot be unlocked. */ }
      }
      const encryptedKey = sameKey ? old?.encryptedKey || '' :
        key ? this.credentialStore().encryptString(key).toString('base64') : '';
      const revisionFor = (route,prior) => sameKey && prior?.protocol === route.protocol &&
        prior.baseUrl === route.baseUrl && (route.protocol !== 'anthropic-messages' ||
          isDeepStrictEqual(claude,previous.claude)) ? prior.revision : randomUUID();
      const record = {...data,encryptedKey,revision:revisionFor(data,previous)};
      for (const route of extra)
        route.revision = revisionFor(route,previous?.routes?.find(item => item.protocol === route.protocol));
      if (old?.dictation && dictationRoute(record,old.dictation)) record.dictation = old.dictation;
      if (old) records[records.indexOf(old)] = record;
      else records.push(record);
      return publicProvider(record);
    });
  }

  // The renderer supplies no address or secret. Serialize creation with edits
  // and other windows, leaving the original connection and revision intact.
  ensureProtocol(id,revision,model,harness,version) {
    let added = false;
    return this.mutate(records => {
      const owner = this.find(records,ownerId(id));
      const rows = connections(owner);
      const source = rows.find(row => row.id === id);
      const entry = source?.models.find(item => item.id === model);
      if (!source || source.revision !== revision || !entry || entry.enabled === false ||
          !capabilities.modelAllowsProtocol(source,entry)) return null;
      const allowed = capabilities.protocolsForHarness(harness,version);
      const origin = new URL(owner.baseUrl).origin;
      if (new URL(source.baseUrl).origin !== origin) return null;
      const usable = row => allowed.includes(row.protocol) && new URL(row.baseUrl).origin === origin &&
        !capabilities.bailianMessagesRoute(row)?.needsCorrection &&
        capabilities.supportsConnection(harness,{...row,model,models:owner.models});
      const existing = usable(source) ? source : rows.find(usable);
      if (existing) return {id:existing.id,revision:existing.revision};
      for (const protocol of allowed) {
        if (rows.some(row => row.protocol === protocol)) continue;
        const baseUrl = switchEndpoint(source,protocol);
        if (!baseUrl || !usable({protocol,baseUrl}) || modelId(model,protocol) !== model) continue;
        const route = {protocol,baseUrl,revision:randomUUID()};
        (owner.routes ||= []).push(route);
        added = true;
        return {id:routeId(owner.id,protocol),revision:route.revision};
      }
      return null;
    },() => added);
  }

  remove(id) {
    return this.mutate(records => {
      records.splice(records.indexOf(this.find(records, id)), 1);
    });
  }

  updateModel(id, revision, expected, draft) {
    return this.mutate(records => {
      const record = this.find(records,id);
      const [replacement] = modelSelection([draft],record.protocol);
      const index = record.models.findIndex(item => item.id === replacement.id);
      const [previous] = modelSelection([expected],record.protocol);
      if (record.revision !== revision || index < 0 || !isDeepStrictEqual(record.models[index],previous)) {
        throw new Error('供应商或模型已更改。请重新打开模型设置后再试。');
      }
      record.models[index] = replacement;
      claudeSettings(record.claude,record.models);
      return replacement;
    });
  }

  // Transport only. A 401 or 404 still proves reachability. Never attach
  // credentials, follow redirects, request a completion or read the body.
  async probe(input,protocol) {
    const {baseUrl} = providerEndpoints(input,protocol);
    const start = performance.now();
    try {
      const response = await this.fetch(baseUrl,{method:'GET',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(8000)});
      const elapsedMs = Math.round(performance.now()-start);
      await response.body?.cancel().catch(() => {});
      return {status:response.status,elapsedMs};
    } catch (error) {
      const code = error.cause?.code || '';
      if (error.name === 'TimeoutError' || code.includes('TIMEOUT')) throw new Error('连接超时，请检查网络和代理。');
      if (['ENOTFOUND','EAI_AGAIN'].includes(code)) throw new Error('域名解析失败，请检查 API 地址和 DNS。');
      if (/TLS|SSL|CERT/.test(code)) throw new Error('无法建立安全连接，请检查证书和代理。');
      throw new Error('无法连接服务器，请检查地址、端口和网络。');
    }
  }

  async discover(draft, existingId) {
    const endpoints = providerEndpoints(draft?.baseUrl, draft?.protocol);
    if (checkMessagesRoute(draft.protocol,endpoints.baseUrl))
      throw new Error('百炼 Messages 不提供模型列表，请手动添加模型 ID。');
    await this.pending;
    const old = existingId == null ? null : this.find(await this.records(), existingId);
    const saved = old?.routes?.find(route => route.protocol === draft.protocol && route.baseUrl === endpoints.baseUrl);
    const sameOrigin = saved && new URL(saved.baseUrl).origin === new URL(old.baseUrl).origin;
    const key = typedKey(draft,old,sameOrigin ? old.baseUrl : endpoints.baseUrl) ?? this.readKey(old);
    return fetchModels(this.fetch, endpoints, draft.protocol, key);
  }

  async resolve(id, selectedModel, {allowDisabled = false,dictation = false} = {}) {
    await this.pending;
    const owner = this.find(await this.records(),ownerId(id));
    const record = connections(owner).find(route => route.id === id);
    if (!record) throw new Error('供应商连接已不存在，请重新选择。');
    checkMessagesRoute(record.protocol,record.baseUrl);
    if (new URL(record.baseUrl).origin !== new URL(owner.baseUrl).origin)
      throw new Error('共用密钥的协议必须使用相同的域名和端口。其他地址请单独添加供应商。');
    const model = modelId(selectedModel, record.protocol);
    if (dictation) {
      const route = owner.dictation && dictationRoute(owner,owner.dictation);
      if (!route || route.providerId !== id || route.model !== model)
        throw new Error('听写连接已变化，请重新选择。');
      return {id,name:record.name,revision:record.revision,protocol:record.protocol,
        baseUrl:record.baseUrl,apiKey:this.readKey(owner),model};
    }
    const modelInfo = record.models.find(item => item.id === model);
    if (!modelInfo) throw new Error('所选模型已不在此供应商目录中，请重新选择。');
    if (modelInfo.enabled === false && !allowDisabled) throw new Error('当前模型已停用，请重新选择模型。');
    if (!capabilities.modelAllowsProtocol(record,modelInfo))
      throw new Error('当前模型在此供应商上不支持该协议，请重新选择。');
    return {id:record.id, name:record.name, revision:record.revision, protocol:record.protocol,
      baseUrl:record.baseUrl, apiKey:this.readKey(owner), model,
      ...(record.protocol === 'anthropic-messages' && record.claude && {claude:record.claude}),
      modelInfo:capabilities.normalize(capabilities.withProviderReasoning(modelInfo,record))};
  }
}

module.exports = {ProviderStore, providerTemplates, protocols, providerEndpoints, portableProvider, routeId};
