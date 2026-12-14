'use strict';

const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {startExecTurn} = require('./harness-process.cjs');
const {providerProfile} = require('./provider-runtime.cjs');
const {providerEndpoints} = require('./providers.cjs');

const {version} = require('./qwen-preview-release.json');
const prefix = 'qwen-preview-';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const active = new Set();

function usePreview({paths,request,provider}) {
  const resuming = request.sessionId?.startsWith(prefix);
  const supported = paths.qwenPreview && !paths.ephemeral && provider?.protocol === 'openai-chat' &&
    provider.kind !== 'qwen-subscription' && !request.images?.length;
  if (resuming && !supported) {
    throw new Error('此对话使用 Qwen Code 1.0 Preview，请在 Windows 便携预览版使用 OpenAI Chat 连接继续。图片和原始 PDF 可在新对话中使用。');
  }
  return Boolean(supported && (resuming || !request.sessionId));
}

// Preview.2 reads provider settings before expanding environment references.
// The private loopback route keeps the saved API key in the desktop process.
function providerRelay(url,key,token,signal) {
  return http.createServer(async (request,response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions' ||
        request.headers.authorization !== 'Bearer '+token) {
      response.writeHead(404).end();
      return;
    }
    const disconnect = new AbortController();
    response.once('close',() => disconnect.abort());
    try {
      const upstream = await fetch(url,{
        method:'POST',headers:{'content-type':'application/json',accept:'text/event-stream, application/json',
          ...(key && {authorization:'Bearer '+key})},
        body:request,duplex:'half',redirect:'error',signal:AbortSignal.any([signal,disconnect.signal]),
      });
      response.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type') || 'application/json'});
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body),response);
      else response.end();
    } catch {
      if (!response.headersSent) response.writeHead(502,{'content-type':'application/json'}).end(
        JSON.stringify({error:{message:'CogniX 无法连接所选模型供应商。'}}));
      else response.destroy();
    }
  });
}

async function prepareQwenPreview(turn) {
  if (!usePreview(turn)) return false;
  const {paths,request,provider,signal,cleanup} = turn;
  const nativeId = request.sessionId ? request.sessionId.slice(prefix.length) : randomUUID();
  if (!uuid.test(nativeId)) throw new Error('Qwen Code 预览版会话标识无效。');
  const {directory:profile} = providerProfile(paths,'qwen',request.model,provider);
  const directory = path.join(profile,'preview',nativeId);
  if (request.sessionId && !(await fs.stat(directory).catch(() => null))?.isDirectory())
    throw new Error('找不到这个 Qwen Code 预览版的本机原生会话。');
  const {requestUrl} = providerEndpoints(provider.baseUrl,'openai-chat',request.model);
  if (active.has(directory)) throw new Error('此 Qwen Code 预览版会话仍在运行。');
  active.add(directory);
  const file = path.join(directory,'settings.json');
  const token = randomUUID();
  const server = providerRelay(requestUrl,provider.apiKey,token,signal);
  cleanup.push(async () => {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    try { await fs.rm(file,{force:true}); }
    finally { active.delete(directory); }
  });
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  signal.throwIfAborted();
  const listening = once(server,'listening',{signal});
  server.listen(0,'127.0.0.1');
  await listening;
  const capability = {tools:true};
  const effort = request.reasoningEffort;
  if (effort && effort !== 'off' && effort !== 'none') {
    capability.thinking = {modes:['adaptive'],supportsEffort:true,supportedEffortLevels:[effort]};
  }
  await fs.writeFile(file,JSON.stringify({providers:{cognix:{
    protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:token,model:request.model,
    models:[{model:request.model,capabilities:capability,
      ...(provider.modelInfo?.contextWindow && {contextWindow:provider.modelInfo.contextWindow})}],
  }}}),{mode:0o600});
  const env = Object.fromEntries(Object.entries(paths.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|SystemDrive|PROCESSOR_ARCHITECTURE|LANG|LC_\w+|TZ|TEMP|TMP|TMPDIR|COGNIX_HARNESS_DIR)$/i.test(key)));
  Object.assign(env,{HOME:directory,USERPROFILE:directory,APPDATA:directory,LOCALAPPDATA:directory,
    NO_PROXY:'localhost,127.0.0.1,::1',DO_NOT_TRACK:'1'});
  const permission = request.approvalMode === 'auto-edit' ? 'accept_edits' : request.approvalMode || 'default';
  const args = ['run-qwen-preview','--config-dir',directory,'--setting-sources','user','--print','--output-format','stream-json',
    '--model','cognix/'+request.model,'--permission-mode',permission,request.sessionId ? '--resume' : '--session-id',nativeId];
  if (effort === 'off' || effort === 'none') args.push('--thinking','disabled');
  else if (effort) args.push('--reasoning-effort',effort);
  turn.startPreview = () => {
    const {emit} = turn;
    emit({type:'status',text:'Qwen Code '+version});
    return startExecTurn({...turn,paths:{...paths,env},request:{...request,sessionId:nativeId},emit(event) {
      emit(event.type === 'session' ? {...event,sessionId:prefix+event.sessionId} : event);
    }},args);
  };
  return true;
}

module.exports = {prepareQwenPreview,version};
