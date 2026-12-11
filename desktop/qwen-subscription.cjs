'use strict';

const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {killTree} = require('./harness-process.cjs');
const {readProtocolLines} = require('./protocol-lines.cjs');

const unsupported = '当前 Qwen Code 未提供订阅授权接口。请在智能体管理中检查官方更新。';
const invalid = 'Qwen Code 返回了无效的订阅授权响应。';
const flowPath = '/auth/subscription/flows';
const scene = '?paywallScene=cli';
const flowErrors = new Map([
  ['access_denied','Qwen 浏览器授权被拒绝。'],
  ['expired_token','Qwen 授权已过期，请重新登录。'],
  ['subscription_required','此 Qwen 账号需要有效的 Plus 或 Pro 订阅。'],
  ['auth_type_enforced','Qwen Code 的管理策略不允许使用个人订阅。'],
  ['subscription_models_unavailable','Qwen 暂时无法获取此账号的订阅模型。'],
  ['subscription_model_unavailable','此账号当前没有可运行的 Qwen 订阅模型。'],
]);

function authorizationUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error(invalid); }
  const query = url.searchParams;
  if (typeof value !== 'string' || value.length > 2048 || url.origin !== 'https://chat.qwen.ai' ||
      url.pathname !== '/authorize' || url.username || url.password || url.hash || query.size !== 4 ||
      query.get('entry') !== 'qwen_code' || query.get('paywallScene') !== 'cli' || query.get('client') !== 'cli' ||
      !/^[a-z0-9_-]{1,128}$/i.test(query.get('user_code') || '')) throw new Error('Qwen 授权地址无效。');
  return url.href;
}

// Node's HTTP client connects to this one loopback socket directly. It neither
// follows redirects nor forwards the bearer to a system proxy.
function daemonRequest(port,bearer,route,{method='GET',body,signal} = {}) {
  return new Promise((resolve,reject) => {
    const request = http.request({hostname:'127.0.0.1',port,path:route,method,agent:false,signal,
      headers:{Authorization:'Bearer '+bearer,...(body && {'Content-Type':'application/json'})}},response => {
      const chunks = [];
      let size = 0;
      response.on('error',reject);
      response.on('data',chunk => {
        size += chunk.length;
        if (size > 65536) request.destroy(new Error(invalid));
        else chunks.push(chunk);
      });
      response.on('end',() => {
        const status = response.statusCode;
        if (status === 204) return resolve();
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* older CLIs return HTML for a 404 */ }
        if (status === 404 || status === 501) return reject(new Error(unsupported));
        if (status < 200 || status >= 300) {
          return reject(new Error(flowErrors.get(data?.code) || 'Qwen Code 订阅授权失败（HTTP '+status+'）。'));
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) return reject(new Error(invalid));
        resolve(data);
      });
    });
    request.on('error',reject);
    request.end(body && JSON.stringify(body));
  });
}

function waitWithSignal(promise,signal) {
  signal.throwIfAborted();
  let abort;
  const cancelled = new Promise((_,reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
  });
  return Promise.race([promise,cancelled]).finally(() => signal.removeEventListener('abort',abort));
}

async function completeFlow(request,openBrowser,signal) {
  const capability = await request('/auth/subscription'+scene,{signal});
  if (capability.enabled !== true) throw new Error(unsupported);
  const started = await request(flowPath+scene,{method:'POST',signal});
  if (typeof started.id !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(started.id)) throw new Error(invalid);
  const route = flowPath+'/'+started.id;
  let opened;
  try {
    for (;;) {
      const flow = await request(route,{signal});
      if (flow.id !== started.id) throw new Error(invalid);
      if (flow.status === 'error') throw new Error(flowErrors.get(flow.errorCode) || 'Qwen 账号授权失败，请重新登录。');
      if (flow.status !== 'waiting' && flow.status !== 'ready') throw new Error(invalid);
      if (flow.authorizationUrl) {
        const url = authorizationUrl(flow.authorizationUrl);
        if (opened && opened !== url) throw new Error(invalid);
        if (!opened) {
          signal.throwIfAborted();
          await waitWithSignal(Promise.resolve(openBrowser(url)),signal);
          opened = url;
        }
      }
      if (flow.status === 'ready') {
        if (!opened) throw new Error(invalid);
        break;
      }
      await delay(1000,undefined,{signal});
    }
    // This official route validates the plan and chooses a model from the
    // account catalog. With an empty login workspace 'provider' persists the
    // selection at user scope, inside this attempt's private QWEN_HOME.
    const active = await request('/auth/subscription/model',{method:'POST',body:{settingsScope:'provider'},signal});
    // The disposable runtime can defer or fail its live reload after the
    // settings transaction has committed. Later turns start a fresh CLI.
    if (!['applied','deferred','failed'].includes(active.runtimeSync?.status) || typeof active.modelId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_.:@+/-]{0,255}$/.test(active.modelId)) throw new Error(invalid);
    return {modelId:active.modelId};
  } finally {
    // The caller may already have aborted. Only the ephemeral flow is removed
    // here. Reaping the daemon below is the fallback if the HTTP cleanup fails.
    await request(route,{method:'DELETE',signal:AbortSignal.timeout(900)}).catch(() => {});
  }
}

async function authorizeQwenSubscription({paths,cwd,openBrowser,signal}) {
  if (!paths.executable || !path.isAbsolute(paths.env.QWEN_HOME || '') || !path.isAbsolute(paths.env.HOME || '') ||
      !path.isAbsolute(cwd || '')) throw new Error('缺少 Qwen Code 订阅登录所需的独立运行目录。');
  signal?.throwIfAborted();
  const bearer = randomBytes(32).toString('hex');
  const child = spawn(paths.executable,['qwen-subscription-serve'],{cwd,env:{...paths.env,QWEN_SERVER_TOKEN:bearer},
    windowsHide:true,shell:false,detached:process.platform !== 'win32',stdio:['pipe','pipe','ignore']});
  const stopped = new AbortController();
  child.once('error',() => stopped.abort(new Error('无法启动 Qwen Code 订阅登录服务。')));
  child.stdin.on('error',() => {}); // a closed bridge can no longer consume its lifetime pipe
  const closed = new Promise(resolve => child.once('close',() => {
    stopped.abort(new Error('Qwen Code 订阅登录服务已退出。请确认 CogniX 已安装可用的受管或随包官方 Qwen Code 0.28.6。'));
    resolve();
  }));
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('Qwen 浏览器授权超时，请重新登录。')),10*60*1000);
  const active = AbortSignal.any([stopped.signal,timeout.signal,...(signal ? [signal] : [])]);
  try {
    let found = false;
    const listening = new Promise((resolve,reject) => readProtocolLines(child.stdout,65536,line => {
      const match = /^qwen serve listening on http:\/\/127\.0\.0\.1:(\d{1,5})(?:\s|$)/.exec(line);
      if (!match) return;
      const port = Number(match[1]);
      if (!port || port > 65535) return reject(new Error(invalid));
      found = true;
      resolve(port);
    },reject,() => found));
    const port = await waitWithSignal(listening,AbortSignal.any([active,AbortSignal.timeout(30000)]));
    return await completeFlow((route,options) => daemonRequest(port,bearer,route,options),openBrowser,active);
  } catch (error) {
    if (active.aborted) throw active.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    await killTree(child);
    child.stdin.destroy();
    await closed;
  }
}

module.exports = {authorizeQwenSubscription};
