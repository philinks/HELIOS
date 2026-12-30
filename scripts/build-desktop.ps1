[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$BuildRoot,
    [string]$Cargo,
    [string]$Python = 'python',
    [string]$OutputDir
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$arguments = @('-B', (Join-Path $project 'desktop/build_windows.py'), '--build-root', $BuildRoot)
if ($Cargo) { $arguments += @('--cargo', (Get-Command $Cargo -ErrorAction Stop).Source) }
if ($OutputDir) { $arguments += @('--output-dir', $OutputDir) }
& $Python @arguments
exit $LASTEXITCODE
