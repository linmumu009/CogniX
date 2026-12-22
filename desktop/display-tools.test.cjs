'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {punctuation,privateRanges} = require('../renderer/display-tools.js');

test('presentation ranges cover common private patterns and leave ordinary chat unchanged',()=>{
  const tokens=['sample@example.org','192.0.2.15','13800138000','sk-123456789abcdef','密码：样例密钥','Bearer sample_token'];
  const line=tokens.join('，');
  assert.deepEqual(privateRanges(line).map(([start,end])=>line.slice(start,end)),tokens);
  assert.deepEqual(privateRanges('发布 0.47.0，运行了 626 项测试'),[]);
});

test('punctuation rules avoid commands, paths, URLs, code blocks and inline code',()=>{
  const replace=value=>punctuation(value,value.length);
  for (const line of ['git diff -- ','https://example.org/...','/cmd "','D:\\path\\...','\x60\x60\x60js\nx -> ','\x60text\x60...'])
    assert.equal(replace(line),undefined,line);
  assert.deepEqual(replace('看看...'),[3,'……']);
  assert.deepEqual(replace('Hello...'),[3,'…']);
  assert.deepEqual(replace('方案 -> '),[4,' → ']);
  assert.deepEqual(replace('他说"'),[1,'“']);
  assert.deepEqual(replace('他说“好"'),[1,'”']);
});
