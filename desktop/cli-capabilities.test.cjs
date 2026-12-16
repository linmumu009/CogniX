'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {cliCapabilities,available} = require('../build/shared/model-capabilities.js');
const {coreEvent} = require('../build/shared/desktop-ipc.js');
const {approvalFor,canPromptAcp} = require('./approval-modes.cjs');
const {codexPermissions} = require('./codex-permissions.cjs');
const {beginTurn} = require('./harness-turn.cjs');
const {zcodeQuestions} = require('./zcode-turn.cjs');

test('each stable and preview adapter has independently scoped capabilities', () => {
  for (const [harness,version,mode] of [
    ['qwen','0.30.0','auto-edit'],['qwen','1.0.0-preview.2','qwen-full-access'],
    ['gemini','0.73.0','auto_edit'],['gemini','0.74.0-preview.0','auto_edit'],
    ['stepcode','0.2.0','confirm'],['antigravity','1.5.30','ask'],['zcode','0.18.0','plan'],
    ['codex','0.177.4','guardian'],['codex','0.178.0-alpha.5','guardian'],['codex','0.178.0','guardian'],
  ]) {
    const features = cliCapabilities(harness,version);
    const {modes} = approvalFor(harness,version);
    assert.ok(modes.text.includes(mode));
    assert.equal(features.media,Boolean(modes.media));
    assert.equal(features.questions,['codex','stepcode','zcode'].includes(harness));
    if (features.qwenV1) assert.equal(features.temporary,false);
    if (harness === 'codex') {
      const {params,confirmed}=codexPermissions({codexVersion:version},'guardian');
      assert.equal(params.approvalsReviewer,'auto_review');
      const result = {approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:{type:'workspaceWrite',networkAccess:false}};
      assert.equal(confirmed(result),true);
      assert.equal(confirmed({...result,approvalsReviewer:'user'}),false);
      assert.equal(confirmed({...result,sandbox:{type:'dangerFullAccess'}}),false);
    }
  }
  assert.deepEqual(available('qwen',{reasoningLevels:['high']},'openai-chat',{model:'qwen4-max',version:'0.30.0'}),['high']);
  assert.equal(approvalFor('qwen','0.30.0').modes.text.includes('qwen-full-access'),false);
  assert.equal(approvalFor('qwen','1.0.0-preview.2').modes.temporary,undefined);
  assert.equal(approvalFor('codex','')?.modes,undefined);
  for (const id of ['qwen','gemini','codex']) {
    assert.deepEqual(approvalFor(id,'0.999.0').modes.text,['ask']);
    assert.equal(cliCapabilities(id,'0.999.0').reasoning,false);
  }
});

test('desktop prompts do not cross explicit denials, temporary sessions or unattended work', () => {
  const normal={interactiveApprovals:true};
  for (const mode of ['ask','auto-edit','auto_edit','auto',undefined]) {
    assert.equal(canPromptAcp(normal,mode),true);
    assert.equal(canPromptAcp({...normal,ephemeral:true},mode),false);
    assert.equal(canPromptAcp({...normal,qwenSubscription:true},mode),false);
    assert.equal(canPromptAcp({},mode),false);
  }
  for (const mode of ['default','plan']) assert.equal(canPromptAcp(normal,mode),false);
});

test('a changed binary cannot consume an approval intended for the previous version',async () => {
  const events = [];
  await beginTurn({paths:{executable:'unused'},request:{harness:'codex',approvalMode:'codex-full-access',approvalVersion:'0.173.0'},
    adapter:{start(){throw new Error('should not start');}},emit:event=>events.push(event),
    currentHarnessVersion:async ()=>'0.177.4'}).closed;
  assert.match(events.at(-1).message,/版本已变化/);
});

test('ZCode questions preserve native values, multi-select and custom answers without granting permissions', () => {
  const options=[{label:'蓝',value:'blue'},{label:'绿',value:'green'}];
  const p={toolName:'AskUserQuestion',questions:[
    {question:'颜色',header:'颜色',options,multiSelect:true},{question:'说明',header:'说明',options},
  ]};
  const {preview,respond} = zcodeQuestions(p);
  assert.ok(coreEvent('run:event',{type:'request',runId:'run',requestId:'request',kind:'question',
    title:'ZCode',questions:preview,decisions:['answer','cancel']}));
  assert.equal(preview[0].options[0].value,undefined);
  const answer = respond({decision:'answer',answers:{answer_0:['蓝','绿'],answer_1:'手填'}});
  assert.equal(answer.action,'accept');
  assert.deepEqual(answer.content.answer_0,['blue','green']);
  assert.equal(answer.content.answers['颜色'],'blue, green');
  assert.equal(answer.content.answers['说明'],'手填');
  assert.throws(()=>respond({decision:'answer',answers:{answer_0:[],answer_1:'test'}}));
  assert.throws(()=>respond({decision:'allow'}));
  assert.deepEqual(respond({decision:'cancel'}),{action:'cancel'});
  assert.equal(zcodeQuestions({...p,toolName:'ExitPlanMode'}),undefined);
  assert.equal(zcodeQuestions(p,{contains:()=>true}),undefined);
});
