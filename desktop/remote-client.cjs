'use strict';

const {randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');
const {snapshot,localSnapshot,applyHistory,write} = require('./remote-history.cjs');
const {call,endpoint,permissions,text,isKey,isId,isRevision,digest,harnesses,maxPrompt,RemoteError} = require('./remote-wire.cjs');

const jobStates=['starting','running','done','failed','cancelled','interrupted'];
const finished=state => !['starting','running'].includes(state);

function checkJob(row,details=false) {
  if (!isId(row?.id) || !harnesses.includes(row.harness) || !jobStates.includes(row.status) ||
      !Number.isSafeInteger(row.created) || (row.finished != null && !Number.isSafeInteger(row.finished)))
    throw new Error('主机返回了无效的任务记录。');
  return {id:row.id,harness:row.harness,status:row.status,model:String(row.model || '').slice(0,256),
    created:row.created,finished:row.finished,error:String(row.error || '').slice(0,500),
    ...(details ? {prompt:text(row.prompt,maxPrompt,'任务文字'),answer:String(row.answer || '').slice(0,256000)} : {})};
}

class RemoteClient {
  constructor(filename,secure,shared,allowed) {
    this.file=new JsonFile(filename);this.secure=secure;this.shared=shared;this.allowed=allowed;
    this.pending=Promise.resolve();this.syncing=new Set();
    this.links=new Map();
  }

  async init() {this.rows=await this.file.read() || [];}

  update(change) {
    const task=this.pending.then(async () => {
      const next=await change(this.rows);
      await this.file.write(next);this.rows=next;
      return this.list();
    });
    this.pending=task.catch(() => {});
    return task;
  }

  list() {return this.rows.map(({secret,...publicRow})=>publicRow);}
  clear() {this.abortAll();return this.update(()=>[]);}

  link(id) {
    if (!this.links.has(id)) this.links.set(id,new AbortController());
    return this.links.get(id).signal;
  }

  disconnect(id) {
    this.links.get(id)?.abort();
    const next=new AbortController();next.abort();this.links.set(id,next);
  }

  abortAll() {
    for (const link of this.links.values()) link.abort();
    this.links.clear();
  }

  row(id) {
    const row=this.rows.find(item => item.id===id);
    if (!row) throw new Error('找不到此配对主机。');
    return row;
  }

  check() {if (!this.allowed()) throw new Error('请先开启聊天历史。');}

  async preview(input) {
    this.check();
    const address=endpoint(input?.address);
    if (!isKey(input.code)) throw new Error('请输入主机生成的一次性配对码。');
    const response=await call(address,'/pair/preview',null,{method:'POST',body:{code:input.code}});
    if (!isId(response?.hostId)) throw new Error('未识别到 CogniX 主机。');
    return {address,hostId:response.hostId,access:permissions(response.access)};
  }

  pair(input) {
    return this.update(async rows => {
      this.check();
      if (!this.secure.isEncryptionAvailable()) throw new Error('系统凭据加密不可用。');
      if (rows.length>=32) throw new Error('请先移除不再使用的主机。');
      const address=endpoint(input?.address),label=text(input?.label,80,'主机名称');
      const device=text(input?.device,80,'此设备名称');
      const type=['device','cloud'].includes(input.type) ? input.type : 'device';
      if (rows.some(row => row.address===address)) throw new Error('此地址已配对，可先移除旧连接。');
      if (!isKey(input.code) || !isId(input.hostId)) throw new Error('请先预览配对权限。');
      const access=permissions(input.access);
      const remote=await call(address,'/pair',null,{method:'POST',body:{label:device,code:input.code,hostId:input.hostId,access}});
      if (remote?.hostId!==input.hostId || !isId(remote.deviceId) || !isKey(remote.token) ||
          remote.access?.run!==access.run || remote.access?.history!==access.history) throw new Error('配对响应无效。');
      const secret=this.secure.encryptString(remote.token).toString('base64');
      return [...rows,{id:randomUUID(),address,label,type,hostId:remote.hostId,deviceId:remote.deviceId,access,secret,connected:true}];
    });
  }

  change(id,action) {
    this.row(id);
    if (['disconnect','remove'].includes(action)) this.disconnect(id);
    const barrier=this.links.get(id);
    const change=this.update(async rows => {
      const peer=this.row(id);
      if (action==='reconnect') {
        this.check();await this.request(peer,'/status',{},true);
        return rows.map(row => row.id===id ? {...row,connected:true} : row);
      }
      if (action==='disconnect') return rows.map(row => row.id===id ? {...row,connected:false} : row);
      if (action==='remove') return rows.filter(row => row.id!==id);
      throw new Error('未知的设备操作。');
    });
    return change.then(result=>{
      if (action==='reconnect' && this.links.get(id)===barrier) this.links.delete(id);
      return result;
    },error=>{
      if (['disconnect','remove'].includes(action) && this.links.get(id)===barrier) this.links.delete(id);
      throw error;
    });
  }

  assertLink(peer,signal) {
    this.check();
    if (!this.row(peer.id).connected || signal?.aborted) throw new Error('此主机已主动断开，请重新连接。');
  }

  async request(peer,route,opts,forced=false) {
    const signal=forced ? undefined : opts?.signal || this.link(peer.id);
    if (forced) this.check();else this.assertLink(peer,signal);
    let token;
    try {token=this.secure.decryptString(Buffer.from(peer.secret,'base64'));}
    catch {throw new Error('无法解密配对凭据，请移除后重新配对。');}
    let payload;
    try {payload=await call(peer.address,route,token,{...opts,hostId:peer.hostId,signal});}
    finally {if (forced) this.check();else this.assertLink(peer,signal);}
    return payload;
  }

  async status(id) {
    const row=this.row(id),data=await this.request(row,'/status');
    if (data?.hostId!==row.hostId || (data.access?.run && !harnesses.includes(data.harness))) throw new Error('主机状态响应无效。');
    return {access:permissions(data.access),harness:data.harness,model:String(data.model || '').slice(0,256)};
  }

  async jobs(id) {
    const rows=await this.request(this.row(id),'/jobs');
    if (!Array.isArray(rows) || rows.length>80) throw new Error('主机任务列表无效。');
    return rows.map(row=>checkJob(row));
  }

  async job(id,jobId,action='get',prompt) {
    if (!isId(jobId)) throw new Error('任务编号无效。');
    const row=this.row(id),url='/jobs/'+jobId;
    if (action==='send') return checkJob(await this.request(row,url,{method:'PUT',body:{prompt:text(prompt,maxPrompt,'任务文字')}}),true);
    if (action==='cancel') return checkJob(await this.request(row,url+'/cancel',{method:'POST',body:{}}),true);
    if (action==='get') return checkJob(await this.request(row,url),true);
    if (action==='import') {
      const signal=this.link(id);
      return this.importJob(row,checkJob(await this.request(row,url,{signal}),true),signal);
    }
    throw new Error('未知的任务操作。');
  }

  async importJob(peer,job,signal) {
    if (!finished(job.status)) throw new Error('等待主机完成后再保存到本机。');
    const id='remote-run-'+digest(peer.hostId+':'+job.id).slice(0,48);
    return this.shared.enqueue(async () => {
      this.assertLink(peer,signal);
      const existing=this.shared.current.chats.find(row=>row.id===id);
      if (existing?.sealed) throw new Error('请先解锁此聊天。');
      if (existing) return id;
      const user={id:randomUUID(),role:'user',parentId:null,text:job.prompt};
      const answer={id:randomUUID(),role:'assistant',parentId:user.id,text:job.answer,harness:job.harness,
        status:job.status==='done' ? 'done' : job.status==='failed' ? 'error' : 'cancelled',
        note:job.error,model:job.model,providerName:peer.label,remoteHostLabel:peer.label,
        startedAt:job.created,finishedAt:job.finished || job.created};
      await write(this.shared,{id,title:'远程任务 · '+job.prompt.replace(/\s+/g,' ').slice(0,40),draft:'',cwd:'',model:'',
        harness:job.harness,scene:'codex',projectId:null,updated:Date.now(),messages:[user,answer],headId:answer.id});
      return id;
    });
  }

  async historyList(peerId) {
    const rows=await this.request(this.row(peerId),'/history');
    if (!Array.isArray(rows) || rows.length>300 || rows.some(row=>!isId(row?.id) || typeof row.title!=='string' ||
        !isRevision(row.revision) || !Number.isSafeInteger(row.modified))) throw new Error('主机历史列表无效。');
    return rows.map(({id,title,revision,modified})=>({id,title:title.slice(0,200),revision,modified}));
  }

  async getHistory(peer,id,signal) {
    if (!isId(id)) throw new Error('聊天编号无效。');
    try {
      const raw=await this.request(peer,'/history/'+id,{signal});
      const normalized=snapshot(raw?.value,id);
      if (normalized.revision!==raw.revision) throw new Error('主机聊天版本校验失败。');
      return normalized;
    } catch(error) {if (error.status===404) return null;throw error;}
  }

  async importHistory(peerId,id) {
    const peer=this.row(peerId);
    const signal=this.link(peerId);
    const guard=()=>this.assertLink(peer,signal);
    if ((await this.shared.read()).chats.some(c=>c.id===id && c.sealed)) throw new Error('锁定聊天不能参与同步。');
    const remote=await this.getHistory(peer,id,signal);
    if (!remote) throw new Error('主机已移除此对话。');
    const existing=(await this.shared.read()).chats.find(c=>c.remoteBinding?.hostId===peer.hostId && c.remoteBinding?.remoteId===id);
    guard();
    if (existing) return this.sync(peerId,existing.id);
    return {kind:'pulled',chatId:await applyHistory(this.shared,{hostId:peer.hostId,id,remote,guard})};
  }

  async sync(peerId,chatId,resolve) {
    this.check();
    if (this.syncing.has(chatId)) throw new Error('此对话正在同步。');
    this.syncing.add(chatId);
    try {return await this.syncBound(this.row(peerId),chatId,resolve);}
    finally {this.syncing.delete(chatId);}
  }

  async syncBound(peer,chatId,resolve) {
    const signal=this.link(peer.id);
    const guard=()=>this.assertLink(peer,signal);
    guard();
    const local=await localSnapshot(this.shared,chatId);
    const {id,binding}=local;
    if (binding && binding.hostId!==peer.hostId) throw new Error('此对话已绑定另一台主机，请切换到原主机再同步。');
    const head=await this.getHistory(peer,id,signal);
    const base=binding?.revision;
    const update=(remote,conflict=false)=>applyHistory(this.shared,{hostId:peer.hostId,id,expected:local.raw,localId:chatId,
      localWire:local.value.chat,remote,conflict,guard});
    if (binding && !head) throw new Error('这段对话已从主机移除，本机副本仍在。');
    if (head?.revision===local.revision) {
      await update({revision:local.revision});return {kind:'same',chatId};
    }
    if (base===local.revision && !resolve) return {kind:'pulled',chatId:await update(head)};
    if (head && head.revision!==base) {
      const copyId=await update(head,true);
      if (!resolve) return {kind:'conflict',chatId:copyId,originalId:chatId,localRevision:local.revision,remoteRevision:head.revision};
      if (resolve.localRevision!==local.revision || resolve.remoteRevision!==head.revision)
        throw new Error('同步冲突的版本已变化，请重新比较。');
    } else if (resolve) throw new Error('同步冲突已变化，请重新比较。');
    guard();
    if (this.shared.current.chats.find(c=>c.id===chatId)?.sealed) throw new Error('锁定聊天不能参与同步。');
    const pushed=await this.request(peer,'/history/'+id,{method:'PUT',signal,
      body:{expected:head?.revision || null,value:local.value}});
    if (pushed?.revision!==local.revision) throw new RemoteError(502,'主机未确认已上传的版本。');
    await update({revision:local.revision});
    return {kind:'pushed',chatId};
  }
}

module.exports = {RemoteClient};
