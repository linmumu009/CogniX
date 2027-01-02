'use strict';

const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {readProtocolLines,unknownProtocolMessages} = require('./protocol-lines.cjs');
const {version} = require('../package.json');
const {createPredictionOffer} = require('./composer-prediction.cjs');
const {acpForm,qwenQuestions} = require('./acp-questions.cjs');
const {acpUsage,contextUpdate} = require('../native/turn-usage.cjs');
const validSession = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
const validTurn = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value);
const sessionUpdates = new Set(['user_message_chunk','agent_message_chunk','agent_thought_chunk','tool_call','tool_call_update',
  'plan','available_commands_update','current_mode_update','config_option_update','session_info_update','usage_update']);

// Start one native ACP session turn in the cancellable Rust process tree.
// Replay notifications during session/load belong to the previous transcript.
function launchAcpMediaTurn(paths, request, cwd, emit, attachments, killTree, adapter) {
  const fork = paths.nativeFork;
  if (Boolean(request.forkFrom) !== Boolean(fork) ||
      fork && (request.sessionId || request.compact || attachments.length || !validSession(fork.threadId) ||
        (adapter.branchMethod ? !validTurn(fork.lastTurnId) : !adapter.standardFork || fork.lastTurnId != null)))
    throw new Error(adapter.label+' 缺少有效的原生分支信息，未发送消息。');
  if (request.compact && (!validSession(request.sessionId) || request.prompt !== '/compact' || attachments.length ||
      !adapter.compactCommand || !adapter.compactConfirmed))
    throw new Error(adapter.label+' 当前不能压缩此会话。');
  const args = adapter.args || [adapter.command];
  if (!adapter.args && request.model && !adapter.configureModel) args.push('--model', request.model);
  if (adapter.useProviderProtocol && paths.providerProtocol) args.push('--provider-protocol', paths.providerProtocol);
  const child = spawn(paths.executable, args, {cwd, env:paths.env, windowsHide:true,
    detached:process.platform !== 'win32', shell:false, stdio:['pipe','pipe','pipe']});
  const label = adapter.label;
  const writes=require('./workspace-tool-events.cjs').track(cwd,emit,paths.noteWorkspaceRisk,adapter.agentName,paths.noteFileStart);
  const unknown = unknownProtocolMessages(emit,adapter.command);
  let sessionId = request.sessionId, phase = 'init', receivedText = false, terminal, diagnostic = '';
  let handshakeTimer, shutdownTimer, forcedShutdown = false, context, nativeTurnId;
  let prediction, earlySuggestion, readSuggestion = !request.compact && adapter.readSuggestion;
  let compactAvailable, compactConfirmed = false, guidance;
  const approvals = new Map();
  // Only DeepSeek's workspace presets share a native sandbox and approval policy.
  const workspaceSwitch = request.harness === 'deepseek' && adapter.workspaceMode && paths.interactiveApprovals &&
    !paths.ephemeral && ['ask','never'].every(mode => paths.availableApprovalModes?.includes(mode));
  let desktopApprovals = adapter.desktopApprovals;
  const desktopControls = paths.interactiveApprovals && !paths.ephemeral && !paths.qwenSubscription;
  const interactive = Boolean((desktopApprovals || workspaceSwitch) && desktopControls);
  const clientCapabilities = interactive ? {elicitation:{form:{}}} : {};
  // Some ACP agents send only a toolCallId with the permission request.
  // Only retain arguments from live calls on this session and turn.
  const calls = new Map();
  const planId = randomUUID();
  let configure, lastDecision, requestedOption, requestedMode, reportedMode;
  function send(fields) {
    if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...fields}) + '\n');
  }
  function sendGuidance(frame) {
    if (phase !== 'prompt' || terminal || !child.stdin.writable || child.stdin.destroyed ||
        child.stdin.writableEnded || frame.params?.sessionId !== sessionId)
      throw Object.assign(new Error(label+' 本轮已停止接收引导。'),{deliveryNotSent:true});
    send(frame);
  }
  function expireApprovals() {
    for (const id of approvals.keys()) emit({type:'requestResolved',requestId:id,outcome:'expired'});
    approvals.clear();
  }
  function finish(event) {
    if (terminal) return;
    terminal = event;
    guidance?.close();
    clearTimeout(handshakeTimer);
    expireApprovals();
    child.stdin.end();
    shutdownTimer = setTimeout(() => {forcedShutdown = true; killTree(child).catch(() => {});}, 2000);
  }
  function fail(message,reason) {
    if (prediction) return prediction.cancel();
    finish({type:'error',message:String(message || label+' ACP 运行失败。').slice(0,2000),...(reason && {reason})});
  }
  function complete(event) {
    if (!readSuggestion || event.type !== 'done' || approvals.size) return finish(event);
    // The agent generates this notification unprompted. Keep only its stdout
    // listener alive after the reply. Never send another session/prompt.
    phase = 'prediction';
    guidance?.close();
    prediction = createPredictionOffer({privacy:paths.privacy,close:()=>finish(event)});
    if (earlySuggestion !== undefined) prediction.resolve(earlySuggestion);
    emit(event);
    try { paths.onPredictionReady(prediction); } catch { prediction.cancel(); }
  }
  function promptSession() {
    // Qwen can publish available_commands_update after the mode reply. Never
    // let a missing slash command turn into an ordinary model prompt.
    if (request.compact && compactAvailable == null) {
      phase = 'commands';
      return;
    }
    if (request.compact && !compactAvailable) return fail(label+' 未声明上下文压缩命令，未发送消息。');
    const prompt = request.compact ? [{type:'text',text:'/'+adapter.compactCommand}] :
      adapter.promptBlocks(request.prompt,attachments);
    clearTimeout(handshakeTimer);
    emit({type:'session',sessionId});
    if (workspaceSwitch) emit({type:'capabilities',liveModes:['ask','never'],activeMode:adapter.workspaceMode});
    phase = 'prompt';
    send({id:3,method:'session/prompt',params:{sessionId,prompt}});
    guidance?.start?.(sessionId);
  }
  function observeTurnId(message) {
    const id = adapter.readNativeTurnId?.(message,sessionId);
    if (validTurn(id)) nativeTurnId = id;
  }
  function ask(messageId,question) {
    if (question.preview.some(q=>q.isSecret)) readSuggestion = undefined;
    const id = randomUUID();
    approvals.set(id,{messageId,question});
    guidance?.interaction?.(id,sessionId);
    emit({type:'request',requestId:id,kind:'question',title:label+' · 问题',
      decisions:question.decisions,questions:question.preview});
  }
  function handle(message) {
    if (readSuggestion && (phase === 'prompt' || phase === 'prediction')) {
      const text = readSuggestion(message,sessionId);
      if (text !== undefined) {
        if (prediction) prediction.resolve(text);
        else earlySuggestion ??= text;
        return;
      }
      if (prediction) {
        if (message?.method && message.id != null) prediction.cancel();
        return;
      }
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return unknown(undefined,'frame');
    if (message.method && message.id != null) {
      if ([...approvals.values()].some(request=>request.messageId === message.id))
        return fail(label+' 重复使用了未完成的请求标识。','invalidProtocolMessage');
      const current = phase === 'prompt' && message.params?.sessionId === sessionId && approvals.size < 24;
      if (phase === 'prompt' && guidance?.request?.(message,send)) return;
      if (message.method === 'elicitation/create') {
        const form = interactive && current && acpForm(message.params,paths.privacy);
        if (form) return ask(message.id,form);
        send({id:message.id,error:{code:-32602,message:'Unsupported or out-of-session elicitation'}});
        emit({type:'status',text:label+' 的表单与当前会话或支持的字段不匹配，未提交任何答复。'});
      } else if (message.method === 'session/request_permission') {
        const params = message.params;
        const supported = {allow:'allow_once',deny:'reject_once'};
        const choices = new Map();
        if (desktopApprovals && current && Array.isArray(params.options) && params.options.length <= 40 &&
            params.options.every(o=>typeof o?.optionId === 'string' && o.optionId.trim() && o.optionId.length <= 500) &&
            new Set(params.options.map(o=>o.optionId)).size === params.options.length) {
          for (const [decision, kind] of Object.entries(supported)) {
            // A single Allow button cannot choose between different scopes.
            const matches = params.options.filter(item => item.kind === kind);
            if (matches.length > 1) {choices.clear();break;}
            if (matches.length) choices.set(decision,matches[0].optionId);
          }
        }
        const call = {...calls.get(params?.toolCall?.toolCallId),...params?.toolCall};
        if (adapter.agentName === 'qwen-code' &&
            (call._meta?.toolName === 'ask_user_question' || call._meta?.qwenInteractionKind === 'user_question' ||
             call._meta?.qwen?.toolName === 'AskUserQuestion')) {
          const form = interactive && current && qwenQuestions(call,params.options,paths.privacy);
          if (form) return ask(message.id,form);
          send({id:message.id,result:{outcome:{outcome:'cancelled'}}});
          emit({type:'status',text:'Qwen Code 的问题无法在当前会话中提交，已取消。请让智能体直接在聊天中提问。'});
          return;
        }
        if (adapter.requireApprovalInput && (!call.rawInput || JSON.stringify(call.rawInput).length>4000)) choices.clear();
        if (choices.size) {
          const id = randomUUID();
          approvals.set(id,{messageId:message.id,choices,permission:writes.permission(call)});
          guidance?.interaction?.(id,sessionId);
          const title = String(call?._meta?.qwen?.toolName || call?.title || label+' 请求操作批准').slice(0,500);
          const input = call?.rawInput;
          const preview = typeof input?.command === 'string' ? input.command :
            input && typeof input === 'object' ? JSON.stringify(input,null,2) : call?.title;
          const detail = typeof preview === 'string' && preview !== title ?
            (preview.length > 4000 ? preview.slice(0,3980)+'…（内容已截断）' : preview) : undefined;
          const reason = [input?.sandbox_permissions,input?.justification || input?.description]
            .filter(value=>typeof value==='string').join(' · ').trim().slice(0,1000);
          const fields = [{kind:'command',text:detail}];
          if (reason) fields.push({kind:'reason',text:reason});
          emit({type:'request',requestId:id,kind:'approval',title,detail,decisions:[...choices.keys(),'cancel'],
            ...(detail && typeof input?.command === 'string' && {approval:{operation:'terminal',fields}})});
        } else {
          send({id:message.id, result:{outcome:{outcome:'cancelled'}}});
          emit({type:'status', text:label+(desktopApprovals ?
            ' 的请求与当前会话或可选权限不匹配，CogniX 已取消该请求。' :
            workspaceSwitch || adapter.denyExtraPermissions ? ' 请求了额外权限，已按本轮访问范围拒绝。' :
            ' 请求了额外权限，当前通道不允许交互，CogniX 已取消该请求。')});
        }
      } else {
        send({id:message.id, error:{code:-32601,message:'Unsupported client method'}});
        unknown(message.method,'request');
      }
      return;
    }
    if (message.method === 'session/update') {
      if (message.params?.sessionId !== sessionId) return;
      const u = message.params.update;
      if (phase === 'mode' && u?.sessionUpdate === 'current_mode_update') reportedMode = u.currentModeId;
      if (request.compact && phase !== 'init' && u?.sessionUpdate === 'available_commands_update') {
        compactAvailable = Array.isArray(u.availableCommands) && u.availableCommands.some(c=>c?.name === adapter.compactCommand);
        if (phase === 'commands') return promptSession();
      }
      if (phase !== 'prompt') return;
      if (request.compact) {
        if (adapter.compactConfirmed(u)) compactConfirmed = true;
        if (u?.sessionUpdate === 'usage_update') context = contextUpdate(u) || context;
        return;
      }
      observeTurnId(message);
      guidance?.observe?.(u,sessionId);
      if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' &&
          typeof u.content.text === 'string' && u.content.text) {
        receivedText ||= /\S/.test(u.content.text);
        emit({type:'delta', text:u.content.text});
      } else if (u?.sessionUpdate === 'plan') {
        // ACP v1 replaces the entire checklist on every plan notification.
        const states = new Map([['pending','待办'],['in_progress','进行中'],['completed','已完成']]);
        const items = u.entries;
        if (!Array.isArray(items) || items.length > 1000 || items.some(item=>
            typeof item?.content !== 'string' || !item.content.trim() || !states.has(item.status)))
          return unknown('plan','invalid checklist');
        const done = items.filter(item=>item.status === 'completed').length;
        const lines = items.slice(0,40).map(item=>states.get(item.status)+' · '+item.content.slice(0,500));
        if (items.length > lines.length) lines.push('… 另有 '+(items.length-lines.length)+' 项');
        emit({type:'step',id:planId,kind:'plan',title:items.length ? '计划 · '+done+' / '+items.length : '计划已清空',
          detail:lines.join('\n').slice(0,4000),status:done===items.length ? 'done' : 'running'});
      } else if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') {
        if (typeof u.toolCallId !== 'string' || !u.toolCallId || u.toolCallId.length > 200) return;
        writes.acp(u);
        const status = u.status === 'completed' ? 'done' : u.status === 'failed' ? 'error' : 'running';
        const prior = calls.get(u.toolCallId);
        if (status!=='running') calls.delete(u.toolCallId);
        else if (adapter.requireApprovalInput && (prior || calls.size<40)) {
          const rawInput = u.rawInput ?? prior?.rawInput;
          calls.set(u.toolCallId,{title:u.title || prior?.title,
            rawInput:rawInput && JSON.stringify(rawInput).length<=4000 ? rawInput : undefined});
        }
        // Gemini may expose the write_todos tool and count only, without a
        // checklist. Completion of this tool does not complete the checklist.
        const kind = adapter.agentName === 'gemini-cli' && u.toolCallId.startsWith('write_todos__') ? 'plan' : 'tool';
        emit({type:'step',id:u.toolCallId,kind,title:String(u.title || prior?.title || u.kind || label+' 工具').slice(0,200),status});
      } else if (u?.sessionUpdate === 'usage_update') context = contextUpdate(u) || context;
      else if (!sessionUpdates.has(u?.sessionUpdate)) unknown(u?.sessionUpdate,'session update');
      return;
    }
    if (message.method || message.id == null) {
      if (!adapter.notifications?.has(message.method)) unknown(message.method,'notification');
      return;
    }
    // Some agents transfer the final response to the steering request.
    // Let that adapter match both IDs before handling the terminal frame.
    if (phase === 'prompt' && guidance?.reply?.(message)) return;
    const expected = {init:1,session:2,mode:4,model:5,prompt:3,source:6,branch:7}[phase];
    if (message.id !== expected) return unknown(undefined,'unexpected response');
    if (message.error) {
      const detail = message.error.data?.details || message.error.message;
      fail(adapter.errorMessage?.(detail) || detail);
      return;
    }
    const result = message.result;
    if ((phase === 'model' || phase === 'mode') && result?.sessionId != null && result.sessionId !== sessionId)
      return fail(label+' 返回的配置不属于当前会话，消息和附件尚未发出。');
    if (message.id === 1 && phase === 'init') {
      const caps = result?.agentCapabilities;
      if (result?.protocolVersion !== 1 || result?.agentInfo?.name !== adapter.agentName ||
          (attachments.some(f => f.mime.startsWith('image/')) && caps?.promptCapabilities?.image !== true) ||
          (attachments.some(f => f.mime === 'application/pdf') && caps?.promptCapabilities?.embeddedContext !== true) ||
          (sessionId && caps?.loadSession !== true && !adapter.resumeMethod?.(caps))) {
        fail('当前 '+label+' 未声明本轮所需的原生输入或会话恢复能力。'); return;
      }
      adapter.validateCapabilities?.(caps, attachments);
      if (desktopControls && !request.compact) guidance = adapter.createGuidance?.(result.agentInfo,emit,sendGuidance,fail);
      if (fork && adapter.branchMethod) {
        // Qwen's extension needs a loaded source. No prompts, mode changes or
        // permission grants are permitted until the new session is loaded.
        if (caps?.loadSession !== true) return fail(label+' 未声明分支所需的会话加载能力。');
        phase = 'source';
        return send({id:6,method:'session/load',params:{cwd,mcpServers:[],sessionId:fork.threadId}});
      }
      phase = 'session';
      if (fork) {
        const capability = caps?.sessionCapabilities?.fork;
        if (!capability || typeof capability !== 'object' || Array.isArray(capability))
          return fail(label+' 未声明原生会话分支能力。');
        return send({id:2,method:'session/fork',params:{cwd,mcpServers:[],sessionId:fork.threadId}});
      }
      send({id:2,method:sessionId ? adapter.resumeMethod?.(caps) || 'session/load' : 'session/new',params:{cwd,mcpServers:[],...(sessionId && {sessionId})}});
    } else if (message.id === 6 && phase === 'source') {
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          (result.sessionId != null && result.sessionId !== fork.threadId))
        return fail(label+' 加载的原会话与分支请求不符。');
      const params = adapter.branchArgs(fork);
      if (params?.sessionId !== fork.threadId) return fail(label+' 原生分支参数与原会话不符。');
      phase = 'branch';
      send({id:7,method:adapter.branchMethod,params});
    } else if (message.id === 7 && phase === 'branch') {
      if (!validSession(result?.newSessionId) || result.newSessionId === fork.threadId)
        return fail(label+' 未返回独立的分支会话。');
      sessionId = result.newSessionId;
      phase = 'session';
      send({id:2,method:'session/load',params:{cwd,mcpServers:[],sessionId}});
    } else if (message.id === 2 && phase === 'session') {
      if ((fork && (!result || typeof result !== 'object' || Array.isArray(result))) ||
          (result?.sessionId != null && sessionId && sessionId !== result.sessionId)) {
        fail(label+' 未正确恢复指定会话，消息和附件尚未发出。'); return;
      }
      sessionId ||= result?.sessionId;
      if (!validSession(sessionId) || sessionId === fork?.threadId) {
        fail(label+' 返回了无效的会话标识。'); return;
      }
      adapter.validateSession?.(result,request,attachments,paths);
      configure = () => {
        if (!request.approvalMode) return promptSession();
        const modeId = adapter.approvalMode?.(request.approvalMode) || request.approvalMode;
        requestedMode = modeId;
        const modeOption = adapter.desktopApprovals && result?.configOptions?.find(item => item.category === 'mode' && item.type === 'select');
        if (modeOption?.options?.some(option => option.value === modeId)) {
          requestedOption = {id:modeOption.id,value:modeId};
          phase = 'mode';
          send({id:4,method:'session/set_config_option',params:{sessionId,configId:modeOption.id,value:modeId}});
          return;
        }
        if (!result?.modes?.availableModes?.some(mode => mode.id === modeId)) {
          fail(label+' 未声明所选批准方式，消息和附件尚未发出。');return;
        }
        phase = 'mode';
        send({id:4,method:'session/set_mode',params:{sessionId,modeId}});
      };
      const model = request.model && adapter.configureModel?.(result,request.model,sessionId);
      if (model) {
        phase = 'model';
        send({id:5,...model});
      } else configure();
    } else if (message.id === 5 && phase === 'model') {
      const option = result?.configOptions?.find(item=>item.category === 'model');
      const reported = option?.currentValue ?? result?.models?.currentModelId ?? result?.currentModelId;
      if (reported != null && reported !== request.model)
        return fail(label+' 返回的模型与选择不一致，消息和附件尚未发出。');
      configure();
    } else if (message.id === 4 && phase === 'mode') {
      // Older ACP agents acknowledge with {}. If the agent reports the
      // resulting mode, never continue when it contradicts the selection.
      const reported = [reportedMode,result?.currentModeId,result?.modes?.currentModeId];
      if (reported.some(mode=>mode != null && mode !== requestedMode)) {
        fail(label+' 返回的批准方式与选择不一致，消息和附件尚未发出。');return;
      }
      if (requestedOption && Array.isArray(result?.configOptions)) {
        const active = result.configOptions.find(option=>option.id===requestedOption.id);
        if (active?.currentValue !== requestedOption.value) {
          fail(label+' 未确认所选批准方式，消息和附件尚未发出。');return;
        }
      }
      promptSession();
    } else if (message.id === 3 && phase === 'prompt') {
      if (result?.stopReason === 'cancelled') finish({type:'cancelled'});
      else if (result?.stopReason !== 'end_turn') fail(label+' 已停止：'+(result?.stopReason || '未知原因'));
      else {
        const reported = acpUsage(result,context);
        const turn = !reported?.turn && guidance?.turnUsage?.();
        const usage = turn ? {...reported,turn} : reported;
        if (request.compact) {
          if (!compactConfirmed) return fail(label+' 未确认本次上下文压缩已完成。');
          emit({type:'step',id:planId,kind:'tool',title:'压缩上下文',status:'done'});
          emit({type:'delta',text:label+' 已压缩当前会话的上下文。'});
          return finish({type:'done',...(usage && {usage})});
        }
        observeTurnId(message);
        const outcome = receivedText ? {type:'done',...(nativeTurnId && {nativeTurnId})} : {type:'error',reason:'emptyReply',message:
          lastDecision === 'deny' ? '已拒绝本次操作，'+label+' 未继续回复。' :
          lastDecision === 'cancel' ? '已取消本次请求，'+label+' 未继续回复。' : label+' 已结束，未返回助手文本。'};
        complete({...outcome,...(usage && {usage})});
      }
    }
  }
  // Loading a previous turn can replay five 8 MiB attachments in base64.
  readProtocolLines(child.stdout,72*1024*1024,line => {
    const frame = JSON.parse(line);
    // The managed Qwen launcher wraps each stdout line in a Rust bridge record.
    if (!adapter.bridgeRecords) return handle(frame);
    if (frame?.type === 'record') return handle(JSON.parse(frame.line));
    if (frame?.type === 'error') fail(frame.message || frame.text);
  },error =>
    fail(error instanceof SyntaxError ? '无法读取 '+label+' ACP 事件。' : error.message,'invalidProtocolMessage'),() => Boolean(terminal));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { diagnostic = (diagnostic + data).slice(-2048); });
  child.stdin.on('error', error => {if (error.code !== 'EPIPE') fail(error.message);});
  child.once('error', error => fail(error.message));
  const closed = new Promise(resolve => child.once('close', code => {
    guidance?.close();
    clearTimeout(handshakeTimer);
    clearTimeout(shutdownTimer);
    expireApprovals();
    if (prediction) {
      prediction.disconnected();
      return resolve();
    }
    if (!terminal || (terminal.type === 'done' && code !== 0 && !forcedShutdown)) {
      terminal = {type:'error', message:diagnostic.trim() || label+' ACP 异常退出。'};
    }
    emit(terminal);
    resolve();
  }));
  child.once('spawn', () => {
    if (terminal) return;
    handshakeTimer = setTimeout(() => fail(phase === 'commands' ? label+' 未声明上下文压缩命令，未发送消息。' :
      label+' 建立会话超时，请检查登录及工作目录。'), 90000);
    send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities,clientInfo:{name:'CogniX',version}}});
  });
  return {closed, control(action) {
    if (action?.type === 'steer') {
      if (!guidance || phase !== 'prompt' || terminal || !child.stdin.writable || child.stdin.writableEnded)
        throw Object.assign(new Error(label+' 本轮无法接收引导，请排入下一轮。'),{deliveryNotSent:true});
      return guidance.control(action);
    }
    if (action?.type === 'setApprovalMode') {
      if (!workspaceSwitch || terminal || phase !== 'prompt' || !child.stdin.writable || !['ask','never'].includes(action.mode))
        throw new Error('当前运行无法更改批准方式。');
      desktopApprovals = action.mode === 'ask';
      emit({type:'capabilities',activeMode:action.mode});
      return;
    }
    const approval = approvals.get(action?.requestId);
    if (terminal || !child.stdin.writable || action?.type !== 'respond' || !approval ||
        !(approval.question ? approval.question.decisions.includes(action.decision) :
          action.decision === 'cancel' || approval.choices.has(action.decision)))
      throw new Error('此审批已结束或不支持所选操作。');
    const result = approval.question ? approval.question.respond(action) : {outcome:action.decision === 'cancel' ?
      {outcome:'cancelled'} : {outcome:'selected',optionId:approval.choices.get(action.decision)}};
    approvals.delete(action.requestId);
    approval.permission?.(action.decision);
    guidance?.respond?.(action.requestId);
    lastDecision = approval.question && action.decision === 'deny' ? 'cancel' : action.decision;
    send({id:approval.messageId,result});
    emit({type:'requestResolved',requestId:action.requestId,outcome:action.decision});
  }, async stop() {
    if (prediction) prediction.cancel();
    else if (!terminal) {
      if (phase === 'prompt') send({method:'session/cancel',params:{sessionId}});
      finish({type:'cancelled'});
    }
    await closed;
  }};
}

module.exports = {launchAcpMediaTurn};
