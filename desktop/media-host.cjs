'use strict';

const kinds = new Set(['image','transcribe','realtime','speech','voices']);
const purposes = new Set(['devices','dictation','realtime']);
const origin = 'app://cognix';
const documentURL = origin+'/index.html';

class MediaHost {
  constructor({resolve,services,notify}) {
    this.resolve = resolve;
    this.services = services;
    this.notify = notify;
    this.microphones = new Map();
    this.jobs = new Map();
  }

  get busy() { return this.microphones.size > 0 || this.jobs.size > 0; }

  async requestMic(owner,purpose,token,confirm) {
    if (!purposes.has(purpose) || typeof token !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(token))
      throw new Error('无效的麦克风请求。');
    if (this.microphones.has(owner)) throw new Error('请先结束当前麦克风操作。');
    const grant = {token,purpose,allowed:false};
    this.microphones.set(owner,grant);
    try {
      const accepted = await confirm();
      if (this.microphones.get(owner) !== grant) return false;
      if (!accepted) {this.microphones.delete(owner);return false;}
      grant.allowed = true;
      return true;
    } catch (error) {
      this.releaseMic(owner,token);
      throw error;
    }
  }

  releaseMic(owner,token) {
    if (this.microphones.get(owner)?.token === token) this.microphones.delete(owner);
  }

  permits(owner,permission,requesting,details,checking) {
    if (owner == null || details?.isMainFrame === false ||
        ![documentURL,origin,origin+'/'].includes(requesting)) return false;
    if (permission === 'speaker-selection') return true;
    if (permission !== 'media' || !this.microphones.get(owner)?.allowed) return false;
    return checking ? details?.mediaType === 'audio' :
      Array.isArray(details?.mediaTypes) && details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio';
  }

  async run(entry,kind,request) {
    if (!kinds.has(kind) || !request || typeof request !== 'object') throw new Error('无效的媒体操作。');
    const key = entry.id+':'+kind;
    if (this.jobs.has(key)) throw new Error('此媒体操作仍在进行。');
    const controller = new AbortController();
    const signal = controller.signal;
    const job = {owner:entry.id,kind,controller,providerId:request.providerId};
    this.jobs.set(key,job);
    const operation = async () => {
      let connection;
      if (['image','transcribe','realtime'].includes(kind)) {
        if (!request.providerId || request.providerId.startsWith('chatgpt:'))
          throw new Error('请选择提供所需媒体 API 的供应商连接。');
        connection = await this.resolve(request.providerId,request.model,{dictation:kind === 'transcribe' && request.quick === true});
        if (!['openai-chat','openai-responses'].includes(connection.protocol) ||
            !connection.revision || request.providerRevision !== connection.revision)
          throw new Error('媒体连接或协议已变化，请重新选择。');
        if (kind === 'realtime') {
          const grant = this.microphones.get(entry.id);
          if (!grant?.allowed || grant.purpose !== 'realtime') throw new Error('请先允许本次语音会话使用麦克风。');
          grant.providerId = connection.id;
        }
      }
      signal.throwIfAborted();
      return this.services[kind](entry,request,connection,signal);
    };
    job.finished = operation();
    try {return await job.finished;}
    finally {this.jobs.delete(key);}
  }

  cancel(owner,kind) { this.jobs.get(owner+':'+kind)?.controller.abort(); }

  stop(owner) {
    this.microphones.delete(owner);
    this.notify(owner);
    const jobs = [...this.jobs.values()].filter(job => job.owner === owner);
    for (const job of jobs) job.controller.abort();
    return Promise.allSettled(jobs.map(job => job.finished));
  }

  stopProvider(id) {
    const owners = new Set();
    for (const [owner,mic] of this.microphones) if (mic.providerId === id) owners.add(owner);
    for (const job of this.jobs.values()) if (job.providerId === id) owners.add(job.owner);
    return Promise.all([...owners].map(owner => this.stop(owner)));
  }
}

module.exports = {MediaHost};
