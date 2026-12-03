'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cognix', {
  loadState: () => ipcRenderer.invoke('state:load'),
  loadImage: attachment => ipcRenderer.invoke('image:load', attachment),
  saveState: value => ipcRenderer.invoke('state:save', value),
  chooseDirectory: () => ipcRenderer.invoke('folder:choose'),
  importAttachment: (name, bytes) => ipcRenderer.invoke('files:import', name, bytes),
  chooseFolderSnapshot: () => ipcRenderer.invoke('files:folder'),
  captureSources: () => ipcRenderer.invoke('capture:list'),
  captureSource: id => ipcRenderer.invoke('capture:take', id),
  libraryList: () => ipcRenderer.invoke('library:list'),
  librarySave: attachment => ipcRenderer.invoke('library:save', attachment),
  libraryGet: id => ipcRenderer.invoke('library:get', id),
  libraryChange: op => ipcRenderer.invoke('library:change', op),
  projectsList: () => ipcRenderer.invoke('projects:list'),
  projectsChange: op => ipcRenderer.invoke('projects:change', op),
  listHarnesses: () => ipcRenderer.invoke('harness:list'),
  installHarness: id => ipcRenderer.invoke('harness:install', id),
  openHarnessLogin: id => ipcRenderer.invoke('harness:login', id),
  startRun: request => ipcRenderer.invoke('run:start', request),
  cancelRun: runId => ipcRenderer.invoke('run:cancel', runId),
  onFlushState(listener) {
    ipcRenderer.on('state:flush', async () => {
      try {await listener();} finally {ipcRenderer.send('state:flushed');}
    });
  },
  onRunEvent(listener) {
    if (typeof listener !== 'function') throw new TypeError('需要传入事件监听函数。');
    const wrapped = (_, event) => listener(event);
    ipcRenderer.on('run:event', wrapped);
    return () => ipcRenderer.removeListener('run:event', wrapped);
  },
});
