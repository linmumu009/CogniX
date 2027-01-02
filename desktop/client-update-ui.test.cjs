'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

function fixture(overrides={}) {
  const calls = [];
  let notify, result, language = 'zh-CN';
  const initial = {phase:'idle',currentVersion:'1.2.3',kind:'installer',autoDownload:false,...overrides};
  const document = Object.assign(new EventTarget(),{documentElement:{lang:language}});
  function element(tag,cls='',text='') {
    return {tag,cls,textContent:text,children:[],dataset:{},isConnected:true,
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(k,v) { this[k]=v; },
      removeAttribute(k) { delete this[k]; },
      toggleAttribute(k,v) { if (v) this.setAttribute(k,'');else this.removeAttribute(k); },
      focus() {document.activeElement=this;},
      getClientRects() {return [0];},
      contains(child) {return this.children.includes(child);},
      showModal() {this.open=true;},close() {this.open=false;},
    };
  }
  const html = readFileSync(join(__dirname,'../renderer/index.html'),'utf8');
  const nodes = Object.fromEntries([...html.matchAll(/id="(clientUpdate\w+|toggleSidebar)"/g)].map(([,id])=>[id,element(id)]));
  const settings = element('section'), check = element('button'), status = element('p');
  const window = {
    CognixI18n:{t:(zh,en)=>language==='en-US' ? en : zh},
    cognix:{maintenance:{
      update(action,version) {
        calls.push([action,version]);
        return action==='status' ? initial : result;
      },
      onUpdate(callback) {notify=callback;},
    }},
  };
  const button = (text,cls,click)=>Object.assign(element('button',cls,text),{click});
  vm.runInNewContext(readFileSync(join(__dirname,'../renderer/client-update.js'),'utf8'),{
    document,window,element,button,$:id=>nodes[id],CognixIcon:name=>name,
  });
  const ui=window.CognixClientUpdate;
  ui.start();
  ui.mount(settings,check,status);
  return {nodes,calls,check,status,push:s=>notify({...initial,...s}),
    inspect:s=>{result={...initial,...s};return ui.check(check);},
    auto:settings.children[0].children[1],
    action:name=>nodes.clientUpdateActions.children.find(b=>b.dataset.action===name),
    english() {
      language=document.documentElement.lang='en-US';
      document.dispatchEvent(new Event('cognix:language'));
    },
  };
}

const available = {phase:'available',version:'1.3.0',size:100000000,notes:'<a href="bad">Test</a>'};

test('signed sources, failover and recheck are visible in both languages without exposing transport URLs',async()=>{
  const f=fixture(),n=f.nodes;
  await f.inspect({...available,releaseSource:'site',releaseSigned:true});
  assert.match(n.clientUpdateMeta.textContent,/版本来源 CogniX 官网 · 已验证签名/);
  f.action('check').click();
  assert.deepEqual(f.calls.at(-1),['check',undefined]);
  f.push({...available,phase:'ready',releaseSource:'both',downloadSource:'github',releaseSigned:true});
  f.english();
  assert.match(n.clientUpdateMeta.textContent,/GitHub and CogniX website · Signature verified · Download source GitHub/);
  assert.equal(f.action('check').textContent,'Check again');
  for (const reason of ['rollback','signature','expired','conflict']) {
    f.push({phase:'error',retry:'check',reason});
    assert.equal(f.action('download'),undefined);
    assert.equal(f.action('install'),undefined);
    assert.equal(f.check.textContent,'Check again');
    assert.match(n.clientUpdateHint.textContent,/older|signature|expired|disagree/);
  }
});

test('checking before the IPC reply still opens the update once, even when the available event arrives late',async()=>{
  const f=fixture(),n=f.nodes;
  const request=f.inspect(available);
  f.push({phase:'checking'});
  await request;
  assert.equal(n.clientUpdateDialog.open,true);
  assert.equal(n.clientUpdateNotes.textContent,available.notes);
  f.action('later').click();
  f.push(available);
  assert.equal(n.clientUpdateDialog.open,false);
  assert.equal(f.calls.filter(([action])=>action==='check').length,1);
});

test('a final event during a manual check supersedes the reply, including a withdrawn update',async()=>{
  for(const phase of ['current','ready']){
    const f=fixture(),n=f.nodes;
    const request=f.inspect(available);
    f.push({phase:'checking'});
    f.push(phase==='current' ? {phase} : {...available,phase});
    await request;
    assert.equal(!!n.clientUpdateDialog.open,phase==='ready');
    assert.equal(n.clientUpdateButton.hidden,phase==='current');
    if(phase==='ready')assert.ok(f.action('install'));
  }
});

test('manual checks reveal only the matching release, and skipped updates stay hidden until requested',async()=>{
  const f=fixture(),n=f.nodes;
  assert.equal(n.clientUpdateButton.hidden,true);
  await f.inspect(available);
  assert.equal(n.clientUpdateDialog.open,true);
  assert.equal(n.clientUpdateNotes.textContent,available.notes);
  assert.match(n.clientUpdateMeta.textContent,/1\.2\.3 → 1\.3\.0 · Windows 安装版 · 100\.0 MB/);
  assert.ok(Object.hasOwn(n.toggleSidebar,'data-client-update'));
  f.action('skip').click();
  assert.deepEqual(f.calls.at(-1),['skip','1.3.0']);
  f.push({...available,skipped:true});
  assert.equal(n.clientUpdateDialog.open,false);
  assert.equal(n.clientUpdateButton.hidden,true);
  assert.equal(Object.hasOwn(n.toggleSidebar,'data-client-update'),false);
  await f.inspect(available);
  assert.equal(f.calls.at(-1)[0],'check');
  assert.equal(n.clientUpdateDialog.open,true);
});

test('progress and verified downloads survive dialog close, re-open and language changes without repeated downloads',async()=>{
  const f=fixture({kind:'portable'}),n=f.nodes;
  await f.inspect(available);
  f.action('download').click();
  assert.deepEqual(f.calls.at(-1),['download','1.3.0']);
  const progress={...available,phase:'downloading',received:40000000};
  f.push(progress);
  assert.match(n.clientUpdateLabel.textContent,/40%/);
  const cancel=f.action('cancel');
  f.push({...progress,received:50000000});
  assert.equal(cancel,f.action('cancel'));
  assert.equal(n.clientUpdateBytes.textContent,'50.0 MB / 100.0 MB');
  f.action('later').click();
  f.push({...available,phase:'verifying'});
  assert.equal(n.clientUpdateDialog.open,false);
  n.clientUpdateButton.onclick();
  assert.equal(f.action('install'),undefined);
  f.push({...available,phase:'ready'});
  f.english();
  assert.match(n.clientUpdateMeta.textContent,/Windows portable/);
  assert.match(f.action('install').textContent,/Restart/);
  assert.equal(f.calls.length,3);
  f.action('install').click();
  assert.deepEqual(f.calls.at(-1),['install','1.3.0']);
});

test('incremental updates distinguish reconstructed progress, network bytes and savings after resume',async()=>{
  for (const kind of ['installer','portable','arm64','x64']) {
    const f=fixture({kind}),n=f.nodes;
    await f.inspect(available);
    const resumed={...available,phase:'downloading',transferMode:'delta',
      received:63000000,downloadedBytes:3000000,downloadSize:15000000,resumedBytes:5000000};
    f.push(resumed);
    assert.equal(n.clientUpdateProgress.value,63000000);
    assert.equal(n.clientUpdateProgress.max,available.size);
    assert.equal(n.clientUpdatePercent.textContent,'更新进度 63%');
    assert.equal(n.clientUpdateBytes.textContent,'增量下载 3.0 MB / 15.0 MB');
    assert.match(n.clientUpdateMeta.textContent,/完整包 100\.0 MB/);
    assert.match(n.clientUpdateResume.textContent,/5\.0 MB.*续传/);
    assert.equal(n.clientUpdateSavings.textContent,'预计节省 80.0 MB (80%)');
    f.action('later').click();
    f.push({...resumed,phase:'verifying',downloadedBytes:15000000});
    n.clientUpdateButton.onclick();
    assert.equal(n.clientUpdateProgressRow.hidden,true);
    assert.equal(f.action('install'),undefined);
    f.push({...resumed,phase:'ready',downloadedBytes:15000000});
    assert.equal(n.clientUpdateSavings.textContent,'已节省 80.0 MB (80%)');
    f.english();
    assert.match(n.clientUpdateMeta.textContent,/Full package 100\.0 MB/);
    assert.equal(n.clientUpdateBytes.textContent,'Delta download 15.0 MB');
    assert.match(n.clientUpdateButton.title,/Saved 80\.0 MB \(80%\)/);
    assert.equal(n.clientUpdateResume.textContent,'Resumed from 5.0 MB.');
    assert.ok(f.action('install'));
  }
});

test('fallback counts failed traffic, clears the estimate and preserves cancel and restart controls',async()=>{
  const f=fixture(),n=f.nodes;
  await f.inspect(available);
  const transfer={...available,phase:'downloading',received:10000000,downloadedBytes:10000000};
  f.push({...transfer,transferMode:'delta',downloadSize:30000000});
  const cancel=f.action('cancel');
  const fallback={...transfer,transferMode:'fallback',downloadedBytes:15000000,downloadSize:105000000};
  f.push(fallback);
  assert.equal(n.clientUpdateBytes.textContent,'下载量 15.0 MB / 105.0 MB');
  assert.equal(n.clientUpdateSavings.textContent,'');
  assert.match(n.clientUpdateResume.textContent,/改用完整包/);
  assert.equal(cancel,f.action('cancel'));
  f.english();
  f.push({...fallback,phase:'ready',downloadedBytes:105000000});
  assert.equal(n.clientUpdateSavings.textContent,'');
  assert.match(n.clientUpdateResume.textContent,/full package/);
  assert.ok(f.action('install'));
  f.push(available);
  assert.equal(n.clientUpdateTransfer.hidden,true);
  assert.equal(n.clientUpdateResume.textContent,'');
});

test('full downloads show network and resume amounts without counting resumed data as savings',async()=>{
  const f=fixture(),n=f.nodes;
  await f.inspect(available);
  const full={...available,phase:'downloading',transferMode:'full',received:60000000,
    downloadedBytes:10000000,downloadSize:50000000,resumedBytes:50000000};
  f.push(full);
  assert.equal(n.clientUpdateProgress.value,60000000);
  assert.equal(n.clientUpdateBytes.textContent,'下载量 10.0 MB / 50.0 MB');
  assert.match(n.clientUpdateResume.textContent,/50\.0 MB.*续传/);
  assert.equal(n.clientUpdateSavings.textContent,'');
  f.push({...full,phase:'ready',downloadedBytes:50000000});
  assert.equal(n.clientUpdateSavings.textContent,'');
  f.push({...full,phase:'error',reason:'integrity',retry:'download'});
  assert.equal(n.clientUpdateTransfer.hidden,true);
  assert.equal(n.clientUpdateResume.textContent,'');
});

test('Mac cache conversion has distinct background and cancel controls without a misleading progress bar',()=>{
  const f=fixture({kind:'x64'}),n=f.nodes;
  f.push({...available,phase:'migrating',transferMode:'delta',downloadedBytes:1234,downloadSize:1234});
  n.clientUpdateButton.onclick();
  assert.equal(n.clientUpdateProgressRow.hidden,true);
  assert.match(n.clientUpdateHint.textContent,/旧版安装包/);
  assert.equal(f.action('later').textContent,'后台继续');
  f.english();
  assert.match(n.clientUpdateHint.textContent,/background/);
  f.action('cancel').click();
  assert.deepEqual(f.calls.at(-1),['cancel','1.3.0']);
  f.push(available);
  assert.ok(f.action('download'));
});

test('Mac updates keep architecture, cancellation, retry and automatic download actions distinct',async()=>{
  for (const [kind,chip] of [['arm64','Apple silicon'],['x64','Intel']]) {
    const f=fixture({kind}),n=f.nodes;
    f.english();
    f.push({phase:'error',reason:'offline',retry:'check'});
    assert.equal(n.clientUpdateButton.hidden,true);
    assert.match(f.status.textContent,/GitHub/);
    f.auto.checked=true;
    f.auto.onchange();
    assert.equal(f.calls.at(-1)[0],'enable-auto');
    f.push({...available,phase:'downloading',autoDownload:true});
    n.clientUpdateButton.onclick();
    assert.ok(n.clientUpdateMeta.textContent.includes(chip));
    f.action('cancel').click();
    assert.deepEqual(f.calls.at(-1),['cancel','1.3.0']);
    f.push({...available,phase:'error',reason:'integrity',retry:'download'});
    assert.match(n.clientUpdateHint.textContent,/verification/);
    assert.equal(f.action('install'),undefined);
    f.action('retry').click();
    assert.deepEqual(f.calls.at(-1),['retry','1.3.0']);
    f.push({phase:'error',reason:'install',retry:'check',version:'1.3.0'});
    assert.equal(n.clientUpdateButton.hidden,false);
  }
});

test('late startup responses and checks cannot reopen a dismissed settings page or overwrite a newer event',async()=>{
  const f=fixture(),n=f.nodes;
  f.push(available);
  await Promise.resolve();
  assert.equal(n.clientUpdateButton.hidden,false);
  assert.ok(!n.clientUpdateDialog.open);
  f.push({phase:'current'});
  const action=f.inspect(available);
  f.check.isConnected=false;
  await action;
  assert.ok(!n.clientUpdateDialog.open);
  assert.equal(n.clientUpdateButton.hidden,false);
});
