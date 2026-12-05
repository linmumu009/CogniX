'use strict';

const {ipcRenderer} = require('electron');
window.addEventListener('DOMContentLoaded',() => {
  const handle = document.querySelector('.handle'), button = document.querySelector('button');
  button.addEventListener('click',() => ipcRenderer.send('pet:quick'));
  button.addEventListener('keydown',event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();ipcRenderer.send('pet:menu');
  });
  ipcRenderer.on('pet:preferences',(_event,{english:en,motion,theme,contrast}) => {
    document.documentElement.lang = en ? 'en' : 'zh-CN';
    document.documentElement.dataset.motion = motion;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.contrast = contrast;
    document.title = en ? 'CogniX companion' : 'CogniX 桌面伙伴';
    handle.title = en ? 'Drag companion' : '拖动伙伴';
    handle.setAttribute('aria-label',handle.title);
    button.setAttribute('aria-label',en ? 'Open Quick Chat' : '打开快速聊天');
    button.title = en ? 'Open Quick Chat · right-click or Shift+F10 for more' : '打开快速聊天 · 右键或 Shift+F10 更多';
  });
});
