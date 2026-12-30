# <picture><source media="(prefers-color-scheme: dark)" srcset="web/brand/helios-wordmark.svg" /><img src="web/brand/helios-wordmark-dark.svg" height="34" alt="HELIOS" /></picture>

**[English](README.md) · 简体中文** · **v0.3.2 公开预览版**

把已有的 GDS 芯片排到整片晶圆或单个曝光场。将芯片合并成组、拖入列中，再读回导出的 GDS，核对芯片位置与实际净距。

[![HELIOS 实际操作：框选合并、整组入列与 GDS 净距回读](docs/media/demo-zh-CN.gif)](docs/media/demo-zh-CN.mp4)

[看 51 秒宣传片](docs/media/demo-zh-CN.mp4) · [看 113.5 秒操作教程](docs/media/walkthrough-zh-CN.mp4) · [打开离线快速入门](docs/guide/index.html#zh-CN)

**本版更新**　复制时自动避开已有芯片和过窄的列。重复对齐不同高度的芯片时，整列保持原位。快速缩放大布局时，工作台减少了重复的颜色和光标计算。查看[更新记录](CHANGELOG.md)。

## 在 Windows x64 上开始

- **安装使用。** 在仓库的 Releases 中选择 **v0.3.2**，下载 `HELIOS-0.3.2-Windows-x64.zip`，对照 `RELEASE-SHA256.txt` 核验后解压并运行 `setup.exe`。从 Windows 开始菜单启动 **HELIOS**。若要在浏览器打开指南，从同一菜单选择 **HELIOS Offline Guide**，或打开安装目录内的 `docs/guide/index.html`。
- **解压直接运行。** 将整个仓库或发行附件 `HELIOS-0.3.2-source.zip` 解压到可写目录，核验并打开根目录的 `HELIOS.exe`。安装程序与应用均未签名。两种桌面用法均需 Microsoft Edge WebView2，程序已内置 Python。

从 v0.3.1 升级前，先关闭 HELIOS，备份工作区。安装版可在原目录升级。解压版请放进新文件夹，确认程序已关闭后再复制工作区。

两种桌面用法默认在 `HELIOS.exe` 旁建立各自的 `workspace`。备份时先关闭程序，复制整个工作区，并保留原始 GDS。桌面程序就绪后可离线使用，无需账号。

## 完成第一次排片

1. **选择工作区。** 双击 `HELIOS.exe` 默认打开「硅光 · 多项目晶圆」，在 200 mm 晶圆上显示 26 × 33 mm 曝光场。点击「预设 ▾」可切换到 100 mm「带主平边」。导入自己的文件时，先选「主工作区」，再点「+ 导入 GDS」。各工作区单独保存，下次从「预设 ▾」选回原来的工作区即可继续编辑。
2. **排片与调整。** 设定晶圆边界、边缘排除和芯片间隔，点击「自动排片」或选中器件卡片后点击「+ 放入所选」。按 `B` 进入框选模式，选两颗芯片后点击「横排合并」，拖入一列，松手后核对列宽和相邻芯片的位置。
3. **校验、预览、导出。** 先点击「校验」，在「列内间隔」选定净距检测层，再点击「预览」。核对回读结果与未排来源后点击「导出」。编辑或换源后重新预览。将 `wafer.gds`、`layout.wafer.json`、`placements.csv`、`manifest.json` 一起保存。

[![深色工作台与晶圆全景](docs/media/hero-4k.png)](docs/media/hero-4k.png)

[列操作](docs/media/columns-zh-CN.gif) · [切换晶圆直径](docs/media/wafer-sizes-zh-CN.gif) · [曝光场](docs/media/stepper-4k.png) · [自定义单场](docs/media/custom-field.png) · [浅色工作台](docs/media/workbench-light.png)

**快捷键** · `F1` / `?` 打开速查 · `Ctrl+F` / `/` 搜索 · `F` 聚焦所选 · `0` 查看全图 · `R` / `Shift+R` 旋转 · `Ctrl+D` 复制 · `Ctrl+Z` 撤销 · `Ctrl+S` 保存。关闭前确认窗口标题前的星号已消失。

在本地打开[视频播放器](docs/media/index.html#zh-CN)，可按章节跳转、切换字幕和宣传片清晰度（1080p / 4K），也可切换到[英文视频](docs/media/index.html#en)。指南和视频可从解压后的文件夹直接打开。

## 从源码运行 · 仓库专用

在 Windows x64 上使用 64 位 CPython 3.12、3.13 或 3.14，在仓库根目录打开 PowerShell。安装命令会将锁定版本的 KLayout 下载到 `.venv`。每次运行展示命令都会新建示例工作区。

```powershell
.\install.cmd
.\showcase.cmd 100 --flat 32.5
```

浏览器将打开一片 100 mm 晶圆，主平边长 32.5 mm，含 **413 颗已放置的芯片**。用 `.\showcase.cmd --mpw` 看单曝光场，用 `.\start.cmd --demo` 试用 14 个内置来源，用 `.\start.cmd` 打开空白工作区。`.\check.cmd` 会在临时目录导出并独立回读。操作时保留终端，切换工作区前按 `Ctrl+C` 停止服务。

- [构建与排错](docs/build-and-troubleshooting.zh-CN.md) · [重建安装程序](installer/README.md) · [架构](docs/architecture.zh-CN.md) · [接口、命令行与恢复](docs/api-and-cli.zh-CN.md)
- [示例库](examples/README.md) · [6 个展示器件](examples/showcase/README.md) · [平台边界与填充](docs/platforms-and-fill.zh-CN.md) · [参与贡献](CONTRIBUTING.md) · [更新记录](CHANGELOG.md)

附带的器件 GDS 是合成示例。回读检查排版几何和所选图层的净距。光学性能、工艺认证和代工厂 DRC 需另行验证。请将私有 GDS 和工作区留在本地。

项目原创内容采用 [MIT 许可](LICENSE)，随附组件见[第三方声明](THIRD_PARTY_NOTICES.md)。
