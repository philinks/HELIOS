# Third-party notices · HELIOS 0.3.2

The [MIT license](LICENSE) covers original project material. Third-party packages keep their own terms. The Windows installer, repository and offline preview include this notice. The complete `HELIOS-0.3.2-source.zip` archive contains the Windows x64 desktop executable, source code, synthetic examples, documentation, media and dependency records. Paths marked as source references below are relative to the extracted project root.

## Run from source

The Windows runtime lock in the source archive (`requirements.lock`) records the wheel hashes for CPython 3.12, 3.13 and 3.14 on Windows x64. `install.cmd` creates a local environment and installs KLayout there. Python, pip and the wheel are obtained separately.

- [KLayout 0.30.8 on PyPI](https://pypi.org/project/klayout/0.30.8/) declares `GPL-3.0-or-later`. The [license text from that distribution](docs/licenses/klayout-0.30.8-LICENSE.txt) is included for reference. The [KLayout project licensing page](https://www.klayout.de/license.html) discusses the application and scripts using its API. Use the terms that accompany your specific distribution.
- The optional Python packaging backend is [Hatchling 1.29.0](https://pypi.org/project/hatchling/1.29.0/), pinned in the source file `pyproject.toml`.
- [Python license and notices](https://docs.python.org/3.13/license.html) cover the interpreter and its included components. The browser interface uses plain HTML, CSS and JavaScript with system fonts.

## Windows desktop builds

Build instructions in the source archive · `docs/build-and-troubleshooting.md`

[Native runtime inventory](docs/licenses/windows-runtime.md) · [Native file hashes](docs/licenses/windows-runtime.csv)

The optional local builder uses [PyInstaller](https://pyinstaller.org/en/stable/license.html) to package the Python engine and the native KLayout libraries. The Rust host uses the installed Microsoft WebView2 Runtime.

In the source archive, the desktop manifest `desktop/Cargo.toml` pins `tauri 2.13.1` and `tauri-build 2.8.1`. The lockfile `desktop/Cargo.lock` covers 363 registry packages. The inspected Windows x64 build compiled 214 of them, including build dependencies. See the [complete inventory](docs/licenses/cargo-dependencies.md) and [machine-readable CSV](docs/licenses/cargo-dependencies.csv) for package versions, license expressions, checksums and metadata sources.

The build includes five packages declaring `MPL-2.0` and 18 declaring `Unicode-3.0`. Additional packages have combined license expressions. Blank notice columns do not imply that a package has no obligations. For example, the inspected `selectors 0.41.0` package declares `MPL-2.0` with no top-level license file recorded in the inventory.

## Examples and documentation

The example generators, illustrative GDS files, workbench recordings and HELIOS artwork are project materials. The MPW guide in `examples/mpw/README.md` cites public dimensional references. No foundry PDK, model library, third-party font or browser binary is included. The media tools documented in `scripts/media/README.md` use a local Chromium browser, Node.js and FFmpeg installed separately.

## Windows release materials

[Python](docs/licenses/python-LICENSE.txt) · [PyInstaller](docs/licenses/pyinstaller-COPYING.txt) · [KLayout](docs/licenses/klayout-0.30.8-LICENSE.txt) · [Rust notices](docs/licenses/rust-notices.txt) · [MPL 2.0](docs/licenses/mpl.txt) · [OpenSSL](docs/licenses/openssl.txt)

HELIOS.exe includes a Python engine with KLayout 0.30.8. The KLayout source archive and 214 compiled external Cargo source archives are supplied in the companion third-party-sources.zip. KLayout source is also available at https://pypi.org/project/klayout/0.30.8/#files. Microsoft runtime files are identified in the Windows inventory. WebView2 is supplied by the system.

## 中文说明

安装版、源码包和离线说明页共用本声明。文中的构建文档、锁文件和示例开发资料位于完整的 `HELIOS-0.3.2-source.zip` 中。项目原创材料采用 MIT 许可。第三方组件保留各自许可，详见上方文本。发布附件 third-party-sources.zip 收录 KLayout 0.30.8 源码和本次构建使用的 214 个第三方 Rust 依赖源码归档。程序内嵌声明为构建当时的记录，随包清单补充了此次分发信息。再分发前须核对相关许可、对应源码和运行库条款。
