'use strict';

const {spawn} = require('node:child_process');
const {createDecoder} = require('../native/events.cjs');
const {readProtocolLines} = require('./protocol-lines.cjs');

const imageMimeTypes = new Set(['image/png','image/gif','image/jpeg','image/webp']);
const validSession = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(id);
// A Step entry_appended or user message can echo all five 8 MiB images.
const maxRecordBytes = 72 * 1024 * 1024;

function launchStepImageTurn(paths, request, cwd, emit, blocks, killTree) {
  if (!blocks.length || blocks.length > 5 || blocks.some(b => !imageMimeTypes.has(b?.mime) || typeof b.data !== 'string')) {
    throw new Error('Step Code RPC 每轮支持一至五张 PNG、JPEG、GIF 或 WebP 图片。');
  }
  const args = ['stepcode-rpc'];
  if (paths.providerProtocol) args.push('--provider-protocol',paths.providerProtocol);
  if (request.model) args.push('--model',request.model);
  if (request.reasoningEffort) args.push('--reasoning-effort',request.reasoningEffort);
  if (request.sessionId) args.push('--session',request.sessionId);
  const child = spawn(paths.executable,args,{cwd,env:paths.env,windowsHide:true,
    detached:process.platform !== 'win32',shell:false,stdio:['pipe','pipe','pipe']});
  const decode = createDecoder('stepcode');
  let terminal, deadline, killTimer, diagnostic = '';
  let initialized = false, promptSent = false, accepted = false, settled = false, started = false;

  function send(value) {
    if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(JSON.stringify(value)+'\n');
  }
  function finish(event) {
    if (terminal) return;
    terminal = event;
    clearTimeout(deadline);
    child.stdin.end();
    killTimer = setTimeout(() => killTree(child).catch(()=>{}),1500);
  }
  function fail(reason) {
    finish({type:'error',message:String(reason || 'Step Code RPC 运行失败。').slice(0,4096)});
  }
  function awaitResponse(command) {
    clearTimeout(deadline);
    deadline = setTimeout(() => fail('等待 Step Code 确认 '+command+' 超时。'),60000);
  }
  function submit(state) {
    if (!validSession(state?.sessionId) || request.sessionId && request.sessionId !== state.sessionId) {
      return fail('Step Code 未能打开所选原生会话。');
    }
    if (!state.model || !Array.isArray(state.model.input) || !state.model.input.includes('image')) {
      return fail('Step Code 当前选择的模型未声明图像输入。请更换支持图片的模型或移除原图。');
    }
    if (request.model) {
      const ids = paths.providerProtocol ? [state.model.id] : [state.model.id,state.model.provider+'/'+state.model.id];
      const matches = ids.some(id=>request.model === id || (!paths.providerProtocol && state.thinkingLevel &&
        request.model === id+':'+state.thinkingLevel));
      if (!matches || (paths.providerProtocol && state.model.provider !== 'cognix')) {
        return fail('Step Code 当前模型与指定的模型或供应商连接不一致，请使用完整模型标识重新选择。');
      }
    }
    emit({type:'session',sessionId:state.sessionId});
    const images = blocks.map(({mime,data})=>({type:'image',mimeType:mime,data}));
    promptSent = true;
    awaitResponse('prompt');
    send({id:'prompt',type:'prompt',message:request.prompt,images});
  }
  function complete() {
    if (!settled || !accepted || terminal) return;
    const [result] = decode({type:'done'});
    if (result.type === 'error') fail(result.text);
    else if (result.emptyText) finish({type:'error',reason:'emptyReply',message:'Step Code 已结束，但未返回助手文本。'});
    else finish({type:'done'});
  }
  function receive(line) {
    const event = JSON.parse(line);
    if (event?.type === 'response') {
      if (!['state','prompt','idle-check'].includes(event.id)) return;
      if (!event.success) return fail(event.error);
      if (event.id === 'state' && !initialized) {
        clearTimeout(deadline);
        initialized = true;
        submit(event.data);
      } else if (event.id === 'prompt') {
        clearTimeout(deadline);
        accepted = true;
        if (!started && !settled && request.prompt.trimStart().startsWith('/')) {
          send({id:'idle-check',type:'get_state'});
        }
        complete();
      } else if (event.id === 'idle-check' && !started && !event.data?.isStreaming && !event.data?.pendingMessageCount) {
        fail('这条 Step Code 命令已处理，但没有发起图片问答。');
      }
      return;
    }
    if (event?.type === 'extension_ui_request') {
      if (['select','confirm','input','editor'].includes(event.method)) {
        // A noninteractive image turn must never grant an extension permission.
        send({type:'extension_ui_response',id:event.id,cancelled:true});
        emit({type:'status',text:'当前窗口已取消 Step Code 扩展的交互请求。'});
      } else if (event.method === 'notify' && typeof event.message === 'string') {
        emit({type:'status',text:event.message.slice(0,256)});
      }
      return;
    }
    if (!promptSent) return;
    if (event.type === 'agent_start') started = true;
    if (event.type === 'auto_retry_start') emit({type:'status',text:'Step Code 正在重试请求。'});
    if (event.type === 'agent_settled') {
      if (event.failure) return fail(event.failure.message || event.failure.reason);
      settled = true;
      return complete();
    }
    if (!['message_start','message_update','message_end','tool_execution_start','tool_execution_end'].includes(event.type)) return;
    if (event.message?.role === 'user') return;
    for (const result of decode({type:'record',line})) {
      if (result.type === 'text') emit({type:'delta',text:result.text});
      else if (result.type === 'activity') emit({type:'status',text:result.text});
      else if (result.type === 'step' || result.type === 'fileChange') emit(result);
    }
  }

  readProtocolLines(child.stdout,maxRecordBytes,receive,
    error=>fail(error instanceof SyntaxError ? 'Step Code RPC 返回了无效的 JSON 事件。' : error.message),()=>Boolean(terminal));
  child.stderr.setEncoding('utf8').on('data',s=>{diagnostic = (diagnostic+s).slice(-4096);});
  child.stdin.on('error',error=>{if (error.code !== 'EPIPE') fail(error.message);});
  child.once('error',error=>fail(error.message));
  const closed = new Promise(resolve => child.once('close',code => {
    clearTimeout(deadline); clearTimeout(killTimer);
    if (!terminal || code && terminal.type === 'done') {
      terminal = {type:'error',message:diagnostic.trim() || 'Step Code RPC 在本轮完成前已退出。'};
    }
    emit(terminal);
    resolve();
  }));
  awaitResponse('get_state');
  send({id:'state',type:'get_state'});
  return {closed,stop() {
    if (!terminal) {
      if (promptSent) send({type:'abort'});
      finish({type:'cancelled'});
    }
    return closed;
  }};
}

module.exports = {launchStepImageTurn};
