'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDecoder } = require('./events.cjs');

function replay(harness, records, terminal = { type: 'done' }) {
  const decode = createDecoder(harness);
  return [...records.flatMap(event => decode({ type: 'record', line: JSON.stringify(event) })), ...decode(terminal)];
}

test('Codex separates native session, activity and completed assistant messages', () => {
  const output = replay('codex', [
    { type: 'thread.started', thread_id: 'a-1' },
    { type: 'item.started', item: { type: 'command_execution' } },
    { type: 'item.completed', item: { type: 'agent_message', text: '结论' } },
  ]);
  assert.deepEqual(output, [{ type: 'session', id: 'a-1' },{ type: 'activity', text: 'command_execution' },{ type: 'text', text: '结论' },{ type: 'done' }]);
});

test('Gemini streams assistant content without duplicating the echoed user prompt', () => {
  const output = replay('gemini', [
    { type: 'init', session_id: 'a-2' },
    { type: 'message', role: 'user', content: 'prompt' },
    { type: 'message', role: 'assistant', content: 'hello' },
    { type: 'message', role: 'assistant', content: ' world' },
    { type: 'result', status: 'success' },
  ]);
  assert.equal(output.filter(e => e.type === 'text').map(e => e.text).join(''), 'hello world');
  assert.equal(output.at(-1).type, 'done');
});

test('Qwen terminal summary does not duplicate assistant message blocks', () => {
  const output = replay('qwen', [
    { type: 'system', session_id: 'a-3' },
    { type: 'assistant', session_id: 'a-3', message: { content: [{ type: 'text', text: 'response' }] } },
    { type: 'result', result: 'response', subtype: 'success', session_id: 'a-3' },
  ]);
  assert.deepEqual(output.map(e => e.type), ['session', 'text', 'done']);
});

test('Step Code handles delta and message-end-only turns without duplicating text', () => {
  const end = text => ({ type: 'message_end', message: { role: 'assistant', content: [{type: 'text', text}] }});
  const output = replay('stepcode', [
    { type: 'session', id: 'a-4' },
    { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'one' } },
    end('one'), { type: 'message_start' }, end('two'),
  ]);
  assert.deepEqual(output.filter(e => e.type === 'text').map(e => e.text), ['one', '\n\ntwo']);
});

test('provider-level failure wins even after a partial answer and process exit zero', () => {
  const output = replay('codex', [
    { type: 'item.completed', item: { type: 'agent_message', text: 'partial' } },
    { type: 'turn.failed', error: { message: 'No credentials' } },
  ]);
  assert.deepEqual(output.at(-1), { type: 'error', text: 'No credentials' });
  assert.deepEqual(replay('qwen', []).at(-1), {type:'done',emptyText:true});
  assert.equal(replay('qwen', [], {type:'error',text:'CLI failed'}).at(-1).type, 'error');
});

test('only completed file writes produce paths for the desktop artifact registry', () => {
  const changed = (harness, records) => replay(harness,records).filter(e=>e.type==='fileChange').map(e=>e.path);
  const changes = [{kind:'add',path:'out.txt'},{kind:'update',path:'changed.md'},{kind:'delete',path:'old.txt'}];
  assert.deepEqual(changed('codex', ['failed','completed'].map(status=>({
    type:'item.completed',item:{type:'file_change',status,changes},
  }))), ['out.txt','changed.md']);
  assert.deepEqual(changed('gemini', [
    {type:'tool_use',tool_id:'r',tool_name:'read_file',parameters:{file_path:'input.txt'}},
    {type:'tool_result',tool_id:'r',status:'success'},
    {type:'tool_use',tool_id:'w',tool_name:'write_file',parameters:{file_path:'out.txt'}},
    {type:'tool_use',tool_id:'e',tool_name:'replace',parameters:{file_path:'other.txt'}},
    {type:'tool_result',tool_id:'e',status:'error'},{type:'tool_result',tool_id:'w',status:'success'},
    {type:'tool_result',tool_id:'w',status:'success'},
  ]), ['out.txt']);
  assert.deepEqual(changed('qwen', [
    {type:'assistant',message:{content:[{type:'tool_use',id:'x',name:'edit',input:{file_path:'notes.md'}}]}},
    {type:'user',message:{content:[{type:'tool_result',tool_use_id:'x',content:'ok'}]}},
  ]), ['notes.md']);
  assert.deepEqual(changed('stepcode', [
    {type:'tool_execution_start',toolCallId:'1',toolName:'write',args:{path:'fig.png'}},
    {type:'tool_execution_end',toolCallId:'2',isError:false},
    {type:'tool_execution_end',toolCallId:'1',isError:false},
  ]), ['fig.png']);
});

test('Qwen persisted goal queries can complete on native state alone and unrelated empty turns still fail',() => {
  const state = goal => ({type:'stream_event',session_id:'goal-session',event:{type:'goal_state',goal_state:{v:2,goal,activity:'idle'}}});
  const goal = {objective:'核对文稿',status:'paused',turnCount:2,tokensUsed:100,tokenBudget:500};
  const decode = createDecoder('qwen',{goalCommand:true});
  const steps = decode({type:'record',line:JSON.stringify(state(goal))});
  assert.equal(steps.at(-1).goalRecorded,true);
  assert.match(steps.at(-1).detail,/核对文稿/);
  const result = decode({type:'done'}); assert.match(result[0].text,/已暂停/); assert.deepEqual(result.at(-1),{type:'done'});
  assert.deepEqual(replay('qwen',[state(null)]).at(-1),{type:'done',emptyText:true});
});
