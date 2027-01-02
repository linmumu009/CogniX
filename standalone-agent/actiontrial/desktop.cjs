'use strict';
// Resolve one saved desktop deployment here. No keys, endpoints or hidden reasoning in receipts.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const allowed = new Set(['qwen4-max','deepseek-v4.1-flash-1214']);

function valid(model,q) {
  if (!allowed.has(model) || !['investigate','deliver'].includes(q?.name) ||
    !Number.isSafeInteger(q.limit) || q.limit<16 || q.limit>8192 ||
    !['default','none','low'].includes(q.effort) ||
    Object.keys(q).sort().join(',')!=='effort,limit,name,schema,text' ||
    (q.name!=='deliver' && q.limit!==2048) ||
    q.schema?.type!=='object' || q.schema.additionalProperties!==false ||
    !q.text?.startsWith('Controlled public maintenance task\n')) return false;
  return JSON.stringify(q).length<80000;
}

// The archived Electron entrypoint starts on import. Keep its public decoder local.
function publicReceipt(r, name) {
  const out = {};
  const u = r?.usage || {};
  for(const [key,n] of Object.entries({input:u.input_tokens,output:u.output_tokens,
    tokens:u.total_tokens,cached:u.input_tokens_details?.cached_tokens,
    reasoning:u.output_tokens_details?.reasoning_tokens}))
    if(Number.isSafeInteger(n) && n>=0) out[key]=n;
  if(typeof r?.model==='string' && /^[a-z0-9_.:/+-]{1,90}$/i.test(r.model)) out.reported=r.model;
  if (r?.status!=='completed' || r.error || !Array.isArray(r.output))
    return {...out,error:r?.incomplete_details?.reason==='max_output_tokens'?'length':'incomplete'};
  const calls=r.output.filter(x=>x.type==='function_call');
  const messages=r.output.filter(x=>x.type==='message' && x.role==='assistant');
  let raw;
  if(calls.length===1 && calls[0].name===name){
    raw=calls[0].arguments;
    out.wire='tool';
  } else if(!calls.length && messages.length===1 && messages[0].content?.length===1){
    raw=messages[0].content[0].text;
    out.wire='text';
  }
  if(typeof raw==='string' && raw.length<=40000){
    try{
      const data=JSON.parse(raw);
      if(data && typeof data==='object' && !Array.isArray(data)) return {...out,data};
    } catch {}
  }
  return {...out,error:'format'};
}
function extract(r, name) {
  const receipt=publicReceipt(r,name);
  if (Array.isArray(r?.output)) receipt.items=r.output.filter(o=>o?.type==='reasoning').length;
  const echo=r?.reasoning?.effort;
  if (['none','low','minimal','medium','high','xhigh','max'].includes(echo)) receipt.echo=echo;
  return receipt;
}
function payload(model,q) {
  if (!valid(model,q)) throw new Error('outside approved scope');
  return {model,input:[{role:'user',content:q.text}],store:false,stream:false,
    max_output_tokens:q.limit,...(q.effort==='default'?{}:{reasoning:{effort:q.effort}}),
    tools:[{type:'function',name:q.name,description:'Return the requested public work product.',parameters:q.schema}]};
}

async function main(app,safeStorage) {
  const input=process.env.ACTIONTRIAL_INPUT;
  delete process.env.ACTIONTRIAL_INPUT;
  if(!input || fs.statSync(input).size>96000) return {error:'input'};
  const {model,route,request:q}=JSON.parse(fs.readFileSync(input,'utf8'));
  if(!valid(model,q)) return {error:'input'};
  const profile=path.join(app.getPath('appData'),'CogniX');
  app.setName('CogniX');
  app.setPath('userData',profile);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  await app.whenReady();
  const {consult}=require('../cognix/connection.cjs');
  const {ProviderStore,providerEndpoints}=require('../../desktop/providers.cjs');
  const providerId='aliyun';
  const {route:current,...info}=await consult({mode:'study-info',connection:{providerId,model}},profile,safeStorage);
  if(current!==route || info.provider!==providerId || info.model!==model || info.protocol!=='openai-responses')
    return {error:'stale'};
  const c=await new ProviderStore(path.join(profile,'providers.json'),safeStorage).resolve(providerId,model);
  const {requestUrl}=providerEndpoints(c.baseUrl,c.protocol,c.model);
  if(!c.apiKey || !requestUrl.startsWith('https://') || c.protocol!==info.protocol ||
     createHash('sha256').update(JSON.stringify([info,c.revision,requestUrl,null])).digest('hex')!==route)
    return {error:'stale'};
  const body=payload(model,q);
  const start=Date.now();
  try{
    const r=await fetch(requestUrl,{method:'POST',headers:{'content-type':'application/json',
      authorization:'Bearer '+c.apiKey},body:JSON.stringify(body),redirect:'error',
      credentials:'omit',signal:AbortSignal.timeout(360000)});
    if(!r.ok){await r.body?.cancel();return {error:'http-'+r.status,ms:Date.now()-start};}
    let size=0;
    const parts=[];
    for await(const chunk of r.body){
      size+=chunk.length;
      if(size>600000) return {error:'oversize',ms:Date.now()-start};
      parts.push(chunk);
    }
    return {...extract(JSON.parse(Buffer.concat(parts).toString('utf8')),q.name),ms:Date.now()-start};
  } catch(e) {
    return {error:e.name==='TimeoutError'?'timeout':'transport',ms:Date.now()-start};
  }
}

if(process.versions.electron && process.type==='browser' &&
   process.argv.some(x=>path.isAbsolute(x) && path.relative(x,__filename)==='')){
  const {app,safeStorage}=require('electron');
  const done=v=>process.stdout.write('ACTIONTRIAL_RESULT '+JSON.stringify(v)+'\n',()=>app.exit(0));
  main(app,safeStorage).then(done).catch(()=>done({error:'bridge'}));
}
module.exports={valid,extract,payload};
