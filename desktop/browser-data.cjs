'use strict';

const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');

function webURL(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 8192 || /[\x00-\x1f\x7f]/.test(input))
    throw new Error('请输入有效的 HTTP 或 HTTPS 网页地址。');
  let url;
  try { url = new URL(input); } catch { throw new Error('请输入完整的 HTTP 或 HTTPS 网页地址。'); }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('请输入有效的 HTTP 或 HTTPS 网页地址。');
  return url.href;
}

function pageReference(url,title,selected) {
  const href = webURL(url);
  const excerpt = String(selected || '').replace(/\0/g,'').trim().slice(0,16000);
  const label = String(title || '').replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g,' ').trim() || new URL(href).hostname;
  return {kind:'text',format:'url',name:'网页 · '+label.slice(0,96),
    text:href+(excerpt ? '\n\n'+excerpt : '')};
}

function emptyData() {
  return {history:[],bookmarks:[],notes:[],downloads:[],sites:[],sessions:[]};
}

// A private window gets an in-memory catalog. Normal windows share the
// serialized writer so that simultaneous bookmarks/notes cannot clobber one another.
class BrowserData {
  constructor(directory) {
    this.file = directory ? new JsonFile(path.join(directory,'browser-data.json')) : null;
    this.value = emptyData();
    this.pending = Promise.resolve();
  }
  async load() {
    if (this.file) {
      const raw = await this.file.read();
      if (raw && typeof raw === 'object') {
        for (const key of Object.keys(this.value)) if (Array.isArray(raw[key])) this.value[key] = raw[key];
        if (this.value.downloads.some(row=>row.state==='progressing')) {
          await this.change(d=>{for(const row of d.downloads)if(row.state==='progressing')row.state='interrupted';});
        }
      }
    }
  }
  change(fn) {
    const task = this.pending.then(async () => {
      const next = structuredClone(this.value);
      const result = fn(next);
      if (this.file) await this.file.write(next);
      this.value = next;
      return result;
    });
    this.pending = task.catch(() => {});
    return task;
  }
  visit(url,title) {
    return this.change(d => {
      d.history = [{url,title,at:Date.now()},...d.history.filter(row => row.url !== url)].slice(0,400);
    });
  }
  bookmark(url,title) {
    return this.change(d => {
      const old = d.bookmarks.some(row => row.url === url);
      if (!old && d.bookmarks.length >= 1000) throw new Error('书签已满，请先移除较早的条目。');
      d.bookmarks = old ? d.bookmarks.filter(row => row.url !== url) : [{url,title},...d.bookmarks];
    });
  }
  note(url,title,excerpt,body) {
    if (typeof body !== 'string' || !body.trim() || body.length > 2000) throw new Error('批注需要 1 至 2,000 个字符。');
    return this.change(d => {
      if (d.notes.length >= 600) throw new Error('批注已满，请先移除较早的条目。');
      d.notes.unshift({id:randomUUID(),url,title,excerpt:excerpt.slice(0,3000),body:body.trim(),at:Date.now()});
    });
  }
  site(origin,permission,allow) {
    if (!['geolocation','notifications','clipboard-sanitized-write'].includes(permission) || typeof allow !== 'boolean')
      throw new Error('未知的站点权限。');
    return this.change(d => {
      d.sites = d.sites.filter(row => row.origin !== origin || row.permission !== permission);
      if (allow) d.sites.push({origin,permission});
    });
  }
  allowed(origin,permission) { return this.value.sites.some(row => row.origin === origin && row.permission === permission); }
  download(record) {
    return this.change(d=>{d.downloads=[{...record},...d.downloads.filter(row=>row.id!==record.id)].slice(0,120);});
  }
  session(chatId,urls,current) {
    return this.change(d => {
      d.sessions = [{chatId,urls,current},...d.sessions.filter(row => row.chatId !== chatId)].slice(0,50);
    });
  }
}

module.exports = {BrowserData,emptyData,pageReference,webURL};
