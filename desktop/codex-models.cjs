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

async function loadCodexModelSettings(paths,cwd,signal) {
  const settings={status:'unavailable',model:'',models:{},aliases:{},visibleModels:[]};
  let customCatalog=false;
  try {
    await withCodexServer(paths,cwd,async call => {
      const {config}=await call('config/read',{cwd});
      customCatalog=Boolean(config.model_catalog_json);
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
  return {settings,customCatalog};
}

// Read metadata only. In particular, never read or store the contents of auth.json.
async function modelInputs(paths,cwd) {
  const {env,executable}=paths;
  const home=env.CODEX_HOME || path.join(os.homedir(),'.codex');
  const roots=[env.COGNIX_USER_HARNESS_DIR,env.COGNIX_HARNESS_DIR];
  const files=new Set(['config.toml','auth.json','models_cache.json'].map(name=>path.join(home,name)));
  for (let dir=cwd;;dir=path.dirname(dir)) {
    files.add(path.join(dir,'.codex','config.toml'));
    if (path.dirname(dir)===dir) break;
  }
  for (const root of roots.filter(Boolean)) {
    files.add(path.join(root,'codex','distribution.json'));
    files.add(path.join(root,'codex','launch.cjs'));
    files.add(path.join(root,'launchers','codex.cjs'));
  }
  const stamps=await Promise.all(Array.from(files,async filename=>{
    try {
      const stat=await fs.promises.stat(filename,{bigint:true});
      return [stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
    } catch (error) {
      if (error.code==='ENOENT' || error.code==='ENOTDIR') return null;
      throw error;
    }
  }));
  return JSON.stringify([cwd,home,executable,roots,env.COGNIX_MANAGED_ONLY,env.COGNIX_HARNESS_PROFILE_DIR,
    env.PATH || env.Path,stamps]);
}

// Share model metadata across windows, pickers and turn preparation. Never cache
// permission checks, the selected effort, or incomplete/externally supplied lists.
function createCodexModelReader({load=loadCodexModelSettings,now=()=>performance.now(),limit=16,ttl=30000}={}) {
  let cache=new Map();
  const inputs=(paths,cwd)=>modelInputs(paths,cwd).catch(()=>null);
  // A stopped turn must not cancel another window's lookup. Stop the child
  // promptly when its last consumer cancels, even if it hasn't replied yet.
  async function consume(entry,signal) {
    entry.users++;
    let abort;
    try {
      if (!signal) return structuredClone(await entry.promise);
      const cancelled=new Promise((_,reject)=>{
        abort=()=>reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
      });
      return structuredClone(await Promise.race([entry.promise,cancelled]));
    } finally {
      if (abort) signal.removeEventListener('abort',abort);
      if (--entry.users===0 && !entry.done) entry.controller.abort();
    }
  }
  async function read(paths,cwd,signal) {
    signal?.throwIfAborted();
    const entries=cache;
    cwd=path.resolve(cwd);
    const key=await inputs(paths,cwd);
    signal?.throwIfAborted();
    if (!key) return (await load(paths,cwd,signal)).settings;
    const hit=entries.get(key);
    if (hit && !hit.controller.signal.aborted && now()<hit.expires) {
      entries.delete(key);
      entries.set(key,hit);
      return consume(hit,signal);
    }
    const entry={expires:now()+ttl,controller:new AbortController(),users:0,done:false};
    entries.delete(key);
    entries.set(key,entry);
    if (entries.size>limit) entries.delete(entries.keys().next().value);
    entry.promise=(async()=>{
      let reusable=false;
      try {
        const {settings,customCatalog}=await load(paths,cwd,entry.controller.signal);
        reusable=!customCatalog && ['ready','cli'].includes(settings.status) && key===await inputs(paths,cwd);
        return settings;
      } finally {
        entry.done=true;
        if (!reusable && entries.get(key)===entry) entries.delete(key);
      }
    })();
    return consume(entry,signal);
  }
  return {read,clear:()=>{cache=new Map();}};
}

const catalog=createCodexModelReader();
module.exports = {codexImageModels,readCodexModelSettings:catalog.read,clearCodexModelCache:catalog.clear,createCodexModelReader};
