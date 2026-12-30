'use strict';

const {modelAllowsProtocol} = require('../build/shared/model-capabilities.js');
const {withCodexServer} = require('./codex-extensions-rpc.cjs');

// These links open the provider's own signed-in browser session. They carry no local credentials.
const usagePages = Object.freeze({
  chatgpt:'https://chatgpt.com/settings/usage',
  openai:'https://platform.openai.com/usage',
  deepseek:'https://platform.deepseek.com/',
});
const deepseekBases = new Set(['https://api.deepseek.com/v1','https://api.deepseek.com']);
const names = Object.freeze({codex:'Codex', gemini:'Gemini CLI', qwen:'Qwen Code', stepcode:'Step Code',
  antigravity:'Antigravity', zcode:'ZCode', deepseek:'DeepSeek Harness', claude:'Claude Code'});
const text = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,160) : '';
const decimal = value => typeof value === 'string' && /^-?\d{1,24}(?:\.\d{1,16})?$/.test(value) ? value : null;
const plan = value => typeof value === 'string' && value !== 'unknown' ? text(value) || null : null;

function snapshot(source,name) {
  return {source,name,account:null,workspace:null,plan:null,state:'unknown',windows:[],credits:[],
    balances:[],notes:[],usagePage:null,checkedAt:Date.now()};
}

// account/rateLimits/read returns either its legacy bucket or a map of buckets. The
// legacy entry may duplicate the map. Credits and windows belong to their own bucket.
function copyCodexLimits(result, limits) {
  const mapped = Object.entries(limits?.rateLimitsByLimitId || {});
  const buckets = mapped.length ? mapped : [[null, limits?.rateLimits]];
  for (const [key, bucket] of buckets) {
    if (!bucket) continue;
    const name = text(bucket.limitName) || text(bucket.limitId) || text(key);
    if (!result.plan) result.plan = plan(bucket.planType);
    for (const period of ['primary','secondary']) {
      const window = bucket[period];
      if (!Number.isFinite(window?.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) continue;
      const mins = window.windowDurationMins;
      const reset = window.resetsAt;
      result.windows.push({bucket:name,period,usedPercent:window.usedPercent,
        durationMins:Number.isSafeInteger(mins) && mins>0 ? mins : null,
        resetsAt:Number.isSafeInteger(reset) && reset>0 && reset<8640000000000 ? reset*1000 : null});
    }
    const credit = bucket.credits;
    if (credit && typeof credit.unlimited === 'boolean' && typeof credit.hasCredits === 'boolean') {
      result.credits.push({bucket:name, unlimited:credit.unlimited, hasCredits:credit.hasCredits,balance:decimal(credit.balance)});
    }
  }
  if (!result.windows.length && !result.credits.length) result.notes.push('limits-unavailable');
}

async function nativeCodex(paths,cwd,rpc) {
  const result = snapshot('native','Codex');
  try {
    await rpc(paths,cwd,async call => {
      const identity = await call('account/read',{refreshToken:false});
      // The native process may still have ChatGPT credentials when the selected native
      // provider uses a different authentication mechanism. Do not label it with those limits.
      if (identity?.requiresOpenaiAuth !== true) {
        result.notes.push('native-managed');
        return;
      }
      const account = identity.account;
      if (!account) {result.state = 'signed-out';return;}
      if (account.type === 'apiKey') {
        result.state = 'api-key'; result.usagePage = 'openai'; result.notes.push('openai-org');
        return;
      }
      if (account.type !== 'chatgpt') {result.notes.push('native-managed');return;}
      result.state = 'authorized'; result.account = text(account.email) || null; result.plan = plan(account.planType);
      result.usagePage = 'chatgpt';
      try {copyCodexLimits(result, await call('account/rateLimits/read',null));}
      catch {result.notes.push('limits-unavailable');}
    });
  } catch {result.notes.push('native-unavailable');}
  return result;
}

async function readDeepseek(result, provider, providers, fetchImpl) {
  const model = provider.models?.find(item => modelAllowsProtocol(provider,item));
  if (!model) {result.notes.push('balance-unavailable');return;}
  const credential = await providers.resolve(provider.id,model.id,{allowDisabled:true});
  if (!deepseekBases.has(credential.baseUrl) || credential.baseUrl !== provider.baseUrl || credential.revision !== provider.revision) {
    throw new Error('供应商连接已更改，请重新查看。');
  }
  if (!credential.apiKey) {result.notes.push('missing-key');return;}
  try {
    const response = await fetchImpl('https://api.deepseek.com/user/balance', {redirect:'error',
      headers:{authorization:'Bearer '+credential.apiKey,accept:'application/json'},signal:AbortSignal.timeout(10000)});
    if (!response.ok) {
      await response.body?.cancel();
      result.notes.push([401,403].includes(response.status) ? 'balance-denied' : 'balance-unavailable');
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const part of response.body || []) {
      size += part.byteLength;
      if (size > 65536) throw new Error('balance-size');
      chunks.push(part);
    }
    const data = JSON.parse(Buffer.concat(chunks,size).toString('utf8'));
    if (!Array.isArray(data?.balance_infos) || typeof data.is_available !== 'boolean') throw new Error('balance-format');
    const balances = data.balance_infos.filter(item => /^[A-Z]{3}$/.test(item?.currency) && decimal(item.total_balance) !== null)
      .map(item => ({currency:item.currency,total:decimal(item.total_balance),
        granted:decimal(item.granted_balance),purchased:decimal(item.topped_up_balance)}));
    if (balances.length !== data.balance_infos.length) throw new Error('balance-format');
    result.balances = balances; result.state = 'key-verified';
    result.notes.push(data.is_available ? 'balance-sufficient':'balance-insufficient');
  } catch {result.notes.push('balance-unavailable');}
}

function createAccountUsage({providers,chatgpt,qwenAccount,bridge,workspace,rpc=withCodexServer,fetchImpl=fetch}) {
  return {
    async read(selection) {
      const {harness,providerId=''} = selection || {};
      if (!Object.hasOwn(names,harness) || typeof providerId !== 'string') throw new Error('请选择有效的模型连接。');
      if (!providerId) {
        if (harness === 'codex') {
          const cwd = typeof workspace === 'function' ? await workspace(selection) : workspace;
          return nativeCodex(bridge(),cwd,rpc);
        }
        const result = snapshot('native',names[harness]);
        result.notes.push(['gemini','qwen','stepcode'].includes(harness) ? 'native-'+harness : 'native-managed');
        return result;
      }
      if (providerId === 'qwen:subscription') {
        if (harness !== 'qwen') throw new Error('Qwen 订阅连接仅适用于 Qwen Code。');
        const result = snapshot('qwen-subscription','Qwen Code');
        result.state = qwenAccount.list().length ? 'authorized' : 'signed-out';
        result.notes.push('qwen-subscription');
        return result;
      }
      if (providerId.startsWith('chatgpt:')) {
        if (harness !== 'codex') throw new Error('ChatGPT 账号连接适用于 Codex。');
        const row = (await chatgpt.list()).accounts.find(entry => entry.id === providerId);
        if (!row) throw new Error('此 ChatGPT 账号连接已不存在，请重新选择。');
        const result = snapshot('siwc',row.name);
        result.account = text(row.email) || null;
        result.workspace = text(row.workspace) || null;
        result.state = row.connected ? 'authorized' : 'signed-out'; result.usagePage = 'chatgpt';
        result.notes.push('siwc-settings');
        return result;
      }
      const row = (await providers.list()).find(entry => entry.id === providerId);
      if (!row) throw new Error('供应商连接已不存在，请重新选择。');
      const result = snapshot('provider',row.name);
      result.state = row.hasKey ? 'saved-key' : 'keyless';
      if (deepseekBases.has(row.baseUrl)) {
        result.usagePage = 'deepseek';
        if (row.hasKey) await readDeepseek(result,row,providers,fetchImpl);
        else result.notes.push('missing-key');
      } else if (row.baseUrl === 'https://api.openai.com/v1') {
        result.usagePage = 'openai'; result.notes.push('openai-org');
      } else result.notes.push('provider-unavailable');
      return result;
    },
  };
}

module.exports = {createAccountUsage,usagePages};
