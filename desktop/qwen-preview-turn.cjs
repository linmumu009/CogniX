'use strict';

const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {startExecTurn,killTree} = require('./harness-process.cjs');
const {launchAcpMediaTurn} = require('./acp-media-turn.cjs');
const {providerProfile} = require('./provider-runtime.cjs');
const {cliCapabilities,normalize} = require('../build/shared/model-capabilities.js');
const {imageDelivery} = require('../renderer/conversation.js');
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
  const resuming = (request.sessionId || paths.nativeFork?.threadId)?.startsWith(prefix);
  const issue = paths.ephemeral ? '临时聊天请切回兼容的 Qwen Code 0.x 版本。'
    : request.images?.length && (!managed || paths.interactiveApprovals !== true) ? 'Qwen Code 1.0 仅在本机普通聊天中支持发送原始附件。'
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
  const capabilities = cliCapabilities('qwen',installedVersion);
  const source = paths.nativeFork;
  if (request.forkFrom || source) {
    if (!request.forkFrom || request.sessionId || request.images?.length || !source?.threadId?.startsWith(prefix) || source.lastTurnId ||
        capabilities.fork !== 'tip' || paths.interactiveApprovals !== true || request.prompt.trimStart().startsWith('/'))
      throw new Error('当前 Qwen Code 预览版无法从指定回复创建原生分支。');
  }
  // ACP allocates its own session ID after startup. Keep the private settings
  // directory stable and accept existing single-UUID headless conversations.
  const previous = request.sessionId || source?.threadId;
  const ids = previous ? previous.slice(prefix.length).split('_') : [randomUUID()];
  if (ids.length > 2 || !ids.every(id=>uuid.test(id))) throw new Error('Qwen Code 预览版会话标识无效。');
  const [profileId,nativeId=profileId] = ids;
  const interactive = managed && paths.interactiveApprovals === true;
  if (!interactive && request.approvalMode === 'qwen-full-access')
    throw new Error('请在本机普通聊天中选择此批准方式。');
  const {imageInput,pdfInput} = normalize(provider?.modelInfo);
  if (request.images?.length) {
    const delivery = imageDelivery('qwen',imageInput,request.images,provider?.protocol,pdfInput,capabilities);
    if (!delivery.allowed) throw new Error(delivery.note);
  }
  let directory;
  if (provider) {
    // Preserve vision when resuming an image conversation with a text follow-up.
    const vision = managed && interactive && capabilities.media && imageInput === true;
    directory=await prepareProvider(turn,profileId,vision);
  }
  const env = Object.fromEntries(Object.entries(paths.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|SystemDrive|PROCESSOR_ARCHITECTURE|LANG|LC_\w+|TZ|TEMP|TMP|TMPDIR|COGNIX_HARNESS_DIR|COGNIX_USER_HARNESS_DIR|COGNIX_HARNESS_PROFILE_DIR|COGNIX_MANAGED_ONLY)$/i.test(key)));
  if (directory) Object.assign(env,{HOME:directory,USERPROFILE:directory,APPDATA:directory,LOCALAPPDATA:directory,
    NO_PROXY:'localhost,127.0.0.1,::1',DO_NOT_TRACK:'1'});
  const mode = request.approvalMode || 'ask';
  const permission = {ask:'default',default:'dont_ask','auto-edit':'accept_edits',auto:'auto',
    'qwen-full-access':'bypass_permissions',plan:'plan'}[mode];
  const args = [managed?'run-managed-qwen':'run-qwen-preview','--setting-sources','user','--permission-mode',permission];
  if (interactive) args.push('--acp');
  else args.push('--print','--output-format','stream-json',request.sessionId ? '--resume' : '--session-id',nativeId);
  if (directory) args.push('--config-dir',directory,'--model','cognix/'+request.model);
  else if (request.model) args.push('--model',request.model);
  const effort=request.reasoningEffort;
  if (effort === 'off' || effort === 'none') args.push('--thinking','disabled');
  else if (effort) args.push('--reasoning-effort',effort);
  else if (interactive && directory && previous) args.push('--reasoning-effort','auto');
  turn.startPreview = () => {
    const {emit} = turn;
    emit({type:'status',text:'Qwen Code '+(managed?installedVersion:version)});
    const relay = event => {
      if (event.type !== 'session') return emit(event);
      const id = directory && profileId !== event.sessionId ? profileId+'_'+event.sessionId : event.sessionId;
      emit({...event,sessionId:prefix+id});
    };
    if (!interactive) return startExecTurn({...turn,paths:{...paths,env},request:{...request,sessionId:nativeId},emit:relay},args);
    // The native process sees only its own ID. Children still live in the
    // source profile, so relay wraps each new ID with the original profile ID.
    const acpPaths = {...paths,env,...(source && {nativeFork:{threadId:nativeId}})};
    return launchAcpMediaTurn(acpPaths,{...request,sessionId:request.sessionId ? nativeId : undefined,
      approvalMode:undefined},turn.cwd,relay,turn.blocks,killTree,{
      command:args[0],args,bridgeRecords:true,label:'Qwen Code',agentName:'qwen-code',desktopApprovals:mode !== 'default',
      standardFork:true,
      resumeMethod:caps => caps?.sessionCapabilities?.resume ? 'session/resume' : undefined,
      promptBlocks(text,attachments) {
        return [{type:'text',text},...attachments.map(({mime,data}) => {
          if (!mime.startsWith('image/')) throw new Error('Qwen Code 1.0 暂不支持 PDF 原件。');
          return {type:'image',mimeType:mime,data};
        })];
      },
      validateSession(result) {
        if (!request.sessionId && !uuid.test(result?.sessionId)) throw new Error('Qwen Code 返回了无效的会话标识。');
        // Plan is a separate state layered on top of default in Preview.2.
        const expected = {ask:'default',default:'dontAsk','auto-edit':'acceptEdits',auto:'auto',
          'qwen-full-access':'yolo',plan:'default'}[mode];
        if (result?.modes?.currentModeId !== expected)
          throw new Error('Qwen Code 未确认所选权限，消息尚未发送。请重新检测 CLI。');
        if (directory && result?.models?.currentModelId !== 'cognix/'+request.model)
          throw new Error('Qwen Code 未确认所选模型，消息尚未发送。');
      },
    });
  };
  return true;
}

async function prepareProvider({paths,request,provider,signal,cleanup},nativeId,vision) {
  const {directory:profile} = providerProfile(paths,'qwen',request.model,provider);
  const directory = path.join(profile,'preview',nativeId);
  if ((request.sessionId || request.forkFrom) && !(await fs.stat(directory).catch(() => null))?.isDirectory())
    throw new Error('找不到这个 Qwen Code 预览版的本机原生会话。');
  const {native,route} = protocols.get(provider.protocol);
  const {requestUrl} = providerEndpoints(provider.baseUrl,provider.protocol,request.model);
  if (active.has(directory)) throw new Error('此 Qwen Code 预览版会话仍在运行。');
  active.add(directory);
  const file = path.join(directory,'settings.json');
  const token = randomUUID();
  paths.privacy?.remember(token);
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
  // Preview.2 replaces ACP images with a text placeholder unless vision is explicit.
  const capability = {tools:true,...(vision && {vision:true})};
  const effort = request.reasoningEffort;
  // Resume validates the previous effort even when the next turn uses the default.
  const levels = [...new Set([...(provider.modelInfo?.reasoningLevels || []),effort])]
    .filter(level=>['low','medium','high','xhigh','max'].includes(level));
  if (levels.length) capability.thinking = {modes:['adaptive'],supportsEffort:true,supportedEffortLevels:levels};
  const name = 'cognix/'+request.model;
  const model = {name,...(effort && {preferences:{[name]:{reasoning:{effort}}}})};
  await fs.writeFile(file,JSON.stringify({model,providers:{cognix:{
    protocol:native,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:token,model:request.model,
    models:[{model:request.model,capabilities:capability,
      ...(provider.modelInfo?.contextWindow && {contextWindow:provider.modelInfo.contextWindow})}],
  }}}),{mode:0o600});
  return directory;
}

module.exports = {prepareQwenPreview,version};
