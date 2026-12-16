'use strict';

const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {readProtocolLines,unknownProtocolMessages} = require('./protocol-lines.cjs');
const {version} = require('../package.json');
const {acpUsage,contextUpdate} = require('../native/turn-usage.cjs');
const sessionUpdates = new Set(['user_message_chunk','agent_message_chunk','agent_thought_chunk','tool_call','tool_call_update',
  'plan','available_commands_update','current_mode_update','config_option_update','session_info_update','usage_update']);

// Start one native ACP session turn in the cancellable Rust process tree.
// Replay notifications during session/load belong to the previous transcript.
function launchAcpMediaTurn(paths, request, cwd, emit, attachments, killTree, adapter) {
  const args = adapter.args || [adapter.command];
  if (!adapter.args && request.model && !adapter.configureModel) args.push('--model', request.model);
  if (adapter.useProviderProtocol && paths.providerProtocol) args.push('--provider-protocol', paths.providerProtocol);
  const child = spawn(paths.executable, args, {cwd, env:paths.env, windowsHide:true,
    detached:process.platform !== 'win32', shell:false, stdio:['pipe','pipe','pipe']});
  const label = adapter.label;
  const unknown = unknownProtocolMessages(emit,adapter.command);
  let sessionId = request.sessionId, phase = 'init', receivedText = false, terminal, diagnostic = '';
  let handshakeTimer, shutdownTimer, forcedShutdown = false, context;
  const approvals = new Map();
  // Some ACP agents send only a toolCallId with the permission request.
  // Only retain arguments from live calls on this session and turn.
  const calls = new Map();
  let configure, lastDecision, requestedOption;
  function send(fields) {
    if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...fields}) + '\n');
  }
  function expireApprovals() {
    for (const id of approvals.keys()) emit({type:'requestResolved',requestId:id,outcome:'expired'});
    approvals.clear();
  }
  function finish(event) {
    if (terminal) return;
    terminal = event;
    clearTimeout(handshakeTimer);
    expireApprovals();
    child.stdin.end();
    shutdownTimer = setTimeout(() => {forcedShutdown = true; killTree(child).catch(() => {});}, 2000);
  }
  function fail(message,reason) {finish({type:'error',message:String(message || label+' ACP 运行失败。').slice(0,2000),...(reason && {reason})});}
  function promptSession() {
    const prompt = adapter.promptBlocks(request.prompt,attachments);
    clearTimeout(handshakeTimer);
    emit({type:'session',sessionId});
    phase = 'prompt';
    send({id:3,method:'session/prompt',params:{sessionId,prompt}});
  }
  function handle(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return unknown(undefined,'frame');
    if (message.method && message.id != null) {
      if (message.method === 'session/request_permission') {
        const params = message.params;
        const supported = {allow:'allow_once',deny:'reject_once'};
        const choices = new Map();
        if (adapter.desktopApprovals && phase === 'prompt' && params?.sessionId === sessionId && Array.isArray(params.options)) {
          for (const [decision, kind] of Object.entries(supported)) {
            const option = params.options.find(item => item?.kind === kind && typeof item.optionId === 'string');
            if (option) choices.set(decision,option.optionId);
          }
        }
        const call = {...calls.get(params?.toolCall?.toolCallId),...params?.toolCall};
        if (adapter.requireApprovalInput && (!call.rawInput || JSON.stringify(call.rawInput).length>4000)) choices.clear();
        if (choices.size) {
          const id = randomUUID();
          approvals.set(id,{messageId:message.id,choices});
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
          emit({type:'status', text:label+(adapter.desktopApprovals ?
            ' 的请求与当前会话或可选权限不匹配，CogniX 已取消该请求。' :
            adapter.denyExtraPermissions ? ' 请求了额外权限，已按本轮访问范围拒绝。' :
            ' 请求了额外权限，当前通道不允许交互，CogniX 已取消该请求。')});
        }
      } else {
        send({id:message.id, error:{code:-32601,message:'Unsupported client method'}});
        unknown(message.method,'request');
      }
      return;
    }
    if (message.method === 'session/update') {
      if (phase !== 'prompt' || message.params?.sessionId !== sessionId) return;
      const u = message.params.update;
      if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' &&
          typeof u.content.text === 'string' && u.content.text) {
        receivedText ||= /\S/.test(u.content.text);
        emit({type:'delta', text:u.content.text});
      } else if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') {
        if (typeof u.toolCallId !== 'string' || !u.toolCallId || u.toolCallId.length > 200) return;
        const status = u.status === 'completed' ? 'done' : u.status === 'failed' ? 'error' : 'running';
        const prior = calls.get(u.toolCallId);
        if (status!=='running') calls.delete(u.toolCallId);
        else if (adapter.requireApprovalInput && (prior || calls.size<40)) {
          const rawInput = u.rawInput ?? prior?.rawInput;
          calls.set(u.toolCallId,{title:u.title || prior?.title,
            rawInput:rawInput && JSON.stringify(rawInput).length<=4000 ? rawInput : undefined});
        }
        emit({type:'step',id:u.toolCallId,kind:'tool',title:String(u.title || prior?.title || u.kind || label+' 工具').slice(0,200),status});
      } else if (u?.sessionUpdate === 'usage_update') context = contextUpdate(u) || context;
      else if (!sessionUpdates.has(u?.sessionUpdate)) unknown(u?.sessionUpdate,'session update');
      return;
    }
    if (message.method || message.id == null) {
      if (!adapter.notifications?.has(message.method)) unknown(message.method,'notification');
      return;
    }
    const expected = {init:1,session:2,mode:4,model:5,prompt:3}[phase];
    if (message.id !== expected) return unknown(undefined,'unexpected response');
    if (message.error) {
      const detail = message.error.data?.details || message.error.message;
      fail(adapter.errorMessage?.(detail) || detail);
      return;
    }
    const result = message.result;
    if (message.id === 1 && phase === 'init') {
      const caps = result?.agentCapabilities;
      if (result?.protocolVersion !== 1 || result?.agentInfo?.name !== adapter.agentName ||
          (attachments.some(f => f.mime.startsWith('image/')) && caps?.promptCapabilities?.image !== true) ||
          (attachments.some(f => f.mime === 'application/pdf') && caps?.promptCapabilities?.embeddedContext !== true) ||
          (sessionId && caps?.loadSession !== true && !adapter.resumeMethod?.(caps))) {
        fail('当前 '+label+' 未声明本轮所需的原生输入或会话恢复能力。'); return;
      }
      adapter.validateCapabilities?.(caps, attachments);
      phase = 'session';
      send({id:2,method:sessionId ? adapter.resumeMethod?.(caps) || 'session/load' : 'session/new',params:{cwd,mcpServers:[],...(sessionId && {sessionId})}});
    } else if (message.id === 2 && phase === 'session') {
      if (result?.sessionId && sessionId && sessionId !== result.sessionId) {
        fail(label+' 恢复了其他会话，未发送附件。'); return;
      }
      sessionId ||= result?.sessionId;
      if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(sessionId)) {
        fail(label+' 返回了无效的会话标识。'); return;
      }
      adapter.validateSession?.(result,request,attachments,paths);
      configure = () => {
        if (!request.approvalMode) return promptSession();
        const modeId = adapter.approvalMode?.(request.approvalMode) || request.approvalMode;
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
      configure();
    } else if (message.id === 4 && phase === 'mode') {
      // Older ACP agents acknowledge with {}. If the agent reports the
      // resulting mode, never continue when it contradicts the selection.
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
        const usage = acpUsage(result,context);
        const outcome = receivedText ? {type:'done'} : {type:'error',reason:'emptyReply',message:
          lastDecision === 'deny' ? '已拒绝本次操作，'+label+' 未继续回复。' :
          lastDecision === 'cancel' ? '已取消本次请求，'+label+' 未继续回复。' : label+' 已结束，未返回助手文本。'};
        finish({...outcome,...(usage && {usage})});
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
    clearTimeout(handshakeTimer);
    clearTimeout(shutdownTimer);
    expireApprovals();
    if (!terminal || (terminal.type === 'done' && code !== 0 && !forcedShutdown)) {
      terminal = {type:'error', message:diagnostic.trim() || label+' ACP 异常退出。'};
    }
    emit(terminal);
    resolve();
  }));
  child.once('spawn', () => {
    if (terminal) return;
    handshakeTimer = setTimeout(() => fail(label+' 建立会话超时，请检查登录及工作目录。'), 90000);
    send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'CogniX',version}}});
  });
  return {closed, control(action) {
    const approval = approvals.get(action.requestId);
    if (terminal || !child.stdin.writable || action.type !== 'respond' || !approval ||
        action.decision !== 'cancel' && !approval.choices.has(action.decision))
      throw new Error('此审批已结束或不支持所选操作。');
    approvals.delete(action.requestId);
    lastDecision = action.decision;
    const outcome = action.decision === 'cancel' ? {outcome:'cancelled'} :
      {outcome:'selected',optionId:approval.choices.get(action.decision)};
    send({id:approval.messageId,result:{outcome}});
    emit({type:'requestResolved',requestId:action.requestId,outcome:action.decision});
  }, async stop() {
    if (!terminal) {
      if (phase === 'prompt') send({method:'session/cancel',params:{sessionId}});
      finish({type:'cancelled'});
    }
    await closed;
  }};
}

module.exports = {launchAcpMediaTurn};
