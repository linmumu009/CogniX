'use strict';

const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const test = require('node:test');
const {LibraryStore} = require('./library.cjs');
const cards = require('../renderer/flashcards-model.js');
const quiz = require('../renderer/quiz-model.js');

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

test('flashcard suggestions recognize several reply styles and leave ordinary prose editable', () => {
  assert.deepEqual(cards.suggest('**问：什么是甲？**\n**答：** A\n补充。\n\n问题: 什么是乙？\n答案：B','ignored'),
    [{front:'什么是甲？',back:'A\n补充。'},{front:'什么是乙？',back:'B'}]);
  assert.deepEqual(cards.suggest('- **术语**：解释\n- 术语 2: 第二条\n~~~md\nQ: omit\nA: omit\n~~~'),
    [{front:'术语',back:'解释'},{front:'术语 2',back:'第二条'}]);
  assert.deepEqual(cards.suggest('## 答案主题\n正文。'),[{front:'答案主题',back:'正文。'}]);
  assert.deepEqual(cards.suggest('一段普通回答。','原提问'),[{front:'原提问',back:'一段普通回答。'}]);
  assert.deepEqual(cards.shuffle([0,1,2],() => 0),[1,2,0]);
});

test('flashcard content and progress commit together, survive restart and refuse stale window writes', t => {
  const {store} = library(t);
  const deck = {title:'基础知识',cards:[{front:' A ',back:'1'},{front:'B',back:'2'}],
    round:{order:[1,0],results:[false],revealed:true}};
  store.database().exec("CREATE TRIGGER deny_flashcards BEFORE INSERT ON study_progress BEGIN SELECT RAISE(ABORT,'review write failed'); END");
  assert.throws(() => store.saveStudy('flashcards',deck),/review write failed/);
  assert.equal(store.list().items.length,0);
  store.database().exec('DROP TRIGGER deny_flashcards');
  assert.throws(() => store.saveStudy('flashcards',{...deck,cards:[{front:'',back:'2'}]}),/正反面/);
  const saved = store.saveStudy('flashcards',deck);
  store.close();
  assert.deepEqual(store.openStudy('flashcards',saved.id),saved);
  assert.equal(saved.cards[0].front,'A');
  assert.deepEqual(cards.missed(saved.round),[1]);
  assert.equal(JSON.parse(store.get(saved.id).text).round,undefined);
  const retry = cards.newRound(2,[1]);
  assert.throws(() => store.updateStudy('flashcards',saved.id,saved.revision,{...retry,order:[0,0]}),/练习记录/);
  const updated = store.updateStudy('flashcards',saved.id,saved.revision,retry);
  assert.deepEqual(store.updateStudy('flashcards',saved.id,saved.revision,saved.round),{...updated,conflict:true});
  assert.deepEqual(store.saveStudy('flashcards',deck),{...updated,existing:true});
  store.change({type:'trash',id:saved.id});
  assert.throws(() => store.openStudy('flashcards',saved.id),/回收站/);
  store.change({type:'restore',id:saved.id});
  assert.deepEqual(store.openStudy('flashcards',saved.id).round,retry);
  store.change({type:'trash',id:saved.id});
  store.change({type:'purge',id:saved.id});
  assert.equal(store.database().prepare('SELECT count(*) AS n FROM study_progress').get().n,0);
});

test('single-choice quizzes validate choices, grade retries and restore without mixing flashcard progress', t => {
  const {store} = library(t);
  const suggestions = quiz.fromReply('问：甲\n答：一\n问：乙\n答：二');
  assert.deepEqual(suggestions.map(row => row.options[row.correct]),['一','二']);
  assert.throws(() => quiz.deck([{prompt:'A',options:['ｘ','X'],correct:0}]),/不能重复/);
  const questions = [{prompt:'A',options:['X','Y'],correct:1},{prompt:'B',options:['X','Y','Z'],correct:2}];
  const saved = store.saveStudy('quiz',{title:'测验',questions,round:{order:[1,0],answers:[0]}});
  assert.deepEqual(quiz.marked(questions,saved.round).map(row => [row.id,row.right]),[[1,false]]);
  assert.throws(() => store.openStudy('flashcards',saved.id),/类型不符/);
  assert.throws(() => store.updateStudy('quiz',saved.id,saved.revision,{order:[1,0],answers:[2,2]}),/作答记录/);
  const graded = store.updateStudy('quiz',saved.id,saved.revision,{order:[1,0],answers:[0,1]});
  assert.deepEqual(quiz.marked(questions,graded.round).map(row => row.right),[false,true]);
  const retry = quiz.newRound(questions.length,[1]);
  store.updateStudy('quiz',saved.id,graded.revision,retry);
  store.close();
  assert.deepEqual(store.openStudy('quiz',saved.id).round,retry);
  assert.equal(JSON.parse(store.get(saved.id).text).round,undefined);
});
