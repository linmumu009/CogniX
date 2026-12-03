'use strict';

const {spawn} = require('node:child_process');
const readline = require('node:readline');
const {version} = require('../package.json');

const providerName = 'openai_chatgpt_plan';
const apiBase = 'https://api.openai.com/v1';
const validSession = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(value);

function checkAccountRoute(request, provider) {
  if (request.harness !== 'codex' || provider.protocol !== 'openai-responses' ||
      provider.baseUrl !== apiBase || !provider.apiKey || !request.model) {
    throw new Error('ChatGPT 账号连接只支持 Codex 的官方 Responses 服务。');
  }
}

// A new app-server is initialized on every turn. This binds both initial and
// resumed threads to the selected profile's freshly resolved access token.
function launchChatGPTTurn(paths, request, cwd, emit, imagePaths, killTree) {
  const env = {...paths.env, ACCESS_TOKEN:paths.env.COGNIX_MODEL_API_KEY};
  delete env.COGNIX_MODEL_API_KEY;
  delete env.COGNIX_PROVIDER_BASE_URL;
  const child = spawn(paths.executable, ['chatgpt-app-server'], {
    cwd, env, windowsHide:true, detached:process.platform !== 'win32', shell:false,
    stdio:['pipe','pipe','pipe'],
  });
  let threadId;
  let turnId;
  let turnRequested = false;
  let textReceived = false;
  let terminal;
  let acknowledgementTimer;
  let killTimer;
  let diagnostic = '';
  const streamed = new Set();
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const lines = readline.createInterface({input:child.stdout, crlfDelay:Infinity});

  function finish(event) {
    if (terminal) return;
    terminal = event;
    clearTimeout(acknowledgementTimer);
    child.stdin.end();
    killTimer = setTimeout(() => killTree(child).catch(() => {}), 1500);
  }
  function fail(message) {
    finish({type:'error', message:String(message || 'Codex app-server 返回错误。').slice(0,4096)});
  }
  function call(id, method, params) {
    clearTimeout(acknowledgementTimer);
    acknowledgementTimer = setTimeout(() => fail('等待 Codex 确认 ' + method + ' 超时。'), 60000);
    send({id,method,params});
  }
  function answerRequest(message) {
    const {id,method} = message;
    // This UI has no tool-approval dialog. A requested elevation cannot be
    // granted implicitly by the desktop adapter.
    let result;
    if (['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(method)) {
      result = {decision:'decline'};
    } else if (['applyPatchApproval','execCommandApproval'].includes(method)) {
      result = {decision:'denied'};
    } else if (method === 'item/permissions/requestApproval') {
      result = {permissions:{}, scope:'turn'};
    } else if (method === 'mcpServer/elicitation/request') {
      result = {action:'decline'};
    } else if (method === 'item/tool/requestUserInput') {
      result = {answers:{}};
    }
    if (result) {
      send({id,result});
      emit({type:'status',text:'Codex 请求人工确认，当前操作已跳过。'});
    } else {
      send({id,error:{code:-32601,message:'This client does not support this request.'}});
    }
  }
  function handle(message) {
    if (message.method && message.id != null) return answerRequest(message);
    if (message.id != null) {
      if (message.error) return fail(message.error.message);
      if (message.id === 1) {
        send({method:'initialized'});
        const params = {cwd, model:request.model, modelProvider:providerName};
        if (request.sessionId) params.threadId = request.sessionId;
        call(2, request.sessionId ? 'thread/resume' : 'thread/start', params);
      } else if (message.id === 2) {
        threadId = message.result?.thread?.id;
        if (!validSession(threadId) || (request.sessionId && threadId !== request.sessionId)) {
          return fail('Codex 返回了无效的对话标识。');
        }
        emit({type:'session',sessionId:threadId});
        const input = [{type:'text',text:request.prompt}, ...imagePaths.map(path => ({type:'localImage',path}))];
        turnRequested = true;
        call(3,'turn/start',{threadId,input});
      } else if (message.id === 3) {
        clearTimeout(acknowledgementTimer);
        turnId = message.result?.turn?.id;
        if (!validSession(turnId)) fail('Codex 返回了无效的轮次标识。');
      }
      return;
    }
    const {method,params} = message;
    if (!turnRequested || params?.threadId !== threadId) return;
    const current = params.turnId || params.turn?.id;
    if (turnId && current && current !== turnId) return;
    const item = params.item;
    if (method === 'turn/started') {
      turnId = params.turn?.id;
    } else if (method === 'item/agentMessage/delta' && typeof params.delta === 'string' && params.delta) {
      streamed.add(params.itemId);
      textReceived = true;
      emit({type:'delta',text:params.delta});
    } else if (method === 'item/completed' && item?.type === 'agentMessage' && !streamed.has(item.id) && item.text) {
      textReceived = true;
      emit({type:'delta',text:item.text});
    } else if (method === 'item/started' && ['commandExecution','fileChange','mcpToolCall'].includes(item?.type)) {
      emit({type:'status',text:item.tool || item.type});
    } else if (method === 'item/completed' && item?.type === 'fileChange' && item.status === 'completed') {
      for (const change of (item.changes || []).slice(0,256)) {
        if (['add','update'].includes(change.kind?.type) && typeof change.path === 'string') {
          emit({type:'fileChange',path:change.path});
        }
      }
    } else if (method === 'error') {
      if (params.willRetry) emit({type:'status',text:params.error?.message || 'Codex 正在重试。'});
      else fail(params.error?.message);
    } else if (method === 'turn/completed') {
      if (params.turn?.status === 'interrupted') finish({type:'cancelled'});
      else if (params.turn?.status !== 'completed') fail(params.turn?.error?.message);
      else finish(textReceived ? {type:'done'} :
        {type:'error',reason:'emptyReply',message:'Codex 已结束，未返回助手文本。'});
    }
  }
  lines.on('line', line => {
    if (!line || terminal) return;
    try { handle(JSON.parse(line)); } catch { fail('无法解析 Codex app-server 事件。'); }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', value => { diagnostic = (diagnostic + value).slice(-4096); });
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') fail(error.message); });
  child.on('error', error => fail(error.message));
  const closed = new Promise(resolve => child.once('close', () => {
    clearTimeout(acknowledgementTimer);
    clearTimeout(killTimer);
    emit(terminal || {type:'error',message:diagnostic.trim() || 'Codex app-server 提前退出。'});
    resolve();
  }));
  child.once('spawn', () => {
    if (!terminal) call(1,'initialize',{clientInfo:{name:'CogniX',title:'CogniX',version}});
  });
  return {
    closed,
    async stop() {
      if (!terminal) {
        if (threadId && turnId) send({id:4,method:'turn/interrupt',params:{threadId,turnId}});
        finish({type:'cancelled'});
      }
      await closed;
    },
  };
}

module.exports = {checkAccountRoute, launchChatGPTTurn};
