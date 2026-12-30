'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {modes,approvalFor,supportsMode} = require('./approval-modes.cjs');

const source = readFileSync(path.join(__dirname,'../renderer/approval.js'),'utf8');
const channel = '使用 CLI 默认', auto = '自动批准', confirm = '请求批准';
const temporaryConfirm = '拒绝权限请求';

function fixture(approvalDefaults = {}) {
  const nodes = new Map();
  function $(id) {
    if (!nodes.has(id)) nodes.set(id,{
      id,contains:() => false,replaceChildren() {},getAttribute(key) {return this[key];},
      setAttribute(key,value) {this[key] = value;},querySelector:() => ({}),
    });
    return nodes.get(id);
  }
  const availability = new Map(Object.entries(modes).map(([id,modes]) => [id,{available:true,approval:{modes}}]));
  const window = {CognixPreferences:{current:{approvalDefaults}}};
  let rows;
  const context = {$,availability,window,document:{},uiText:zh => zh,provider:id => ({name:id}),syncSend() {},showManager() {},
    CognixModelCapabilities:require('../build/shared/model-capabilities.js'),chatConnection:id=>id==='vision' && {protocol:'openai-responses'},
    CognixSurfaces:{open(_trigger,_title,entries) {rows = Array.from(entries).filter(row => row.checked !== undefined);}}};
  vm.runInNewContext(source,context);
  const approval = window.CognixApproval;
  const chat = {harness:'stepcode',id:'a',messages:[]};
  function open(materials = []) {
    approval.composer(chat,materials);
    $('composerApproval').onclick();
    return rows;
  }
  function openTemporary(session) {
    approval.temporary(session,() => {});
    $('temporaryApproval').onclick();
    return rows;
  }
  return {approval,approvalDefaults,availability,chat,open,openTemporary,window,trigger:$('composerApproval')};
}

function selected(rows) {return rows.filter(row => row.checked).map(row => row.label);}
function choose(rows,label) {
  const matches = rows.filter(row => row.label === label);
  assert.equal(matches.length,1,'one menu option for '+label);
  matches[0].action();
}

test('the composer checks each CLI’s configured default on its sole native mode row', () => {
  const ui = fixture();
  for (const [harness,{text}] of Object.entries(modes)) {
    ui.chat.harness = harness;
    for (const mode of text) {
      ui.approvalDefaults[harness] = mode;
      const label = ui.approval.modeLabel(mode,harness), rows = ui.open();
      const labels = rows.map(row => row.label);
      assert.deepEqual(selected(rows),[label],harness+' '+mode);
      assert.equal(labels.filter(value => value === label).length,1,harness+' '+label);
      assert.ok(labels.every(value => !value.includes('桌面默认')));
      assert.equal(ui.approval.composerMode(ui.chat,[]).mode,mode);
    }
  }
});

test('Step overrides and channel fallback apply to the next send, and reselecting the default resumes inheritance', () => {
  const ui = fixture({stepcode:'step-auto'});
  const mode = () => ui.approval.composerMode(ui.chat,[]).mode;
  assert.deepEqual(selected(ui.open()),[auto]);
  for (const [label,expectedMode] of [[confirm,'confirm'],[channel,undefined]]) {
    choose(ui.open(),label);
    assert.deepEqual(selected(ui.open()),[label]);
    assert.equal(mode(),expectedMode);
    ui.approval.consumeComposer(ui.chat,[]);
    assert.deepEqual(selected(ui.open()),[auto]);
    assert.equal(mode(),'step-auto');
  }
  choose(ui.open(),confirm);
  choose(ui.open(),auto);
  ui.approvalDefaults.stepcode = 'confirm';
  assert.deepEqual(selected(ui.open()),[confirm]);
  assert.equal(mode(),'confirm');
});

test('Codex shows the four client permission presets and keeps an old restrictive default until changed', () => {
  const ui = fixture();
  ui.chat.harness = 'codex';
  const labels = ['请求批准','帮我批准','完全访问权限','自定义（config.toml）'];
  assert.deepEqual(ui.open().map(row => row.label),labels);
  assert.match(ui.open()[0].description,/工作区外.*联网/);
  assert.match(ui.open()[1].description,/风险.*批准或拒绝/);
  assert.equal(ui.open()[2].danger,true);
  assert.deepEqual(selected(ui.open()),[labels[0]]);
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,undefined);
  ui.approvalDefaults.codex = 'never';
  assert.deepEqual(ui.open().map(row => row.label),labels);
  assert.deepEqual(selected(ui.open()),[]);
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'never');
  assert.equal(ui.approval.composerMode(ui.chat,[]).invalid,false);
  choose(ui.open(),labels[0]);
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'ask');
  ui.approval.consumeComposer(ui.chat,[]);
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'never');
});

test('Antigravity distinguishes CLI defaults while ZCode always starts at ask', () => {
  const ui = fixture();
  const ask = '请求批准';
  ui.chat.harness = 'antigravity';
  assert.deepEqual(selected(ui.open()),[channel]);
  choose(ui.open(),ask);
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'ask');
  choose(ui.open(),channel);
  assert.deepEqual(selected(ui.open()),[channel]);
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,undefined);
  ui.chat.harness = 'zcode';
  assert.deepEqual(ui.open().map(row=>row.label),['变更前确认','自动编辑','自主模式','完全访问','计划模式']);
  assert.deepEqual(selected(ui.open()),['变更前确认']);
  assert.match(ui.trigger['aria-label'],/变更前确认$/);
  assert.match(ui.open()[2].description,/风险/);
  assert.ok(!ui.open().some(row=>row.label===channel));
});

test('a default no longer supported on this channel stays invalid until the user chooses a valid mode or falls back', () => {
  const ui = fixture({stepcode:'step-auto'});
  ui.availability.get('stepcode').approval.modes = {...modes.stepcode,media:['confirm']};
  const files = [{kind:'image'}];
  function invalidMenu() {
    const rows = ui.open(files);
    assert.equal(ui.approval.composerMode(ui.chat,files).invalid,true);
    assert.deepEqual(selected(rows),[]);
    assert.ok(!rows.some(row => row.label.includes(auto)));
    return rows;
  }
  for (const [label,expectedMode] of [[confirm,'confirm'],[channel,undefined]]) {
    choose(invalidMenu(),label);
    assert.deepEqual(selected(ui.open(files)),[label]);
    const {invalid,mode} = ui.approval.composerMode(ui.chat,files);
    assert.equal(invalid,false);
    assert.equal(mode,expectedMode);
    ui.approval.consumeComposer(ui.chat,files);
  }
  assert.deepEqual(selected(ui.open()),[auto]);
});

test('a temporary Step chat ignores desktop defaults and clears its own selection after use', () => {
  const ui = fixture({stepcode:'step-auto'}), session = {harness:{value:'stepcode'}};
  const rows = ui.openTemporary(session);
  assert.deepEqual(selected(rows),[channel]);
  assert.ok(!rows.some(row => row.label.includes(auto)));
  choose(rows,temporaryConfirm);
  assert.deepEqual(selected(ui.openTemporary(session)),[temporaryConfirm]);
  assert.equal(ui.approval.temporaryMode(session).mode,'confirm');
  assert.deepEqual(selected(ui.open()),[auto]);
  ui.approval.clearTemporary();
  assert.equal(ui.approval.temporaryMode(session).mode,undefined);
  assert.deepEqual(selected(ui.openTemporary(session)),[channel]);
});

test('DeepSeek distinguishes write scope from approval, preserves old denials and resets one-shot full access', () => {
  const ui = fixture();
  ui.chat.harness='deepseek';
  ui.availability.get('deepseek').approval=approvalFor('deepseek','0.3.0-rc.2');
  assert.deepEqual(ui.open().map(row=>row.label),['工作区内修改','仅可查看','仅限工作区','完全权限']);
  assert.deepEqual(selected(ui.open()),['工作区内修改']);
  assert.match(ui.trigger['aria-label'],/工作区内修改$/);
  assert.match(ui.open()[0].description,/额外权限时询问/);
  assert.match(ui.open()[2].description,/自动拒绝额外权限/);
  assert.equal(ui.open()[3].danger,true);
  ui.approvalDefaults.deepseek='never';
  assert.deepEqual(selected(ui.open()),['仅限工作区']);
  ui.window.confirm=message=>{assert.match(message,/DeepSeek Harness/);return false;};
  choose(ui.open(),'完全权限');
  assert.equal(ui.approval.confirmMode('deepseek-full-access',true),false);
  assert.deepEqual(selected(ui.open()),['仅限工作区']);
  ui.window.confirm=()=>true;
  choose(ui.open(),'完全权限');
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'deepseek-full-access');
  ui.approval.consumeComposer(ui.chat,[]);
  assert.deepEqual(selected(ui.open()),['仅限工作区']);
  choose(ui.open(),'仅可查看');
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'deepseek-read-only');
  for (const mode of ['deepseek-read-only','deepseek-full-access']) {
    assert.equal(supportsMode('deepseek',approvalFor('deepseek','0.9.9').modes,false,false,mode),false);
    assert.equal(supportsMode('deepseek',modes.deepseek,true,false,mode),false);
    assert.equal(supportsMode('deepseek',modes.deepseek,false,true,mode),false);
  }
});

test('Qwen preview limits full access to verified routes, with a warning and one-shot overrides', () => {
  const ui = fixture();
  ui.chat.harness='qwen';
  const preview = approvalFor('qwen','1.0.0-preview.2');
  ui.availability.get('qwen').approval=preview;
  assert.equal(preview.interactiveRequests,true);
  const labels = ['请求批准','自动批准编辑','自动审核','完全访问权限','计划模式'];
  assert.deepEqual(ui.open().map(row=>row.label),labels);
  assert.deepEqual(selected(ui.open()),['请求批准']);
  assert.equal(ui.open()[3].danger,true);
  ui.approvalDefaults.qwen='auto-edit';
  ui.window.confirm=message=>{assert.match(message,/修改或删除文件/);return false;};
  choose(ui.open(),'完全访问权限');
  assert.deepEqual(selected(ui.open()),['自动批准编辑']);
  assert.equal(ui.approval.confirmMode('qwen-full-access',true),false);
  ui.window.confirm=()=>true;
  choose(ui.open(),'完全访问权限');
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'qwen-full-access');
  ui.approval.consumeComposer(ui.chat,[]);
  assert.deepEqual(selected(ui.open()),['自动批准编辑']);
  ui.approvalDefaults.qwen='default';
  assert.equal(ui.approval.composerMode(ui.chat,[]).invalid,false);
  assert.deepEqual(selected(ui.open()),['拒绝权限请求']);
  choose(ui.open(),'请求批准');
  assert.equal(ui.approval.composerMode(ui.chat,[]).mode,'ask');
  for (const [version,temporary,media] of [['0.28.6',false,false],['1.0.0-preview.2',true,false],
    ['1.0.0-preview.99',false,true],['1.0.0-unknown',false,false]])
    assert.equal(supportsMode('qwen',approvalFor('qwen',version)?.modes,temporary,media,'qwen-full-access'),false);
});

test('legacy ACP approvals are explicit and not offered to Qwen subscription sessions', () => {
  const ui=fixture();
  for (const [id,version] of [['gemini','0.71.1'],['qwen','0.28.6']]) {
    ui.chat.harness=id;
    ui.availability.get(id).approval=approvalFor(id,version);
    for (const files of [[],[{kind:'image'}]]) {
      assert.deepEqual(selected(ui.open(files)),[channel]);
      choose(ui.open(files),'请求批准');
      assert.equal(ui.approval.composerMode(ui.chat,files).mode,'ask');
    }
  }
  ui.chat.providerId='qwen:subscription';
  assert.ok(!ui.open().some(row=>row.label==='请求批准' || row.label===ui.approval.modeLabel('qwen-yolo','qwen')));
});

test('a version switch invalidates a one-shot grant even when both menus have the same labels', () => {
  const ui = fixture({qwen:'ask'});
  ui.chat.harness = 'qwen';
  const install = version => ui.availability.set('qwen',{available:true,version,approval:approvalFor('qwen',version)});
  install('0.30.0');
  choose(ui.open(),'自动批准编辑');
  assert.equal(ui.approval.composerMode(ui.chat,[]).override,'auto-edit');
  install('1.0.0-preview.2');
  assert.deepEqual(selected(ui.open()),['请求批准']);
  assert.equal(ui.approval.composerMode(ui.chat,[]).override,'');
  assert.equal(ui.approval.composerMode(ui.chat,[{kind:'image'}]).unsupported,true);
  ui.chat.providerId='vision';
  assert.equal(ui.approval.composerMode(ui.chat,[{kind:'document'}]).unsupported,true);
  assert.deepEqual(ui.open([{kind:'image'}]).map(row=>row.label),ui.open().map(row=>row.label));
  assert.ok(supportsMode('qwen',approvalFor('qwen','1.0.0-preview.2').modes,false,true,'qwen-full-access'));
  ui.chat.providerId='qwen:subscription';
  assert.equal(ui.approval.composerMode(ui.chat,[]).unsupported,true);
  ui.chat.providerId='';
  install('1.0.0-preview.99');
  assert.deepEqual(ui.open().map(row=>row.label),['请求批准']);
  install('0.30.0');
  assert.deepEqual(selected(ui.open()),['请求批准']);
});

test('an unrecognized Codex without a negotiated mode can leave a stale override', () => {
  const ui = fixture({codex:'guardian'});
  ui.chat.harness = 'codex';
  ui.availability.set('codex',{available:true,version:'2.0.0'});
  choose(ui.open(),channel);
  assert.equal(ui.approval.composerMode(ui.chat,[]).invalid,false);
});

test('new elevated modes require confirmation for a one-shot grant and for a default',()=>{
  for (const [id,version,mode] of [
    ['claude','2.1.352','claude-full-access'],['qwen','0.30.2-preview.0','qwen-yolo'],
    ['gemini','0.75.0-preview.1','gemini-full-access'],['stepcode','0.2.1','step-full-access'],
    ['zcode','0.18.0','zcode-guarded'],['zcode','0.18.0','zcode-full-access'],
    ['antigravity','1.5.31','antigravity-full-access'],
  ]) {
    const ui = fixture();
    ui.chat.harness=id;
    ui.availability.set(id,{available:true,version,approval:approvalFor(id,version)});
    const label = ui.approval.modeLabel(mode,id);
    const before = ui.approval.composerMode(ui.chat,[]).mode;
    let confirms=0;
    ui.window.confirm = ()=>{confirms++;return false;};
    assert.equal(ui.open().find(row=>row.label===label)?.danger,true,mode);
    choose(ui.open(),label);
    assert.equal(ui.approval.composerMode(ui.chat,[]).mode,before);
    assert.equal(ui.approval.confirmMode(mode,true),false);
    assert.equal(confirms,2,mode);
    ui.window.confirm = ()=>true;
    choose(ui.open(),label);
    assert.equal(ui.approval.composerMode(ui.chat,[]).mode,mode);
    ui.approval.consumeComposer(ui.chat,[]);
    assert.equal(ui.approval.composerMode(ui.chat,[]).mode,before);
  }
});
