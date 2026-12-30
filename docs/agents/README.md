# Operate HELIOS with an external agent

[简体中文](README.zh-CN.md) · [Operation Skill](../../skills/wafer-studio/SKILL.md) · [Team workflow](../team.md)

HELIOS arranges existing GDS dies on a wafer. It handles placement, layout checks and wafer-level GDS export. Device design and optical simulation are outside its scope. The browser and CLI also work without an agent.

| Entry point | Start and authenticate |
| --- | --- |
| Local application and browser | Start the Python service below and open its loopback URL. It needs the isolated Python environment and KLayout. The job CLI and browser obtain the session token internally. |
| Optional external model | Open the public project folder in your preferred agent IDE, select an installed agent, start a chat rooted in the folder and paste the prompt below. With a separately installed and signed-in Codex CLI, you can run `codex` in the project folder and paste the same prompt. Use the external client’s own login and configuration. The project provides no model or MCP server. |
| Desktop window | Run the built Windows launcher following the [desktop instructions](../build-and-troubleshooting.md). The Tauri shell starts its own Python service. Use an explicitly started service for the CLI workflow below. |

Keep confidential GDS, private workspace data and credentials local. Use the synthetic bundled examples when demonstrating the workflow with an external client.

## Windows commands

Open PowerShell at the repository root. Leave the service terminal running and copy the URL it prints. When activation scripts are restricted, use the explicit isolated Python path shown below.

```powershell
.\install.cmd
.\.venv\Scripts\Activate.ps1
$py = '.\.venv\Scripts\python.exe'
$workspace = Join-Path $env:LOCALAPPDATA ('WaferStudio\Example-' + [guid]::NewGuid().ToString('N'))
& $py -B -m wafer_studio serve --workspace $workspace --demo --no-browser
```

Open a second PowerShell at the repository root. Send the job as UTF-8 JSON via stdin and collect the result.

```powershell
.\.venv\Scripts\Activate.ps1
$py = '.\.venv\Scripts\python.exe'
$url = Read-Host 'Paste the current HELIOS startup URL'
$utf8 = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

function Invoke-LayoutJob($job) {
    $raw = $job | ConvertTo-Json -Depth 100 -Compress | & $py -B -m wafer_studio.agent --url $url --request -
    $exitCode = $LASTEXITCODE
    $reply = $raw | ConvertFrom-Json
    if ($exitCode -ne 0) { throw ($reply.error | ConvertTo-Json -Depth 10 -Compress) }
    $reply.result
}

$state = Invoke-LayoutJob @{api_version=1; action='describe'}
$state.catalog | Select-Object raw_source, source_sha256
$candidate = Invoke-LayoutJob @{
    api_version=1; action='arrange'; profile='soi'; strategy='wide_center'; mode='balanced'
    wafer=@{diameter_mm=100; edge_exclusion_mm=3; gap_um=100}
}
$candidate.stats
$candidate.issues
```

Review issues and distinct sources covered before continuing. `UNPLACED` can accompany exit 0, so check the unplaced count. Balanced Mix seeks to place every source first, then distributes repeats among sources within the same geometry constraints. Use the relative GDS path and SHA-256 together to compare coverage and chip counts. Dummy line fill is controlled separately by `plan.fill`.

A UTF-8 file is also accepted. For example, save `{"api_version":1,"action":"arrange","profile":"soi","strategy":"wide_center","mode":"balanced"}` to `job.json`.

```powershell
& $py -B -m wafer_studio.agent --url $url --request '.\job.json'
```

Check and preview the candidate, then export the exact previewed plan. Download the four artifacts from that delivery while the service is running. The API serves the latest export only. Verify the downloaded bundle from disk.

```powershell
$job = @{api_version=1; action='check'; plan=$candidate.plan; base_sha256=$candidate.base_sha256}
$checked = Invoke-LayoutJob $job
$job.plan = $checked.plan
$job.base_sha256 = $checked.base_sha256
$job.action = 'preview'
$preview = Invoke-LayoutJob $job
$job.action = 'export'
$job.plan = $preview.plan
$job.base_sha256 = $preview.base_sha256
$job.preview_sha256 = $preview.preview_sha256
$delivery = Invoke-LayoutJob $job

$bundle = Join-Path $env:LOCALAPPDATA ('WaferStudio\Bundle-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $bundle | Out-Null
foreach ($item in $delivery.artifacts) {
    $destination = Join-Path $bundle $item.name
    curl.exe -q --noproxy '*' --max-redirs 0 --fail --silent --show-error --output $destination ($url.TrimEnd('/') + $item.url)
    if ($LASTEXITCODE -ne 0) { throw "Download failed for $($item.name)" }
}
& $py -B -m wafer_studio verify (Join-Path $bundle 'manifest.json')
if ($LASTEXITCODE -ne 0) { throw 'Wafer bundle verification failed.' }
```

## Parameters

| Field | Meaning |
| --- | --- |
| `api_version`, `action` | Integer `1` and one of `describe`, `arrange`, `check`, `preview`, `export`. Describe returns sources, profiles and the saved draft. |
| `mode` | Required for arrange. `once` places up to one die per source. `fill` repeats dies after seeking coverage. `balanced` seeks coverage first and balances repeat counts among feasible sources. |
| `strategy`, `profile` | Optional for arrange. Use `family_center` or `wide_center` and a profile ID from describe, such as `generic` or `soi`. Existing per-source overrides and keepouts carry forward. |
| `wafer` | Override `diameter_mm`, `edge_exclusion_mm` or `gap_um`. Set `flat_length_mm` to a bottom chord length or 0. Set `field_width_mm` and `field_height_mm` to 22 and 33 for a single centred field. Set both to 0 to return to full-wafer placement. Overrides merge into the existing draft. |
| `plan`, `base_sha256` | Required together for check, preview and export. Optional together for arrange, which otherwise starts from the current saved draft and catalog. Arrange returns a candidate and leaves the saved draft intact. |
| `preview_sha256` | Required for export. Use the current service’s digest for the exact candidate. |

Plan centers and sizes use µm, with +X right, +Y up and counterclockwise quarter turns. Follow engine issue IDs, fields and hints when changing constraints or placements. Stats report safe, used and remaining areas in µm². Divide by one million for mm². Remaining area includes gaps, reservations and fragments. Dummy line coverage uses a separate GDS geometry metric.

## Troubleshooting

| Exit | What to check |
| --- | --- |
| 0 | Review `result.issues` and unplaced sources before approval. |
| 2 | Fix job fields or parameters. Use the service’s exact `http://127.0.0.1:<port>/` startup URL. |
| 3 | Inspect `error.field`, `error.issues` and any candidate in `result`. Fix the geometry and check again. |
| 4 | For `STALE_PLAN`, `STALE_PREVIEW`, `SOURCE_CHANGED`, or `SOURCE_MISSING`, reload with describe. Resolve the source or saved revision, recheck and re-preview. |
| 5 | Check that the current service is running and look for engine, transport, or readback errors. Retain failing verification evidence and regenerate from a checked preview. |

Outputs are one UTF-8 JSON object with `ok,api_version,result,error`. If a model client fails to open, check its install, sign-in and folder permissions, or run these commands directly. If the desktop fails to open, start the standalone service to check its Python environment.

## Prompt

> Read `skills/wafer-studio/SKILL.md` and the English guide. Work in the designated workspace using the local job CLI. Describe and confirm source identities. Arrange existing GDS using 100 mm diameter, 3 mm radial exclusion, 100 µm gap, the SOI teaching preset, Wide Center and Balanced Mix. Preserve the saved draft. Report per-source counts tied to path and SHA-256, any unplaced sources, and safe, used and remaining area. Check the candidate, preview and export with the returned plan and actual digest. Download all four artifacts from that delivery and run verify. Report the failing step, field and code if blocked. Keep tokens, credentials and confidential inputs local.
