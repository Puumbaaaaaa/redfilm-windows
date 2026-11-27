# RedFilm Windows 桌面版打包指南

本压缩包包含 **Windows 桌面宽屏版 RedFilm** 的完整 Electron 工程与 GitHub Actions 云端打包脚本。

## 方式一：零配置，用 GitHub 云端直接生成 Windows `.exe`（推荐）
1. 在 GitHub 新建一个仓库（例如 `redfilm-windows`），将本压缩包解压后的全部文件上传到仓库根目录。
2. 点击仓库顶部的 **Actions**，等待 `Build RedFilm Windows EXE` 运行完成（约 3 分钟）。
3. 在底部的 **Artifacts** 中下载 `RedFilm-Windows-EXE`，解压即可得到免安装便携版 `.exe` 和标准安装版 `Setup.exe`，双击直接运行！

## 方式二：在 Windows 电脑本地直接运行或打包
安装 Node.js 20+ 后在解压目录打开终端：
```bash
npm install
npm start          # 直接以桌面软件启动预览
npm run build:win  # 在 dist/ 目录生成 .exe 安装包与便携版
```

## 方式三：免打包直接双击运行
解压后直接用 Edge / Chrome 双击打开 `index.html` 即可离线使用；支持与安卓手机版通过左侧栏「导出同步备份 / 导入手机备份（JSON）」互通数据。
