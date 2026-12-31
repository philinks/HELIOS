# Windows 安装、构建与排错

[English](build-and-troubleshooting.md) · [中文首页](../README.md) · [接口与命令行](api-and-cli.zh-CN.md)

## 从源码运行

使用 Windows x64 及 64 位 CPython 3.12、3.13 或 3.14。在项目根目录的 PowerShell 中运行以下两条命令。安装脚本将 `klayout==0.30.8` 安装到项目的 `.venv`。

```powershell
.\install.cmd
.\start.cmd --demo
```

`.\start.cmd` 打开默认主工作区 `workspace/`，首次使用时为空，之后会重新载入已保存的草稿。浏览器模式使用本机回环服务，保留终端窗口并使用本次启动打印的网址。启动时如需指定工作区，可用 `.\start.cmd --workspace ".\workspace\trial"`。

### 快速自检

安装后可运行 `.\check.cmd`。它会核对示例、重读 32 个 GDS 的几何与预览，在系统临时目录生成一套 14 颗布局，并交给内置校验和独立审计程序。最后一行以 `PASS` 开头表示成功。命令结束后自动清理临时导出。可选的浏览器界面测试和桌面构建见[贡献指南](../CONTRIBUTING.md)。

要直接查看整片效果，运行 `.\showcase.cmd 100 --flat 32.5`。它会在 `showcase workspaces` 下创建新的示例工作区。再次运行会另建工作区。编辑自己的数据时，请使用独立目录并保留原始 GDS 和计划。

## 在本机打包桌面版

使用 Windows x64 Rust MSVC 工具链、Visual Studio C++ 生成工具、Windows SDK 及 Microsoft Edge WebView2 运行时。示例使用 CPython 3.13。构建根目录须在仓库外。命令会在项目虚拟环境中安装 PyInstaller，并将程序和演示工作区放入新的临时目录。若需长期保留，请选择持久化的输出目录和独立工作区。

```powershell
.\install.cmd
.\.venv\Scripts\python.exe -I -B -m pip install "pyinstaller==6.22.3"
$stage = Join-Path $env:TEMP ("helios-build-" + [guid]::NewGuid().ToString("N"))
.\scripts\build-desktop.ps1 -BuildRoot $stage -OutputDir "$stage\bin" -Python ".\.venv\Scripts\python.exe" -Cargo "cargo"
& "$stage\bin\HELIOS.exe" --workspace "$stage\session" --demo
```

构建脚本调用 `desktop/build_windows.py`，按白名单准备源码、网页和示例，封装 Python 引擎，并通过 Cargo 的 `--locked --release --jobs 1 --features bundled` 构建宿主。构建所需依赖须已缓存或可下载。打包后的程序内置引擎，使用系统的 WebView2。仓库根目录纳入版本控制的是经审核的 `HELIOS.exe`。`Local/`、工作区和其他本机构建产物继续排除。

## 核验与恢复

以下示例生成一组新文件并核验。恢复已有方案前请保留交付四件套和原始 GDS。详见[恢复命令](api-and-cli.zh-CN.md)。

```powershell
$exportDir = Join-Path $env:TEMP ("helios-" + [guid]::NewGuid().ToString("N"))
.\.venv\Scripts\python.exe -I -B -m wafer_studio demo --strategy wide_center --mode once --out $exportDir
.\.venv\Scripts\python.exe -I -B -m wafer_studio verify (Join-Path $exportDir "manifest.json")
```

独立检查需要原始 GDS。示例的输入文件位于导出目录的 `inputs` 子目录中，检查其他布局时请改用相应输入目录。`--require-all` 要求覆盖所有来源，验收有意的部分导出时省略该选项并核对未排名单。

```powershell
$inputsDir = Join-Path $exportDir "inputs"
.\.venv\Scripts\python.exe -I -B scripts/audit/check_export.py (Join-Path $exportDir "manifest.json") --inputs $inputsDir --require-all
```

## 依赖与许可

[锁文件](../desktop/Cargo.lock)共 364 条记录，包含本地桌面包。参考 Windows 构建编译了其中 214 个第三方包。详见 [Cargo 清单](licenses/cargo-dependencies.md)、[Windows 运行库清单](licenses/windows-runtime.md)、[MIT 许可](../LICENSE)及[第三方声明](../THIRD_PARTY_NOTICES.md)。另行分发二进制前需核实其依赖许可及源码提供方式。

## 常见问题排错

| 现象 | 常见原因 | 处理办法 |
| --- | --- | --- |
| `ModuleNotFoundError: No module named 'klayout'` | 用错 Python 或未执行安装 | 运行 `.\install.cmd`，并使用 `.\.venv\Scripts\python.exe -I -B ...` |
| `File does not have a GDSII header` / `GDS must have exactly one top cell` | 文件损坏、非 GDSII 或含多个顶层 Cell | 在版图工具中整理为单一非空顶层 Cell 后重扫 |
| `Links are not allowed` / `Path escapes the workspace directory` | 输入含符号链接、目录联接或 `..` | 仅复制普通 `.gds` 文件到工作区 `inputs/` 目录 |
| `409 Conflict`（`STALE_PLAN`、`STALE_PREVIEW`、`SOURCE_CHANGED`） | 草案过期、预览后改参数或源 GDS 被改动 | 刷新/重扫，重新执行**检查**与**预览**后再**导出** |
| `422 Unprocessable Entity`（`ROTATION_FORBIDDEN`、`STREET_CLEARANCE`、`KEEPOUT`、`ACCESS_BLOCKED`） | 布局违背当前平台约束或禁区 | 按问题 ID 调整旋转/位置/禁区或切换预设 |
| `FILL_INVALID`（空填充） | 扣除净距、保护区与碎块后无有效填充图形 | 减小 `clearance_um`、`width_um` 或 `pitch_um`，或检查禁区 |
| `LAYER_CONFLICT` | 指定 `fill.layer` 与源图层或辅助圆层冲突 | 改为 `null` 自动挑层或换用未占用 `[L, D]` |
| `GRID_UNREPRESENTABLE` | 晶圆或混合 DBU 公用网格溢出 32 位 GDS 坐标 | 换用更粗公用 DBU 的输入或减小晶圆直径 |
| 桌面程序无法启动 | 缺少 WebView2 或解压目录不可写 | 确认运行时已安装，尝试可写的本地工作区，另用 `.\start.cmd --workspace ".\workspace\trial" --no-browser` 检查源码环境 |

## 隐私与适用边界

- 运行期仅监听 `127.0.0.1`，无遥测、无云存储、无外链字体/CDN。
- 严禁将机密 GDS、私有 PDK、本机用户名及会话令牌（`X-Wafer-Token`）写入公开
  Issue、日志或媒体文件。

另见：[English Build & Troubleshooting](build-and-troubleshooting.md) ·
[架构与代码地图](architecture.zh-CN.md)
