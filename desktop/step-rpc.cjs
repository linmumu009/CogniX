'use strict';

const {spawn} = require('node:child_process');
const {createHash,randomUUID} = require('node:crypto');
const {cliCapabilities} = require('../build/shared/model-capabilities.js');
const {createDecoder} = require('../native/events.cjs');
const {readProtocolLines,unknownProtocolMessages} = require('./protocol-lines.cjs');
const {stepDialogs} = require('./step-dialogs.cjs');

const imageMimeTypes = new Set(['image/png','image/gif','image/jpeg','image/webp']);
const validSession = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(id);
// One stdout message can echo all five 8 MiB images.
const maxRecordBytes = 72 * 1024 * 1024;
const contentText = content => typeof content === 'string' ? content : Array.isArray(content)
  ? content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('') : '';
const imageBlocks = blocks => blocks.map(({mime,data})=>({type:'image',mimeType:mime,data}));
const fingerprints = blocks => blocks.filter(b=>b?.type === 'image' && typeof b.data === 'string')
  .map(b=>b.mimeType+':'+createHash('sha256').update(b.data).digest('hex')).join(',');

function forkIds(data) {
  if (!Array.isArray(data?.messages)) return;
  const ids = data.messages.map(m=>m?.entryId);
  if (ids.every(validSession) && new Set(ids).size === ids.length) return ids;
}

function launchStepTurn(paths, request, cwd, emit, blocks, killTree) {
  if (blocks.length > 5 || blocks.some(b => !imageMimeTypes.has(b?.mime) || typeof b.data !== 'string')) {
    throw new Error('Step Code RPC 每条消息最多支持五张 PNG、JPEG、GIF 或 WebP 图片。');
  }
  const capabilities = cliCapabilities('stepcode',paths.stepVersion);
  const history = paths.interactiveStep && !paths.ephemeral && capabilities.fork === 'turn';
  const source = request.forkFrom && paths.nativeFork;
  if ((request.compact || request.forkFrom) && (!history || blocks.length ||
      (request.compact ? !capabilities.compact || request.forkFrom || !validSession(request.sessionId) || request.prompt !== '/compact' :
        request.sessionId || !validSession(source?.threadId) || !validSession(source?.lastTurnId)))) {
    throw new Error('Step Code 无法验证原生会话操作。');
  }
  const requestedSession = source?.threadId || request.sessionId;
  const fullAccess = request.approvalMode === 'step-full-access';
  // Step's low-level auto flag means Approve for Me and overrides the full-access preset.
  const args = ['stepcode-rpc'];
  if (fullAccess) args.push('--permission-preset','full-access');
  else if (request.approvalMode) args.push('--approval-mode',request.approvalMode);
  if (paths.providerProtocol) args.push('--provider-protocol',paths.providerProtocol);
  if (request.model) args.push('--model',request.model);
  if (request.reasoningEffort) args.push('--reasoning-effort',request.reasoningEffort);
  if (requestedSession) args.push('--session',requestedSession);
  const child = spawn(paths.executable,args,{cwd,env:paths.env,windowsHide:true,
    detached:process.platform !== 'win32',shell:false,stdio:['pipe','pipe','pipe']});
  let decode = createDecoder('stepcode');
  let presetConfirmed = false, waitingForPreset;
  const unknown = unknownProtocolMessages(emit,'stepcode-rpc');
  let terminal, deadline, killTimer, diagnostic = '', stopTimer, drained = false;
  let sessionId, controlImages = false, promptSent = false, accepted = false, settled = false, started = false;
  let historyRequest, completedReply;
  let stopping = false, aborted = false, announced = false, hasToolResult = false, toolFailure = '';
  const pending = new Map(), commands = new Map(), usedIds = new Set();
  const unsupportedPrompts = new Set();
  const dialogs = stepDialogs({emit:dialogEvent,send,interactive:paths.interactiveStep,privacy:paths.privacy});

  function dialogEvent(event) {
    if (!terminal && !stopping && !accepted) {
      if (event.type === 'request') clearTimeout(deadline);
      if (event.type === 'requestResolved' && !dialogs.pending) {
        if (waitingForPreset) releaseState();
        else awaitResponse(promptSent ? 'prompt':'get_state');
      }
    }
    emit(event);
  }

  function send(value,confirm=false) {
    if (child.stdin.destroyed || !child.stdin.writable) {
      if (confirm) return Promise.reject(new Error('Step Code 进程已关闭。'));
      return;
    }
    const line = JSON.stringify(value)+'\n';
    if (confirm) return new Promise((resolve,reject) => child.stdin.write(line,e => e ? reject(e):resolve()));
    child.stdin.write(line);
  }
  function drop(entry) {
    if (!pending.delete(entry.inputId)) return;
    emit({type:'nativeDropped',inputId:entry.inputId,mode:entry.mode});
  }
  function retire() {
    clearTimeout(deadline); clearTimeout(stopTimer);
    for (const entry of pending.values()) drop(entry);
    for (const entry of commands.values()) {
      clearTimeout(entry.timer);
      if (entry.delivered) entry.resolve();
      else entry.reject(Object.assign(new Error('Step Code 已结束，未确认这条输入。'),{deliveryUncertain:true}));
    }
    commands.clear(); dialogs.close();
  }
  function finish(event) {
    if (terminal) return;
    terminal = event; retire();
    child.stdin.end();
    killTimer = setTimeout(() => killTree(child).catch(()=>{}),2000);
  }
  function fail(message,reason) {
    finish({type:'error',message:String(message || 'Step Code RPC 运行失败。').slice(0,4096),...(reason && {reason})});
  }
  function awaitResponse(command) {
    clearTimeout(deadline);
    deadline = setTimeout(() => fail('等待 Step Code 确认 '+command+' 超时。'),60000);
  }
  function announce() {
    if (!announced && paths.interactiveStep && started && !stopping) {
      announced = true;
      emit({type:'capabilities',steer:true,followUp:true,controlImages,nativeQueue:true});
    }
  }
  function historyCall(type,args,then) {
    const id = randomUUID();
    historyRequest = {id,type,then};
    // Metadata is optional. Never turn a successful model reply into a failure
    // solely because an updated RPC server no longer returns fork anchors.
    if (completedReply) deadline = setTimeout(()=>finish(completedReply),2000);
    else awaitResponse(type);
    send({id,type,...args});
  }
  function branch(data) {
    const ids = forkIds(data);
    const index = ids?.indexOf(source.lastTurnId) ?? -1;
    if (index < 0) return fail('Step Code 未找到选定的原生分支点。');
    // RPC fork excludes the selected *user* entry. To keep the requested
    // assistant answer, cut immediately before the next user or clone the tip.
    const next = ids[index+1], prefix = ids.slice(0,index+1);
    historyCall(next ? 'fork':'clone',next ? {entryId:next}:{},result=>{
      if (result?.cancelled !== false) return fail('Step Code 未确认创建新分支。');
      historyCall('get_state',{},state=>submit(state,prefix));
    });
  }
  // The CLI can publish its initial state while the native confirmation
  // dialog is still open. Its Full Access status arrives after the answer.
  // A cancel leaves the fallback status unchanged. Never prompt on fallback.
  function releaseState() {
    clearTimeout(deadline);
    if (dialogs.pending) return;
    if (!presetConfirmed) {
      deadline = setTimeout(()=>fail('Step Code 未确认完全访问权限，消息尚未发出。'),2500);
      return;
    }
    const state = waitingForPreset;
    waitingForPreset = undefined;
    submit(state);
  }
  function submit(state,prefix) {
    // The native risk dialog may be declined. Step then silently falls back
    // to Approve for Me. Require its status before a prompt, fork or compact.
    if (fullAccess && !presetConfirmed) return fail('Step Code 未确认完全访问权限，消息尚未发出。');
    if (!validSession(state?.sessionId) || (prefix ? requestedSession === state.sessionId :
        requestedSession && requestedSession !== state.sessionId)) {
      return fail('Step Code 未能打开所选原生会话。');
    }
    sessionId = state.sessionId;
    controlImages = state.model?.input?.includes('image') === true && paths.stepModelImages !== false;
    if (blocks.length && !controlImages) return fail('Step Code 当前选择的模型未声明图像输入。请更换支持图片的模型或移除原图。');
    if (request.model) {
      const model = state.model || {};
      const ids = paths.providerProtocol ? [model.id] : [model.id,model.provider+'/'+model.id];
      const matches = ids.some(id=>request.model === id || (!paths.providerProtocol && state.thinkingLevel && request.model === id+':'+state.thinkingLevel));
      if (!matches || (paths.providerProtocol && model.provider !== 'cognix')) {
        return fail('Step Code 当前模型与指定的模型或供应商连接不一致，请使用完整模型标识重新选择。');
      }
    }
    if (source || request.compact) {
      if (state.isStreaming || state.isCompacting || state.pendingMessageCount) return fail('Step Code 原生会话仍在运行。');
      if (source && !prefix) return historyCall('get_fork_messages',{},branch);
      if (prefix) return historyCall('get_fork_messages',{},data=>{
        const ids = forkIds(data);
        if (ids?.length !== prefix.length || !prefix.every((id,i)=>ids[i] === id))
          return fail('Step Code 新会话与所选分支点不一致，未发送消息。');
        sendPrompt();
      });
      emit({type:'session',sessionId});
      return historyCall('compact',{},data=>{
        if (typeof data?.summary !== 'string' || !data.summary.trim()) return fail('Step Code 未确认完成上下文压缩。');
        emit({type:'delta',text:'Step Code 已压缩会话上下文。'});
        finish({type:'done'});
      });
    }
    sendPrompt();
  }
  function sendPrompt() {
    emit({type:'session',sessionId});
    promptSent = true;
    awaitResponse('prompt');
    send({id:'prompt',type:'prompt',message:request.prompt,...(blocks.length && {images:imageBlocks(blocks)})});
  }
  function resultForReply(nextInput=false) {
    const [decoded] = decode({type:'done'});
    if (decoded.type === 'error') return {type:'error',message:decoded.text};
    if (!decoded.emptyText || hasToolResult) return {type:'done',...(decoded.usage && {usage:decoded.usage})};
    if (toolFailure) return {type:'error',message:toolFailure};
    return nextInput ? {type:'cancelled',message:'Step 已接收下一条输入，前一条未返回助手文本。'} :
      {type:'error',reason:'emptyReply',message:'Step Code 已结束，但未返回助手文本。'};
  }
  function complete() {
    if (!settled || terminal) return;
    if (stopping) {
      if (aborted) finish({type:'cancelled'});
      return;
    }
    if (!accepted || commands.size || completedReply) return;
    const result = resultForReply();
    if (!history || result.type !== 'done') return finish(result);
    completedReply = result;
    historyCall('get_fork_messages',{},data=>{
      const nativeTurnId = forkIds(data)?.at(-1);
      finish(nativeTurnId ? {...result,nativeTurnId}:result);
    });
  }
  // Queue updates supply the expanded command text for skill/template inputs.
  // The queue becoming empty is not proof that a message reached the model.
  let sequence=0;
  function observeQueue(event) {
    sequence++;
    for (const entry of pending.values()) {
      if (!entry.commandId) continue;
      const values = entry.mode === 'steer' ? event.steering : event.followUp;
      if (!Array.isArray(values)) continue;
      if (entry.text.trimStart().startsWith('/') && !entry.wireText && values.length === 1 &&
          typeof values[0] === 'string') entry.wireText=values[0];
      if (values.includes(entry.text) || entry.wireText !== undefined && values.includes(entry.wireText)) entry.wasQueued=true;
      else if (entry.wasQueued && !entry.dequeuedAt) entry.dequeuedAt=sequence;
    }
  }
  let firstUser = true, userOpen = false;
  function delivered(message) {
    // Only native input events emitted after prompt submission are live. On
    // resume, Step may emit earlier transcript entries as entry_appended.
    if (firstUser) {firstUser=false;return;}
    const text = contentText(message.content);
    let matches = [...pending.values()].filter(e => e.commandId && (e.text === text || e.wireText === text));
    if (matches.length > 1) {
      const signature=fingerprints(Array.isArray(message.content) ? message.content : []);
      const sameImages=matches.filter(e=>e.imageFingerprint === signature);
      if (sameImages.length) matches=sameImages;
      matches.sort((a,b)=>(a.dequeuedAt || Infinity)-(b.dequeuedAt || Infinity) ||
        Number(b.mode === 'steer')-Number(a.mode === 'steer'));
    }
    const entry = matches[0];
    if (!entry) return;
    pending.delete(entry.inputId);entry.delivered = true;
    commands.delete(entry.commandId);clearTimeout(entry.timer);
    entry.resolve();
    if (entry.mode === 'steer') {
      emit({type:'nativeDelivery',inputId:entry.inputId,mode:entry.mode,sessionId});
      return;
    }
    dialogs.close(true);
    unsupportedPrompts.clear();
    const previousResult = resultForReply(true);
    emit({type:'nativeDelivery',inputId:entry.inputId,mode:entry.mode,sessionId,previousResult,
      previousStatus:previousResult.type,...(previousResult.message && {previousNote:previousResult.message})});
    decode = createDecoder('stepcode');hasToolResult=false;toolFailure='';
  }
  function response(event) {
    const entry = commands.get(event.id);
    if (entry) {
      commands.delete(event.id);clearTimeout(entry.timer);
      if (!event.success || event.command !== entry.mode) {
        const reason = String(event.error || 'Step Code 拒绝了这条输入。');
        pending.delete(entry.inputId);
        const error=new Error(paths.privacy?.contains(reason) ? 'Step Code 拒绝了这条输入。' : reason.slice(0,1000));
        if (event.command !== entry.mode || event.success !== false) error.deliveryUncertain = true;
        entry.reject(error);
      } else {
        if (!entry.delivered && pending.has(entry.inputId)) emit({type:'nativeQueued',inputId:entry.inputId,mode:entry.mode});
        entry.resolve();
      }
      return complete();
    }
    if (stopping && event.id === 'clear') {
      if (event.success && event.command === 'clear_queue') {
        for (const e of pending.values()) {
          const removed=e.mode === 'steer' ? event.data?.steering:event.data?.followUp;
          if (Array.isArray(removed) && removed.some(s=>s===e.text || s===e.wireText)) drop(e);
        }
        dialogs.close(true); send({id:'abort',type:'abort'});
      } else finish({type:'cancelled'}); // Kill the tree without continuing a possibly uncleared queue.
      return;
    }
    if (stopping && event.id === 'abort') {
      if (event.success && event.command === 'abort') {aborted=true;complete();}
      else finish({type:'cancelled'});
      return;
    }
    if (stopping) return;
    if (historyRequest) {
      const {id,type,then} = historyRequest;
      if (event.id !== id) return unknown(undefined,'unexpected response');
      clearTimeout(deadline);
      historyRequest = undefined;
      if (event.command !== type || event.success !== true) {
        if (completedReply) return finish(completedReply);
        if (type === 'compact' && /nothing to compact/i.test(event.error))
          return fail('当前会话太短，Step Code 无需压缩。');
        return fail('Step Code 未确认原生会话操作 '+type+'。');
      }
      return then(event.data);
    }
    if (!['state','prompt','idle-check'].includes(event.id)) return unknown(undefined,'unexpected response');
    if (event.command !== (event.id === 'prompt' ? 'prompt':'get_state')) return fail('Step Code 返回了不匹配的命令回执。');
    if (!event.success) return fail(event.error);
    if (event.id === 'state' && !promptSent) {
      clearTimeout(deadline);
      if (fullAccess) {
        waitingForPreset = event.data || {};
        releaseState();
      } else submit(event.data);
    }
    else if (event.id === 'prompt') {
      clearTimeout(deadline);accepted=true;
      if (!started && !settled && request.prompt.trimStart().startsWith('/')) {
        awaitResponse('get_state');send({id:'idle-check',type:'get_state'});
      }
      complete();
    } else if (event.id === 'idle-check') {
      clearTimeout(deadline);
      if (!started && !event.data?.isStreaming && !event.data?.pendingMessageCount) {
        if (blocks.length) fail('这条 Step Code 命令已处理，但没有发起图片问答。');
        else {emit({type:'status',text:'Step Code 已处理命令。'});finish({type:'done'});}
      }
    }
  }
  function receive(line) {
    const event = JSON.parse(line);
    if (!event || typeof event !== 'object' || Array.isArray(event)) return unknown(undefined,'frame');
    if (event?.type === 'response') return response(event);
    if (event.type === 'extension_ui_request') {
      if (event.method === 'setStatus' && event.statusKey === 'step-permission') {
        presetConfirmed = /^Mode: Full Access(?: \(auto-resume\))?$/.test(event.statusText);
        if (waitingForPreset && presetConfirmed) releaseState();
      }
      const unsupported = event.method === 'confirm' && unsupportedPrompts.has(event.title);
      return dialogs.receive(event,unsupported && 'Step Code 当前通道无法显示内置选择题，未授权工具执行。请查看工具详情，在聊天中回答。');
    }
    if (!promptSent) return;
    // Step 0.1.8 asks for permission before discovering that clarify_user
    // requires a TUI. Only cancel an exact match for the live built-in tool.
    if (paths.stepVersion === '0.1.8' && validSession(event.toolCallId)) {
      const title = 'Approve clarify_user ['+event.toolCallId+']';
      if (event.type === 'tool_execution_start' && event.toolName === 'clarify_user' && unsupportedPrompts.size < 24)
        unsupportedPrompts.add(title);
      if (event.type === 'tool_execution_end') unsupportedPrompts.delete(title);
    }
    if (event.type === 'agent_start') {started=true;settled=false;announce();return;}
    if (event.type === 'queue_update') return observeQueue(event);
    if (event.type === 'auto_retry_start') emit({type:'status',text:'Step Code 正在重试请求。'});
    if (event.type === 'extension_error') emit({type:'status',text:'Step 扩展错误 · '+String(event.error || event.event || '未知').slice(0,1200)});
    if (event.type === 'agent_settled') {
      if (event.failure && !stopping) return fail(event.failure.message || event.failure.reason);
      settled = true;
      return complete();
    }
    if (event.message?.role === 'user') {
      if (event.type === 'message_start') {delivered(event.message);userOpen=true;}
      if (event.type === 'message_end') {if (!userOpen) delivered(event.message);userOpen=false;}
      return;
    }
    if (!['message_start','message_update','message_end','tool_execution_start','tool_execution_end'].includes(event.type)) {
      if (!['agent_end','turn_start','turn_end','tool_execution_update','entry_appended','auto_compaction_start',
        'auto_compaction_end','auto_retry_start','auto_retry_end','extension_error'].includes(event.type)) unknown(event.type);
      return;
    }
    for (const result of decode({type:'record',line})) {
      if (result.type === 'text') emit({type:'delta',text:result.text});
      else if (result.type === 'activity') emit({type:'status',text:result.text});
      else if (result.type === 'step' || result.type === 'fileChange') {
        if (event.type === 'tool_execution_end' && result.status === 'done') hasToolResult=true;
        if (event.type === 'tool_execution_end' && result.status === 'error') toolFailure='Step 工具失败 · '+result.title;
        emit(result);
      }
    }
  }
  async function control(action) {
    if (!paths.interactiveStep || terminal || stopping) throw new Error('此 Step Code 任务已结束或不支持交互。');
    if (action?.type === 'respond') return dialogs.respond(action);
    const {type:mode,inputId,text,images=[]} = action || {};
    if (!announced || !['steer','follow_up'].includes(mode) || !validSession(inputId) || usedIds.has(inputId) ||
        typeof text !== 'string' || text.length > (mode === 'steer' ? 8000:32000) || !Array.isArray(images) || images.length > 5 ||
        (!text.trim() && !images.length)) throw new Error('Step Code 消息无效或标识已使用。');
    if (images.length && !controlImages) throw new Error('Step Code 当前模型未声明图像输入。');
    if ([...pending.values()].some(e => e.mode === mode)) throw new Error('已有同类输入等待 Step Code 送入。');
    const entry = {inputId,mode,text}; pending.set(inputId,entry);usedIds.add(inputId);
    try {
      const wire = [];
      for (const item of images) {
        const image = item?.imageHash && !item.dataUrl && paths.loadImage ? await paths.loadImage(item) : require('./files.cjs').validateAttachment(item);
        if (image.kind !== 'image' || !imageMimeTypes.has(image.mime)) throw new Error('Step Code 运行中仅接受原图附件。');
        wire.push({type:'image',mimeType:image.mime,data:image.dataUrl.slice(image.dataUrl.indexOf(',')+1)});
      }
      if (terminal || stopping || settled) throw new Error('Step Code 已停止接收输入。');
      entry.imageFingerprint=fingerprints(wire);
      action.assertCurrentReply?.();
      entry.commandId = randomUUID();
      await new Promise((resolve,reject) => {
        Object.assign(entry,{resolve,reject,timer:setTimeout(()=>{
          commands.delete(entry.commandId);
          // A lost acknowledgement leaves delivery uncertain. Close this
          // process before allowing the retained draft to be retried.
          reject(Object.assign(new Error('等待 Step Code 确认输入超时。'),{deliveryUncertain:true}));
          fail('Step Code 未确认输入，进程已停止。');
        },60000)});
        commands.set(entry.commandId,entry);
        send({type:mode,id:entry.commandId,message:text,...(wire.length && {images:wire})},true)
          .catch(error=>reject(Object.assign(error,{deliveryUncertain:true})));
      });
    } catch(error) {
      if (entry.commandId) commands.delete(entry.commandId);
      clearTimeout(entry.timer);
      pending.delete(entry.inputId);throw error;
    }
  }
  readProtocolLines(child.stdout,maxRecordBytes,receive,
    error=>fail(error instanceof SyntaxError ? 'Step Code RPC 返回了无效的 JSON 事件。' : error.message,'invalidProtocolMessage'),()=>Boolean(terminal));
  child.stderr.setEncoding('utf8').on('data',s=>{diagnostic = (diagnostic+s).slice(-4096);});
  child.stdin.on('error',error=>{if (error.code !== 'EPIPE') fail(error.message);});
  child.once('error',error=>fail(error.message));
  const closed = new Promise(resolve => child.once('close',code => {
    drained=true;clearTimeout(killTimer);retire();
    if (!terminal || code && terminal.type === 'done') {
      terminal = stopping ? {type:'cancelled'} : {type:'error',message:diagnostic.trim() || 'Step Code RPC 在本轮完成前已退出。'};
    }
    emit(terminal);resolve();
  }));
  awaitResponse('get_state');
  send({id:'state',type:'get_state'});
  return {closed,control,stop() {
    if (!terminal && !stopping && !drained) {
      stopping=true;clearTimeout(deadline);
      if (!promptSent) finish({type:'cancelled'});
      else {
        stopTimer=setTimeout(()=>finish({type:'cancelled'}),4000);
        send({id:'clear',type:'clear_queue'});
      }
    }
    return closed;
  }};
}

module.exports = {launchStepTurn,launchStepImageTurn:launchStepTurn};
