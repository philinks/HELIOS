# HELIOS media · 0.3.2

[English Home](../../README.en.md) · [中文首页](../../README.md) · [Example library](../../examples/README.md) · [Offline player](../../docs/media/index.html)

After extracting the source package, open `docs/media/index.html` in a browser. Switch language, quality or chapter without a server. GitHub may display the HTML source when you follow the link online. The files below work independently.

解压后双击 [本地播放器](../../docs/media/index.html#zh-CN)，可切换语言、清晰度、章节和字幕。在线播放器若未加载字幕，可下载同语种的 MP4 和 WebVTT，用支持外挂字幕的视频播放器打开。

| Language | Demo · 51 s | Loop · 12 s | Walkthrough |
| --- | --- | --- | --- |
| English | [HD](../../docs/media/demo.mp4) · [4K](../../docs/media/demo-4k.mp4) · [Captions](../../docs/media/demo.en.vtt) | [GIF](../../docs/media/demo.gif) | [Video](../../docs/media/walkthrough.mp4) · [Captions](../../docs/media/walkthrough.en.vtt) |
| 简体中文 | [高清](../../docs/media/demo-zh-CN.mp4) · [4K](../../docs/media/demo-4k-zh-CN.mp4) · [字幕](../../docs/media/demo.zh-CN.vtt) | [动图](../../docs/media/demo-zh-CN.gif) | [教程](../../docs/media/walkthrough-zh-CN.mp4) · [字幕](../../docs/media/walkthrough.zh-CN.vtt) |

[Column gestures](../../docs/media/columns.gif) · [列操作](../../docs/media/columns-zh-CN.gif) · [Wafer sizes](../../docs/media/wafer-sizes.gif) · [切换直径](../../docs/media/wafer-sizes-zh-CN.gif)

[Dark](../../docs/media/hero-4k.png) · [Light](../../docs/media/workbench-light.png) · [MPW](../../docs/media/stepper-4k.png) · [Custom field](../../docs/media/custom-field.png)

## What to look for

- **Full wafer.** With primary flats, the 100 and 150 mm layouts hold 413 and 993 example dies. The tutorial compares full circles, where the corresponding counts are 415 and 1,006.
- **Group placement.** Watch both outlines as the pair enters column B. The outline and its two dies move together. Column C moves on release to keep clearance.
- **Spacing.** The MPW example packs 28 dies in a 26 × 33 mm field. For the highlighted pair, the vertical edge gap at a shared X position on layer `1/0` is 412.692 µm. The bounding boxes are only 150.002 µm apart. The tutorial uses a separate six-die AWGR layout with a middle-column gap of 1,393.378 µm on that layer.
- **Output.** Keep `wafer.gds`, `layout.wafer.json`, `placements.csv` and `manifest.json` together. The column spacing CSV is optional.

两段演示使用不同的示例。宣传片在 200 mm 晶圆上选取单曝光场，教程则用六颗 AWGR 练习部分导出。展示的净距由导出的 GDS 图形回读计算。示例只用于学习排版与检查流程。

## Recreate the media

Run the following commands from a clean checkout in PowerShell. Use the [installed Python environment](../../docs/build-and-troubleshooting.md), Node.js with built-in WebSocket support (tested with 24.19.0), Chromium with headless support and FFmpeg with libx264, palettegen and paletteuse. Use a browser with a Simplified Chinese font. Font rendering and encoder versions can affect the resulting pixels and file sizes.

```powershell
$py = (Resolve-Path '.\.venv\Scripts\python.exe').Path
$browser = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$ff = (Get-Command ffmpeg -CommandType Application).Source
$env:PYTHON_BIN = $py
$env:BROWSER_BIN = $browser
$env:FFMPEG_BIN = $ff
$work = Join-Path $env:TEMP ('helios-media-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$pipeline = 'scripts/media/helios_pipeline.mjs'
node $pipeline --encoder-smoke --out "$work\smoke"
node $pipeline --verify-smoke --out "$work\smoke"
```

### Capture and check both language versions

The [input list](capture_inputs.mjs) covers the frontend, Python engine, synthetic designs and recording dependencies. The recorder checks the saved SHA-256 before capturing, runs the application on loopback and reads back the exported GDS. Every take needs a new folder outside the checkout. Keep the full working directory local.

```powershell
$index = "$work\inputs.tsv"
$take = "$work\take"
$inputs = node scripts/media/capture_inputs.mjs $index | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not verify capture inputs' }
node scripts/media/helios_capture.mjs $take --frozen --locale all --source-manifest $index --source-sha256 $inputs.manifestSha256
if ($LASTEXITCODE -ne 0) { throw 'Capture failed' }
$sourceArgs = @('--source', (Get-Location).Path, '--capture', $take, '--source-sha', $inputs.sourceSha256)
$checked = node $pipeline --preflight @sourceArgs | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Preflight failed' }
```

### 51-second workbench cut

The featured clips use H.264 and limited-range BT.709. Each instruction starts at a keyframe. Additional keyframes limit the seek interval to two seconds for the demo and five seconds for the walkthrough. A 40 ms gap keeps adjacent WebVTT cues from overlapping when paused on a chapter boundary.

中英文视频都能直接跳转到操作步骤。每个步骤从关键帧开始，宣传片的关键帧间隔最长 2 秒，教程最长 5 秒。两句字幕之间留出 40 毫秒，避免暂停在章节交界处时两句同时出现。

The featured videos use direct.py and the 0.3.2 capture above. The original cinematic cut remains available as a separate recipe below. Use Windows, Python 3.13, Pillow, Microsoft YaHei and Segoe UI. Set FFMPEG_BIN as above. The two language folders under frames contain the corresponding scene.json, ops.json, edit/edit.json and the captured PNG files.

~~~powershell
Copy-Item -LiteralPath $take -Destination "$work\frames" -Recurse
$editor = (Resolve-Path scripts/media/direct.py).Path
Push-Location $work
try {
    & $py -X utf8 $editor test
    if ($LASTEXITCODE -ne 0) { throw 'Storyboard check failed' }
    & $py -X utf8 $editor
    if ($LASTEXITCODE -ne 0) { throw 'Video encoding failed' }
} finally { Pop-Location }
~~~

Review `en.jpg` and `zh-CN.jpg`, then the four MP4 files in `out`. The edit condenses wait times. The opening wafers, column exercise and MPW field use separate plans. The labels, chapter marks and pointer are editorial overlays. Enlarged controls, the spacing table and file list come from the same screenshot as the workbench. The recorder checks the visible button and active column after scrolling. Check that B narrows, C packs and the pair moves into B without a jump on release.

Keep the separately rendered 12-second GIFs. The editor requires a fresh output directory and validates both languages before encoding. After copying the videos and VTTs into `docs/media`, run `scripts/media/build_player.py`.

中英文主片各 51 秒。先看两张分镜图，再看 `out` 中的四支视频。整片、列操作和曝光场分别使用独立示例。片中压缩了等待时间，并在实录画面上叠加操作提示、章节标记和鼠标。按钮、净距表及文件列表的放大区域均取自同一帧。复核时看清三个动作，先收窄 B 列，再紧排 C 列，最后把组合拖入 B 列，松手时组合应停在拖动终点。

正式编码使用空输出目录。替换视频和字幕后运行 `scripts/media/build_player.py` 更新离线播放器。以下命令保留早期短片和 12 秒动图的制作流程。

### Review and encode the earlier cut and GIFs

Inspect the example inputs and the two results under `$take`. A local JSON file records which exact capture you chose for review. If the inputs change, start a new take. The two switches below separate short previews from the longer final render.

```powershell
$lock = "$work\review.json"
$checked | Add-Member -NotePropertyName sampleApproved -NotePropertyValue $true
$checked | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $lock -Encoding UTF8
foreach ($phase in @('stills','motion','gif')) {
    node $pipeline --review-approved @sourceArgs --approval $lock --phase $phase --out "$work\$phase"
    if ($LASTEXITCODE -ne 0) { throw "Review failed for $phase" }
}
```

Check the AWG and AWGR junctions, the last held frame and first released frame, column labels, the export buttons and all four filenames in both languages. Check the GIF at 360 px wide and across the loop boundary. After the review, run the full encode.

```powershell
$checked | Add-Member -NotePropertyName approved -NotePropertyValue $true
$checked | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $lock -Encoding UTF8
node $pipeline --render-approved @sourceArgs --approval $lock --out "$work\render"
if ($LASTEXITCODE -ne 0) { throw 'Render failed' }
node $pipeline --verify-output --out "$work\render"
```

The eight demo files for the repository are in `$work\render\docs\media`. The six files at the render root are matching copies for local viewing. Only the repository set belongs in source control.

### Walkthroughs, teaching GIFs and stills

```powershell
$rec = 'scripts/media/record_walkthrough.mjs'
$enc = 'scripts/media/encode_media.py'
node $rec --preflight --python $py --browser $browser --out "$work\preflight"
foreach ($lang in @('en','zh-CN')) {
    $guide = "$work\guide-$lang"
    $stem = if ($lang -eq 'en') { 'walkthrough' } else { 'walkthrough-zh-CN' }
    node $rec --language $lang --python $py --browser $browser --out $guide
    if ($LASTEXITCODE -ne 0) { throw "Recording failed for $lang" }
    & $py -B -X utf8 $enc --input $guide --check-input
    if ($LASTEXITCODE -ne 0) { throw 'Check the guide frames and timings' }
    & $py -B -X utf8 $enc --input $guide --ffmpeg $ff --mp4 "$work\$stem.mp4" --hd-width 0 --hd-height 0 --out-fps 24 --crf 18 --threads 1
    if ($LASTEXITCODE -ne 0) { throw 'Walkthrough encoding failed' }
}
foreach ($lang in @('en','zh-CN')) {
    $suffix = if ($lang -eq 'en') { '' } else { '-zh-CN' }
    foreach ($item in @('columns','wafer-sizes')) {
        $name = "$item$suffix"
        $mode = if ($item -eq 'columns') { '--columns-only' } else { '--sizes-only' }
        node $rec $mode --language $lang --python $py --browser $browser --out "$work\$name"
        if ($LASTEXITCODE -ne 0) { throw "Recording failed for $name" }
        & $py -B -X utf8 $enc --input "$work\$name" --ffmpeg $ff --gif "$work\$name.gif" --gif-width 640 --gif-height 360 --gif-close-loop --gif-map "$work\$name-map.json" --threads 1
        if ($LASTEXITCODE -ne 0) { throw "GIF encoding failed for $name" }
    }
}
node scripts/media/record_workbench_stills.mjs --python $py --browser $browser --out "$work\stills"
```

Review the matching `walkthrough.en.vtt` and `walkthrough.zh-CN.vtt` from the two guide folders. After selecting the finished MP4, GIF, VTT and PNG files for `docs/media`, refresh the offline subtitle track. If scene timings changed, update the chapter list in [player.js](../../docs/media/player.js) as well.

```powershell
& $py -B -X utf8 scripts/media/build_player.py
& $py -B -X utf8 scripts/media/build_player.py --check
```

## File checks

The sizes and hashes in this table refer to the checked-in files. Run `Get-FileHash -Algorithm SHA256` on a local copy to compare it.

| Asset | Bytes | SHA-256 |
| --- | ---: | --- |
| [columns-zh-CN.gif](../../docs/media/columns-zh-CN.gif) | 812,459 | `8ca847d12aca00085de475e937d5e6fc102979f45859bda6f8dab6dd7e375faa` |
| [columns.gif](../../docs/media/columns.gif) | 819,845 | `02680e924268736545c0fb9bbb087cf6d800a30e2ce217013e02a243e320d765` |
| [custom-field.png](../../docs/media/custom-field.png) | 807,092 | `0bbcca6c5f4bc055ccdb9e3ae406610c96b0a83fa58c86607bd898e18d02205f` |
| [demo-4k-zh-CN.mp4](../../docs/media/demo-4k-zh-CN.mp4) | 14,795,962 | `b1f7700d1862104d3a93a39bca5744733be9880304790008d1fedda616076028` |
| [demo-4k.mp4](../../docs/media/demo-4k.mp4) | 14,442,711 | `79a2d38edbb31adff67fad7c21161b10dd56f75312b63dbe245a308a3f65b395` |
| [demo-zh-CN.gif](../../docs/media/demo-zh-CN.gif) | 1,921,477 | `9942d325fcb420b9da6cf7f1875c2d0ff6d88dc49ef6d984760bbd02b5ab2229` |
| [demo-zh-CN.mp4](../../docs/media/demo-zh-CN.mp4) | 6,215,812 | `68a97af5be6f36cd68c5391932068e318050e4255dddb0f379a5e34358b69e06` |
| [demo.en.vtt](../../docs/media/demo.en.vtt) | 2,175 | `9406c217cb5af3663c3ce6880e653b7267501ba1f4d95d8e966b679f90ae68d2` |
| [demo.gif](../../docs/media/demo.gif) | 1,889,329 | `8d6a9c21cbc20e6764cd1b3260e1aeaee8f708440524089e46f52a40712796f5` |
| [demo.mp4](../../docs/media/demo.mp4) | 6,252,641 | `c8aabb5b8ef873ce36e4849b70f1e0d121ed7789638f22ba319c67eb89e529cd` |
| [demo.zh-CN.vtt](../../docs/media/demo.zh-CN.vtt) | 2,195 | `3406780cf516db976a724c5cd6f1056b7b770c7b17f1b4fe04829fe8f72663d4` |
| [hero-4k.png](../../docs/media/hero-4k.png) | 1,298,628 | `bafa2e2831c0ea6fb52ea2d8984512fbf5944fd5615c064082121d4927febd19` |
| [stepper-4k.png](../../docs/media/stepper-4k.png) | 826,904 | `ba33ae89f8b939d0e4b8ee3cac94dddef0c5cd8bc1a4123d94cce985abda3d48` |
| [wafer-sizes-zh-CN.gif](../../docs/media/wafer-sizes-zh-CN.gif) | 668,253 | `7f8a557b1033bfdcf60f24cfd54f0c1f304fb96f2a42d76d97cb28ce2dad777a` |
| [wafer-sizes.gif](../../docs/media/wafer-sizes.gif) | 686,649 | `9c3d5bae17e4db0f351d452c199dfebe4ddf27de31d9376c3b2e68ab0c5b0175` |
| [walkthrough-zh-CN.mp4](../../docs/media/walkthrough-zh-CN.mp4) | 6,352,971 | `4db1f485f97aa77312257a82a54fe4890d10155e069f3b320decdf985c19a059` |
| [walkthrough.en.vtt](../../docs/media/walkthrough.en.vtt) | 3,011 | `60ec76565fe8c67f3e52bbdebefc07fee3b5d3f5113b16983b6349942e1ab98a` |
| [walkthrough.mp4](../../docs/media/walkthrough.mp4) | 6,271,165 | `710910ba5eb391890da540d7e822ddab78dc7001ab2bbe7155dee3b2cdc9d945` |
| [walkthrough.zh-CN.vtt](../../docs/media/walkthrough.zh-CN.vtt) | 3,029 | `a42cbde3f691979a91a4a4e262fcfdc20a1092cc89f32133f173f4bb4ba7d942` |
| [workbench-light.png](../../docs/media/workbench-light.png) | 1,312,107 | `f9dd2ca2154dcf487012516e75b0f1d1f5656510841273e2d810134cfb760df1` |
