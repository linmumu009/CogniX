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
  }
  return new WorkspaceWindows({BrowserWindow:Window,platform:'win32',onClose:() => {}});
}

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
