'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// 渲染进程唯一的系统能力入口：全部走 ipcMain/ipcRenderer，不泄漏 Node 能力
contextBridge.exposeInMainWorld('api', {
  // 数据
  loadTasks: () => ipcRenderer.invoke('tasks:load'),
  saveTasks: (tasks) => ipcRenderer.invoke('tasks:save', tasks),
  importData: () => ipcRenderer.send('app:import'),
  onTasksUpdated: (cb) => ipcRenderer.on('tasks:updated', (_e, tasks) => cb(tasks)),

  // 应用状态
  getState: () => ipcRenderer.invoke('app:get-state'),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('app:toggle-always-on-top'),
  onAlwaysOnTopChanged: (cb) => ipcRenderer.on('app:always-on-top-changed', (_e, flag) => cb(flag)),

  // 窗口
  hideWindow: () => ipcRenderer.invoke('window:hide'),
  getBounds: () => ipcRenderer.invoke('window:get-bounds'),
  resizeWindow: (w, h) => ipcRenderer.send('window:resize', w, h),
});
