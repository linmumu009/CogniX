'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {JsonFile} = require('./storage.cjs');
const {digest,key,isKey,isId,endpoint,readJson,encode} = require('./remote-wire.cjs');
const {apiPath,linkPath,roles,maxText,snapshot,makeLink,fail,string} = require('./collaboration-wire.cjs');

const settings = {enabled:false,port:48629,name:'CogniX 协作工作区',address:'',allowLinks:false,allowInvites:true,allowPresets:true};
const accessRoles = ['view','chat','edit'];
const fileHeaders = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"};

class CollaborationHost {
  constructor(directory,allowed) {
    this.directory=directory;this.allowed=allowed;this.prefs=new JsonFile(path.join(directory,'config.json'));
    this.options={...settings};this.pending=Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(path.join(this.directory,'workspace.sqlite'));
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS workspace (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS member (id TEXT PRIMARY KEY, secret TEXT UNIQUE NOT NULL, name TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS object (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
        parent TEXT REFERENCES object(id) ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 1,
        policyRevision INTEGER NOT NULL DEFAULT 1, publicKey TEXT, note TEXT NOT NULL DEFAULT '', source TEXT REFERENCES object(id) ON DELETE SET NULL);
      CREATE TABLE IF NOT EXISTS grant_role (object TEXT REFERENCES object(id) ON DELETE CASCADE,
        member TEXT REFERENCES member(id), role TEXT NOT NULL, PRIMARY KEY (object,member));
      CREATE TABLE IF NOT EXISTS invite (id TEXT PRIMARY KEY, object TEXT REFERENCES object(id) ON DELETE CASCADE, secret TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL, target TEXT REFERENCES member(id), expires INTEGER NOT NULL, claimed TEXT REFERENCES member(id));
      CREATE TABLE IF NOT EXISTS comment (id TEXT PRIMARY KEY, object TEXT REFERENCES object(id) ON DELETE CASCADE,
        author TEXT, name TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL);`);
    this.db.prepare('INSERT OR IGNORE INTO workspace VALUES (1,?)').run(randomUUID());
    this.id=this.db.prepare('SELECT id FROM workspace WHERE singleton=1').get().id;
    this.options={...settings,...await this.prefs.read()};
    this.enforcePolicy(this.options);
    this.assets=new Map(await Promise.all([['','collaboration-view.html','text/html; charset=utf-8'],
      ['/app.js','collaboration-view.js','text/javascript; charset=utf-8'],['/style.css','collaboration-view.css','text/css; charset=utf-8']]
      .map(async ([url,name,type])=>[linkPath+url,{body:await fs.readFile(path.join(__dirname,name)),type}])));
  }

  transaction(operation) {
    this.db.exec('BEGIN IMMEDIATE');
    try {const result=operation();this.db.exec('COMMIT');return result;}
    catch (error) {this.db.exec('ROLLBACK');throw error;}
  }

  config(input) {
    const work=this.pending.then(async () => {
      if (!this.allowed()) fail(409,'聊天历史已关闭或正在维护。');
      const port=input?.port;
      if (!Number.isInteger(port) || port<1024 || port>65535) fail(400,'请输入 1024 至 65535 的协作端口。');
      const next={enabled:input.enabled===true,port,name:string(input.name,80).trim(),
        address:input.address ? endpoint(input.address) : '',allowLinks:input.allowLinks===true,
        allowInvites:input.allowInvites===true,allowPresets:input.allowPresets===true};
      const old=this.options,wasOnline=Boolean(this.server);
      if (wasOnline && old.port!==port) await this.suspend();
      try {
        if (next.enabled && !this.server) await this.listen(port);
        await this.prefs.write(next);
        this.enforcePolicy(next);
        this.options=next;this.error='';
        if (!next.enabled) await this.suspend();
      } catch (error) {
        if (!wasOnline || old.port!==port) {
          await this.suspend();
          if (wasOnline && this.allowed()) await this.listen(old.port).catch(()=>{});
        }
        throw error;
      }
      return this.info();
    });
    this.pending=work.catch(()=>{});return work;
  }

  async resume() {
    if (this.options.enabled && !this.server && this.allowed()) {
      try {await this.listen(this.options.port);this.error='';}
      catch {this.error='协作端口无法监听，请检查端口或重新启用。';}
    }
  }

  enforcePolicy(options) {
    this.transaction(()=>{
      if (!options.allowLinks) this.db.prepare('UPDATE object SET publicKey=NULL WHERE publicKey IS NOT NULL').run();
      if (!options.allowInvites) this.db.prepare('DELETE FROM invite').run();
    });
  }

  async listen(port) {
    const server=http.createServer({requestTimeout:20000,headersTimeout:10000,maxHeaderSize:8192},(req,res)=>void this.accept(req,res));
    server.maxConnections=32;
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});
    }).catch(()=>fail(409,'无法监听协作端口，请检查端口是否已占用。'));
    server.on('error',()=>{this.error='协作监听遇到错误。';});
    this.server=server;
  }

  async suspend() {
    const server=this.server;
    if (!server) return;
    this.server=null;
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  }

  async close() {await this.pending;await this.suspend();this.db.close();}

  clear(all) {
    return this.transaction(()=>{
      if (all) this.db.exec('DELETE FROM object; DELETE FROM invite; DELETE FROM member;');
      else this.db.exec("DELETE FROM object WHERE kind IN ('answer','chat','task','artifact');");
    });
  }

  get address() {return this.options.address || `http://127.0.0.1:${this.options.port}`;}

  info() {
    return {id:this.id,online:Boolean(this.server),policy:this.options,address:this.address,error:this.error || '',
      objects:this.db.prepare('SELECT id,kind,title,parent,publicKey IS NOT NULL AS linked FROM object ORDER BY rowid DESC').all(),
      members:this.db.prepare('SELECT id,name FROM member WHERE removed=0 ORDER BY rowid').all()};
  }

  row(id,owner=false) {
    const row=isId(id) && this.db.prepare('SELECT * FROM object WHERE id=?').get(id);
    if (!row || (!owner && row.kind==='preset' && !this.options.allowPresets)) fail(404,'找不到此共享对象，或它已被撤销。');
    return row;
  }

  publish(raw,parent,source) {
    if (!this.allowed() || !this.server) fail(409,'请先启用协作主机。');
    const body=snapshot(raw);
    if (body.kind==='preset' && !this.options.allowPresets) fail(403,'团队策略已限制发布和访问助手预设。');
    if (parent && (body.kind==='project' || this.row(parent).kind!=='project')) fail(400,'请选择已有的共享项目。');
    if (source) this.row(source);
    if (this.db.prepare('SELECT count(*) AS count FROM object').get().count>=600)
      fail(409,'共享对象已达到 600 个，请先清理。');
    const content=JSON.stringify(body),id=randomUUID();
    this.checkQuota(Buffer.byteLength(content));
    this.db.prepare('INSERT INTO object(id,kind,title,body,parent,source) VALUES(?,?,?,?,?,?)')
      .run(id,body.kind,body.title,content,parent || null,source || null);
    return this.describe(this.row(id),{owner:true});
  }

  checkQuota(addition) {
    const {bytes}=this.db.prepare('SELECT coalesce(sum(length(CAST(body AS BLOB))),0) AS bytes FROM object').get();
    if (bytes+addition>128*1024*1024) fail(409,'协作工作区内容已超过 128 MiB，请先清理。');
  }

  member(id) {
    const row=isId(id) && this.db.prepare('SELECT id,name FROM member WHERE id=? AND removed=0').get(id);
    if (!row) fail(404,'此成员已移除或不存在。');
    return row;
  }

  actor(token) {
    if (!isKey(token)) return null;
    return this.db.prepare('SELECT id,name FROM member WHERE secret=? AND removed=0').get(digest(token)) || null;
  }

  resolve(row,actor,view) {
    if (actor?.owner) return 'owner';
    if (actor?.id) {
      const exact=this.db.prepare('SELECT role FROM grant_role WHERE object=? AND member=?').get(row.id,actor.id);
      if (exact) return exact.role;
      const inherited=row.parent && this.db.prepare('SELECT role FROM grant_role WHERE object=? AND member=?').get(row.parent,actor.id);
      if (inherited) return inherited.role;
    }
    if (this.options.allowLinks && isKey(view) && row.publicKey===digest(view)) return 'view';
    return 'deny';
  }

  authorize(row,actor,view,needed) {
    const role=this.resolve(row,actor,view);
    if (role==='deny') fail(404,'此共享对象已撤销或当前身份无权访问。');
    if (roles[role]<roles[needed]) fail(403,'当前角色没有此操作权限。');
    return role;
  }

  related(row,actor) {
    const rows=this.db.prepare('SELECT id,title,kind,parent,publicKey FROM object WHERE parent=? OR id=? OR id=? ORDER BY rowid DESC')
      .all(row.id,row.parent,row.source);
    return rows.filter(candidate => (candidate.kind!=='preset' || this.options.allowPresets) && this.resolve(candidate,actor)!=='deny')
      .map(({id,title,kind})=>({id,title,kind,source:row.source===id}));
  }

  describe(row,actor,view) {
    const role=this.authorize(row,actor,view,'view');
    const isMember=actor && this.resolve(row,actor)!=='deny';
    return {id:row.id,role,workspace:this.options.name,revision:row.revision,content:JSON.parse(row.body),note:isMember ? row.note : '',
      related:this.related(row,actor),link:actor?.owner ? makeLink(this.address,'open',{host:this.id,id:row.id}) : undefined,
      comments:isMember ? this.db.prepare('SELECT id,name,text,created,author AS owner FROM comment WHERE object=? ORDER BY rowid').all(row.id)
        .map(({owner,...comment})=>({...comment,canRemove:Boolean(actor?.owner || actor?.id && actor.id===owner && roles[role]>=roles.chat)})) : []};
  }

  local(action,input={}) {
    const owner={owner:true};
    if (action==='configure') return this.config(input);
    if (!this.allowed()) fail(409,'聊天历史已关闭或正在维护。');
    if (action==='removeMember') {
      const {id}=this.member(input.member);
      return this.transaction(()=>{
        this.db.prepare('UPDATE member SET removed=1 WHERE id=?').run(id);
        this.db.prepare('DELETE FROM grant_role WHERE member=?').run(id);
        this.db.prepare('DELETE FROM invite WHERE target=? OR claimed=?').run(id,id);
        return this.info();
      });
    }
    // A disabled preset remains removable and its existing grants are suspended.
    if (action==='revoke') {
      if (!isId(input.id)) fail(400,'无效的共享编号。');
      this.db.prepare('DELETE FROM object WHERE id=?').run(input.id);return this.info();
    }
    const row=this.row(input.id,true);
    if (action==='get') return {...this.describe(row,owner),
      linked:Boolean(row.publicKey),policyRevision:row.policyRevision,
      members:this.info().members.map(member=>({...member,role:this.resolve(row,member),
        override:this.db.prepare('SELECT role FROM grant_role WHERE object=? AND member=?').get(row.id,member.id)?.role || 'inherit'})),
      invites:this.db.prepare('SELECT id,role,expires FROM invite WHERE object=? AND expires>? AND claimed IS NULL').all(row.id,Date.now())};
    if (action==='grant') {
      const {id}=this.member(input.member);
      if (input.policyRevision!==row.policyRevision) fail(409,'另一窗口刚刚更新了访问权限，请刷新。');
      return this.transaction(()=>{
        if (input.role==='inherit') {
          this.db.prepare('DELETE FROM grant_role WHERE object=? AND member=?').run(row.id,id);
          this.db.prepare('UPDATE object SET policyRevision=policyRevision+1 WHERE id=? OR parent=?').run(row.id,row.id);
        }
        else this.writeGrant(row.id,id,input.role);
        this.db.prepare('DELETE FROM invite WHERE object=? AND target=?').run(row.id,id);
        return this.local('get',{id:row.id});
      });
    }
    if (action==='invite') {
      if (row.kind==='preset' && !this.options.allowPresets) fail(403,'团队策略已暂停助手预设。');
      return this.issue(row,input);
    }
    if (action==='uninvite') {
      this.db.prepare('DELETE FROM invite WHERE object=? AND id=?').run(row.id,input.invite || '');return this.local('get',{id:row.id});
    }
    if (action==='link') {
      if (input.active && (!this.options.allowLinks || !this.server || (row.kind==='preset' && !this.options.allowPresets)))
        fail(403,'团队策略或主机状态禁止生成浏览器查看链接。');
      const token=input.active===true ? key() : null;
      this.db.prepare('UPDATE object SET publicKey=? WHERE id=?').run(token ? digest(token) : null,row.id);
      return token ? {link:makeLink(this.address,'view',{host:this.id,id:row.id,token})} : this.local('get',{id:row.id});
    }
    return this.change(row,owner,action,input);
  }

  writeGrant(object,id,role) {
    if (![...accessRoles,'deny'].includes(role)) fail(400,'无效的团队角色。');
    this.db.prepare(`INSERT INTO grant_role VALUES (?,?,?) ON CONFLICT(object,member) DO UPDATE SET role=excluded.role`).run(object,id,role);
    this.db.prepare('UPDATE object SET policyRevision=policyRevision+1 WHERE id=? OR parent=?').run(object,object);
  }

  issue(row,input) {
    if (!this.options.allowInvites || !this.server) fail(403,'团队策略或主机状态禁止生成邀请。');
    if (!accessRoles.includes(input.role)) fail(400,'请选择邀请角色。');
    const target=input.member ? this.member(input.member).id : null;
    const now=Date.now(),token=key();
    this.db.prepare('DELETE FROM invite WHERE expires<=?').run(now);
    if (this.db.prepare('SELECT count(*) AS count FROM invite').get().count>=1000) fail(409,'邀请数量已达上限。');
    this.db.prepare('INSERT INTO invite VALUES (?,?,?,?,?,?,NULL)').run(randomUUID(),row.id,digest(token),input.role,target,now+86400000);
    return {link:makeLink(this.address,'invite',{host:this.id,id:row.id,token})};
  }

  invitation(row,input) {
    if (!this.options.allowInvites || !isKey(input?.invite)) fail(404,'邀请已撤销、失效或无法使用。');
    const record=this.db.prepare('SELECT * FROM invite WHERE secret=? AND object=? AND expires>?').get(digest(input.invite),row.id,Date.now());
    if (!record) fail(404,'邀请已撤销、失效或无法使用。');
    return record;
  }

  claim(row,token,input) {
    if (!isKey(token)) fail(401,'此设备没有协作凭据。');
    return this.transaction(()=>{
      const invite=this.invitation(row,input),prior=this.db.prepare('SELECT * FROM member WHERE secret=?').get(digest(token));
      if (prior?.removed || (invite.target && invite.target!==prior?.id) || (invite.claimed && invite.claimed!==prior?.id))
        fail(403,'此邀请不适用于当前身份。');
      if (invite.claimed) return this.describe(row,prior);
      if (!prior && this.db.prepare('SELECT count(*) AS count FROM member WHERE removed=0').get().count>=256)
        fail(409,'团队成员已达到上限。');
      const actor=prior || {id:randomUUID(),name:string(input.name,80).trim()};
      if (!prior) this.db.prepare('INSERT INTO member(id,secret,name) VALUES (?,?,?)').run(actor.id,digest(token),actor.name);
      if (prior && !invite.target && this.db.prepare('SELECT 1 FROM grant_role WHERE object=? AND member=?').get(row.id,actor.id))
        fail(409,'此对象已有指定权限，请由管理员更改权限或发出定向邀请。');
      this.writeGrant(row.id,actor.id,invite.role);
      this.db.prepare('UPDATE invite SET claimed=? WHERE id=?').run(actor.id,invite.id);
      return this.describe(row,actor);
    });
  }

  change(row,actor,action,input) {
    if (action==='continue') {
      this.authorize(row,actor,null,'chat');
      const {title,blocks}=snapshot(JSON.parse(row.body));
      const excerpt=blocks.filter(block=>block.text.trim()).map(({label,text})=>label+'\n'+text).join('\n\n');
      if (!excerpt) fail(400,'此共享对象没有可带入聊天的文字。');
      return {title,excerpt:excerpt.length>30000 ? excerpt.slice(0,30000)+'\n…（节选）' : excerpt};
    }
    if (action==='comment' || action==='removeComment') {
      this.authorize(row,actor,null,'chat');
      if (action==='comment') {
        if (this.db.prepare('SELECT count(*) AS count FROM comment WHERE object=?').get(row.id).count>=200) fail(409,'此对象评论已达上限。');
        this.db.prepare('INSERT INTO comment VALUES(?,?,?,?,?,?)').run(randomUUID(),row.id,actor.id || null,actor.name || '工作区管理员',
          string(input.text,2000).trim(),Date.now());
      } else {
        if (!isId(input.comment)) fail(400,'评论编号无效。');
        this.db.prepare('DELETE FROM comment WHERE object=? AND id=? AND (author=? OR ?=1)').run(row.id,input.comment,actor.id || '',actor.owner ? 1 : 0);
      }
    } else if (action==='edit') {
      this.authorize(row,actor,null,'edit');
      if (input.revision!==row.revision) fail(409,'共享内容已变更，草稿仍在，请先核对最新版本。');
      const body=JSON.parse(row.body), note=string(input.note,16000,true);
      if (body.kind==='page') {
        body.blocks[0].text=string(input.text,maxText,true);
        body.title=string(input.title,180).trim();
      }
      const content=JSON.stringify(snapshot(body));
      this.checkQuota(Buffer.byteLength(content)-Buffer.byteLength(row.body));
      this.db.prepare('UPDATE object SET body=?,title=?,note=?,revision=revision+1 WHERE id=?').run(content,body.title,note,row.id);
    } else fail(404,'未知的协作操作。');
    return this.describe(this.row(row.id,actor?.owner),actor);
  }

  route(req,pathname,input) {
    if (req.headers['x-cognix-collaboration']!==this.id) fail(404,'协作主机标识不匹配。');
    if (!this.allowed() || !this.options.enabled || !this.server) fail(503,'协作主机已暂停。');
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1],actor=this.actor(token);
    const rest=pathname.slice(apiPath.length).split('/');
    if (rest.length===2 && rest[1]==='objects' && req.method==='GET') {
      if (!actor) fail(401,'此协作身份未经邀请或已被移除。');
      const objects=this.db.prepare('SELECT id,kind,title,parent,publicKey FROM object ORDER BY rowid DESC').all()
        .filter(row=>(row.kind!=='preset' || this.options.allowPresets) && this.resolve(row,actor)!=='deny')
        .map(({id,title,kind})=>({id,title,kind}));
      return {workspace:this.options.name,objects};
    }
    if (rest[1]!=='objects' || !isId(rest[2]) || rest.length>4) fail(404,'未找到协作接口。');
    const row=this.row(rest[2]),action=rest[3];
    if (req.method==='GET' && !action) return this.describe(row,actor,req.headers['x-cognix-view']);
    if (req.method!=='POST' || !input || typeof input!=='object' || Array.isArray(input)) fail(400,'无效的协作操作。');
    if (action==='preview') {
      const invite=this.invitation(row,input);
      if ((invite.target && invite.target!==actor?.id) || (invite.claimed && invite.claimed!==actor?.id)) fail(403,'此邀请不适用于当前身份。');
      return {workspace:this.options.name,title:row.title,role:invite.role};
    }
    if (action==='claim') return this.claim(row,token,input);
    return this.change(row,actor,action,input);
  }

  async accept(req,res) {
    const pathname=req.url;
    const asset=this.assets.get(pathname);
    if (req.method==='GET' && asset) {
      res.writeHead(200,{...fileHeaders,'Content-Type':asset.type});res.end(asset.body);return;
    }
    let status=200,body;
    try {
      if (!pathname?.startsWith(apiPath+'/') || pathname.includes('?')) fail(404,'未找到协作接口。');
      if (req.method==='POST' && req.headers['content-type']!=='application/json') fail(415,'请使用 JSON 请求。');
      // Read the complete body first. A role, invitation or link may have been
      // revoked while the body was in flight. Authorization and write are synchronous.
      const input=req.method==='POST' ? await readJson(req,pathname.endsWith('/edit') ? 2*1024*1024 : 32*1024) : undefined;
      body=encode(this.route(req,pathname,input));
    } catch (error) {
      status=Number.isInteger(error.status) ? error.status : 500;
      body=encode({error:status===500 ? '协作主机无法完成请求。' : error.message});
    }
    if (res.destroyed) return;
    res.writeHead(status,{...fileHeaders,'Content-Type':'application/json; charset=utf-8',
      'Content-Length':body.length,'X-Cognix-Collaboration':this.id});res.end(body);
  }
}

module.exports={CollaborationHost};
