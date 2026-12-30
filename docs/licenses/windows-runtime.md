# Windows runtime inventory · HELIOS 0.3.2

[Third-party notices](../../THIRD_PARTY_NOTICES.md) · [File inventory with SHA-256](windows-runtime.csv) · [Rust dependencies](cargo-dependencies.md)

The GitHub source archive contains build instructions and inventory files. The executable is included, with native libraries embedded in its engine. Downloaded wheels are omitted. A separate local Windows x64 build was inspected to document what the desktop builder packages.

| Component | Local observation |
| --- | --- |
| Desktop host | Rust, Tauri 2.13.1 and the installed Microsoft WebView2 Runtime |
| Engine | Python 3.13 packaged with PyInstaller 6.22.3 |
| Native files inside the engine | 89 DLL or PYD entries |
| Matching KLayout files | 29 DLLs and 2 PYDs under `klayout/` match the installed 0.30.8 distribution byte for byte |
| Other native files | 58 entries, including the Python interpreter and extension modules, runtime support, OpenSSL and libffi |

The CSV lists archive-relative paths, byte counts, SHA-256 values and the results of the KLayout comparison. A blank comparison column means the entry was outside that comparison. The list excludes Python bytecode, Rust build inputs and system-installed components. Rebuilding with another toolchain or system image may change the file list and hashes.

[Python license](https://docs.python.org/3.13/license.html) · [PyInstaller license](https://pyinstaller.org/en/stable/license.html) · [KLayout 0.30.8 metadata](https://pypi.org/project/klayout/0.30.8/) · [Packaged license text](klayout-0.30.8-LICENSE.txt)

## 中文说明

GitHub 目录提供源码、桌面程序、构建说明和清单。此处记录了一次单独的 Windows x64 本机构建。内嵌 Python 引擎中有 89 个 DLL 或 PYD 文件，其中 `klayout/` 下的 31 个文件与安装的 KLayout 0.30.8 逐字节一致。[逐文件清单](windows-runtime.csv)可用于对照自己的构建。分发自行编译的程序前，请按实际包含的文件另行核对第三方条款、许可文本、声明和对应源码。
