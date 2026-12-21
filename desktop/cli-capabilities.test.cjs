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
    assert.equal(features.questions,['codex','zcode'].includes(harness) || version === '1.0.0-preview.2');
    assert.equal(features.extensionQuestions,harness==='stepcode');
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

test('question support, plan and permission verification do not imply one another',()=>{
  for (const version of ['0.28.6','0.30.3','0.30.5','1.0.0-preview.2'])
    assert.equal(cliCapabilities('qwen',version).questions,true);
  for (const version of ['2.1.345','2.1.348'])
    assert.equal(cliCapabilities('claude',version).questions,true);
  assert.equal(cliCapabilities('claude','2.1.349').questions,false);
  assert.equal(cliCapabilities('gemini','0.75.0-preview.0').questions,false);
  assert.equal(approvalFor('gemini','0.71.1').modes.text.includes('plan'),false);
  assert.ok(approvalFor('gemini','0.75.0-preview.1').modes.text.includes('gemini-full-access'));
  assert.deepEqual(approvalFor('gemini','0.75.0-preview.99').modes.text,['ask']);
  assert.deepEqual(approvalFor('codex','0.180.0-alpha.2').modes.text,['ask']);
});

test('Claude questions return answer labels and never authorize tools',()=>{
  const {choiceQuestions}=require('./choice-questions.cjs');
  const q={question:'Colors?',header:'Colors',multiSelect:true,options:[{label:'Green',value:'G'},{label:'Blue'}]};
  const form=choiceQuestions([q]);
  assert.equal(form.respond({decision:'answer',answers:{answer_0:['Blue','Green']}}).content.answers['Colors?'],'Blue, Green');
  assert.deepEqual(form.respond({decision:'cancel'}),{action:'cancel'});
  for (const action of [{decision:'allow'},{decision:'answer',answers:{}},{decision:'answer',answers:{answer_0:['Blue','Blue']}}])
    assert.throws(()=>form.respond(action));
  const redacted=choiceQuestions([q],{contains:value=>value.includes('private-token')});
  assert.throws(()=>redacted.respond({decision:'answer',answers:{answer_0:['private-token']}}),/密钥/);
  assert.equal(choiceQuestions([q,q]),undefined);
  assert.equal(choiceQuestions([q],{contains:()=>true}),undefined);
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

test('live capability flags override stale version data without enabling unrelated powers',async ()=>{
  for (const [id,version,other] of [['claude','2.1.352','2.1.499'],['antigravity','1.5.31','1.6.98'],['gemini','0.74.1','0.75.0-preview.99']]) {
    const mode = id+'-full-access';
    assert.equal(approvalFor(id,version,false).modes.text.includes(mode),false);
    assert.deepEqual(approvalFor(id,other).modes.text,['ask']);
    assert.deepEqual(approvalFor(id,other,true).modes.text,['ask',mode]);
    const events=[];
    await beginTurn({paths:{executable:'unused',interactiveApprovals:true},request:{harness:id,approvalMode:mode,approvalVersion:version},
      adapter:{start(){throw new Error('should not start');}},emit:event=>events.push(event),
      currentHarnessVersion:async paths=>{paths.nativeApproval=false;return version;}}).closed;
    assert.match(events.at(-1).message,/重新检测/);
  }
  assert.deepEqual(approvalFor('deepseek','0.9.0',true).modes.text,['ask']);
  assert.deepEqual(approvalFor('qwen','1.0.0-preview.999',true).modes.text,['ask']);
});
