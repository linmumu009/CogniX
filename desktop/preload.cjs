'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cognix', {
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: value => ipcRenderer.invoke('state:save', value),
  chooseDirectory: () => ipcRenderer.invoke('folder:choose'),
  chooseTextFiles: () => ipcRenderer.invoke('files:choose'),
  listHarnesses: () => ipcRenderer.invoke('harness:list'),
  installHarness: id => ipcRenderer.invoke('harness:install', id),
  openHarnessLogin: id => ipcRenderer.invoke('harness:login', id),
  startRun: request => ipcRenderer.invoke('run:start', request),
  cancelRun: runId => ipcRenderer.invoke('run:cancel', runId),
  onRunEvent(listener) {
    if (typeof listener !== 'function') throw new TypeError('需要传入事件监听函数。');
    const wrapped = (_, event) => listener(event);
    ipcRenderer.on('run:event', wrapped);
    return () => ipcRenderer.removeListener('run:event', wrapped);
  },
});
