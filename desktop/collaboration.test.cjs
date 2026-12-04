'use strict';

const assert=require('node:assert/strict');
const http=require('node:http');
const net=require('node:net');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');
const {test}=require('node:test');
const {CollaborationHost}=require('./collaboration-host.cjs');
const {CollaborationClient}=require('./collaboration-client.cjs');
const {source}=require('./collaboration-source.cjs');
const {request,apiPath,parseLink,snapshot}=require('./collaboration-wire.cjs');
const {key}=require('./remote-wire.cjs');

async function port() {
  const server=net.createServer().listen(0,'127.0.0.1');await once(server,'listening');
  const result=server.address().port;await new Promise(resolve=>server.close(resolve));return result;
}

const content=(kind,title,text)=>({kind,title,blocks:[{type:'content',label:'正文',text}]});
const secure={isEncryptionAvailable:()=>true,encryptString:token=>Buffer.from('LOCKED:'+token),decryptString:blob=>blob.toString().slice(7)};

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-collab-test-'));
  let host=new CollaborationHost(path.join(dir,'host'),()=>true);
  const identityFile=path.join(dir,'client.json');
  let client=new CollaborationClient(identityFile,secure,()=>true);
  t.after(async()=>{await host.close();if (path.basename(dir).startsWith('cognix-collab-test-')) await fs.rm(dir,{recursive:true,force:true});});
  await host.init();await client.init();
  const options={name:'测试团队',enabled:true,port:await port(),allowInvites:true,allowLinks:true,allowPresets:true};
  await host.config(options);
  return {get host(){return host;},get client(){return client;},options,
    async restart(){await host.close();host=new CollaborationHost(path.join(dir,'host'),()=>true);await host.init();await host.resume();
      client=new CollaborationClient(identityFile,secure,()=>true);await client.init();}};
}

test('a selected old answer carries only its own quotation and allowlisted attachments',async()=>{
  const original={id:'chat',title:'Sample',cwd:'C:\\private',draft:'UNSENT',headId:'new',messages:[
    {id:'question',role:'user',text:'Question',parentId:null,attachments:[{name:'C:\\private\\public.txt',kind:'text',text:'FILE'},
      {name:'Citation',format:'chat',kind:'text',text:'EXCERPT',sourceChatId:'OTHER-PRIVATE-ID'}]},
    {id:'old',role:'assistant',status:'done',text:'Old answer',parentId:'question',providerId:'secret-model',sessionId:'UPSTREAM-SESSION'},
    {id:'new',role:'assistant',status:'done',text:'New answer',parentId:'question'},
  ]};
  const preview=await source({shared:{read:async()=>({version:2,chats:[original]})}},{id:'chat',kind:'answer',message:'old'});
  assert.deepEqual(preview.blocks.map(({type,text,label})=>({type,text,label})),[
    {type:'content',text:'Old answer',label:'回答'},{type:'reference',text:'Question',label:'原提问'},
    {type:'attachment',text:'FILE',label:'public.txt'},{type:'reference',text:'EXCERPT',label:'Citation'},
  ]);
  assert.doesNotMatch(JSON.stringify(preview),/New answer|private|UNSENT|OTHER-PRIVATE-ID|UPSTREAM-SESSION|secret-model/);
  const clean=snapshot({...preview,blocks:[preview.blocks[0],{...preview.blocks[2],localId:'private'}],cwd:'private'});
  assert.deepEqual(clean.blocks.map(block=>block.text),['Old answer','FILE']);assert.doesNotMatch(JSON.stringify(clean),/private|Question|EXCERPT/);
  const locked={shared:{read:async()=>({version:2,chats:[{...original,sealed:true}]})}};
  for (const kind of ['answer','chat']) await assert.rejects(source(locked,{id:'chat',kind,message:'old'}),/解锁/);
});

test('sharing a PDF material or chat includes the filename while keeping binary snapshots private',async()=>{
  const file={kind:'document',name:'预算.pdf',mime:'application/pdf',imageHash:'a'.repeat(64),
    dataUrl:'data:application/pdf;base64,'+require('../scripts/attachment-fixtures.cjs').blankPdf()};
  const chat={id:'sample',title:'Review',headId:'q',messages:[{id:'q',role:'user',text:'Review',parentId:null,attachments:[file]}]};
  const stores={library:{get:()=>file},shared:{read:async()=>({version:2,chats:[chat]}),file:{loadImage:()=>assert.fail('Shared a binary original')}}};
  for (const kind of ['material','chat']) {
    const content=snapshot(await source(stores,{kind,id:'sample'}));
    assert.ok(content.blocks.some(b=>b.label===file.name));
    assert.ok(!JSON.stringify(content).includes(file.imageHash));
    assert.ok(!JSON.stringify(content).includes(file.dataUrl.slice(file.dataUrl.indexOf(',')+1)));
    assert.ok(content.blocks.every(b=>!b.image));
  }
});

test('HTTP enforces identity, separate source access, inheritance, stale writes and in-flight downgrade across restart',async t=>{
  const f=await fixture(t);
  const project=f.host.publish(content('project','Team project','Project'));
  const original=f.host.publish(content('answer','Hidden source','Excluded answer'));
  const page=f.host.publish(content('page','Selected page','Version 1'),project.id,original.id);
  const child=f.host.publish(content('page','Sibling','Different object'),project.id);
  const invite=f.host.local('invite',{id:project.id,role:'edit'}).link;
  assert.equal((await f.client.inspect(invite)).role,'edit');
  const {peer}=await f.client.join(invite,'Guest');
  assert.equal((await f.client.join(invite,'')).peer,peer); // retry a lost response
  const member=f.host.info().members[0].id;
  const cmd=(action,input={})=>f.client.object(f.client.row(peer),page.id,action,input);
  const get=await cmd('get');assert.equal(get.role,'edit');
  assert.ok(!JSON.stringify(get).includes(original.id));
  await assert.rejects(f.client.object(f.client.row(peer),original.id,'get'),{status:404});
  const grant=(id,role)=>f.host.local('grant',{id,member,role,policyRevision:f.host.local('get',{id}).policyRevision});
  grant(original.id,'view');
  assert.equal((await cmd('get')).related.find(row=>row.source).id,original.id);
  grant(original.id,'deny');assert.ok(!(await cmd('get')).related.some(row=>row.source));
  await cmd('comment',{text:'Team comment'});assert.equal(f.host.local('get',{id:page.id}).comments[0].name,'Guest');
  assert.match((await cmd('continue')).excerpt,/Version 1/);
  await cmd('edit',{revision:get.revision,title:'Selected page',text:'Version 2',note:''});
  await assert.rejects(cmd('edit',{revision:get.revision,title:'Selected page',text:'stale edit',note:''}),{status:409});
  const current=await cmd('get');

  // Open the request with edit access, finish its body after the owner downgrades it.
  async function delayed(action,input,between) {
    const sent=once(f.host.server,'request'),row=f.client.row(peer),wire=parseLink(invite),body=JSON.stringify(input);
    const socket=http.request(wire.address+apiPath+'/objects/'+page.id+'/'+action,{method:'POST',headers:{
      'X-Cognix-Collaboration':wire.host,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),
      Authorization:'Bearer '+f.client.token(row),
    }});
    const response=once(socket,'response');socket.write(body.slice(0,12));await sent;
    between();socket.end(body.slice(12));
    const [incoming]=await response;incoming.resume();return incoming.statusCode;
  }
  const stale={revision:current.revision,title:'Selected page',text:'in-flight write',note:''};
  assert.equal(await delayed('edit',stale,()=>grant(page.id,'view')),403);
  assert.equal((await cmd('get')).content.blocks[0].text,'Version 2');
  await assert.rejects(cmd('continue'),{status:403});await assert.rejects(cmd('comment',{text:'Denied'}),{status:403});
  assert.equal((await f.client.object(f.client.row(peer),child.id,'get')).role,'edit');
  grant(page.id,'inherit');assert.equal((await cmd('get')).role,'edit');

  assert.equal(await delayed('comment',{text:'in-flight removal'},()=>f.host.local('removeMember',{member})),404);
  await assert.rejects(f.client.objects(peer),{status:401});await assert.rejects(cmd('get'),{status:404});
  await f.restart();
  assert.equal(f.host.info().members.length,0);await assert.rejects(f.client.objects(peer),{status:401});
  await assert.rejects(f.client.join(invite,'Guest'),{status:404});
  assert.deepEqual(f.host.local('get',{id:page.id}).comments.map(item=>item.text),['Team comment']);
});

test('public links are object-scoped, read-only, separate from pairing tokens, and stay revoked after restart',async t=>{
  const f=await fixture(t);
  const first=f.host.publish(content('answer','Released','Published text'));
  const second=f.host.publish(content('page','Unrelated','Hidden content'),null,first.id);
  const open=f.host.local('link',{id:first.id,active:true}).link;
  const token=parseLink(open);
  const read=(id,view=token.view)=>request(token.address,token.host,'/objects/'+id,{view});
  f.host.local('comment',{id:first.id,text:'members-only comment'});
  assert.deepEqual((await read(first.id)).comments,[]);
  await assert.rejects(read(second.id),{status:404});
  await assert.rejects(read(first.id,key()),{status:404});
  await assert.rejects(request(token.address,token.host,'/objects/'+first.id,{token:key()}),{status:404});
  await assert.rejects(request(token.address,token.host,'/objects/'+first.id+'/comment',{
    view:token.view,method:'POST',body:{text:'Denied'},
  }),{status:404});
  const replaced=f.host.local('link',{id:first.id,active:true}).link;await assert.rejects(read(first.id),{status:404});
  assert.equal((await f.client.inspect(replaced)).object.role,'view');
  await f.host.config({...f.options,allowLinks:false,allowInvites:false,allowPresets:false});
  await assert.rejects(f.client.inspect(replaced),{status:404});
  assert.throws(()=>f.host.local('invite',{id:first.id,role:'view'}),{status:403});
  assert.throws(()=>f.host.publish(content('preset','Restricted','No')), {status:403});
  await f.host.config(f.options);await f.restart();
  await assert.rejects(f.client.inspect(replaced),{status:404});
  f.host.local('revoke',{id:first.id});
  assert.deepEqual(f.host.local('get',{id:second.id}).related,[]);
});
