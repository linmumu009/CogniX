'use strict';

// Headless, single-shot. The parent supplies only anonymized binary observations.
// Neither the credential nor the provider's free text leaves this process.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

function question(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 160 ||
      !rows.every(r => Array.isArray(r) && r.length === 2 &&
        typeof r[0] === 'string' && /^[01]{1,32}$/.test(r[0]) && [0, 1].includes(r[1]))) {
    throw new Error('input');
  }
  if (new Set(rows.map(r => r[0])).size !== rows.length) throw new Error('duplicate');
  return [
    '从以下二值字符串的实测分组发明能外推到其他长度的布尔特征。列的顺序可能重要。',
    '给出一个 JSON 数组，含 1 到 8 个候选特征。每个特征是下述表达式。不要输出文字、代码围栏、变量名或预测表。',
    '优先把最能解释两组差别的特征放在第一位。若难以单独表达，可给几个能联合区分的子特征。智能体自己学习组合与正反方向。',
    '整数 1、2、3 表示从左往右第一个、第二个、第三个位，负数 -1、-2 等从右往左编号。不能超过最短串的长度。',
    '表达式可递归组合 ["and",A,B]、["or",A,B]、["xor",A,B]、["not",A]，每个运算严格按给定元数。',
    '还可用 ["any",A]、["all",A]、["odd",A] 扫描所有连续窗口，分别表示至少一次为真、全部为真、为真次数为奇数。不可嵌套扫描。',
    '仅在扫描里用 "i1"、"i2"、"i3" 等表示窗口内第 1、2、3 位，以最大编号决定窗口宽度。窗口从左向右每次平移一位。',
    '"j1"、"j2" 等是相同编号的镜像位置，即从右端反向同步平移。正负整数在扫描内仍指固定位置。',
    '按数据自行设计，可以使用纯粹的子特征。',
    ...[0, 1].map(y => '实测 ' + y + ' 的串 ' + rows.filter(r => r[1] === y).map(r => r[0]).join(' ')),
  ].join('\n');
}

function parse(text) {
  if (typeof text !== 'string' || text.length > 4096 ||
      !/^[\[\]\s,"a-z0-9-]+$/.test(text)) return null;
  function bounded(x, d) {
    if (d > 8) return false;
    if (Array.isArray(x)) return x.length <= 3 && x.every(v => bounded(v, d + 1));
    if (Number.isInteger(x)) return x !== 0 && Math.abs(x) <= 32;
    return typeof x === 'string' && /^(?:[ij][1-8]|and|or|xor|not|all|any|odd)$/.test(x);
  }
  try {
    const a = JSON.parse(text);
    return Array.isArray(a) && a.length <= 8 && a.every(x => bounded(x, 0)) ? a : null;
  } catch { return null; }
}

function extract(result, protocol) {
  const usage = result.usage || {};
  const meta = {};
  for (const [k, v] of [['input_tokens', usage.input_tokens ?? usage.prompt_tokens],
                         ['output_tokens', usage.output_tokens ?? usage.completion_tokens]]) {
    if (Number.isSafeInteger(v) && v >= 0) meta[k] = v;
  }
  let text;
  if (protocol === 'anthropic-messages') {
    const parts = (result.content || []).filter(x => x.type === 'text');
    if (result.stop_reason === 'end_turn' && parts.length === 1) text = parts[0].text;
  } else if (protocol === 'openai-responses') {
    const messages = (result.output || []).filter(x => x.type === 'message' && x.role === 'assistant');
    const parts = messages[0]?.content;
    if (result.status === 'completed' && !result.error && messages.length === 1 &&
        parts?.length === 1 && parts[0].type === 'output_text') text = parts[0].text;
  } else if (protocol === 'openai-chat') {
    const c = result.choices?.[0];
    if (result.choices?.length === 1 && c?.finish_reason === 'stop' && !c.message.tool_calls &&
        (!c.message.role || c.message.role === 'assistant')) text = c.message.content;
  }
  const proposals = parse(text);
  if (!proposals) return {...meta, error: typeof text === 'string' ? 'format' : 'incomplete'};
  return {...meta, proposals};
}

async function main(app, safeStorage) {
  const raw = process.env.DISCOVERY_INPUT;
  delete process.env.DISCOVERY_INPUT;
  if (!raw || raw.length > 15000) return {error: 'input'};
  const packet = JSON.parse(raw);
  if (!packet || Object.keys(packet).sort().join(',') !== 'route,rows' ||
      typeof packet.route !== 'string' || !/^[0-9a-f]{64}$/.test(packet.route)) return {error:'input'};
  const prompt = question(packet.rows);
  const profile = path.join(app.getPath('appData'), 'CogniX');
  app.setName('CogniX');
  app.setPath('userData', profile);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  await app.whenReady();
  const {consult} = require('../cognix/connection.cjs');
  const {ProviderStore, providerEndpoints} = require('../../desktop/providers.cjs');
  const {route, ...info} = await consult({mode: 'study-info'}, profile, safeStorage);
  if (packet.route !== route) return {error: 'stale'};
  const index = JSON.parse(fs.readFileSync(path.join(profile, 'conversations.json'), 'utf8'));
  const effort = index.chats.find(c => c.id === index.selected)?.reasoningEffort;
  const store = new ProviderStore(path.join(profile, 'providers.json'), safeStorage);
  const c = await store.resolve(info.provider, info.model);
  const {requestUrl} = providerEndpoints(c.baseUrl, c.protocol, c.model);
  if (c.protocol !== info.protocol || !requestUrl.startsWith('https://') || !c.apiKey ||
      createHash('sha256').update(JSON.stringify([info,c.revision,requestUrl,effort])).digest('hex') !== route) {
    return {error: 'stale'};
  }
  const headers = {'content-type': 'application/json'};
  const body = {model: info.model, stream: false};
  if (info.protocol === 'anthropic-messages') {
    headers['anthropic-version'] = '2023-06-01';
    headers['x-api-key'] = c.apiKey;
  } else if (['openai-responses','openai-chat'].includes(info.protocol)) {
    headers.authorization = 'Bearer ' + c.apiKey;
  } else return {error: 'protocol'};
  if (info.protocol === 'openai-responses') {
    Object.assign(body, {store: false, input: prompt, max_output_tokens: 4096});
    if (effort && c.modelInfo?.reasoningLevels?.includes(effort)) body.reasoning = {effort};
  } else {
    Object.assign(body, {messages: [{role:'user',content:prompt}], max_tokens:4096});
  }
  const start = Date.now();
  try {
    const res = await fetch(requestUrl, {method:'POST', body:JSON.stringify(body), headers,
      signal:AbortSignal.timeout(90000), redirect:'error', credentials:'omit'});
    if (!res.ok) { await res.body?.cancel(); return {error:'http-' + res.status}; }
    const chunks = [];
    let size = 0;
    for await (const block of res.body) {
      size += block.length;
      if (size > 524288) return {error:'size'};
      chunks.push(block);
    }
    const result = extract(JSON.parse(Buffer.concat(chunks).toString('utf8')), info.protocol);
    return {...result, ms:Date.now()-start};
  } catch (e) {
    return {error:e.name === 'TimeoutError' ? 'timeout' : 'transport'};
  }
}

// Electron loads this entry via its own bootstrap, not as Node's require.main.
if (process.versions.electron && process.type === 'browser') {
  const {app, safeStorage} = require('electron');
  const finish = x => process.stdout.write('DISCOVERY_RESULT ' + JSON.stringify(x) + '\n', () => app.exit(0));
  main(app, safeStorage).then(finish).catch(() => finish({error:'bridge'}));
}
module.exports = {parse, question, extract};
