'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {SystemNavigation,parseDeepLink,parseLaunchArgs,accelerator} = require('./system-navigation.cjs');

test('external routes accept only local navigation actions and leave directory approval to the caller',() => {
  assert.deepEqual(parseDeepLink('cognix://chat/session-01'),{type:'chat',chatId:'session-01'});
  assert.deepEqual(parseDeepLink('cognix://quick/'),{type:'quick'});
  assert.deepEqual(parseLaunchArgs(['CogniX.exe','--','cognix://mini']),{type:'mini'});
  assert.deepEqual(parseLaunchArgs(['CogniX.exe','--open-dir','D:\\Some project\\.']),{type:'directory',path:'D:\\Some project'});
  for (const url of ['cognix://chat/%2fhome','cognix://chat/a?cwd=D:/private','cognix://chat/a#share',
    'cognix://main/../chat/id','cognix://evil@chat/a','cognix://directory/D:/Temp','cognix://chat/%zz']) {
    assert.equal(parseDeepLink(url),null);
  }
  for (const dir of ['relative','--other','\\\\.\\PIPE\\socket','\\\\?\\GLOBALROOT\\x','C:\\test" /other']) {
    assert.equal(parseLaunchArgs(['--open-dir',dir]),null);
  }
});

test('canonical shortcut accepts manual aliases without reserving plain typing',() => {
  assert.equal(accelerator('Shift+Ctrl + J'),'Ctrl+Shift+J');
  assert.equal(accelerator('alt+Space'),'Alt+Space');
  assert.equal(accelerator(''),'');
  for (const value of ['F9','Shift+A','Ctrl+Ctrl+Q','Ctrl+F25','Alt+constructor',' Ctrl++','__proto__+P']) {
    assert.throws(() => accelerator(value));
  }
});

async function fixture(t,options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-system-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const slots = new Map();
  const actions = [];
  class Tray extends EventEmitter {
    setToolTip(){} setContextMenu(menu){this.menu=menu;} destroy(){this.destroyed=true;}
    displayBalloon(options){this.balloon=options;}
  }
  class Notification extends EventEmitter {
    static isSupported(){return true;}
    constructor(options){super();this.options=options;}
    get toastXml(){return this.options.toastXml;}
    show(){} close(){this.closed=true;}
  }
  const nativeImage = {createFromPath:icon=>({icon,setTemplateImage(value){this.template=value;}})};
  const electron = {app:{isPackaged:false},nativeImage,Tray,Notification,Menu:{buildFromTemplate:items=>items},
    globalShortcut:{register(key,cb){if(slots.has(key))return false;slots.set(key,cb);return true;},
      unregister(key){slots.delete(key);}}};
  const nav = new SystemNavigation({electron,dataDirectory:dir,onAction:action=>actions.push(action),...options});
  await nav.start(); t.after(()=>nav.dispose());
  return {nav,dir,slots,actions,electron};
}

test('registration conflicts keep the active shortcut and persisted choice',async t => {
  const {nav,slots,actions,dir} = await fixture(t);
  slots.set('Alt+F8',() => {});
  const saved = await nav.configure({hotkey:'Ctrl+Shift+Y',notifications:false});
  assert.equal(saved.hotkeyActive,true);
  assert.equal(slots.has('Ctrl+Alt+Space'),false);
  await assert.rejects(nav.configure({hotkey:'Alt+F8'}),/占用/);
  assert.equal(nav.settings().hotkey,'Ctrl+Shift+Y');
  slots.get('Ctrl+Shift+Y')();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(actions,[{type:'quick'}]);
  assert.equal(JSON.parse(await fs.readFile(path.join(dir,'desktop-navigation.json'))).hotkey,'Ctrl+Shift+Y');
  await nav.configure({hotkey:''}); assert.equal(slots.has('Ctrl+Shift+Y'),false);
  assert.equal(slots.has('Alt+F8'),true);
});

test('failed persistence rolls back newly claimed key and serial updates retain other choices',async t => {
  const {nav,slots} = await fixture(t);
  const original = nav.file;
  nav.file={write(){throw new Error('full');}};
  await assert.rejects(nav.configure({hotkey:'Ctrl+P'}),/full/);
  assert.ok(slots.has('Ctrl+Alt+Space'));assert.ok(!slots.has('Ctrl+P'));
  nav.file=original;
  await Promise.all([nav.configure({tray:false}),nav.configure({hotkey:'Ctrl+P'})]);
  assert.equal(nav.settings().tray,false);
  assert.equal(nav.settings().hotkey,'Ctrl+P');
});

test('only the committed shortcut opens Quick Chat while another shortcut is being saved',async t => {
  const {nav,slots,actions} = await fixture(t);
  const previous = slots.get(nav.settings().hotkey);
  let writing, finish;
  const started = new Promise(resolve => {writing = resolve;});
  nav.file = {write:() => {writing(); return new Promise(resolve => {finish = resolve;});}};
  const change = nav.configure({hotkey:'Ctrl+Alt+F23'});
  await started;
  const next = slots.get('Ctrl+Alt+F23');
  next(); previous();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(actions,[{type:'quick'}]);
  finish(); await change;
  previous(); next();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(actions,[{type:'quick'},{type:'quick'}]);
});

test('a persisted key occupied on restart can be retried unchanged after it is released',async t => {
  const {nav,slots,dir,electron} = await fixture(t);
  const key = 'Ctrl+Alt+F22';
  await nav.configure({hotkey:key});
  nav.dispose();
  const other = () => {};
  slots.set(key,other);
  const reopened = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(() => reopened.dispose());
  const blocked = await reopened.start();
  assert.equal(blocked.hotkey,key);
  assert.equal(blocked.hotkeyActive,false);
  assert.match(blocked.hotkeyError,/占用/);
  await assert.rejects(reopened.configure({hotkey:key}),/占用/);
  assert.equal(slots.get(key),other);
  slots.delete(key);
  const recovered = await reopened.configure({hotkey:key});
  assert.equal(recovered.hotkeyActive,true);
  assert.equal(recovered.hotkeyError,'');
  reopened.dispose();
  assert.equal(slots.has(key),false);
});

test('tray click restores main while menu items and notifications keep their explicit destinations',async t => {
  const {nav,actions} = await fixture(t);
  nav.tray.emit('click');
  nav.tray.menu.find(item=>item.label==='打开主窗口').click();
  nav.tray.menu.find(item=>item.label==='快速聊天').click();
  nav.tray.menu.find(item=>item.label==='Mini 小窗').click();
  nav.tray.menu.find(item=>item.label==='新建快速对话').click();
  await nav.configure({tray:false});
  assert.equal(nav.notify('../outside','invalid'),false);
  assert.equal(nav.notify('older-chat','任意 <标题>'),true);
  const note = [...nav.notifications][0];
  note.emit('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(actions,[{type:'main'},{type:'main'},{type:'quick'},{type:'mini'},{type:'quick',fresh:true},
    {type:'chat',chatId:'older-chat'}]);
});

test('appearance and input preferences migrate, serialize edits from peers and reject invalid values',async t => {
  const {nav,dir,electron} = await fixture(t);
  const changes = [];
  nav.onSettings = state => changes.push(state);
  assert.equal(nav.settings().theme,'system');
  assert.equal(nav.settings().sendKey,'enter');
  assert.equal(nav.settings().fontPreset,'modern');
  await Promise.all([nav.configure({theme:'dark',contrast:'high',motion:'reduced'}),
    nav.configure({sendKey:'ctrl-enter',fontSize:'extra-large',fontPreset:'serif',language:'en',notificationLevel:'attention'})]);
  assert.deepEqual(changes.map(s => s.revision),[1,2]);
  assert.equal(changes[1].theme,'dark');
  assert.equal(changes[1].fontSize,13.5);
  assert.equal(nav.notify('test','notification','done'),false);
  assert.equal(nav.notify('test','notification','question'),true);
  assert.ok(nav.tray.menu.some(item => item.label === 'Open main window'));
  await assert.rejects(nav.configure({theme:'light',fontSize:true}));
  await assert.rejects(nav.configure({theme:'light',fontPreset:'unknown'}));
  await assert.rejects(nav.configure({revision:75}));
  assert.equal(changes.length,2);
  nav.dispose();
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(() => restarted.dispose());
  const restored = await restarted.start();
  for (const key of ['theme','contrast','motion','sendKey','fontSize','fontPreset','language','notificationLevel']) {
    assert.equal(restored[key],changes[1][key]);
  }
});

test('handoff preferences persist separately from themes and reject invalid limits',async t=>{
  const {nav,dir,electron}=await fixture(t);
  assert.equal(nav.settings().handoffMode,'smart');
  assert.equal(nav.settings().handoffFiles,false);
  const update={handoffPercent:'30',handoffLimit:'8192',handoffMode:'off',referenceMode:'selected',handoffTools:false};
  await nav.configure(update);
  for (const patch of [{handoffMode:'all'},{handoffPercent:'100'},{handoffTools:1},{handoffLimit:'-1'}])
    await assert.rejects(nav.configure(patch));
  nav.dispose();
  const restart=new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(()=>restart.dispose());
  const saved=await restart.start();
  for (const [key,value] of Object.entries(update)) assert.equal(saved[key],value);
  assert.equal('handoffMode' in JSON.parse(restart.exportTheme()).values,false);
});

test('menu density is broadcast and saved independently of color and font themes',async t => {
  const changes = [];
  const {nav,dir,electron} = await fixture(t,{onSettings:settings => changes.push(settings.menuDensity)});
  assert.equal(nav.settings().menuDensity,'standard');
  await nav.configure({menuDensity:'compact'});
  await nav.configure({menuDensity:'comfortable'});
  for (const menuDensity of ['unknown',true,null]) await assert.rejects(nav.configure({menuDensity}));
  assert.deepEqual(changes,['compact','comfortable']);
  assert.equal(Object.hasOwn(JSON.parse(nav.exportTheme()).values,'menuDensity'),false);
  nav.dispose();
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(() => restarted.dispose());
  assert.equal((await restarted.start()).menuDensity,'comfortable');
  assert.equal((await restarted.configure({menuDensity:'standard'})).menuDensity,'standard');
});

test('chat typography and per-theme link colors validate, persist and fall back independently',async t => {
  const {nav,dir,electron} = await fixture(t);
  const defaults = {linkColorLight:'#0169cc',linkColorDark:'#339cff',letterSpacing:0,lineHeight:1.5};
  for (const [key,value] of Object.entries(defaults)) assert.equal(nav.settings().readingDefaults[key],value);
  for (const [key,value] of Object.entries(defaults)) assert.equal(nav.settings()[key],value);
  await Promise.all([nav.configure({linkColorLight:'#AB1234',lineHeight:1.15}),
    nav.configure({linkColorDark:'#FEDCBA',letterSpacing:-0.3})]);
  for (const invalid of [{linkColorLight:'red'},{linkColorDark:'#fff'},{linkColorDark:'#ABC123;'},
    {letterSpacing:NaN},{letterSpacing:5.1},{letterSpacing:-1.1},{letterSpacing:'0.5'},
    {lineHeight:0},{lineHeight:3.05},{lineHeight:1.01},{lineHeight:true}]) {
    await assert.rejects(nav.configure(invalid));
  }
  nav.dispose();
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(()=>restarted.dispose());
  const restored = await restarted.start();
  assert.equal(restored.linkColorLight,'#ab1234');
  assert.equal(restored.linkColorDark,'#fedcba');
  assert.equal(restored.letterSpacing,-0.3);
  assert.equal(restored.lineHeight,1.15);
  const reset = await restarted.configure({linkColorDark:defaults.linkColorDark});
  assert.equal(reset.linkColorDark,defaults.linkColorDark);
  assert.equal(reset.linkColorLight,restored.linkColorLight);
  restarted.dispose();
  await fs.writeFile(path.join(dir,'desktop-navigation.json'),JSON.stringify({
    linkColorLight:'url(test)',linkColorDark:'#ababab',lineHeight:40,letterSpacing:'large',menuDensity:'invalid',
  }));
  const recovered = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(()=>recovered.dispose());
  const settings = await recovered.start();
  assert.equal(settings.linkColorLight,defaults.linkColorLight);
  assert.equal(settings.linkColorDark,'#ababab');
  assert.equal(settings.letterSpacing,defaults.letterSpacing);
  assert.equal(settings.lineHeight,defaults.lineHeight);
  assert.equal(settings.menuDensity,'standard');
});

test('per-mode typography and custom palettes are validated and restored independently',async t=>{
  const {nav,dir,electron}=await fixture(t);
  nav.readFonts=async()=>['Arial','Menlo'];
  const theme=await nav.configure({theme:'dark',separateTypography:true,fontSizeDark:'12',bodySizeDark:17,
    codeSizeDark:11,codeFamilyDark:'Menlo',fontPresetDark:'custom',fontFamilyDark:'Arial',foregroundDark:'#ABC123',
    fontStyle:'medium',bodyStyleDark:'italic',codeStyle:'italic',
    contrastLevel:80,streamerMode:true,translucentSidebar:true,spellCheck:true});
  assert.equal(theme.foregroundDark,'#abc123');
  const exported=JSON.parse(nav.exportTheme());
  assert.equal(exported.format,'cognix.theme.1');
  assert.equal(exported.values.foregroundDark,'#abc123');
  for (const key of ['hotkey','approvalDefaults','streamerMode','spellCheck','theme','language']) assert.equal(Object.hasOwn(exported.values,key),false);
  assert.deepEqual(theme.windowFont,{fontPreset:'custom',fontFamily:'Arial',fontSize:12});
  assert.equal(theme.bodySize,16);
  assert.equal(theme.bodyStyle,'regular');
  assert.equal(theme.bodyStyleDark,'italic');
  for(const invalid of [{accentLight:'var(--paper)'},{fontSizeDark:false},{bodyFamily:'Missing'},{contrastLevel:-1},
    {fontStyle:'default'},{bodyStyleDark:'initial'},{codeStyle:1},
    {codeSizeDark:12.5},{bodySize:100},{codePresetDark:'bad'},{fullWidth:1},{diffSigns:'true'},{streamerMode:'yes'}]){
    await assert.rejects(nav.configure({theme:'light',...invalid}));
    assert.equal(nav.settings().theme,'dark');
  }
  nav.dispose();
  const restarted=new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(()=>restarted.dispose());
  const restored=await restarted.start();
  for(const key of ['bodySizeDark','codeSizeDark','foregroundDark','contrastLevel','translucentSidebar','streamerMode','spellCheck',
    'fontStyle','bodyStyleDark','codeStyle'])
    assert.equal(restored[key],theme[key]);
  assert.deepEqual(restored.windowFont,theme.windowFont);
  assert.equal((await restarted.configure({separateTypography:false})).windowFont.fontSize,10.5);
  assert.equal((await restarted.configure({separateTypography:true})).windowFont.fontSize,12);
});

test('installed font families and numeric point sizes persist together',async t => {
  const available = ['Arial','Microsoft YaHei'];
  const {nav,dir,electron} = await fixture(t,{readFonts:async () => available});
  assert.deepEqual(await nav.fontFamilies(),available);
  await nav.configure({fontPreset:'custom',fontFamily:'Arial',fontSize:'14.5'});
  for (const fontSize of [0,19,14.25,'14px']) await assert.rejects(nav.configure({fontSize}));
  await assert.rejects(nav.configure({fontFamily:'Not installed'}));
  nav.dispose();
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(() => restarted.dispose());
  const restored = await restarted.start();
  assert.equal(restored.fontPreset,'custom');
  assert.equal(restored.fontFamily,'Arial');
  assert.equal(restored.fontSize,14.5);
});

test('CLI approval defaults merge across windows and only accept supported modes',async t => {
  const {nav,dir,electron} = await fixture(t);
  assert.deepEqual(nav.settings().approvalDefaults,{});
  await Promise.all([nav.configure({approvalDefaults:{codex:'ask'}}),nav.configure({approvalDefaults:{qwen:'auto-edit'}})]);
  await assert.rejects(nav.configure({approvalDefaults:{codex:'',gemini:'guardian'}}));
  assert.deepEqual(nav.settings().approvalDefaults,{codex:'ask',qwen:'auto-edit'});
  await nav.configure({approvalDefaults:{codex:'',stepcode:'step-auto'}});
  nav.dispose();
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(() => restarted.dispose());
  assert.deepEqual((await restarted.start()).approvalDefaults,{qwen:'auto-edit',stepcode:'step-auto'});
});

test('DeepSeek carries read-only but never full access to a different CLI version',async t=>{
  const {nav}=await fixture(t);
  const detect=version=>nav.observeApprovals([{id:'deepseek',version,available:true}]);
  await detect('0.2.3-alpha.3');
  await nav.configure({approvalDefaults:{deepseek:'deepseek-read-only'}});
  await detect('0.3.0-rc.2');
  assert.equal(nav.settings().approvalDefaults.deepseek,'deepseek-read-only');
  await nav.configure({approvalDefaults:{deepseek:'deepseek-full-access'}});
  await detect('0.3.0-rc.3');
  assert.equal(nav.settings().approvalDefaults.deepseek,'ask');
  await detect('0.2.3-alpha.3');
  assert.equal(nav.settings().approvalDefaults.deepseek,'deepseek-read-only');
});

test('approval profiles migrate once and survive upgrade, explicit reset, restart and rollback',async t => {
  const {nav,dir,electron} = await fixture(t);
  const detect = (target,version) => target.observeApprovals([{id:'qwen',version,available:true}]);
  const stable='0.30.0', preview='1.0.0-preview.2';
  await nav.configure({approvalDefaults:{qwen:'auto-edit'},theme:'dark'});
  await detect(nav,stable);
  assert.equal(nav.settings().approvalDefaults.qwen,'auto-edit');
  await detect(nav,preview);
  assert.equal(nav.settings().approvalDefaults.qwen,'ask');
  await nav.configure({approvalDefaults:{qwen:'qwen-full-access'}});
  await detect(nav,stable);
  assert.equal(nav.settings().approvalDefaults.qwen,'auto-edit');
  await assert.rejects(nav.configure({approvalDefaults:{qwen:'qwen-full-access'}}),/不支持/);
  await nav.configure({approvalDefaults:{qwen:''}});
  nav.dispose();
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(() => restarted.dispose());
  await restarted.start();
  await detect(restarted,preview);
  assert.equal(restarted.settings().approvalDefaults.qwen,'qwen-full-access');
  await detect(restarted,'1.0.0-preview.99');
  assert.equal(restarted.settings().approvalDefaults.qwen,'ask');
  await detect(restarted,stable);
  assert.equal(restarted.settings().approvalDefaults.qwen,undefined);
  assert.equal(restarted.settings().theme,'dark');
});

test('brand selection defaults to 01, rejects unknown packs and survives restart',async t => {
  const {nav,dir,electron} = await fixture(t);
  assert.equal(nav.settings().brandPreset,'01');
  assert.equal(nav.settings().iconTheme,'app');
  for (const iconTheme of ['system','app','light','dark']) {
    const settings = await nav.configure({iconTheme});
    assert.equal(settings.iconTheme,iconTheme);
    if (['dark','light'].includes(iconTheme)) assert.equal(settings.iconDark,iconTheme==='dark');
  }
  await assert.rejects(nav.configure({iconTheme:'unknown'}));
  for (const brandPreset of ['00','02','03']) {
    assert.equal((await nav.configure({brandPreset})).brandPreset,brandPreset);
  }
  await assert.rejects(nav.configure({brandPreset:'../other'}));
  nav.dispose();
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  t.after(() => restarted.dispose());
  assert.equal((await restarted.start()).brandPreset,'03');
  assert.equal(restarted.settings().iconTheme,'dark');
});

test('unavailable or externally changed Windows registrations preserve the saved preference across edits',async t=>{
  const {dir,electron} = await fixture(t);
  const file = path.join(dir,'desktop-navigation.json');
  await fs.writeFile(file,JSON.stringify({hotkey:'',tray:false,windowsIntegration:true}));
  const restarted = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  let checks=0;
  restarted.entries={reconnect:async()=>{checks++;return false;},set:()=>assert.fail('unexpected registration change')};
  t.after(()=>restarted.dispose());
  const prefs = await restarted.start();
  assert.equal(prefs.windowsIntegration,true);assert.ok(prefs.windowsError);assert.equal(checks,1);
  await restarted.configure({notifications:false});
  assert.equal(JSON.parse(await fs.readFile(file)).windowsIntegration,true);
  await fs.writeFile(file,JSON.stringify({hotkey:'',tray:false,windowsIntegration:false}));
  const disabled = new SystemNavigation({electron,dataDirectory:dir,onAction(){}});
  disabled.entries=restarted.entries;t.after(()=>disabled.dispose());
  assert.equal((await disabled.start()).windowsIntegration,false);assert.equal(checks,1);
});

test('Windows Action Center toast carries a cold-start link to the same local chat',
  {skip:process.platform !== 'win32'},async t => {
    const {nav} = await fixture(t);
    nav.prefs.windowsIntegration=true;
    nav.notify('project:archived','A < B & C','approval');
    const notification = [...nav.notifications][0];
    const {toastXml} = notification.options;
    assert.match(toastXml,/activationType="protocol"/);
    assert.match(toastXml,/任务等待审批/);
    assert.ok(toastXml.includes('A &lt; B &amp; C'));
    const link = /launch="([^"]+)"/.exec(toastXml)[1];
    assert.ok(toastXml.includes('<action content="打开对话" activationType="protocol" arguments="'+link+'"/>'));
    assert.deepEqual(parseLaunchArgs(['CogniX.exe','--',link]),{type:'chat',chatId:'project:archived'});
    nav.dispose();
    assert.equal(notification.closed,undefined);
  });

test('a high default requires a matching live capability on the selected version',async t=>{
  const {nav}=await fixture(t);
  const {approvalFor}=require('./approval-modes.cjs');
  const detect=(version,native)=>nav.observeApprovals([
    {id:'claude',available:true,version,approval:approvalFor('claude',version,native)},
  ]);
  const grant={approvalDefaults:{claude:'claude-full-access'}};
  await assert.rejects(nav.configure(grant),/检测/);
  await detect('2.1.352',true);
  await nav.configure({approvalDefaults:{claude:'auto-edit'}});
  await detect('2.1.600',true);
  assert.equal(nav.settings().approvalDefaults.claude,'ask');
  await nav.configure(grant);
  assert.equal(nav.settings().approvalDefaults.claude,'claude-full-access');
  await detect('2.1.600',false);
  assert.equal(nav.settings().approvalDefaults.claude,'ask');
  await assert.rejects(nav.configure(grant),/不支持/);
  await detect('2.1.352',true);
  assert.equal(nav.settings().approvalDefaults.claude,'auto-edit');
});
