const { contextBridge, ipcRenderer } = require('electron');
const api = {};
for (const name of ['delete-meeting', 'rename-meeting', 'import-package', 'widget-show', 'client-log', 'open-logs', 'config', 'save-config', 'list', 'read', 'begin', 'frame', 'pause', 'resume', 'stop', 'summary', 'diarize', 'rename', 'correct', 'export', 'close']) api[name] = (...args) => ipcRenderer.invoke('meeting:' + name, ...args);
api.onEvent = callback => { const listener = (_event, data) => callback(data); ipcRenderer.on('meeting:event', listener); return () => ipcRenderer.removeListener('meeting:event', listener); };
contextBridge.exposeInMainWorld('meeting', api);
