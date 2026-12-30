# Contributing to HELIOS

**[English](#ground-rules)** · **[简体中文](#参与贡献)**

## Ground Rules

1. **Wafer layout scope:** HELIOS arranges existing GDS dies on a wafer;
   device design, optical simulation, and foundry qualification are outside its
   scope.
2. **Clean-room & public only:** Never commit proprietary GDS files, foundry
   PDK rules, customer data, absolute local paths, hostnames, usernames,
   credentials, or session tokens. All example layouts must be generated
   parametrically from scratch.
3. **Bilingual parity:** User-facing UI text and primary documentation should
   stay aligned in English (`en`) and Simplified Chinese (`zh-CN`).
4. **Honest licensing & evidence:** Original contributions use MIT
   ([LICENSE](LICENSE)). Never relabel third-party packages as MIT; update
   [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and
   [docs/licenses/cargo-dependencies.md](docs/licenses/cargo-dependencies.md)
   when dependencies change. Report measured results honestly.

## Repository Layout

| Path | Responsibility |
| --- | --- |
| `wafer_studio/` | Python plan model, GDS I/O, arrangement, validation, HTTP API, CLI, optional `fill/`, `extensions/`, `agent/` |
| `web/` | Static HTML/CSS/ES-module bilingual workbench UI (offline, zero npm build) |
| `desktop/` | Rust + Tauri v2 Windows desktop wrapper (`tauri 2.13.1`, `tauri-build 2.8.1`) |
| `examples/` | 32 synthetic GDS layouts across the built-in, showcase, silicon photonics and MPW examples |
| `scripts/audit/`, `tests/` | Core, UI, fill, extension, agent, and independent readback tests |
| `docs/` | Bilingual documentation and Cargo license inventory |

## Running verification tests

Use Windows x64, a supported CPython version and a new checkout. Start with a smoke test that checks the example library and reads back a temporary demo export. The [setup guide](docs/build-and-troubleshooting.md) covers prerequisites.

```powershell
.\install.cmd
.\check.cmd
```

Run the suites relevant to your change. The optional upgrade tests require old workspaces and report a skip when those fixtures are absent. The frontend tests use Node.js with built-in WebSocket support. Browser tests also need Chrome or Edge. Use fresh, separate output directories for the device geometry and theme browser tests. Each run keeps its workspace and test preferences in its output directory.

```powershell
# Core engine, HTTP API, and fill handoff
.\.venv\Scripts\python.exe -I -B -m unittest discover -s tests/core -v
.\.venv\Scripts\python.exe -I -B -m unittest discover -s tests/extend -v
.\.venv\Scripts\python.exe -I -B -m unittest discover -s tests/acceptance -v

# Fill, extension, and agent test suites
.\.venv\Scripts\python.exe -I -B -m unittest discover -s tests/fill -v
.\.venv\Scripts\python.exe -I -B -m unittest discover -s tests/extensions -v
.\.venv\Scripts\python.exe -I -B -m unittest discover -s tests/agent -v

# Frontend tests, including real pointer events and delayed save responses
$env:PATH = "$PWD\.venv\Scripts;" + $env:PATH
$env:PYTHON_BIN = (Resolve-Path ".\.venv\Scripts\python.exe").Path
$env:HELIOS_PYTHON = $env:PYTHON_BIN
$run = Join-Path $env:TEMP ("helios-tests-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $run | Out-Null
node --test tests/ui/geometry.test.mjs tests/ui/editor_integrity.test.mjs tests/ui/bilingual_controls.test.mjs tests/ui/placement_integrity.test.mjs tests/ui/media_walkthrough.test.mjs scripts/media/helios_film.test.mjs
node tests/ui/motion_render_e2e.mjs
node tests/ui/overlay_geometry_e2e.mjs
node tests/ui/placement_integrity_e2e.mjs --out $run
node tests/ui/editor_integrity_e2e.mjs $run
node tests/ui/placement_grid_e2e.mjs $run
node tests/ui/save_gesture_e2e.mjs --out $run
node tests/ui/free_die_growth_e2e.mjs --out $run
node tests/ui/wafer_title_e2e.mjs (Join-Path $run "title")
node tests/ui/device_geometry_e2e.mjs (Join-Path $run "device-geometry")
node tests/ui/theme_e2e.mjs (Join-Path $run "theme")

# Independent example catalog audit and reproducible double rebuild
.\.venv\Scripts\python.exe -I -B scripts/audit/check_examples.py
.\.venv\Scripts\python.exe -I -B tests/acceptance/check_examples.py --scratch (Join-Path $run "rebuilt")
```

## Making Changes

1. Preserve backward compatibility for `schema_version: 1` plan JSON files.
2. Verify geometry and export changes with independent GDS readback rather than
   relying solely on planner self-checks.
3. For optional external multi-agent collaboration workflows, role boundaries,
   and clean-room testing templates, see [docs/team.md](docs/team.md)
   ([中文](docs/team.zh-CN.md)), [docs/agents/README.md](docs/agents/README.md),
   and [docs/extensions/README.md](docs/extensions/README.md).
4. The reviewed root `HELIOS.exe` is the sole executable tracked in Git. Keep other executables, `.venv/`, `target/`, `Local/`, workspaces and local caches out of Git.

---

## 参与贡献

使用独立副本测试。先运行 `.\install.cmd` 和 `.\check.cmd`，再按[上方命令](#running-verification-tests)选择相关套件。浏览器交互测试需要支持 WebSocket 的 Node.js 和 Chrome 或 Edge。可选的旧版兼容测试在缺少历史工作区时会显示跳过。器件几何和主题浏览器测试使用不同的新输出目录，各自保留独立的工作区和测试偏好。请在提交说明中标明实际测试范围。

1. **聚焦排版定位**：HELIOS 负责已有器件 GDS 的晶圆排版与放置，不涉及
   器件设计、光学仿真与流片工艺认证。
2. **清洁室与隐私底线**：严禁提交私有 GDS、代工 PDK 规则、客户数据、本机绝对
   路径、主机名、用户名、密钥或会话令牌。示例版图须由代码从零生成。
3. **双语一致**：面向用户的界面文案与主文档保持英文与简体中文同步。
4. **如实标注许可与实测数据**：原创代码采用 [MIT 许可证](LICENSE)；变更依赖时
   同步更新 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与
   [docs/licenses/cargo-dependencies.md](docs/licenses/cargo-dependencies.md)。
5. **外部多 Agent 协作与模块开发**：协作流程与模板见
   [docs/team.zh-CN.md](docs/team.zh-CN.md)（[English](docs/team.md)），
   排版调用见 [docs/agents/README.zh-CN.md](docs/agents/README.zh-CN.md)，
   诊断模块维护见 [docs/extensions/README.zh-CN.md](docs/extensions/README.zh-CN.md)。
6. **提交边界**：Git 仅跟踪经审核的仓库根目录 `HELIOS.exe`。其他 EXE、`.venv/`、`target/`、`Local/`、工作区和本地缓存留在本机。
