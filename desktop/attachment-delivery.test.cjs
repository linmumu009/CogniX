'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {ConversationFile} = require('./storage.cjs');
const {launchTurn, validateRun} = require('./bridge.cjs');
const {imageDelivery, prepareConversationSave} = require('../renderer/conversation.js');

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMwdArGihiGlgQAT2UxgXpwLboAAAAASUVORK5CYII=';
const picture = {kind:'image', name:'截图.png', mime:'image/png', format:'png', dataUrl:'data:image/png;base64,' + png};

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cognix-image-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true, maxRetries:5}));
  return dir;
}

test('the saved conversation owns one blob across branches and preserves old text and filename-only history', async t => {
  const filename = path.join(await tempDir(t), 'state.json');
  const store = new ConversationFile(filename);
  const legacy = {files:['old.md']};
  const oldText = {name:'notes.txt', text:'legacy text'};
  const state = {version:2, chats:[{messages:[
    legacy, {attachments:[oldText,{...picture}]}, {attachments:[{...picture,name:'copy.png'}]},
  ]}]};
  const snapshot = prepareConversationSave(state.chats);
  snapshot.confirm(await store.write({...state,chats:snapshot.chats}));
  const files = await fs.readdir(store.directory);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{64}$/);
  assert.equal((await fs.readFile(filename, 'utf8')).includes(png), false);
  const streamed = prepareConversationSave(state.chats);
  assert.equal(JSON.stringify(streamed.chats).includes(png),false);
  const reopened = new ConversationFile(filename);
  assert.deepEqual(await reopened.read(), {...state,chats:streamed.chats});
  const stored = streamed.chats[0].messages[1].attachments[1];
  assert.equal((await reopened.loadImage(stored)).dataUrl,picture.dataUrl);
  assert.deepEqual(await store.write({...state,chats:streamed.chats}),[]);
  const copies = state.chats[0].messages.slice();
  await store.write({chats:[{messages:copies.slice(0,2)}]});
  assert.deepEqual(await fs.readdir(store.directory), files);
  await store.write({chats:[{messages:[legacy]}]});
  assert.deepEqual(await fs.readdir(store.directory), []);
});

test('a missing image leaves its message and the rest of the history recoverable', async t => {
  const store = new ConversationFile(path.join(await tempDir(t), 'state.json'));
  await store.write({chats:[{messages:[{text:'keep',attachments:[picture]}]}]});
  const [hash] = await fs.readdir(store.directory);
  await fs.unlink(path.join(store.directory,hash));
  const loaded = await store.read();
  const [message] = loaded.chats[0].messages;
  assert.equal(message.text, 'keep');
  assert.equal(message.attachments[0].dataUrl,undefined);
  await assert.rejects(store.loadImage(message.attachments[0]),/快照/);
  await store.write(loaded);
  await assert.rejects(store.loadImage({...picture,imageHash:'../x'}),/找不到/);
  // Re-importing the original repairs both lost bytes and equal-length corruption.
  message.attachments.push({...picture});
  for (const damage of [false,true]) {
    if (damage) await fs.writeFile(path.join(store.directory,hash),Buffer.alloc(Buffer.from(png,'base64').length));
    await store.write(loaded);
    const repaired = (await store.read()).chats[0].messages[0].attachments;
    for (const file of repaired) assert.equal((await store.loadImage(file)).dataUrl,picture.dataUrl);
  }
});

test('image guidance distinguishes text-only models, native inputs and unknown capabilities', () => {
  for (const harness of ['codex','stepcode','gemini','qwen']) {
    assert.equal(imageDelivery(harness,true,[picture]).allowed,true);
    assert.equal(imageDelivery(harness,false,[picture]).allowed,false);
    assert.match(imageDelivery(harness,undefined,[picture]).note,/尚未确认/);
  }
  const pdf = {kind:'document'};
  assert.equal(imageDelivery('qwen',true,Array(5).fill(picture)).allowed,false);
  for (const harness of ['stepcode','codex']) assert.equal(imageDelivery(harness,true,[pdf]).allowed,false);
  assert.equal(imageDelivery('qwen',true,[pdf],'openai-responses',true).allowed,false);
  assert.equal(imageDelivery('qwen',true,[pdf],'openai-chat',false).allowed,false);
  assert.equal(imageDelivery('gemini',false,[pdf],'gemini',true).allowed,true);
  assert.equal(imageDelivery('gemini',false,[picture,pdf],'gemini',true).allowed,false);
  const request = {runId:'run', harness:'stepcode', prompt:'test', images:[picture]};
  assert.doesNotThrow(() => validateRun(request));
  assert.throws(() => validateRun({...request,harness:'codex',images:Array(6).fill(picture)}), /5/);
});

test('Qwen attachment guidance waits for detection and follows the model, protocol and installed release', async () => {
  const availability = new Map();
  const chat = {harness:'qwen',providerId:'fixture',model:'test'};
  const model = {id:'test',pdfInput:true};
  const connection = {protocol:'openai-chat',models:[model]};
  const renderer = {availability,imageDelivery,chatConnection:()=>connection,
    CognixModelCapabilities:require('../build/shared/model-capabilities.js')};
  const source = await fs.readFile(path.join(__dirname,'../renderer/attachments.js'),'utf8');
  require('node:vm').runInNewContext(source,renderer);
  const send = (file=picture) => renderer.deliveryFor(chat,[file]);
  assert.equal(send().allowed,false);
  assert.match(send().note,/检测/);
  availability.set('qwen',{version:'1.0.0-preview.2'});
  assert.equal(send().allowed,false);
  model.imageInput = true;
  assert.equal(send().allowed,true);
  assert.equal(send({kind:'document'}).allowed,false);
  connection.protocol = 'anthropic-messages';
  assert.equal(send().allowed,false);
  connection.protocol = 'openai-responses';
  assert.equal(send().allowed,true);
  availability.set('qwen',{version:'1.0.0-preview.99'});
  assert.equal(send().allowed,false);
  availability.set('qwen',{version:'0.28.6'});
  connection.protocol = 'openai-chat';
  assert.equal(send({kind:'document'}).allowed,true);
});

test('Rust delivers isolated image snapshots on original and resumed Codex turns, then removes staging files', async t => {
  const cwd = await tempDir(t);
  const extension = process.platform === 'win32' ? '.exe' : '';
  const paths = {
    executable:path.join(__dirname, '..','native','target','release','cognix-bridge'+extension),
    env:{...process.env, CODEX_HOME:cwd, COGNIX_HARNESS_DIR:cwd, COGNIX_USER_HARNESS_DIR:''},
    imageDirectory:path.join(cwd,'staging area'),
  };
  await fs.mkdir(path.join(cwd,'launchers'));
  const stale = path.join(paths.imageDirectory,'run-Ab1Cd2');
  await fs.mkdir(stale,{recursive:true});
  await fs.writeFile(path.join(stale,'1.png'),Buffer.from(png,'base64'));
  await fs.copyFile(process.execPath, path.join(cwd,'node'+extension));
  await fs.writeFile(path.join(cwd,'launchers','codex.cjs'), `
    const fs = require('node:fs');
    const argv = process.argv.slice(2);
    let prompt = '';
    process.stdin.setEncoding('utf8').on('data', chunk => prompt += chunk).on('end', () => {
      const inputs = argv.flatMap((arg,i) => arg === '--image' ? [fs.readFileSync(argv[i+1], 'base64')] : []);
      const text = JSON.stringify({argv,inputs,prompt});
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
    });`);
  await fs.writeFile(path.join(cwd,'models_cache.json'),JSON.stringify({models:[
    {slug:'text-model',input_modalities:['text']},
  ]}));
  const request = {runId:'images',harness:'codex',prompt:'inspect',images:[picture,picture]};
  assert.throws(() => launchTurn(paths,{...request,model:'text-model'},cwd,()=>{}),/不支持图片/);
  for (const sessionId of [undefined, 'existing-session']) {
    const events = [];
    await launchTurn(paths,{...request,sessionId},cwd,e => events.push(e)).closed;
    assert.deepEqual(events.map(e=>e.type), ['delta','done'],JSON.stringify(events));
    const {argv,inputs,prompt} = JSON.parse(events[0].text);
    assert.deepEqual(inputs, [png,png]);
    assert.equal(prompt, 'inspect');
    assert.equal(argv.includes('resume'), Boolean(sessionId));
    assert.equal(argv.includes('existing-session'), Boolean(sessionId));
    assert.deepEqual(await fs.readdir(paths.imageDirectory),[]);
  }
  const events = [];
  await launchTurn(paths,{...request,images:[picture,{...picture,dataUrl:'file:///private'}]},cwd,e=>events.push(e)).closed;
  assert.deepEqual(events.map(e=>e.type), ['error']);
  assert.deepEqual(await fs.readdir(paths.imageDirectory),[]);
  const stopped = [];
  const preparing = launchTurn(paths,request,cwd,e=>stopped.push(e));
  await Promise.all([preparing.stop(),preparing.stop()]);
  assert.deepEqual(stopped,[{type:'cancelled'}]);
  assert.deepEqual(await fs.readdir(paths.imageDirectory),[]);

  const store = new ConversationFile(path.join(cwd,'state.json'));
  await store.write({chats:[{messages:[{attachments:[picture]}]}]});
  const [reference] = (await store.read()).chats[0].messages[0].attachments;
  const lazyRequest = {...request,images:[reference]};
  const replay = [];
  await launchTurn({...paths,loadImage:image=>store.loadImage(image)},lazyRequest,cwd,e=>replay.push(e)).closed;
  assert.deepEqual(JSON.parse(replay[0].text).inputs,[png]);
  assert.equal(replay.at(-1).type,'done');

  const reading = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const duringRead = [];
  const delayed = launchTurn({...paths,loadImage:() => {
    reading.resolve();
    return hold.promise;
  }},lazyRequest,cwd,e=>duringRead.push(e));
  await reading.promise;
  const cancellation = delayed.stop();
  hold.resolve(picture);
  await cancellation;
  assert.deepEqual(duringRead,[{type:'cancelled'}]);
  assert.deepEqual(await fs.readdir(paths.imageDirectory),[]);
});
