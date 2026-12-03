'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {whiteboard} = require('./whiteboard.cjs');

test('whiteboards isolate projects, reject stale saves and preserve marks on invalid input', t => {
  const db = new DatabaseSync(':memory:'); t.after(()=>db.close());
  db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('A'),('B')");
  const projects={database:()=>db};
  const marks=[{type:'stroke',color:'teal',points:[[0,0],[1000,650]]},{type:'note',color:'ink',x:40,y:40,text:'结论'}];
  assert.deepEqual(whiteboard(projects,'A'),{revision:0,marks:[]});
  assert.deepEqual(whiteboard(projects,'A',{revision:0,marks}),{revision:1});
  assert.throws(()=>whiteboard(projects,'A',{revision:0,marks:[]}),/更新/);
  assert.throws(()=>whiteboard(projects,'A',{revision:1,marks:[{...marks[0],points:[[0,-1]]}]}),/笔迹/);
  assert.throws(()=>whiteboard(projects,'other'),/找不到/);
  assert.deepEqual(whiteboard(projects,'A'),{revision:1,marks});
  assert.deepEqual(whiteboard(projects,'B'),{revision:0,marks:[]});
});
