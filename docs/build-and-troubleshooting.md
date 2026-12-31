# Windows setup, desktop build and troubleshooting

[简体中文](build-and-troubleshooting.zh-CN.md) · [Home](../README.en.md) · [API and CLI](api-and-cli.md)

## Run from source

On Windows x64, install 64-bit CPython 3.12, 3.13 or 3.14. Run these commands in PowerShell at the project root. The installer sets up `klayout==0.30.8` in the project virtual environment.

```powershell
.\install.cmd
.\start.cmd --demo
```

`.\start.cmd` opens the default main workspace (`workspace/`). It starts empty on first use and reopens the saved draft on subsequent runs. Keep the terminal open and use the local URL printed by the current session. To select a workspace, use `.\start.cmd --workspace ".\workspace\trial"`.

### Check your installation

Run `.\check.cmd` after installation. It validates the example libraries, checks geometry and previews for 32 GDS files and sends a 14-die temporary export through the built-in verifier and the independent auditor. A final line starting with `PASS` indicates success. The temporary export is cleaned up on exit. For additional tests see [Contributing](../CONTRIBUTING.md).

To open an arranged wafer directly, run `.\showcase.cmd 100 --flat 32.5`. Each run creates a new project under `showcase workspaces`. Use a separate directory for your own layouts and retain your original GDS files and plans.

## Build the local desktop application

Use a Windows x64 Rust MSVC toolchain, Visual Studio C++ Build Tools, the Windows SDK and the Microsoft Edge WebView2 Runtime. The example uses CPython 3.13. Choose a build root outside the repository. These commands install PyInstaller in the project virtual environment and put the program and demo workspace in a new temporary directory. Choose a persistent output directory and a separate workspace for long-term use.

```powershell
.\install.cmd
.\.venv\Scripts\python.exe -I -B -m pip install "pyinstaller==6.22.3"
$stage = Join-Path $env:TEMP ("helios-build-" + [guid]::NewGuid().ToString("N"))
.\scripts\build-desktop.ps1 -BuildRoot $stage -OutputDir "$stage\bin" -Python ".\.venv\Scripts\python.exe" -Cargo "cargo"
& "$stage\bin\HELIOS.exe" --workspace "$stage\session" --demo
```

The helper runs `desktop/build_windows.py`, stages selected source, web and example files, packages the Python engine, then builds the host with Cargo `--locked --release --jobs 1 --features bundled`. Dependencies must be cached or downloadable. The resulting application embeds the engine and uses the system WebView2 Runtime. The reviewed `HELIOS.exe` is version-controlled at the repository root. Keep `Local/`, workspaces and other local build outputs out of Git.

## Verify and recover

This example creates and verifies a new demo export. For existing work, keep the four files together with access to the original GDS inputs. See [recovery commands](api-and-cli.md).

```powershell
$exportDir = Join-Path $env:TEMP ("helios-" + [guid]::NewGuid().ToString("N"))
.\.venv\Scripts\python.exe -I -B -m wafer_studio demo --strategy wide_center --mode once --out $exportDir
.\.venv\Scripts\python.exe -I -B -m wafer_studio verify (Join-Path $exportDir "manifest.json")
```

The independent check needs the original GDS files. The example puts them in the `inputs` subdirectory. For other exports, use the corresponding input folder. The `--require-all` flag requires full source coverage. For an intentional partial export, omit it and check the omitted sources.

```powershell
$inputsDir = Join-Path $exportDir "inputs"
.\.venv\Scripts\python.exe -I -B scripts/audit/check_export.py (Join-Path $exportDir "manifest.json") --inputs $inputsDir --require-all
```

## Dependencies and licenses

The [lockfile](../desktop/Cargo.lock) has 364 records including the local desktop package. The reference Windows build compiled 214 third-party packages. See the [Cargo inventory](licenses/cargo-dependencies.md), [Windows runtime inventory](licenses/windows-runtime.md), [MIT license](../LICENSE) and [third-party notices](../THIRD_PARTY_NOTICES.md). Review the actual components and source availability before any separate binary distribution.

## Troubleshooting

| Symptom | Likely Cause | Resolution |
| --- | --- | --- |
| `ModuleNotFoundError: No module named 'klayout'` | Wrong Python interpreter or `.venv` missing | Run `.\install.cmd` and invoke `.\.venv\Scripts\python.exe -I -B ...` |
| `File does not have a GDSII header` / `GDS must have exactly one top cell` | Corrupt, empty, non-GDSII, or multi-top-cell input | Wrap/merge into one non-empty top cell in KLayout and rescan |
| `Links are not allowed` / `Path escapes the workspace directory` | Symlink, junction, or `..` traversal in input path | Copy regular `.gds` files inside the workspace `inputs/` tree |
| `409 Conflict` (`STALE_PLAN`, `STALE_PREVIEW`, `SOURCE_CHANGED`) | Concurrent draft edit, change after preview, or input GDS altered on disk | Refresh/rescan, re-run **Check** and **Preview**, then **Export** |
| `422 Unprocessable Entity` (`ROTATION_FORBIDDEN`, `STREET_CLEARANCE`, `KEEPOUT`, `ACCESS_BLOCKED`) | Placement conflicts with active platform rules or keepouts | Check flagged die IDs, adjust rotation/position/keepouts or preset |
| `FILL_INVALID` (empty fill shapes) | Clearance, protected zones, and sliver filter eliminated all candidate polygons | Reduce `clearance_um`, `width_um`, or `pitch_um`, or review keepouts |
| `LAYER_CONFLICT` | Requested `fill.layer` collides with a source or auxiliary layer | Set `fill.layer` to `null` (auto-select) or pick an unused `[L, D]` pair |
| `GRID_UNREPRESENTABLE` | Wafer or mixed-DBU common grid overflows signed 32-bit GDS coords | Use inputs with a coarser common DBU or a smaller wafer diameter |
| Desktop fails to start | WebView2 is missing or the extraction directory is unwritable | Check the runtime and local workspace permissions. Try `.\start.cmd --workspace ".\workspace\trial" --no-browser` to test the source environment separately. |

## Privacy & Scope Boundaries

- Runtime listens strictly on `127.0.0.1` with zero telemetry, cloud storage,
  or external fonts/CDNs.
- Keep confidential GDS files, proprietary PDK rules, local usernames, and
  session tokens (`X-Wafer-Token`) out of public issues, logs, and media.
