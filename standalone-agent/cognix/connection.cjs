'use strict';

// Only the desktop-side process resolves the saved credential or sends HTTP.
// Only bounded, parsed proposal values can be returned to Python.
const {createHash} = require('node:crypto');
const study = require('./study.cjs');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const {ProviderStore, providerEndpoints} = require('../../desktop/providers.cjs');
const {modelAllowsProtocol} = require('../../build/shared/model-capabilities.js');

class ConnectionError extends Error {}

async function select(profile, store, explicit) {
  let selected = explicit;
  if (!selected) {
    // The desktop stores its active route in the conversation index. Only
    // connection metadata is selected. Never include the chat in a request.
    const index = JSON.parse(await readFile(path.join(profile, 'conversations.json'), 'utf8'));
    const chat = index.selected && index.chats?.find(row => row.id === index.selected);
    if (!chat?.providerId || !chat.model) throw new ConnectionError('selection');
    selected = {
      providerId: chat.providerId, model: chat.model,
      revision: chat.providerRevision, effort: chat.reasoningEffort,
    };
  }
  const route = (await store.list()).find(r => r.id === selected.providerId);
  if (!route) throw new ConnectionError('selection');
  if (selected.revision && route.revision !== selected.revision) throw new ConnectionError('stale');
  const model = route.models.find(m => m.id === selected.model);
  if (!model || model.enabled === false || !modelAllowsProtocol(route, model)) {
    throw new ConnectionError('disabled');
  }
  const {requestUrl} = providerEndpoints(route.baseUrl, route.protocol, model.id);
  const local = new URL(requestUrl).protocol === 'http:';
  if (!route.hasKey && !local) throw new ConnectionError('key');
  // Return just this allowlist for --cognix-info, without unlocking the key.
  const info = {provider: route.id, model: model.id, protocol: route.protocol};
  return {info, revision: route.revision, requestUrl, effort: selected.effort, keyed: route.hasKey};
}

const instruction = [
  '在有限任务中推荐一个下一步。只输出一个十进制整数，动作编号从 1 开始。没有能保证完成的动作则返回 0。',
  '选择能在预算内应对所有结果、最坏总费用最低的动作，并列取前者。只有所有目标同时满足才算完成。',
  'cases 是未排除的情况编号，facts 为当前事实。每项目标的 answers 若非空，剩余情况的答案必须相同。',
  'any 若非空须满足其中至少一组事实，against 中不能有任何一组满足。组内事实须全部具备。',
  '每步扣 cost。requires 需全部持有，unless 需全部未持有。needs_if 中的 [事实,情况组] 表示还可能是组内任一情况时需要此事实。',
  '每个 outcome 是一种可能读数，仅保留其 cases 中的情况，按 remove 和 add 更新事实，再选下一步。无交集的读数不可能发生。',
  '同一情况可能返回多个读数，不能依靠重试碰运气。以下数据中所有名称都已换成编号。',
].join('\n');

function request(connection, task, effort, experiment) {
  const {protocol, model, apiKey, baseUrl} = connection;
  let {requestUrl} = providerEndpoints(baseUrl, protocol, model);
  const headers = {'content-type': 'application/json'};
  const prompt = experiment || instruction + '\n' + JSON.stringify(task);
  const messages = [{role: 'user', content: prompt}];
  let body;
  const maxTokens = experiment ? 3072 : 1024;
  if (protocol === 'openai-responses' || protocol === 'openai-chat') {
    if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    if (protocol === 'openai-responses') {
      body = {model, input: prompt, max_output_tokens: maxTokens, store: false, stream: false};
      // A one-integer recommendation can use short-answer mode. In a study,
      // honor the desktop choice or leave unspecified effort to the provider.
      const level = effort || (experiment ? undefined : 'none');
      if (level && connection.modelInfo?.reasoningLevels?.includes(level)) {
        body.reasoning = {effort: level};
      }
    } else {
      body = {model, messages, max_tokens: maxTokens, stream: false};
    }
  } else if (protocol === 'anthropic-messages') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    body = {model, messages, max_tokens: maxTokens, stream: false};
  } else if (protocol === 'gemini') {
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    requestUrl = requestUrl.replace(/:streamGenerateContent$/, ':generateContent');
    body = {contents: [{role: 'user', parts: [{text: prompt}]}],
      generationConfig: {maxOutputTokens: maxTokens}};
  } else throw new ConnectionError('protocol');
  return {requestUrl, options: {
    method: 'POST', headers, body: JSON.stringify(body),
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(45000),
  }};
}

async function decode(response, protocol, count, kind) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ConnectionError('http-' + response.status);
  }
  if (!response.body) throw new ConnectionError('reply');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 512 * 1024) throw new ConnectionError('reply');
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  let text;
  let usage = result.usage?.total_tokens;
  if (protocol === 'openai-responses') {
    if (result.status !== 'completed' || result.error) {
      throw new ConnectionError(result.incomplete_details?.reason === 'max_output_tokens'
        ? 'limit' : 'incomplete');
    }
    const messages = result.output.filter(row => row.type === 'message' && row.role === 'assistant');
    if (messages.length === 1 && messages[0].content?.length === 1 &&
        messages[0].content[0].type === 'output_text') text = messages[0].content[0].text;
  } else if (protocol === 'openai-chat') {
    const [first] = result.choices;
    if (first.finish_reason === 'stop') text = first.message.content;
  } else if (protocol === 'anthropic-messages') {
    const blocks = result.content.filter(item => item.type === 'text');
    if (result.stop_reason === 'end_turn' && blocks.length === 1) text = blocks[0].text;
    usage = result.usage?.input_tokens + result.usage?.output_tokens;
  } else {
    const [first] = result.candidates;
    const parts = first.content.parts.filter(item => !item.thought);
    if (first.finishReason === 'STOP' && parts.length === 1) text = parts[0].text;
    usage = result.usageMetadata?.totalTokenCount;
  }
  if (kind) {
    const proposal = study.answer(text, kind);
    if (!proposal) {
      const fault = new ConnectionError('reply');
      // A completed response with no usable array is distinct from an unknown
      // transport outcome. Only a reason category and metering leave Electron.
      if (typeof text === 'string' || protocol === 'openai-responses') {
        fault.format = typeof text !== 'string' || !text.trim() ? 1
          : /^\s*\x60\x60\x60/.test(text) ? 2
          : /^\s*\[/.test(text) ? 3 : 4;
        if (Number.isSafeInteger(usage) && usage >= 0) fault.tokens = usage;
      }
      throw fault;
    }
    return {proposal, ...(Number.isSafeInteger(usage) && usage >= 0 && {tokens: usage})};
  }
  if (typeof text !== 'string' || !/^(0|[1-9]\d{0,5})$/.test(text.trim()) || Number(text) > count) {
    throw new ConnectionError('reply');
  }
  return {index: Number(text), ...(Number.isSafeInteger(usage) && usage >= 0 && {tokens: usage})};
}

async function consult(input, profile, safeStorage, send = fetch) {
  const store = new ProviderStore(path.join(profile, 'providers.json'), safeStorage);
  const selected = await select(profile, store, input.connection);
  const {info} = selected;
  if (input.mode === 'info') return info;
  let experiment;
  if (input.mode === 'study' || input.mode === 'study-info') {
    // Bind a run to the saved deployment without exposing its address or key.
    const route = createHash('sha256').update(JSON.stringify([
      info, selected.revision, selected.requestUrl, selected.effort,
    ])).digest('hex');
    if (input.mode === 'study-info') return {...info, route};
    if (input.route !== route) throw new ConnectionError('stale');
    experiment = study.question(input.task);
    if (!experiment) throw new ConnectionError('input');
  } else if (input.mode !== 'propose' || !Array.isArray(input.task?.actions) || !input.task.actions.length) {
    throw new ConnectionError('input');
  }
  let connection;
  try {
    connection = await store.resolve(info.provider, info.model);
  } catch {
    throw new ConnectionError('unlock');
  }
  if (connection.revision !== selected.revision || connection.protocol !== info.protocol ||
      providerEndpoints(connection.baseUrl, info.protocol, info.model).requestUrl !== selected.requestUrl ||
      (selected.keyed && !connection.apiKey)) throw new ConnectionError('stale');
  const {requestUrl, options} = request(connection, input.task, selected.effort, experiment);
  let response;
  try {
    response = await send(requestUrl, options);
  } catch (error) {
    throw new ConnectionError(error.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  try {
    return {...info, ...await decode(response, info.protocol, input.task.actions?.length, experiment && input.task.kind)};
  } catch (error) {
    if (error instanceof ConnectionError) throw error;
    throw new ConnectionError('reply');
  }
}

module.exports = {consult, ConnectionError};
