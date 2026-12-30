# <picture><source media="(prefers-color-scheme: dark)" srcset="web/brand/helios-wordmark.svg" /><img src="web/brand/helios-wordmark-dark.svg" height="34" alt="HELIOS" /></picture>

**English · [简体中文](README.zh-CN.md)** · **v0.3.2 public preview**

Arrange existing GDS dies on a full wafer or in a single exposure field. Group dies, drag them into columns, and verify the exported GDS by reading back the placement and clearances.

[![HELIOS in use: merge two dies, move the group into a column, and read back the GDS](docs/media/demo.gif)](docs/media/demo.mp4)

[Watch the 51-second demo](docs/media/demo.mp4) · [Watch the 113.5-second walkthrough](docs/media/walkthrough.mp4) · [Open the offline quick start](docs/guide/index.html#en)

**What’s new** · Copies avoid existing dies and narrow columns. Repeating the alignment of mixed-height dies keeps the stack in place. Large layouts reuse color and cursor calculations during zoom. [Changelog](CHANGELOG.md)

## Get started on Windows x64

- **Install.** In the repository’s Releases section, choose **v0.3.2** and download `HELIOS-0.3.2-Windows-x64.zip`. Verify the ZIP against `RELEASE-SHA256.txt` before extracting it and running `setup.exe`. Launch **HELIOS** from the Windows Start menu. To open the guide in your browser, choose **HELIOS Offline Guide** from the same menu or open `docs/guide/index.html` in the installation folder.
- **Run from an extracted copy.** Extract the full repository or the attached `HELIOS-0.3.2-source.zip` into a writable folder. Verify and open the root `HELIOS.exe`. The Windows app and installer are unsigned. Both desktop routes need Microsoft Edge WebView2. The app bundles Python.

To upgrade from v0.3.1, close HELIOS and back up your workspace first. Run the installer over the installed copy. For a portable copy, extract to a new folder before copying the workspace with HELIOS closed.

Both desktop routes store the workspace in a `workspace` folder next to `HELIOS.exe` by default. Close HELIOS before copying the whole workspace for backup. Keep the source GDS files with your backup. After setup, the desktop workbench works offline and needs no account.

## Make your first layout

1. **Choose a workspace.** Double-click `HELIOS.exe` to open **SiPh · MPW**, a 26 × 33 mm field on a 200 mm wafer. In **Presets ▾**, try the 100 mm **Primary flat** or choose **Main workspace** and **+ Import GDS** for your own files. Each workspace saves separately. Select the same workspace in **Presets ▾** to continue editing it.
2. **Place and adjust.** Set the wafer boundary, edge exclusion and die gap. Choose **Auto Arrange** or select catalog cards and click **+ Place Sel**. Use `B` to box-select two dies, choose **Merge Horizontal**, and drag the group into a column. Check the column and adjacent dies after releasing it.
3. **Check, preview, export.** Run **Check**, choose the layers to measure under **Column Spacing**, then click **Preview**. Review the readback and any unplaced sources before clicking **Export**. Preview again after edits or source changes. Keep `wafer.gds`, `layout.wafer.json`, `placements.csv` and `manifest.json` together.

[![Full-wafer layout in the dark workbench](docs/media/hero-4k.png)](docs/media/hero-4k.png)

[Column editing](docs/media/columns.gif) · [Changing wafer size](docs/media/wafer-sizes.gif) · [Exposure field](docs/media/stepper-4k.png) · [Custom field](docs/media/custom-field.png) · [Light theme](docs/media/workbench-light.png)

**Shortcuts** · `F1` / `?` shows help · `Ctrl+F` / `/` searches the catalog · `F` focuses the selection · `0` fits the layout · `R` / `Shift+R` rotates · `Ctrl+D` duplicates · `Ctrl+Z` undoes · `Ctrl+S` saves. Wait for the title-bar asterisk to clear before closing.

Open [the video player](docs/media/index.html#en) locally for chapters, captions and 1080p/4K demo playback. Switch to [the Chinese videos](docs/media/index.html#zh-CN) there. The guide and videos work directly from the extracted folder.

## Run from source · repository only

Use Windows x64 and 64-bit CPython 3.12, 3.13 or 3.14. Open PowerShell in the repository root. The installation step downloads the pinned KLayout dependency to `.venv`. Each showcase run opens a new example workspace.

```powershell
.\install.cmd
.\showcase.cmd 100 --flat 32.5
```

This opens a 100 mm wafer with a 32.5 mm primary flat and **413 placed dies**. Try `.\showcase.cmd --mpw` for the exposure field or `.\start.cmd --demo` for the 14-source catalog. Run `.\start.cmd` for an empty workspace and `.\check.cmd` for an isolated export and independent readback. Keep the terminal open during use. Press `Ctrl+C` there before starting another workspace.

- [Build and troubleshooting](docs/build-and-troubleshooting.md) · [Rebuild the installer](installer/README.md) · [Architecture](docs/architecture.md) · [API, CLI and recovery](docs/api-and-cli.md)
- [Example catalog](examples/README.md) · [Six extra showcase sources](examples/showcase/README.md) · [Platform boundaries and fill](docs/platforms-and-fill.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

The example GDS files are synthetic. Readback checks layout geometry and selected-layer clearances. Optical performance, process qualification and foundry DRC require separate validation. Keep private GDS files and workspaces local.

Project material is under the [MIT license](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled components.
