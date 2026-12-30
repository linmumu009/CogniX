'use strict';

// Both ends of the desktop IPC use the same edit format. A save describes
// only what changed in that window, relative to the snapshot it received.
const CognixStateSync = (() => {
  const equal = (a,b) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const safeKey = key => !['__proto__','prototype','constructor'].includes(key);
  function fields(before,after,omit = []) {
    const set = {}, unset = [];
    for (const key of new Set([...Object.keys(before),...Object.keys(after)])) {
      if (!safeKey(key) || omit.includes(key) || equal(before[key],after[key])) continue;
      if (Object.hasOwn(after,key)) set[key] = after[key];
      else unset.push(key);
    }
    return Object.keys(set).length || unset.length ? {set,unset} : null;
  }
  function records(before,after,chats) {
    const old = new Map(before.map(item => [item.id,item]));
    const edits = [];
    for (const row of after) {
      const prev = old.get(row.id);
      if (!prev) { edits.push({id:row.id,create:row}); continue; }
      old.delete(row.id);
      const change = fields(prev,row,chats ? ['id','messages'] : ['id']);
      const messages = chats ? records(prev.messages,row.messages,false) : [];
      if (!change && !messages.length) continue;
      const edit = {id:row.id,change,messages};
      if (chats && change && Object.hasOwn(change.set,'headId')) edit.oldHead = prev.headId ?? null;
      if (chats && change && ('draft' in change.set || 'draftFiles' in change.set ||
          change.unset.includes('draftFiles'))) {
        edit.oldDraft = prev.draft || '';
        edit.oldFiles = prev.draftFiles || [];
      }
      edits.push(edit);
    }
    for (const id of old.keys()) edits.push({id,remove:true});
    return edits;
  }
  function diff(before,after) {
    const edits = records(before.chats || [],after.chats || [],true);
    const settings = fields(before,after,['chats','modelDefaults','historySnapshots']);
    const defaults = fields(before.modelDefaults || {},after.modelDefaults || {});
    return edits.length || settings || defaults ? {edits,settings,defaults} : null;
  }
  // The disk acknowledgement replaces inline image bytes with SHA-256
  // references. A later edit from this same window still remembers those
  // inline bytes as its base. Verify their identities before rebasing it.
  async function acknowledgedDraftImages(submitted,committed) {
    const urls = new Set();
    for (const f of submitted) {
      if ((f.kind === 'image' || f.kind === 'document') && f.dataUrl) urls.add(f.dataUrl);
    }
    const found = new Map();
    if (!urls.size) return found;
    const durable = new Set();
    for (const f of committed) {
      if (f.imageHash && !f.dataUrl) durable.add(f.imageHash);
    }
    if (!durable.size) return found;
    for (const url of urls) {
      const raw = atob(url.slice(url.indexOf(',')+1));
      const bytes = new Uint8Array(raw.length);
      for (let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      const hash = Array.from(digest,n => n.toString(16).padStart(2,'0')).join('');
      if (durable.has(hash)) found.set(url,hash);
    }
    return found;
  }
  function asReferences(files,images) {
    if (!images.size) return files;
    return files.map(file => {
      const hash = images.get(file.dataUrl);
      if (!hash) return file;
      const {dataUrl,...metadata}=file;
      return {...metadata,imageHash:hash};
    });
  }
  function rebase(disk,later,images,options) {
    if (images.size) for (const edit of later?.edits || []) {
      if (edit.oldFiles) edit.oldFiles=asReferences(edit.oldFiles,images);
      if (edit.change?.set.draftFiles) edit.change.set.draftFiles=asReferences(edit.change.set.draftFiles,images);
    }
    return apply(disk,later,options);
  }
  function assign(row,change,omit = []) {
    if (!change) return;
    for (const key of Object.keys(change.set)) {
      if (safeKey(key) && !omit.includes(key)) row[key] = change.set[key];
    }
    for (const key of change.unset) if (safeKey(key) && !omit.includes(key)) delete row[key];
  }
  function applyRecords(original,edits,chats,options) {
    const existing = new Map(original.map(item => [item.id,item]));
    const added = [];
    for (const edit of edits || []) {
      const row = existing.get(edit.id);
      if (edit.remove) {existing.delete(edit.id);continue;}
      if (edit.create) {
        if (!row && (!chats || !options.deleted?.has(edit.id)) && edit.create.id === edit.id) {
          added.push(edit.create);
          existing.set(edit.id,edit.create);
        }
        continue;
      }
      if (!row) continue; // A concurrent deletion takes precedence over a stale edit.
      const next = {...row};
      assign(next,edit.change,chats ? ['id','messages'] : ['id']);
      if (chats) {
        if (Object.hasOwn(edit,'oldHead') && ((row.headId ?? null) !== edit.oldHead ||
            options.protectedHead?.(edit.id))) next.headId = row.headId;
        if (Object.hasOwn(edit,'oldDraft') && options.recoverDraft &&
            (row.draft || (row.draftFiles || []).length) &&
            (!equal(edit.oldDraft,row.draft || '') || !equal(edit.oldFiles,row.draftFiles || [])) &&
            (!equal(next.draft,row.draft) || !equal(next.draftFiles || [],row.draftFiles || []))) {
          added.push(options.recoverDraft(row));
        }
        next.messages = applyRecords(row.messages,edit.messages,false,options);
      }
      existing.set(edit.id,next);
    }
    const kept = original.filter(item => existing.has(item.id)).map(item => existing.get(item.id));
    return chats ? [...added,...kept] : [...kept,...added];
  }
  function apply(data,patch,options = {}) {
    if (!patch) return data;
    const result = {...data};
    assign(result,patch.settings,['chats','modelDefaults','historySnapshots',...(options.primary === false ? ['selected'] : [])]);
    result.modelDefaults = {...data.modelDefaults};
    assign(result.modelDefaults,patch.defaults);
    result.chats = applyRecords(data.chats || [],patch.edits,true,options);
    return result;
  }
  return {diff,apply,equal,acknowledgedDraftImages,asReferences,rebase};
})();

if (typeof module !== 'undefined') module.exports = CognixStateSync;
