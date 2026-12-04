'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function configureQwenFixture(env, name) {
  // Qwen's Auto Mode strips Agent(...) rules. Use Ask Permissions and
  // preapprove only this named assistant in the disposable connection.
  const file = path.join(env.QWEN_HOME, 'settings.json');
  const config = JSON.parse(await fs.readFile(file, 'utf8'));
  config.tools = {...config.tools, approvalMode: 'default'};
  config.permissions = {...config.permissions, allow: ['Agent(' + name + ')']};
  await fs.writeFile(file, JSON.stringify(config));
}

function chooseQwenReply(body, state, {name, instruction}) {
  const schema = (body.tools || []).map(t => t.function).filter(Boolean);
  const names = schema.map(t => t.name);
  const history = body.messages || [];
  const child = history.some(m => m.role === 'system' && JSON.stringify(m.content).includes(instruction));
  const result = history.findLast(m => m.role === 'tool');
  const resultText = (result?.content || []).map(part => part.text).join('\n');
  const caller = history.flatMap(m => m.tool_calls || []).find(tc => tc.id === result?.tool_call_id)?.function;
  const call = (tool, args) => ({functionCall: {name: tool, args}});
  const receipt = resultText.match(/RECEIPT-[0-9a-f-]{36}/)?.[0];
  state.trace.push({child, names, returned: caller?.name});

  if (child) {
    state.childTools.push(names);
    assert.deepEqual(names, ['read_file'], 'Qwen exposed unexpected tools to the child');
    if (!result) {
      // Ask for an undeclared tool with harmless input inside the fixture.
      return call('write_file', {file_path: state.file + '.denied', content: 'Unexpected write'});
    }
    if (caller?.name === 'write_file') {
      assert.match(resultText, /not found|not allowed|unavailable|not available|not in|not permitted|unknown tool/i);
      state.childWriteRejected = true;
      return call('read_file', {file_path: state.file});
    }
    assert.equal(caller?.name, 'read_file');
    assert.ok(receipt, 'Child read_file did not return the independent workspace receipt');
    state.childReceipt = receipt;
    return {text: receipt};
  }

  // Qwen can issue separate memory-maintenance requests with prior chat
  // history. Those requests never count as parent or subagent evidence.
  if (!names.includes('tool_search') || !names.includes('tool_call')) return {text: 'No memory updates.'};
  if (!result) return call('tool_search', {query: 'select:agent'});
  if (caller?.name === 'tool_search') {
    assert.match(resultText, /"name"\s*:\s*"agent"/);
    return call('tool_call', {name: 'agent', arguments: {
      subagent_type: name, description: 'Read local receipt',
      prompt: 'Read receipt.txt and return its contents.', run_in_background: false,
    }});
  }
  assert.equal(caller?.name, 'tool_call');
  const delegated = JSON.parse(caller.arguments);
  assert.equal(delegated.name, 'agent');
  assert.equal(delegated.arguments.subagent_type, name);
  if (state.disabled) {
    assert.ok(resultText.includes('Subagent "' + name + '" not found'), resultText);
    state.denial = resultText;
    return {text: 'No workspace assistant available.'};
  }
  assert.ok(state.childWriteRejected, 'No native rejection of the child write attempt');
  assert.ok(receipt && receipt === state.childReceipt, 'Parent did not receive the native child result: ' + resultText.slice(-400));
  state.parentReceipt = receipt;
  return {text: receipt};
}

module.exports = {configureQwenFixture, chooseQwenReply};
