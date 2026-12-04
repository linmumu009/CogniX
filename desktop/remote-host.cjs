'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID,timingSafeEqual} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {JsonFile} = require('./storage.cjs');
const {launchTurn,validateRun} = require('./bridge.cjs');
const {snapshot} = require('./remote-history.cjs');
const {accountLabel} = require('./backup-format.cjs');
const {RemoteError,encode,readJson,maxBody,maxPrompt,key,digest,isKey,isId,isRevision,permissions,text} = require('./remote-wire.cjs');

const activeStates = "('starting','running')";
const optionsDefault = {enabled:false,port:48627,harness:'codex',providerId:'',model:'',providerRevision:''};
const maxJobs = 1000;

class RemoteHost {
  constructor({directory,bridge,connectionFor,allowed,isSealed=()=>false}) {
    this.directory=directory;this.bridge=bridge;this.connectionFor=connectionFor;this.allowed=allowed;
    this.isSealed=isSealed;
    this.prefsFile=new JsonFile(path.join(directory,'host.json'));
    this.options={...optionsDefault};this.jobs=new Map();this.pending=Promise.resolve();
  }

  async init({listen=true}={}) {
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});
    this.db = new DatabaseSync(path.join(this.directory,'host.sqlite'));
    this.db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS identity(id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,label TEXT NOT NULL, token TEXT NOT NULL UNIQUE, paired INTEGER NOT NULL,
        can_run INTEGER NOT NULL, can_sync INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, device TEXT NOT NULL, prompt TEXT NOT NULL,
        prompt_digest TEXT NOT NULL, status TEXT NOT NULL, harness TEXT NOT NULL, model TEXT NOT NULL,
        answer TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, finished INTEGER);
      CREATE INDEX IF NOT EXISTS device_jobs ON jobs(device,created DESC);
      CREATE TABLE IF NOT EXISTS history(id TEXT PRIMARY KEY, title TEXT NOT NULL, revision TEXT NOT NULL, body TEXT NOT NULL, modified INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS single_identity BEFORE INSERT ON identity WHEN (SELECT count(*) FROM identity) > 0
        BEGIN SELECT raise(ABORT,'host identity exists'); END;`);
    this.id = this.db.prepare('SELECT id FROM identity').get()?.id;
    if (!this.id) {this.id=randomUUID();this.db.prepare('INSERT INTO identity VALUES(?)').run(this.id);}
    this.db.prepare(`UPDATE jobs SET status='interrupted', error='主机重启，旧运行已中断。', finished=? WHERE status IN ${activeStates}`).run(Date.now());
    this.options = {...optionsDefault,...await this.prefsFile.read()};
    if (listen) await this.resume();
  }

  async resume() {
    if (this.options.enabled && this.allowed() && !this.server) {
      try {await this.listen(this.options.port);} catch {this.startError='主机端口无法监听，请检查端口并重新启用。';}
    }
  }

  config(input) {
    const work = this.pending.then(() => this.configure(input));
    this.pending = work.catch(() => {});
    return work;
  }

  async configure(input) {
    if (input?.enabled === false) {
      await this.suspend();
      const next={...this.options,enabled:false};
      await this.prefsFile.write(next);this.options=next;return this.info();
    }
    if (!this.allowed() || input?.enabled !== true || !Number.isInteger(input.port) || input.port<1024 || input.port>65535)
      throw new Error('请先开启聊天历史，并输入 1024 至 65535 的主机端口。');
    if (this.jobs.size) throw new Error('请等待当前远程任务完成再修改主机配置。');
    const next={enabled:true,port:input.port,harness:input.harness, model:input.model || '',
      providerId:input.providerId || '',providerRevision:input.providerRevision || ''};
    validateRun({...next,runId:'route-check',prompt:'检查'});
    const connection = await this.connectionFor(next);
    if (connection) next.providerRevision=connection.revision;
    if (!this.allowed() || this.jobs.size) throw new Error('当前无法更新主机配置。');
    const oldPort=this.options.port;
    const prior=Boolean(this.server);
    if (prior && oldPort !== next.port) await this.suspend();
    try {
      if (!this.server) await this.listen(next.port);
      await this.prefsFile.write(next);
      this.options=next;this.startError='';
    } catch {
      if (!prior || oldPort !== next.port) {
        await this.suspend();
        if (prior && this.allowed()) await this.listen(oldPort).catch(() => {});
      }
      throw new Error('无法启用主机，请检查端口占用与存储权限。');
    }
    return this.info();
  }

  async listen(port) {
    const server=http.createServer({requestTimeout:30000,headersTimeout:10000,maxHeaderSize:8192},(req,res) => {
      void this.accept(req,res);
    });
    server.maxConnections=20;
    await new Promise((resolve,reject) => {
      server.once('error',reject);
      server.listen(port,'127.0.0.1',() => {server.removeListener('error',reject);resolve();});
    });
    server.on('error',() => {this.startError='主机监听遇到错误。';});
    this.server=server;
  }

  info() {
    return {online:Boolean(this.server),...this.options,error:this.startError || '',
      devices:this.db.prepare('SELECT id,label,paired,can_run AS run,can_sync AS history FROM devices ORDER BY paired DESC').all(),
      jobs:this.db.prepare('SELECT id,device,status,harness,model,created,finished FROM jobs ORDER BY created DESC LIMIT 80').all(),
      history:this.historyList()};
  }

  issue(input) {
    if (!this.server || !this.allowed()) throw new Error('请先启用此主机。');
    const token=key(),expires=Date.now()+300000;
    this.invite={hash:digest(token),expires,access:permissions(input)};
    return {token,expires,address:`http://127.0.0.1:${this.options.port}`};
  }

  async revoke(id) {
    if (!isId(id)) throw new Error('设备编号无效。');
    this.db.prepare('DELETE FROM devices WHERE id=?').run(id);
    await Promise.all([...this.jobs.values()].filter(job => job.device === id).map(job => this.stopJob(job)));
    return this.info();
  }

  removeHistory(id) {
    if (!isId(id)) throw new Error('聊天编号无效。');
    this.forgetChat(id);
    return this.info();
  }
  forgetChat(id) {
    this.db.prepare('DELETE FROM history WHERE id=?').run(id);
  }

  removeJob(id) {
    if (!isId(id) || this.jobs.has(id)) throw new Error('请先结束此任务。');
    this.db.prepare('DELETE FROM jobs WHERE id=?').run(id);
    return this.info();
  }

  async clear(scope) {
    await this.suspend();
    this.db.exec(`BEGIN; DELETE FROM jobs; DELETE FROM history; ${scope==='all-content' ? 'DELETE FROM devices;' : ''} COMMIT;`);
    const next={...this.options,enabled:false};
    await this.prefsFile.write(next);this.options=next;
    return this.info();
  }

  async suspend() {
    const server=this.server;
    this.server=null;this.invite=null;
    const closed=server && new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
    await Promise.all([closed,...[...this.jobs.values()].map(job => this.stopJob(job))]);
  }

  async close() {await this.pending;await this.suspend();this.db.close();}

  async accept(req,res) {
    try {
      if (!this.server || !this.options.enabled || !this.allowed()) throw new RemoteError(503,'主机暂未开放远程服务。');
      if (req.headers.origin || req.headers['sec-fetch-site']) throw new RemoteError(403,'请在 CogniX 桌面端连接。');
      const parts=req.url?.match(/^\/cognix\/v1\/(pair|status|jobs|history)(?:\/([A-Za-z0-9_.:-]{1,200}))?(?:\/(cancel))?$/);
      if (!parts) throw new RemoteError(404,'未找到远程接口。');
      const [,section,id,action]=parts;
      const authenticate = () => {
        if (!this.server || !this.allowed()) throw new RemoteError(503,'主机暂未开放远程服务。');
        return this.device(req);
      };
      if (section !== 'pair') authenticate();
      let input;
      if (req.method === 'POST' || req.method === 'PUT') {
        if (req.headers['content-type'] !== 'application/json') throw new RemoteError(415,'需要 JSON 请求。');
        const limit=section === 'history' ? maxBody : 256000;
        if (Number(req.headers['content-length']) > limit) throw new RemoteError(413,'请求超出大小限制。');
        input=await readJson(req,limit);
      }
      if (!this.server || !this.allowed()) throw new RemoteError(503,'主机暂未开放远程服务。');
      const result=section==='pair' && req.method==='POST' && !action && [undefined,'preview'].includes(id) ?
        this.pair(input,id==='preview') : await this.route(authenticate(),req.method,section,id,action,input);
      this.send(res,200,result);
    } catch (error) {
      this.send(res,error instanceof RemoteError ? error.status : 500,
        {error:error instanceof RemoteError ? error.message : '主机未能完成请求。'});
    }
  }

  send(res,status,payload) {
    if (res.destroyed || res.headersSent) return;
    const bytes=encode(payload);
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':bytes.length,
      'Cache-Control':'no-store','Connection':'close','X-Content-Type-Options':'nosniff','X-Cognix-Host':this.id});
    res.end(bytes);
  }

  pair(input,preview) {
    const invite=this.invite;
    if (!isKey(input?.code) || !invite || invite.expires < Date.now() ||
        !timingSafeEqual(Buffer.from(invite.hash),Buffer.from(digest(input.code))))
      throw new RemoteError(403,'配对码错误、已使用或已过期。');
    if (preview) return {hostId:this.id,access:invite.access};
    const access=permissions(input.access);
    if (input.hostId!==this.id || (access.run && !invite.access.run) || (access.history && !invite.access.history))
      throw new RemoteError(403,'权限或主机身份与预览不符，请重新预览。');
    const label=text(input.label,80,'设备名称');
    if (this.db.prepare('SELECT count(*) AS n FROM devices').get().n>=32) throw new RemoteError(409,'主机已达到设备数上限。');
    const id=randomUUID(),token=key();
    this.db.prepare('INSERT INTO devices VALUES(?,?,?,?,?,?)').run(id,label,digest(token),Date.now(),Number(access.run),Number(access.history));
    this.invite=null;
    return {hostId:this.id,deviceId:id,token,access};
  }

  device(req) {
    const value=req.headers.authorization || '';
    const token=value.startsWith('Bearer ') ? value.slice(7) : '';
    const device=isKey(token) && req.headers['x-cognix-host'] === this.id && this.db.prepare('SELECT id,can_run,can_sync FROM devices WHERE token=?').get(digest(token));
    if (!device) throw new RemoteError(403,'此设备的配对无效或已撤销。');
    return device;
  }

  async route(device,method,section,id,action,input) {
    const access={run:Boolean(device.can_run),history:Boolean(device.can_sync)};
    if (section==='status' && method==='GET' && !id) {
      return {hostId:this.id,access,...(access.run ? {harness:this.options.harness,model:this.options.model} : {})};
    }
    if (section==='jobs') {
      if (!access.run) throw new RemoteError(403,'该设备没有远程执行权限。');
      if (!id && method==='GET') return this.db.prepare(`SELECT id,status,harness,model,created,finished,error
        FROM jobs WHERE device=? ORDER BY created DESC LIMIT 80`).all(device.id);
      if (isId(id) && method==='PUT' && !action) return this.submit(device.id,id,input);
      if (isId(id) && method==='GET' && !action) return this.job(device.id,id);
      if (isId(id) && method==='POST' && action==='cancel') {
        this.job(device.id,id);
        if (this.jobs.has(id)) await this.stopJob(this.jobs.get(id));
        return this.job(device.id,id);
      }
    }
    if (section==='history' && !action) {
      if (!access.history) throw new RemoteError(403,'该设备没有同步历史的读写权限。');
      if (!id && method==='GET') return this.historyList();
      if (isId(id) && method==='GET') return this.history(id);
      if (isId(id) && method==='PUT') return this.putHistory(id,input);
    }
    throw new RemoteError(404,'未找到远程接口。');
  }

  historyList() {
    return this.db.prepare('SELECT id,title,revision,modified FROM history ORDER BY modified DESC LIMIT 300').all()
      .filter(row=>!this.isSealed(row.id));
  }
  history(id) {
    if (this.isSealed(id)) throw new RemoteError(404,'主机没有此同步对话。');
    const row=this.db.prepare('SELECT revision,body FROM history WHERE id=?').get(id);
    if (!row) throw new RemoteError(404,'主机没有此同步对话。');
    const value = JSON.parse(row.body);
    if (value.chat.messages.some(accountLabel)) {
      const sanitized = snapshot(value,id);
      this.db.prepare('UPDATE history SET revision=?, body=? WHERE id=? AND revision=?')
        .run(sanitized.revision,encode(sanitized.value).toString(),id,row.revision);
      return sanitized;
    }
    return {revision:row.revision,value};
  }

  putHistory(id,input) {
    if (this.isSealed(id)) throw new RemoteError(403,'锁定聊天不能参与同步。');
    if (input?.expected !== null && !isRevision(input?.expected)) throw new RemoteError(400,'同步版本无效。');
    const current=this.db.prepare('SELECT revision FROM history WHERE id=?').get(id);
    if ((current?.revision || null) !== input.expected) throw new RemoteError(409,'主机对话已更新，请重新同步。');
    const {revision,value}=snapshot(input.value,id);
    const body=encode(value).toString();
    encode({revision,value}); // The same record must also fit a download.
    if (revision!==current?.revision) {
      const {bytes,count}=this.db.prepare('SELECT coalesce(sum(length(cast(body as blob))),0) AS bytes,count(*) AS count FROM history WHERE id<>?').get(id);
      if (count>=300 || bytes+Buffer.byteLength(body)>256*1024*1024) throw new RemoteError(409,'主机同步存储已满。');
      this.db.prepare(`INSERT INTO history VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        title=excluded.title,revision=excluded.revision,body=excluded.body,modified=excluded.modified`)
        .run(id,value.chat.title.slice(0,200),revision,body,Date.now());
    }
    return {revision};
  }

  job(device,id) {
    const row=this.db.prepare('SELECT id,prompt,status,harness,model,answer,error,created,finished FROM jobs WHERE device=? AND id=?').get(device,id);
    if (!row) throw new RemoteError(404,'找不到此设备的任务。');
    return row;
  }

  submit(device,id,input) {
    const prompt=text(input?.prompt,maxPrompt,'任务文字');
    const hash=digest(prompt);
    const old=this.db.prepare('SELECT device,prompt_digest FROM jobs WHERE id=?').get(id);
    if (old) {
      if (old.device!==device || old.prompt_digest!==hash) throw new RemoteError(409,'任务编号冲突。');
      return this.job(device,id);
    }
    if (this.jobs.size>=2) throw new RemoteError(409,'主机有两项任务正在运行，请稍后重试。');
    if (this.db.prepare('SELECT count(*) AS n FROM jobs').get().n>=maxJobs)
      throw new RemoteError(409,'主机任务记录已满，请由主机管理历史。');
    const route={...this.options};
    this.db.prepare(`INSERT INTO jobs(id,device,prompt,prompt_digest,status,harness,model,created)
      VALUES(?,?,?,?,'starting',?,?,?)`).run(id,device,prompt,hash,route.harness,route.model,Date.now());
    const job={id,device,cancelled:false,answer:''};
    this.jobs.set(id,job);
    job.closed=this.execute(job,route,prompt).catch(error => console.warn('远程任务记录未能保存：',error.message))
      .finally(() => this.jobs.delete(id));
    return this.job(device,id);
  }

  async execute(job,route,prompt) {
    let result='failed',error='主机的智能体未能完成。请在主机核对模型连接与 CLI。';
    const timer=setTimeout(() => {job.expired=true;void this.stopJob(job).catch(() => {});},15*60*1000);
    try {
      const request={...route,runId:job.id,prompt,...(route.harness==='codex' ? {researchMode:'disabled'} : {})};
      const workspaceName=digest('job:'+job.id);
      const cwd=path.join(this.directory,'workspaces',workspaceName);
      await fs.mkdir(cwd,{recursive:true,mode:0o700});
      const ready=await fs.realpath(cwd);
      if (path.relative(await fs.realpath(this.directory),ready)!==path.join('workspaces',workspaceName)) throw new Error('Invalid work directory');
      const connection=await this.connectionFor(request);
      if (job.cancelled) return;
      this.db.prepare("UPDATE jobs SET status='running' WHERE id=?").run(job.id);
      let terminal;
      job.child=launchTurn(this.bridge(),request,ready,event => {
        if (event.type==='delta' && job.answer.length<256000) {
          job.answer=(job.answer+String(event.text)).slice(0,256000);
          try {this.db.prepare(`UPDATE jobs SET answer=? WHERE id=? AND status='running'`).run(job.answer,job.id);}
          catch { /* The final write below can still save the complete reply. */ }
        }
        if (['done','error','cancelled'].includes(event.type)) terminal=event.type;
      },connection);
      await job.child.closed;
      if (terminal === 'done' && job.answer.trim()) {result='done';error='';}
    } catch { /* The remote response omits raw host and CLI diagnostics. */ }
    finally {
      clearTimeout(timer);
      if (job.cancelled) {result=job.expired ? 'failed' : 'cancelled';error=job.expired ? '运行超过 15 分钟。' : '任务已停止。';}
      this.db.prepare('UPDATE jobs SET status=?,error=?,answer=?,finished=? WHERE id=?').run(result,error,job.answer,Date.now(),job.id);
    }
  }

  async stopJob(job) {
    job.cancelled=true;
    await job.child?.stop();
    await job.closed;
  }
}

module.exports = {RemoteHost};
