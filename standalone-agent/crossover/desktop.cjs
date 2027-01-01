'use strict';

// One outbound request, no redirects, replays or host tools. Resolve inside Electron.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const providerId = 'aliyun';
const allowed = new Set(['qwen4-max','deepseek-v4.1-flash-1214','glm-5.4','kimi/kimi-k3.1-pro','stepfun/step-5']);

function extract(r, name) {
  const out = {};
  const usage = r?.usage || {};
  for (const [key, n] of Object.entries({
    input:usage.input_tokens, output:usage.output_tokens, tokens:usage.total_tokens,
    cached:usage.input_tokens_details?.cached_tokens,
    reasoning:usage.output_tokens_details?.reasoning_tokens,
  })) if (Number.isSafeInteger(n) && n >= 0) out[key] = n;
  if (typeof r?.model === 'string' && /^[a-z0-9_.:/+-]{1,90}$/i.test(r.model)) out.reported=r.model;
  if (r?.status !== 'completed' || r.error || !Array.isArray(r.output))
    return {...out,error:r?.incomplete_details?.reason==='max_output_tokens'?'length':'incomplete'};
  const calls=r.output.filter(v=>v.type==='function_call');
  const texts=r.output.filter(v=>v.type==='message' && v.role==='assistant');
  let value;
  if (calls.length===1 && calls[0].name===name) {
    value=calls[0].arguments;
    out.wire='tool';
  } else if (!calls.length && texts.length===1 && texts[0].content?.length===1) {
    value=texts[0].content[0].text;
    out.wire='text';
  }
  if(typeof value==='string' && value.length<=30000){
    try {
      const data=JSON.parse(value);
      if(data && typeof data==='object' && !Array.isArray(data)) return {...out,data};
    } catch {}
  }
  return {...out,error:'format'};
}

async function main(app,safeStorage) {
  const file=process.env.CROSSOVER_INPUT;
  delete process.env.CROSSOVER_INPUT;
  if(!file || fs.statSync(file).size>96000) return {error:'input'};
  const {model,route,request:q}=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!allowed.has(model) || !['prepare','deliver'].includes(q.name) ||
      typeof q.text!=='string' || !q.text.startsWith('Offline maintenance assignment\n') ||
      q.schema?.type!=='object' || q.schema?.additionalProperties!==false ||
      q.limit!==(q.name==='prepare'?2048:6144)) return {error:'input'};
  const profile=path.join(app.getPath('appData'),'CogniX');
  app.setName('CogniX');
  app.setPath('userData',profile);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  await app.whenReady();
  const {consult}=require('../cognix/connection.cjs');
  const {ProviderStore,providerEndpoints}=require('../../desktop/providers.cjs');
  const {route:current,...info}=await consult({mode:'study-info',connection:{providerId,model}},profile,safeStorage);
  if(current!==route || info.provider!==providerId || info.model!==model ||
     info.protocol!=='openai-responses') return {error:'stale'};
  const c=await new ProviderStore(path.join(profile,'providers.json'),safeStorage).resolve(providerId,model);
  const {requestUrl}=providerEndpoints(c.baseUrl,c.protocol,c.model);
  if(!c.apiKey || !requestUrl.startsWith('https://') || c.protocol!==info.protocol ||
     createHash('sha256').update(JSON.stringify([info,c.revision,requestUrl,null])).digest('hex')!==route)
    return {error:'stale'};
  const body={model,input:[{role:'user',content:q.text}],store:false,stream:false,
    max_output_tokens:q.limit,
    tools:[{type:'function',name:q.name,description:'Return the requested structured work product.',parameters:q.schema}]};
  const start=Date.now();
  try {
    const r=await fetch(requestUrl,{method:'POST',headers:{'content-type':'application/json',
      authorization:'Bearer '+c.apiKey},body:JSON.stringify(body),redirect:'error',
      credentials:'omit',signal:AbortSignal.timeout(150000)});
    if(!r.ok){await r.body?.cancel();return {error:'http-'+r.status,ms:Date.now()-start};}
    let length=0;
    const parts=[];
    for await(const chunk of r.body){
      length+=chunk.length;
      if(length>524288) return {error:'oversize',ms:Date.now()-start};
      parts.push(chunk);
    }
    return {...extract(JSON.parse(Buffer.concat(parts).toString('utf8')),q.name),ms:Date.now()-start};
  } catch(e){return {error:e.name==='TimeoutError'?'timeout':'transport',ms:Date.now()-start};}
}

if(process.versions.electron && process.type==='browser'){
  const {app,safeStorage}=require('electron');
  const done=v=>process.stdout.write('CROSSOVER_RESULT '+JSON.stringify(v)+'\n',()=>app.exit(0));
  main(app,safeStorage).then(done).catch(()=>done({error:'bridge'}));
}
module.exports={extract};
