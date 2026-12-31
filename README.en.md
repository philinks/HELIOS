# <picture><source media="(prefers-color-scheme: dark)" srcset="web/brand/helios-wordmark.svg" /><img src="web/brand/helios-wordmark-dark.svg" height="34" alt="HELIOS" /></picture>

### HELIOS — Wafer Die Arrangement Studio (GDSII Wafer Layout & MPW Workbench)

**[简体中文](README.md) · English** · **v0.3.2 Public Preview** · **MIT License**

> **Local-first GDSII wafer layout, die placement & MPW exposure-field arrangement workbench** — combining multi-mode auto-placement, rigid-group editing, optional dummy fill, complete-edge geometric readback, and deterministic AI Agent collaboration.

HELIOS places existing GDS dies onto a full wafer (round or with primary flat) or a single exposure field. Combine automated multi-mode placement with interactive rigid-group and column editing, optional mask dummy fill, and atomic four-file export backed by independent write-then-readback verification — completely offline, with zero cloud dependency.

[![HELIOS in use: merge two dies, move the group into a column, and read back the GDS](docs/media/demo.gif)](docs/media/demo.mp4)

| Column Editing & Rigid-Group Snapping | Wafer Size Switching & Live Re-Layout |
| :---: | :---: |
| ![HELIOS column gestures demo](docs/media/columns.gif) | ![HELIOS wafer size switching demo](docs/media/wafer-sizes.gif) |

[Watch the 51-second demo](docs/media/demo.mp4) · [Watch the 113.5-second walkthrough](docs/media/walkthrough.mp4) · [Offline quick start](docs/guide/index.html#en) · [AI Agent guide](docs/agents/README.md) · [Multi-Agent workflow](docs/team.md)

---

## Why HELIOS?

| Pillar | What HELIOS Delivers |
| --- | --- |
| **Full Wafer & Single-Field Unified** | 14 diameter presets (`25 mm` – `450 mm`) plus custom diameters, bottom primary flat (`flat_length_mm`), radial edge exclusion, and centered/custom single exposure fields (e.g. `22 × 33 mm` or `26 × 33 mm` MPW). |
| **Auto-Arrange + Rigid-Group Editing** | Two strategies (`family_center`, `wide_center`) and three modes (`once`, `fill`, `balanced` mix). Box-select dies into persistent **rigid groups** (horizontal merge, group move/rotate/duplicate/column snapping), edit column boxes, and organize dies with 20 collision-free colors and metadata tags that never pollute exported GDS. |
| **7 Editable Photonics Platform Presets** | Built-in editable teaching presets (`generic`, `sin`, `sio2`, `soi`, `inp`, `ln`, `hybrid`) enforcing dicing streets, allowed rotations, optical/probe access corridors, closed keepouts, and fill protection boxes. Verified at scale: **385–429 dies** on 100 mm wafers (up to **88.3%** bbox utilization) and **4,085 dies** on 300 mm wafers (**92.3%** utilization) with zero violations. |
| **Dummy Fill + Complete-Edge Clearance** | Optional mask dummy line fill (`horizontal`, `vertical`, `+45° diagonal`, `staggered`) with tiled generation, sliver filtering, and coverage reporting. Every candidate is verified on disk against **complete uncut edges (including holes)** using exact integer geometry — with bounded retry allowances and strict rejection on failure. |
| **Readback & Atomic 4-File Delivery** | Exports `wafer.gds` (original hierarchy/layers preserved, no implicit mirroring, conflict-free auxiliary outlines, optional title `TEXT`), portable `layout.wafer.json`, `placements.csv`, and `manifest.json` (with source SHA-256 digests and selected-layer same-X `column_spacing` readback). Includes built-in `verify`, independent audit (`scripts/audit/check_export.py`), and cross-machine `restore`. |
| **Local-First & Security-Hardened** | Native desktop wrapper + bundled local geometry engine + zero-CDN static web UI. Strictly bound to `127.0.0.1` loopback with same-origin checks, in-memory `X-Wafer-Token`, workspace process locks, and SHA-256 source-file binding. Private GDS files never leave your machine. |
| **AI Agent & Multi-Agent Ready** | Ships with [`AGENTS.md`](AGENTS.md), standardized [`SKILL.md`](skills/wafer-studio/SKILL.md) workflows, a deterministic JSON job CLI (`wafer_studio.agent`), structured exit/error codes, and a multi-agent parallel strategy comparison framework — no vendor lock-in and no LLM coordinate guessing. |

---

## Working with AI Agents

HELIOS works completely standalone without AI, and is also architected from the ground up to collaborate safely with external AI coding agents (such as **Codex**, **Claude Code**, **Cursor**, **Antigravity**, or any CLI/Skill-capable agent).

### Core Design: AI Orchestrates, Deterministic Engine Computes & Verifies

- **Zero model lock-in, zero cloud upload:** HELIOS embeds no LLM and no remote MCP service. Your private GDS files, workspaces, and session tokens stay strictly on `127.0.0.1`.
- **No LLM coordinate guessing:** The agent never fabricates coordinates or edits raw GDS bytes. It dispatches structured UTF-8 JSON jobs (`api_version: 1`) through `python -m wafer_studio.agent`, while the local deterministic geometry engine handles placement, constraint checks, fill generation, export, and readback.
- **Closed-loop error recovery & anti-drift gates:** Every step enforces `base_sha256` and `preview_sha256` revision hashes and returns deterministic exit codes (`0` OK, `2` bad args, `3` geometry violation, `4` stale plan/source changed, `5` transport/readback error) with stable machine-readable codes (`KEEPOUT`, `ROTATION_FORBIDDEN`, `STREET_CLEARANCE`, `ACCESS_BLOCKED`, `FILL_CLEARANCE`, `STALE_PREVIEW`, `SOURCE_CHANGED`).

```mermaid
flowchart LR
    Agent["External AI Agent (AGENTS.md + SKILL.md)"]
    CLI["wafer_studio.agent (127.0.0.1 JSON CLI)"]
    Engine["HELIOS Local Engine (describe / arrange / check / preview / export)"]
    Bundle["Atomic 4-File Bundle (GDS + JSON + CSV + Manifest)"]
    Verify["wafer_studio verify + Independent Readback"]

    Agent -->|"UTF-8 JSON job"| CLI
    CLI -->|"X-Wafer-Token (loopback)"| Engine
    Engine -->|"stats, issues, error codes, preview_sha256"| Agent
    Engine -->|"verified digest match"| Bundle
    Bundle --> Verify
    Verify -->|"PASS / structured report"| Agent
```

### Built-In Agent Entry Points & Skills

| Entry | Purpose |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | Top-level repository guide for AI agents (scope, links, single-writer & privacy rules). |
| [`skills/wafer-studio/SKILL.md`](skills/wafer-studio/SKILL.md) | End-to-end operational Skill: start loopback service → `describe` → `arrange` → `check` → `preview` → `export` → `verify`. |
| [`skills/wafer-studio-dev/SKILL.md`](skills/wafer-studio-dev/SKILL.md) | Developer Skill: safely author, statically register, test, and roll back read-only diagnostic extension modules. |
| [`docs/agents/README.md`](docs/agents/README.md) | Complete PowerShell commands, JSON job schema, exit-code troubleshooting tree, and ready-to-paste prompts. |
| [`docs/team.md`](docs/team.md) | Multi-agent & team orchestration blueprint with role prompts, task briefs, and handoff templates. |

### Quick Start: Single-Agent Automation

1. Open this repository in your preferred AI coding agent (or run `codex` in the repo root) and ensure `.\install.cmd` has initialized `.venv`.
2. Paste this ready-to-use prompt (starts with the bundled synthetic examples; keep private GDS local):

> Read `skills/wafer-studio/SKILL.md` and `docs/agents/README.md`. Work in an isolated local workspace using the local job CLI (`wafer_studio.agent`). Run `describe` to confirm source identities, then arrange the existing GDS on a 100 mm wafer with 3 mm edge exclusion, 100 µm gap, the `soi` teaching preset, `wide_center` strategy, and `balanced` mix mode while preserving the saved draft. Report per-source counts tied to relative path and SHA-256, any unplaced items, and safe/used/remaining area. Check, preview, and export with the exact returned plan and `preview_sha256`, download all four artifacts, and run `verify`. Report the failing step, field, and error code if blocked.

### Multi-Agent Parallel Exploration Workflow

For larger layout trade-offs, HELIOS defines a clean **isolated-workspace multi-agent pattern** ([`docs/team.md`](docs/team.md)):

1. **Coordinator** freezes input GDS relative paths, SHA-256 hashes, wafer/platform constraints, and acceptance criteria.
2. **Strategy Agent A & Strategy Agent B** run in parallel on **separate isolated workspaces** (`ws-family/` running `family_center` vs. `ws-wide/` running `wide_center`) — zero write contention.
3. **Reviewer Agent** compares both candidates read-only on identical metrics (blocking issues, placed/unplaced counts, used/remaining area, bbox utilization, optional fill coverage).
4. **Single Release Writer** applies the winning candidate in `ws-release/`, re-previews to bind a fresh `preview_sha256`, and exports the four-file bundle.
5. **Independent Verification & Human Sign-off** runs `wafer_studio verify` plus independent external EDA / geometry audit checks before final approval.

---

## Visual Showcase

[![Full-wafer layout in the dark workbench](docs/media/hero-4k.png)](docs/media/hero-4k.png)

| More Videos & High-Resolution Views | Preview |
| --- | --- |
| **51s Demo & 113.5s Walkthrough** (bilingual subtitles, 1080p/4K) | [51s Demo MP4](docs/media/demo.mp4) · [113.5s Walkthrough MP4](docs/media/walkthrough.mp4) · [Local Chapter Player](docs/media/index.html#en) |
| **Exposure Field, Custom Field & Light Theme** | [26×33 mm Exposure field](docs/media/stepper-4k.png) · [Custom field](docs/media/custom-field.png) · [Light workbench](docs/media/workbench-light.png) |

> **Note:** On GitHub, clicking `.html` files shows source code. Download and extract the release or repository to open the [offline interactive guide](docs/guide/index.html#en) and [chapter video player](docs/media/index.html#en) directly in your browser.

---

## Verified Benchmark & Platform Presets

Measured on the 14 synthetic millimeter-scale teaching dies across 6 folders (`SiN/`, `SiO2/`, `SOI/`, `InP/`, `Lithium-Niobate/`, `Hybrid/`) with zero unplaced, outside, overlap, gap, or platform violations:

| Wafer / Teaching Preset | `family_center` Dies / BBox Util | `wide_center` Dies / BBox Util | Min Measured Gap |
| --- | ---: | ---: | ---: |
| `100 mm` · `generic` | 396 / 87.12% | 400 / 88.28% | `100.002 µm` |
| `100 mm` · `sin` (SiN passive optics) | 390 / 85.85% | 396 / 87.09% | `100.002 µm` |
| `100 mm` · `sio2` (SiO₂ edge-coupled) | 385 / 84.71% | 386 / 84.92% | `100.002 µm` |
| `100 mm` · `soi` (SOI opto-electrical) | 425 / 85.31% | 429 / 85.57% | `100.002 µm` |
| `100 mm` · `inp` (InP active facet) | 416 / 83.30% | 419 / 83.38% | `100.002 µm` |
| `100 mm` · `ln` (LiNbO₃ modulator) | 414 / 83.19% | 418 / 83.46% | `150.002 µm` |
| `100 mm` · `hybrid` (Photonic-electrical) | 396 / 79.35% | 404 / 80.72% | `180.002 µm` |
| `300 mm` · `generic` | 4,081 / 92.22% | 4,085 / 92.30% | `100.002 µm` |

*See [Platforms, Fill Patterns, Area & Style Metadata](docs/platforms-and-fill.md) for constraint formulas, dummy-fill coverage math, and complete-edge clearance verification rules.*

---

## Engineering Extras & Export Contract

- **Four-file atomic export bundle:**
  - `wafer.gds` — Assembled wafer GDS preserving source layers/hierarchy and orientation, plus conflict-free auxiliary physical/usable outlines and optional centered GDS title `TEXT`.
  - `layout.wafer.json` — Portable `schema_version: 1` snapshot (no machine-local absolute paths), restorable on another workstation via `python -m wafer_studio restore`.
  - `placements.csv` — Snapped grid centers, rotations, relative source paths, SHA-256 hashes, and column IDs.
  - `manifest.json` — Full audit record: parameters, source digests, transforms, area `stats`, fill `coverage`, artifact hashes, and written-GDS `readback.column_spacing` (adjacent-column pitch, bbox gap, and same-X selected-layer clearance).
- **Explicit horizontal port extension (`wafer_studio.extend`):** Before layout, symmetrically extend straight horizontal device ports to match a target column width with grid-exact readback verification and non-destructive output ([Port extension guide](docs/port-extension.md)).
- **Statically audited read-only diagnostics (`wafer_studio.extensions`):** Built-in `snapshot_geometry` and `column_balance` diagnostics displayed directly in the workbench, extensible through a static trusted function table and CLI (`list`, `doctor`, `register`, `enable`, `disable`, `remove`, `run`) ([Diagnostics development guide](docs/extensions/README.md)).

---

## Get Started on Windows x64

### Option 1 · Windows Installer or Portable Desktop App (No Python Setup)

- **Install:** Go to **Releases → `v0.3.2`** and download `HELIOS-0.3.2-Windows-x64.zip`. Verify its SHA-256 against `RELEASE-SHA256.txt`, extract, and run `setup.exe`. Launch **HELIOS** or **HELIOS Offline Guide** from the Windows Start menu.
- **Portable run:** Extract the repository or `HELIOS-0.3.2-source.zip` into a writable folder, verify `HELIOS.exe` against `FILES.sha256`, and double-click `HELIOS.exe`.
- **Requirements & notes:** Windows x64 and **Microsoft Edge WebView2 Runtime** (the desktop runtime is self-contained; no separate Python install required). Both `setup.exe` and `HELIOS.exe` are unsigned. By default, workspaces live in a `workspace` folder next to `HELIOS.exe`. Close HELIOS before backing up `workspace` or upgrading from v0.3.1.

### Option 2 · Run from Source (CLI, Agent Automation & Development)

Requires Windows x64 and 64-bit CPython 3.12, 3.13, or 3.14. Open PowerShell in the repository root:

```powershell
.\install.cmd                   # Creates isolated .venv with hash-pinned dependencies
.\showcase.cmd 100 --flat 32.5  # 100 mm primary-flat wafer with 413 placed dies
```

Other handy commands:
- `.\showcase.cmd --mpw` — Open the 200 mm SiPh MPW (`26 × 33 mm` exposure field) showcase.
- `.\start.cmd --demo` — Launch the workbench with the 14-source multi-platform catalog.
- `.\start.cmd` — Open an empty workspace for your own GDS files.
- `.\check.cmd` — Run an isolated end-to-end check, export, and independent readback smoke test.

---

## Make Your First Layout in 3 Steps

1. **Choose a workspace:** Open `HELIOS.exe` (defaults to **SiPh · MPW**, a `26 × 33 mm` field on a 200 mm wafer). Use **Presets ▾** to try the 100 mm **Primary flat** preset, or switch to **Main workspace** and click **+ Import GDS** for your own dies.
2. **Place & refine:** Configure wafer diameter, edge exclusion, and die gap. Click **Auto Arrange** or pick catalog cards and click **+ Place Sel**. Press `B` to box-select two dies, click **Merge Horizontal**, and drag the rigid group into a column.
3. **Check, preview & export:** Click **Check**, select measurement layers under **Column Spacing**, and click **Preview** to inspect readback clearances and unplaced items before clicking **Export**. Keep `wafer.gds`, `layout.wafer.json`, `placements.csv`, and `manifest.json` together.

**Shortcuts:** `F1` / `?` Help · `Ctrl+F` / `/` Search catalog · `F` Focus selection · `0` Fit view · `B` Box select · `R` / `Shift+R` Rotate 90° · `Ctrl+D` Duplicate · `Ctrl+Z` Undo · `Ctrl+S` Save (wait for the title-bar asterisk to clear before closing).

---

## What’s New in v0.3.2

- **Smarter copying & alignment:** Copies automatically search for clear space away from existing dies, keepouts, and partial column frames, and ask before staging outside the usable area. Repeated alignment preserves mixed-height stack positions.
- **Smoother large layouts:** Reduced per-frame redraws, color lookups, and cursor recalculations when panning and zooming dense wafers; unchanged edits preserve the active preview and undo stack.
- **Hardened export & installer:** Bounded retry on transient Windows file locks during export commit (with full re-verification before retry and rollback protection on failure) and smoother in-place upgrades from v0.3.1.

See the full [Changelog](CHANGELOG.md).

---

## Documentation Map

- **Architecture & Reference:** [Architecture & code map](docs/architecture.md) · [Platforms, fill & area](docs/platforms-and-fill.md) · [API, CLI & recovery](docs/api-and-cli.md)
- **AI Agents & Extensions:** [Agent hub (`AGENTS.md`)](AGENTS.md) · [Operate with an external agent](docs/agents/README.md) · [Multi-agent & team workflow](docs/team.md) · [Diagnostic modules](docs/extensions/README.md) · [Port extension CLI](docs/port-extension.md)
- **Examples & Build:** [14-source example catalog](examples/README.md) · [MPW showcase](examples/mpw/README.md) · [6 extra showcase dies](examples/showcase/README.md) · [Build & troubleshooting](docs/build-and-troubleshooting.md) · [Rebuild Windows installer](installer/README.md) · [Contributing](CONTRIBUTING.md)

---

## Scope, Safety & License

HELIOS focuses strictly on **GDS die placement, geometric constraint checking, optional dummy fill, and wafer-level GDS export/readback**. The 32 included GDS examples and 7 platform presets are synthetic teaching fixtures; optical performance, process qualification, CMP modeling, and foundry DRC sign-off require dedicated foundry PDKs and independent sign-off tools. Always keep confidential GDS layouts, workspaces, and credentials local.

Original project materials are licensed under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled components (including KLayout under GPL-3.0-or-later, Python, PyInstaller, and Rust crates).
