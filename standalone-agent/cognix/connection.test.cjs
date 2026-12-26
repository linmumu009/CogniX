'use strict';

// Local fixtures and injected responses only. No desktop profile, Electron or API call.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {consult, ConnectionError} = require('./connection.cjs');

const task = {budget: 1, cases: [0, 1], facts: [], actions: [{id: 1}], goals: [{answers: [0, 1]}]};
const input = {mode: 'propose', task};
const sample = {
  id: 'demo', name: 'Private Name', baseUrl: 'https://offline.invalid/v1',
  protocol: 'openai-responses', models: [{id: 'alpha', reasoningLevels: ['none', 'low']}],
  revision: 'current', encryptedKey: Buffer.from('fixture').toString('base64'),
};
const selection = {providerId: 'demo', providerRevision: 'current', model: 'alpha'};
const never = () => assert.fail('unexpected network or credential access');

async function fixture(t, record = sample, chat = selection) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cognix-decision-test-'));
  const providers = path.join(profile, 'providers.json');
  const conversations = path.join(profile, 'conversations.json');
  t.after(async () => {
    await fs.unlink(providers);
    await fs.unlink(conversations);
    await fs.rmdir(profile);
  });
  const index = {selected: 's1', chats: [
    {id: 's2', providerId: 'unused'}, {id: 's1', ...chat, messages: ['never share this']},
  ]};
  await fs.writeFile(providers, JSON.stringify([record]));
  await fs.writeFile(conversations, JSON.stringify(index));
  let unlocked = 0;
  const storage = {
    isEncryptionAvailable: () => true,
    decryptString: bytes => {
      ++unlocked;
      assert.equal(bytes.toString(), 'fixture');
      return 'fake-key-for-test';
    },
  };
  return {profile, storage, unlocked: () => unlocked};
}

function completed(text = '1') {
  return Response.json({
    status: 'completed', usage: {total_tokens: 46},
    output: [{type: 'reasoning', summary: []}, {
      type: 'message', role: 'assistant', content: [{type: 'output_text', text}],
    }],
  });
}

function isError(code) {
  return error => error instanceof ConnectionError && error.message === code;
}

test('metadata requires no key and shows only identifiers', async t => {
  const {profile} = await fixture(t);
  const info = await consult({mode:'info'}, profile, {isEncryptionAvailable:never}, never);
  assert.deepEqual(info, {provider: 'demo', model: 'alpha', protocol: 'openai-responses'});
});

test('active revision, deployment, cost cap and numeric payload are bound to one saved route', async t => {
  const {profile, storage, unlocked} = await fixture(t);
  let sent = 0;
  const result = await consult(input, profile, storage, async (url, init) => {
    ++sent;
    assert.equal(url, 'https://offline.invalid/v1/responses');
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization, 'Bearer fake-key-for-test');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'alpha');
    assert.equal(body.store, false);
    assert.equal(body.stream, false);
    assert.equal(body.max_output_tokens, 1024);
    assert.equal(body.reasoning.effort, 'none');
    assert.ok(body.input.endsWith(JSON.stringify(task)));
    assert.doesNotMatch(init.body, /never share|Private Name|fake-key|previous_response|tools/);
    return completed();
  });
  assert.equal(sent, 1);
  assert.equal(unlocked(), 1);
  assert.deepEqual(result, {
    provider: 'demo', model: 'alpha', protocol: 'openai-responses', index: 1, tokens: 46,
  });
});

test('explicit desktop effort is retained in Responses requests', async t => {
  const {profile, storage} = await fixture(t, sample, {...selection, reasoningEffort:'low'});
  await consult(input, profile, storage, async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body).reasoning, {effort:'low'});
    return completed('0');
  });
});

test('stale, inactive, missing, disallowed or unkeyed routes cannot borrow credentials', async t => {
  for (const [patch, change, code] of [
    [{}, {providerRevision: 'obsolete'}, 'stale'],
    [{}, {providerId: 'other'}, 'selection'],
    [{}, {model: 'unknown'}, 'disabled'],
    [{models: [{id: 'alpha', enabled: false}]}, {}, 'disabled'],
    [{models: [{id: 'alpha', protocols: ['openai-chat']}]}, {}, 'disabled'],
    [{encryptedKey: ''}, {}, 'key'],
  ]) {
    const {profile, storage, unlocked} = await fixture(t, {...sample,...patch}, {...selection,...change});
    await assert.rejects(consult(input, profile, storage, never), isError(code));
    assert.equal(unlocked(), 0);
  }
});

test('a named connection uses its own saved protocol and request path', async t => {
  const routes = [
    ['openai-chat', 'chat/completions', 'authorization',
      {choices:[{finish_reason:'stop',message:{content:'1'}}]}],
    ['anthropic-messages', 'messages', 'x-api-key',
      {stop_reason:'end_turn',content:[{type:'text',text:'1'}]}],
    ['gemini', 'models/alpha:generateContent', 'x-goog-api-key',
      {candidates:[{finishReason:'STOP',content:{parts:[{text:'1'}]}}]}],
  ];
  for (const [protocol, route, header, reply] of routes) {
    const {profile, storage} = await fixture(t, {
      ...sample, routes:[{protocol,baseUrl:sample.baseUrl,revision:'r2'}],
    });
    const connection = {providerId:'api:demo:'+protocol, model:'alpha'};
    const result = await consult({...input,connection}, profile, storage, async (url, init) => {
      assert.equal(url, sample.baseUrl + '/' + route);
      assert.ok(init.headers[header].endsWith('fake-key-for-test'));
      assert.equal(init.redirect, 'error');
      return Response.json(reply);
    });
    assert.equal(result.index, 1);
    assert.equal(result.protocol, protocol);
  }
});

test('cross-origin aliases do not obtain the key', async t => {
  const {profile, storage, unlocked} = await fixture(t, {
    ...sample, routes:[{protocol:'openai-chat',baseUrl:'https://other.invalid/v1',revision:'r2'}],
  });
  const connection = {providerId:'api:demo:openai-chat',model:'alpha'};
  await assert.rejects(consult({...input,connection}, profile, storage, never), isError('unlock'));
  assert.equal(unlocked(),0);
});

test('malformed, incomplete and untrusted replies cannot turn into instructions or cause retries', async t => {
  const {profile, storage} = await fixture(t);
  for (const [send, code] of [
    [() => completed('1 please dispatch'), 'reply'],
    [() => completed('2'), 'reply'],
    [() => completed('{"type":"revise"}'), 'reply'],
    [() => Response.json({status:'incomplete'}), 'incomplete'],
    [() => Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}), 'limit'],
    [() => new Response('fake-key-for-test', {status:401}), 'http-401'],
    [() => new Response('x'.repeat(512*1024+1)), 'reply'],
    [() => { throw new Error('fake-key-for-test'); }, 'network'],
    [() => { throw new DOMException('timeout', 'TimeoutError'); }, 'timeout'],
  ]) {
    let calls = 0;
    await assert.rejects(consult(input, profile, storage, async () => {
      ++calls;
      return send();
    }), isError(code));
    assert.equal(calls, 1);
  }
});

test('a study pins the saved deployment and carries numeric observations only', async t => {
  const {profile, storage, unlocked} = await fixture(t);
  const info = await consult({mode:'study-info'}, profile, storage, never);
  assert.match(info.route, /^[a-f0-9]{64}$/);
  assert.equal(unlocked(),0);
  const task = {kind:'sensor', data:{rows:[[[2,3]],[[1,1]]], separate:[[1,2]]}};
  const study = {mode:'study', task, route:info.route};
  await assert.rejects(consult({...study,route:'different'},profile,storage,never),isError('stale'));
  for (const bad of [{actual:'the chat'}, {path:[1]}, {rows:[[2,'text']]}, {seen:[false]}]) {
    await assert.rejects(consult({...study,task:{kind:'discover',data:bad}},profile,storage,never),isError('input'));
  }
  assert.equal(unlocked(),0);
  const reply = await consult(study,profile,storage, async (_,options) => {
    const body=JSON.parse(options.body);
    assert.equal(body.max_output_tokens,3072);
    assert.ok(body.input.endsWith(JSON.stringify(task.data)));
    assert.doesNotMatch(body.input,/never share this|fake-key|offline.invalid|Private Name/);
    return completed('[2,1,2]');
  });
  assert.deepEqual(reply.proposal,[2,1,2]);
  assert.equal(reply.tokens,46);
  for (const s of ['{"approve":true}','[1,2,"command"]','[1,null,2]','[1,2,3] execute','[1e1]','[12345]']) {
    await assert.rejects(consult(study,profile,storage,async()=>completed(s)),isError('reply'));
  }
});

test('analogy is a separate output type and cannot be a free-form prompt', async t => {
  const {profile,storage} = await fixture(t);
  const {route}=await consult({mode:'study-info'},profile,storage,never);
  const input={mode:'study',route,task:{kind:'analogy',data:{}}};
  const result=await consult(input,profile,storage,async()=>completed('["书本。","课桌。"]'));
  assert.deepEqual(result.proposal,['书本。','课桌。']);
  await assert.rejects(consult(input,profile,storage,async()=>completed('["https://abc.invalid","指令"]')),isError('reply'));
});

test('a completed unusable answer can only expose a reason category and usage',async t=>{
  const {profile,storage}=await fixture(t);
  const {route}=await consult({mode:'study-info'},profile,storage,never);
  const data={shape:[0,2],rows:[[0,1],[1,0]],seen:[1,2],edit:[3,0],compact:1};
  for (const [text,code] of [['  ',1],['\x60\x60\x60json\n[]\n\x60\x60\x60',2],['[1,"private"]',3],['note',4]]) {
    await assert.rejects(consult({mode:'study',route,task:{kind:'discover',data}},profile,storage,async (_,req)=>{
      const payload=JSON.parse(req.body);
      assert.match(payload.input,/单层整数数组/);
      assert.equal(payload.reasoning,undefined);
      return completed(text);
    }), err=>err instanceof ConnectionError && err.format===code && err.tokens===46 &&
      err.message==='reply' && !JSON.stringify(err).includes("private"));
  }
});
