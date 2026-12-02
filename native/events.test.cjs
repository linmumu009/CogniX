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
  assert.equal(replay('qwen', []).at(-1).type, 'error');
});
