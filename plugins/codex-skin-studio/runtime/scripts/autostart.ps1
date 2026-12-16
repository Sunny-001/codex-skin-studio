[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet('install', 'start', 'remove')]
  [string]$Action = 'start'
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding

$stateRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$scriptPath = [System.IO.Path]::GetFullPath($MyInvocation.MyCommand.Path)
$watcherPath = Join-Path $stateRoot 'watcher.mjs'
$lockPath = Join-Path $stateRoot 'watcher.lock.json'
$registryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$registryName = 'CodexSkinStudio'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Write-Result {
  param([Parameter(Mandatory = $true)][object]$Value)
  $Value | ConvertTo-Json -Depth 4 -Compress
}

function Get-NodeRuntime {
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

function Test-WatcherRunning {
  if (-not (Test-Path -LiteralPath $lockPath -PathType Leaf)) { return $false }
  try {
    $lock = Get-Content -LiteralPath $lockPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $process = Get-Process -Id ([int]$lock.pid) -ErrorAction SilentlyContinue
    if (-not $process) { return $false }
    $heartbeat = [datetime]::Parse($lock.heartbeatAt).ToUniversalTime()
    return (([datetime]::UtcNow - $heartbeat).TotalSeconds -lt 15)
  } catch {
    return $false
  }
}

function Start-Watcher {
  if (-not (Test-Path -LiteralPath $watcherPath -PathType Leaf)) {
    throw 'Codex Skin Studio watcher script is missing.'
  }
  if (Test-WatcherRunning) { return $null }
  $node = Get-NodeRuntime
  return Start-Process -FilePath $node -ArgumentList @("`"$watcherPath`"") `
    -WorkingDirectory $stateRoot -WindowStyle Hidden -PassThru
}

try {
  if ($Action -eq 'remove') {
    if (Test-Path -LiteralPath $registryPath) {
      Remove-ItemProperty -LiteralPath $registryPath -Name $registryName -ErrorAction SilentlyContinue
    }
    Write-Result ([ordered]@{ ok = $true; registryRemoved = $true })
    exit 0
  }

  if ($Action -eq 'install') {
    if (-not (Test-Path -LiteralPath $registryPath)) {
      New-Item -Path $registryPath -Force | Out-Null
    }
    $command = "`"$powershell`" -NoProfile -ExecutionPolicy RemoteSigned -WindowStyle Hidden -File `"$scriptPath`""
    Set-ItemProperty -LiteralPath $registryPath -Name $registryName -Value $command
    Write-Result ([ordered]@{ ok = $true; registered = $true; command = $command })
    exit 0
  }

  $watcher = Start-Watcher
  Write-Result ([ordered]@{
    ok = $true
    started = ($null -ne $watcher)
    pid = if ($watcher) { [int]$watcher.Id } else { $null }
  })
} catch {
  Write-Result ([ordered]@{ ok = $false; error = $_.Exception.Message })
  exit 1
}
