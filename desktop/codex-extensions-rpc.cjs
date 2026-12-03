'use strict';

const {spawn} = require('node:child_process');
const readline = require('node:readline');

// Use the same Rust resolver and Windows job as a regular Codex conversation.
// This client requests metadata and configuration only, never starts a turn.
async function withCodexServer(paths,cwd,work,{signal,notify}={}) {
  if (!paths.executable) throw new Error('未找到 CogniX 桥接程序。');
  signal?.throwIfAborted();
  const child = spawn(paths.executable,['codex-app-server'],{cwd,env:paths.env,
    stdio:['pipe','pipe','ignore'],windowsHide:true,detached:process.platform!=='win32',shell:false});
  const lines = readline.createInterface({input:child.stdout,crlfDelay:Infinity});
  const pending = new Map();
  let sequence = 0, stopped = false;
  function dispose() {
    if (stopped) return;
    stopped = true;
    notify?.('close');
    for (const entry of pending.values()) entry.reject(new Error('Codex 扩展服务已关闭，请重试。'));
    pending.clear();
  }
  lines.on('line', line => {
    let message;
    try {message = JSON.parse(line);} catch {return;}
    if (message.method) {
      if (message.id != null) child.stdin.write(JSON.stringify({id:message.id,error:{code:-32601,message:'Unsupported client request'}})+'\n');
      else notify?.(message.method,message.params);
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error('Codex 未完成 '+entry.method+'（'+Number(message.error.code)+'），请检查配置或重新加载。'));
    else entry.resolve(message.result);
  });
  child.once('error',dispose);
  child.once('close',dispose);
  child.stdin.on('error',dispose);
  function stop() {
    dispose();
    if (!child.pid || child.exitCode!=null || child.signalCode) return;
    if (process.platform==='win32') child.kill();
    else try {process.kill(-child.pid,'SIGTERM');} catch (error) {if (error.code!=='ESRCH') throw error;}
  }
  signal?.addEventListener('abort',stop,{once:true});
  function call(method,params) {
    if (stopped || !child.stdin.writable) return Promise.reject(new Error('Codex 扩展服务不可用。'));
    const id = ++sequence;
    return new Promise((resolve,reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);reject(new Error('Codex '+method+' 超时，请检查扩展连接后重试。'));
      },20000);
      pending.set(id,{method,resolve(value) {clearTimeout(timeout);resolve(value);},
        reject(error) {clearTimeout(timeout);reject(error);}});
      child.stdin.write(JSON.stringify({id,method,params})+'\n');
    });
  }
  try {
    await call('initialize',{clientInfo:{name:'CogniX',version:'1'},capabilities:{experimentalApi:true}});
    child.stdin.write('{"method":"initialized"}\n');
    return await work(call);
  } finally {
    signal?.removeEventListener('abort',stop);
    lines.close();
    child.stdin.end();
    stop();
  }
}
module.exports = {withCodexServer};
