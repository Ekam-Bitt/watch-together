const { contextBridge, ipcRenderer, webUtils } = require('electron')
contextBridge.exposeInMainWorld('native', {
  platform: process.platform,
  choose: () => ipcRenderer.invoke('choose'),
  chooseAudio: () => ipcRenderer.invoke('choose-audio'),
  chooseSubtitles: () => ipcRenderer.invoke('choose-subtitles'),
  openDropped: file => ipcRenderer.invoke('open', webUtils.getPathForFile(file)),
  closeMovie: () => ipcRenderer.invoke('close-movie'),
  copy: text => ipcRenderer.invoke('copy', text),
  allow: kind => ipcRenderer.invoke('allow', kind),
  fullScreen: on => ipcRenderer.send('full-screen', on),
  windowButtons: on => ipcRenderer.send('window-buttons', on),
  onMenu: fn => ipcRenderer.on('menu', (_, name) => fn(name)),
  relays: () => ipcRenderer.invoke('relays'),
  about: () => ipcRenderer.invoke('about')
})
