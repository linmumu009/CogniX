'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {profile,seed,png}=require('../scripts/backup-fixture.cjs');
const {artifactComments}=require('./artifact-comments.cjs');
const {whiteboard}=require('./whiteboard.cjs');

async function sandbox(t) {
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-backup-check-')));
  const src=await profile(path.join(dir,'source')),dst=await profile(path.join(dir,'destination'));
  t.after(async()=>{
    src.library.close();dst.library.close();
    if (path.dirname(dir)===await fs.realpath(os.tmpdir()) && path.basename(dir).startsWith('cognix-backup-check-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  return {src,dst,dir,filename:path.join(dir,'中文 备份.cognix.json')};
}
test('portable full backup restores images, history branches, Space revisions, saved comments and review notes across independent profiles',async t=>{
  const {src,dst,filename}=await sandbox(t);
  await seed(src);
  const preset=(await src.presets.save({name:'复核材料',harness:'qwen',prompt:'找出待核对的记录。'})).at(-1);
  await src.backup.exportFile(filename);
  const content=await fs.readFile(filename,'utf8');
  for (const excluded of ['LOCAL-ENCRYPTED-KEY','old-control-token','native-secret-session','native-goal','native-old','native-new','original-directory'])
    assert.equal(content.includes(excluded),false,excluded);
  const summary=await dst.backup.inspectFile(filename);
  assert.deepEqual([summary.chats,summary.projects,summary.materials,summary.images],[1,1,1,1]);
  const restored=await dst.backup.restoreFile(filename,{digest:summary.digest,conflicts:'skip'});
  assert.equal(restored.imported,1);
  const chat=(await dst.shared.read()).chats[0];
  assert.notEqual(chat.id,'chat-a'); assert.equal(chat.headId,'a2');
  assert.deepEqual(chat.messages.map(m=>m.parentId),[null,'q1','q1']);
  assert.equal(chat.messages[2].queuedFollowup.text,'等候的追问');
  assert.equal(chat.messages[2].timeline[0].status,'closed');
  assert.equal(chat.cwd,'');assert.equal(chat.providerId,'');
  for (const att of [chat.draftFiles[0],chat.messages[0].attachments[0]]) assert.equal((await dst.shared.file.loadImage(att)).dataUrl,png.dataUrl);
  const p=dst.projects.list().projects[0],page=p.pages[0];
  assert.equal(chat.projectId,p.id); assert.equal(p.directory,'');assert.equal(page.source.chatId,chat.id);
  assert.equal(dst.projects.pageHistory({projectId:p.id,pageId:page.id,version:1}).text,'旧版回答');
  assert.equal(whiteboard(dst.projects,p.id).marks[0].text,'便笺');
  assert.equal(dst.library.get(p.materialIds[0]).dataUrl,png.dataUrl);
  assert.equal(dst.projects.list().personalMemory,'个人记忆');
  const aid=chat.messages[2].artifacts[0].id;
  assert.equal((await dst.artifacts.preview(aid)).status,'missing');
  assert.equal(artifactComments(dst.artifacts,aid)[0].text,'原成果旁的评论');
  assert.equal(dst.artifacts.siteAddress(aid),'https://example.org/report');
  const review=dst.reviews.action(null,chat.id,{type:'get',runId:chat.messages[2].reviewId});
  assert.equal(review.notes[0].text,'行内批注');assert.equal(review.sameDirectory,false);
  assert.equal((await dst.providers.list())[0].hasKey,false);
  assert.equal((await dst.presets.list()).find(row => row.id === preset.id)?.prompt,preset.prompt);
  assert.equal((await dst.backup.inspectFile(filename)).conflicts,1);
  const again=await dst.backup.restoreFile(filename,{digest:summary.digest,conflicts:'skip'});
  assert.equal(again.skipped,1);assert.equal(dst.projects.list().projects.length,1);
  assert.equal((await dst.presets.list()).filter(row => row.id === preset.id).length,1);
  const copy=await dst.backup.restoreFile(filename,{digest:summary.digest,conflicts:'copy'});
  assert.equal(copy.imported,1);assert.notEqual(copy.firstChatId,chat.id);
  assert.equal(dst.projects.list().projects.length,2);
});

test('full and single chat backups retain local feedback and restore exact side chat origins',async t=>{
  const {src,dst,filename,dir}=await sandbox(t);
  await seed(src);
  const original=(await src.shared.read()).chats[0];
  await src.shared.commit({edits:[{id:original.id,messages:[{id:'a2',change:{set:{feedback:'helpful'},unset:[]}}]},
    {id:'side',create:{id:'side',title:'独立旁聊',harness:'codex',messages:[],headId:null,
      sideChat:{chatId:original.id,replyId:'a2'}}}]});
  const single=path.join(dir,'side.json');
  await src.backup.exportFile(single,{chatId:'side'});
  const singlePreview=await dst.backup.inspectFile(single);
  const first=await dst.backup.restoreFile(single,{digest:singlePreview.digest,conflicts:'skip'});
  const standalone=(await dst.shared.read()).chats.find(c=>c.id===first.firstChatId);
  assert.deepEqual(standalone.sideChat,{chatId:original.id,replyId:'a2'});
  await src.backup.exportFile(filename);
  const preview=await dst.backup.inspectFile(filename);
  await dst.backup.restoreFile(filename,{digest:preview.digest,conflicts:'copy'});
  const saved=(await dst.shared.read()).chats;
  const parent=saved.find(c=>c.portableOriginId===original.id);
  const side=saved.find(c=>c.portableOriginId==='side' && c.id!==standalone.id);
  assert.deepEqual(side.sideChat,{chatId:parent.id,replyId:'a2'});
  assert.equal(parent.messages.find(m=>m.id==='a2').feedback,'helpful');
  assert.equal(parent.messages.find(m=>m.id==='a1').feedback,undefined);
});

test('model metadata is portable without leaking ChatGPT connection identity, credentials or quota in exports and shares',async t=>{
  const {src,filename}=await sandbox(t);
  const {source}=require('./collaboration-source.cjs');
  const {localSnapshot}=require('./remote-history.cjs');
  const privateName='ChatGPT · private-user@example.test · PRIVATE-WORKSPACE';
  const chat={id:'usage-test',title:'Routing test',headId:'a2',harness:'codex',providerId:'chatgpt:registration-secret',
    model:'test-model',reasoningEffort:'high',accountUsage:{quota:'PRIVATE-QUOTA'},messages:[
      {id:'q1',role:'user',parentId:null,text:'Question'},
      {id:'a1',role:'assistant',parentId:'q1',status:'done',text:'Legacy message',providerName:privateName},
      {id:'a2',role:'assistant',parentId:'q1',status:'done',text:'Answer',providerId:'chatgpt:registration-secret',
        providerName:privateName,model:'test-model',reasoningEffort:'high',accessToken:'PRIVATE-TOKEN'},
    ]};
  await src.shared.file.write({version:2,chats:[chat],selected:chat.id});
  await src.providers.file.write([{id:'test',name:'Test',protocol:'openai-responses',baseUrl:'https://example.org/v1',
    models:[{id:'test-model',name:'Model',contextWindow:12000,maxInputTokens:9000,reasoningLevels:['high','PRIVATE-LEVEL'],
      accountUsage:{balance:'PRIVATE-QUOTA'}}],encryptedKey:'PRIVATE-KEY',revision:'PRIVATE-REVISION'}]);
  await fs.writeFile(path.join(src.dataDirectory,'chatgpt-accounts.json'), JSON.stringify({accounts:[{secret:'PRIVATE-ACCOUNT-FILE'}]}));
  const exclude=/private-user@example\.test|PRIVATE-(?:WORKSPACE|QUOTA|TOKEN|KEY|LEVEL|ACCOUNT-FILE|REVISION)|registration-secret/;
  for (const options of [{},{chatId:chat.id}]) {
    await src.backup.exportFile(filename,options);
    const raw=await fs.readFile(filename,'utf8');
    assert.doesNotMatch(raw,exclude);
    const data=JSON.parse(raw);
    if (!options.chatId) assert.deepEqual(data.settings.providers[0].models,[{
      id:'test-model',name:'Model',contextWindow:12000,maxInputTokens:9000,reasoningLevels:['high'],
    }]);
    else assert.equal(data.settings,undefined);
  }
  for (const kind of ['chat','answer']) {
    const preview=await source(src,{id:chat.id,kind,message:'a2'});
    assert.doesNotMatch(JSON.stringify(preview),exclude);
    assert.ok(preview.blocks.some(block=>block.text==='Answer'));
  }
  const remote=await localSnapshot(src.shared,chat.id,chat.id);
  assert.doesNotMatch(JSON.stringify(remote.value),exclude);
});

test('single chat backup validates bytes and topology, checks preview identity and completes an interrupted two-store recovery once', async t=>{
  const {src,dst,filename}=await sandbox(t);
  await seed(src);await src.backup.exportFile(filename,{chatId:'chat-a'});
  const original=await fs.readFile(filename,'utf8'), parsed=JSON.parse(original);
  const preview=await dst.backup.inspectFile(filename);
  assert.equal(preview.projects,0);assert.equal(preview.kind,'chat');
  parsed.chats[0].messages[0].parentId='a2';
  await fs.writeFile(filename,JSON.stringify(parsed));await assert.rejects(dst.backup.inspectFile(filename),/版本树/);
  const damaged=JSON.parse(original);damaged.images[Object.keys(damaged.images)[0]]='bad';
  await fs.writeFile(filename,JSON.stringify(damaged));await assert.rejects(dst.backup.inspectFile(filename),/图片/);
  await fs.writeFile(filename,original+' ');await assert.rejects(dst.backup.restoreFile(filename,{digest:preview.digest}),/文件已变更/);
  await fs.writeFile(filename,original);
  const normal=dst.shared.file.write.bind(dst.shared.file);
  dst.shared.file.write=()=>Promise.reject(new Error('模拟写盘中断'));
  await assert.rejects(dst.backup.restoreFile(filename,{digest:preview.digest,conflicts:'copy'}),/写盘中断/);
  assert.equal(dst.backup.hasPending(),true);
  dst.shared.file.write=normal;dst.library.close();
  const reopened=await profile(dst.dataDirectory);
  try {
    await reopened.backup.recover();assert.equal(reopened.backup.hasPending(),false);
    const restored=(await reopened.shared.read()).chats[0];
    assert.equal(restored.projectId,null);
    assert.equal((await reopened.shared.file.loadImage(restored.draftFiles[0])).dataUrl,png.dataUrl);
    assert.equal((await reopened.shared.read()).chats.length,1);
    assert.equal(await reopened.backup.recover(),false);
    assert.equal(artifactComments(reopened.artifacts,restored.messages[2].artifacts[0].id)[0].text,'原成果旁的评论');
  } finally {reopened.library.close();}
});

test('full backup restores both study formats and preserves newer progress on repeat import', async t => {
  const {src,dst,filename} = await sandbox(t);
  const cards = [{front:'第一题',back:'回答'},{front:'第二题',back:'解释'}];
  const round = {order:[1,0],results:[true],revealed:true};
  src.library.saveStudy('flashcards',{title:'闪卡资料',cards,round});
  const questions = [{prompt:'单选',options:['甲','乙'],correct:0}];
  const answers = {order:[0],answers:[1]};
  src.library.saveStudy('quiz',{title:'测验资料',questions,round:answers});
  await src.backup.exportFile(filename);
  const {digest} = await dst.backup.inspectFile(filename);
  await dst.backup.restoreFile(filename,{digest});
  const {items} = dst.library.list();
  const {id} = items.find(item => item.format === 'cognix-cards');
  const quiz = dst.library.openStudy('quiz',items.find(item => item.format === 'cognix-quiz').id);
  assert.deepEqual(quiz.questions,questions);
  assert.deepEqual(quiz.round,answers);
  const saved = dst.library.openStudy('flashcards',id);
  assert.deepEqual(saved.cards,cards);
  assert.deepEqual(saved.round,round);
  const latest = {order:[1,0],results:[true,false],revealed:false};
  dst.library.updateStudy('flashcards',id,saved.revision,latest);
  await dst.backup.restoreFile(filename,{digest});
  assert.equal(dst.library.list().items.length,2);
  assert.deepEqual(dst.library.openStudy('flashcards',id).round,latest);
  const broken = JSON.parse(await fs.readFile(filename,'utf8'));
  broken.catalog.materials.find(item => item.name.endsWith('.cognix-cards')).review.order = [1,1];
  await fs.writeFile(filename,JSON.stringify(broken));
  await assert.rejects(dst.backup.inspectFile(filename),/闪卡练习记录/);
});

test('legacy conversation JSON reconstructs a linear tree and keeps filename-only attachments without an executable session',async t=>{
  const {dst,filename}=await sandbox(t);
  await fs.writeFile(filename,JSON.stringify({version:1,chats:[{id:'old',title:'旧档',sessionId:'old-session',messages:[
    {id:'q',role:'user',text:'Q',files:['旧文档.pdf']},{id:'a',role:'assistant',text:'A',status:'done'}]}]}));
  const {digest}=await dst.backup.inspectFile(filename);
  await dst.backup.restoreFile(filename,{digest});
  const [chat]=(await dst.shared.read()).chats;
  assert.equal(chat.headId,'a');assert.equal(chat.messages[1].parentId,'q');
  assert.deepEqual(chat.messages[0].files,['旧文档.pdf']);assert.equal(chat.messages[1].sessionId,undefined);
});

test('original legacy profile restores only referenced images from its sibling directory and rechecks the file after preview',async t=>{
  const {src,dst}=await sandbox(t);
  await seed(src);
  const index=path.join(src.dataDirectory,'conversations.json');
  const preview=await dst.backup.inspectFile(index);
  assert.equal(preview.images,1);
  const digest=(await src.shared.read()).chats[0].draftFiles[0].imageHash;
  const img=path.join(index+'.images',digest);
  const bytes=await fs.readFile(img);
  await fs.writeFile(img,Buffer.alloc(bytes.length));
  await assert.rejects(dst.backup.restoreFile(index,{digest:preview.digest}),/旧档图片/);
  assert.equal((await dst.shared.read()).chats.length,0);
  await fs.unlink(img);await assert.rejects(dst.backup.inspectFile(index),/旧档图片/);
  const original=path.join(src.dataDirectory,'原图.png');
  await fs.writeFile(original,bytes);await fs.link(original,img);
  await assert.rejects(dst.backup.inspectFile(index),/旧档图片/);
  await fs.unlink(img);await fs.writeFile(img,bytes);
  await dst.backup.restoreFile(index,{digest:preview.digest});
  const [restored]=(await dst.shared.read()).chats;
  assert.equal((await dst.shared.file.loadImage(restored.messages[0].attachments[0])).dataUrl,png.dataUrl);
});
