const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('recorderWidget', {
 geometry: data => ipcRenderer.invoke('widget:geometry', data),
 state: () => ipcRenderer.invoke('widget:state'),
 action: action => ipcRenderer.invoke('widget:action', action),
 onState: callback => ipcRenderer.on('widget:state', (_e, data) => callback(data)),
 onLevel: callback => ipcRenderer.on('widget:level', (_e, data) => callback(data))
});
