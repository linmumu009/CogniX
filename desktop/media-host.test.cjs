'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {MediaHost} = require('./media-host.cjs');
const url = 'app://cognix/index.html';

test('microphone access is scoped to an approved window, audio type, origin and operation',async () => {
  const host = new MediaHost({notify(){}});
  const audio = {mediaTypes:['audio'],isMainFrame:true};
  const can = (owner,requesting=url,details=audio) => host.permits(owner,'media',requesting,details,false);
  let allow;
  const pending = host.requestMic(1,'realtime','first',() => new Promise(r => {allow=r;}));
  assert.equal(can(1),false);
  await host.stop(1);
  allow(true);
  assert.equal(await pending,false);
  assert.equal(await host.requestMic(1,'dictation','second',async () => true),true);
  assert.equal(can(1),true);
  assert.equal(can(2),false);
  assert.equal(can(1,'https://localhost/'),false);
  assert.equal(can(1,url,{...audio,isMainFrame:false}),false);
  assert.equal(can(1,url,{mediaTypes:['audio','video']}),false);
  assert.equal(host.permits(1,'media','app://cognix',{mediaType:'video'},true),false);
  assert.equal(host.permits(1,'media','app://cognix',{mediaType:'audio'},true),true);
  host.releaseMic(1,'first');
  assert.equal(can(1),true);
  host.releaseMic(1,'second');
  assert.equal(can(1),false);
  assert.equal(host.busy,false);
});

test('media uses the selected provider revision and disconnecting it stops an established call',async () => {
  const stopped = [], opened = [];
  const conn = {id:'fixture',revision:'v2',protocol:'openai-responses'};
  const host = new MediaHost({resolve:async () => conn,notify:owner => stopped.push(owner),
    services:{realtime:async (_entry,_request,connection) => {opened.push(connection.id);return 'SDP';}}});
  const entry = {id:5}, request = {providerId:conn.id,providerRevision:'v2',model:'test'};
  await assert.rejects(host.run(entry,'realtime',request),/麦克风/);
  await host.requestMic(5,'realtime','voice',async () => true);
  await assert.rejects(host.run(entry,'realtime',{...request,providerId:'chatgpt:account'}),/供应商/);
  await assert.rejects(host.run(entry,'realtime',{...request,providerRevision:'v1'}),/变化/);
  assert.equal(await host.run(entry,'realtime',request),'SDP');
  assert.deepEqual(opened,['fixture']);
  assert.equal(host.busy,true);
  await host.stopProvider('unrelated');
  assert.deepEqual(stopped,[]);
  await host.stopProvider('fixture');
  assert.deepEqual(stopped,[5]);
  assert.equal(host.busy,false);
});
