'use strict';

const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const test = require('node:test');
const {LibraryStore} = require('./library.cjs');

function library(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'cognix-library-'));
  const store = new LibraryStore(directory);
  t.after(() => { store.close(); rmSync(directory, {recursive:true, force:true}); });
  return {directory, store};
}
const note = {kind:'text', name:'检查单.txt', format:'txt', text:'保存原文'};

test('library persists folders, favorite flags and referenceable snapshots across restarts', t => {
  const {store} = library(t);
  const original = {...note};
  const {id} = store.save(original);
  original.text = '已改动';
  const folder = store.change({type:'createFolder', name:'  计划  '}).folders[0];
  assert.equal(folder.name, '计划');
  store.change({type:'move', id, folderId:folder.id});
  store.change({type:'favorite', id, value:true});
  const draft = store.get(id);
  draft.text = '新草稿';
  store.close();
  const restored = store.list();
  assert.equal(restored.items[0].id, id);
  assert.equal(restored.items[0].folderId, folder.id);
  assert.equal(restored.items[0].favorite, true);
  assert.equal(restored.items[0].text, undefined);
  assert.equal(restored.items[0].snapshot, undefined);
  assert.equal(store.get(id).text, note.text);
  assert.equal(store.save(note).id, id);
  assert.notEqual(store.save({...note, text:'同名新内容'}).id, id);
  assert.equal(store.list().items.length, 2);
});

test('trash hides references, preserves existing chat copies and restores the same item', t => {
  const {store} = library(t);
  const {id} = store.save(note);
  const snapshot = store.get(id);
  assert.throws(() => store.change({type:'purge', id}), /移|不存在/);
  assert.equal(store.change({type:'trash', id}).items[0].trashed, true);
  assert.throws(() => store.get(id), /回收站/);
  store.change({type:'restore', id});
  assert.deepEqual(store.get(id), snapshot);
  store.change({type:'trash', id});
  assert.equal(store.save(note).id, id);
  assert.equal(store.list().items[0].trashed, false);
  store.change({type:'trash', id});
  assert.equal(store.change({type:'purge', id}).items.length, 0);
  assert.equal(snapshot.text, note.text);
});

test('failed library changes leave the prior state intact and can be retried', t => {
  const {store, directory} = library(t);
  const {id} = store.save(note);
  store.change({type:'createFolder', name:'Project'});
  assert.throws(() => store.change({type:'createFolder', name:' project '}), /同名/);
  assert.throws(() => store.change({type:'move', id, folderId:'missing'}), /文件夹/);
  const fault = new DatabaseSync(path.join(directory, 'materials.sqlite'));
  try {
    fault.exec('BEGIN IMMEDIATE');
    assert.throws(() => store.change({type:'favorite', id, value:true}), /locked/);
    assert.equal(store.list().items[0].favorite, false);
    fault.exec('ROLLBACK');
  } finally { fault.close(); }
  assert.equal(store.change({type:'favorite', id, value:true}).items[0].favorite, true);
  assert.throws(() => store.save({name:'bad.txt', text:{}}));
  assert.equal(store.list().items.length, 1);
});
