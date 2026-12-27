# 构建与发布

## 本地构建

```bash
npm install
npm run tauri build
```

产物位置：`src-tauri/target/release/bundle/`

| 平台 | 产物 |
| --- | --- |
| Windows | `msi/*.msi`、`nsis/*-setup.exe`、便携版 exe（`target/release/dexrs-gui.exe`） |
| macOS | `dmg/*.dmg` |
| Linux | `deb/*.deb`、`rpm/*.rpm`、`appimage/*.AppImage` |

## CI 构建（.github/workflows/build.yml）

- **默认矩阵只包含 Windows x64**（快速出包）
- **仓库变量 `BUILD_MATRIX`** 可覆盖默认矩阵：仓库 Settings → Secrets and variables →
  Actions → Variables 新建 `BUILD_MATRIX`，值为 matrix JSON。全部平台的 JSON：

  ```json
  {"include":[
    {"os":"windows-latest","target":"x86_64-pc-windows-msvc"},
    {"os":"macos-latest","target":"aarch64-apple-darwin"},
    {"os":"macos-13","target":"x86_64-apple-darwin"},
    {"os":"ubuntu-22.04","target":"x86_64-unknown-linux-gnu"},
    {"os":"ubuntu-24.04-arm","target":"aarch64-unknown-linux-gnu"}
  ]}
  ```

- **push 到 main**：按矩阵构建，产物上传到 run 页 Artifacts
- **push v* tag**：构建 + 自动创建 GitHub Release 并挂全部安装包

| Runner | Target | 产物 |
| --- | --- | --- |
| windows-latest | x86_64-pc-windows-msvc | MSI + NSIS + 便携 zip |
| macos-latest | aarch64-apple-darwin | dmg |
| macos-13 | x86_64-apple-darwin | dmg |
| ubuntu-22.04 | x86_64-unknown-linux-gnu | deb/rpm/AppImage |
| ubuntu-24.04-arm | aarch64-unknown-linux-gnu | deb/rpm/AppImage |

## Windows 产物说明

| 文件 | 性质 | WebView2 要求 |
| --- | --- | --- |
| `*-setup.exe` | NSIS 安装向导（可选 per-user / per-machine） | 安装时自动检测并引导安装 |
| `*.msi` | MSI 安装包（组策略/批量部署友好） | 首次启动需系统已有 WebView2 |
| `*_portable.zip` | 便携版，解压即用、单文件无残留 | 需系统已有 WebView2（Win10 1803+/Win11 默认内置） |

## 已知注意事项

- **macOS runner**：部分较新账号会遇到 `The configuration 'macos-14-arm64-us-default' is not supported`
  导致任务排队即取消；矩阵已改用 `macos-latest` 规避。若仍被取消，检查仓库
  Settings → Actions 的计费与权限设置
- **交叉编译**：从 Linux 交叉编译 Windows 需 MSVC SDK（cargo-xwin），微软 CDN 不可达时无法进行；
  官方推荐 CI 或原生机器构建
- **Actions 版本**：checkout@v7 / setup-node@v7 / upload-artifact@v7 / download-artifact@v8
  均运行在 Node 24；不要降回 Node 20 目标版本（会产生 deprecation 告警）
