# HELIOS 0.3.2 Windows x64 安装与复现

## 安装和卸载

建议获取完整的 `HELIOS-0.3.2-Windows-x64.zip`。直接从 GitHub Release 下载时，先按该 Release 附带的 `RELEASE-SHA256.txt` 核对附件。收到完整 Windows 分发目录时，使用外层的 `SHA256SUMS.txt` 核对 ZIP、setup.exe 及其他文件。完整解压后，使用 ZIP 内的 `SHA256SUMS.txt` 核对解压文件，再在 Windows x64 上运行 setup.exe。setup.exe 和 HELIOS.exe 均未进行代码签名。HELIOS 需要 Microsoft Edge WebView2 Runtime，Python 随程序提供。安装过程可离线完成。

安装面向当前用户，固定写入 %LOCALAPPDATA%\Programs\HELIOS。开始菜单和桌面提供 HELIOS 入口，开始菜单中的 **HELIOS Offline Guide** 在默认浏览器中打开安装目录的 docs\guide\index.html。安装完成后可手动启动 HELIOS。完整解压 ZIP 后，可先打开根层的 使用指南.html，离线浏览双语操作说明、动图和视频。请保留 docs 和 web 的相对层级。

转交完整 Windows ZIP 时，同时提供同版项目源码包。单独转交 setup.exe 时，同时提供同版项目源码包、third-party-sources.zip、LICENSE、THIRD_PARTY_NOTICES.md 和 docs/licenses 中的许可文件。Windows ZIP 已附第三方源码 ZIP、许可与通知。

升级或卸载前关闭 HELIOS，以及正打开安装文件的浏览器、编辑器等应用。请先备份整个 workspace。v0.3.2 支持从原始安装包或公开预览安装包安装的 v0.3.1 原位升级，也支持 v0.3.2 同版重装。安装器先核查安装标记和已有程序的 SHA-256，旧版原始安装还会核对当前用户的安装登记。若目录归属不明、已有文件与新增发行文件冲突、文件被锁定或目标路径过长，安装会提示停止。保留提示涉及的目录，处理原因后再重试。

HELIOS 运行后会在程序旁创建 workspace。从 Windows 设置的“已安装的应用”卸载会移除安装器列出的发行文件，并保留 workspace 和其他自建文件。卸载后如有保留文件，安装目录还会保留用于下次安装识别的 HELIOS-0.3.install。迁移前请关闭 HELIOS，备份整个 workspace。便携运行与安装运行各用程序旁的 workspace。

## 构建安装器

使用支持 Modern UI 2 和 Unicode 的 NSIS 3，已验证 MakeNSIS v3.04。源树须含完整的 docs/guide、docs/media、docs/licenses 和 web/brand 发行文件。指南入口为 docs/guide/index.html。媒体页 HTML 的“快速入门”及播放器切换语言后的同一链接均应指向 ../guide/index.html。编译前应使用发行清单核对源树，并确认 installer/payload.nsh 逐项列出了对应的发行文件。

在源树根目录运行以下命令，输出 HELIOS-0.3.2-setup.exe。MakeNSIS 3.04 会对编译时直接使用 setup.exe 发出兼容性警告 9000，版本化构建名让 /WX 保持生效。发行时把已经核验的构建产物逐字节复制为发行目录的 setup.exe，再核验两者 SHA-256 一致。保留 MakeNSIS 默认的目录切换行为，以脚本所在目录解析相对路径。

~~~powershell
makensis.exe /V3 /WX /INPUTCHARSET UTF8 installer\setup.nsi
~~~

installer/payload.nsh 同时定义发行文件、升级替换及卸载范围。仓库内容只有列入清单才会打包。调整任一相对文件时，检查指南、播放器和快捷方式的目标，同时更新 Windows ZIP、第三方源码与许可记录、清单和校验值。

### 欢迎与完成页的晶圆图

NSIS 从 installer/wafer.bmp 读取两页共用的 164 × 314 像素晶圆图。签出的 BMP 可直接编译。只有需要重制图时才使用 Pillow。在可写的源树中准备好 Pillow，并从仓库根运行 `python -B -X utf8 installer/make_banner.py`，脚本会重写同目录的 wafer.bmp。

NSIS uses the checked-in installer/wafer.bmp for both the welcome and finish pages. Pillow is only needed to regenerate the bitmap with installer/make_banner.py.

Windows 短时占用文件时，安装器会自动重试，等待超过 1 秒后在详细信息中提示涉及的文件。每次文件操作最多重试 24 次，分为三段，每段 8 次，间隔依次为 125、250 和 500 毫秒，合计最多约 7 秒。校验仍按原标记、文件长度和 SHA-256 执行。文件持续被占用时，按原保护边界拒绝操作或回滚。若仍有暂存文件，保留现场和操作详细信息。

### 同步维护者重编的程序

官方 v0.3.2 使用 30,596,096 字节的 HELIOS.exe，SHA-256 为 `e4576e65a894edb5902ec2ed894d5efdddf9f1b190b5889e19e43aa85883a543`。若维护者为自己的构建重编程序，在干净的源树候选中确定用于打包的根层 HELIOS.exe，再从该根目录读取该文件的实际字节数和 SHA-256。

~~~powershell
$app = Get-Item -LiteralPath .\HELIOS.exe
'APP_BYTES = {0}' -f $app.Length
'APP_HASH = {0}' -f (Get-FileHash -LiteralPath $app.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
~~~

将这两个值同时写入 installer/setup.nsi 的 APP_BYTES（十进制字节数）和 APP_HASH（引号内 64 个十六进制字符的 SHA-256），保留 PREVIOUS_BYTES 和 PREVIOUS_HASH 对应的受支持旧版指纹。更新发行校验，重编 setup.exe。安装器提取后会先校验暂存程序，两项都符合才会备份或替换原安装文件。安装后先在隔离目录验证全新安装、重装和卸载。

上面两个旧版安装包以外的自定义构建，请按独立迁移处理。关闭旧程序，备份整个 workspace，保留旧安装中的原程序和卸载器，运行与原程序匹配的原卸载器，然后安装新构建并按需恢复工作区。若原程序已被手工换掉，从可信的原发行物恢复与原校验匹配的程序后再运行原卸载器。改写安装标记无法代替这一步。

### 隔离验收

选择并创建一个专供测试的本机绝对目录，将 HELIOS_TEST_ROOT、TEMP 和 TMP 都指向该隔离目录中已创建的目录。测试安装目标必须是 HELIOS_TEST_ROOT 的下级目录，目标最长 180 个 UTF-16 代码单元。测试安装用 `/S /TESTONLY /D=绝对目标目录`，测试卸载用 `/S /TESTONLY _?=绝对目标目录`，卸载时先将 Uninstall.exe 复制到目标目录外的隔离目录再执行。NSIS 的 `/D=` 和 `_?=` 须作为最后一个参数，Windows 原始命令行上不要给其值另加引号，即使路径包含空格。快捷方式写在测试安装目录内，测试模式不写安装登记。可使用合成 workspace 文件检查保留结果。

状态码 0 表示完成，2 表示目标检查时拒绝，3 表示执行中未完成，包括安装包内程序校验失败。若一次操作失败并留下 .helios-setup，保留该目录和安装目录，检查备份及安装日志后再恢复或重试。

## English

Use the complete `HELIOS-0.3.2-Windows-x64.zip`. For direct downloads from GitHub, first verify the asset against `RELEASE-SHA256.txt` attached to that GitHub Release. If you received the complete Windows release folder, use its outer `SHA256SUMS.txt` to verify the ZIP, setup.exe and other files. After extracting the ZIP, use its own `SHA256SUMS.txt` to check the extracted files, then run setup.exe on Windows x64. The installer and application are unsigned. The per-user installation goes to %LOCALAPPDATA%\Programs\HELIOS. The HELIOS Offline Guide shortcut opens docs\guide\index.html. Before installing, open 使用指南.html from the extracted ZIP to read the offline guide and access the videos. Keep the docs and web folders in place.

Provide the corresponding project source archive when sharing the complete Windows ZIP. If sharing setup.exe on its own, also supply the matching project source archive, third-party-sources.zip, LICENSE, THIRD_PARTY_NOTICES.md and the license files under docs/licenses. The Windows ZIP already includes the third-party source archive, license files and notices.

HELIOS needs Microsoft Edge WebView2 Runtime. Python is bundled. Close HELIOS and any application holding the installed files before installing or uninstalling. Back up the entire workspace before upgrading. HELIOS v0.3.2 recognises both the original and preview v0.3.1 installations and can reinstall this v0.3.2 build. Uninstall from Windows Settings. The application creates its workspace beside HELIOS.exe. Uninstall preserves it and other user-created files. When files remain, HELIOS-0.3.install records the retained state for a later reinstall.

Build from the repository root with the Unicode NSIS command above. For a custom rebuild, set APP_BYTES and APP_HASH in installer/setup.nsi to the exact size and SHA-256 of the chosen root HELIOS.exe, then rebuild setup.exe and test it in isolation. Keep the PREVIOUS_BYTES and PREVIOUS_HASH of the supported earlier version unchanged. For other custom binaries, back up the workspace and uninstall the original application with its matching uninstaller before installing the custom build. The explicit payload list controls both packaging and removal. Use the separate Windows distribution for the packaged third-party sources, notices and checksums.