'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {TemporaryTurns} = require('./temporary-turn.cjs');
const {bridgePaths} = require('./bridge.cjs');
const {startProviderFixture} = require('../scripts/provider-fixture.cjs');

test('temporary turns isolate native storage, clean it before completion, and recover interrupted directories',async t => {
  const root = path.resolve(__dirname,'..'), profile = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-temporary-test-'));
  t.after(() => fs.rm(profile,{recursive:true,force:true,maxRetries:3}));
  const directory = path.join(profile,'temporary-runs'), orphan = path.join(directory,'turn-abcdef');
  await fs.mkdir(orphan,{recursive:true});await fs.writeFile(path.join(orphan,'transcript'),'interrupted');
  await fs.writeFile(path.join(directory,'keep'),'unrelated');
  const gateway = await startProviderFixture();t.after(() => gateway.close());
  const received = [];
  const paths = bridgePaths(root,false,'',profile);
  paths.env.CODEX_HOME = path.join(profile,'untouched');
  const turns = new TemporaryTurns({directory,bridge:() => paths,
    connectionFor:async () => ({id:'gateway',revision:'v1',protocol:'openai-responses',baseUrl:gateway.baseUrl,
      apiKey:gateway.apiKey,modelInfo:{reasoningLevels:['low','high']}}),
    emit:(id,event) => received.push([id,event])});
  await turns.init();
  assert.deepEqual(await fs.readdir(directory),['keep']);
  const request = {runId:'private-one',prompt:'Temporary question',providerId:'gateway',model:gateway.model,harness:'codex',reasoningEffort:'high'};
  await assert.rejects(turns.start(12,{...request,providerId:''}),/连接|供应商/);
  if (!require('node:fs').existsSync(path.join(paths.env.COGNIX_HARNESS_DIR,'codex','distribution.json'))) {
    t.diagnostic('Bundled Codex unavailable; the live inference check runs in the portable acceptance suite.');return;
  }
  await turns.start(12,request);
  assert.deepEqual(received.at(-1),[12,{type:'done',runId:request.runId}]);
  assert.ok(received.some(([id,e]) => id === 12 && e.type === 'delta' && e.text.includes('COGNIX-OK')));
  assert.equal(gateway.requests[0].reasoning?.effort,'high');
  assert.deepEqual(await fs.readdir(directory),['keep']);
  await assert.rejects(fs.stat(paths.env.CODEX_HOME),{code:'ENOENT'});
  await assert.rejects(fs.stat(paths.providerDirectory),{code:'ENOENT'});
});

test('late connection lookup cannot launch a turn after its owning window closes',async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-temporary-cancel-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true,maxRetries:3}));
  let allow,launched = false;
  const pending = new Promise(resolve => {allow=resolve;});
  const events = [];
  const turns = new TemporaryTurns({directory,bridge:() => {launched=true;},connectionFor:() => pending,
    emit:(id,event) => events.push([id,event])});
  await turns.init();
  const request = {runId:'one',harness:'codex',providerId:'provider',model:'test',prompt:'test'};
  const job = turns.start(1,request);
  await assert.rejects(turns.start(1,request),/等待/);
  await turns.stop(2);assert.equal(turns.busy,true);
  await turns.stopProvider('different');assert.equal(turns.busy,true);
  const stopped = turns.stopProvider('provider');
  allow({id:'provider'});await Promise.all([job,stopped]);
  assert.equal(launched,false);assert.equal(turns.busy,false);
  assert.equal(events.length,1);assert.equal(events[0][0],1);assert.equal(events[0][1].type,'cancelled');
  assert.deepEqual(await fs.readdir(directory),[]);
});
