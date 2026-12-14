'use strict';

const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {readProtocolLines} = require('./protocol-lines.cjs');

// Keep native option values in the main process. A question never grants
// permission, even when the labels look like approval buttons.
function zcodeQuestions(params,privacy) {
  const questions = params.questions;
  const nonempty = (value,limit) => typeof value === 'string' && value.trim() && value.length <= limit;
  if (params.toolName !== 'AskUserQuestion' || !Array.isArray(questions) || !questions.length ||
      questions.length > 12 || new Set(questions.map(q => q?.question)).size !== questions.length) return;
  const preview = [];
  for (const q of questions) {
    if (!nonempty(q?.question,2000) || !nonempty(q.header,256) ||
        !Array.isArray(q.options) || !q.options.length || q.options.length > 30 ||
        q.options.some(o => !nonempty(o?.label,400) || !nonempty(o.value,1000) ||
          o.description != null && (typeof o.description !== 'string' || o.description.length > 800)) ||
        new Set(q.options.map(o => o.label)).size !== q.options.length) return;
    preview.push({id:'answer_'+preview.length,question:q.question,header:q.header,multiSelect:q.multiSelect === true,
      isOther:true,options:q.options.map(({label,description}) => ({label,description:description || ''}))});
  }
  const serialized = JSON.stringify(preview);
  if (serialized.length > 24000 || privacy?.contains(serialized)) return;
  return {preview,respond({decision,answers}) {
    if (decision === 'cancel') return {action:'cancel'};
    if (decision !== 'answer' || !answers || Object.keys(answers).length !== preview.length)
      throw new Error('请填写本轮所有问题。');
    const content = {answers:Object.create(null)};
    for (const [index,q] of preview.entries()) {
      const answer = answers[q.id];
      const values = q.multiSelect ? answer : [answer];
      if (!Array.isArray(values) || !values.length || values.length > q.options.length+1 ||
          values.some(value => !nonempty(value,4000)) || new Set(values).size !== values.length)
        throw new Error('请填写有效的回答。');
      const native = values.map(value => questions[index].options.find(o => o.label === value)?.value ?? value);
      content[q.id] = q.multiSelect ? native : native[0];
      content.answers[q.question] = native.join(', ');
    }
    if (preview.length === 1) content.answer = content.answer_0;
    return {action:'accept',content};
  }};
}

// ZCode 0.18 uses its session protocol over stdio. Each bridge owns just one
// CogniX turn. Subscribe before sending and never replay the native transcript.
function launchZCodeTurn({paths,request,cwd,emit,validId},killTree) {
  let model;
  if (request.model) {
    const [id,reasoningLevel] = request.model.split('$');
    const separator = id.indexOf('/');
    if (separator < 1 || separator === id.length - 1)
      throw new Error('ZCode 模型填写为供应商 ID/模型 ID，留空可沿用 CLI 设置。');
    model = {providerId:id.slice(0,separator),modelId:id.slice(separator+1),
      ...(reasoningLevel && {options:{reasoningLevel}})};
  }
  const mode = {ask:'build',plan:'plan','auto-edit':'edit'}[request.approvalMode];
  const child = spawn(paths.executable,['zcode-app-server'],{
    cwd,env:paths.env,windowsHide:true,shell:false,detached:process.platform !== 'win32',stdio:['pipe','pipe','pipe'],
  });
  const inputId = randomUUID();
  let sessionId = request.sessionId, turnId, receiving = false, text = '', nextId = 0;
  let diagnostic = '', outcome, startupTimer, closeTimer, expectedExit = false;
  const calls = new Map();
  const approvals = new Map();
  const tools = new Map();
  const send = message => {
    if (child.stdin.writable && !child.stdin.destroyed) child.stdin.write(JSON.stringify(message)+'\n');
  };
  function call(method,params,accept) {
    const id = ++nextId;
    calls.set(id,accept);
    send({id,method,params});
  }
  function finish(event) {
    if (outcome) return;
    outcome = event;
    clearTimeout(startupTimer);
    for (const requestId of approvals.keys()) emit({type:'requestResolved',requestId,outcome:'expired'});
    approvals.clear();
    child.stdin.end();
    closeTimer = setTimeout(() => {expectedExit = true; void killTree(child).catch(() => {});},2500);
  }
  const fail = message => finish({type:'error',message:String(message || 'ZCode 运行失败。').slice(0,2000)});
  function subscribe() {
    call('session/subscribe',{sessionId,deliveryKind:'desktop-continuous'},result => {
      if (result?.sessionId !== sessionId) return fail('ZCode 订阅了其他会话，消息尚未发送。');
      emit({type:'session',sessionId});
      receiving = true;
      call('session/send',{sessionId,inputId,content:request.prompt},result => {
        clearTimeout(startupTimer);
        if (result?.accepted !== true || result.sessionId !== sessionId) fail('ZCode 未接受本次消息。');
      });
    });
  }
  function selectModel() {
    if (model) call('session/setModel',{sessionId,model,persistAsWorkspaceLastUsed:false},subscribe);
    else subscribe();
  }
  function opened(result) {
    const id = result?.session?.sessionId || result?.session?.id || result?.sessionId;
    if (!validId(id) || sessionId && id !== sessionId) return fail('ZCode 返回的会话标识与请求不符。');
    sessionId = id;
    if (request.sessionId && mode) call('session/setMode',{sessionId,mode},selectModel);
    else selectModel();
  }
  function serverRequest(message) {
    const p = message.params;
    if (message.method === 'session/requestRuntimePreferences') {
      send({id:message.id,result:{nativeSearchEnhancementsEnabled:false,agentAlwaysBackgroundEnabled:false,
        askUserQuestionAutoResolutionEnabled:false}});
      return;
    }
    const active = receiving && p?.sessionId === sessionId && (!p.turnId || p.turnId === turnId);
    if (message.method === 'interaction/requestUserInput') {
      const question = active && paths.interactiveApprovals && !paths.ephemeral && approvals.size < 24 &&
        zcodeQuestions(p,paths.privacy);
      if (!question) {
        send({id:message.id,result:{action:'cancel'}});
        emit({type:'status',text:'当前会话无法显示这组 ZCode 问题，已跳过。'});
        return;
      }
      const requestId = randomUUID();
      approvals.set(requestId,{id:message.id,question});
      emit({type:'request',requestId,kind:'question',title:'ZCode 需要你补充信息',
        questions:question.preview,decisions:['answer','cancel']});
      return;
    }
    if (message.method === 'interaction/requestPermission' && active) {
      const requestId = randomUUID();
      const once = Array.isArray(p.options) && p.options.find(item => item?.kind === 'allow_once' &&
        item.response?.decision === 'allow' && !item.response.permissionUpdates);
      const deny = Array.isArray(p.options) && p.options.find(item => item?.kind === 'deny' && item.response?.decision === 'deny');
      const allowed = Boolean(once);
      approvals.set(requestId,{id:message.id,allowed,denyReason:typeof deny?.response.reason === 'string' ? deny.response.reason : undefined});
      const detail = typeof p.input?.command === 'string' ? p.input.command.slice(0,4000) :
        typeof p.reason === 'string' ? p.reason.slice(0,4000) : undefined;
      emit({type:'request',requestId,kind:'approval',title:('ZCode · '+(p.toolName || '操作批准')).slice(0,500),
        detail,decisions:allowed ? ['allow','deny','cancel'] : ['deny','cancel']});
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
    }
    if (data.inputId ? data.inputId !== inputId : !turnId || event.turnId !== turnId) return;
    if (event.type === 'part.delta' && data.field === 'text' && typeof data.delta === 'string') {
      text += data.delta;
      emit({type:'delta',text:data.delta});
    } else if (event.type === 'tool.updated' && validId(data.toolCallId)) {
      const title = typeof data.toolName === 'string' ? data.toolName.slice(0,200) : tools.get(data.toolCallId) || 'ZCode 工具';
      tools.set(data.toolCallId,title);
      const status = !data.result ? 'running' : data.result.isError ? 'error' : 'done';
      emit({type:'step',id:data.toolCallId,kind:'tool',title,status});
    } else if (event.type === 'turn.failed') {
      fail(data.error?.code === 'CONFIGURATION_ERROR' && !request.model ?
        'ZCode 尚未配置模型。请在智能体管理打开独立 CLI 登录，并在 CLI 中选择模型。' : data.error?.message);
    } else if (event.type === 'turn.completed') {
      if (data.resultType === 'cancelled') return finish({type:'cancelled'});
      if (data.resultType !== 'success') return fail('ZCode 已停止：'+(data.resultType || '未知原因'));
      if (typeof data.response === 'string' && data.response.startsWith(text)) {
        const remaining = data.response.slice(text.length);
        if (remaining) emit({type:'delta',text:remaining});
        text = data.response;
      }
      if (text.trim()) finish({type:'done'});
      else fail('ZCode 已结束，未返回助手文本。');
    }
  }
  readProtocolLines(child.stdout,72*1024*1024,line => {
    const message = JSON.parse(line);
    if (typeof message?.method === 'string') {
      if (message.id != null) serverRequest(message);
      else notification(message);
    } else if (calls.has(message?.id)) {
      const accept = calls.get(message.id);
      calls.delete(message.id);
      if (message.error) {
        const messageText = message.error.message;
        fail(typeof messageText === 'string' && messageText.startsWith('Reasoning level is required for ') ?
          'ZCode 要求为该模型指定思考等级。请在模型 ID 后加 $等级（如 $medium），以 CLI 支持的选项为准。' : messageText);
      }
      else accept?.(message.result);
    }
  },error => fail(error instanceof SyntaxError ? '无法读取 ZCode 协议事件。' : error.message),() => Boolean(outcome));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {diagnostic = (diagnostic+chunk).slice(-2048);});
  child.stdin.on('error', error => {if (error.code !== 'EPIPE') fail(error.message);});
  child.once('error',error => fail(error.message));
  child.once('spawn',() => {
    if (outcome) return;
    startupTimer = setTimeout(() => fail('ZCode 建立会话超时，请检查 CLI 登录和工作目录。'),90000);
    const workspace = {workspacePath:cwd,workspaceKey:cwd};
    if (sessionId) call('session/resume',{sessionId,workspace},opened);
    else call('session/create',{workspace,mode,titleGenerationEnabled:false},opened);
  });
  const closed = new Promise(resolve => child.once('close',code => {
    clearTimeout(startupTimer);
    clearTimeout(closeTimer);
    if (!outcome || (outcome.type === 'done' && code !== 0 && !expectedExit))
      outcome = {type:'error',message:diagnostic.trim() || 'ZCode 协议进程异常退出。'};
    emit(outcome);
    resolve();
  }));
  return {closed,control(action) {
    const approval = approvals.get(action.requestId);
    if (outcome || action.type !== 'respond' || !approval || !child.stdin.writable ||
        !approval.question && !(action.decision === 'allow' && approval.allowed || ['deny','cancel'].includes(action.decision)))
      throw new Error('此审批已结束或不支持所选操作。');
    const result = approval.question ? approval.question.respond(action) :
      action.decision === 'allow' ? {decision:'allow'} : {decision:'deny',reason:approval.denyReason};
    approvals.delete(action.requestId);
    send({id:approval.id,result});
    emit({type:'requestResolved',requestId:action.requestId,outcome:action.decision});
  },async stop() {
    if (!outcome) {
      if (receiving) call('session/stop',{sessionId});
      finish({type:'cancelled'});
    }
    await closed;
  }};
}

module.exports = {launchZCodeTurn,zcodeQuestions};
