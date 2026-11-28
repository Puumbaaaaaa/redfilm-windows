const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 只暴露媒体库需要的窄接口；不给 fs / path / child_process。
contextBridge.exposeInMainWorld('RF', {
  version: 1,
  pathFor: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch (e) { return ''; } },
  importFile: (p) => ipcRenderer.invoke('media:import', p),
  importBuffer: (name, buf) => ipcRenderer.invoke('media:import-buffer', name, buf),
  writeThumb: (sha, kind, buf) => ipcRenderer.invoke('media:thumb', sha, kind, buf),
  readOriginal: (sha, ext) => ipcRenderer.invoke('media:read', sha, ext),
  exportOriginal: (sha, ext, name, dest) => ipcRenderer.invoke('media:export-original', sha, ext, name, dest),
  saveImage: (buf, name, ext, dest) => ipcRenderer.invoke('media:save-image', buf, name, ext, dest),
  deleteSource: (p) => ipcRenderer.invoke('media:delete-source', p),
  info: () => ipcRenderer.invoke('media:info'),
  appVersion: () => ipcRenderer.invoke('app:version'),
  purgeMedia: () => ipcRenderer.invoke('media:purge'),
  autoBackup: (manifest, media) => ipcRenderer.invoke('backup:auto', manifest, media),
  backupExport: (manifest, media, dest) => ipcRenderer.invoke('backup:export', manifest, media, dest),
  backupImport: (src) => ipcRenderer.invoke('backup:import', src)
});
