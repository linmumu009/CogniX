'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(id='codex',platform='Win32') {
  const calls = [];
  function element(tag,cls='',text='') {
    return Object.assign(new EventTarget(),{tag,cls,textContent:text,children:[],dataset:{},style:{setProperty() {}},
      append(...nodes) { this.children.push(...nodes); }, prepend(...nodes) { this.children.unshift(...nodes); },
      setAttribute(key,val) { this[key]=val; }, removeAttribute(key) { delete this[key]; },
      querySelectorAll(tag) { return this.children.filter(node => node.tag===tag); }});
  }
  const row = element('div'), window = {};
  let notify;
  let result, reject, checked=0;
  const api = {
    onHarnessMaintenance(callback) {notify=callback;}, harnessMaintenanceState:async () => ({revision:0,operations:[]}),
    checkHarnessUpdate() { checked++; return new Promise((ok,fail) => {result=ok;reject=fail;}); },
    installHarness:async (...args) => calls.push(args), openSource:async url => calls.push([url]),
  };
  const context = {window,api,Event,CognixModelCapabilities:require('../build/shared/model-capabilities.js'),navigator:{platform},uiText:value=>value,providerError:error=>error.message,
    element,button:(label,cls,click) => Object.assign(element('button',cls,label),{click}),
    document:{createTextNode:text => ({textContent:text}),querySelectorAll:() => [row]}};
  vm.runInNewContext(readFileSync(path.join(__dirname,'../renderer/approval.js'),'utf8'),context);
  vm.runInNewContext(readFileSync(path.join(__dirname,'../renderer/harness-updates.js'),'utf8'),context);
  window.CognixHarnessUpdates.append(row,{id},{available:true,version:'1.0.0',source:'系统 PATH',versionVerified:true,
    update:{state:'current',targetVersion:'1.0.0',canRollback:true,previousVersion:'0.9.0'}},async () => {});
  const actions=row.children.find(node => node.cls.includes('harness-maintenance-actions'));
  return {calls,notify,checked:() => checked,result:value => result({id,channel:'stable',token:'b'.repeat(64),...value}),reject:() => reject(new Error('offline')),
    button:op => actions.children.find(node => node.dataset.operation===op),
    status:row.children.find(node => node.cls.includes('harness-release-status'))};
}

test('version previews disclose precisely the capabilities tested for each agent',async()=>{
  for (const [id,version,label] of [['gemini','0.74.0','计划模式'],['claude','2.1.348','内置工具'],
    ['codex','0.180.0-alpha.2','原生分支']]) {
    const ui=fixture(id);
    const check=ui.button('check-official').click();
    ui.result({state:'unverified',latestVersion:version,targetVersion:version});
    await check;
    assert.ok(ui.status.textContent.includes(label));
    assert.equal(ui.calls.length,0);
  }
});

test('other agents remain actionable during concurrent installs, but moving storage blocks every row',()=>{
  const ui=fixture('claude','MacIntel');
  const check=ui.button('check-official');
  let revision=0;
  function active(...activeIds) {
    ui.notify({activeIds,activeId:activeIds[0],revision:++revision,operations:[]});
  }
  active('codex','deepseek');
  assert.equal(check.disabled,false);
  active('codex','claude');
  assert.equal(check.disabled,true);
  active('codex');
  assert.equal(check.disabled,false);
  active('storage');
  assert.equal(check.disabled,true);
  active();
  assert.equal(check.disabled,false);
});

for (const platform of ['Win32','MacIntel']) test(platform+' release discovery requires a click and warns and allows the selected untested release', async () => {
  const ui=fixture('codex',platform);
  const check=ui.button('check-official'), install=ui.button('official-update');
  assert.equal(ui.checked(),0);
  assert.equal(install.hidden,true);
  const checking=check.click();
  assert.equal(check.disabled,true);
  await check.click();
  assert.equal(ui.checked(),1);
  assert.match(ui.status.textContent,/正在查询/);
  const source='https://example.org/fixture';
  ui.result({state:'unverified',latestVersion:'2.0.0',targetVersion:'2.0.0',source});
  await checking;
  assert.equal(check.disabled,false);
  assert.match(ui.status.textContent,/官方稳定版 2\.0\.0.*尚未验证/);
  assert.equal(install.textContent,'安装稳定版 2.0.0');
  assert.deepEqual(ui.calls,[]);
  await ui.button('release-source').click();
  await install.click();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls)),[[source],['codex','official-update',{version:'2.0.0',channel:'stable',token:'b'.repeat(64)}]]);
  assert.equal(install.hidden,true);
  assert.ok(ui.button('rollback'));
});

test('a product tag is distinct from the CLI version and a failed recheck removes the install offer',async () => {
  const ui=fixture('zcode'), check=ui.button('check-official'), install=ui.button('official-update');
  let done=check.click();
  ui.result({state:'unverified',releaseVersion:'4.2.0',latestVersion:'',targetVersion:''});
  await done;
  assert.match(ui.status.textContent,/ZCode 产品发行版 4\.2\.0/);
  assert.doesNotMatch(ui.status.textContent,/CLI 4\.2\.0/);
  assert.equal(install.hidden,true);
  done=check.click();
  ui.result({state:'available',releaseVersion:'4.3.0',latestVersion:'1.2.0',targetVersion:'1.2.0'});
  await done;
  assert.equal(install.hidden,false);
  done=check.click();
  assert.equal(install.hidden,true);
  ui.reject();
  await done;
  assert.match(ui.status.textContent,/未能完成检查.*offline/);
  assert.equal(install.hidden,true);
  assert.deepEqual(ui.calls,[]);
});

test('switching channels never installs the other offer or hides a missing preview',async()=>{
  const ui=fixture('qwen');
  const selector=ui.button('channel'), install=ui.button('official-update');
  assert.equal(selector.value,'stable');
  selector.value='preview';
  selector.dispatchEvent(new Event('change'));
  assert.equal(ui.checked(),1);
  assert.ok(install.hidden);
  ui.result({state:'unavailable',channel:'preview',targetVersion:''});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(ui.status.textContent,/暂未找到/);
  assert.equal(install.hidden,true);
  const done=ui.button('check-official').click();
  ui.result({state:'unverified',channel:'preview',latestVersion:'1.0.0-preview.2',targetVersion:'1.0.0-preview.2'});
  await done;
  assert.match(install.textContent,/安装预览版 1.0.0-preview.2/);
  assert.match(ui.status.textContent,/OpenAI Chat.*OpenAI Responses/);
  assert.match(ui.status.textContent,/普通聊天中发送图片/);
  assert.match(ui.status.textContent,/PDF 原件/);
  assert.equal(ui.calls.length,0);
  await install.click();
  assert.equal(ui.calls[0][2].channel,'preview');
});
