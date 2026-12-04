'use strict';

// Count only the assembled user input. Native history, tools and image tokens
// are finalized by the harness, so its own context checks still apply.
async function checkModelInput(provider, request, cancel, emit) {
  const {maxInputTokens,contextWindow} = provider.modelInfo;
  const limit = Math.min(maxInputTokens || Infinity,contextWindow || Infinity);
  const {protocol,apiKey,model,baseUrl} = provider;
  const headers = {'content-type':'application/json'};
  let url, body;
  if (protocol === 'gemini') {
    url=baseUrl+'/models/'+model.split('/').map(encodeURIComponent).join('/')+':countTokens';
    body={contents:[{role:'user',parts:[{text:request.prompt}]}]};
    if (apiKey) headers['x-goog-api-key']=apiKey;
  } else if (protocol === 'anthropic-messages') {
    url=baseUrl+'/messages/count_tokens';
    body={model,messages:[{role:'user',content:request.prompt}]};
    headers['anthropic-version']='2023-06-01';
    if (apiKey) headers['x-api-key']=apiKey;
  } else {
    url=baseUrl+'/responses/input_tokens';body={model,input:request.prompt};
    if (apiKey) headers.authorization='Bearer '+apiKey;
  }
  let tokens;
  try {
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',
      signal:AbortSignal.any([cancel,AbortSignal.timeout(4000)])});
    if (!response.ok) {await response.body?.cancel();throw new Error();}
    const chunks=[];let size=0;
    for await (const chunk of response.body) {
      size+=chunk.byteLength;if (size>32768) throw new Error();
      chunks.push(chunk);
    }
    const value=JSON.parse(Buffer.concat(chunks,size).toString('utf8'));
    tokens=protocol==='gemini' ? value.totalTokens : value.input_tokens;
    if (!Number.isSafeInteger(tokens) || tokens<0) throw new Error();
  } catch {
    if (cancel.aborted) throw new Error('已取消。');
    emit({type:'status',text:'供应商未返回输入 token 计数，将由智能体验证上下文上限。'});
    return;
  }
  if (tokens>limit) throw new Error('本轮文字已达 '+tokens+' 个 token，超过所选模型的 '+limit+' 个 token 上限，请缩短输入或减少材料。');
}

function canCountInput(provider) {
  if (provider?.kind==='chatgpt' || !(provider?.modelInfo?.maxInputTokens || provider?.modelInfo?.contextWindow)) return false;
  return ['openai-responses','gemini','anthropic-messages'].includes(provider.protocol) ||
    provider.baseUrl==='https://api.openai.com/v1';
}
module.exports={checkModelInput,canCountInput};
