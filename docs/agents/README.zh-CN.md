# 用外部 Agent 操作 HELIOS

[English](README.md) · [操作 Skill](../../skills/wafer-studio/SKILL.md) · [团队指南](../team.zh-CN.md)

HELIOS 将已有 GDS 芯片排放到晶圆上，完成排版检查及整片 GDS 导出。器件设计和光学仿真超出适用范围。浏览器和 CLI 可独立使用。

| 入口 | 启动与凭据 |
| --- | --- |
| 本机应用和浏览器 | 启动下方 Python 服务并打开本机网址。使用隔离 Python 环境和 KLayout。网页和作业 CLI 在内部取得会话令牌。 |
| 可选外部模型 | 在你选择的智能体开发工具中打开公开项目目录，选择已安装的 Agent，从该目录启动聊天后粘贴下方提示词。如果已单独安装并登录 Codex CLI，也可在项目目录运行 `codex`，再提交提示词。外部客户端自行处理登录和配置。项目无内置模型或 MCP 服务。 |
| 桌面窗口 | 参照[桌面说明](../build-and-troubleshooting.zh-CN.md)运行已构建的 Windows 启动程序。Tauri 壳会启动独立的 Python 服务。下方 CLI 流程使用显式启动的服务。 |

私有 GDS、工作区中的私密数据和凭据留在本机。给外部客户端演示时，可用自带的原创教学样例。

## Windows 命令

在项目根目录打开 PowerShell。保持服务终端运行并复制打印的网址。若系统限制激活脚本，仍可直接调用下方隔离环境的 Python 路径。

```powershell
.\install.cmd
.\.venv\Scripts\Activate.ps1
$py = '.\.venv\Scripts\python.exe'
$workspace = Join-Path $env:LOCALAPPDATA ('WaferStudio\Example-' + [guid]::NewGuid().ToString('N'))
& $py -B -m wafer_studio serve --workspace $workspace --demo --no-browser
```

在项目根目录另开 PowerShell，通过标准输入传 UTF-8 JSON，收集结果。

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

继续前检查问题及不同源的覆盖情况。出现 `UNPLACED` 时退出码可能仍为 0，请核对未排数量。均衡混排先尽可能覆盖每个源，再在相同几何约束下均衡重复数量。用 GDS 相对路径与 SHA-256 一起核对源覆盖及实例数。掩膜线填充由 `plan.fill` 独立控制。

也可把 `{"api_version":1,"action":"arrange","profile":"soi","strategy":"wide_center","mode":"balanced"}` 保存为 UTF-8 的 `job.json` 并用文件方式调用。

```powershell
& $py -B -m wafer_studio.agent --url $url --request '.\job.json'
```

检查、预览候选，再导出同一版方案。趁本次服务和交付有效，下载同批四项产物。API 只提供最近一批下载。从本地文件夹核验整套产物。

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

## 参数表

| 字段 | 用法 |
| --- | --- |
| `api_version`、`action` | 整数 `1`。操作为 `describe`、`arrange`、`check`、`preview` 或 `export`。describe 返回源、预设和保存的草案。 |
| `mode` | 排片必填。`once` 尽量每种源放一份，`fill` 优先覆盖不同源后重复放置。`balanced` 为均衡混排，先覆盖各源，再尽量均衡可放置源的重复数量。 |
| `strategy`、`profile` | 排片可选。策略为 `family_center` 或 `wide_center`；平台 ID 从 describe 选取，如 `generic` 或 `soi`。保留已有按源覆盖和禁区。 |
| `wafer` | 可覆盖 `diameter_mm`、`edge_exclusion_mm`、`gap_um`。底边弦长 `flat_length_mm` 默认 0。将 `field_width_mm` 和 `field_height_mm` 同设为 22、33 启用居中单场，同设为 0 恢复整片。参数按已有草稿合并。 |
| `plan`、`base_sha256` | check、preview、export 必须同时提交。arrange 可同时提交，缺省从保存的草案及当前目录排片。arrange 只返回候选，原草稿仍保留。 |
| `preview_sha256` | export 必填。从当前服务对同一版方案生成的预览结果取得。 |

方案中心坐标和尺寸使用 µm，X 向右、Y 向上，旋转为逆时针四分之一圈的整数。依据引擎返回的 ID、字段和提示处理问题。统计的安全区总量、已用和剩余面积用 µm²，除以一百万得到 mm²。剩余含间隔、保留区及零散区域。掩膜线填充单独按 GDS 几何计算覆盖率。

## 故障树

| 退出码 | 排查 |
| --- | --- |
| 0 | 继续核对 `result.issues` 及未排源，再决定是否批准。 |
| 2 | 修正参数或作业字段，使用打印的 `http://127.0.0.1:<port>/`。 |
| 3 | 查 `error.field`、`error.issues` 和可用的候选 `result`，修复几何后重新检查。 |
| 4 | 出现 `STALE_PLAN`、`STALE_PREVIEW`、`SOURCE_CHANGED` 或 `SOURCE_MISSING` 时 describe 重载，解决源或草案版本冲突，再检查和预览。 |
| 5 | 查当前服务是否运行、传输或回读是否失败。保留失败证据并从已检查的候选重新预览。 |

每次输出一份 UTF-8 JSON，包含 `ok,api_version,result,error`。外部模型启动失败时查客户端安装、登录及工作区权限，也可直接运行上述命令。桌面启动失败时，可独立启动本机服务验证 Python 环境。

## 可直接用的提示词

> 请读 `skills/wafer-studio/SKILL.md` 及中文手册。用本机作业 CLI 在指定工作区操作。先 describe 核对输入源，再按 100 mm 晶圆、3 mm 径向留边、100 µm 净距、SOI 教学预设、Wide Center 和均衡混排生成候选，保留保存的草案。按相对路径和 SHA-256 报告各源实际颗数、未排项，以及安全区总量、已用和剩余面积。检查并预览，再使用返回的方案和实测摘要出图，下载同批四项产物并运行 verify。失败时报告步骤、字段及错误码。令牌、凭据及私有输入留在本机。
