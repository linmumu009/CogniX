'use strict';

const {zcodeRule} = require('./approval-rules.cjs');

const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {readProtocolLines} = require('./protocol-lines.cjs');
const {createPredictionOffer} = require('./composer-prediction.cjs');
const {zcodeGuidance} = require('./zcode-guidance.cjs');
const {zcodeProjectTools} = require('./zcode-project-threads.cjs');
const {zcodeUsage} = require('../native/turn-usage.cjs');
const rewind = require('./zcode-rewind.cjs');

const {choiceQuestions} = require('./choice-questions.cjs');
function zcodeQuestions(params,privacy) {
  if (params.toolName==='AskUserQuestion') return choiceQuestions(params.questions,privacy,true);
}

function predictionText(result,requestId) {
  if (result?.requestId !== requestId || result.decision !== 'show' ||
      !Array.isArray(result.candidates) || result.candidates.length > 3) return null;
  const top = result.candidates[0];
  if (!Number.isFinite(top?.confidence) || top.confidence < 0.8 || top.confidence > 1 ||
      result.topConfidence !== top.confidence || typeof top.text !== 'string' ||
      top.text.length > 40 || /[\r\n\u2028\u2029]/.test(top.text)) return null;
  return top.text;
}

// ZCode 0.18 uses its session protocol over stdio. Each bridge owns just one
// CogniX turn. Subscribe before sending and never replay the native transcript.
function launchZCodeTurn({paths,request,cwd,emit,validId},killTree) {
  const fork = paths.nativeFork;
  if (Boolean(request.forkFrom) !== Boolean(fork) ||
      fork && (request.sessionId || !validId(fork.threadId) || !validId(fork.lastTurnId)))
    throw new Error('缺少有效的 ZCode 原生分支位置，未发送消息。');
  if (request.compact && (!validId(request.sessionId) || request.prompt !== '/compact'))
    throw new Error('只能在已有 ZCode 会话中压缩上下文。');
  let model;
  if (paths.providerProtocol) {
    model = paths.zcodeSelection;
  } else if (request.model) {
    const [id,reasoningLevel] = request.model.split('$');
    const separator = id.indexOf('/');
    if (separator < 1 || separator === id.length - 1)
      throw new Error('ZCode 模型填写为供应商 ID/模型 ID，留空可沿用 CLI 设置。');
    model = {providerId:id.slice(0,separator),modelId:id.slice(separator+1),
      ...(reasoningLevel && {options:{reasoningLevel}})};
  }
  // ZCode stores setMode in its private project preferences. Never let an
  // earlier one-turn grant leak into a later create, resume or fork.
  const mode = {ask:'build',plan:'plan','auto-edit':'edit','zcode-guarded':'guarded',
    'zcode-full-access':'yolo'}[request.approvalMode || 'ask'];
  if (!mode) throw new Error('ZCode 未声明所选批准方式。');
  const child = spawn(paths.executable,['zcode-app-server'],{
    cwd,env:paths.env,windowsHide:true,shell:false,detached:process.platform !== 'win32',stdio:['pipe','pipe','pipe'],
  });
  const inputId = randomUUID();
  let sessionId = request.sessionId, turnId, receiving = false, text = '', nextId = 0;
  let diagnostic = '', outcome, startupTimer, closeTimer, expectedExit = false;
  let prediction, revision, sampling = false, privateQuestion = false;
  let assistantMessageId, previewId, accepted = false, compactAccepted = false, compactBoundary = false, compactComplete = false;
  const calls = new Map();
  const approvals = new Map();
  const tools = new Map();
  let preflight, completed;
  const projectTools = zcodeProjectTools(paths,request,cwd);
  const projectCalls = new Map();
  const send = message => {
    if (child.stdin.writable && !child.stdin.destroyed) child.stdin.write(JSON.stringify(message)+'\n');
  };
  const guidance = zcodeGuidance({paths,request,emit,send,nextId:()=>++nextId,validId});
  function call(method,params,accept,recover) {
    const id = ++nextId;
    calls.set(id,{accept,recover});
    send({id,method,params});
  }
  function close() {
    child.stdin.end();
    closeTimer = setTimeout(() => {expectedExit = true; void killTree(child).catch(() => {});},2500);
  }
  function finish(event) {
    if (outcome) return;
    preflight?.dispose();
    outcome = event;
    guidance.close();
    clearTimeout(startupTimer);
    for (const requestId of approvals.keys()) emit({type:'requestResolved',requestId,outcome:'expired'});
    // Empty-input prediction requires two real user turns and a loaded session.
    // Never reopen the session for a suggestion or send a draft to the CLI.
    const eligible = event.type === 'done' && !request.compact && paths.zcodePrediction === true &&
      typeof paths.onPredictionReady === 'function' && request.sessionId && revision != null &&
      !paths.ephemeral && !request.images?.length && !privateQuestion && !approvals.size;
    approvals.clear();
    if (!eligible) return close();
    calls.clear();
    prediction = createPredictionOffer({privacy:paths.privacy,close,start:({resolve}) => {
      sampling = true;
      const requestId = randomUUID();
      call('v4/conversation/inputPrediction',{sessionId,revision,requestId},
        result => resolve(predictionText(result,requestId)));
    }});
    emit(event);
    paths.onPredictionReady(prediction);
  }
  function fail(message) {
    if (prediction) return prediction.cancel();
    if (message==='Failed to process error response')
      message='ZCode 无法解析错误响应，未取得具体原因。请在模型设置中测试当前连接。';
    finish({type:'error',message:String(message || 'ZCode 运行失败。').slice(0,2000)});
  }
  function observeRevision(value) {
    if (!Number.isSafeInteger(value) || value <= (revision ?? -1)) return;
    // ZCode may emit the final revision just after turn.completed, while the
    // desktop is still saving the reply. Only an in-flight request is stale.
    if (sampling) prediction.cancel();
    else revision = value;
  }
  // In ZCode 0.18 the compact acknowledgment can follow turn.completed.
  // Only a persisted boundary for this command confirms that it took effect.
  function finishCompact() {
    if (!compactAccepted || !compactComplete) return;
    if (!compactBoundary) return fail('ZCode 未确认本次压缩已完成。');
    emit({type:'step',kind:'tool',id:inputId,title:'压缩上下文',status:'done'});
    emit({type:'delta',text:'ZCode 已压缩当前会话的上下文。'});
    finish({type:'done'});
  }
  function subscribe() {
    call('session/subscribe',{sessionId,deliveryKind:'desktop-continuous'},result => {
      if (result?.sessionId !== sessionId) return fail('ZCode 订阅了其他会话，消息尚未发送。');
      emit({type:'session',sessionId});
      receiving = true;
      if (request.compact) {
        return call('session/compact',{sessionId,inputId},result => {
          if (result?.compact?.state !== 'accepted' || result.compact.inputId !== inputId ||
              result.snapshot?.session?.sessionId !== sessionId) return fail('ZCode 未接受本次会话压缩。');
          compactAccepted = true;
          finishCompact();
        });
      }
      call('session/send',{sessionId,inputId,content:request.prompt},result => {
        clearTimeout(startupTimer);
        if (result?.accepted !== true || result.sessionId !== sessionId) return fail('ZCode 未接受本次消息。');
        accepted = true;
        guidance.start(sessionId,turnId);
        observeRevision(result.stateRevision);
      });
    });
  }
  function selectModel() {
    if (!model) return subscribe();
    call('session/setModel',{sessionId,model,persistAsWorkspaceLastUsed:false},result => {
      const session = result?.session;
      const active = session?.model;
      if (session && (session.sessionId !== sessionId || session.mode != null && session.mode !== mode) ||
          active && (active.providerId !== model.providerId || active.modelId !== model.modelId))
        return fail('ZCode 返回的会话或模型与选择不一致，未发送消息。');
      subscribe();
    },message => {
      // Unknown personal models only accept "disabled" internally, while
      // some built-ins require "medium". Neither value controls the API.
      if (!paths.providerProtocol || model.options.reasoningLevel !== 'disabled' ||
          !message?.startsWith('Reasoning effort "disabled" is not supported by ')) return false;
      model.options.reasoningLevel = 'medium';
      selectModel();
      return true;
    });
  }
  function opened(result) {
    const id = result?.session?.sessionId || result?.session?.id || result?.sessionId;
    if (!validId(id) || sessionId && id !== sessionId) return fail('ZCode 返回的会话标识与请求不符。');
    sessionId = id;
    // The 0.18 app server can initially report build even when created
    // with yolo. Start at build and require an explicit mode receipt.
    if (request.sessionId || fork || result?.session?.mode !== mode) call('session/setMode',{sessionId,mode},result => {
      const session = result?.session;
      if (session?.sessionId !== sessionId || session.mode !== mode)
        return fail('ZCode 返回的会话或批准方式与选择不一致，未发送消息。');
      selectModel();
    });
    else selectModel();
  }
  function forkSession(workspace) {
    // Load the source without subscribing or changing its model or mode.
    call('session/resume',{sessionId:fork.threadId,workspace},source => {
      if (source?.session?.sessionId !== fork.threadId) return fail('ZCode 未正确恢复原会话。');
      const target = {kind:'message',messageId:fork.lastTurnId};
      call('session/fork',{sessionId:fork.threadId,target},result => {
        const id = result?.forkedSessionId;
        if (!validId(id) || id === fork.threadId || result.parentSessionId !== fork.threadId ||
            result.targetMessageId !== target.messageId || result.snapshot?.session?.sessionId !== id)
          return fail('ZCode 返回的分支会话或分支位置不符，未发送消息。');
        opened(result.snapshot);
      });
    });
  }
  function serverRequest(message) {
    const p = message.params;
    if (message.method === 'session/requestRuntimePreferences') {
      send({id:message.id,result:{nativeSearchEnhancementsEnabled:false,agentAlwaysBackgroundEnabled:false,
        askUserQuestionAutoResolutionEnabled:false,...(projectTools && {appControlEnabled:true})}});
      return;
    }
    if (projectTools && message.method.startsWith('appControl/')) {
      const current = p?.callerSessionId===sessionId && receiving && accepted && turnId && !outcome;
      if (message.method==='appControl/cancel') {
        const cancelled=Boolean(current && (p.turnId==null || p.turnId===turnId) && projectCalls.get(p.callId));
        if (cancelled) projectCalls.set(p.callId,false);
        send({id:message.id,result:{cancelled}});
        return;
      }
      if (!current || p.turnId!==turnId || projectCalls.has(p.callId) || projectCalls.size>=8) {
        send({id:message.id,error:{code:-32602,message:'Invalid or expired project operation'}});
        return;
      }
      projectCalls.set(p.callId,true);
      const active = () => !outcome && receiving && p.turnId===turnId && projectCalls.get(p.callId);
      void projectTools.handle(message.method,p,active).then(result=>{
        if (active()) send({id:message.id,result});
      }).catch(()=>{
        if (active()) send({id:message.id,error:{code:-32603,message:'Project operation unavailable'}});
      }).finally(()=>projectCalls.delete(p.callId));
      return;
    }
    const active = receiving && p?.sessionId === sessionId && (!p.turnId || p.turnId === turnId);
    if (message.method === 'session/readReplyLanguage' && active && guidance.language(message,() => {
      if (!outcome) send({id:message.id,result:{language:null}});
    })) return;
    if (message.method === 'interaction/requestUserInput') {
      if (p?.isSecret || Array.isArray(p?.questions) && p.questions.some(q=>q?.isSecret)) privateQuestion = true;
      const question = active && paths.interactiveApprovals && !paths.ephemeral && approvals.size < 24 &&
        zcodeQuestions(p,paths.privacy);
      if (!question) {
        send({id:message.id,result:{action:'cancel'}});
        emit({type:'status',text:'当前会话无法显示这组 ZCode 问题，已跳过。'});
        return;
      }
      const requestId = randomUUID();
      approvals.set(requestId,{id:message.id,question});
      if (!privateQuestion) guidance.interaction(requestId,p);
      emit({type:'request',requestId,kind:'question',title:'ZCode 需要你补充信息',
        questions:question.preview,decisions:['answer','cancel']});
      return;
    }
    if (message.method === 'interaction/requestPermission' && active) {
      const requestId = randomUUID();
      const once = Array.isArray(p.options) && p.options.find(item => item?.kind === 'allow_once' &&
        item.response?.decision === 'allow' && !item.response.permissionUpdates);
      const deny = Array.isArray(p.options) && p.options.find(item => item?.kind === 'deny' && item.response?.decision === 'deny');
      const operation = p.input?.command ?? p.input ?? p.reason;
      const preview = typeof operation === 'string' ? operation : JSON.stringify(operation,null,2);
      const truncated = preview?.length > 4000;
      const detail = truncated ? preview.slice(0,3900)+'…（未完整显示，无法批准）' : preview;
      const allowed = Boolean(once && !truncated && paths.interactiveApprovals !== false && !paths.ephemeral);
      const rule = allowed && zcodeRule(p,paths);
      approvals.set(requestId,{id:message.id,allowed,rule,denyReason:typeof deny?.response.reason === 'string' ? deny.response.reason : undefined});
      guidance.interaction(requestId,p);
      emit({type:'request',requestId,kind:'approval',title:('ZCode · '+(p.toolName || '操作批准')).slice(0,500),
        detail,...(rule && {rule:rule.preview}),decisions:rule ? ['allow','allowRule','deny','cancel'] : allowed ? ['allow','deny','cancel'] : ['deny','cancel']});
      return;
    }
    send({id:message.id,error:{code:-32601,message:'Unsupported client method'}});
  }
  function notification(message) {
    if (!receiving || message.method !== 'session/event') return;
    const event = message.params?.event || message.params;
    if (event?.sessionId !== sessionId) return;
    const data = event.payload || {};
    if (event.type === 'turn.started' && data.inputId === inputId && validId(event.turnId)) {
      turnId ??= event.turnId;
      if (accepted) guidance.start(sessionId,turnId);
    }
    if (event.type === 'turn.steerQueued' || event.type === 'turn.steerDrained') return guidance.observe(event);
    if (data.inputId ? data.inputId !== inputId : !turnId || event.turnId !== turnId) return;
    if (turnId && event.turnId && event.turnId !== turnId) return;
    if (request.compact && event.type === 'session.updated' && data.status === 'completed' &&
        data.trigger === 'manual' && data.sourceCommandId === inputId && validId(data.boundaryId)) {
      compactBoundary = true;
    } else if (event.type === 'model.streaming' && data.kind === 'text_delta' && turnId && event.turnId === turnId) {
      // session/fork accepts the assistant message ID, not the protocol turn ID.
      assistantMessageId = validId(data.assistantMessageId) ? data.assistantMessageId : undefined;
      // 0.18 may emit only model.streaming until turn.completed. Preview
      // those chunks without duplicating a canonical part.delta or response.
      if (!request.compact && !text && typeof data.delta === 'string' && data.delta) {
        emit({type:'previewDelta',text:data.delta,reset:previewId !== assistantMessageId});
        previewId = assistantMessageId;
      }
    } else if (!request.compact && event.type === 'part.delta' && data.field === 'text' && typeof data.delta === 'string') {
      text += data.delta;
      emit({type:'delta',text:data.delta});
    } else if (event.type === 'tool.updated' && validId(data.toolCallId)) {
      // An earlier text chunk may just announce the tool call.
      assistantMessageId = undefined;
      const title = typeof data.toolName === 'string' ? data.toolName.slice(0,200) : tools.get(data.toolCallId) || 'ZCode 工具';
      tools.set(data.toolCallId,title);
      const status = !data.result ? 'running' : data.result.isError || data.result.success===false ? 'error' : 'done';
      emit({type:'step',id:data.toolCallId,kind:'tool',title,status});
    } else if (event.type === 'turn.failed') {
      fail(data.error?.code === 'CONFIGURATION_ERROR' && !request.model ?
        'ZCode 尚未配置模型。请在智能体管理打开独立 CLI 登录，并在 CLI 中选择模型。' : data.error?.message);
    } else if (event.type === 'turn.completed') {
      if (data.resultType === 'cancelled') return finish({type:'cancelled'});
      if (data.resultType !== 'success') return fail('ZCode 已停止：'+(data.resultType || '未知原因'));
      if (request.compact) {
        compactComplete = true;
        return finishCompact();
      }
      if (typeof data.response === 'string' && data.response.startsWith(text)) {
        const remaining = data.response.slice(text.length);
        if (remaining) emit({type:'delta',text:remaining});
        text = data.response;
      }
      const usage = zcodeUsage(data.usage);
      if (!text.trim()) return fail('ZCode 已结束，未返回助手文本。');
      completed={type:'done',...(assistantMessageId && {nativeTurnId:assistantMessageId}),...(usage && {usage})};
      if (!paths.observeRewind || paths.ephemeral || !accepted || !turnId ||
          ![...tools.values()].some(name=>rewind.writeTool.test(name))) return finish(completed);
      preflight=rewind.probe({call,sessionId,inputId,version:paths.harnessVersion,cwd,complete:files=>{
        if (outcome) return;
        for (const event of files || []) emit(event);
        finish(completed);
      }});
    }
  }
  readProtocolLines(child.stdout,72*1024*1024,line => {
    const message = JSON.parse(line);
    if (typeof message?.method === 'string') {
      if (preflight && !outcome && message.method==='v4/conversation/frame')
        return preflight.frame(message.params);
      if (receiving && message.method === 'state.updated' && message.params?.scope === 'session' &&
          message.params.sessionId === sessionId) return observeRevision(message.params.revision);
      if (prediction) {
        if (message.id != null) prediction.cancel();
        return;
      }
      if (message.id != null) serverRequest(message);
      else if (!completed) notification(message);
    } else if (calls.has(message?.id)) {
      const {accept,recover} = calls.get(message.id);
      calls.delete(message.id);
      if (message.error) {
        const messageText = message.error.message;
        if (typeof messageText === 'string' && recover?.(messageText)) return;
        fail(typeof messageText === 'string' && messageText.startsWith('Reasoning level is required for ') ?
          'ZCode 要求为该模型指定思考等级。请在模型 ID 后加 $等级（如 $medium），以 CLI 支持的选项为准。' : messageText);
      }
      else accept?.(message.result);
    } else guidance.reply(message);
  },error => fail(error instanceof SyntaxError ? '无法读取 ZCode 协议事件。' : error.message),() => Boolean(closeTimer));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {diagnostic = (diagnostic+chunk).slice(-2048);});
  child.stdin.on('error', error => {if (prediction || error.code !== 'EPIPE') fail(error.message);});
  child.once('error',error => fail(error.message));
  child.once('spawn',() => {
    if (outcome) return;
    startupTimer = setTimeout(() => fail(request.compact ? '未能及时确认 ZCode 会话压缩结果。' :
      'ZCode 建立会话超时，请检查 CLI 登录和工作目录。'),request.compact ? 300000 : 90000);
    const workspace = {workspacePath:cwd,workspaceKey:cwd};
    if (fork) forkSession(workspace);
    else if (sessionId) call('session/resume',{sessionId,workspace},opened);
    else call('session/create',{workspace,mode:'build',titleGenerationEnabled:false},opened);
  });
  const closed = new Promise(resolve => child.once('close',code => {
    preflight?.dispose();
    if (completed && !outcome && code===0) outcome=completed;
    guidance.close();
    clearTimeout(startupTimer);
    clearTimeout(closeTimer);
    if (prediction) {
      prediction.disconnected();
      return resolve();
    }
    if (!outcome || (outcome.type === 'done' && code !== 0 && !expectedExit))
      outcome = {type:'error',message:diagnostic.trim() || 'ZCode 协议进程异常退出。'};
    emit(outcome);
    resolve();
  }));
  return {closed,control(action) {
    if (action.type === 'steer') return guidance.control(action);
    const approval = approvals.get(action.requestId);
    if (outcome || action.type !== 'respond' || !approval || approval.responding || !child.stdin.writable ||
        !approval.question && !(action.decision === 'allow' && approval.allowed ||
          action.decision === 'allowRule' && approval.rule || ['deny','cancel'].includes(action.decision)))
      throw new Error('此审批已结束或不支持所选操作。');
    const result = approval.question ? approval.question.respond(action) :
      action.decision === 'allowRule' ? {decision:'allow',permissionUpdates:[approval.rule.update]} :
      action.decision === 'allow' ? {decision:'allow'} : {decision:'deny',reason:approval.denyReason};
    function respond() {
      if (outcome || !child.stdin.writable || approvals.get(action.requestId) !== approval)
        throw new Error('此审批已结束。');
      approvals.delete(action.requestId);
      send({id:approval.id,result});
      emit({type:'requestResolved',requestId:action.requestId,outcome:action.decision});
    }
    approval.responding = true;
    const barrier = guidance.respond(action.requestId);
    return barrier ? barrier.then(respond) : respond();
  },async stop() {
    prediction?.cancel();
    if (!outcome) {
      if (receiving) call('session/stop',{sessionId});
      finish({type:'cancelled'});
    }
    await closed;
  }};
}

module.exports = {launchZCodeTurn,zcodeQuestions};
