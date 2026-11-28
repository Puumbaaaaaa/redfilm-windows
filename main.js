const { app, BrowserWindow, ipcMain, dialog, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zip = require('./ziplib');

const APP_TITLE = 'RedFilm 胶片与拍立得暗房';
const ALLOWED_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.tif', '.tiff', '.bmp', '.gif']);
const MAX_IMPORT_BYTES = 300 * 1024 * 1024;

const libRoot = () => path.join(app.getPath('userData'), 'library');
const mediaRoot = () => path.join(libRoot(), 'media');
const thumbRoot = () => path.join(libRoot(), 'thumbs');
const bucketOf = (sha) => sha.slice(0, 2);

function ensureDirs() {
  for (const d of [libRoot(), mediaRoot(), thumbRoot()]) fs.mkdirSync(d, { recursive: true });
}

function safeJoin(root, rel) {
  const base = path.resolve(root);
  const p = path.resolve(base, rel);
  if (p !== base && !p.startsWith(base + path.sep)) throw new Error('path escape');
  return p;
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'redfilm', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

function registerIpc() {
  // 导入：复制原图进库（按内容哈希去重），不删除源文件（由渲染进程按用户偏好决定）
  ipcMain.handle('media:import', async (_e, srcPath) => {
    ensureDirs();
    if (typeof srcPath !== 'string' || !srcPath) throw new Error('bad path');
    const st = fs.statSync(srcPath);
    if (!st.isFile()) throw new Error('not a file');
    if (st.size > MAX_IMPORT_BYTES) throw new Error('file too large');
    const ext = path.extname(srcPath).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) throw new Error('unsupported ext ' + ext);
    const sha = await sha256File(srcPath);
    const dir = path.join(mediaRoot(), bucketOf(sha));
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, sha + ext);
    if (!fs.existsSync(dest)) fs.copyFileSync(srcPath, dest);
    return {
      sha,
      ext,
      bytes: fs.statSync(dest).size,
      name: path.basename(srcPath),
      copied: true
    };
  });

  // 按字节导入（不依赖文件路径，拖拽/选择器/测试都能用）
  ipcMain.handle('media:import-buffer', async (_e, name, buf) => {
    ensureDirs();
    const data = Buffer.from(buf);
    if (!data.length) throw new Error('empty file');
    if (data.length > MAX_IMPORT_BYTES) throw new Error('file too large');
    const ext = path.extname(String(name || '')).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) throw new Error('unsupported ext ' + ext);
    const sha = crypto.createHash('sha256').update(data).digest('hex');
    const dir = path.join(mediaRoot(), bucketOf(sha));
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, sha + ext);
    if (!fs.existsSync(dest)) fs.writeFileSync(dest, data);
    return { sha, ext, bytes: data.length, name: path.basename(String(name || ('photo' + ext))) };
  });

  // 缩略图写入（画布编码在渲染进程做，主进程只落盘）
  ipcMain.handle('media:thumb', async (_e, sha, kind, buf) => {
    ensureDirs();
    if (!/^[a-f0-9]{64}$/.test(String(sha))) throw new Error('bad sha');
    if (kind !== 's' && kind !== 'm') throw new Error('bad kind');
    const data = Buffer.from(buf);
    if (!data.length) throw new Error('empty thumb');
    const fp = path.join(thumbRoot(), sha + '_' + kind + '.webp');
    fs.writeFileSync(fp, data);
    return { ok: true, bytes: data.length };
  });

  // 读出原图字节（导出带框时按原尺寸重绘用）
  ipcMain.handle('media:read', async (_e, sha, ext) => {
    const fp = path.join(mediaRoot(), bucketOf(sha), sha + ext);
    if (!fs.existsSync(fp)) throw new Error('missing media');
    const buf = fs.readFileSync(fp);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  });

  // 导出原图：默认弹保存框；测试可传 dest 直接写
  ipcMain.handle('media:export-original', async (_e, sha, ext, name, dest) => {
    const src = path.join(mediaRoot(), bucketOf(sha), sha + ext);
    if (!fs.existsSync(src)) throw new Error('missing media');
    let target = dest;
    if (!target) {
      const r = await dialog.showSaveDialog({
        title: '导出原图',
        defaultPath: name || ('redfilm-' + sha.slice(0, 8) + ext),
        filters: [{ name: '图片', extensions: [ext.replace('.', ''), 'jpg', 'png'] }]
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      target = r.filePath;
    }
    fs.copyFileSync(src, target);
    return { ok: true, path: target, bytes: fs.statSync(target).size };
  });

  // 导出渲染结果（带框图）：PNG / JPEG 由渲染进程编码好传字节
  ipcMain.handle('media:save-image', async (_e, buf, name, ext, dest) => {
    const data = Buffer.from(buf);
    if (!data.length) throw new Error('empty');
    let target = dest;
    if (!target) {
      const r = await dialog.showSaveDialog({
        title: '导出图片',
        defaultPath: name || ('redfilm.' + (ext || 'png')),
        filters: [{ name: '图片', extensions: [(ext || 'png').replace('.', '')] }]
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      target = r.filePath;
    }
    fs.writeFileSync(target, data);
    return { ok: true, path: target, bytes: data.length };
  });

  // 导入后按偏好删除源文件（只删用户明确勾选过的、且不在库内的文件）
  ipcMain.handle('media:delete-source', async (_e, srcPath) => {
    if (typeof srcPath !== 'string' || !srcPath) return { ok: false };
    const abs = path.resolve(srcPath);
    if (abs.startsWith(path.resolve(libRoot()) + path.sep)) return { ok: false, reason: 'inside-library' };
    try {
      fs.unlinkSync(abs);
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: String(err && err.message) };
    }
  });

  // 整库备份：manifest.json + media/ 打进一个 .redfilm（store-only zip）
  ipcMain.handle('backup:export', async (_e, manifestJson, mediaList, dest) => {
    ensureDirs();
    const entries = [{ name: 'manifest.json', data: Buffer.from(String(manifestJson), 'utf8') }];
    let missing = 0;
    for (const it of mediaList || []) {
      const fp = path.join(mediaRoot(), bucketOf(it.sha), it.sha + it.ext);
      if (!fs.existsSync(fp)) { missing++; continue; }
      entries.push({ name: 'media/' + bucketOf(it.sha) + '/' + it.sha + it.ext, filePath: fp });
    }
    let target = dest;
    if (!target) {
      const r = await dialog.showSaveDialog({
        title: '导出整库备份',
        defaultPath: 'redfilm-backup-' + new Date().toISOString().slice(0, 10) + '.redfilm',
        filters: [{ name: 'RedFilm 备份', extensions: ['redfilm'] }]
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      target = r.filePath;
    }
    const res = zip.writeZip(target, entries);
    return { ok: true, path: target, bytes: res.bytes, media: entries.length - 1, missing };
  });

  // 整库恢复：支持 .redfilm（含原图）与老 .json（纯元数据）
  ipcMain.handle('backup:import', async (_e, src) => {
    ensureDirs();
    let target = src;
    if (!target) {
      const r = await dialog.showOpenDialog({
        title: '选择备份文件',
        properties: ['openFile'],
        filters: [{ name: 'RedFilm 备份', extensions: ['redfilm', 'json'] }]
      });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      target = r.filePaths[0];
    }
    const ext = path.extname(target).toLowerCase();
    if (ext === '.json') {
      return { ok: true, kind: 'json', manifest: fs.readFileSync(target, 'utf8'), restored: 0, skipped: 0 };
    }
    const z = zip.readZipList(target);
    try {
      const man = z.entries.find((e) => e.name === 'manifest.json');
      if (!man) throw new Error('缺少 manifest.json');
      const manifest = zip.readEntryData(z, man).toString('utf8');
      let restored = 0, skipped = 0;
      for (const e of z.entries) {
        if (!e.name.startsWith('media/')) continue;
        const rel = e.name.slice('media/'.length);
        const dest = safeJoin(mediaRoot(), rel);
        if (fs.existsSync(dest)) { skipped++; continue; }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        zip.extractEntry(z, e, dest);
        restored++;
      }
      return { ok: true, kind: 'redfilm', manifest, restored, skipped };
    } finally {
      z.close();
    }
  });

  // 清空媒体库（原图 + 缩略图）；备份目录不动
  ipcMain.handle('media:purge', async () => {
    const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} };
    rm(mediaRoot());
    rm(thumbRoot());
    ensureDirs();
    return { ok: true };
  });

  ipcMain.handle('app:version', () => app.getVersion());

  // 升级时自动备份到 userData/backups，不弹窗
  ipcMain.handle('backup:auto', async (_e, manifestJson, mediaList) => {
    ensureDirs();
    const dir = path.join(app.getPath('userData'), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dest = path.join(dir, 'auto-' + stamp + '.redfilm');
    const entries = [{ name: 'manifest.json', data: Buffer.from(String(manifestJson), 'utf8') }];
    for (const it of mediaList || []) {
      const fp = path.join(mediaRoot(), bucketOf(it.sha), it.sha + it.ext);
      if (fs.existsSync(fp)) entries.push({ name: 'media/' + bucketOf(it.sha) + '/' + it.sha + it.ext, filePath: fp });
    }
    const res = zip.writeZip(dest, entries);
    return { ok: true, path: dest, bytes: res.bytes, media: entries.length - 1 };
  });

  ipcMain.handle('media:info', async () => {
    ensureDirs();
    const count = (dir) => {
      let n = 0;
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p); else n++;
        }
      };
      try { walk(dir); } catch (_) {}
      return n;
    };
    return {
      lib: libRoot(),
      media: count(mediaRoot()),
      thumbs: count(thumbRoot())
    };
  });
}

function registerProtocol() {
  protocol.handle('redfilm', async (req) => {
    try {
      const u = new URL(req.url);
      const kind = u.hostname; // thumb | media
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      if (!rel || rel.includes('..')) return new Response('bad request', { status: 400 });
      const root = kind === 'thumb' ? thumbRoot() : (kind === 'media' ? mediaRoot() : null);
      if (!root) return new Response('not found', { status: 404 });
      const fp = safeJoin(root, rel);
      if (!fs.existsSync(fp)) return new Response('not found', { status: 404 });
      const upstream = await net.fetch('file://' + fp.replace(/\\/g, '/'));
      const body = Buffer.from(await upstream.arrayBuffer());
      return new Response(body, {
        headers: {
          'content-type': upstream.headers.get('content-type') || 'application/octet-stream',
          'access-control-allow-origin': '*',
          'cache-control': 'no-cache'
        }
      });
    } catch (err) {
      return new Response('error', { status: 500 });
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: APP_TITLE,
    autoHideMenuBar: true,
    backgroundColor: '#F6F4EF',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  if (process.env.REDFILM_DEBUG) win.loadFile('index.html', { query: { rfdebug: '1' } });
  else win.loadFile('index.html');
  // 页面 <title> 会覆盖窗口标题；窗口标题固定为应用名
  win.on('page-title-updated', (e) => {
    e.preventDefault();
    win.setTitle(APP_TITLE);
  });
}

app.whenReady().then(() => {
  ensureDirs();
  registerProtocol();
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
