'use strict';

const {claudeRule}=require('./approval-rules.cjs');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {choiceQuestions}=require('./choice-questions.cjs');
const {readProtocolLines}=require('./protocol-lines.cjs');
const {createPredictionOffer}=require('./composer-prediction.cjs');
const {createClaudeGuidance}=require('./claude-guidance.cjs');
const {claudeProjectTools}=require('./claude-project-threads.cjs');

// Keep stdin open until the final result: Claude routes tool decisions back to
// the host on this same stream. No CLI or project setting is written here.
function launchClaudeTurn({paths,request,cwd,emit,blocks,provider},killTree) {
  const env={...paths.env};
  for (const key of Object.keys(env)) {
    if (/^COGNIX_MODEL_(MODE|SESSION|NAME|FORK_AT)$/i.test(key) ||
        !provider && /^COGNIX_(PROVIDER_|MODEL_)/i.test(key)) delete env[key];
  }
  // Opt-ins must come from this turn, never the parent environment.
  for (const key of Object.keys(env)) if (/^COGNIX_PROVIDER_CLAUDE_(NATIVE_TOOLS|PREDICTIONS|STEERING)$/i.test(key)) delete env[key];
  const guidance=createClaudeGuidance(paths,request,emit);
  const writes=require('./workspace-tool-events.cjs').track(cwd,emit,paths.noteWorkspaceRisk);
  if (guidance.initialId) env.COGNIX_PROVIDER_CLAUDE_STEERING='1';
  const predict=paths.claudePrediction===true && typeof paths.onPredictionReady==='function' &&
    !paths.ephemeral && !blocks.length && !request.images?.length && !request.browserTool &&
    !request.browserToolRegistered && !paths.privacy?.contains(request.prompt);
  if (predict) env.COGNIX_PROVIDER_CLAUDE_PREDICTIONS='1';
  if (provider?.claude?.nativeTools === true) env.COGNIX_PROVIDER_CLAUDE_NATIVE_TOOLS='1';
  env.COGNIX_MODEL_MODE=request.approvalMode || 'ask';
  // Keep [1m] on the Claude CLI argument only. Catalog IDs and other agents
  // must continue to use the provider's literal model name.
  if (request.model) env.COGNIX_MODEL_NAME=request.model+(provider?.claude?.longContext ? '[1m]' : '');
  if (request.sessionId) env.COGNIX_MODEL_SESSION=request.sessionId;
  const fork=request.forkFrom && paths.nativeFork;
  const uuid=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  if (request.forkFrom) {
    if (request.sessionId || !uuid.test(fork?.threadId) || !uuid.test(fork?.lastTurnId))
      throw new Error('Claude Code 原生分支缺少会话或消息标识。');
    env.COGNIX_MODEL_SESSION=fork.threadId;
    env.COGNIX_MODEL_FORK_AT=fork.lastTurnId;
  }
  const projectTools=claudeProjectTools(paths,request);
  const child=spawn(paths.executable,[projectTools?'claude-thread-stream':'claude-stream'],{cwd,env,windowsHide:true,
    detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});
  const pending=new Map();
  const liveModes=['ask','auto-edit'];
  const switchable=paths.interactiveApprovals && !paths.ephemeral && !request.compact &&
    liveModes.includes(request.approvalMode || 'ask') &&
    liveModes.every(mode=>paths.availableApprovalModes?.includes(mode));
  let change;
  function settleChange(error) {
    if (!change) return;
    const state=change;
    change=undefined;
    clearTimeout(state.timer);
    if (error) state.reject(new Error(error));
    else {
      emit({type:'capabilities',activeMode:state.mode});
      state.resolve();
    }
  }
  function changeMode(mode) {
    if (!switchable || !liveModes.includes(mode) || change || !sessionId || terminal ||
        prediction || childClosed || !child.stdin.writable) throw new Error('Claude Code 当前无法更改批准方式。');
    return new Promise((resolve,reject)=>{
      const id=randomUUID();
      change={id,mode,resolve,reject,timer:setTimeout(()=>{
        settleChange('Claude Code 未确认批准方式，已停止本轮以免权限状态不明。');
        fail('Claude Code 切换批准方式超时，已停止本轮。');
      },8000)};
      send({type:'control_request',request_id:id,request:{subtype:'set_permission_mode',
        mode:mode==='ask'?'manual':'acceptEdits'}});
    });
  }
  // Claude echoes each completed block in an assistant frame. Keep its
  // streamed prefix until that echo, which can arrive before block_stop.
  const prefixes=new Map();
  let messageId,nativeTurnId,compacted=false;
  function emitText(text) {
    if (typeof text!=='string' || !text) return;
    gotText=true;
    emit({type:'delta',text});
  }
  function onStream(event) {
    if (event?.type==='message_start') {
      messageId=event.message?.id;
      prefixes.clear();
      return;
    }
    const index=event?.index;
    if (!Number.isSafeInteger(index) || index<0) return;
    const text=event.type==='content_block_delta' && event.delta?.type==='text_delta' ? event.delta.text :
      event.type==='content_block_start' && event.content_block?.type==='text' ? event.content_block.text : '';
    if (typeof text!=='string' || !text) return;
    prefixes.set(index,(prefixes.get(index) || '')+text);
    emitText(text);
  }
  function onAssistant(message) {
    for (const part of message?.content || []) {
      if (part.type==='tool_use') emit({type:'status',text:String(part.name || 'Claude Code').slice(0,200)});
      if (part.type!=='text' || typeof part.text!=='string') continue;
      // Full frames have no block index. Match in stream order, consuming
      // each prefix once so identical consecutive blocks remain distinct.
      let text=part.text;
      if (!messageId || !message.id || message.id===messageId) {
        const first=prefixes.entries().next().value;
        if (first && text.startsWith(first[1])) {
          prefixes.delete(first[0]);
          text=text.slice(first[1].length);
        }
      }
      emitText(text);
    }
  }
  let prediction,sensitive=false,childClosed=false;
  let sessionId,terminal,gotText=false,diagnostic='',shutdownTimer;
  const timer=setTimeout(()=>finish({type:'error',message:'Claude Code 建立会话超时，请检查登录与连接。'}),90000);
  function send(frame) {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(frame)+'\n');
  }
  function expire() {
    guidance.close();
    settleChange('本轮已结束。');
    for (const requestId of pending.keys()) emit({type:'requestResolved',requestId,outcome:'expired'});
    pending.clear();
  }
  function finish(event) {
    if (terminal) return;
    terminal=event;
    expire();
    clearTimeout(timer);
    if (!child.stdin.writableEnded) child.stdin.end();
    shutdownTimer=setTimeout(()=>killTree(child).catch(()=>{}),2000);
  }
  function fail(message) {
    if (prediction) return prediction.cancel();
    finish({type:'error',message:String(message || 'Claude Code 未返回有效结果。').slice(0,2000)});
  }
  function respond(id,response) {
    send({type:'control_response',response:{subtype:'success',request_id:id,response}});
  }
  function onControl(frame) {
    const id=frame.request_id, op=frame.request;
    if (typeof id!=='string' || !id || id.length>512 || !op) return fail('Claude Code 请求格式无效。');
    if (projectTools && op.subtype==='mcp_message' && op.server_name==='cognix') {
      const active=()=>sessionId && (!frame.session_id || frame.session_id===sessionId) &&
        !terminal && !prediction && !childClosed && child.stdin.writable;
      void projectTools.handle(frame,active,respond).catch(()=>fail('Claude Code 项目对话工具调用失败。'));
      return;
    }
    if (op.subtype!=='can_use_tool') {
      send({type:'control_response',response:{subtype:'error',request_id:id,error:'Unsupported request'}});
      return;
    }
    const projectOp=op.mcp_server?.source==='sdk' && op.mcp_server.name==='cognix';
    const permission=projectOp ? projectTools?.permission(op) : undefined;
    if (projectOp && !permission || !sessionId || !paths.interactiveApprovals || !op.input || typeof op.input!=='object' ||
        pending.size>=24 || [...pending.values()].some(item=>item.id===id)) {
      respond(id,{behavior:'deny',message:'Interactive approval unavailable for this request.'});
      emit({type:'status',text:'当前操作无法通过此通道交互，已拒绝 Claude Code 请求。'});
      return;
    }
    const requestId=randomUUID();
    if (op.tool_name==='AskUserQuestion') {
      if (Array.isArray(op.input.questions) && op.input.questions.some(q=>q?.isSecret)) sensitive=true;
      const question=!paths.ephemeral && choiceQuestions(op.input.questions,paths.privacy);
      if (!question) {
        respond(id,{behavior:'deny',message:'Question unavailable. Ask in plain text instead.'});
        emit({type:'status',text:'无法完整显示 Claude Code 的问题，请改用文字提问。'});
        return;
      }
      pending.set(requestId,{id,input:op.input,question});
      emit({type:'request',requestId,kind:'question',title:'Claude Code 需要你补充信息',
        questions:question.preview,decisions:['answer','cancel']});
      return;
    }
    const command=typeof op.input.command==='string' ? op.input.command : '';
    const detail=command || JSON.stringify(op.input,null,2);
    // Never authorize a partial command or hide the tail of a file change.
    if (detail.length>4000) {
      respond(id,{behavior:'deny',message:'Cannot present this request in full.'});
      emit({type:'status',text:'无法完整显示或核对 Claude Code 的操作，已拒绝该请求。'});
      return;
    }
    const rule=projectOp ? undefined : claudeRule(op,paths);
    if (['Write','Edit','MultiEdit','NotebookEdit'].includes(op.tool_name))
      paths.noteFileStart?.(op.input.file_path ?? op.input.notebook_path);
    pending.set(requestId,{id,input:op.input,rule,permission});
    emit({type:'request',requestId,kind:'approval',title:'Claude Code · '+String(op.tool_name || 'Tool').slice(0,120),
      detail,...(rule && {rule:rule.preview}),decisions:rule?['allow','allowRule','deny','cancel']:['allow','deny','cancel'],...(command && {approval:{operation:'terminal',
        fields:[{kind:'command',text:command},...(typeof op.input.description==='string'?
          [{kind:'reason',text:op.input.description.slice(0,800)}]:[])]}})});
  }
  function handle(frame) {
    if (prediction) {
      if (frame.type==='prompt_suggestion' && !frame.parent_tool_use_id && frame.session_id===sessionId)
        prediction.resolve(frame.suggestion);
      return;
    }
    guidance.observe(frame);
    if (!terminal && !request.compact) writes.claude(frame,sessionId);
    if (frame.type==='control_response' && change && frame.response?.request_id===change.id) {
      const reply=frame.response, mode=reply.response?.mode;
      if (reply.subtype==='error') return settleChange('Claude Code 拒绝切换批准方式。');
      if (reply.subtype!=='success' || !(change.mode==='ask'?['manual','default'].includes(mode):mode==='acceptEdits')) {
        settleChange('Claude Code 返回的批准方式与选择不符。');
        return fail('Claude Code 返回的批准方式与选择不符，已停止本轮。');
      }
      return settleChange();
    }
    if (frame.type==='system' && frame.subtype==='init') {
      if (sessionId || typeof frame.session_id!=='string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(frame.session_id) ||
          request.sessionId && request.sessionId!==frame.session_id ||
          fork && (fork.threadId===frame.session_id || !uuid.test(frame.session_id))) return fail('Claude Code 未能恢复所选会话。');
      const expected={'auto-edit':'acceptEdits',plan:'plan',ask:'default','claude-full-access':'bypassPermissions'}[request.approvalMode] || 'default';
      if (frame.permissionMode!==expected && !(expected==='default' && frame.permissionMode==='manual'))
        return fail('Claude Code 未确认所选的批准方式。');
      if (paths.modelResume && frame.model!==env.COGNIX_MODEL_NAME && frame.model!==request.model)
        return fail('Claude Code 未确认本次切换的模型。');
      clearTimeout(timer);
      sessionId=frame.session_id;
      emit({type:'session',sessionId});
      guidance.init(frame,child.stdin);
      if (switchable) emit({type:'capabilities',liveModes,activeMode:request.approvalMode || 'ask'});
    } else if (frame.type==='system' && frame.subtype==='compact_boundary' && sessionId &&
               frame.session_id===sessionId && !frame.parent_tool_use_id) {
      compacted=true;
      emit({type:'step',id:'claude-compact',title:'压缩上下文',status:'done'});
    } else if (frame.type==='control_request') {
      onControl(frame);
    } else if (frame.type==='control_cancel_request') {
      projectTools?.cancel(frame.request_id);
      for (const [requestId,item] of pending) if (item.id===frame.request_id) {
        item.permission?.('cancel');
        pending.delete(requestId);
        emit({type:'requestResolved',requestId,outcome:'expired'});
      }
    } else if (frame.type==='stream_event' || frame.type==='assistant') {
      if (!sessionId || frame.parent_tool_use_id || frame.error || frame.session_id && frame.session_id!==sessionId) return;
      if (frame.type==='stream_event') onStream(frame.event);
      else {
        if (!frame.isReplay && frame.session_id===sessionId) projectTools?.observe(frame.message);
        nativeTurnId=uuid.test(frame.uuid) ? frame.uuid : undefined;
        onAssistant(frame.message);
      }
    } else if (frame.type==='result') {
      if (frame.is_error || frame.subtype!=='success') return fail(frame.result || frame.errors?.[0] || frame.subtype);
      if (!sessionId || frame.session_id!==sessionId) return fail('Claude Code 的会话标识不一致。');
      if (request.compact && !compacted) return fail('Claude Code 未确认压缩完成。');
      if (!gotText) emitText(request.compact ? '已压缩 Claude Code 上下文。' : frame.result);
      if (!gotText) return fail('Claude Code 已结束，未返回助手文本。');
      // Messages reports uncached input separately from cache creation/read.
      const {input_tokens:uncached,output_tokens:output,cache_read_input_tokens:cacheRead,
        cache_creation_input_tokens:cacheWrite}=frame.usage || {};
      const input=uncached+(cacheRead ?? 0)+(cacheWrite ?? 0);
      const usage=[uncached,output,cacheRead ?? 0,cacheWrite ?? 0,input+output].every(n=>Number.isSafeInteger(n) && n>=0) ?
        {turn:{input,output,total:input+output,...(cacheRead!=null && {cacheRead}),...(cacheWrite!=null && {cacheWrite})}}:undefined;
      const done={type:'done',...(nativeTurnId && !request.compact && {nativeTurnId}),...(usage && {usage})};
      if (!predict || sensitive) return finish(done);
      // Closing the input lets Claude drain its optional post-result event and
      // exit immediately when it skipped a suggestion (e.g. a cold cache).
      expire();
      prediction=createPredictionOffer({privacy:paths.privacy,close:()=>finish(done)});
      child.stdin.end();
      emit(done);
      paths.onPredictionReady(prediction);
    }
  }
  readProtocolLines(child.stdout,32*1024*1024,line=>handle(JSON.parse(line)),
    ()=>fail('无法解析 Claude Code 的响应。'),()=>Boolean(terminal));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-1500);});
  child.stdin.on('error',err=>{if (err.code!=='EPIPE') fail(err.message);});
  child.once('error',err=>fail(err.message));
  const closed=new Promise(resolve=>child.once('close',()=>{
    childClosed=true;
    clearTimeout(timer);
    clearTimeout(shutdownTimer);
    expire();
    // Keep a buffered suggestion available until the renderer claims it or
    // the offer expires, even if the process already exited.
    if (prediction) {
      prediction.disconnected();
      return resolve(prediction.settled);
    }
    emit(terminal || {type:'error',message:diagnostic.trim() || 'Claude Code 未返回结果，请检查连接或独立登录状态。'});
    resolve();
  }));
  child.once('spawn',()=>{
    if (terminal) return;
    const content=[...blocks.map(file=>({type:'image',source:{type:'base64',media_type:file.mime,data:file.data}})),
      {type:'text',text:request.prompt}];
    send({type:'user',uuid:guidance.initialId,message:{role:'user',content}});
  });
  return {closed,control(action) {
    if (action.type==='steer') return guidance.control(action);
    if (action.type==='setApprovalMode') return changeMode(action.mode);
    const item=pending.get(action.requestId);
    if (terminal || action.type!=='respond' || !item ||
        !(item.question ? ['answer','cancel'] : item.rule ? ['allow','allowRule','deny','cancel'] : ['allow','deny','cancel']).includes(action.decision))
      throw new Error('此审批已结束或不支持所选操作。');
    const result=item.question?.respond(action);
    item.permission?.(action.decision);
    pending.delete(action.requestId);
    const updatedInput=result?.action==='accept' ? {questions:item.input.questions,answers:result.content.answers} : item.input;
    respond(item.id,action.decision==='allowRule'?{behavior:'allow',updatedInput,updatedPermissions:[item.rule.update]}:
      action.decision==='allow'||action.decision==='answer'?{behavior:'allow',updatedInput}:
      {behavior:'deny',message:'User denied this action.',interrupt:action.decision==='cancel'});
    emit({type:'requestResolved',requestId:action.requestId,outcome:action.decision});
    if (action.decision==='cancel') finish({type:'cancelled'});
  },async stop() {
    if (!terminal) {
      if (prediction) prediction.cancel();
      else finish({type:'cancelled'});
      if (!childClosed) await killTree(child);
    }
    await closed;
  }};
}
module.exports={launchClaudeTurn};
