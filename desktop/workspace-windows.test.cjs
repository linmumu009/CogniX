'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {WorkspaceWindows} = require('./workspace-windows.cjs');

function workspace({floatingWorks = false} = {}) {
  let nextId = 1;
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.calls = [];
      this.topmost = options.alwaysOnTop && floatingWorks;
      this.webContents = Object.assign(new EventEmitter(),{id:nextId++,sent:[],
        setWindowOpenHandler() {},isDestroyed:() => this.destroyed,isCrashed:() => false,
        send(channel,action) { this.sent.push([channel,action]); }});
    }
    async loadURL() {}
    isDestroyed() { return Boolean(this.destroyed); }
    isAlwaysOnTop() { return this.topmost; }
    setAlwaysOnTop(flag,level) {
      this.calls.push(level);
      this.topmost = flag && (floatingWorks || level === 'pop-up-menu');
    }
    isMinimized() { return Boolean(this.minimized); }
    showInactive() { this.calls.push('showInactive'); this.minimized = false; this.emit('show'); }
    show() { this.calls.push('show'); this.emit('show'); }
    restore() { this.calls.push('restore'); this.minimized = false; this.emit('restore'); }
    focus() { this.calls.push('focus'); }
    hide() { this.calls.push('hide'); this.emit('hide'); }
    setMinimumSize() {}
    setSize() {}
    setTitleBarOverlay(overlay) {this.caption = overlay;}
  }
  return new WorkspaceWindows({BrowserWindow:Window,platform:'win32',onClose:() => {}});
}

test('Windows caption overlays keep native controls on workspace windows and spare the companion',() => {
  const spaces = workspace();
  const main = spaces.show('main'), quick = spaces.show('quick');
  assert.equal(main.win.options.titleBarStyle,'hidden');
  assert.equal(main.win.options.titleBarOverlay.height,38);
  assert.equal(quick.win.options.titleBarOverlay,undefined);
  spaces.caption(main,true,true);
  spaces.caption(quick,true,true);
  assert.equal(main.win.caption.symbolColor,'#ffffff');
  assert.equal(quick.win.caption,undefined);
});

test('the first main window paints its startup view before navigation is ready',() => {
  const spaces = workspace();
  const entry = spaces.show('main',{type:'directory',cwd:'sample'});
  assert.deepEqual(entry.win.calls,[]);
  entry.win.emit('ready-to-show');
  assert.deepEqual(entry.win.calls,['show','focus']);
  assert.deepEqual(entry.win.webContents.sent,[]);
  spaces.ready(entry);
  assert.deepEqual(entry.win.calls,['show','focus']);
  assert.deepEqual(entry.win.webContents.sent.at(-1),['desktop:navigate',{type:'directory',cwd:'sample'}]);
});

test('a moved tab takes the original trail and the original neighbor on return, after acknowledgement',async () => {
  const spaces = workspace();
  const main = spaces.show('main');
  const tab = {key:'tab-1',trail:['first','second'],cursor:1};
  const detached = spaces.show('window',{type:'chat',chatId:'second'},
    {tab,origin:main.key,index:2,before:'tab-before',after:'tab-after'});
  const opening = spaces.waitForTabReady(detached);
  spaces.ready(detached);
  assert.equal(await opening,true);
  assert.deepEqual(spaces.info(detached).detachedTab,tab);
  spaces.ready(main);
  const docking = spaces.returnTab(detached,tab);
  const request = main.win.webContents.sent.at(-1)[1];
  assert.deepEqual(request,{type:'dockTab',token:main.tabDock.token,tab,index:2,before:'tab-before',after:'tab-after'});
  main.tabDock.finish(true);
  assert.equal(await docking,true);
  assert.equal(main.tabDock,null);
  const cancelled = spaces.returnTab(detached,tab);
  main.win.emit('closed');
  assert.equal(await cancelled,false);
});

test('native pin falls back on a missing Windows topmost flag and never activates during maintenance',() => {
  const spaces = workspace(), entry = spaces.show('mini'), win = entry.win;
  assert.deepEqual(win.calls,['floating','pop-up-menu']);
  spaces.ready(entry);
  win.emit('ready-to-show');
  assert.deepEqual(win.calls.splice(2),['showInactive']);
  for (const event of ['restore','show','blur']) {
    win.calls = []; win.topmost = false;
    win.emit(event);
    assert.deepEqual(win.calls,['floating','pop-up-menu']);
    assert.equal(win.isAlwaysOnTop(),true);
    win.emit(event);
    assert.equal(win.calls.length,2);
  }
  const healthy = workspace({floatingWorks:true}).show('mini').win;
  healthy.topmost = false;
  healthy.emit('restore');
  assert.deepEqual(healthy.calls,['floating']);
});

test('first presentation uses the latest mode, and Mini reopening restores without an activating restore',() => {
  const spaces = workspace(), entry = spaces.show('quick'), win = entry.win;
  win.emit('ready-to-show');
  spaces.show('mini');
  win.calls = [];
  spaces.ready(entry);
  assert.deepEqual(win.calls,['showInactive']);
  assert.ok(!win.webContents.sent.some(([,action]) => action?.type === 'focus'));
  win.calls = [];
  win.minimized = true;
  spaces.show('mini');
  assert.deepEqual(win.calls,['showInactive']);
  assert.equal(win.minimized,false);
  win.calls = []; win.minimized = true;
  assert.equal(spaces.show('quick'),entry);
  assert.deepEqual(win.calls,['restore','show','focus']);
  assert.ok(win.webContents.sent.some(([,action]) => action?.type === 'focus'));
  win.calls = [];
  spaces.show('mini');
  assert.deepEqual(win.calls,['showInactive']);
});

test('late paint, reload and stale window events cannot reopen or repin a retired compact window',() => {
  const spaces = workspace(), entry = spaces.show('mini'), win = entry.win;
  spaces.hide(entry);
  win.calls = [];
  spaces.ready(entry);
  win.emit('ready-to-show');
  assert.deepEqual(win.calls,[]);
  spaces.show('mini');
  assert.deepEqual(win.calls,['showInactive']);
  entry.preserveVisibility = true; entry.pendingShow = true; entry.painted = false;
  win.calls = [];
  spaces.ready(entry);
  entry.painted = true;
  spaces.present(entry);
  assert.deepEqual(win.calls,[]);
  win.emit('closed');
  spaces.show('mini');
  win.topmost = false; win.emit('restore'); spaces.ready(entry);
  assert.deepEqual(win.calls,[]);
  const main = spaces.show('main');
  main.win.emit('ready-to-show'); spaces.ready(main);
  assert.deepEqual(main.win.calls,['show','focus']);
});
