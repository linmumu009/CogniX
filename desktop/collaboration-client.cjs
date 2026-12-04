'use strict';

const {randomUUID}=require('node:crypto');
const {JsonFile}=require('./storage.cjs');
const {key,isId,isKey}=require('./remote-wire.cjs');
const {parseLink,request,fail,string}=require('./collaboration-wire.cjs');

class CollaborationClient {
  constructor(filename,secure,allowed) {
    this.file=new JsonFile(filename);this.secure=secure;this.allowed=allowed;
    this.rows=[];this.pending=Promise.resolve();this.abort=new AbortController();
  }

  async init() {this.rows=await this.file.read() || [];}
  list() {return this.rows.map(({secret,...row})=>row);}

  serial(operation) {
    const work=this.pending.then(operation);this.pending=work.catch(()=>{});return work;
  }

  async store(rows) {await this.file.write(rows);this.rows=rows;}

  interrupt() {this.abort.abort();this.abort=new AbortController();}

  clear() {this.interrupt();return this.serial(()=>this.store([]));}

  row(id) {
    const row=this.rows.find(item=>item.id===id && item.joined);
    if (!row) fail(404,'请先接受此工作区的邀请。');
    return row;
  }

  token(row) {
    if (!row) return;
    let token;
    try {token=this.secure.decryptString(Buffer.from(row.secret,'base64'));} catch {}
    if (!isKey(token)) fail(409,'本机无法解密此协作身份，请从列表移除后接受新邀请。');
    return token;
  }

  find(link) {return this.rows.find(row=>row.address===link.address && row.host===link.host);}

  async send(row,route,options={}) {
    if (!this.allowed()) fail(409,'聊天历史已关闭或正在维护。');
    const signal=this.abort.signal;
    const payload=await request(row.address,row.host,route,{...options,signal});
    if (!this.allowed() || signal.aborted) fail(409,'协作操作已取消，请刷新。');
    return payload;
  }

  async inspect(raw) {
    const link=parseLink(raw),row=this.find(link),route='/objects/'+link.id;
    if (link.invite) return {invited:true,known:Boolean(row?.joined),...await this.send(link,route+'/preview',{
      token:this.token(row),method:'POST',body:{invite:link.invite}})};
    if (link.view) return {mode:'link',object:await this.send(link,route,{view:link.view})};
    return {mode:'member',peer:row?.id,object:await this.object(this.row(row?.id),link.id,'get')};
  }

  join(raw,name) {
    const link=parseLink(raw);
    if (!link.invite) fail(400,'请输入有效的一次性邀请。');
    return this.serial(async ()=>{
      if (!this.allowed()) fail(409,'聊天历史已关闭或正在维护。');
      let row=this.find(link);
      if (!row) {
        if (this.rows.length>=32 || !this.secure.isEncryptionAvailable()) fail(409,'身份名额已满或本机加密不可用。');
        const secret=this.secure.encryptString(key()).toString('base64');
        row={id:randomUUID(),host:link.host,address:link.address,secret,joined:false};
        // Persist before claiming so a lost response can retry with the same identity.
        await this.store([...this.rows,row]);
      }
      const object=await this.send(link,'/objects/'+link.id+'/claim',{token:this.token(row),method:'POST',
        body:{invite:link.invite,name:row.joined ? '' : string(name,80).trim()}});
      if (!row.joined || row.name!==object.workspace) await this.store(this.rows.map(item=>item===row ? {...row,joined:true,name:object.workspace} : item));
      return {mode:'member',peer:row.id,object};
    });
  }

  objects(id) {
    const row=this.row(id);
    return this.send(row,'/objects',{token:this.token(row)});
  }

  object(row,id,action,input) {
    if (!isId(id) || !['get','continue','comment','removeComment','edit'].includes(action)) fail(400,'无效的协作操作。');
    const options={token:this.token(row)};
    return action==='get' ? this.send(row,'/objects/'+id,options) : this.send(row,'/objects/'+id+'/'+action,{...options,method:'POST',body:input || {}});
  }

  forget(id) {
    if (!this.rows.some(row=>row.id===id)) fail(404,'本机没有此协作身份。');
    this.interrupt();
    return this.serial(()=>this.store(this.rows.filter(item=>item.id!==id)));
  }
}

module.exports={CollaborationClient};
