# Extend explicit horizontal GDS ports

[中文](port-extension.zh-CN.md)

Use this command before importing a GDS into HELIOS when its left and right ports need straight extensions to match a placement column. Supply the measured port positions. The command centres the original device at the new top-cell origin, retains its hierarchy and adds separate rectangular extensions. Reimport the derived GDS as a separate device.

## Run the DC example

From the repository root after installing HELIOS, use a new output filename in an existing directory.

```powershell
.\.venv\Scripts\python.exe -I -B -m wafer_studio.extend `
  --input "examples/showcase/DC.gds" `
  --output "C:\Wafer Work\DC-8000.gds" `
  --ports "docs/dc-ports.json" `
  --target-width-um 8000
```

The [example declarations](dc-ports.json) describe two left and two right ports on layer 1/datatype 0 at (y = -850) and (+850) µm, each 38 µm wide. The straight-ended 6,000 µm teaching sample gains 1,000 µm at each side. Its original is still available for separate import and comparison.

## Describe your own ports

Save a UTF-8 JSON object with a `ports` array. Each entry has the following fields.

| Field | Meaning |
| --- | --- |
| `side` | `left` or `right`, at the original top cell’s extreme X bound |
| `layer`, `datatype` | The exact GDS layer and datatype containing the port face |
| `y_um` | Centre of the port in µm relative to the original top-cell bounding-box centre, with positive Y up |
| `width_um` | Full width of the port in µm |

Supply at least one port on each side. Each declared interval must exactly match an exposed vertical face on its selected layer, with horizontal sidewalls and a full source DBU of material inward. Intervals on the same side and layer must be separate. A taper at the edge, an inset port or a partial match is rejected.

The target is the full X width in µm and must exceed the source width. The target width and original port face edges must be representable on the source grid. The derived GDS uses the input DBU, or half that DBU if exact symmetric centring requires it. The tool checks the output grid, hierarchy, added rectangles and final bounds before publishing. It leaves the input file untouched, refuses existing outputs and requires a writable output volume supporting hard links.

The command writes one JSON result to standard output with geometry dimensions, source and output SHA-256 digests, and readback status. It omits local paths. A validation error includes a code and exits nonzero. For `PORT_NOT_CONNECTED`, recheck the original X bounds and the declared layer, local Y and full port width. For `OFF_GRID`, check both face edges and the target width against the source DBU.

This is geometric preparation for placement. Optical path length, waveguide performance, device design, process rules and fabrication qualification remain outside this tool’s scope.
