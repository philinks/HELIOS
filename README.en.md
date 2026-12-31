# <picture><source media="(prefers-color-scheme: dark)" srcset="web/brand/helios-wordmark.svg" /><img src="web/brand/helios-wordmark-dark.svg" height="34" alt="HELIOS" /></picture>

### HELIOS — Wafer Die Arrangement Studio (GDSII Wafer Layout & MPW Workbench)

**[简体中文](README.md) · English** · **v0.3.2 Public Preview** · **MIT License**

> **Arrange GDS dies on a full wafer or an MPW field in a visual WYSIWYG workbench.** Start with automatic placement, drag dies into position, resize columns and fields, then check conflicts and read back the exported wafer GDS.

Built with **AI-assisted design**, HELIOS includes a code map and developer Skills to help teams customize placement rules and diagnostics quickly with AI. Once installed, it runs **100% standalone and offline on your machine**. Daily use requires no LLM, login, cloud service or model tokens.

[![HELIOS full GUI workflow demo: wafer placement, rotate & compact, box-select merge, MPW field resize and export readback](docs/media/hero-demo.gif)](docs/media/demo.mp4)

[Watch the 51-second full-speed demo](docs/media/demo.mp4) · [Watch the 113.5-second walkthrough](docs/media/walkthrough.mp4) · [Offline quick start](docs/guide/index.html#en) · [AI customization & extensions](docs/extensions/README.md) · [AI Agent guide](docs/agents/README.md)

---

## Quick Start on Windows x64

### Installer or Portable Desktop App

The desktop app includes Python and requires Microsoft Edge WebView2 Runtime. Both `setup.exe` and `HELIOS.exe` are unsigned. Check the download source and SHA-256 before launching.

- **Windows installer** — Download `HELIOS-0.3.2-Windows-x64.zip` from the [v0.3.2 Release](https://github.com/philinks/HELIOS/releases/tag/v0.3.2). Check the ZIP against the attached `RELEASE-SHA256.txt`, extract it and run `setup.exe`. Open **HELIOS** or **HELIOS Offline Guide** from the Start menu.
- **Release source package** — Check `HELIOS-0.3.2-source.zip` against `RELEASE-SHA256.txt`. Extract it to a writable folder and check the contents against `FILES.sha256`, a separate asset on that Release. Double-click `HELIOS.exe` in the extracted root.
- **Repository download** — GitHub’s auto-generated source archives and current `main` do not include `FILES.sha256`. The README, docs and media on `main` may change after release. Run the following in the extracted root and compare the executable digest before launching.

```powershell
Get-FileHash -Algorithm SHA256 .\HELIOS.exe
```

The v0.3.2 SHA-256 for the root `HELIOS.exe` is `e4576e65a894edb5902ec2ed894d5efdddf9f1b190b5889e19e43aa85883a543`.

By default, the desktop app creates `workspace/` beside the executable. Close HELIOS and copy the entire workspace before upgrading.

### Run from Source

Use 64-bit CPython 3.12, 3.13 or 3.14. Open PowerShell at the repository root.

```powershell
.\install.cmd                   # Create .venv and install pinned dependencies
.\showcase.cmd 100 --flat 32.5  # Open a 100 mm showcase with a primary flat
```

| Command | What it opens or checks |
| --- | --- |
| `.\showcase.cmd --mpw` | A 26 × 33 mm silicon photonics field on a 200 mm wafer |
| `.\start.cmd --demo` | A separate `demo workspace/` with 14 teaching sources |
| `.\start.cmd` | The default main workspace, `workspace/`. It starts empty on first use and reopens the saved draft thereafter. |
| `.\check.cmd` | Example checks, export, built-in verification and independent audit in a temporary directory |

For the `python -m` commands below, activate the environment with `.\.venv\Scripts\Activate.ps1` or substitute `.\.venv\Scripts\python.exe` for `python`.

---

## Make Your First Layout in 3 Steps

1. **Choose a workspace** — Open `HELIOS.exe` (defaults to **SiPh · MPW**, a `26 × 33 mm` field on a 200 mm wafer). Use **Presets ▾** to try the 100 mm **Primary flat** preset, or switch to **Main workspace** and click **+ Import GDS** for your own dies.
2. **Place & refine** — Configure wafer diameter, edge exclusion, and die gap. Click **Auto Arrange** or pick catalog cards and click **+ Place Sel**. Press `B` to box-select two dies, click **Merge Horizontal**, and drag the rigid group into a column.
3. **Check, preview & export** — Click **Check**, select measurement layers under **Column Spacing**, and click **Preview** to inspect readback clearances and unplaced items before clicking **Export**. Keep `wafer.gds`, `layout.wafer.json`, `placements.csv`, and `manifest.json` together.

**Shortcuts** — `F1` / `?` Help · `Ctrl+F` / `/` Search catalog · `F` Focus selection · `0` Fit view · `B` Box select · `R` / `Shift+R` Rotate 90° counterclockwise / clockwise · `Ctrl+D` Duplicate · `Ctrl+Z` Undo · `Ctrl+S` Save (wait for the title-bar asterisk to clear before closing).

---

## Visual GUI Workbench for Wafer Layout

| Layout task | How to do it on the canvas |
| --- | --- |
| **Find every instance of a die** | Browse the folder tree, search with `Ctrl+F` and click a legend entry to highlight matching sources. Press `F` to focus, zoom with the wheel and press `0` to fit the layout. |
| **Align dies and adjust columns** | Use **Fit Min Width**, **Compact Col**, **Align X Stack** and **↺ 90°**. Moving a group into a column can widen it and shift neighboring columns. Move or split a rigid group before fitting or compacting its column. |
| **Switch between wafer and field** | Set the diameter, primary flat and edge exclusion or choose a centered exposure field. Drag its handles and watch usable area, used area, remaining area and utilization update. |
| **Locate conflicts** | The canvas highlights violations in real time. Run **Check** for boundary, overlap, gap, street, keepout and optical or probe access conflicts. Use **Preview** to inspect selected-layer clearances. |

---

## Why HELIOS?

| Capability | What you can do |
| --- | --- |
| **Visual WYSIWYG editing** | Arrange, check and export in the desktop app or browser with keyboard shortcuts, light and dark themes, and English and Simplified Chinese controls. |
| **AI-assisted customization and offline use** | Use the code map, developer Skill and tests to extend features with AI. Run daily layouts with the local engine independent of any model service. |
| **Full wafers and single fields** | Choose from 14 diameters spanning 25–450 mm or set a custom diameter, bottom flat and centered field size such as 22 × 33 mm or 26 × 33 mm. |
| **Automatic placement and manual refinement** | Both `family_center` and `wide_center` support `once` (try one per source), `fill` (prioritize source coverage, then fill available space) and `balanced` (balance repeats). Plans retain rigid groups. Colors and tags stay out of the GDS. |
| **7 editable teaching presets** | Adjust dicing streets, allowed rotations and optical or probe access corridors. The 100 mm runs placed **373–423 dies** with up to **87.99%** bbox utilization. On 300 mm `generic`, `family_center` placed **3,935 dies (92.12%)** and `wide_center` placed **3,941 dies (92.19%)**. |
| **Optional mask dummy fill** | Choose horizontal, vertical, +45° diagonal or staggered lines. After writing the GDS, the engine checks clearance between dummy fill and selected original geometry using exact integer tests on **complete edges, including hole boundaries**. Export stops if bounded retries fail. |
| **GDS readback and delivery** | Check source fingerprints, instance positions and rotations, and record same-X clearance on selected layers. The four files are published together after verification and can be checked offline. |

---

## Visual Showcase

| Widen, Fit Min Width, Compact Col & Undo | MPW Field Handle Resize, Auto-Arrange & Preview |
| :---: | :---: |
| ![Widen a column, fit its minimum width, compact and undo](docs/media/columns.gif) | ![MPW Field Handle Resize, Auto-Arrange & Preview](docs/media/mpw-field.gif) |

[![Full-wafer layout in the dark workbench](docs/media/hero-4k.png)](docs/media/hero-4k.png)

| Videos and high-resolution views | Open |
| --- | --- |
| **51s demo (1080p / 4K) & 113.5s walkthrough (1080p)** | [1080p demo](docs/media/demo.mp4) · [4K demo](docs/media/demo-4k.mp4) · [Walkthrough](docs/media/walkthrough.mp4) · [Chapters and bilingual captions](docs/media/index.html#en) |
| **Exposure fields and light theme** | [26 × 33 mm field](docs/media/stepper-4k.png) · [Custom field](docs/media/custom-field.png) · [Light workbench](docs/media/workbench-light.png) |

> GitHub may show HTML source. Extract the download and open the [offline guide](docs/guide/index.html#en) or [chapter player](docs/media/index.html#en) in a local browser.

---

## Verified v0.3.2 Benchmark & Platform Presets

HELIOS v0.3.2 used the current 14 synthetic GDS dies in `examples/gds/` with the bundled catalog, `fill` placement mode, a full circular wafer (`flat_length_mm = 0`), 3 mm edge exclusion and a 100 µm minimum gap. Each run started from a blank plan with the listed preset, no exposure field and dummy fill disabled.

All 16 layouts passed placement, GDS assembly and `inspect_gds()` readback. Each included all 14 sources with zero boundary, overlap, gap or platform violations. Utilization divides total die bounding-box area by usable disk area. Gap is the shortest distance between boxes. The farthest corner is measured from the wafer center to a die box corner.

| Wafer / preset | Strategy | Dies | Bbox utilization | Min measured gap (µm) | Farthest corner (µm) |
| --- | --- | ---: | ---: | ---: | ---: |
| `100 mm` · `generic` | `family_center` | 388 | 86.81% | 100.002 | 46,947.035 |
| `100 mm` · `generic` | `wide_center` | 393 | 87.99% | 100.002 | 46,946.984 |
| `100 mm` · `sin` | `family_center` | 379 | 85.15% | 100.002 | 46,947.000 |
| `100 mm` · `sin` | `wide_center` | 385 | 86.58% | 100.002 | 46,946.950 |
| `100 mm` · `sio2` | `family_center` | 375 | 84.99% | 100.002 | 46,945.706 |
| `100 mm` · `sio2` | `wide_center` | 373 | 84.84% | 100.002 | 46,945.633 |
| `100 mm` · `soi` | `family_center` | 419 | 85.93% | 100.002 | 46,946.713 |
| `100 mm` · `soi` | `wide_center` | 423 | 86.08% | 100.002 | 46,944.195 |
| `100 mm` · `inp` | `family_center` | 393 | 83.25% | 100.002 | 46,945.046 |
| `100 mm` · `inp` | `wide_center` | 401 | 83.54% | 100.002 | 46,944.963 |
| `100 mm` · `ln` | `family_center` | 407 | 83.39% | 150.002 | 46,924.611 |
| `100 mm` · `ln` | `wide_center` | 412 | 83.73% | 150.002 | 46,924.783 |
| `100 mm` · `hybrid` | `family_center` | 387 | 79.57% | 180.002 | 46,904.483 |
| `100 mm` · `hybrid` | `wide_center` | 396 | 80.91% | 180.002 | 46,901.869 |
| `300 mm` · `generic` | `family_center` | 3,935 | 92.12% | 100.002 | 146,949.031 |
| `300 mm` · `generic` | `wide_center` | 3,941 | 92.19% | 100.002 | 146,949.014 |

See [Platforms, fill and area](docs/platforms-and-fill.md) for preset values, utilization to four decimal places, area formulas and dummy-fill clearance rules.

---

## AI-Assisted Customization & Standalone Offline Use

### Customize Placement Rules and Diagnostics

Give your AI coding tool a specific requirement and a public example. Use the [architecture and code map](docs/architecture.md) to find the relevant module. Edit platform presets directly to change streets or permitted rotations. To display the distribution of dies across columns, start with `column_balance` and follow the [diagnostics guide](docs/extensions/README.md) to register and test a panel. New placement strategies require engine changes and separate validation.

**Register only trusted code.** Statically registered Python diagnostics receive a read-only snapshot but run with the local Python process’s privileges, without an OS sandbox.

### Daily Use and Privacy

HELIOS listens only on `127.0.0.1`. Local clients use `X-Wafer-Token`. Import, placement, checks, fill, export and readback all work offline. HELIOS itself does not initiate GDS uploads to external services. If you choose an external AI tool, manage its file permissions and privacy settings separately. Keep private layouts, workspace data and tokens out of shared prompts.

### Optional External AI Agent Workflow

Start the service using the [local job guide](docs/agents/README.md). An external agent can submit UTF-8 JSON jobs (`api_version: 1`) through `python -m wafer_studio.agent --url "<url>" --request "<job.json>"`. The local engine computes the layout.

```mermaid
flowchart TB
    A["External agent"] -->|JSON| B["Job CLI"]
    B -->|127.0.0.1| C["Arrange → Check → Preview"]
    C -->|Issues and stats| A
    C -->|Same plan and digests| D["Export and download four files"]
    D --> E["python -m wafer_studio verify bundle/manifest.json"]
```

| Job | Plan and digest requirements |
| --- | --- |
| `describe` | Requires neither a plan nor a digest. Returns the catalog, profiles and draft. |
| `arrange` | Requires `mode`. Supply `plan` and `base_sha256` together or omit both to start from the saved draft. |
| `check`, `preview` | Require both `plan` and `base_sha256`. |
| `export` | Requires `plan` and `base_sha256` plus the `preview_sha256` produced by the same service for that exact plan. |

**Exit code `0` can still include non-blocking `UNPLACED` warnings.** Inspect `result.issues` and check per-source counts by relative path and SHA-256. Exit codes `2`, `3`, `4` and `5` indicate invalid arguments, blocking validation issues, draft/preview/source conflicts and service/transport/readback errors respectively. Reload, check and preview again after a revision conflict.

### Agent Entry Points and Skills

| File | Purpose |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | Scope, single-writer guidance and local data handling |
| [Layout Skill](skills/wafer-studio/SKILL.md) | Confirm sources, arrange, preview, export and verify |
| [Developer Skill](skills/wafer-studio-dev/SKILL.md) | Register, test and roll back diagnostic modules |
| [Agent guide](docs/agents/README.md) | PowerShell commands, job fields and troubleshooting |
| [Team guide](docs/team.md) | Roles, reviews and handoff templates |

<details>
<summary>Single-agent prompt for the public examples</summary>

After running `.\install.cmd` in the repository root, give your coding assistant this prompt.

> Read `skills/wafer-studio/SKILL.md` and `docs/agents/README.md`. Start a local service in a new workspace with `--demo`. Run `describe` and confirm 14 sources. Preserve the saved draft. Arrange a full 100 mm circle with 3 mm edge exclusion, 100 µm gap, `soi` profile, `wide_center` strategy and `balanced` mode. Report per-source counts by relative path and SHA-256, unplaced items and usable, used and remaining area. Inspect `result.issues` and resolve blockers. Check and preview, then export with the returned `plan`, `base_sha256` and `preview_sha256`. Download all four files from that batch to `bundle/` and run `python -m wafer_studio verify bundle/manifest.json`. Report the step, field and error code on failure. Keep private files and credentials local.

</details>

<details>
<summary>Multi-agent blueprint for comparing two strategies</summary>

1. The coordinator fixes the source paths, SHA-256 digests, wafer parameters, constraints and acceptance criteria.
2. Two operators run `family_center` in `ws-family/` and `wide_center` in `ws-wide/`. Keep one writer per workspace.
3. A read-only reviewer compares violations, placed and unplaced counts by source, areas, utilization and optional fill coverage.
4. The release writer checks and previews the selected plan in `ws-release/` and exports with the new digest.
5. The reviewer runs `python -m wafer_studio verify bundle/manifest.json` on that delivery and combines independent geometry checks with human review before approval.

</details>

---

## Export Contract & Engineering Tools

### Delivery and Offline Verification

Keep the four files from a single export in one directory. Run `python -m wafer_studio verify <manifest.json>` with the actual manifest path, for example `python -m wafer_studio verify ".\bundle\manifest.json"`. Built-in verification works without the original workspace. The [independent auditor](scripts/audit/check_export.py) also needs the matching inputs.

| File | Contents |
| --- | --- |
| `wafer.gds` | Assembled wafer with source hierarchy and layers, instance rotations and translations, physical and usable outlines, and optional title `TEXT`. |
| `layout.wafer.json` | A `schema_version: 1` plan snapshot referencing sources by relative path and hash. |
| `placements.csv` | Grid-aligned centers, rotation steps, source paths and hashes, and column IDs. |
| `manifest.json` | Parameters, source digests, instance transform parameters, `stats`, `coverage`, file hashes and `readback.column_spacing`. |

`column_spacing` reports the vertical center pitch between adjacent dies **within the same column**, the bounding-box gap and the selected-layer vertical clearance at shared X positions. If `same_x_clearance_um` is `null`, check `reason`. No layers selected, empty geometry or no shared X interval can leave the measurement undefined. A missing value does not mean zero clearance.

### Continue Editing or Restore on Another Machine

Back up **`layout.wafer.json` and the matching original `inputs/` directory**, or close the app and back up the entire workspace. The snapshot does not embed the source GDS. Place `inputs/` under the new workspace `<target_dir>` with paths and contents intact. Replace the quoted placeholders and run the following command.

```powershell
python -m wafer_studio restore "<path>/layout.wafer.json" --workspace "<target_dir>"
```

Confirm the source identities, check and preview again. The snapshot reflects the layout at export time.

### Engineering Tools

- [Horizontal port extension](docs/port-extension.md) extends explicitly declared ports to a target column width and reads back a separate GDS output.
- [Diagnostics](docs/extensions/README.md) include `snapshot_geometry` and `column_balance` panels and a CLI for managing statically registered modules.

---

## What’s New in v0.3.2

- **Copy and align** — Copies look for space clear of dies, keepouts and partial column frames. The app asks before staging outside the usable area. Repeated alignment preserves mixed-height stack positions.
- **Canvas and preview** — Pan and zoom require fewer redraws. Accepting unchanged values preserves the preview and undo history.
- **Export and installation** — If Windows briefly locks the export directory, HELIOS rechecks files, inputs, draft and preview before retrying the rename a limited number of times. The installer supports in-place upgrades from the original v0.3.1.

See the full [changelog](CHANGELOG.md).

---

## Documentation Map

- **Architecture & Reference** — [Architecture & code map](docs/architecture.md) · [Platforms, fill & area](docs/platforms-and-fill.md) · [API, CLI & recovery](docs/api-and-cli.md)
- **AI Agents & Extensions** — [Agent hub (`AGENTS.md`)](AGENTS.md) · [Operate with an external agent](docs/agents/README.md) · [Multi-agent & team workflow](docs/team.md) · [Diagnostic modules](docs/extensions/README.md) · [Port extension CLI](docs/port-extension.md)
- **Examples & Build** — [14-source example catalog](examples/README.md) · [MPW showcase](examples/mpw/README.md) · [6 extra showcase dies](examples/showcase/README.md) · [Build & troubleshooting](docs/build-and-troubleshooting.md) · [Rebuild Windows installer](installer/README.md) · [Contributing](CONTRIBUTING.md)

---

## Scope, Safety & License

HELIOS focuses strictly on **GDS die placement, geometric constraint checking, optional dummy fill, and wafer-level GDS export/readback**. The 32 included GDS examples and 7 platform presets are synthetic teaching fixtures. Optical performance, process qualification, CMP modeling, and foundry DRC sign-off require dedicated foundry PDKs and independent sign-off tools. Always keep confidential GDS layouts, workspaces, and credentials local.

Original project materials use the [MIT License](LICENSE). The [v0.3.2 GitHub Release](https://github.com/philinks/HELIOS/releases/tag/v0.3.2) provides the corresponding third-party source archive `third-party-sources.zip` alongside `HELIOS.exe` and `setup.exe`. It contains KLayout 0.30.8 (GPL-3.0-or-later) and source archives for the 214 external Cargo crates compiled into the distribution. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for component licenses.
