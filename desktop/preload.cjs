'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cognix', {
  loadState: () => ipcRenderer.invoke('state:load'),
  loadImage: attachment => ipcRenderer.invoke('image:load', attachment),
  saveState: value => ipcRenderer.invoke('state:save', value),
  chooseDirectory: () => ipcRenderer.invoke('folder:choose'),
  importAttachment: (name, bytes) => ipcRenderer.invoke('files:import', name, bytes),
  openSource: url => ipcRenderer.invoke('source:open', url),
  artifactSiteAddress: (id, value) => ipcRenderer.invoke('artifact:site-address', id, value),
  artifactPreview: id => ipcRenderer.invoke('artifact:preview', id),
  artifactComments: (id, op) => ipcRenderer.invoke('artifact:comments', id, op),
  artifactAction: (id, action) => ipcRenderer.invoke('artifact:action', id, action),
  chooseFolderSnapshot: () => ipcRenderer.invoke('files:folder'),
  captureSources: () => ipcRenderer.invoke('capture:list'),
  captureSource: id => ipcRenderer.invoke('capture:take', id),
  libraryList: () => ipcRenderer.invoke('library:list'),
  librarySave: attachment => ipcRenderer.invoke('library:save', attachment),
  libraryGet: id => ipcRenderer.invoke('library:get', id),
  libraryChange: op => ipcRenderer.invoke('library:change', op),
  projectsList: () => ipcRenderer.invoke('projects:list'),
  pageHistory: request => ipcRenderer.invoke('projects:page-history', request),
  readWhiteboard: id => ipcRenderer.invoke('whiteboard:read', id),
  saveWhiteboard: (id, update) => ipcRenderer.invoke('whiteboard:save', id, update),
  projectsChange: op => ipcRenderer.invoke('projects:change', op),
  providers: {
    info: () => ipcRenderer.invoke('providers:info'),
    list: () => ipcRenderer.invoke('providers:list'),
    preview: (url, protocol, model) => ipcRenderer.invoke('providers:preview', url, protocol, model),
    save: (draft, existingId) => ipcRenderer.invoke('providers:save', draft, existingId),
    remove: id => ipcRenderer.invoke('providers:remove', id),
    discover: (draft, existingId) => ipcRenderer.invoke('providers:discover', draft, existingId),
    test: request => ipcRenderer.invoke('providers:test', request),
  },
  chatgpt: {
    list: () => ipcRenderer.invoke('chatgpt:list'),
    signIn: id => ipcRenderer.invoke('chatgpt:signin', id),
    cancel: () => ipcRenderer.invoke('chatgpt:cancel'),
    select: id => ipcRenderer.invoke('chatgpt:select', id),
    models: id => ipcRenderer.invoke('chatgpt:models', id),
    disconnect: id => ipcRenderer.invoke('chatgpt:disconnect', id),
    usage: () => ipcRenderer.invoke('chatgpt:usage'),
  },
  listHarnesses: () => ipcRenderer.invoke('harness:list'),
  installHarness: id => ipcRenderer.invoke('harness:install', id),
  openHarnessLogin: (id, context) => ipcRenderer.invoke('harness:login', id, context),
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
