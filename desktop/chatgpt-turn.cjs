'use strict';

const {spawn} = require('node:child_process');
const {readProtocolLines,unknownProtocolMessages} = require('./protocol-lines.cjs');
const {version} = require('../package.json');
const {trackSteps} = require('./codex-steps.cjs');
const {createInteractions} = require('./codex-interaction.cjs');
const {researchEvent} = require('../native/events.cjs');
const {cumulativeUsage,codexSnapshot} = require('../native/turn-usage.cjs');
const {pageTool,readBrowserTool} = require('./research-browser-tool.cjs');
const {projectTools,codexProjectTools,codexProjectResult} = require('./cli-project-threads.cjs');
const {codexPermissions} = require('./codex-permissions.cjs');
const {offerPrediction} = require('./codex-prediction.cjs');

const providerName = 'openai_chatgpt_plan';
const apiBase = 'https://api.openai.com/v1';
const validSession = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(value);
const turnNotifications = new Set(['turn/started','turn/completed','turn/diff/updated','turn/plan/updated','thread/status/changed',
  'thread/name/updated','thread/tokenUsage/updated','thread/compacted','item/started','item/completed','item/agentMessage/delta',
  'item/plan/delta','item/commandExecution/outputDelta','item/commandExecution/terminalInteraction','item/fileChange/outputDelta',
  'item/mcpToolCall/progress','item/reasoning/summaryTextDelta','item/reasoning/summaryPartAdded','item/reasoning/textDelta',
  'item/autoApprovalReview/started','item/autoApprovalReview/completed','serverRequest/resolved','model/rerouted','hook/started','hook/completed','error']);

function checkAccountRoute(request, provider) {
  if (request.harness !== 'codex' || provider.protocol !== 'openai-responses' ||
      provider.baseUrl !== apiBase || !provider.apiKey || !request.model) {
    throw new Error('ChatGPT 账号连接只支持 Codex 的官方 Responses 服务。');
  }
}

// Each process owns one turn. Initial and resumed threads use the same
// resolved CLI route, and account turns receive the current token.
function launchChatGPTTurn(paths, request, cwd, emit, imagePaths, killTree) {
  const env = {...paths.env};
  const mode = paths.chatGPTAccount ? 'chatgpt-app-server' : paths.providerProtocol ? 'custom-app-server' : 'codex-app-server';
  if (paths.chatGPTAccount) {
    env.ACCESS_TOKEN = env.COGNIX_MODEL_API_KEY;
    delete env.COGNIX_MODEL_API_KEY;
    delete env.COGNIX_PROVIDER_BASE_URL;
  }
  const child = spawn(paths.executable, [mode], {
    cwd, env, windowsHide:true, detached:process.platform !== 'win32', shell:false,
    stdio:['pipe','pipe','pipe'],
  });
  let threadId;
  let turnId;
  const fork = request.forkFrom && paths.nativeFork;
  let compacted = false;
  let turnRequested = false;
  let textReceived = false;
  let lastMessage;
  let terminal, prediction, sensitive = false;
  let acknowledgementTimer, acknowledgementId;
  let killTimer;
  let diagnostic = '';
  const streamed = new Set();
  let sessionUsage,modelContextWindow;
  const interactive = Boolean(paths.interactiveCodex);
  const permissions = interactive ? codexPermissions(paths,request.approvalMode) : null;
  const browserTool = interactive && !paths.ephemeral ? paths.browserTool : null;
  const threadTools = codexProjectTools(paths,request);
  const projectCalls = new Set();
  const controls = new Map();
  let controlId = 10, announced = false;
  function send(message,confirm) {
    const line = JSON.stringify(message)+'\n';
    if (confirm) return new Promise((resolve,reject) => child.stdin.write(line,error => error ? reject(error) : resolve()));
    child.stdin.write(line);
  }
  const unknown = unknownProtocolMessages(emit,'codex-app-server');
  const interactions = createInteractions({emit,send,privacy:paths.privacy,onUnknown:unknown});
  const updateSteps = trackSteps(emit);

  function closeControls() {
    projectCalls.clear();
    interactions.close();
    for (const entry of controls.values()) entry.reject(Object.assign(new Error('Codex 轮次已结束。'),{deliveryUncertain:true}));
    controls.clear();
  }
  function finish(event) {
    if (terminal) return;
    terminal = event;
    prediction?.disconnected();
    closeControls();
    clearTimeout(acknowledgementTimer);
    child.stdin.end();
    killTimer = setTimeout(() => killTree(child).catch(() => {}), 1500);
  }
  function fail(message,reason) {
    finish({type:'error',message:String(message || 'Codex app-server 返回错误。').slice(0,4096),...(reason && {reason})});
  }
  function assistantText(itemId,text) {
    const separator = textReceived && lastMessage !== itemId ? '\n\n' : '';
    textReceived = true; lastMessage = itemId;
    emit({type:'delta',text:separator+text});
  }
  function call(id, method, params) {
    clearTimeout(acknowledgementTimer);
    acknowledgementId = id;
    acknowledgementTimer = setTimeout(() => fail('等待 Codex 确认 ' + method + ' 超时。'), 60000);
    send({id,method,params});
  }
  function startTurn(id) {
    if (!validSession(id) || (turnId && turnId !== id)) return fail('Codex 返回了无效的轮次标识。');
    turnId = id;
    if (interactive && !request.compact && !announced) { announced = true; emit({type:'capabilities',steer:true}); }
  }
  async function control(action) {
    if (!interactive || !turnId || prediction || terminal || child.exitCode !== null || !child.stdin.writable) throw new Error('此轮不再接受交互。');
    if (action?.type === 'respond') return interactions.respond(action);
    if (request.compact || action?.type !== 'steer' || typeof action.text !== 'string' || !action.text.trim() ||
        action.text.length > 8000) throw new Error('请输入最多 8,000 个字符的引导。');
    if (controls.size) throw new Error('请等待上一次引导确认。');
    const id = controlId++;
    return new Promise((resolve,reject) => {
      const timeout = setTimeout(() => {
        controls.delete(id);reject(Object.assign(new Error('Codex 尚未确认收到引导。'),{deliveryUncertain:true}));
      },15000);
      controls.set(id,{resolve() {clearTimeout(timeout);resolve();},reject(error) {clearTimeout(timeout);reject(error);}});
      send({id,method:'turn/steer',params:{threadId,expectedTurnId:turnId,input:[{type:'text',text:action.text}]}},true).catch(error => {
        controls.get(id)?.reject(Object.assign(error,{deliveryUncertain:true})); controls.delete(id);
      });
    });
  }
  function handle(message) {
    if (prediction) return prediction.handle(message);
    if (!message || typeof message !== 'object' || Array.isArray(message)) return unknown(undefined,'frame');
    if (message.method && message.id != null) {
      const p = message.params;
      if (message.method === 'item/tool/call' && projectTools.some(tool=>tool.name === p?.tool)) {
        // A resumed thread can remember a tool name. The capability always
        // comes from this live desktop turn, never from the saved declaration.
        const accepted = Boolean(threadTools && turnRequested && turnId && !terminal && !prediction &&
          p.namespace == null && p.threadId === threadId && p.turnId === turnId &&
          !projectCalls.has(p.callId) && projectCalls.size<8);
        if (accepted) projectCalls.add(p.callId);
        const active = () => accepted && projectCalls.has(p.callId);
        void codexProjectResult(paths.projectThreadTools,p,active).then(result=>{
          if ((!accepted || active()) && !terminal && !prediction && !child.stdin.destroyed && child.stdin.writable)
            send({id:message.id,result});
          if (accepted) projectCalls.delete(p.callId);
        });
        return;
      }
      if (message.method === 'item/tool/call' && p?.tool === pageTool.name) {
        const active = () => Boolean(turnRequested && turnId && !terminal && p.threadId === threadId && p.turnId === turnId);
        void readBrowserTool(browserTool,p.arguments,active).then(result => {
          if (!terminal && !child.stdin.destroyed && child.stdin.writable) send({id:message.id,result});
        });
        return;
      }
      if (Array.isArray(p?.questions) && p.questions.some(q=>q?.isSecret)) sensitive = true;
      return interactions.request(message,interactive && turnId && p?.turnId === turnId && p.threadId === threadId);
    }
    if (message.id != null) {
      if (message.id >= 10) {
        const call = controls.get(message.id);
        if (call) {
          controls.delete(message.id);
          if (message.error || message.result?.turnId !== turnId)
            call.reject(Object.assign(new Error('Codex 未接受这次引导。'),{deliveryUncertain:!message.error}));
          else call.resolve();
        } else unknown(undefined,'unexpected response');
        return;
      }
      if (message.id !== acknowledgementId) return unknown(undefined,'unexpected response');
      acknowledgementId = undefined;
      clearTimeout(acknowledgementTimer);
      if (message.error) return fail(message.error.message);
      if (message.id === 1) {
        send({method:'initialized'});
        const params = {cwd};
        if (paths.ephemeral) Object.assign(params,{ephemeral:true,sandbox:'read-only',approvalPolicy:'never'});
        if (request.model) params.model = request.model;
        if (paths.chatGPTAccount) params.modelProvider = providerName;
        else if (paths.providerProtocol) params.modelProvider = 'cognix';
        if (permissions) Object.assign(params,permissions.params);
        if (request.researchMode) params.config = {...params.config,web_search:request.researchMode};
        if (paths.contextWindow) params.config = {...params.config,model_context_window:paths.contextWindow};
        if (!request.sessionId && (browserTool || threadTools))
          params.dynamicTools = [...(browserTool ? [pageTool] : []),...(threadTools || [])];
        if (request.sessionId) params.threadId = request.sessionId;
        if (fork) Object.assign(params,{threadId:fork.threadId,lastTurnId:fork.lastTurnId});
        call(2, fork ? 'thread/fork' : request.sessionId ? 'thread/resume' : 'thread/start', params);
      } else if (message.id === 2) {
        if (permissions && !permissions.confirmed(message.result)) {
          return fail('Codex 未确认所选批准方式，消息尚未发出。');
        }
        if (paths.modelResume && (message.result?.model !== request.model || message.result?.modelProvider !== 'cognix'))
          return fail('Codex 未确认本次切换的模型或供应商，消息尚未发出。');
        if (paths.ephemeral && message.result?.thread?.ephemeral !== true) {
          return fail('此 Codex 版本没有确认临时线程，消息尚未发出。');
        }
        threadId = message.result?.thread?.id;
        if (!validSession(threadId) || (request.sessionId && threadId !== request.sessionId)) {
          return fail('Codex 返回了无效的对话标识。');
        }
        if (fork && (threadId === fork.threadId || message.result.thread.forkedFromId !== fork.threadId ||
            message.result.thread.turns?.at(-1)?.id !== fork.lastTurnId)) {
          return fail('Codex 未确认分支来源和最后一轮，消息尚未发出。');
        }
        const registered = browserTool && (!request.sessionId || request.browserToolRegistered === true);
        emit({type:'session',sessionId:threadId,...(registered && {browserToolRegistered:true})});
        if (browserTool && request.sessionId && !registered) {
          Promise.resolve().then(() => browserTool.list()).then(grants => {
            if (!terminal && grants.length) emit({type:'status',text:'此旧原生会话未登记网页工具。请新建对话或从这里继续后再读取标签。'});
          }).catch(() => {});
        }
        const input = [{type:'text',text:request.prompt}, ...imagePaths.map(path => ({type:'localImage',path}))];
        turnRequested = true;
        if (request.compact) return call(3,'thread/compact/start',{threadId});
        const effort=request.reasoningEffort || paths.defaultReasoningEffort;
        call(3,'turn/start',{threadId,input,...(request.reasoningEffort && {model:request.model}),...(effort && {effort})});
      } else if (message.id === 3) {
        clearTimeout(acknowledgementTimer);
        if (!request.compact) startTurn(message.result?.turn?.id);
        else if (!turnId) acknowledgementTimer=setTimeout(()=>fail('Codex 未报告压缩轮次开始。'),60000);
      }
      return;
    }
    const {method,params} = message;
    if (!turnRequested || params?.threadId !== threadId) return;
    const current = params.turnId || params.turn?.id;
    if (turnId && current && current !== turnId) return;
    if (!turnNotifications.has(method)) return unknown(method,'notification');
    const item = params.item;
    if (method === 'thread/compacted' || (method === 'item/completed' && item?.type === 'contextCompaction')) compacted = true;
    if (method === 'item/started' || method === 'item/completed') {
      const event = researchEvent(item,method === 'item/completed' ? 'done' : 'running');
      if (event) emit(event);
    }
    if (interactive || item?.type === 'collabAgentToolCall') updateSteps(method,params);
    if (interactive) {
      if (method === 'item/started' || method === 'item/completed') interactions.remember(item);
      if (method === 'serverRequest/resolved') interactions.resolved(params.requestId);
    }
    if (permissions && permissions.params.approvalsReviewer !== 'user' && method?.startsWith('item/autoApprovalReview/')) {
      const labels = {inProgress:'Codex 正在自动审核',approved:'Codex 自动审核已批准',
        denied:'Codex 自动审核已拒绝',aborted:'Codex 自动审核已中止'};
      const review = params.review?.status;
      if (Object.hasOwn(labels,review) && typeof params.targetItemId === 'string') emit({
        type:'step',id:'guardian:'+params.targetItemId,kind:'approval',title:labels[review],
        detail:typeof params.review.rationale === 'string' ? params.review.rationale.slice(0,2000) : '',
        status:review === 'inProgress' ? 'running' : review === 'approved' ? 'done' : 'closed',
      });
    }
    if (method === 'thread/tokenUsage/updated' && turnId && current === turnId) {
      const snapshot = codexSnapshot(params.tokenUsage?.total);
      if (snapshot?.total > 0 && snapshot.total >= (sessionUsage?.total ?? 0)) sessionUsage = snapshot;
      const limit = params.tokenUsage?.modelContextWindow;
      if (Number.isSafeInteger(limit) && limit > 0) modelContextWindow = limit;
    } else if (method === 'turn/started') {
      if (request.compact && !acknowledgementId) clearTimeout(acknowledgementTimer);
      startTurn(params.turn?.id);
    } else if (method === 'item/agentMessage/delta' && typeof params.delta === 'string' && params.delta) {
      streamed.add(params.itemId);
      assistantText(params.itemId,params.delta);
    } else if (method === 'item/completed' && item?.type === 'agentMessage' && !streamed.has(item.id) && item.text) {
      streamed.add(item.id);
      assistantText(item.id,item.text);
    } else if (method === 'item/started' && ['commandExecution','fileChange','mcpToolCall'].includes(item?.type)) {
      // The structured step already updates the timeline by item ID.
      if (!interactive || !item.id) emit({type:'status',text:item.tool || item.type});
    } else if (method === 'item/completed' && item?.type === 'fileChange' && item.status === 'completed') {
      for (const change of (item.changes || []).slice(0,256)) {
        if (['add','update','delete'].includes(change.kind?.type) && typeof change.path === 'string') {
          const patch = typeof change.diff === 'string' && change.diff.length <= 64000 ? change.diff : undefined;
          emit({type:'fileChange',path:change.path,operation:change.kind.type,patch,
            ...(typeof change.kind.move_path === 'string' ? {moveTo:change.kind.move_path} : {})});
        }
      }
    } else if (method === 'error') {
      if (params.willRetry) emit({type:'status',text:params.error?.message || 'Codex 正在重试。'});
      else fail(params.error?.message);
    } else if (method === 'turn/completed') {
      if (params.turn?.status === 'interrupted') finish({type:'cancelled'});
      else if (params.turn?.status !== 'completed') fail(params.turn?.error?.message);
      else {
        const usage = cumulativeUsage(sessionUsage,Boolean(request.sessionId),request.previousUsage,modelContextWindow);
        const result = textReceived ? {type:'done'} : {type:'error',reason:'emptyReply',message:'Codex 已结束，未返回助手文本。'};
        if (request.compact) {
          if (!compacted) return fail('Codex 未确认上下文压缩完成。');
          assistantText('compact','Codex 已压缩当前会话的上下文。');
          return finish({type:'done',...(usage && {usage})});
        }
        const event = {...result,...(paths.codexHistory && turnId && textReceived && {nativeTurnId:turnId}),...(usage && {usage})};
        if (paths.codexPrediction && paths.onPredictionReady && turnId && textReceived && !sensitive &&
            !paths.ephemeral && !request.images?.length && !request.browserTool && !request.browserToolRegistered) {
          closeControls();
          clearTimeout(acknowledgementTimer);
          prediction = offerPrediction({threadId,turnId,send,privacy:paths.privacy,close:()=>finish(event)});
          // Report completion immediately. The extra RPC never owns the chat
          // lease and cannot change the already delivered answer or artifacts.
          emit(event);
          paths.onPredictionReady(prediction);
        } else finish(event);
      }
    }
  }
  readProtocolLines(child.stdout,72*1024*1024,line => handle(JSON.parse(line)),error =>
    fail(error instanceof SyntaxError ? '无法解析 Codex app-server 事件。' : error.message,'invalidProtocolMessage'),() => Boolean(terminal));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', value => { diagnostic = (diagnostic + value).slice(-4096); });
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') fail(error.message); });
  child.on('error', error => fail(error.message));
  const closed = new Promise(resolve => child.once('close', () => {
    closeControls();
    clearTimeout(acknowledgementTimer);
    clearTimeout(killTimer);
    if (prediction) prediction.disconnected();
    else emit(terminal || {type:'error',message:diagnostic.trim() || 'Codex app-server 提前退出。'});
    resolve();
  }));
  child.once('spawn', () => {
    if (!terminal) call(1,'initialize',{clientInfo:{name:'CogniX',title:'CogniX',version},
      ...((interactive || browserTool) && {capabilities:{experimentalApi:true}})});
  });
  return {
    closed,
    control,
    async stop() {
      if (prediction) prediction.cancel();
      else if (!terminal) {
        if (threadId && turnId) send({id:4,method:'turn/interrupt',params:{threadId,turnId}});
        finish({type:'cancelled'});
      }
      await closed;
    },
  };
}

module.exports = {checkAccountRoute, launchChatGPTTurn};
