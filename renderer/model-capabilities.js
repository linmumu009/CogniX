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
    return {...(reasoningLevels.length && {reasoningLevels}),...(maxInputTokens && {maxInputTokens}),...(contextWindow && {contextWindow})};
  }
  function available(harness, info, protocol) {
    return (info?.reasoningLevels || []).filter(level => byHarness[harness]?.includes(level) &&
      !(harness === 'qwen' && protocol === 'gemini' && ['xhigh','max'].includes(level)));
  }
  return {levels,normalize,available};
})();
if (typeof module !== 'undefined') module.exports = CognixModelCapabilities;
