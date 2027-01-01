'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const modelCaps = require('../build/shared/model-capabilities.js');
const {imageDelivery} = require('../renderer/conversation.js');
const {providerEnvironment} = require('./provider-runtime.cjs');
const {prepareModelResume,verifyModelResume} = require('./model-resume.cjs');
const {qwenSubscriptionPaths,checkSubscriptionTurn,subscriptionId,subscriptionKind} = require('./qwen-subscription-profile.cjs');
const {approvalFor,modes,supportsMode,supportedModes,isElevatedMode} = require('./approval-modes.cjs');
const {canCountInput,checkModelInput} = require('./model-input.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');
const {protectInherited,turnGuard} = require('./agent-boundary.cjs');

async function prepareAttachments(turn,prepareImageDirectory) {
  const {adapter,paths,request,signal,cleanup,blocks,imagePaths} = turn;
  if (!request.images?.length) return;
  let directory;
  if (adapter.diskImages) {
    paths.validateCache?.();
    await prepareImageDirectory(paths.imageDirectory);
    signal.throwIfAborted();
    directory = await fs.mkdtemp(path.join(paths.imageDirectory,'run-'));
    cleanup.push(() => fs.rm(directory,{recursive:true,force:true,maxRetries:3}));
  }
  for (const candidate of request.images) {
    signal.throwIfAborted();
    const image = candidate?.imageHash && !candidate.dataUrl && paths.loadImage
      ? await paths.loadImage(candidate) : require('./files.cjs').validateAttachment(candidate);
    signal.throwIfAborted();
    if (!['image','document'].includes(image.kind)) throw new Error('原始附件格式无效。');
    const data = image.dataUrl.slice(image.dataUrl.indexOf(',')+1);
    if (!directory) {
      blocks.push({name:image.name,mime:image.mime,data});
      continue;
    }
    if (image.kind !== 'image') throw new Error('Codex 原生输入只支持文字和图片。');
    const filename = path.join(directory,String(imagePaths.length+1)+'.'+image.mime.slice(6));
    await fs.writeFile(filename,Buffer.from(data,'base64'),{mode:0o600});
    imagePaths.push(filename);
  }
}

async function prepareTurn(turn,currentHarnessVersion,prepareImageDirectory) {
  const {adapter,paths,request,cwd,provider,signal,emit} = turn;
  const {harness,approvalMode,reasoningEffort} = request;
  const needsVersion = (paths.interactiveApprovals && ['claude','deepseek','zcode','antigravity'].includes(harness)) ||
    paths.modelResume || request.forkFrom || request.compact || harness === 'qwen' || approvalMode !== undefined || adapter.interactive?.(paths) || reasoningEffort || paths.onPredictionReady;
  const version = needsVersion ? await currentHarnessVersion(paths,harness,signal) : '';
  signal.throwIfAborted();
  // Use the executable selected for this run, including managed preview builds.
  paths.harnessVersion = version;
  verifyModelResume(paths,request,version);
  const approval = approvalFor(harness,version,paths.nativeApproval);
  if (request.forkFrom || request.compact) {
    const caps=modelCaps.cliCapabilities(harness,version);
    const source=paths.nativeFork;
    if (paths.ephemeral || !paths.interactiveApprovals || paths.qwenSubscription ||
        (request.compact && !caps.compact) || (request.forkFrom && (!caps.fork || !source?.threadId ||
          (caps.fork==='turn')!==Boolean(source.lastTurnId))))
      throw new Error('当前 CLI 版本或会话无法执行原生历史操作，请重新检测。');
  }
  if (approvalMode && request.approvalVersion && request.approvalVersion !== version)
    throw new Error('CLI 版本已变化，本次批准未生效。请重新检测并确认批准方式。');
  if (reasoningEffort) {
    if (!version) throw new Error('未能确认 CLI 版本，无法应用推理强度。请在智能体管理中重新检测。');
    if (!modelCaps.supportsVersion(harness,version))
      throw new Error('当前 CLI 版本未验证思考强度设置。请重新检测或沿用默认值。');
    const native = provider ? undefined : await adapter.readModels?.(paths,cwd,signal);
    signal.throwIfAborted();
    const resolved = modelCaps.resolveReasoning(harness,{
      model:request.model,version,provider,modelInfo:provider?.modelInfo,native,preference:reasoningEffort,
    });
    if (!resolved.explicit) throw new Error('当前智能体与模型未声明此推理强度，请重新选择或沿用默认值。');
    Object.assign(request,{model:resolved.resolved,reasoningEffort:resolved.effort});
  }
  if (approvalMode !== undefined && !supportsMode(harness,approval?.modes,paths.ephemeral,request.images?.length,approvalMode))
    throw new Error('CLI 版本已变化或无法确认。请重新检测后选择批准方式。');
  paths.availableApprovalModes = supportedModes(approval?.modes,paths.ephemeral,request.images?.length);
  const interactive = harness === 'codex' ? paths.interactiveCodex : harness === 'stepcode' ? paths.interactiveStep : paths.interactiveApprovals;
  if (isElevatedMode(approvalMode) && (!interactive || paths.ephemeral || paths.qwenSubscription))
    throw new Error('高权限模式仅可用于支持交互批准的本机普通聊天。');
  if (['qwen','gemini'].includes(harness) && approvalMode === 'ask' && !paths.interactiveApprovals)
    throw new Error('请在本机普通聊天中使用交互批准。');
  if (canCountInput(provider)) await checkModelInput(provider,request,signal,emit);
  signal.throwIfAborted();
  await adapter.prepare?.(turn,version,approval?.interactiveRequests === true);
  await prepareAttachments(turn,prepareImageDirectory);
}

// A transport receives the same prepared turn for new and resumed sessions.
// Only the selected native transport knows how to start or resume its session.
// The lease covers preflight, process shutdown and cleanup for every adapter.
function beginTurn({adapter,paths,request,cwd,emit,provider,currentHarnessVersion,prepareImageDirectory,validId}) {
  const subscription = request.providerId === subscriptionId || provider?.id === subscriptionId || provider?.kind === subscriptionKind;
  if (subscription) checkSubscriptionTurn(paths,request,provider);
  if (request.approvalMode !== undefined && (!supportsMode(request.harness,modes[request.harness],paths.ephemeral,
    request.images?.length,request.approvalMode) || adapter.supportsApproval?.(paths) === false))
    throw new Error('当前执行通道不支持所选批准方式。');
  if (!paths.executable) throw new Error('未找到 Rust 桥接程序，请重新构建或安装 CogniX。');
  if (request.reasoningEffort && (provider || !adapter.readModels) &&
      !modelCaps.canSendWithVerifiedVersion(request.harness,{
        model:request.model,provider,modelInfo:provider?.modelInfo,preference:request.reasoningEffort,
      })) throw new Error('当前智能体与模型未声明此推理强度，请重新选择或沿用默认值。');
  const model = modelCaps.normalize(provider?.modelInfo);
  if (request.images?.length) {
    const imageInput = provider ? model.imageInput : adapter.nativeImages?.(paths)?.[request.model];
    const capability = imageDelivery(request.harness,imageInput,request.images,provider?.protocol,model.pdfInput);
    if (!capability.allowed) throw new Error(capability.note);
  }
  let transport, stopPromise, blocked, ended=false;
  function stopTransport() {
    stopPromise ??= Promise.resolve().then(()=>transport.stop()).catch(error=>{
      stopPromise=undefined;
      throw error;
    });
    return stopPromise;
  }
  const guard = turnGuard(paths,message=>{
    blocked=message;
    queueMicrotask(()=>{if (transport) void stopTransport().catch(()=>{});});
  });
  const privacy = createTurnPrivacy(event=>{
    if (blocked || ended) return;
    if (guard(event)) {
      if (event.type==='step' && event.status==='error') emit(event);
      return;
    }
    ended=['done','cancelled','error'].includes(event.type);
    emit(event);
  },provider?.apiKey);
  protectInherited(privacy,process.env);
  paths = {...paths,privacy};
  prepareModelResume(paths,request,provider);
  if (subscription) {
    paths = {...qwenSubscriptionPaths(paths,provider.revision),qwenSubscription:true};
  } else if (provider) {
    if (provider.kind === 'chatgpt') {
      if (!adapter.checkAccountRoute) throw new Error('ChatGPT 账号连接只支持 Codex 的官方 Responses 服务。');
      adapter.checkAccountRoute(request,provider);
    }
    Object.assign(paths,{env:providerEnvironment(paths,request.harness,request.model,provider,request.reasoningEffort,request.approvalMode),
      providerProtocol:provider.protocol,chatGPTAccount:provider.kind === 'chatgpt',contextWindow:model.contextWindow});
  }
  const cancellation = new AbortController();
  const turn = {adapter,paths,request:{...request},cwd,provider,validId,signal:cancellation.signal,
    emit:privacy.emit,blocks:[],imagePaths:[],cleanup:[]};
  const closed = (async () => {
    try {
      await prepareTurn(turn,currentHarnessVersion,prepareImageDirectory);
      turn.signal.throwIfAborted();
      transport = adapter.start(turn);
      paths.onTransportReady?.();
      await transport.closed;
    } catch (error) {
      turn.emit(turn.signal.aborted ? {type:'cancelled'} : {type:'error',message:error.message});
    } finally {
      if (blocked) emit({type:'error',message:blocked});
      await Promise.allSettled(turn.cleanup.map(remove => remove()));
    }
  })();
  return {closed,
    control(action) {
      if (!transport?.control || turn.signal.aborted || stopPromise) throw new Error('此轮尚未准备好或不支持交互。');
      return transport.control(action);
    },
    stop() {
      if (!transport) {cancellation.abort();return closed;}
      return stopTransport().then(()=>closed);
    },
  };
}

module.exports = {beginTurn};
