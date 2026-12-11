'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 托盘菜单页专用的最小能力面
contextBridge.exposeInMainWorld('menuApi', {
  sendAction: (id) => ipcRenderer.send('menu:action', id),
  hide: () => ipcRenderer.send('menu:hide'),
  onState: (cb) => ipcRenderer.on('menu:state', (_e, state) => cb(state)),
});
