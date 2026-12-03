'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
const {LibraryStore} = require('./library.cjs');
const {ArtifactStore, TurnOutputs} = require('./artifacts.cjs');
const {artifactComments} = require('./artifact-comments.cjs');

test('comments belong to a registered turn artifact across retries, moved files, and restarts', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cognix-comments-')));
  const library = new LibraryStore(path.join(root, 'data'));
  let store = new ArtifactStore(library);
  t.after(async () => { library.close(); await fs.rm(root, {recursive:true, force:true}); });
  const filename = path.join(root, 'figure.png');
  async function register() {
    const turn = new TurnOutputs(root);
    turn.add(filename);
    return (await store.finish(turn)).artifacts[0].id;
  }
  await fs.writeFile(filename, 'first bytes');
  const first = await register();
  await fs.writeFile(filename, 'revised bytes');
  const second = await register();
  const op = {type:'add', id:randomUUID(), text:'  检查图注。  '};
  assert.equal(artifactComments(store, first, op)[0].text, '检查图注。');
  assert.equal(artifactComments(store, first, op).length, 1);
  assert.throws(() => artifactComments(store, first, {...op, text:'不同意见'}), /已保存/);
  assert.throws(() => artifactComments(store, first, {...op, text:' '}), /输入/);
  assert.throws(() => artifactComments(store, filename, op), /记录/);
  assert.deepEqual(artifactComments(store, second), []);
  artifactComments(store, second, {type:'remove', id:op.id});
  await fs.rename(filename, path.join(root, 'moved.png'));
  library.close();
  store = new ArtifactStore(library);
  assert.equal((await store.preview(first)).status, 'missing');
  assert.equal(artifactComments(store, first)[0].id, op.id);
  assert.deepEqual(artifactComments(store, first, {type:'remove', id:op.id}), []);
});
