#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $project 'dist/cli.js'
if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) {
    [Console]::Error.WriteLine('Run npm.cmd ci and npm.cmd run build first.')
    exit 8
}
& node $cli @args
exit $LASTEXITCODE
