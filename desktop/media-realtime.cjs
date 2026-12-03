'use strict';

const {providerEndpoints} = require('./providers.cjs');

const voices = new Set(['marin','cedar','alloy','ash','ballad','coral','echo','sage','shimmer','verse']);
const maxSdp = 128 * 1024;

function audioSdp(value) {
  return typeof value === 'string' && value.length <= maxSdp && /^v=0\r?\n/.test(value) &&
    /^m=audio /m.test(value) && /^m=application /m.test(value) && !/^m=video /m.test(value);
}

// The renderer owns the peer and microphone. Only the main process authenticates
// the unified WebRTC call using the explicitly selected provider's secret.
async function negotiateRealtime(connection, request, signal) {
  if (!connection || !['openai-responses','openai-chat'].includes(connection.protocol) ||
      connection.id?.startsWith('chatgpt:')) throw new Error('请选择已配置的 OpenAI 兼容媒体供应商。');
  if (!audioSdp(request?.sdp) || !voices.has(request.voice)) throw new Error('音频协商参数无效。');
  const {baseUrl} = providerEndpoints(connection.baseUrl,connection.protocol);
  const form = new FormData();
  form.set('sdp',request.sdp);
  form.set('session',JSON.stringify({type:'realtime', model:connection.model, audio:{
    input:{turn_detection:{type:'server_vad',create_response:true,interrupt_response:true}},
    output:{voice:request.voice},
  }}));
  const timeout = AbortSignal.timeout(30000);
  const abort = signal ? AbortSignal.any([timeout,signal]) : timeout;
  let response;
  try {
    response = await fetch(baseUrl+'/realtime/calls',{method:'POST',body:form,redirect:'manual',signal:abort,
      headers:connection.apiKey ? {authorization:'Bearer '+connection.apiKey} : {}});
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) throw new Error('供应商拒绝通话，请检查 API 密钥、模型权限和额度。');
      throw new Error('实时通话未建立（HTTP '+response.status+'）。请确认供应商和所选模型支持 Realtime WebRTC。');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body || []) {
      size += chunk.length;
      if (size > maxSdp) throw new Error('供应商的音频协商响应超出限制。');
      chunks.push(chunk);
    }
    const answer = Buffer.concat(chunks).toString('utf8');
    if (!audioSdp(answer)) throw new Error('供应商未返回有效的音频通话响应，请检查所选接口。');
    return answer;
  } catch (error) {
    if (signal?.aborted) throw new Error('实时语音已取消。');
    if (timeout.aborted) throw new Error('实时语音连接超时，请重试。');
    if (!response) throw new Error('无法连接实时语音服务，请检查网络和供应商地址。');
    throw error;
  }
}

module.exports = {negotiateRealtime};
