# 媒体库（原图落盘）设计说明

> 2026-11-28 起，RedFilm 桌面版的照片不再存进 IndexedDB 的 base64，而是**原图复制进本机媒体库**，界面只用派生缩略图。

## 为什么要改

改造前：导入即 `thumb(file, 960或1200)` → JPEG `q0.72` → base64 存 IndexedDB；导出时再 `S=min(1.5,1200/maxSide)` 重采样 + `q0.94`。
一张 24MP 的片子入库后只剩约 0.6MP（2.5% 像素），导出还要插值放大一次。原图从未落盘，不可逆。

## 现在的结构

```
%APPDATA%\redfilm-desktop\library\        ← app.getPath('userData')/library
├── media\<sha前两位>\<sha256>.<ext>       ← 原图，按内容哈希命名，天然去重
└── thumbs\<sha256>_s.webp                 ← 320px，列表/胶片条
    thumbs\<sha256>_m.webp                 ← 1600px，灯箱/索引图取图
```

- 相册照片记录只存元数据：`{ sha, ext, w, h, src, full }`，`src = redfilm://thumb/<sha>_m.webp`，`full = redfilm://media/<xx>/<sha>.<ext>`。
- 自定义协议 `redfilm://` 由主进程注册（`standard + secure + CORS`），只允许读 `library/` 内的文件，路径穿越会被拒。
- 渲染进程不再拿 Node/fs：`preload.js` 只暴露 `importBuffer / writeThumb / readOriginal / exportOriginal / saveImage / deleteSource / info`。

## 导入流程（不依赖文件路径）

`File.arrayBuffer()` → `RF.importBuffer(name, buf)`（主进程算 sha256、按扩展名落盘、已存在则跳过）→ 渲染进程 `createImageBitmap` 生成 320 / 1600 两档 WebP → `RF.writeThumb` 落盘。
这样拖拽、文件选择器、以及自动化注入的文件走的是同一条路；不依赖 Electron 的 `File.path`（31 里对某些来源拿不到）。

## 导出

- **导出原图**：`RF.exportOriginal(sha, ext, name)` → 主进程 `fs.copyFileSync`，**字节级一致**（实测 1,932,087 B 原样）。
- **导出带框**：`buildFramedPhoto(p, r, style, {native:true, asBlob:true, format})` → 用原图 `createImageBitmap` → `S=1` 在 Canvas 上重绘相框 → PNG（默认，无损）或 JPEG 95 → `RF.saveImage` 落盘。
  实测：4000×3000 原图 → gallery 框 4510×3803，PNG 10.2MB / JPEG 2.07MB。
- **索引图**：取图改走 `fetch(redfilm://…) → createImageBitmap`，避免自定义协议把 canvas 标记成跨域（否则 `toDataURL` 直接抛 SecurityError）。

## 兼容与限制（重要）

1. **老照片仍是压缩图**：库里已有的 `data:` 记录不进媒体库，界面标记为"老库压缩图"，无法还原原图；只能重新导入。
2. **JSON 备份不再是自包含的**：新记录里的 `src/full` 指向本机 `redfilm://`，换机器/重装后图片会断。目前还没做"清单 + 媒体库打包"（`.redfilm` 包），这是下一步必须先补的。
3. 拍立得库（instax / Polaroid）：上传与电子化的结果已接媒体库（1200px 长边、JPEG q0.95、按内容去重），单张导出仍用 1600 缩略图（12px/mm 输出 1056×1284，够用）。
4. **"导入后删除源文件"**：只在能拿到源路径时生效（拖拽、原生选择器）；拿不到路径就只复制不删。
5. 打包时 `preload.js` 必须随包发布（electron-builder 默认包含根目录文件，已验证 dev 启动可用）。

## 自测入口

- `node --check main.js / preload.js / 内联脚本`
- 真实 Electron + CDP 端到端：导入 4000×3000 → 落盘 `media/e0/<sha>.jpg` + 两档 thumbs → 胶片条取 1600 thumb → 大图取 4000×3000 原图 → 导出面板出现 PNG/JPEG 与「导出原图」→ 生成索引图 canvas 正常。
- 调试钩子：`REDFILM_DEBUG=1` 启动时页面带 `?rfdebug=1`，暴露 `window.__RF_DEBUG`（仅调试用）。


## .redfilm 备份包（2026-11-28 补）

`ziplib.js` 是自写的最小 ZIP（store-only + CRC32，无第三方依赖）。

- **导出**：`RF.backupExport(manifest, mediaList)` → 弹保存框 → 写一个 `.redfilm`：
  `manifest.json`（rolls/photos/polars/albums/prefs，磁盘照片只留 sha/ext）+ `media/<xx>/<sha>.<ext>`。
  单文件读入内存逐个写盘，峰值 = 最大单张原图。
- **恢复**：`RF.backupImport()` → 支持 `.redfilm` 与老 `.json`。
  `.redfilm` 会先把 media/ 解到本机库（已存在则跳过），再把 manifest 交给渲染进程 `mergeBackup()` 合并；
  恢复后自动重建 320/1600 两档缩略图（包里不带 thumb，省体积）。
- 实测：1 张 1.9MB 原图 → 备份 2.27MB；导入新库 restored=1；磁盘落位 `library/media/e0/<sha>.jpg`。
- 已知：demo/老数据里的 data URL 仍会原样进 manifest（333KB 级别），真实库只有磁盘图时会很小。
- 语义是"合并"，不是"覆盖"；往已有数据的库里恢复会出现重复卷（id 不同），需要时可再加"替换模式"。
