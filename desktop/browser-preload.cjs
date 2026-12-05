'use strict';
const {contextBridge,ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('browserControls',{
  act:op=>ipcRenderer.invoke('browser:action',op),
  onState(fn) {ipcRenderer.on('browser:state',(_event,state,error)=>fn(state,error));},
  onAddressFocus(fn) {ipcRenderer.on('browser:address-focus',()=>fn());},
});
