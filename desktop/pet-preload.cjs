'use strict';

const {ipcRenderer} = require('electron');
window.addEventListener('DOMContentLoaded',() => {
  document.querySelector('button').addEventListener('click',() => ipcRenderer.send('pet:quick'));
  ipcRenderer.on('pet:preferences',(_event,{english:en,motion}) => {
    const handle = document.querySelector('.handle'), button = document.querySelector('button');
    document.documentElement.lang = en ? 'en' : 'zh-CN';
    document.documentElement.dataset.motion = motion;
    document.title = en ? 'CogniX companion' : 'CogniX 桌面伙伴';
    handle.title = en ? 'Drag companion' : '拖动伙伴';
    handle.setAttribute('aria-label',handle.title);
    button.setAttribute('aria-label',en ? 'Open Quick Chat' : '打开快速聊天');
    button.title = en ? 'Open Quick Chat · right-click for more' : '打开快速聊天 · 右键更多';
  });
});
