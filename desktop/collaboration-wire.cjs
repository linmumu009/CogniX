'use strict';

const {RemoteError,endpoint,encode,readJson,isId,isKey} = require('./remote-wire.cjs');

const apiPath = '/cognix/collaboration/v1';
const linkPath = '/cognix/share';
const roles = Object.freeze({deny:0,view:1,chat:2,edit:3,owner:4});
const kinds = ['answer','chat','page','project','material','task','preset','artifact'];
const sections = ['content','attachment','reference'];
const maxText = 262144;
const maxSnapshot = 8 * 1024 * 1024;

function fail(status,message) {throw new RemoteError(status,message);}
function string(value,max,optional=false) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (!optional && !value.trim()))
    fail(400,'分享内容或名称无效，可能超过长度上限。');
  return value;
}

function imageURL(value) {
  if (typeof value !== 'string' || value.length > maxSnapshot) fail(400,'图片大小无效。');
  const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) fail(400,'不支持此图片格式。');
  const bytes=Buffer.from(match[2],'base64');
  const magic={png:bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a',jpeg:bytes.subarray(0,3).toString('hex')==='ffd8ff',
    gif:['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6)),webp:bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP'};
  if (!magic[match[1]] || bytes.toString('base64')!==match[2]) fail(400,'图片数据已损坏。');
  return value;
}

function snapshot(value) {
  if (!kinds.includes(value?.kind) || !Array.isArray(value.blocks) || value.blocks.length<1 || value.blocks.length>240)
    fail(400,'请选择可分享的内容（最多 240 项）。');
  const blocks = value.blocks.map(block => {
    if (!sections.includes(block?.type)) fail(400,'分享内容类别无效。');
    return {type:block.type,label:string(block.label,300),text:string(block.text ?? '',maxText,true),
      ...(block.image ? {image:imageURL(block.image)} : {})};
  });
  const clean={kind:value.kind,title:string(value.title,180),blocks};
  if (encode(clean).length>maxSnapshot) fail(413,'分享内容超过 8 MiB，请少选一些图片或文本。');
  return clean;
}

function makeLink(address,kind,{host,id,token}) {
  const url=new URL(endpoint(address)+linkPath);
  const data=new URLSearchParams({host,id});
  if (token) data.set(kind,token);
  url.hash=data.toString();
  return url.href;
}

function parseLink(value) {
  let url;
  try {url=new URL(string(value,1600).trim());}
  catch {fail(400,'请输入完整的 CogniX 分享链接。');}
  const data=new URLSearchParams(url.hash.slice(1));
  const host=data.get('host'),id=data.get('id'),invite=data.get('invite'),view=data.get('view');
  if (url.pathname!==linkPath || url.search || url.username || url.password || !isId(host) || !isId(id) ||
      (invite && view) || ((invite || view) && !isKey(invite || view)) || [...data.keys()].length!==(invite || view ? 3 : 2))
    fail(400,'CogniX 分享链接无效。');
  return {address:endpoint(url.origin),host,id,invite,view};
}

async function request(address,host,route,{token,view,body,method='GET',signal}={}) {
  const url=endpoint(address)+apiPath+route;
  const encoded=body === undefined ? undefined : encode(body);
  const timeout=AbortSignal.timeout(12000);
  let response;
  try {
    response=await fetch(url,{method,body:encoded,redirect:'error',signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
      headers:{Accept:'application/json','X-Cognix-Collaboration':host,
        ...(token ? {Authorization:'Bearer '+token} : {}),...(view ? {'X-Cognix-View':view} : {}),
        ...(encoded ? {'Content-Type':'application/json'} : {})}});
  } catch {fail(503,'协作主机暂时不可达，请检查地址或隧道后刷新。');}
  if (response.headers.get('x-cognix-collaboration')!==host) {
    await response.body?.cancel();fail(403,'此地址未返回链接中的协作主机标识。');
  }
  const result=await readJson(response.body);
  if (!response.ok) fail(response.status,typeof result?.error==='string' ? result.error.slice(0,400) : '分享请求失败。');
  return result;
}

module.exports={apiPath,linkPath,roles,kinds,maxText,snapshot,makeLink,parseLink,request,fail,string};
