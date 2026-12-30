'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {PrivacyData} = require('./privacy.cjs');
const {profile,seed} = require('../scripts/backup-fixture.cjs');

test('a confirmed clear interrupted after the catalog commit resumes at startup, preserving independent records', async t => {
  const base=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(base,'cognix-clear-recovery-'));
  const store = await profile(dir);
  t.after(async () => {
    store.library.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('cognix-clear-recovery-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  await seed(store);
  const host = {active:() => false,flush:async () => {},resetViews:async () => {},changed:() => {}};
  const privacy = new PrivacyData(store,host);
  (await store.shared.read()).historySnapshots=[{id:'detached',messages:[{text:'archived'}]}];
  const write = store.shared.file.write.bind(store.shared.file);
  store.shared.file.write = async () => {throw new Error('disk failure');};
  await assert.rejects(privacy.clear('history'),/disk failure/);
  assert.throws(()=>privacy.mutate(()=>{}),/完成恢复/);
  store.shared.file.write=write;
  const reopened = new PrivacyData(store,host);
  await reopened.init();
  assert.deepEqual((await store.shared.read()).chats,[]);
  assert.equal((await store.shared.file.read()).historySnapshots,undefined);
  assert.equal(store.projects.list().projects.length,1);
  assert.equal(store.projects.list().personalMemory,'个人记忆');
  await assert.rejects(fs.access(privacy.intent.filename));
  assert.deepEqual(await fs.readdir(store.shared.file.directory),[]);
  const stale = await store.shared.commit({edits:[{id:'chat-a',create:{id:'chat-a',messages:[],draft:'stale'}}]});
  assert.equal(stale.chats.length,0);
});

test('disabling saved history flushes once and drops an already queued draft from a peer while allowing a live reply to finish', async () => {
  let flushed=0;
  const fake={dataDirectory:'.',shared:{leases:new Map([['active',{owner:1}]])}};
  const privacy=new PrivacyData(fake,{flush:async()=>{flushed++;},changed:()=>{}});
  privacy.file.write=async()=>{};
  privacy.info=async()=>({...privacy.prefs});
  await privacy.update({historyEnabled:false});
  assert.equal(flushed,1);
  const edit=(id,set,messages=[])=>({id,change:{set,unset:[]},messages});
  const patch=privacy.historyPatch({edits:[
    edit('old',{draft:'late',headId:'newanswer'},[{id:'newanswer',create:{id:'newanswer'}}]),
    {id:'latechat',create:{id:'latechat',draft:'unsaved',messages:[]}},
    edit('active',{draft:'late on active'},[{id:'answer',change:{set:{status:'done'},unset:[]}}]),
  ]},1);
  assert.deepEqual(patch.edits.map(e=>e.id),['old','active']);
  assert.deepEqual(patch.edits[0].change.set,{});
  assert.deepEqual(patch.edits[0].messages,[]);
  assert.deepEqual(patch.edits[1].change.set,{});
  assert.equal(patch.edits[1].messages[0].change.set.status,'done');
});
