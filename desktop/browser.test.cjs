'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {BrowserData,webURL,pageReference}=require('./browser-data.cjs');
const {ResearchBrowser}=require('./browser.cjs');

test('page snapshots retain their captured URL and selection and reject privileged schemes',()=>{
  for(const input of ['file:///C:/docs','app://cognix/','javascript:alert(1)','https://name:secret@example.org','not a URL'])
    assert.throws(()=>webURL(input));
  const url='https://example.org/article';
  const ref=pageReference(url,'Report',' first excerpt ');
  assert.deepEqual(ref,{kind:'text',name:'网页 · Report',format:'url',text:url+'\n\nfirst excerpt'});
  assert.equal(pageReference(url,'Title\nwith\x85controls','A\0B').name,'网页 · Title with controls');
  assert.equal(pageReference(url,'Title','A\0B').text,url+'\n\nAB');
  assert.equal(pageReference(url,'','').text,url);
});

test('concurrent bookmarks, notes and exact-origin site preferences persist, private browsing stays separate',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-browser-data-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const a='http://127.0.0.1:49101',b='http://127.0.0.1:49102';
  const data=new BrowserData(dir);await data.load();
  await Promise.all([data.bookmark(a,'A'),data.note(a,'A','original','review'),data.site(a,'geolocation',true),data.visit(b,'B')]);
  await data.download({id:'d1',url:a+'/download',state:'progressing'});
  const restored=new BrowserData(dir);await restored.load();
  assert.equal(restored.value.bookmarks[0].title,'A');assert.equal(restored.value.notes[0].excerpt,'original');
  assert.equal(restored.allowed(a,'geolocation'),true);assert.equal(restored.allowed(b,'geolocation'),false);
  assert.equal(restored.value.history[0].url,b);
  assert.equal(restored.value.downloads[0].state,'interrupted');
  const privateData=new BrowserData();await privateData.bookmark(b,'private');
  assert.equal(restored.value.bookmarks.length,1);
});

test('a live tool read requires the same window, chat, origin and active tab before and after capture',async()=>{
  const host=Object.create(ResearchBrowser.prototype);
  const origin='https://example.org',room={ownerId:4,chatId:'chat',active:'t1',tabs:new Map()};
  let finish;
  const wc={getURL:()=>origin+'/article',isDestroyed:()=>false,isCrashed:()=>false,isLoadingMainFrame:()=>false,
    getTitle:()=>'Title',executeJavaScriptInIsolatedWorld:()=>new Promise(resolve=>{finish=resolve;})};
  const tab={id:'t1',room,url:wc.getURL(),view:{webContents:wc},title:'Title',epoch:1,grant:{origin}};
  room.tabs.set(tab.id,tab);host.rooms=new Map([[2,room]]);
  const args={ownerId:4,chatId:'chat',tabId:'t1',origin};
  for(const change of [{ownerId:3},{chatId:'other'},{tabId:'t2'},{origin:'https://other.org'}])
    await assert.rejects(host.read({...args,...change}));
  const pending=host.read(args);tab.grant=null;finish('first page secret');
  await assert.rejects(pending,/关闭/);assert.deepEqual(host.grants(args),[]);
  await assert.rejects(host.read(args),/授权/);
  tab.grant={origin,id:'renewed'};
  await assert.rejects(host.read({...args,grantId:'old'}),/授权/);
  const allowed=host.read(args);finish('current selection');assert.equal((await allowed).text,'current selection');
});

test('explicit local erasure recovers a corrupt browser index and clears runtime grants',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-browser-clear-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await fs.writeFile(path.join(dir,'browser-data.json'),'incomplete');
  const host=new ResearchBrowser({dataDirectory:dir,electron:{ipcMain:{handle(){}},session:{fromPartition:()=>({
    clearStorageData(){},clearCache(){},clearAuthCache(){},
  })}}});
  await assert.rejects(host.loaded);
  await host.clear();await host.loaded;
  assert.deepEqual(host.grants({ownerId:1,chatId:'old'}),[]);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'browser-data.json'),'utf8')).sites,[]);
  await host.data.bookmark('https://example.com','new');
  assert.equal(host.data.value.bookmarks[0].title,'new');
});
