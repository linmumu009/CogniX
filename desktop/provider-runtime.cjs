'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {parse,modify,applyEdits} = require('jsonc-parser');
const {providerEndpoints} = require('./providers.cjs');
const modelCaps = require('../build/shared/model-capabilities.js');

const {supportedProtocols,supportsProtocol,supportsConnection} = modelCaps;

function writeProfileText(file, text) {
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, text, {flag:'wx', mode:0o600});
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, {force:true});
  }
}

// The native extension manager also owns parts of this file. Update only
// our routing fields, keeping the CLI's MCP, skills, hook settings and comments.
function writeRoutingSettings(file, fields) {
  let text = '{}';
  try { text = fs.readFileSync(file,'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  if (bom) text = text.slice(1);
  const errors = [];
  const current = parse(text, errors, {allowTrailingComma:true});
  if (errors.length || !current || typeof current !== 'object' || Array.isArray(current))
    throw new Error('模型连接的 CLI 设置文件格式无效，请先修复 '+path.basename(file)+'。');
  const previous = text;
  for (const [keys,value] of fields) {
    if (JSON.stringify(keys.reduce((node,key) => node?.[key],current)) === JSON.stringify(value)) continue;
    text = applyEdits(text,modify(text,keys,value,{formattingOptions:{insertSpaces:true,tabSize:2}}));
  }
  if (text !== previous) writeProfileText(file,bom+text);
}

// A separate file per turn keeps simultaneous Qwen chats independent.
// Qwen's regular user, workspace and managed policy settings retain precedence.
function effortDefaults(paths,effort) {
  const systemDir = process.platform === 'win32' ? 'C:\\ProgramData\\qwen-code' :
    process.platform === 'darwin' ? '/Library/Application Support/QwenCode' : '/etc/qwen-code';
  const variable = 'QWEN_CODE_SYSTEM_DEFAULTS_PATH';
  const systemFile = paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH || path.join(systemDir,'settings.json');
  const baseFile = paths.env[variable] || path.join(path.dirname(systemFile),'system-defaults.json');
  let settings={};
  try {
    const errors=[];
    settings=parse(fs.readFileSync(baseFile,'utf8').replace(/^\uFEFF/,''),errors,{allowTrailingComma:true});
    if (errors.length || !settings || typeof settings!=='object' || Array.isArray(settings)) throw new Error('智能体的系统默认设置无效。');
  } catch (error) {if (error.code!=='ENOENT') throw error;}
  settings.model={...settings.model,reasoningEffort:effort};
  const file=path.join(paths.providerDirectory,'run-settings',crypto.randomUUID()+'.json');
  writeProfileText(file,JSON.stringify(settings));
  return {file,env:{...paths.env,[variable]:file}};
}

function providerProfile(paths,harness,model,provider,approvalMode) {
  const {baseUrl} = providerEndpoints(provider.baseUrl,provider.protocol,model);
  const identity = [harness,provider.id,provider.revision,provider.protocol,baseUrl,model];
  // Preserve existing workspace sessions. Never let an ID from a different
  // scope restore a pinned policy (including through non-composer clients).
  if (harness === 'deepseek') {
    const scope = modelCaps.deepseekSessionPrefix(approvalMode);
    if (scope) identity.push(scope);
  }
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  // The Windows dsh binary unpacks Koffi under a long pkg cache suffix.
  const directory = path.join(paths.providerDirectory,harness==='deepseek'?'ds-'+fingerprint.slice(0,32):fingerprint);
  const homes = {codex:{CODEX_HOME:directory},qwen:{QWEN_HOME:directory},gemini:{GEMINI_CLI_HOME:directory},
    stepcode:{STEP_CODING_AGENT_DIR:path.join(directory,'agent'),STEP_CODING_AGENT_SESSION_DIR:path.join(directory,'sessions')}};
  return {directory,baseUrl,home:homes[harness]};
}

const piProtocols = {
  'openai-chat':'openai-completions', 'openai-responses':'openai-responses',
  'anthropic-messages':'anthropic-messages', gemini:'google-generative-ai',
};

// dsh consumes these as model-catalog attributes on both ACP provider paths.
// Never use maxInputTokens as a total window, or change the session's provider ID.
function deepseekModel(model,info,custom) {
  const {contextWindow,maxOutputTokens} = modelCaps.normalize(info);
  let maxTokens = maxOutputTokens;
  if (contextWindow) {
    if (maxTokens) maxTokens = Math.min(maxTokens,contextWindow);
    // llm-pi-ai already budgets for the prompt. llm-deepseek 0.3.0-rc.2
    // requests 256k even with a 32k window. When its default would occupy
    // most of the window, leave half for inputs unless a limit is declared.
    else if (!custom && contextWindow < 2 * 256_000) maxTokens = Math.max(1,Math.floor(contextWindow / 2));
  }
  return {id:model,...(contextWindow && {contextWindow}),...(maxTokens && {maxTokens})};
}

// Only the main process resolves the provider credential. Settings files name
// the subprocess environment slot; the credential is never a CLI argument.
function providerEnvironment(paths, harness, model, provider, effort, approvalMode) {
  if (!supportsProtocol(harness, provider.protocol)) throw new Error('所选智能体不支持此供应商协议。');
  if (!model) throw new Error('请选择该供应商中的模型。');
  const {baseUrl,directory,home} = providerProfile(paths,harness,model,provider,approvalMode);
  if (!supportsConnection(harness,{...provider,baseUrl,model})) throw new Error('当前智能体或模型不支持该协议或 API 地址的版本路径。');
  fs.mkdirSync(directory, {recursive:true, mode:0o700});
  const env = {...paths.env,...home};
  // Codex and Claude select the model independently for every invocation.
  // Step reads its catalog from the model profile. Only share its session dir.
  const origin = paths.modelResume;
  if (origin && harness === 'codex') env.CODEX_HOME = origin.home.CODEX_HOME;
  if (origin && harness === 'stepcode') env.STEP_CODING_AGENT_SESSION_DIR = origin.home.STEP_CODING_AGENT_SESSION_DIR;
  for (const key of Object.keys(env)) {
    if (/^(?:OPENAI_|AZURE_OPENAI_|CODEX_API_KEY$|QWEN_(?:OAUTH|MODEL|API)|DASHSCOPE_API_KEY$|ANTHROPIC_|GEMINI_API_|GOOGLE_(?:GENAI_|GEMINI_|VERTEX_|API_KEY$|APPLICATION_CREDENTIALS$)|COGNIX_(?:MODEL_|PROVIDER_))/i.test(key)) delete env[key];
  }
  // Gemini attaches these headers verbatim, even when using another gateway.
  delete env.GEMINI_CLI_CUSTOM_HEADERS;
  const secret = provider.apiKey || 'local-no-key';
  env.COGNIX_MODEL_API_KEY = secret;
  if (harness === 'zcode') {
    // ZCode's personal configuration accepts only a literal credential.
    // Give it a one-turn loopback capability, never the saved key.
    delete env.COGNIX_MODEL_API_KEY;
    env.COGNIX_PROVIDER_PROFILE = directory;
  } else if (harness === 'antigravity') {
    env.COGNIX_PROVIDER_PROFILE = directory;
    if (provider.protocol === 'openai-chat') {
      // The profile is scoped to one provider revision and model. Keep the
      // session helper on that same model and all per-turn data out of it.
      delete env.COGNIX_MODEL_API_KEY;
      const {contextWindow,maxOutputTokens} = modelCaps.normalize(provider.modelInfo);
      const entry = {modelId:model,...(contextWindow && {maxTokens:contextWindow}),
        ...(maxOutputTokens && {maxOutputTokens})};
      writeRoutingSettings(path.join(directory,'.gemini','config','config.json'),[
        [['gateway'],{enabled:true,wireProtocol:'openai'}],
        [['models'],{defaultModelId:model,list:[entry]}],
      ]);
    } else {
      env.COGNIX_PROVIDER_BASE_URL = baseUrl.slice(0,-'/v1beta'.length);
      writeRoutingSettings(path.join(directory,'.gemini','antigravity-cli','settings.json'),[[['modelProvider'],'gemini']]);
    }
  } else if (harness === 'claude' || harness === 'deepseek') {
    env.COGNIX_PROVIDER_PROFILE = origin?.directory || directory;
    env.COGNIX_PROVIDER_BASE_URL = baseUrl.replace(/\/v1$/, '');
    if (harness === 'claude') {
      if (effort) env.COGNIX_PROVIDER_CLAUDE_EFFORT = effort;
      for (const role of ['haiku','sonnet','opus','subagent'])
        env['COGNIX_PROVIDER_CLAUDE_'+role.toUpperCase()] = provider.claude?.[role] || model;
    }
    if (harness === 'deepseek') {
      // All sessions in this scope share this file. Credentials, workspace
      // and both permission controls come from the individual bridge process.
      // Preserve the original Messages provider ID for existing ACP sessions.
      // Other wire formats use dsh's custom provider with its own key slot.
      const custom = provider.protocol !== 'anthropic-messages';
      const models = [deepseekModel(model,provider.modelInfo,custom)];
      if (custom) {
        env.COGNIX_PROVIDER_DSH_CUSTOM = '1';
        env.COGNIX_PROVIDER_BASE_URL = baseUrl;
      }
      writeProfileText(path.join(directory,'cognix.yml'),[
        '- id: sandbox-policy',
        '  config:',
        "    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
        '    workspaceRoot: !!js process.env.DSH_COGNIX_WORKSPACE',
        '- id: approval',
        '  config:',
        "    policy: !!js process.env.DSH_COGNIX_APPROVAL ?? 'ask'",
        '- id: llm-deepseek',
        ...(custom ? [
          '  disabled: true',
          '- id: llm-pi-ai',
          '  config:',
          '    providers:',
          '      cognix:',
          '        apiKeyEnv: DSH_COGNIX_API_KEY',
          '        api: '+piProtocols[provider.protocol],
          '        baseURL: !!js process.env.DSH_COGNIX_BASE_URL',
          '        models: '+JSON.stringify(models),
          '        retryPolicy: {"mode":"normal","maxRetries":0}',
        ] : ['  config: '+JSON.stringify({models})]),
        '- id: acp',
        '  config: '+JSON.stringify({provider:custom?'cognix':'deepseek-official',model}),
        '- id: session-title-llm',
        '  disabled: true',
        '',
      ].join('\n'));
    }
  } else if (harness === 'codex') {
    env.COGNIX_PROVIDER_BASE_URL = baseUrl;
  } else if (harness === 'stepcode') {
    // Step 0.1.8 opens the provider catalog in the parent of its agent dir.
    // Anthropic's SDK appends /v1/messages, while OpenAI appends /responses
    // or /chat/completions to the supplied versioned base URL.
    const endpoint = provider.protocol === 'anthropic-messages' ? baseUrl.replace(/\/v1$/, '') : baseUrl;
    // Step's undocumented/omitted extended tiers clamp to high. Register
    // identity mappings only when the selected gateway model declares them.
    const tiers=modelCaps.available('stepcode',provider.modelInfo,provider.protocol);
    const extended=Object.fromEntries(tiers.filter(tier=>tier==='xhigh' || tier==='max').map(tier=>[tier,tier]));
    writeProfileText(path.join(directory, 'models.json'), JSON.stringify({
      providers:{cognix:{baseUrl:endpoint, api:piProtocols[provider.protocol],
        apiKey:'$COGNIX_MODEL_API_KEY', models:[{id:model,input:provider.modelInfo?.imageInput === false ? ['text'] : ['text','image'],
          ...(provider.modelInfo?.reasoningLevels?.length && {reasoning:true}),
          ...(Object.keys(extended).length && {thinkingLevelMap:extended}),
          ...(provider.modelInfo?.contextWindow && {contextWindow:provider.modelInfo.contextWindow})}]}},
    }));
  } else if (harness === 'qwen') {
    const type = provider.protocol.startsWith('openai-') ? 'openai'
      : provider.protocol === 'anthropic-messages' ? 'anthropic' : 'gemini';
    const endpoint = type === 'gemini' ? baseUrl.replace(/\/v1(?:alpha|beta)?$/, '')
      : type === 'anthropic' ? baseUrl.replace(/\/v1$/, '') : baseUrl;
    const route = {id:model, baseUrl:endpoint, envKey:'COGNIX_MODEL_API_KEY'};
    if (provider.modelInfo?.contextWindow) route.generationConfig={contextWindowSize:provider.modelInfo.contextWindow};
    const modalities = {};
    if (typeof provider.modelInfo?.imageInput === 'boolean') modalities.image = provider.modelInfo.imageInput;
    if (typeof provider.modelInfo?.pdfInput === 'boolean') modalities.pdf = provider.modelInfo.pdfInput;
    if (Object.keys(modalities).length) route.generationConfig = {...route.generationConfig,modalities};
    if (provider.protocol === 'openai-responses') route.wireApi = 'responses';
    writeRoutingSettings(path.join(directory,'settings.json'),[
      [['security','auth'],{selectedType:type}], [['model','name'],model], [['modelProviders'],{[type]:[route]}],
    ]);
  } else {
    // Retain the user's existing folder trust decisions when isolating
    // credentials and sessions. The CLI still decides whether to run.
    env.GEMINI_CLI_TRUSTED_FOLDERS_PATH ||= path.join(paths.env.GEMINI_CLI_HOME || os.homedir(), '.gemini','trustedFolders.json');
    env.GEMINI_API_KEY = secret;
    delete env.COGNIX_MODEL_API_KEY;
    const version = baseUrl.slice(baseUrl.lastIndexOf('/') + 1);
    env.GOOGLE_GENAI_API_VERSION = version;
    env.GOOGLE_GEMINI_BASE_URL = baseUrl.slice(0, -version.length - 1);
    const fields=[[['security','auth'],{selectedType:'gemini-api-key'}]];
    if (effort) fields.push([['modelConfigs','customAliases',geminiEffortAlias(model,effort)],{
      extends:modelCaps.geminiAliasBase(model),
      modelConfig:{model,generateContentConfig:{thinkingConfig:modelCaps.geminiThinkingConfig(model,effort)}},
    }]);
    writeRoutingSettings(path.join(directory,'.gemini','settings.json'),fields);
  }
  return env;
}

// Select an immutable alias per process. Concurrent turns share the provider
// profile and session storage, and the default route still uses the model ID.
function geminiEffortAlias(model,effort) {
  const id=crypto.createHash('sha256').update(model).digest('hex').slice(0,16);
  return 'cognix-effort-'+id+'-'+effort;
}

module.exports = {providerEnvironment, providerProfile, supportedProtocols, supportsProtocol, supportsConnection,effortDefaults,geminiEffortAlias};
