'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {withCodexServer} = require('./codex-extensions-rpc.cjs');
const modelCaps = require('../build/shared/model-capabilities.js');

// The local Codex catalog describes model modalities independently of the CLI
// accepting --image. An absent catalog or unknown model leaves support unknown.
function codexCatalog(env) {
  try {
    const filename = path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    if (fs.statSync(filename).size > 8 * 1024 * 1024) return [];
    const {models} = JSON.parse(fs.readFileSync(filename, 'utf8'));
    return Array.isArray(models) ? models.filter(m => typeof m?.slug === 'string') : [];
  } catch { return []; }
}
function codexImageModels(env) {
  return Object.fromEntries(codexCatalog(env).filter(m => Array.isArray(m.input_modalities) && m.input_modalities.length)
    .map(m => [m.slug,m.input_modalities.includes('image')]));
}

function nativeModelId(value) {
  return typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.\/:@+-]{0,255}$/.test(value);
}

async function readCodexModelSettings(paths,cwd,signal) {
  const settings={status:'unavailable',model:'',models:{},aliases:{},visibleModels:[]};
  try {
    await withCodexServer(paths,cwd,async call => {
      const {config}=await call('config/read',{cwd});
      if (nativeModelId(config.model)) settings.model=config.model;
      if (modelCaps.isEffort(config.model_reasoning_effort)) settings.effort=config.model_reasoning_effort;
      const nativeProvider=!config.model_provider || config.model_provider==='openai';
      const cached=config.model_catalog_json || !nativeProvider ? [] : codexCatalog(paths.env);
      const models=new Map(),aliases=new Map();
      const defaults=new Set(),visible=new Set();
      if (nativeProvider || config.model_catalog_json) {
        try {
          let cursor;
          for (let page=0;page<10;page++) {
            const result=await call('model/list',{limit:100,includeHidden:true,...(cursor && {cursor})});
            if (!Array.isArray(result.data)) break;
            for (const row of result.data) {
              if (!nativeModelId(row?.model)) continue;
              models.set(row.model,modelCaps.normalize(row));
              if (row.hidden!==true) visible.add(row.model);
              if (nativeModelId(row.id) && row.id!==row.model) aliases.set(row.id,row.model);
              if (row.isDefault===true && !row.hidden) defaults.add(row.model);
            }
            cursor=result.nextCursor;
            if (!cursor) {settings.status='ready';break;}
          }
        } catch { /* Keep the effective config and any available catalog data. */ }
      } else settings.status='cli';
      for (const row of cached) {
        if (!nativeModelId(row.slug)) continue;
        if (settings.status!=='ready' && !models.has(row.slug) && row.visibility==='list') visible.add(row.slug);
        models.set(row.slug,{...modelCaps.normalize(row),...models.get(row.slug)});
      }
      settings.models=Object.fromEntries(models);
      settings.aliases=Object.fromEntries(aliases);
      settings.visibleModels=[...visible];
      if (!settings.model && !config.model && settings.status==='ready' && defaults.size===1)
        [settings.model]=defaults;
    },{signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000)});
  } catch { /* A catalog default cannot replace unreadable effective config. */ }
  return settings;
}

module.exports = {codexImageModels,readCodexModelSettings};
