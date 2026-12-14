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
const protocols = new Map([
  ['openai-chat',{native:'openai',route:'/v1/chat/completions'}],
  ['openai-responses',{native:'openai-responses',route:'/v1/responses'}],
]);

function usePreview({paths,request,provider},managed) {
  const resuming = request.sessionId?.startsWith(prefix);
  const issue = paths.ephemeral ? '临时聊天请切回兼容的 Qwen Code 0.x 版本。'
    : request.images?.length ? 'Qwen Code 1.0 暂不支持发送原始附件。请改用提取的文字，或切回兼容的 0.x 版本。'
    : provider?.kind==='qwen-subscription' ? '使用千问订阅请切回兼容的 Qwen Code 0.x 版本。'
    : provider && !protocols.has(provider.protocol) ? 'Qwen Code 1.0 暂不支持当前连接协议。请选择 OpenAI Chat 或 OpenAI Responses 连接。'
    : '';
  const supported = !issue && (managed || (paths.qwenPreview && provider));
  if (managed && request.sessionId && !resuming)
    throw new Error('该会话使用 Qwen Code 0.x。请在智能体管理中恢复原版本后续聊，或使用 1.0 新建对话。');
  if (managed && issue) throw new Error(issue);
  if (resuming && !supported) {
    throw new Error('此对话使用 Qwen Code 1.0，请在智能体管理中切回该版本并使用原连接继续。');
  }
  return Boolean(supported && (resuming || !request.sessionId));
}

// Preview.2 reads provider settings before expanding environment references.
// The private loopback route keeps the saved API key in the desktop process.
function providerRelay(route,url,key,token,signal) {
  return http.createServer(async (request,response) => {
    if (request.method !== 'POST' || request.url !== route ||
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

async function prepareQwenPreview(turn,installedVersion) {
  const managed=installedVersion?.startsWith('1.');
  if (!usePreview(turn,managed)) return false;
  const {paths,request,provider} = turn;
  const nativeId = request.sessionId ? request.sessionId.slice(prefix.length) : randomUUID();
  if (!uuid.test(nativeId)) throw new Error('Qwen Code 预览版会话标识无效。');
  let directory;
  if (provider) {
    directory=await prepareProvider(turn,nativeId);
  }
  const env = Object.fromEntries(Object.entries(paths.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|SystemDrive|PROCESSOR_ARCHITECTURE|LANG|LC_\w+|TZ|TEMP|TMP|TMPDIR|COGNIX_HARNESS_DIR|COGNIX_USER_HARNESS_DIR)$/i.test(key)));
  if (directory) Object.assign(env,{HOME:directory,USERPROFILE:directory,APPDATA:directory,LOCALAPPDATA:directory,
    NO_PROXY:'localhost,127.0.0.1,::1',DO_NOT_TRACK:'1'});
  const permission = request.approvalMode === 'auto-edit' ? 'accept_edits' : request.approvalMode || 'default';
  const args = [managed?'run-managed-qwen':'run-qwen-preview','--setting-sources','user','--print','--output-format','stream-json',
    '--permission-mode',permission,request.sessionId ? '--resume' : '--session-id',nativeId];
  if (directory) args.push('--config-dir',directory,'--model','cognix/'+request.model);
  else if (request.model) args.push('--model',request.model);
  const effort=request.reasoningEffort;
  if (effort === 'off' || effort === 'none') args.push('--thinking','disabled');
  else if (effort) args.push('--reasoning-effort',effort);
  turn.startPreview = () => {
    const {emit} = turn;
    emit({type:'status',text:'Qwen Code '+(managed?installedVersion:version)});
    return startExecTurn({...turn,paths:{...paths,env},request:{...request,sessionId:nativeId},emit(event) {
      emit(event.type === 'session' ? {...event,sessionId:prefix+event.sessionId} : event);
    }},args);
  };
  return true;
}

async function prepareProvider({paths,request,provider,signal,cleanup},nativeId) {
  const {directory:profile} = providerProfile(paths,'qwen',request.model,provider);
  const directory = path.join(profile,'preview',nativeId);
  if (request.sessionId && !(await fs.stat(directory).catch(() => null))?.isDirectory())
    throw new Error('找不到这个 Qwen Code 预览版的本机原生会话。');
  const {native,route} = protocols.get(provider.protocol);
  const {requestUrl} = providerEndpoints(provider.baseUrl,provider.protocol,request.model);
  if (active.has(directory)) throw new Error('此 Qwen Code 预览版会话仍在运行。');
  active.add(directory);
  const file = path.join(directory,'settings.json');
  const token = randomUUID();
  const server = providerRelay(route,requestUrl,provider.apiKey,token,signal);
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
    protocol:native,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:token,model:request.model,
    models:[{model:request.model,capabilities:capability,
      ...(provider.modelInfo?.contextWindow && {contextWindow:provider.modelInfo.contextWindow})}],
  }}}),{mode:0o600});
  return directory;
}

module.exports = {prepareQwenPreview,version};
