'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function fixture(english = false) {
  const nodes = [], calls = [], feedback = [];
  function element(tag,cls,textContent = '') {
    const node = {tag,cls,textContent,dataset:{},children:[],
      append(...children) {this.children.push(...children);},
      setAttribute(key,value) {this[key] = value;}};
    nodes.push(node);
    return node;
  }
  const root = english ? '/Users/Example/Data' : 'D:\\资料\\工作';
  const data = {
    root:{path:root,bytes:1024**3,free:1024**4,custom:true},
    categories:['chats','attachments','library','cache'].map(id => ({id,custom:id === 'library',
      path:root+'/'+id,bytes:1024,free:0})),
    cache:{days:0,lastClean:0,cleanable:2048,webBytes:512},
  };
  const api = {async storage(action,value) {
    calls.push([action,value]);
    if (action === 'info') return data;
    if (action === 'schedule') data.cache.days = value;
    if (action === 'clean') {
      data.cache.cleanable = 0;
      data.cache.lastClean = Date.now();
      return {cleared:2048};
    }
    return {cancelled:action === 'choose',restarting:action === 'reset'};
  }};
  const window = {cognix:api};
  const context = {window,element,document:{documentElement:{lang:english ? 'en' : 'zh-CN'}},
    button:(name,cls,click) => Object.assign(element('button',cls,name),{click}),
    Option:function(name,value) {this.value=value;this.textContent=name;},
    uiText:(zh,en) => english ? en : zh,providerError:error => error.message || String(error)};
  vm.runInNewContext(readFileSync(path.join(__dirname,'../renderer/storage-settings.js'),'utf8'),context);
  const resume = window.CognixStorage.mount(element('div'),(...args) => feedback.push(args));
  const find = id => nodes.find(item => item.id === 'storage-'+id);
  for (const [page,target] of window.CognixStorage.search) {
    assert.equal(page,'storage');
    assert.ok(nodes.some(node => '#'+node.id === target && node.tabIndex === -1),'missing search target '+target);
  }
  await new Promise(resolve => setImmediate(resolve));
  return {api,nodes,find,data,calls,resume,feedback,
    control:(id,op) => find(id).children.flatMap(item => item.children).find(item => item.dataset.action === op)};
}

test('storage settings keep per-folder choices local and lock changes on restart',async () => {
  const {control,find,nodes,calls,feedback} = await fixture();
  assert.ok(nodes.some(item => item.textContent === 'D:\\资料\\工作'));
  assert.ok(nodes.some(item => item.textContent === '四类数据共占用 1 GB'));
  assert.equal(control('chats','reset').hidden,true);
  assert.equal(control('root','reset').textContent,'恢复默认');
  assert.equal(control('library','reset').textContent,'跟随统一目录');
  await control('attachments','open').click();
  await control('cache','choose').click();
  assert.deepEqual(feedback.at(-1),['success','已取消。']);
  await control('library','reset').click();
  assert.ok(find('refresh').disabled && find('schedule').disabled && control('chats','choose').disabled);
  assert.deepEqual(calls,[['info',undefined],['open','attachments'],['info',undefined],
    ['choose','cache'],['info',undefined],['reset','library']]);
});

test('cache displays retained package and resumable sizes separately from removable bytes',async () => {
  for (const english of [true,false]) {
    const {data,nodes,resume} = await fixture(english);
    Object.assign(data.cache,{baseBytes:200*1024**2,resumeBytes:5*1024**2});
    await resume();
    assert.ok(nodes.some(n=>n.textContent.includes('200 MB') && n.textContent.includes('5 MB')));
    assert.ok(nodes.some(n=>n.textContent.includes(english?'incremental updates':'增量更新') &&
      n.textContent.includes(english?'7 days':'7 天')));
    assert.ok(nodes.some(n=>n.textContent=== (english?'2 KB available to clear':'可清理 2 KB')));
    delete data.cache.resumeBytes;
    await resume();
    assert.ok(!nodes.some(n=>n.textContent.includes('5 MB')));
  }
});

test('cache schedule persists numeric intervals, recovers on failure and refreshes after clearing',async () => {
  const {api,find,feedback,nodes} = await fixture(true);
  const schedule = find('schedule');
  assert.equal(schedule.value,'0');
  assert.ok(nodes.some(item => item.textContent.includes('512 B of HTTP cache')));
  for (const days of ['7','30','0']) {
    schedule.value = days;
    await schedule.onchange();
    assert.equal(schedule.value,days);
  }
  await find('clean').click();
  assert.deepEqual(feedback.at(-1),['success','Freed 2 KB.']);
  assert.equal(find('clean').disabled,true);
  api.storage = async (action,days) => {assert.equal(days,7);throw new Error('请选择有效的缓存清理周期。');};
  schedule.value = '7';
  await schedule.onchange();
  assert.equal(schedule.value,'0');
  assert.equal(schedule.disabled,false);
  assert.deepEqual(feedback.at(-1),['error','Choose a valid cleanup interval.']);
});

test('storage warnings localize known messages and preserve paths and unknown usage',async () => {
  const {data,nodes,resume} = await fixture(true);
  data.warning = '存储迁移未完成，已保留原位置。目标磁盘的可用空间不足。 请检查目标目录中的副本。';
  Object.assign(data.categories[2],{bytes:null,free:null,error:'找不到原存储位置或目录标记。请重新连接原磁盘并检查目录。\n/Volumes/资料'});
  await resume();
  assert.ok(nodes.some(item => item.textContent.includes('Insufficient free space') && item.textContent.includes('Check for copies')));
  assert.ok(nodes.some(item => item.textContent.includes('Reconnect the drive') && item.textContent.endsWith('/Volumes/资料')));
  assert.ok(nodes.some(item => item.textContent === '— used · — free on disk'));
});
