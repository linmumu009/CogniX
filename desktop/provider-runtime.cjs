'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {providerEndpoints} = require('./providers.cjs');

// Protocols understood by the native harness configuration generated below.
const wireProtocols = Object.freeze(['openai-chat', 'openai-responses', 'anthropic-messages', 'gemini']);
const supportedProtocols = Object.freeze({
  codex: Object.freeze(['openai-responses']),
  gemini: Object.freeze(['gemini']),
  qwen: wireProtocols,
  // The Windows 0.1.8 binary registers these three adapters.
  stepcode: Object.freeze(['openai-chat','openai-responses','anthropic-messages']),
});

function supportsProtocol(harness, protocol) {
  return Object.hasOwn(supportedProtocols, harness) && supportedProtocols[harness].includes(protocol);
}

function supportsConnection(harness, provider) {
  if (!supportsProtocol(harness,provider.protocol)) return false;
  if (provider.protocol === 'anthropic-messages') return provider.baseUrl.endsWith('/v1');
  // Qwen's Gemini adapter exposes baseUrl but always appends the SDK's v1beta.
  if (harness === 'qwen' && provider.protocol === 'gemini') return provider.baseUrl.endsWith('/v1beta');
  return true;
}

function writeProfile(file, content) {
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(content), {flag:'wx', mode:0o600});
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, {force:true});
  }
}

const stepProtocols = {
  'openai-chat':'openai-completions', 'openai-responses':'openai-responses',
  'anthropic-messages':'anthropic-messages',
};

// Only the main process resolves the provider credential. Settings files name
// the subprocess environment slot; the credential is never a CLI argument.
function providerEnvironment(paths, harness, model, provider) {
  if (!supportsProtocol(harness, provider.protocol)) throw new Error('所选智能体不支持此供应商协议。');
  if (!model) throw new Error('请选择该供应商中的模型。');
  const {baseUrl} = providerEndpoints(provider.baseUrl, provider.protocol, model);
  if (!supportsConnection(harness,{...provider,baseUrl})) throw new Error('此版本的智能体不支持该 API 地址的版本路径。');
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(
    [harness, provider.id, provider.revision, provider.protocol, baseUrl, model])).digest('hex');
  const directory = path.join(paths.providerDirectory, fingerprint);
  fs.mkdirSync(directory, {recursive:true, mode:0o700});
  const env = {...paths.env};
  for (const key of Object.keys(env)) {
    if (/^(?:OPENAI_|AZURE_OPENAI_|CODEX_API_KEY$|QWEN_(?:OAUTH|MODEL|API)|DASHSCOPE_API_KEY$|ANTHROPIC_|GEMINI_API_|GOOGLE_(?:GENAI_|GEMINI_|VERTEX_|API_KEY$|APPLICATION_CREDENTIALS$)|COGNIX_(?:MODEL_|PROVIDER_))/i.test(key)) delete env[key];
  }
  // Gemini attaches these headers verbatim, even when using another gateway.
  delete env.GEMINI_CLI_CUSTOM_HEADERS;
  const secret = provider.apiKey || 'local-no-key';
  env.COGNIX_MODEL_API_KEY = secret;
  if (harness === 'codex') {
    env.CODEX_HOME = directory;
    env.COGNIX_PROVIDER_BASE_URL = baseUrl;
  } else if (harness === 'stepcode') {
    // Step 0.1.8 opens the provider catalog in the parent of its agent dir.
    env.STEP_CODING_AGENT_DIR = path.join(directory, 'agent');
    env.STEP_CODING_AGENT_SESSION_DIR = path.join(directory, 'sessions');
    // Anthropic's SDK appends /v1/messages, while OpenAI appends /responses
    // or /chat/completions to the supplied versioned base URL.
    const endpoint = provider.protocol === 'anthropic-messages' ? baseUrl.replace(/\/v1$/, '') : baseUrl;
    writeProfile(path.join(directory, 'models.json'), {
      providers:{cognix:{baseUrl:endpoint, api:stepProtocols[provider.protocol],
        apiKey:'$COGNIX_MODEL_API_KEY', models:[{id:model}]}},
    });
  } else if (harness === 'qwen') {
    env.QWEN_HOME = directory;
    const type = provider.protocol.startsWith('openai-') ? 'openai'
      : provider.protocol === 'anthropic-messages' ? 'anthropic' : 'gemini';
    const endpoint = type === 'gemini' ? baseUrl.replace(/\/v1(?:alpha|beta)?$/, '')
      : type === 'anthropic' ? baseUrl.replace(/\/v1$/, '') : baseUrl;
    const route = {id:model, baseUrl:endpoint, envKey:'COGNIX_MODEL_API_KEY'};
    if (provider.protocol === 'openai-responses') route.wireApi = 'responses';
    writeProfile(path.join(directory, 'settings.json'), {
      security:{auth:{selectedType:type}}, model:{name:model}, modelProviders:{[type]:[route]},
    });
  } else {
    // Retain the user's existing folder trust decisions when isolating
    // credentials and sessions. The CLI still decides whether to run.
    env.GEMINI_CLI_TRUSTED_FOLDERS_PATH ||= path.join(env.GEMINI_CLI_HOME || os.homedir(), '.gemini','trustedFolders.json');
    env.GEMINI_CLI_HOME = directory;
    env.GEMINI_API_KEY = secret;
    delete env.COGNIX_MODEL_API_KEY;
    const version = baseUrl.slice(baseUrl.lastIndexOf('/') + 1);
    env.GOOGLE_GENAI_API_VERSION = version;
    env.GOOGLE_GEMINI_BASE_URL = baseUrl.slice(0, -version.length - 1);
    writeProfile(path.join(directory, '.gemini', 'settings.json'), {
      security:{auth:{selectedType:'gemini-api-key'}},
    });
  }
  return env;
}

module.exports = {providerEnvironment, supportedProtocols, supportsProtocol, supportsConnection};
