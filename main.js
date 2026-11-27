const { app, BrowserWindow } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'RedFilm 胶片与拍立得暗房',
    autoHideMenuBar: true,
    backgroundColor: '#F6F4EF',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile('index.html');
  // 页面 <title> 会覆盖窗口标题；窗口标题固定为应用名
  win.on('page-title-updated', (e) => {
    e.preventDefault();
    win.setTitle('RedFilm 胶片与拍立得暗房');
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
