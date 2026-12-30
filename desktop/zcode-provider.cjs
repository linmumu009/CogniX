'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {openProviderRoute} = require('./provider-effort.cjs');

async function prepareZCodeProvider(turn) {
  const {paths,provider:{protocol},request:{model}}=turn;
  const messages=protocol==='anthropic-messages';
  const file = path.join(paths.env.COGNIX_PROVIDER_PROFILE,randomUUID()+'.json');
  const {url,token}=await openProviderRoute(turn,()=>fs.rm(file,{force:true,maxRetries:3}));
  // 0.18 requires an internal UI level even for unknown personal models.
  // The gateway removes its generated fields before applying the user's
  // actual selection. A missing preference sends no effort to the API.
  const selection={providerId:'cognix',modelId:model,options:{reasoningLevel:'disabled'}};
  paths.zcodeSelection=selection;
  const api = {type:protocol === 'openai-chat' ? 'openai-chat-completions' : protocol,baseUrl:messages ? url : url+'/v1'};
  const config = {
    providerConfigRules:{providerRules:[{providerId:'cognix',providerName:'CogniX',config:{
      group:'standard-personal',access:{type:'api-key',apiKey:token},api,personalModelIds:[model],
    }}]},
    modelConfigRules:{providerModelRules:[],manualProviderModelRules:[]},
    defaultModelSelection:selection,
  };
  await fs.writeFile(file,JSON.stringify({schemaVersion:1,config}),{flag:'wx',mode:0o600});
  paths.env.COGNIX_PROVIDER_ZCODE_CONFIG = file;
}

module.exports = {prepareZCodeProvider};
