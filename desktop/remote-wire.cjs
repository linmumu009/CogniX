'use strict';

const {createHash,randomBytes} = require('node:crypto');

const maxBody = 12 * 1024 * 1024;
const maxPrompt = 64000;
const key = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const isKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const isId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value);
const isRevision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const {harnessIds:harnesses} = require('../build/shared/model-capabilities.js');

function permissions(value) {
  if (typeof value?.run!=='boolean' || typeof value?.history!=='boolean' || (!value.run && !value.history))
    throw new RemoteError(400,'至少选择一种配对权限。');
  return {run:value.run,history:value.history};
}

class RemoteError extends Error {
  constructor(status,message) {super(message);this.status=status;}
}

function endpoint(raw) {
  let url;
  try {url = new URL(raw);}
  catch {throw new Error('请输入配对主机的回环 HTTP 或 HTTPS 地址。');}
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','[::1]'].includes(url.hostname)))) {
    throw new Error('HTTP 仅支持回环地址，其他主机需使用 HTTPS 或本机隧道。');
  }
  return url.origin;
}

function text(value,max,label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    throw new RemoteError(400,label+'无效。');
  return value.trim();
}

function encode(value) {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > maxBody) throw new RemoteError(413,'同步内容超过 12 MiB。');
  return bytes;
}

async function readJson(iterable,limit = maxBody) {
  let size = 0;
  const chunks = [];
  for await (const part of iterable || []) {
    size += part.length;
    if (size > limit) throw new RemoteError(413,'请求或响应超出大小限制。');
    chunks.push(part);
  }
  try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
  catch {throw new RemoteError(400,'未收到有效的 CogniX JSON。');}
}

async function call(origin,route,token,{method='GET',body,hostId,signal}={}) {
  let response;
  try {
    response = await fetch(endpoint(origin)+'/cognix/v1'+route,{
      method,redirect:'error',signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      headers:{'Accept':'application/json',...(token ? {Authorization:'Bearer '+token} : {}),
        ...(hostId ? {'X-Cognix-Host':hostId} : {}),...(body == null ? {} : {'Content-Type':'application/json'})},
      ...(body == null ? {} : {body:encode(body)}),
    });
  } catch (error) {
    if (error instanceof RemoteError) throw error;
    throw new RemoteError(503,'主机暂时不可达。检查主机、隧道和地址后重试。');
  }
  if (hostId && response.headers.get('x-cognix-host') !== hostId) {
    await response.body?.cancel();
    throw new RemoteError(403,'此地址未返回已配对的主机标识。');
  }
  if (Number(response.headers.get('content-length')) > maxBody) {
    await response.body?.cancel();
    throw new RemoteError(413,'主机的响应超过 12 MiB。');
  }
  let payload;
  try {payload=await readJson(response.body);}
  catch(error) {
    if (error instanceof RemoteError) throw error;
    throw new RemoteError(503,'未能读取主机响应，请刷新连接后重试。');
  }
  if (!response.ok) throw new RemoteError(response.status, typeof payload?.error === 'string' ? payload.error.slice(0,500) : '主机请求失败。');
  return payload;
}

module.exports = {RemoteError,maxBody,maxPrompt,harnesses,key,digest,isKey,isId,isRevision,endpoint,permissions,text,encode,readJson,call};
