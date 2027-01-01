// One compiled script serves the sandboxed renderer and CommonJS main process.
declare const module: {exports: typeof CognixModelCapabilities} | undefined;

namespace CognixModelCapabilities {
  export const harnessIds = ['codex','gemini','qwen','stepcode','antigravity','zcode','deepseek','claude'] as const;
  export function modelIdPattern(harness?: string): string {
    const id = '[a-zA-Z0-9][a-zA-Z0-9_.\\/:@+\\-]{0,255}';
    return harness === 'zcode' ? id+'(?:\\$[a-zA-Z0-9][a-zA-Z0-9_\\-]*)?' : id;
  }
  export const levels = ['none','off','minimal','low','medium','high','xhigh','max'] as const;
  type Effort = typeof levels[number];
  export function isEffort(value: unknown): value is Effort {
    return typeof value === 'string' && (levels as readonly string[]).includes(value);
  }

  interface ModelCapabilities {
    reasoningLevels?: readonly Effort[];
    defaultReasoningEffort?: Effort;
    reasoningAlternativeProtocol?: 'openai-chat';
    reasoningLevelsSource?: 'catalog' | 'manual';
    maxInputTokens?: number;
    maxOutputTokens?: number;
    contextWindow?: number;
    imageInput?: boolean;
    pdfInput?: boolean;
  }

  interface Model extends ModelCapabilities {
    id: string;
    name?: string;
    enabled?: boolean;
    protocols?: readonly string[];
  }

  type BailianProtocol = 'openai-chat' | 'openai-responses' | 'anthropic-messages';
  interface Provider {
    protocol?: string;
    model?: string;
    baseUrl?: string;
    models?: readonly Model[];
  }

  interface NativeCatalog {
    model?: string;
    effort?: Effort;
    models?: Record<string, ModelCapabilities>;
    aliases?: Record<string, string>;
  }

  interface Route {
    model?: string;
    version?: string;
    connected?: boolean;
    baseUrl?: string;
  }

  interface ReasoningSelection {
    model?: string;
    version?: string;
    preference?: string;
    provider?: Provider;
    modelInfo?: ModelCapabilities;
    native?: NativeCatalog;
  }

  const byHarness: Partial<Record<string, readonly Effort[]>> = {
    codex:['none','minimal','low','medium','high','xhigh','max'],
    stepcode:['off','minimal','low','medium','high','xhigh','max'],
  };
  // Protocol compatibility is independent of the installer channel and of
  // the release catalog (which certifies chat/resume, not every feature).
  const integrations = {
    deepseek:['0.2.3-alpha.3','0.3.0-rc.2'], claude:['2.1.345'],
    codex:['0.117.0','0.173.0','0.177.4','0.178.0-alpha.5','0.178.0'],
    gemini:['0.71.1','0.73.0','0.74.0-preview.0'],
    qwen:['0.28.6','0.30.0','1.0.0-preview.2'],
    stepcode:['0.1.8','0.2.0'], antigravity:['1.5.28','1.5.30'], zcode:['0.18.0'],
  };
  type Harness = keyof typeof integrations;
  // A provider route can be verified independently of the approval transport.
  const reasoningVersions: Partial<Record<Harness, string[]>> = {
    claude:['2.1.348','2.1.352','2.1.354'], deepseek:['0.3.0-rc.4'],
    antigravity:['1.5.31','1.6.0','1.6.1','1.6.5','1.6.7'],
  };
  // Approval transport checks alone do not certify reasoning, questions or goals.
  const approvalVersions: Partial<Record<Harness, string[]>> = {
    stepcode:['0.2.1'], deepseek:['0.3.0-rc.4'], codex:['0.179.0','0.180.0-alpha.5'],
    qwen:['0.30.2-preview.0','0.30.3','0.30.5','0.30.6'], gemini:['0.74.0','0.74.1','0.75.0-preview.0','0.75.0-preview.1'],
    claude:['2.1.348','2.1.352'], antigravity:['1.5.31','1.6.0'],
  };
  // Prediction is a separate transport capability. It does not imply support
  // for any approval mode, tool, model setting or session format.
  const predictionVersions: Partial<Record<Harness, string[]>> = {
    codex:['0.173.0','0.178.0','0.180.0-alpha.2'], claude:['2.1.345','2.1.348','2.1.351'],
    zcode:['0.18.0'], qwen:['0.28.6','0.30.0','0.30.2-preview.0','0.30.3','0.30.5'],
  };
  export function predictionHarness(harness: string) {
    return Object.hasOwn(predictionVersions,harness);
  }
  export function predictionEnabled(prefs:Record<string,unknown>, harness:string) {
    return predictionHarness(harness) && prefs[harness+'Predictions'] === true;
  }
  // dsh pins its file policy when restoring a session. Ask and workspace
  // only differ in how the desktop answers extra permission requests.
  export function deepseekSessionPrefix(mode?: string) {
    if (mode === 'deepseek-read-only') return 'dsh-read-';
    if (mode === 'deepseek-full-access') return 'dsh-full-';
    return ''; // including untagged sessions created before 0.41.2
  }

  export function canResumeDeepseek(id: string, mode?: string) {
    return (/^dsh-(?:read|full)-/.exec(id)?.[0] ?? '') === deepseekSessionPrefix(mode);
  }

  // A turn-addressed fork can safely stop before later replies. Session-only
  // forks require a still resumable tip. Neither follows the approval matrix.
  const turnForkVersions: Partial<Record<Harness,string[]>> = {
    codex:['0.173.0','0.178.0','0.179.0','0.180.0-alpha.2','0.180.0-alpha.5'],
    claude:['2.1.345','2.1.348','2.1.352'],
    qwen:['0.28.6','0.30.3','0.30.5','0.30.6','0.30.2-preview.0'],
    stepcode:['0.1.8','0.2.0','0.2.1'],
    zcode:['0.18.0'],
  };
  // A model change additionally requires validating the target on the wire.
  const modelForkVersions: Partial<Record<Harness,string[]>> = {
    codex:['0.173.0','0.179.0','0.180.0-alpha.5'],
    claude:['2.1.345','2.1.348','2.1.352'],
    stepcode:['0.1.8','0.2.0','0.2.1'],
  };
  const tipForkVersions: Partial<Record<Harness,string[]>> = {
    qwen:['1.0.0-preview.2'], antigravity:['1.5.28','1.5.31','1.6.0'],
  };
  export function cliCapabilities(harness: string, version = '') {
    const known = Object.hasOwn(integrations,harness) && integrations[harness as Harness].includes(version);
    const approvals = known || (Object.hasOwn(approvalVersions,harness) && approvalVersions[harness as Harness]?.includes(version));
    const qwenV1 = harness === 'qwen' && version.startsWith('1.');
    // Newer ACP and Codex releases can negotiate basic interactive approval.
    // Do not extrapolate automatic approval, full access or reasoning flags.
    const match = /^(\d+)\.(\d+)\.\d+(?:[-+][\w.+-]+)?$/.exec(version);
    const negotiable = !!match && (
      harness === 'deepseek' || harness === 'claude' ||
      match[1] === '0' && (harness === 'codex' && +match[2] >= 173 ||
        harness === 'gemini' && +match[2] >= 71 || harness === 'qwen' && +match[2] >= 28) ||
      match[1] === '1' && (harness === 'antigravity' || qwenV1));
    const fork=turnForkVersions[harness as Harness]?.includes?.(version) ? 'turn' :
      tipForkVersions[harness as Harness]?.includes?.(version) ? 'tip' : undefined;
    const compact=fork === 'turn' && ['codex','claude','qwen','stepcode','zcode'].includes(harness);
    return {
      prediction:predictionHarness(harness) && !!predictionVersions[harness as Harness]?.includes(version),
      history:harness==='codex' && !!fork, fork, compact,
      modelFork:fork==='turn' && !!modelForkVersions[harness as Harness]?.includes(version),
      known, qwenV1, approval:approvals ? 'configured' : negotiable ? 'ask' : 'cli',
      reasoning:known || !!reasoningVersions[harness as Harness]?.includes?.(version),
      questions:known && ['codex','zcode'].includes(harness) ||
        harness === 'qwen' && ['0.28.6','0.30.3','0.30.5','1.0.0-preview.2'].includes(version) ||
        harness === 'claude' && ['2.1.345','2.1.348'].includes(version),
      extensionQuestions:known && harness === 'stepcode',
      geminiPlan:harness === 'gemini' && ['0.74.0','0.74.1','0.75.0-preview.0','0.75.0-preview.1'].includes(version),
      media:!['zcode','deepseek'].includes(harness) && (!qwenV1 || version === '1.0.0-preview.2'),
      temporary:!qwenV1 && !['antigravity','zcode','deepseek','claude'].includes(harness),
      goals:harness === 'qwen' && version === '0.28.6',
    } as const;
  }
  // Model IDs from the Google thinking guide and the Gemini CLI 0.71.1
  // generation-config catalog. CLI aliases such as "flash" can resolve to
  // different models according to the account and are deliberately absent.
  export function supportsVersion(harness: string, version?: string): boolean {
    return cliCapabilities(harness,version).reasoning;
  }

  export const supportedProtocols: Readonly<Partial<Record<string, readonly string[]>>> = Object.freeze({
    codex: Object.freeze(['openai-responses']),
    gemini: Object.freeze(['gemini']),
    qwen: Object.freeze(['openai-chat','openai-responses','anthropic-messages','gemini']),
    stepcode: Object.freeze(['openai-chat','openai-responses','anthropic-messages']),
    zcode: Object.freeze(['openai-chat','openai-responses','anthropic-messages']),
    antigravity: Object.freeze(['gemini','openai-chat']),
    deepseek: Object.freeze(['anthropic-messages','openai-chat','openai-responses','gemini']),
    claude: Object.freeze(['anthropic-messages']),
  });

  export function protocolsForHarness(harness: string, version = ''): readonly string[] {
    if (cliCapabilities(harness,version).qwenV1) return ['openai-chat','openai-responses'];
    return Object.hasOwn(supportedProtocols,harness) ? supportedProtocols[harness] ?? [] : [];
  }

  export function supportsProtocol(harness: string, protocol?: string, version = '') {
    return !!protocol && protocolsForHarness(harness,version).includes(protocol);
  }

  // Limit only documented deployments. An identical model ID on a private
  // gateway can have different wire formats. Never infer these from effort levels.
  // https://help.aliyun.com/zh/model-studio/deepseek-v4-1-flash
  // An omitted list follows the provider, including protocols added later.
  // Accept a catalog entry directly to keep filtering large lists linear.
  export function modelAllowsProtocol({protocol,baseUrl,models}: Provider, selection?: string | Model) {
    const entry = typeof selection === 'string' ? models?.find(item => item.id === selection) : selection;
    const model = typeof selection === 'string' ? selection : entry?.id;
    if (entry?.protocols && (!protocol || !entry.protocols.includes(protocol))) return false;
    if (!model || !baseUrl || !protocol || !['deepseek-v4.1-flash','deepseek-v4.1-flash-1214'].includes(model)) return true;
    let url;
    try { url = new URL(baseUrl); } catch { return true; }
    return !isBailian(url) || !!url.port || ['openai-chat','openai-responses','anthropic-messages'].includes(protocol);
  }

  export function antigravityApiModel(model: string) {
    return /^gemini-[\w.-]+$/.test(model);
  }

  export function supportsConnection(harness: string, connection: Provider) {
    const {protocol,baseUrl=''} = connection;
    if (!supportsProtocol(harness,protocol) || !modelAllowsProtocol(connection,connection.model)) return false;
    if (protocol === 'anthropic-messages') return baseUrl.endsWith('/v1');
    // ACP still has to confirm the exact model before sending a prompt.
    if (harness === 'antigravity') {
      if (protocol === 'gemini') return baseUrl.endsWith('/v1beta') &&
        (!connection.model || antigravityApiModel(connection.model));
      // The normalized /v1beta/openai/v1 path is not Google's Chat endpoint.
      // Keep using the native /v1beta route for this provider.
      return documentedProvider(baseUrl) !== 'Google';
    }
    // The Qwen and dsh Gemini adapters use the v1beta SDK endpoint.
    if ((harness === 'qwen' || harness === 'deepseek') && protocol === 'gemini') return baseUrl.endsWith('/v1beta');
    return true;
  }

  const geminiFlashLevels: readonly Effort[] = ['minimal','low','medium','high'];
  const gemini4Levels: Record<string, readonly Effort[]> = Object.freeze({
    'gemini-4-carbon':['low','medium','high'],
    'gemini-4-argon':['low','medium','high'],
    'gemini-4-neon':['low','medium','high','xhigh'],
    'gemini-4-hydrogen':['low','medium','high','xhigh'],
  });
  const geminiLevels: Record<string, readonly Effort[]> = Object.freeze({
    'gemini-3-flash-preview':geminiFlashLevels,
    'gemini-3-pro-preview':['low','high'],
    'gemini-3.1-pro-preview':['low','medium','high'],
    'gemini-3.1-flash-lite':geminiFlashLevels,
    'gemini-3.5-flash-lite':geminiFlashLevels,
    'gemini-3.8-flash':['low','medium','high'],
    ...gemini4Levels,
  });
  const geminiBudgets: Record<string, Partial<Record<Effort, number>>> = Object.freeze({
    'gemini-2.5-pro':{low:1024,medium:8192,high:16384},
    'gemini-2.5-flash':{off:0,low:1024,medium:8192,high:16384},
    'gemini-2.5-flash-lite':{off:0,low:1024,medium:8192,high:16384},
  });
  const qwenStandard: readonly Effort[] = ['low','medium','high'];
  const qwenExtended: readonly Effort[] = [...qwenStandard,'xhigh'];
  const qwenFull: readonly Effort[] = [...qwenExtended,'max'];
  // Exact IDs and wire tiers from Qwen Code 0.28.6's reasoning catalog. The
  // generic gateway path lacks a catalog, so it still needs a model declaration.
  const qwenOpenAi = new Map<string, readonly Effort[]>([
    ...['gpt-5','gpt-5-mini','gpt-5-nano','gpt-5.1','gpt-5.1-codex'].map(id=>[id,qwenStandard] as const),
    ['gpt-5-pro',['high']],
    ...['gpt-5.2','gpt-5.4','gpt-5.4-mini','gpt-5.4-nano','gpt-5.1-codex-max','gpt-5.2-codex','gpt-5.3-codex','gpt-5.5']
      .map(id=>[id,qwenExtended] as const),
    ...['gpt-5.2-pro','gpt-5.4-pro','gpt-5.5-pro'].map(id=>[id,['medium','high','xhigh']] as const),
    ...['gpt-5.6','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna','gpt-6-astra'].map(id=>[id,qwenFull] as const),
  ]);
  const qwen4MaxLevels: readonly Effort[] = ['low','high','xhigh'];
  const qwenCloudTiers = new Map<string, readonly Effort[]>([
    ['qwen3.7-plus',[]],
    ['qwen3.8-max',['low','medium','xhigh']],
    ['qwen3.8-flash',['low','medium','xhigh']],
    ['qwen4-max',qwen4MaxLevels],
    ['deepseek-v4-pro-0813',['low','high','max']],
    ['deepseek-v4.1-flash',['low','high','max']],
  ]);
  // https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-responses
  // https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions
  // The Codex guide lists the 1017 snapshot separately from the rolling DeepSeek ID.
  // https://help.aliyun.com/zh/model-studio/codex
  const qwen38: readonly Effort[] = ['low','medium','xhigh'];
  const lowHighMax: readonly Effort[] = ['low','high','max'];
  const highMax: readonly Effort[] = ['high','max'];
  const bailianReasoning: Array<{ids: string[]; default?: Effort} & Partial<Record<BailianProtocol, readonly Effort[]>>> = [
    {ids:['qwen4-max'], default:'high', 'openai-responses':['none',...qwen4MaxLevels],
      'openai-chat':qwen4MaxLevels, 'anthropic-messages':qwen4MaxLevels},
    {ids:['qwen3.8-max','qwen3.8-max-0902','qwen3.8-flash','qwen3.8-2.4t-a95b','qwen3.8-27b'],
      default:'xhigh', 'openai-responses':['none',...qwen38], 'openai-chat':qwen38},
    {ids:['deepseek-v4.1-flash','deepseek-v4-pro-0813','deepseek-v4-flash-0731'], default:'high',
      'openai-responses':['none',...lowHighMax], 'openai-chat':lowHighMax},
    {ids:['deepseek-v4.1-flash-1017'], default:'high', 'openai-responses':highMax},
    {ids:['deepseek-v4-pro','glm-5.2'], default:'high', 'openai-responses':['none',...highMax], 'openai-chat':highMax},
    {ids:['glm-5.3','glm-5.4'], default:'max', 'openai-responses':lowHighMax, 'openai-chat':lowHighMax},
    {ids:['kimi-k3.1-pro'], default:'max', 'openai-responses':['low','medium','high','max'],
      'openai-chat':['low','medium','high','max']},
    // Direct deployments use their own IDs and protocol contracts.
    // https://help.aliyun.com/zh/model-studio/kimi-api-by-moonshot-ai
    // https://help.aliyun.com/zh/model-studio/stepfun
    {ids:['kimi/kimi-k3.1-pro','kimi/kimi-k3.1-pro-highspeed','kimi/kimi-k3'], default:'max','openai-chat':['max']},
    {ids:['stepfun/step-5','stepfun/step-5-preview','stepfun/step-3.7-flash'],'openai-chat':qwenStandard},
    {ids:['MiniMax/MiniMax-M4','MiniMax/MiniMax-M3.1-Flash'],default:'max','openai-chat':qwenFull},
  ];
  const bailianModels = new Map(bailianReasoning.flatMap(profile=>profile.ids.map(id=>[id,profile] as const)));
  function isBailian(url: URL) {
    const dashscope = ['dashscope.aliyuncs.com','dashscope-intl.aliyuncs.com','dashscope-us.aliyuncs.com',
      'cn-hongkong.dashscope.aliyuncs.com'].includes(url.hostname);
    const workspace = /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|us-east-1|eu-central-1|ap-northeast-1|cn-hongkong)\.maas\.aliyuncs\.com$/.test(url.hostname);
    return url.protocol === 'https:' && (dashscope || workspace);
  }

  // Public API hosts only. A model ID or a user-defined provider name cannot
  // tell us which protocols a proxy implements. Sources: docs/user-guide.md.
  const apiHosts = new Map([
    ['api.openai.com','OpenAI'], ['api.anthropic.com','Anthropic'],
    ['generativelanguage.googleapis.com','Google'], ['api.deepseek.com','DeepSeek'],
    ['coding.dashscope.aliyuncs.com','Bailian'],
    ['api.moonshot.cn','Kimi'], ['api.moonshot.ai','Kimi'], ['open.bigmodel.cn','Zhipu'],
    ['api.minimax.cn','MiniMax'], ['api.minimaxi.com','MiniMax'], ['api.minimax.io','MiniMax'], ['api-us.minimax.io','MiniMax'],
    ['ark.cn-beijing.volces.com','Ark'], ['api.siliconflow.cn','SiliconFlow'], ['openrouter.ai','OpenRouter'],
  ]);

  export function documentedProvider(input: string | URL) {
    let url;
    try { url = typeof input === 'string' ? new URL(input) : input; } catch { return ''; }
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) return '';
    return isBailian(url) ? 'Bailian' : apiHosts.get(url.hostname) || '';
  }

  // Shared by explicit agent switches and the protocol/copy forms. Keep the
  // configured gateway origin and tenant prefix when changing the API suffix.
  export function siblingEndpoint(input: string, from: string, to: string) {
    let url;
    try { url = new URL(input); } catch { return ''; }
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return '';
    if (to === 'gemini' && from !== 'gemini') {
      const vendor = documentedProvider(url);
      if (vendor && vendor !== 'Google') return '';
      let prefix = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages)$/, '');
      // Google's OpenAI compatibility endpoint is /v1beta/openai. Earlier
      // versions of the form may have appended the OpenAI /v1 suffix to it.
      if (from.startsWith('openai-')) prefix = prefix.replace(/\/v1beta\/openai(?:\/v1)?$/, '');
      prefix = prefix.replace(/\/v\d+(?:(?:alpha|beta)\d*)?$/i, '');
      return url.origin + prefix + '/v1beta';
    }
    if (isBailian(url) && !url.port && to !== 'gemini')
      return url.origin + (to === 'anthropic-messages' ? '/apps/anthropic' : '/compatible-mode/v1');
    if (url.origin === 'https://api.deepseek.com' && to !== 'gemini')
      return url.origin + (to === 'anthropic-messages' ? '/anthropic' : to === 'openai-responses' ? '' : '/v1');
    if (from === 'gemini' && to !== 'gemini' && url.origin !== 'https://generativelanguage.googleapis.com')
      return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1(?:beta|alpha)?$/, '') + '/v1';
    return from.startsWith('openai-') && to.startsWith('openai-') ? input : '';
  }

  // Use the normalized provider base, including its single API version marker.
  // Only suggest corrections for known paths, never rewrite saved credentials or custom gateways.
  export function bailianMessagesRoute({protocol,baseUrl}: Provider) {
    if (protocol !== 'anthropic-messages' || !baseUrl) return;
    let url;
    try { url = new URL(baseUrl); } catch { return; }
    if (!isBailian(url) || url.port || url.username || url.password || url.search || url.hash) return;
    const path = '/apps/anthropic/v1';
    if (![path,'/compatible-mode/v1','/v1','/anthropic/v1',path + '/v1'].includes(url.pathname)) return;
    return {baseUrl:url.origin + '/apps/anthropic', needsCorrection:url.pathname !== path};
  }

  // Resolve sparse /models entries at read time so switching providers or
  // changing protocol never carries another route's inferred capabilities.
  export function withProviderReasoning(model: Model | undefined, provider?: Provider): Model | undefined {
    if (!model) return model;
    if (!Array.isArray(model.reasoningLevels) && provider?.baseUrl) {
      if (/^https:\/\/api\.anthropic\.com\/v1$/.test(provider.baseUrl) && provider.protocol==='anthropic-messages') {
        if (/^claude-opus-4-[78]$/.test(model.id)) return {...model,reasoningLevels:qwenFull};
        if (/^claude-(opus|sonnet)-4-6$/.test(model.id))
          return {...model,reasoningLevels:model.id.includes('opus') ? [...qwenStandard,'max'] : qwenStandard};
      }
      if (/^https:\/\/api\.deepseek\.com(?:\/(?:anthropic\/)?v1)?$/.test(provider.baseUrl) &&
          /^deepseek-(?:v4-)?(?:flash|pro)$/.test(model.id)) {
        if (provider.protocol==='openai-responses') return {...model,reasoningLevels:['none',...lowHighMax]};
        if (provider.protocol==='openai-chat' || provider.protocol==='anthropic-messages')
          return {...model,reasoningLevels:lowHighMax};
      }
    }
    const profile=bailianModels.get(model.id);
    if (!profile || Array.isArray(model.reasoningLevels) || !provider?.baseUrl) return model;
    if (provider.protocol !== 'openai-chat' && provider.protocol !== 'openai-responses' && provider.protocol !== 'anthropic-messages') return model;
    let url;
    try { url = new URL(provider.baseUrl); } catch { return model; }
    if (!isBailian(url)) return model;
    const supported=profile[provider.protocol];
    if (!supported) {
      if (provider.protocol === 'openai-responses' && profile['openai-chat'])
        return {...model,reasoningAlternativeProtocol:'openai-chat'};
      return model;
    }
    return {...model,reasoningLevels:[...supported],...(profile.default && {defaultReasoningEffort:model.defaultReasoningEffort ?? profile.default})};
  }
  function qwenWireLevels(protocol?: string,model = '',baseUrl = ''): readonly Effort[] {
    const id=(model.toLowerCase().split('/').at(-1) ?? '').replace(/-\d{4}-\d{2}-\d{2}$/,'');
    if (protocol==='gemini') {
      // The Qwen adapter serializes thinkingLevel; these Google 2.5 models
      // require thinkingBudget. A saved declaration cannot fix that mismatch.
      if (Object.hasOwn(geminiBudgets,id)) return [];
      if (['gemini-4-neon','gemini-4-hydrogen'].includes(id)) return qwenExtended;
      return qwenStandard.filter(level=>!Object.hasOwn(geminiLevels,id) || geminiLevels[id].includes(level));
    }
    if (protocol==='anthropic-messages') {
      if (['claude-opus-4-7','claude-opus-4.7'].includes(id)) return qwenFull;
      if (['claude-opus-4-6','claude-opus-4.6','claude-sonnet-4-6','claude-sonnet-4.6'].includes(id))
        return [...qwenStandard,'max'];
      return qwenStandard;
    }
    if (protocol==='openai-chat') {
      const cloud = qwenCloudTiers.get(id);
      if (cloud && /^https:\/\/maas\.(?:qianwenaiapi|qwencloudapi)\.com(?:\/|$)/i.test(baseUrl)) return cloud;
      if (['k3','kimi-k3'].includes(id)) return ['low','high','max'];
      if (['deepseek-v4-pro','deepseek-v4-flash'].includes(id)) {
        const official=/^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(baseUrl);
        return official ? ['low','high','max'] : ['high','max'];
      }
      return qwenOpenAi.get(id) || qwenExtended;
    }
    return qwenOpenAi.get(id) || qwenFull;
  }
  export function geminiThinkingConfig(model: string,level: Effort) {
    if (Object.hasOwn(geminiLevels,model) && geminiLevels[model].includes(level))
      return {thinkingLevel:level.toUpperCase()};
    const budget = Object.hasOwn(geminiBudgets,model) ? geminiBudgets[model][level] : undefined;
    if (budget !== undefined) return {thinkingBudget:budget};
  }
  export function geminiAliasBase(model: string) {
    // These models postdate 0.71.1's native aliases but the SDK can send
    // their documented levels when the alias supplies the exact model ID.
    return Object.hasOwn(gemini4Levels,model) ? 'chat-base' : model;
  }
  interface CatalogEntry {
    reasoningLevels?: unknown;
    supported_reasoning_levels?: unknown;
    supported_reasoning_efforts?: unknown;
    supportedReasoningEfforts?: unknown;
    defaultReasoningEffort?: unknown;
    default_reasoning_effort?: unknown;
    default_reasoning_level?: unknown;
    effort?: {supported_levels?: unknown; default_level?: unknown};
    capabilities?: {
      reasoning?: {efforts?: unknown};
      effort?: {supported?: unknown} & Partial<Record<Effort, {supported?: unknown}>>;
      image_input?: {supported?: unknown};
    };
    maxInputTokens?: unknown;
    max_input_tokens?: unknown;
    inputTokenLimit?: unknown;
    maxOutputTokens?: unknown;
    max_output_tokens?: unknown;
    outputTokenLimit?: unknown;
    max_completion_tokens?: unknown;
    top_provider?: {max_completion_tokens?: unknown};
    contextWindow?: unknown;
    context_window?: unknown;
    context_length?: unknown;
    input_modalities?: unknown;
    inputModalities?: unknown;
    architecture?: {input_modalities?: unknown};
    imageInput?: unknown;
    pdfInput?: unknown;
  }

  function positive(value: unknown) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }

  export function normalize(input?: unknown): ModelCapabilities {
    const value = (input ?? {}) as CatalogEntry;
    const raw = value.reasoningLevels ?? value.supported_reasoning_levels ?? value.supported_reasoning_efforts ??
      value.supportedReasoningEfforts ?? value.effort?.supported_levels ?? value.capabilities?.reasoning?.efforts;
    const effortMap=value.capabilities?.effort;
    const advertised=Array.isArray(raw) ? raw.map(x => {
      const level=typeof x==='string' ? x : x?.effort ?? x?.reasoningEffort;
      return typeof level==='string' ? level.toLowerCase() : undefined;
    }) : levels.filter(level => effortMap?.[level]?.supported===true);
    const reasoningLevels=levels.filter(level=>advertised.includes(level));
    const hasDeclaration=Array.isArray(raw) || effortMap?.supported===false ||
      levels.some(level=>typeof effortMap?.[level]?.supported==='boolean');
    const defaultReasoningEffort = value.defaultReasoningEffort ?? value.default_reasoning_effort ?? value.default_reasoning_level ?? value.effort?.default_level;
    const maxInputTokens = positive(value.maxInputTokens ?? value.max_input_tokens ?? value.inputTokenLimit);
    const maxOutputTokens = positive(value.maxOutputTokens ?? value.max_output_tokens ?? value.outputTokenLimit ??
      value.max_completion_tokens ?? value.top_provider?.max_completion_tokens);
    const contextWindow = positive(value.contextWindow ?? value.context_window ?? value.context_length);
    const inputs = value.input_modalities ?? value.inputModalities ?? value.architecture?.input_modalities;
    const modalities = Array.isArray(inputs) && inputs.length && inputs.every(v => typeof v === 'string')
      ? inputs.map(v => v.toLowerCase()) : [];
    const imageInput = typeof value.imageInput === 'boolean' ? value.imageInput :
      modalities.length ? modalities.includes('image') : value.capabilities?.image_input?.supported;
    const pdfInput = typeof value.pdfInput === 'boolean' ? value.pdfInput :
      modalities.some(v => ['application/pdf','pdf'].includes(v)) ? true :
      modalities.length && modalities.every(v => v === 'text') ? false : undefined;
    return {...(hasDeclaration && {reasoningLevels}),
      ...(isEffort(defaultReasoningEffort) && {defaultReasoningEffort}),
      ...(maxInputTokens && {maxInputTokens}),...(maxOutputTokens && {maxOutputTokens}),...(contextWindow && {contextWindow}),
      ...(typeof imageInput === 'boolean' && {imageInput}),...(typeof pdfInput === 'boolean' && {pdfInput})};
  }
  export function followsCatalog(model: ModelCapabilities) {
    // Older saved models have no provenance. Keep their explicit choices until
    // the user opts in to updates from the provider.
    return model.reasoningLevelsSource==='catalog' || !Array.isArray(model.reasoningLevels);
  }
  export function refreshCatalogModel(model: Model, item: unknown): Model {
    const {reasoningLevels,defaultReasoningEffort,...metadata}=normalize(item);
    const next={...model,...metadata};
    if (followsCatalog(model)) {
      delete next.reasoningLevels;
      delete next.defaultReasoningEffort;
      delete next.reasoningLevelsSource;
      if (reasoningLevels) Object.assign(next,{reasoningLevels,reasoningLevelsSource:'catalog'});
      if (defaultReasoningEffort && reasoningLevels?.includes(defaultReasoningEffort)) next.defaultReasoningEffort=defaultReasoningEffort;
    }
    return next;
  }
  export function available(harness: string, info?: ModelCapabilities, protocol?: string, route: Route = {}): Effort[] {
    const {model='',version,connected,baseUrl=''}=route;
    if (Object.hasOwn(route,'version') && !supportsVersion(harness,version)) return [];
    if (protocol && !supportsProtocol(harness,protocol,version)) return [];
    let declared=info?.reasoningLevels || [];
    // A manual selection can narrow an official deployment. Private
    // gateways own their catalog, even when they use the same model IDs.
    if (baseUrl && bailianModels.has(model) && protocol) {
      let url;
      try { url=new URL(baseUrl); } catch { return []; }
      if (isBailian(url) && !url.port) {
        const limits=bailianModels.get(model)?.[protocol as BailianProtocol] || [];
        declared=declared.filter(level=>limits.includes(level));
      }
    }
    if (harness === 'gemini' || (['antigravity','deepseek'].includes(harness) && protocol==='gemini')) {
      const official=/^https:\/\/generativelanguage\.googleapis\.com(?:\/|$)/i.test(baseUrl);
      if (official && !/\/v1(?:beta|alpha)?$/.test(baseUrl)) return [];
      return connected && protocol==='gemini' && (official || declared.length) ? levels.filter(level => geminiThinkingConfig(model,level) &&
        (!Array.isArray(info?.reasoningLevels) || declared.includes(level))) : [];
    }
    if (['deepseek','zcode','claude','antigravity'].includes(harness)) {
      if (!connected) return [];
      const wire = protocol==='anthropic-messages' ? qwenFull :
        protocol==='openai-chat' || protocol==='openai-responses' ? byHarness.codex : [];
      return declared.filter(level=>wire?.includes(level));
    }
    if (harness === 'qwen') {
      const supported=qwenWireLevels(protocol,model,baseUrl);
      return declared.filter(level=>supported.includes(level));
    }
    return declared.filter(level => {
      if (!byHarness[harness]?.includes(level)) return false;
      if (harness === 'codex' && level === 'max' && (!version || version === '0.117.0')) return false;
      if (harness === 'stepcode' && protocol === 'openai-chat' && level === 'off') return false;
      if (harness === 'stepcode' && protocol === 'anthropic-messages' && ['xhigh','max'].includes(level)) return false;
      return true;
    });
  }
  const effortGroups: ReadonlyArray<readonly Effort[]> = [['none','off'],['low','minimal'],['medium'],['high'],['max','xhigh']];
  export function quickEfforts(supported: readonly Effort[]) {
    return effortGroups.map(group => group.find(level => supported.includes(level))).filter(level => level !== undefined);
  }
  export function quickEffortFor(level: Effort | '',supported: readonly Effort[]) {
    return level && (effortGroups.find(group=>group.includes(level))?.find(value=>supported.includes(value)) ?? '');
  }

  export function resolveReasoning(harness: string, selection: ReasoningSelection) {
    const {model = '',native,provider,modelInfo,preference,version} = selection;
    const requested = model || (!provider && native?.model) || '';
    const catalog = native?.models ?? {};
    const aliases = native?.aliases ?? {};
    const resolved = !provider && !Object.hasOwn(catalog,requested) && Object.hasOwn(aliases,requested) ? aliases[requested] : requested;
    const listing = modelInfo ? {...modelInfo,id:resolved} : provider?.models?.find(row => row.id === resolved && row.enabled !== false);
    const info = provider ? withProviderReasoning(listing,provider) :
      Object.hasOwn(catalog,resolved) ? catalog[resolved] : undefined;
    const levels = resolved && (!provider || (info && modelAllowsProtocol(provider,listing) &&
      supportsConnection(harness,{...provider,model:resolved}))) ? available(harness,info,provider?.protocol,
      {model:resolved,version,baseUrl:provider?.baseUrl,connected:!!provider}) : [];
    const explicit = isEffort(preference) && levels.includes(preference) ? preference : '';
    // Provider defaults are descriptive metadata, never a user override.
    const effort = explicit;
    return {resolved,info,levels,explicit,effort,quick:quickEfforts(levels),activeQuick:quickEffortFor(effort,levels),
      inherited:native?.effort || info?.defaultReasoningEffort};
  }

  // Some callers can reject impossible requests before asynchronously probing the installed CLI.
  export function canSendWithVerifiedVersion(harness: string, selection: ReasoningSelection) {
    return Object.hasOwn(integrations,harness) &&
      [...integrations[harness as Harness],...(reasoningVersions[harness as Harness] || [])]
        .some(version => resolveReasoning(harness,{...selection,version}).explicit !== '');
  }
}
if (typeof module !== 'undefined') module.exports = CognixModelCapabilities;
