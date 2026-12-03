'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const {setTimeout:delay} = require('node:timers/promises');
const {runImage,saveImage} = require('./media-images.cjs');
const {profile} = require('../scripts/backup-fixture.cjs');
const {imageGateway,images} = require('../scripts/media-image-fixture.cjs');

async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-image-test-')));
  const src = await profile(path.join(root,'source')),dst = await profile(path.join(root,'destination'));
  const gw = await imageGateway();
  const chat = {id:'test',title:'新对话',headId:null,harness:'codex',model:'chat-model',draft:'保留这段文字',messages:[]};
  await src.shared.file.write({version:2,chats:[chat],selected:chat.id});
  const connection = {id:'test-route',name:'图像服务',apiKey:'fixture-only',model:'test-image',baseUrl:gw.baseUrl,protocol:'openai-chat'};
  const base = {owner:{id:10},signal:new AbortController().signal,shared:src.shared,state:src.shared.file,connection};
  const run = (request,extra) => runImage({...base,...extra,request:{chatId:chat.id,headId:null,mode:'generate',size:'1024x1024',prompt:'一张蓝色卡片',...request}});
  const read = async () => (await src.shared.read()).chats[0];
  t.after(async () => {
    src.library.close();dst.library.close();await gw.close();
    if (path.dirname(root) === await fs.realpath(os.tmpdir()) && path.basename(root).startsWith('cognix-image-test-')) await fs.rm(root,{recursive:true,force:true});
  });
  return {root,src,dst,gw,base,run,read};
}

test('Image API generations, reference edits and prompted variations produce portable, owned PNG results',async t => {
  const {root,src,dst,gw,run,read} = await setup(t);
  const first = await run();
  const initial = await read();
  const reference = initial.messages[1].attachments[0];
  assert.ok(reference.imageHash && !reference.dataUrl);
  assert.equal(initial.draft,'保留这段文字');
  await run({mode:'edit',size:'1536x1024',source:reference,prompt:'改为绿色',headId:first.replyId});
  const edited = (await read()).messages.at(-1);
  await run({mode:'variation',source:edited.attachments[0],prompt:'同主题的新构图',headId:edited.id});
  assert.deepEqual(gw.calls.map(c=>c.url),['/v1/images/generations','/v1/images/edits','/v1/images/edits']);
  assert.ok(gw.calls.every(c=>c.key==='Bearer fixture-only' && c.model==='test-image' && c.output_format==='png'));
  assert.equal(gw.calls[1].image,images[0]);assert.equal(gw.calls[1].size,'1536x1024');
  assert.equal(gw.calls[2].image,images[1]);
  const out = path.join(root,'saved.png');
  assert.equal(await saveImage({state:src.shared.file,attachment:reference,chooseDestination:async()=>null}),false);
  assert.equal(await saveImage({state:src.shared.file,attachment:reference,chooseDestination:async()=>out}),true);
  assert.equal((await fs.readFile(out)).toString('base64'),images[0]);
  const backup = path.join(root,'single.cognix.json');
  await src.backup.exportFile(backup,{chatId:'test'});
  const preview = await dst.backup.inspectFile(backup);
  assert.equal(preview.images,2);
  await dst.backup.restoreFile(backup,{digest:preview.digest,conflicts:'copy'});
  const restored = (await dst.shared.read()).chats[0];
  assert.equal(restored.messages.length,6);
  assert.equal(restored.messages[5].imageOperation,'variation');
  assert.equal(restored.messages[3].imageSize,'1536x1024');
  assert.equal((await dst.shared.file.loadImage(restored.messages[3].attachments[0])).dataUrl.split(',')[1],images[1]);
});

test('blocked, invalid, redirected and cancelled image jobs release their leases without changing chat or draft',async t => {
  const {src,gw,base,run,read} = await setup(t);
  for (const next of ['error','invalid','redirect']) {
    gw.behavior.next=next;await assert.rejects(run());
    assert.equal((await read()).headId,null);assert.equal(src.shared.hasOwner(10),false);
  }
  assert.equal(gw.calls.length,3);
  await assert.rejects(run({size:'arbitrary'}));
  await assert.rejects(run({mode:'edit',source:{kind:'image',mime:'image/png',imageHash:'a'.repeat(64)}}),/找不到/);
  assert.equal(gw.calls.length,3);
  gw.behavior.next='hold';
  const controller = new AbortController();
  const pending = run({}, {signal:controller.signal});
  for (let i=0;i<100 && gw.calls.length < 4;i++) await delay(10);
  assert.equal(gw.calls.length,4);
  await assert.rejects(run({}, {owner:{id:9}}),/生成回复/);
  controller.abort();await assert.rejects(pending,/取消/);
  assert.equal((await read()).messages.length,0);assert.equal(src.shared.hasOwner(base.owner.id),false);
  await run();assert.equal((await read()).messages.length,2);
});
