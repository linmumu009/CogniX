'use strict';

// Only surface controls which are both declared by the model and understood by the harness.
const CognixModelCapabilities = (() => {
  const levels = ['none','off','minimal','low','medium','high','xhigh','max'];
  const byHarness = {
    codex:['none','minimal','low','medium','high','xhigh'],
    stepcode:['off','minimal','low','medium','high','xhigh','max'],
    qwen:['low','medium','high','xhigh','max'],
    // 0.71.1 keeps its native thinking config in headless mode.
    gemini:[],
  };
  function positive(value) {return Number.isSafeInteger(value) && value > 0 ? value : undefined;}
  function normalize(value = {}) {
    const raw = value.reasoningLevels ?? value.supported_reasoning_levels ?? value.supported_reasoning_efforts;
    const advertised = Array.isArray(raw) ? raw.map(x => typeof x === 'string' ? x.toLowerCase() : x?.effort) : [];
    const reasoningLevels = levels.filter(level => advertised.includes(level) || value.capabilities?.effort?.[level]?.supported === true);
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
    return {...(reasoningLevels.length && {reasoningLevels}),...(maxInputTokens && {maxInputTokens}),...(contextWindow && {contextWindow}),
      ...(typeof imageInput === 'boolean' && {imageInput}),...(typeof pdfInput === 'boolean' && {pdfInput})};
  }
  function available(harness, info, protocol) {
    return (info?.reasoningLevels || []).filter(level => byHarness[harness]?.includes(level) &&
      !(harness === 'qwen' && protocol === 'gemini' && ['xhigh','max'].includes(level)));
  }
  return {levels,normalize,available};
})();
if (typeof module !== 'undefined') module.exports = CognixModelCapabilities;
