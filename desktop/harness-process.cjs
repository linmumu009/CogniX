'use strict';

const {spawn} = require('node:child_process');
const {createDecoder} = require('../native/events.cjs');
const {readProtocolLines,unknownProtocolMessages} = require('./protocol-lines.cjs');

async function killTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode) return;
  try {
    if (process.platform === 'win32') {
      // The bridge binds itself to a kill-on-close job before spawning its CLI.
      if (!child.kill() && child.exitCode === null && !child.signalCode)
        throw new Error('无法停止 Rust 桥接进程。');
    } else process.kill(-child.pid,'SIGKILL');
  } catch (error) {
    if (child.exitCode !== null || child.signalCode || error.code === 'ESRCH') return;
    throw error;
  }
}

function execArgs(turn) {
  const {adapter,paths,request,imagePaths} = turn;
  const args = ['run','--harness',request.harness];
  if (request.approvalMode) args.push('--approval-mode',request.approvalMode);
  if (paths.providerProtocol) args.push('--provider-protocol',paths.providerProtocol);
  args.push(...(adapter.execArgs?.(turn) ?? []));
  if (request.model) args.push('--model',request.model);
  if (request.sessionId) args.push('--session',request.sessionId);
  for (const filename of imagePaths) args.push('--image',filename);
  return args;
}

function startExecTurn(turn,args = execArgs(turn)) {
  const {adapter,paths,request,cwd,emit,validId} = turn;
  const unknown = unknownProtocolMessages(emit,request.harness+'-exec');
  const decode = createDecoder(request.harness,{...adapter.decodeOptions?.(request),onUnknown:unknown,
    resumed:Boolean(request.sessionId),previousUsage:request.previousUsage});
  const child = spawn(paths.executable,args,{cwd,env:paths.env,windowsHide:true,
    detached:process.platform !== 'win32',shell:false,stdio:['pipe','pipe','pipe']});
  let diagnostic = '', failure, completed, stopping = false, stopPromise;
  function fail(message,reason) {
    failure ??= {type:'error',message,...(reason && {reason})};
  }
  readProtocolLines(child.stdout,72*1024*1024,line => {
    for (const event of decode(JSON.parse(line))) {
      if (event.type === 'done') completed = event;
      else if (event.type === 'error') fail(String(event.text || '运行失败。'),event.reason);
      else if (event.type === 'text') emit({type:'delta',text:event.text});
      else if (event.type === 'activity') emit({type:'status',text:event.text});
      else if (event.type === 'session') {
        if (request.sessionId && request.sessionId !== event.id) {
          fail('CLI 返回了与请求不一致的会话。','sessionMismatch');
          void killTree(child).catch(() => {});
          break;
        }
        if (validId(event.id)) emit({type:'session',sessionId:event.id});
      } else if (['fileChange','step','research'].includes(event.type)) emit(event);
    }
  },error => {
    fail(error instanceof SyntaxError ? '无法读取 Rust 桥接事件。' : error.message,'invalidProtocolMessage');
    void killTree(child).catch(() => {});
  },() => Boolean(stopping || failure));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',data => {diagnostic = (diagnostic+data).slice(-4096);});
  child.once('error',error => fail(error.message));
  child.stdin.on('error',error => {if (error.code !== 'EPIPE') fail(error.message);});
  const closed = new Promise(resolve => child.once('close',code => {
    if (stopping) emit({type:'cancelled'});
    else if (failure || code !== 0 || !completed) emit(failure || {type:'error',message:diagnostic.trim() || 'Rust 桥接进程异常结束。'});
    else if (completed.emptyText) emit({type:'error',reason:'emptyReply',message:'CLI 已退出，但未返回助手文本。请检查 CLI 版本和登录状态。',
      ...(completed.usage && {usage:completed.usage})});
    else emit(completed);
    resolve();
  }));
  child.stdin.end(request.prompt,'utf8');
  return {closed,stop() {
    if (stopPromise) return stopPromise;
    stopping = true;
    stopPromise = killTree(child).then(() => closed).catch(error => {
      stopping = false; stopPromise = undefined; throw error;
    });
    return stopPromise;
  }};
}

module.exports = {killTree,startExecTurn};
