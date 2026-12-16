[CmdletBinding()]
param(
  [Parameter(Position = 0)]
  [ValidateSet('discover', 'status', 'restart', 'verify')]
  [string]$Action = 'discover',
  [ValidateRange(1024, 65535)]
  [int]$Port = 9335,
  [string]$ProfileDir
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding

function Write-Result {
  param([Parameter(Mandatory = $true)][object]$Value)
  $Value | ConvertTo-Json -Depth 5 -Compress
}

function Test-SamePath {
  param([string]$Left, [string]$Right)
  if (-not $Left -or -not $Right) { return $false }
  try {
    return [System.IO.Path]::GetFullPath($Left).TrimEnd('\').Equals(
      [System.IO.Path]::GetFullPath($Right).TrimEnd('\'),
      [System.StringComparison]::OrdinalIgnoreCase
    )
  } catch {
    return $false
  }
}

function Get-CodexInstall {
  $packages = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop | Sort-Object Version -Descending)
  foreach ($package in $packages) {
    if ("$($package.Name)" -ine 'OpenAI.Codex' -or -not $package.InstallLocation -or
        "$($package.SignatureKind)" -ine 'Store' -or [bool]$package.IsDevelopmentMode) {
      continue
    }
    $root = "$($package.InstallLocation)"
    $executable = Join-Path $root 'app\ChatGPT.exe'
    if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { continue }
    try {
      $manifest = Get-AppxPackageManifest -Package $package -ErrorAction Stop
      $applications = @($manifest.Package.Applications.Application | Where-Object {
        "$($_.Executable)".Replace('/', '\') -ieq 'app\ChatGPT.exe'
      })
      if ($applications.Count -ne 1) { continue }
      $applicationId = "$($applications[0].Id)"
      $packageFamilyName = "$($package.PackageFamilyName)"
      if ($applicationId -cnotmatch '^[A-Za-z0-9._-]{1,64}$' -or
          $packageFamilyName -cnotmatch '^[A-Za-z0-9._-]{1,128}$') {
        continue
      }
    } catch {
      continue
    }
    return [pscustomobject]@{
      packageRoot = $root
      executable = $executable
      version = "$($package.Version)"
      packageFullName = "$($package.PackageFullName)"
      packageFamilyName = $packageFamilyName
      applicationId = $applicationId
      appUserModelId = "$packageFamilyName!$applicationId"
      bundledNode = Join-Path $root 'app\resources\cua_node\bin\node.exe'
    }
  }
  throw 'The official OpenAI.Codex Windows Store package was not found.'
}

function Initialize-CodexPackageLauncher {
  if ('CodexSkinStudio.PackageLauncher' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace CodexSkinStudio {
  [Flags]
  internal enum ActivateOptions : uint {
    None = 0
  }

  [ComImport]
  [Guid("2e941141-7f97-4756-ba1d-9decde894a3d")]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IApplicationActivationManager {
    [PreserveSig]
    int ActivateApplication(
      [MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
      [MarshalAs(UnmanagedType.LPWStr)] string arguments,
      ActivateOptions options,
      out uint processId);
  }

  [ComImport]
  [Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c")]
  internal class ApplicationActivationManager {}

  public static class PackageLauncher {
    private static string Quote(string value) {
      if (String.IsNullOrEmpty(value)) return "\"\"";
      if (value.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
      var result = new StringBuilder();
      result.Append('"');
      int backslashes = 0;
      foreach (char character in value) {
        if (character == '\\') {
          backslashes++;
          continue;
        }
        if (character == '"') {
          result.Append('\\', backslashes * 2 + 1);
          result.Append('"');
          backslashes = 0;
          continue;
        }
        if (backslashes > 0) {
          result.Append('\\', backslashes);
          backslashes = 0;
        }
        result.Append(character);
      }
      if (backslashes > 0) result.Append('\\', backslashes * 2);
      result.Append('"');
      return result.ToString();
    }

    public static uint Launch(string appUserModelId, string[] arguments) {
      string argumentLine = String.Empty;
      if (arguments != null) {
        var quoted = new string[arguments.Length];
        for (int index = 0; index < arguments.Length; index++) {
          quoted[index] = Quote(arguments[index]);
        }
        argumentLine = String.Join(" ", quoted);
      }
      var manager = (IApplicationActivationManager)new ApplicationActivationManager();
      try {
        uint processId;
        int result = manager.ActivateApplication(
          appUserModelId,
          argumentLine,
          ActivateOptions.None,
          out processId);
        Marshal.ThrowExceptionForHR(result);
        return processId;
      } finally {
        if (Marshal.IsComObject(manager)) Marshal.FinalReleaseComObject(manager);
      }
    }
  }
}
'@
}

function Start-CodexPackageApplication {
  param(
    [Parameter(Mandatory = $true)][object]$Codex,
    [Parameter(Mandatory = $true)][AllowEmptyCollection()][string[]]$Arguments
  )
  $appUserModelId = "$($Codex.appUserModelId)"
  if ($appUserModelId -cnotmatch '^[A-Za-z0-9._-]{1,128}![A-Za-z0-9._-]{1,64}$') {
    throw 'The registered Codex AppUserModelId is invalid.'
  }
  Initialize-CodexPackageLauncher
  $processId = [CodexSkinStudio.PackageLauncher]::Launch($appUserModelId, $Arguments)
  if ($processId -le 0) {
    throw 'Windows did not return a Codex process ID after package activation.'
  }
  return [int]$processId
}

function Get-ProcessPathSafe {
  param([Parameter(Mandatory = $true)][int]$ProcessId)
  $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if ($null -ne $process) {
    try {
      if ($process.Path) { return "$($process.Path)" }
    } catch {}
  }
  try {
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
    if ($cim.ExecutablePath) { return "$($cim.ExecutablePath)" }
  } catch {}
  return $null
}

function Get-ManagedCodexProcesses {
  param([Parameter(Mandatory = $true)][object]$Codex)
  $ids = @{}
  foreach ($process in @(Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue)) {
    $path = Get-ProcessPathSafe -ProcessId ([int]$process.Id)
    if (Test-SamePath -Left $path -Right $Codex.executable) { $ids[[int]$process.Id] = $true }
  }
  try {
    foreach ($process in @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe'" `
        -ErrorAction Stop)) {
      $path = if ($process.ExecutablePath) {
        "$($process.ExecutablePath)"
      } else {
        Get-ProcessPathSafe -ProcessId ([int]$process.ProcessId)
      }
      if (Test-SamePath -Left $path -Right $Codex.executable) {
        $ids[[int]$process.ProcessId] = $true
      }
    }
  } catch {}
  return @($ids.Keys | Sort-Object | ForEach-Object {
    [pscustomobject]@{ Id = [int]$_; Path = $Codex.executable }
  })
}

function Assert-LoopbackPortOwnedByCodex {
  param([Parameter(Mandatory = $true)][object]$Codex, [int]$CdpPort)
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $CdpPort -ErrorAction Stop)
  if ($listeners.Count -eq 0) { return $false }
  foreach ($listener in $listeners) {
    if ("$($listener.LocalAddress)" -notin @('127.0.0.1', '::1')) { return $false }
    $processPath = Get-ProcessPathSafe -ProcessId ([int]$listener.OwningProcess)
    if (-not $processPath -or
        -not (Test-SamePath -Left $processPath -Right $Codex.executable)) {
      return $false
    }
  }
  return $true
}

try {
  $codex = Get-CodexInstall
  if ($Action -eq 'discover') {
    Write-Result ([ordered]@{
      ok = $true
      packageRoot = $codex.packageRoot
      executable = $codex.executable
      appUserModelId = $codex.appUserModelId
      version = $codex.version
      bundledNode = $codex.bundledNode
      bundledNodeExists = Test-Path -LiteralPath $codex.bundledNode -PathType Leaf
    })
    exit 0
  }
  if ($Action -eq 'status') {
    $existing = @(Get-ManagedCodexProcesses -Codex $codex)
    Write-Result ([ordered]@{
      ok = $true
      running = ($existing.Count -gt 0)
      processCount = $existing.Count
      pids = @($existing | ForEach-Object { [int]$_.Id })
    })
    exit 0
  }
  if ($Action -eq 'verify') {
    $version = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 3 `
      -MaximumRedirection 0 -ErrorAction Stop
    if (-not $version.webSocketDebuggerUrl) { throw 'CDP endpoint did not return a browser identity.' }
    if (-not (Assert-LoopbackPortOwnedByCodex -Codex $codex -CdpPort $Port)) {
      throw "Port $Port is not owned by the verified official Codex executable."
    }
    $targets = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/list" -TimeoutSec 3 `
      -MaximumRedirection 0 -ErrorAction Stop
    $hasAppTarget = $false
    foreach ($target in @($targets)) {
      if ("$($target.type)" -eq 'page' -and "$($target.url)" -match '^app://') {
        $hasAppTarget = $true
        break
      }
    }
    if (-not $hasAppTarget) {
      throw 'The verified Codex CDP endpoint has no application page target.'
    }
    Write-Result ([ordered]@{
      ok = $true
      verified = $true
      port = $Port
      executable = $codex.executable
      appUserModelId = $codex.appUserModelId
      version = $codex.version
    })
    exit 0
  }

  $stateRoot = if ($env:CODEX_SKIN_STUDIO_STATE) {
    [System.IO.Path]::GetFullPath($env:CODEX_SKIN_STUDIO_STATE)
  } else {
    Join-Path $env:LOCALAPPDATA 'CodexSkinStudio'
  }
  $managedProfile = Join-Path $stateRoot 'cdp-profile'
  if (-not $ProfileDir) {
    $ProfileDir = $managedProfile
  } else {
    $ProfileDir = [System.IO.Path]::GetFullPath($ProfileDir)
    $allowedRoot = [System.IO.Path]::GetFullPath($stateRoot).TrimEnd('\') + '\'
    if (-not $ProfileDir.StartsWith($allowedRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
      throw 'ProfileDir must remain inside the Codex Skin Studio state directory.'
    }
  }
  New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null

  $existing = @(Get-ManagedCodexProcesses -Codex $codex)
  if ($existing.Count -gt 0) {
    foreach ($item in $existing) {
      try { [void](Get-Process -Id ([int]$item.Id) -ErrorAction Stop).CloseMainWindow() } catch {}
    }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-ManagedCodexProcesses -Codex $codex).Count -gt 0 -and (Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds 250
    }
    $remaining = @(Get-ManagedCodexProcesses -Codex $codex)
    if ($remaining.Count -gt 0) {
      foreach ($item in $remaining) {
        $currentPath = Get-ProcessPathSafe -ProcessId ([int]$item.Id)
        if (Test-SamePath -Left $currentPath -Right $codex.executable) {
          Stop-Process -Id ([int]$item.Id) -Force -ErrorAction SilentlyContinue
        }
      }
      Start-Sleep -Milliseconds 600
    }
    if ((Get-ManagedCodexProcesses -Codex $codex).Count -gt 0) {
      throw 'Codex could not be closed safely for the managed restart.'
    }
  }

  $startedProcessId = Start-CodexPackageApplication -Codex $codex -Arguments @(
    '--remote-debugging-address=127.0.0.1',
    "--remote-debugging-port=$Port",
    "--user-data-dir=$ProfileDir"
  )

  $endpointDeadline = (Get-Date).AddSeconds(45)
  $endpoint = $null
  while ((Get-Date) -lt $endpointDeadline) {
    try {
      $endpoint = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json/version" -TimeoutSec 2 `
        -MaximumRedirection 0 -ErrorAction Stop
      if ($endpoint -and $endpoint.webSocketDebuggerUrl) { break }
    } catch {
      $endpoint = $null
    }
    Start-Sleep -Milliseconds 400
  }
  if ($null -eq $endpoint) {
    throw "Codex did not expose a loopback CDP endpoint on port $Port within 45 seconds."
  }
  if (-not (Assert-LoopbackPortOwnedByCodex -Codex $codex -CdpPort $Port)) {
    throw "Port $Port is not owned by the verified official Codex executable."
  }

  Write-Result ([ordered]@{
    ok = $true
    pid = $startedProcessId
    port = $Port
    profileDir = $ProfileDir
    executable = $codex.executable
    appUserModelId = $codex.appUserModelId
    version = $codex.version
  })
} catch {
  Write-Result ([ordered]@{
    ok = $false
    error = $_.Exception.Message
  })
  exit 1
}
