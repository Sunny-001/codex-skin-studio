[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [string]$Command = 'open',
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
  [string[]]$Rest
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding

function Find-NodeRuntime {
  $packages = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue |
    Sort-Object Version -Descending)
  foreach ($package in $packages) {
    $bundled = Join-Path "$($package.InstallLocation)" 'app\resources\cua_node\bin\node.exe'
    if (Test-Path -LiteralPath $bundled -PathType Leaf) {
      return $bundled
    }
  }
  $fallback = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $fallback) { $fallback = Get-Command node -ErrorAction SilentlyContinue }
  if ($fallback) { return $fallback.Source }
  throw 'Codex Skin Studio requires the official Windows Codex package, or Node.js 22+ on PATH.'
}

$node = Find-NodeRuntime
$openScript = Join-Path $PSScriptRoot '..\..\..\runtime\scripts\open.mjs'
$openScript = [System.IO.Path]::GetFullPath($openScript)
$arguments = @($openScript, $Command)
if ($Rest) { $arguments += $Rest }
& $node @arguments
exit $LASTEXITCODE
