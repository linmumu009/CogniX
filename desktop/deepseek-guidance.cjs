'use strict';

const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {deepseekCounts,usageCollector} = require('../native/turn-usage.cjs');

const versions = new Set(['0.2.3-alpha.3','0.3.0-rc.2']);
const flag = 'COGNIX_PROVIDER_DSH_GUIDANCE';
const notSent = message => Object.assign(new Error(message),{deliveryNotSent:true});
const uncertain = () => Object.assign(new Error('DeepSeek Harness 未确认本轮引导，请核对后再发送。'),{deliveryUncertain:true});

// Cordis loads this self-contained plugin through DSH's --patch option. One
// ACP worker owns one prompt. The transport is that worker's existing private
// stdio, never a listening socket, a shared mailbox or a second session/prompt.
function apply(ctx) {
  const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  let root, pending, reader;
  const seen = new Set();
  function publish(status,id,usage,text) {
    const {sessionId,turn,seed} = root;
    const update = {sessionUpdate:'agent_message_chunk',content:{type:'text',text:''},
      _meta:{cognix:{v:1,turn,seed,status,id,usage,text}}};
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId,update}})+'\n');
  }
  function end(agent) {
    if (!root || root.agent !== agent || root.closed) return;
    root.closed = true;
    if (reader) {
      reader.off('line',receive);
      publish('ended');
    }
  }
  function receive(line) {
    if (root.closed || line.length > 50000 || !line.includes('"_cognix/steer"')) return;
    let frame;
    try { frame = JSON.parse(line); } catch { return; }
    const p = frame?.params;
    if (frame?.jsonrpc !== '2.0' || frame.id !== undefined || frame.method !== '_cognix/steer' ||
        p?.sessionId !== root.sessionId || p.turn !== root.turn || p.seed !== root.seed ||
        typeof p.id !== 'string' || !uuid.test(p.id) || p.id === root.seed || seen.has(p.id)) return;
    const {agent,signal} = root;
    if (pending || signal.aborted || agent.status !== 'running' || seen.size >= 1024 ||
        typeof p.text !== 'string' || !p.text.trim() || p.text.length > 8000 || /^\s*[!/]/.test(p.text))
      return publish('rejected',p.id);
    seen.add(p.id);
    pending = {id:p.id,text:p.text,claimed:false};
    try {
      agent.steer({id:p.id,role:'user',source:{kind:'user'},content:[{type:'text',text:p.text}]});
    } catch { end(agent); }
  }
  ctx.on('agent/inbox/claimed',({agent,message,turn}) => {
    if (message.source?.kind !== 'user') return;
    if (!root) root = {agent,turn,seed:message.id,sessionId:agent.session.id};
    else if (root.agent === agent && root.turn === turn && pending?.id === message.id) pending.claimed = true;
  });
  // DSH can start a new turn if steer is called after cancellation. Capture
  // this specific turn's AbortSignal and never wake an aborted worker.
  ctx.on('agent/pre-step',({agent,turn,signal},next) => {
    if (root?.agent === agent && root.turn === turn && !root.signal && signal) {
      root.signal = signal;
      signal.addEventListener('abort',() => end(agent),{once:true});
    }
    return next();
  });
  ctx.on('agent/turn-stopping',({agent}) => end(agent));
  ctx.on('agent/status',({agent,status}) => { if (status === 'idle') end(agent); });
  // ACP publishes committed blocks. Forward only provisional visible text
  // from the foreground attempt, never reasoning, tool arguments or history.
  ctx.on('agent/assistant-stream',({agent,frame}) => {
    if (!reader || root.closed || root.agent !== agent) return;
    if (frame.type === 'start') {
      root.attempt = frame.turn === root.turn ? frame.attemptId : undefined;
      if (root.attempt) publish('preview-start');
    } else if (root.attempt && root.attempt === frame.attemptId && frame.type === 'chunk' &&
        frame.chunk?.type === 'text-delta' && typeof frame.chunk.text === 'string' && frame.chunk.text) {
      publish('preview',undefined,undefined,frame.chunk.text);
    }
  });
  ctx.on('session/event',(session,{type,data}) => {
    if (!root || root.agent.session !== session || root.closed) return;
    if (type === 'turn/end' || type === 'turn/start') return end(root.agent);
    if (type === 'assistant/message' && data.turn === root.turn && reader) {
      const {inputTokens,outputTokens,totalTokens,cacheReadTokens,cacheWriteTokens,reasoningTokens} = data.usage || {};
      return publish('usage',data.step,{inputTokens,outputTokens,totalTokens,cacheReadTokens,cacheWriteTokens,reasoningTokens});
    }
    if (type !== 'user/message' || data.source?.kind !== 'user' || data.role !== 'user') return;
    if (!reader && data.id === root.seed && typeof root.agent.steer === 'function' && root.signal && !root.signal.aborted) {
      reader = createInterface({input:process.stdin,terminal:false,crlfDelay:Infinity});
      reader.on('line',receive);
      publish('ready');
    } else if (pending?.claimed && data.id === pending.id && data.content?.length === 1 &&
        data.content[0]?.type === 'text' && data.content[0].text === pending.text) {
      pending = undefined;
      publish('committed',data.id);
    }
  });
}

const plugin = [
  "import {createInterface} from 'node:readline';",
  "export const name = 'cognix-guide';",
  "export const inject = ['agents'];",
  'export '+apply.toString()
].join('\n');

// Keep the normal routing patch usable by noninteractive turns and older
// clients. The inserted module is identical for every run and contains no
// user text, keys or session data.
function deepseekGuidance(paths,request) {
  const {env,privacy} = paths;
  for (const key of Object.keys(env)) if (key.toUpperCase() === flag) delete env[key];
  const directory = env.COGNIX_PROVIDER_PROFILE;
  if (!directory || !paths.interactiveApprovals || paths.ephemeral || paths.qwenSubscription ||
      request.compact || !versions.has(paths.harnessVersion)) return {};
  const file = path.join(directory,'cognix-guidance.yml');
  const temporary = file+'.'+randomUUID()+'.tmp';
  try {
    const base = fs.readFileSync(path.join(directory,'cognix.yml'),'utf8');
    const moduleUrl = 'data:text/javascript;base64,'+Buffer.from(plugin).toString('base64');
    fs.writeFileSync(temporary,base+'\n- insert:\n    - id: cognix-guide\n      name: '+JSON.stringify(moduleUrl)+'\n',
      {flag:'wx',mode:0o600});
    fs.renameSync(temporary,file);
  } catch {
    try { fs.rmSync(temporary,{force:true}); } catch {}
    return {};
  }
  env[flag] = '1';
  return {createGuidance(info,emit,send) {
    if (info?.name !== 'deepseek-harness-acp' || info.version !== '0.0.1') return;
    let sessionId, active, pending, closed = false;
    const usage = usageCollector();
    let incomplete = false;
    function settle(error) {
      if (!pending) return;
      const entry = pending;
      pending = undefined;
      clearTimeout(entry.timer);
      if (error) entry.reject(error);
      else entry.resolve();
    }
    function close() {
      if (closed) return;
      closed = true;
      if (pending) settle(uncertain());
      if (active) emit({type:'capabilities',steer:false});
    }
    function observe(update,session) {
      const meta = update?._meta?.cognix;
      if (closed || !sessionId || sessionId !== session || meta?.v !== 1 ||
          update.sessionUpdate !== 'agent_message_chunk' || update.content?.text !== '' ||
          !Number.isSafeInteger(meta.turn) || meta.turn < 1 || typeof meta.seed !== 'string' ||
          !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(meta.seed)) return;
      if (!active) {
        if (meta.status !== 'ready') return;
        active = {sessionId,seed:meta.seed,turn:meta.turn};
        emit({type:'capabilities',steer:true});
        return;
      }
      if (meta.seed !== active.seed || meta.turn !== active.turn) return;
      if (meta.status === 'preview-start') return emit({type:'previewDelta',text:'',reset:true});
      if (meta.status === 'preview' && typeof meta.text === 'string') return emit({type:'previewDelta',text:meta.text});
      if (meta.status === 'usage') {
        const counts = deepseekCounts(meta.usage);
        if (!counts || !Number.isSafeInteger(meta.id) || meta.id < 0) incomplete = true;
        else usage.add(String(meta.id),counts);
        return;
      }
      if (meta.status === 'ended') return close();
      if (!pending || meta.id !== pending.id) return;
      if (meta.status === 'committed') settle();
      else if (meta.status === 'rejected') settle(notSent('DeepSeek Harness 本轮无法接收引导。'));
    }
    function control(action) {
      if (closed || !active || pending) throw notSent('本轮未就绪或已有一条引导等待 DeepSeek Harness 确认。');
      if (typeof action.text !== 'string' || !action.text.trim() || action.text.length > 8000 ||
          action.images?.length || action.attachments?.length || /^\s*[!/]/.test(action.text) || privacy?.contains(action.text))
        throw notSent('DeepSeek Harness 引导仅支持 8,000 字符以内的普通文字，不支持附件、命令或已识别的凭据。');
      const id = randomUUID();
      return new Promise((resolve,reject) => {
        pending = {resolve,reject,id,timer:setTimeout(close,60000)};
        try { send({method:'_cognix/steer',params:{...active,id,text:action.text}}); }
        catch (error) { settle(error.deliveryNotSent ? error : uncertain()); }
      });
    }
    return {start(id) { if (!sessionId) sessionId = id; },observe,control,close,
      turnUsage:() => incomplete ? undefined : usage.total()};
  }};
}

module.exports = {deepseekGuidance};
