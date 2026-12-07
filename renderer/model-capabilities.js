'use strict';

// Only surface controls which are both declared by the model and understood by the harness.
const CognixModelCapabilities = (() => {
  const levels = ['none','off','minimal','low','medium','high','xhigh','max'];
  const byHarness = {
    codex:['none','minimal','low','medium','high','xhigh','max'],
    stepcode:['off','minimal','low','medium','high','xhigh','max'],
  };
  const verifiedVersions = {
    codex:['0.117.0','0.173.0'], stepcode:['0.1.8'], qwen:['0.28.6'], gemini:['0.71.1'],
  };
  // Model IDs from the Google thinking guide and the Gemini CLI 0.71.1
  // generation-config catalog. CLI aliases such as "flash" can resolve to
  // different models according to the account and are deliberately absent.
  const geminiFlashLevels = ['minimal','low','medium','high'];
  const gemini4Levels=Object.freeze({
    'gemini-4-carbon':['low','medium','high'],
    'gemini-4-argon':['low','medium','high'],
    'gemini-4-neon':['low','medium','high','xhigh'],
    'gemini-4-hydrogen':['low','medium','high','xhigh'],
  });
  const geminiLevels = Object.freeze({
    'gemini-3-flash-preview':geminiFlashLevels,
    'gemini-3-pro-preview':['low','high'],
    'gemini-3.1-pro-preview':['low','medium','high'],
    'gemini-3.1-flash-lite':geminiFlashLevels,
    'gemini-3.5-flash-lite':geminiFlashLevels,
    'gemini-3.8-flash':['low','medium','high'],
    ...gemini4Levels,
  });
  const geminiBudgets = Object.freeze({
    'gemini-2.5-pro':{low:1024,medium:8192,high:16384},
    'gemini-2.5-flash':{off:0,low:1024,medium:8192,high:16384},
    'gemini-2.5-flash-lite':{off:0,low:1024,medium:8192,high:16384},
  });
  const qwenStandard = ['low','medium','high'];
  const qwenExtended = [...qwenStandard,'xhigh'];
  const qwenFull = [...qwenExtended,'max'];
  // Exact IDs and wire tiers from Qwen Code 0.28.6's reasoning catalog. The
  // generic gateway path lacks a catalog, so it still needs a model declaration.
  const qwenOpenAi = new Map([
    ...['gpt-5','gpt-5-mini','gpt-5-nano','gpt-5.1','gpt-5.1-codex'].map(id=>[id,qwenStandard]),
    ['gpt-5-pro',['high']],
    ...['gpt-5.2','gpt-5.4','gpt-5.4-mini','gpt-5.4-nano','gpt-5.1-codex-max','gpt-5.2-codex','gpt-5.3-codex','gpt-5.5']
      .map(id=>[id,qwenExtended]),
    ...['gpt-5.2-pro','gpt-5.4-pro','gpt-5.5-pro'].map(id=>[id,['medium','high','xhigh']]),
    ...['gpt-5.6','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna','gpt-6-astra'].map(id=>[id,qwenFull]),
  ]);
  const qwen4MaxLevels = ['low','high','xhigh'];
  const qwenCloudTiers = new Map([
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
  const qwen38 = ['low','medium','xhigh'];
  const lowHighMax = ['low','high','max'];
  const highMax = ['high','max'];
  const bailianReasoning = [
    {ids:['qwen4-max'], default:'high', 'openai-responses':['none',...qwen4MaxLevels],
      'openai-chat':qwen4MaxLevels, 'anthropic-messages':qwen4MaxLevels},
    {ids:['qwen3.8-max','qwen3.8-max-0902','qwen3.8-flash','qwen3.8-2.4t-a95b','qwen3.8-27b'],
      default:'xhigh', 'openai-responses':['none',...qwen38], 'openai-chat':qwen38},
    {ids:['deepseek-v4.1-flash','deepseek-v4-pro-0813','deepseek-v4-flash-0731'], default:'high',
      'openai-responses':['none',...lowHighMax], 'openai-chat':lowHighMax},
    {ids:['deepseek-v4.1-flash-1017'], default:'high', 'openai-responses':highMax},
    {ids:['deepseek-v4-pro','glm-5.2'], default:'high', 'openai-responses':['none',...highMax], 'openai-chat':highMax},
    {ids:['glm-5.3'], default:'max', 'openai-responses':lowHighMax, 'openai-chat':lowHighMax},
    {ids:['glm-5.4'], default:'max', 'openai-responses':lowHighMax},
    {ids:['kimi-k3.1-pro'], default:'max', 'openai-responses':['low','medium','high','max'],
      'openai-chat':['low','medium','high','max']},
    // Direct deployments use their own IDs and protocol contracts.
    // https://help.aliyun.com/zh/model-studio/kimi-api-by-moonshot-ai
    // https://help.aliyun.com/zh/model-studio/stepfun
    {ids:['kimi/kimi-k3.1-pro','kimi/kimi-k3.1-pro-highspeed','kimi/kimi-k3'], default:'max','openai-chat':['max']},
    {ids:['stepfun/step-5','stepfun/step-5-preview','stepfun/step-3.7-flash'],'openai-chat':qwenStandard},
    {ids:['MiniMax/MiniMax-M4','MiniMax/MiniMax-M3.1-Flash'],default:'max','openai-chat':qwenFull},
  ];
  const bailianModels = new Map(bailianReasoning.flatMap(profile=>profile.ids.map(id=>[id,profile])));
  // Resolve sparse /models entries at read time so switching providers or
  // changing protocol never carries another route's inferred capabilities.
  function withProviderReasoning(model, provider) {
    const profile=bailianModels.get(model?.id);
    if (!profile || Array.isArray(model.reasoningLevels) || !provider?.baseUrl) return model;
    if (!['openai-chat','openai-responses','anthropic-messages'].includes(provider.protocol)) return model;
    let url;
    try { url = new URL(provider.baseUrl); } catch { return model; }
    const dashscope = ['dashscope.aliyuncs.com','dashscope-intl.aliyuncs.com','dashscope-us.aliyuncs.com',
      'cn-hongkong.dashscope.aliyuncs.com'].includes(url.hostname);
    const workspace = /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|us-east-1|eu-central-1|ap-northeast-1|cn-hongkong)\.maas\.aliyuncs\.com$/.test(url.hostname);
    if (url.protocol !== 'https:' || (!dashscope && !workspace)) return model;
    const supported=profile[provider.protocol];
    if (!supported) {
      if (provider.protocol === 'openai-responses' && profile['openai-chat'])
        return {...model,reasoningAlternativeProtocol:'openai-chat'};
      return model;
    }
    return {...model,reasoningLevels:[...supported],...(profile.default && {defaultReasoningEffort:model.defaultReasoningEffort ?? profile.default})};
  }
  function qwenWireLevels(protocol,model,baseUrl) {
    const id=model?.toLowerCase().split('/').at(-1).replace(/-\d{4}-\d{2}-\d{2}$/,'');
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
      if (/^https:\/\/maas\.(?:qianwenaiapi|qwencloudapi)\.com(?:\/|$)/i.test(baseUrl) && qwenCloudTiers.has(id))
        return qwenCloudTiers.get(id);
      if (['k3','kimi-k3'].includes(id)) return ['low','high','max'];
      if (['deepseek-v4-pro','deepseek-v4-flash'].includes(id)) {
        const official=/^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(baseUrl);
        return official ? ['low','high','max'] : ['high','max'];
      }
      return qwenOpenAi.get(id) || qwenExtended;
    }
    return qwenOpenAi.get(id) || qwenFull;
  }
  function geminiThinkingConfig(model,level) {
    if (Object.hasOwn(geminiLevels,model) && geminiLevels[model].includes(level))
      return {thinkingLevel:level.toUpperCase()};
    if (Object.hasOwn(geminiBudgets,model) && Object.hasOwn(geminiBudgets[model],level))
      return {thinkingBudget:geminiBudgets[model][level]};
  }
  function geminiAliasBase(model) {
    // These models postdate 0.71.1's native aliases but the SDK can send
    // their documented levels when the alias supplies the exact model ID.
    return Object.hasOwn(gemini4Levels,model) ? 'chat-base' : model;
  }
  function positive(value) {return Number.isSafeInteger(value) && value > 0 ? value : undefined;}
  function normalize(value = {}) {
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
      ...(levels.includes(defaultReasoningEffort) && {defaultReasoningEffort}),
      ...(maxInputTokens && {maxInputTokens}),...(contextWindow && {contextWindow}),
      ...(typeof imageInput === 'boolean' && {imageInput}),...(typeof pdfInput === 'boolean' && {pdfInput})};
  }
  function followsCatalog(model) {
    // Older saved models have no provenance. Keep their explicit choices until
    // the user opts in to updates from the provider.
    return model.reasoningLevelsSource==='catalog' || !Array.isArray(model.reasoningLevels);
  }
  function refreshCatalogModel(model, item) {
    const {reasoningLevels,defaultReasoningEffort,...metadata}=normalize(item);
    const next={...model,...metadata};
    if (followsCatalog(model)) {
      delete next.reasoningLevels;
      delete next.defaultReasoningEffort;
      delete next.reasoningLevelsSource;
      if (reasoningLevels) Object.assign(next,{reasoningLevels,reasoningLevelsSource:'catalog'});
      if (reasoningLevels?.includes(defaultReasoningEffort)) next.defaultReasoningEffort=defaultReasoningEffort;
    }
    return next;
  }
  function available(harness, info, protocol, route = {}) {
    const {model,version,connected,baseUrl}=route;
    if (Object.hasOwn(route,'version') && !verifiedVersions[harness]?.includes(version)) return [];
    const declared=info?.reasoningLevels || [];
    if (harness === 'gemini') {
      const official=/^https:\/\/generativelanguage\.googleapis\.com(?:\/|$)/i.test(baseUrl);
      if (official && !/\/v1(?:beta|alpha)?$/.test(baseUrl)) return [];
      return connected && protocol==='gemini' && (official || declared.length) ? levels.filter(level => geminiThinkingConfig(model,level) &&
        (!Array.isArray(info?.reasoningLevels) || declared.includes(level))) : [];
    }
    if (harness === 'qwen') {
      const supported=qwenWireLevels(protocol,model,baseUrl);
      return declared.filter(level=>supported.includes(level));
    }
    return declared.filter(level => {
      if (!byHarness[harness]?.includes(level)) return false;
      if (harness === 'codex' && level === 'max' && version !== '0.173.0') return false;
      if (harness === 'stepcode' && protocol === 'openai-chat' && level === 'off') return false;
      if (harness === 'stepcode' && protocol === 'anthropic-messages' && ['xhigh','max'].includes(level)) return false;
      return true;
    });
  }
  function automaticEffort(supported,model='',declaredDefault) {
    if (supported.length === 1) return supported[0];
    const kimi=/(?:^|\/)kimi(?:$|[-/._])/i.test(model) || /(?:^|\/)k3(?:-\d{4}-\d{2}-\d{2})?$/i.test(model);
    if (kimi) return supported.includes(declaredDefault) ? declaredDefault : '';
    if (supported.includes('medium')) return 'medium';
    if (supported.includes('high')) return 'high';
    return '';
  }
  const effortGroups = [['none','off'],['low','minimal'],['medium'],['high'],['max','xhigh']];
  function quickEfforts(supported) {
    return effortGroups.map(group => group.find(level => supported.includes(level))).filter(Boolean);
  }
  function quickEffortFor(level,supported) {
    return effortGroups.find(group=>group.includes(level))?.find(value=>supported.includes(value)) || '';
  }
  return {levels,normalize,available,automaticEffort,quickEfforts,quickEffortFor,withProviderReasoning,followsCatalog,refreshCatalogModel,geminiThinkingConfig,geminiAliasBase,verifiedVersions};
})();
if (typeof module !== 'undefined') module.exports = CognixModelCapabilities;
