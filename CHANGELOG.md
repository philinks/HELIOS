# Changelog

## 0.3.2 · 2026-12-30 · Public preview

- Move copied dies and groups together. Look for space clear of other dies, keepouts and frames that would only partly contain a copy. Ask before placing copies outside the usable area. Press `F` to find a copy or `Ctrl+Z` to undo.
- Keep mixed-height stacks stationary on repeated alignment. Account for half-grid centres and minimum spacing when packing a column. Check for new die collisions before forming one.
- Flag close contacts, closed keepout boundaries and column violations while editing. Keep device protection rectangles when editing rotation and access rules.
- Preserve the preview and undo history when accepting unchanged values or repeating a layout that gives the same plan. Include distant column frames in Fit.
- Reduce redundant drawing and cursor updates on large, moving layouts. Retain the detailed view and hit targets after zooming.
- Measure original-layer coverage once per unfilled preview, check the assembled file bytes and repeat the measurement when verifying the export. Keep the fill checks unchanged.
- Match the rotation arrow to the 90° counterclockwise action. Clear the column tool when changing to pan or cancelling its name. Announce toolbar controls in the active language.
- Retry the final export folder rename briefly when Windows holds a file open. Recheck all four files, source revisions, the draft and the preview before trying again. Preserve the previous delivery on failure.
- Return the service exit code from both `start.cmd` and `start.cmd --demo`, including when a changed example file prevents startup.
- Refresh the bilingual demo, walkthrough and offline help. Start each video instruction at a keyframe and separate adjacent captions so they do not overlap on pause.
- Support in-place upgrades from the original v0.3.1 Windows installation. Allow more time for Windows to release busy files, show the affected path, and keep rejecting persistent locks.

## 0.3.1 · 2026-12-27 · Preview build

- Improve drag alignment, locked-axis snapping and hit targets. Keep the editable title above the wafer rim in the workbench at every supported diameter. Optional auxiliary GDS TEXT uses its own anchor in the exported layout.
- Preserve recent edits through delayed saves and export preparation. Warn before closing or refreshing with unsaved changes. Keep recovery available after save conflicts.
- Check rotated die sizes and wafer gaps during placement and column changes. Protect rigid groups. Reject automatic column expansion or assignment to a column if it would introduce or worsen a spacing violation. Manual placement can still leave violations for the workbench to flag.
- Improve detail rendering and large input reads. Match the catalog, highlights and legend quantities to the source path and GDS digest.
- Add a checkout smoke test. Include the bilingual [embedded user guide](docs/guide/index.html), chapter player, videos and GIFs. Open the guide locally from the extracted distribution or from the installed application's guide shortcut.
- The source distribution includes the Windows x64 `HELIOS.exe` at the repository root, 32 synthetic GDS examples, build inputs and license notices. The Windows distribution includes the installer, offline documentation and accompanying third-party materials. Windows desktop use requires the Microsoft Edge WebView2 Runtime.
- HELIOS arranges and checks existing GDS dies. Its platform rules and example layouts illustrate placement constraints. Use the applicable process rules and independent sign-off for production masks.

## 0.3.0 · 2026-12-26 · Development history

- Add light and dark themes, bilingual shortcuts, catalog search and keyboard controls for die and group selection.
- Preserve newer edits when an earlier preview or save completes. Recheck export files and source identities before retrieval.
- Update the synthetic AWG, AWGR, ring, delay, splitter and grating examples. Improve dense-layout rendering and same-X clearance checks.
- Add bilingual demos and walkthroughs. Plans saved in 0.2.0 can be reopened with their original GDS inputs. Refreshed examples may have the same names and different bytes.

## 0.2.0 · 2026-12-26 · Development history

- Add persistent die groups, rigid group editing, column operations and group readback in exported GDS.
- Report adjacent-column pitch, bounding-box gap and same-X spacing for selected layers. Add optional GDS title text and input frame detection.
- Keep the `schema_version: 1` plan format, the `wafer_studio` command-line identifiers and the four-file export contract. Reopen earlier plans with the original GDS inputs and use the [recovery guide](docs/api-and-cli.md) for saved exports.

## 0.1.0 · 2026-12-24 · Development history

- Introduce the browser workbench and Windows desktop wrapper, with local workspaces and editable wafer and exposure field presets.
- Add automatic arrangement, keepout and clearance checks, optional dummy fill, wafer-level GDS export and independent readback tools.
- Add synthetic silicon photonics and multi-project-wafer examples, command-line operations and bilingual documentation.
