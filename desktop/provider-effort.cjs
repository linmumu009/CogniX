'use strict';

const http = require('node:http');
const https = require('node:https');
const {randomUUID} = require('node:crypto');
const {listenForFetch} = require('./provider-loopback.cjs');
const {providerEndpoints} = require('./providers.cjs');
const {geminiThinkingConfig} = require('../build/shared/model-capabilities.js');

// The personal ZCode provider generates its own defaults, sometimes in
// multiple dialects at once. Only the selected protocol may set an override.
function applyEffort(body,protocol,model,effort,origin) {
  if (protocol==='gemini') {
    const thinking = geminiThinkingConfig(model,effort);
    if (!thinking) throw new Error('此 Gemini 模型不支持所选推理强度。');
    const config = body.generationConfig ??= {};
    const previous = config.thinkingConfig ??= {};
    delete previous.thinkingBudget;
    delete previous.thinkingLevel;
    Object.assign(previous,thinking);
    return;
  }
  for (const field of ['reasoning','output_config']) {
    if (body[field] && typeof body[field]==='object') {
      delete body[field].effort;
      if (!Object.keys(body[field]).length) delete body[field];
    }
  }
  delete body.reasoning_effort;
  delete body.enable_thinking;
  delete body.thinking;
  if (!effort) return;
  if (protocol==='openai-responses') body.reasoning = {...body.reasoning,effort};
  if (protocol==='openai-chat') body.reasoning_effort = effort;
  if (protocol==='anthropic-messages') {
    body.thinking = {type:origin==='https://api.deepseek.com' ? 'enabled' : 'adaptive'};
    body.output_config = {...body.output_config,effort};
  }
}

function providerError(status,raw,secrets) {
  const hint = {400:'请检查模型和请求参数',401:'请检查 API 密钥',403:'请检查模型访问权限',
    404:'请核对接口地址和模型名称',429:'请检查调用频率和额度'}[status] ||
    (status>=500 ? '供应商服务异常，请稍后重试' : '供应商拒绝了请求');
  let result;
  try { result=JSON.parse(raw); } catch {}
  const error = result?.error ?? result;
  const code = error?.code ?? error?.type ?? error?.status;
  const message = typeof error==='string' ? error : error?.message ?? result?.message;
  let detail = [typeof code==='string' && /^[\w.-]{1,80}$/.test(code) && code,
    typeof message==='string' && !/[<>{}]/.test(message) && message].filter(Boolean).join(' · ');
  for (const secret of secrets) if (secret) detail=detail.replaceAll(secret,'[已隐藏]');
  detail=detail.replace(/https?:\/\/\S+/gi,'[地址已隐藏]')
    .replace(/(?:bearer\s+|(?:api[-_ ]?key|authorization|token|secret|password)\s*[:=]\s*["']?)\S+/gi,'[已隐藏]')
    .replace(/\b(?:sk-|AIza)[\w-]+/g,'[已隐藏]').replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,350);
  return '供应商返回 HTTP '+status+' · '+hint+(detail ? ' · '+detail : '');
}

// Exchange a one-turn token for the saved key only on the fixed endpoint.
// No caller-selected host, arbitrary headers, redirects or persistent state.
async function openProviderRoute(turn,removeConfig) {
  const {provider,request,cleanup,emit} = turn;
  const {protocol,baseUrl,apiKey} = provider;
  const {model,reasoningEffort} = request;
  const messages = protocol==='anthropic-messages', google = protocol==='gemini';
  const target = new URL(providerEndpoints(baseUrl,protocol,model).requestUrl);
  const send = target.protocol==='https:' ? https.request : http.request;
  const googlePath = id=>'/v1beta/models/'+id+':streamGenerateContent?alt=sse';
  const route = google ? googlePath(model) : messages ? '/v1/messages' :
    protocol==='openai-chat' ? '/v1/chat/completions' : '/v1/responses';
  const token = randomUUID();
  let lastError='';
  turn.emit = event => {
    if (event.type==='error' && lastError) return emit({...event,message:lastError});
    return emit(event);
  };
  const server = http.createServer(async (req,res) => {
    const reject = code => {if (!res.destroyed) {res.writeHead(code);res.end();}};
    const authorized = google ? req.headers['x-goog-api-key']===token :
      req.headers.authorization==='Bearer '+token || messages && req.headers['x-api-key']===token;
    if (!authorized || req.method!=='POST') return reject(403);
    // Antigravity's session helper uses a different Flash Lite model.
    const auxiliary = google && request.harness==='antigravity' && req.url!==route &&
      ['gemini-3.1-flash-lite','gemini-3.1-flash-lite-preview'].find(id=>req.url===googlePath(id));
    if (req.url!==route && !auxiliary && !(messages && req.url===route+'?beta=true')) return reject(403);
    try {
      const chunks = [];
      let size=0;
      for await (const chunk of req) {
        if ((size+=chunk.length)>64*1024*1024) return reject(413);
        chunks.push(chunk);
      }
      const data=JSON.parse(Buffer.concat(chunks));
      if (!google && data.model!==model) return reject(400);
      if (!auxiliary) applyEffort(data,protocol,model,reasoningEffort,target.origin);
      const body=Buffer.from(JSON.stringify(data));
      const headers = {'content-type':'application/json','content-length':body.length,accept:'text/event-stream, application/json'};
      if (messages) {
        headers['anthropic-version']=req.headers['anthropic-version'] || '2023-06-01';
        if (req.headers['anthropic-beta']) headers['anthropic-beta']=req.headers['anthropic-beta'];
      }
      if (apiKey) {
        if (messages) headers['x-api-key']=apiKey;
        else if (google) headers['x-goog-api-key']=apiKey;
        else headers.authorization='Bearer '+apiKey;
      }
      const destination = auxiliary ? new URL(providerEndpoints(baseUrl,protocol,auxiliary).requestUrl) : new URL(target);
      if (google) destination.search='?alt=sse';
      const upstream = send(destination,{method:'POST',headers},response => {
        const status = response.statusCode;
        if (status>=300) {
          // Do not let HTML pages, echoed payloads or credentials fall
          // through to the CLI's own parser or on-disk session transcript.
          let bytes=0;
          const parts=[];
          const finish=()=>{
            const message=providerError(status,bytes<=16384 ? Buffer.concat(parts).toString() : '',[apiKey,token]);
            if (!auxiliary) lastError=message;
            if (res.destroyed) return;
            res.writeHead(status<400 ? 502 : status,{'content-type':'application/json'});
            res.end(JSON.stringify({error:{message,type:'provider_error',code:'provider_error'}}));
          };
          response.on('data',chunk=>{if ((bytes+=chunk.length)<=16384) parts.push(chunk);});
          response.on('error',()=>{}).once('close',finish);
          return;
        }
        if (!auxiliary) lastError='';
        res.writeHead(status,{'content-type':response.headers['content-type'] || 'application/json'});
        response.on('error',()=>res.destroy()).pipe(res);
      });
      res.on('close',()=>upstream.destroy());
      upstream.on('error',()=>{
        if (!auxiliary && !res.destroyed) lastError='未能连接模型供应商，请检查 API 地址和网络。';
        if (res.headersSent) res.destroy();
        else reject(502);
      });
      upstream.end(body);
    } catch { reject(400); }
  });
  cleanup.push(()=>{
    server.close();
    server.closeAllConnections();
    return removeConfig?.();
  });
  const url=await listenForFetch(server,turn.signal);
  return {url,token};
}

async function prepareApiEffort(turn) {
  if (!turn.provider) return;
  const {protocol}=turn.provider;
  const gateway = turn.request.harness==='antigravity' && protocol==='openai-chat';
  if (!gateway && !turn.request.reasoningEffort) return;
  const {url,token}=await openProviderRoute(turn);
  if (gateway) turn.paths.env.COGNIX_PROVIDER_PROTOCOL=protocol;
  const suffix=protocol==='anthropic-messages' || (protocol==='gemini' && turn.request.harness==='antigravity') ? '' :
    protocol==='gemini' ? '/v1beta' : '/v1';
  Object.assign(turn.paths.env,{COGNIX_MODEL_API_KEY:token,COGNIX_PROVIDER_BASE_URL:url+suffix});
}

module.exports={openProviderRoute,prepareApiEffort};
