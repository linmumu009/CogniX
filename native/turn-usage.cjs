'use strict';

const {tokenCounts:counts,normalizeUsage:normalize} = require('../renderer/conversation-turn.js');
const counter = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const plus = (a,b) => counter(a) !== undefined && counter(b) !== undefined ? counter(a+b) : undefined;

function tokenCounts(input,output,total,cacheRead,cacheWrite,reasoning) {
  return counts({input,output,total,cacheRead,cacheWrite,reasoning});
}

function execUsage(harness,event) {
  if (harness === 'codex' && event.type === 'turn.completed') {
    const u = event.usage;
    return tokenCounts(u?.input_tokens,u?.output_tokens,plus(u?.input_tokens,u?.output_tokens),u?.cached_input_tokens);
  }
  if (harness === 'gemini' && event.type === 'result' && event.status === 'success') {
    const u = event.stats;
    return tokenCounts(u?.input_tokens,u?.output_tokens,u?.total_tokens,u?.cached);
  }
  if (harness === 'qwen' && event.type === 'result' && event.subtype === 'success' && !event.is_error) {
    const u = event.usage;
    return tokenCounts(u?.input_tokens,u?.output_tokens,u?.total_tokens,u?.cache_read_input_tokens,u?.cache_creation_input_tokens);
  }
}

function zcodeUsage(u) {
  // turn.completed aggregates tool rounds. Earlier session.updated notifications
  // contain both request and context data and would count the same calls twice.
  if (u?.source !== 'provider') return;
  return normalize({turn:tokenCounts(u.inputTokens,u.outputTokens,u.totalTokens,u.cacheReadTokens,u.cacheWriteTokens,u.reasoningTokens)});
}

// DSH separates uncached input from both cache buckets. Prefer its exact
// total; only derive a missing total if all four non-overlapping counts exist.
function deepseekCounts(u) {
  if (counter(u?.inputTokens) === undefined || counter(u.outputTokens) === undefined) return;
  const {inputTokens:input,outputTokens:output,cacheReadTokens:read,cacheWriteTokens:write,reasoningTokens:reasoning} = u;
  if ([read,write,reasoning].some(n=>n !== undefined && counter(n) === undefined) || reasoning > output) return;
  const known = plus(plus(input,read ?? 0),write ?? 0);
  const complete = read !== undefined && write !== undefined;
  const total = u.totalTokens === undefined && complete ? plus(known,output) : counter(u.totalTokens);
  if (!total || known === undefined || total-output < known || complete && total-output !== known) return;
  return tokenCounts(total-output,output,total,read,write,reasoning);
}

function acpUsage(result,context) {
  const u = result?.usage;
  return normalize({turn:tokenCounts(u?.inputTokens,u?.outputTokens,u?.totalTokens,u?.cachedReadTokens,u?.cachedWriteTokens,u?.thoughtTokens),
    contextUsed:context?.used,modelContextWindow:context?.size});
}

function contextUpdate(update) {
  const used = counter(update?.used), size = counter(update?.size);
  if (used !== undefined && size > 0) return {used,size};
}

function cumulativeUsage(session,resumed,baseline,modelContextWindow) {
  if (!resumed) return normalize({turn:session,session,modelContextWindow});
  const previous = counts(baseline);
  const turn = {};
  if (session?.total >= previous?.total && session?.input >= previous?.input && session?.output >= previous?.output) {
    for (const key of Object.keys(session)) if (session[key] >= previous[key]) turn[key] = session[key]-previous[key];
  }
  return normalize({turn,session,modelContextWindow});
}

function codexSnapshot(value) {
  return tokenCounts(value?.inputTokens,value?.outputTokens,value?.totalTokens,value?.cachedInputTokens,undefined,value?.reasoningOutputTokens);
}

function usageCollector() {
  const seen = new Set();
  let aggregate;
  return {
    add(identity,sample) {
      if (!sample?.total || identity && seen.has(identity)) return;
      if (identity) seen.add(identity);
      aggregate = aggregate ? Object.fromEntries(Object.keys(aggregate).map(key => [key,plus(aggregate[key],sample[key])])) : sample;
    },
    total:() => counts(aggregate),
  };
}

function qwenResponseUsage(event,usage) {
  if (event.type !== 'assistant') return;
  const id = event.message?.id || event.uuid;
  if (typeof id !== 'string' || !id) return;
  const u = event.message?.usage;
  usage.add(id,tokenCounts(u?.input_tokens,u?.output_tokens,u?.total_tokens,u?.cache_read_input_tokens,u?.cache_creation_input_tokens));
}

function stepUsageCollector() {
  const usage = usageCollector();
  let opened = false;
  return {
    record(event) {
      const message = event.message;
      if (message?.role !== 'assistant') return;
      if (event.type === 'message_start') {opened=true;return;}
      if (event.type !== 'message_end') return;
      const {usage:u,timestamp,id,responseId} = message;
      const canPair = opened; opened = false;
      if (!u || ['error','aborted'].includes(message.stopReason)) return;
      // Step reports uncached input, cache reads and cache writes separately.
      const input = plus(plus(u.input,u.cacheRead),u.cacheWrite);
      const sample = tokenCounts(input,u.output,u.totalTokens,u.cacheRead,u.cacheWrite,u.reasoning);
      const response = responseId || id;
      const identity = typeof response === 'string' && response ? 'id:'+response+':'+(counter(timestamp) ?? '') :
        counter(timestamp) !== undefined ? 'time:'+timestamp+':'+JSON.stringify(sample) : '';
      if (identity || canPair) usage.add(identity,sample);
    },
    finish:() => normalize({turn:usage.total()}),
  };
}

module.exports = {execUsage,acpUsage,zcodeUsage,deepseekCounts,contextUpdate,cumulativeUsage,codexSnapshot,stepUsageCollector,usageCollector,qwenResponseUsage};
