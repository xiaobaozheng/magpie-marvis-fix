$ErrorActionPreference = 'SilentlyContinue'
$root = Join-Path $env:USERPROFILE '.config\magpie'
$bk   = Join-Path $root 'marvis-native-backup'
$nm   = Join-Path $root 'plugins\node_modules'
$log  = Join-Path $root 'marvis-guard.log'
$keep = 'qimei36.txt'
$files = 'beacon_napi.node','qimei.dll','beacon_sdk.dll','beacon_wrapper.dll'

function L($m) { Add-Content -LiteralPath $log -Value (((Get-Date).ToString('yyyy-MM-dd HH:mm:ss')) + '  ' + $m) -Encoding UTF8 }

function Test-NativeDir($dir) {
  if (-not $dir -or -not (Test-Path -LiteralPath $dir -PathType Container)) { return $false }
  foreach ($f in $files) {
    $p = Join-Path $dir $f
    if (-not (Test-Path -LiteralPath $p -PathType Leaf) -or (Get-Item -LiteralPath $p).Length -le 0) { return $false }
  }
  return $true
}

function Test-NonEmptyFile($path) {
  return (Test-Path -LiteralPath $path -PathType Leaf) -and ((Get-Item -LiteralPath $path).Length -gt 0)
}

function Get-NativeDirsUnderApplication($app) {
  if (-not $app -or -not (Test-Path -LiteralPath $app -PathType Container)) { return @() }
  $out = @()
  Get-ChildItem -LiteralPath $app -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    $d = Join-Path $_.FullName 'win32-native'
    if (Test-NativeDir $d) { $out += $d }
  }
  return $out
}

function Add-InstallPathCandidate($raw) {
  $out = @()
  if (-not $raw) { return $out }
  $first = $raw.Trim()
  $quoted = $first -match '^"([^"]+)"'
  if ($quoted) {
    $value = $Matches[1]
  } else {
    $value = $first -replace ',\s*-?\d+$', ''
    $exe = $value -match '^(.*?\.exe)(\s|$)'
    if ($exe) { $value = $Matches[1] }
  }
  if (-not $value -or -not (Test-Path -LiteralPath $value)) { return $out }
  $current = if (Test-Path -LiteralPath $value -PathType Leaf) { Split-Path -Parent $value } else { $value }
  for ($i = 0; $i -lt 6; $i++) {
    if ((Split-Path -Leaf $current) -ieq 'win32-native' -and (Test-NativeDir $current)) { $out += $current }
    $app = if ((Split-Path -Leaf $current) -ieq 'application') { $current } else { Join-Path $current 'Application' }
    $out += Get-NativeDirsUnderApplication $app
    $parent = Split-Path -Parent $current
    if ($parent -eq $current) { break }
    $current = $parent
  }
  return $out
}

function Get-RegistryCandidateDirs {
  $out = @()
  $tencentKeys = @('SOFTWARE\Tencent\Marvis', 'SOFTWARE\WOW6432Node\Tencent\Marvis')
  $uninstallRoots = @('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')
  foreach ($hive in @('HKLM:\', 'HKCU:\')) {
    foreach ($key in $tencentKeys) {
      $full = Join-Path $hive $key
      $v = (Get-ItemProperty -LiteralPath $full -Name InstallPath -ErrorAction SilentlyContinue).InstallPath
      if ($v) { $out += Add-InstallPathCandidate $v }
    }
    foreach ($root in $uninstallRoots) {
      $rootPath = Join-Path $hive $root
      Get-ChildItem -LiteralPath $rootPath -ErrorAction SilentlyContinue | ForEach-Object {
        $entry = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
        if ($entry.DisplayName -match 'Marvis') {
          foreach ($prop in @('InstallLocation', 'DisplayIcon', 'UninstallString')) {
            $v = $entry.$prop
            if ($v) { $out += Add-InstallPathCandidate $v }
          }
        }
      }
    }
  }
  return $out
}

function Get-ShortcutCandidateDirs {
  $out = @()
  try {
    $ws = New-Object -ComObject WScript.Shell
    $dirs = @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", "$env:USERPROFILE\Desktop", "$env:PUBLIC\Desktop")
    Get-ChildItem -LiteralPath $dirs -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
      $s = $ws.CreateShortcut($_.FullName)
      if ($s.TargetPath -match 'Marvis.*\\.exe$') { $out += Add-InstallPathCandidate $s.TargetPath }
    }
    [System.Runtime.Interopservices.Marshal]::ReleaseComObject($ws) | Out-Null
  } catch {
  }
  return $out
}

function Get-StandardCandidateDirs {
  $out = @()
  $bases = @()
  foreach ($envName in @('ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'LOCALAPPDATA')) {
    if ($env[$envName]) { $bases += $env[$envName] }
  }
  for ($code = 67; $code -le 90; $code++) {
    $root = "$( [char]$code ):\"; if (Test-Path -LiteralPath $root) { $bases += (Join-Path $root 'Program Files'); $bases += (Join-Path $root 'Program Files (x86)') }
  }
  $suffixes = @((Join-Path 'Tencent' 'Marvis'), (Join-Path 'Programs' 'Marvis'), 'Marvis')
  foreach ($base in ($bases | Select-Object -Unique)) {
    foreach ($suffix in $suffixes) { $out += Add-InstallPathCandidate (Join-Path $base $suffix) }
  }
  return $out
}

function Get-ClientNativeDirs {
  $out = @()
  $out += Add-InstallPathCandidate $env:MARVIS_HOME
  $out += Get-RegistryCandidateDirs
  $out += Get-ShortcutCandidateDirs
  $out += Get-StandardCandidateDirs
  return @($out | Select-Object -Unique | Where-Object { Test-NativeDir $_ })
}

if (-not (Test-Path $nm)) { exit }
if (-not (Test-Path $bk)) { New-Item -ItemType Directory -Path $bk | Out-Null; L 'created backup dir' }

$n = 0; $b = 0
$src = ''
$clientDirs = @(Get-ClientNativeDirs)
if ($clientDirs.Count -gt 0) { $src = $clientDirs[0] }
foreach ($pkg in (Get-ChildItem -LiteralPath $nm -Directory | Where-Object { $_.Name -like 'magpie-marvis*' })) {
  $nat = Join-Path $pkg.FullName 'native'
  if ($pkg.Name -ne 'magpie-marvis' -and -not (Test-Path $nat)) { continue }
  if (-not (Test-Path $nat)) { New-Item -ItemType Directory -Path $nat | Out-Null; L ('mkdir ' + $nat) }
  foreach ($f in $files) {
    $d = Join-Path $nat $f
    $s = Join-Path $bk $f
    $dOk = (Test-Path $d) -and ((Get-Item $d).Length -gt 0)
    $sOk = (Test-Path $s) -and ((Get-Item $s).Length -gt 0)
    if (-not $dOk) {
      if ($sOk) {
        Copy-Item -LiteralPath $s -Destination $d -Force
        if (Test-NonEmptyFile $d) { $n++; L ('RESTORED ' + $f + ' -> ' + $pkg.Name) } else { L ('RESTORE_FAILED ' + $f + ' -> ' + $pkg.Name) }
      } elseif ($src) {
        Copy-Item -LiteralPath (Join-Path $src $f) -Destination $d -Force
        if (Test-NonEmptyFile $d) { $n++; L ('RESTORED ' + $f + ' <- ' + $src) } else { L ('RESTORE_FAILED ' + $f + ' <- ' + $src) }
      } else {
        L ('MISSING ' + $f + ' -> ' + $pkg.Name)
      }
    }
    if ((Test-Path -LiteralPath $d -PathType Leaf) -and ((Get-Item -LiteralPath $d).Length -gt 0) -and -not $sOk) {
      Copy-Item -LiteralPath $d -Destination $s -Force; $b++; L ('BACKUP ' + $f + ' <- ' + $pkg.Name)
    }
  }
}

if ($n -gt 0) {
  $entry = Join-Path $nm 'magpie-marvis'
  $bun = Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.cache\magpie\bun') -Recurse -Filter 'magpie-bun.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($bun -and (Test-Path $entry)) {
    Push-Location $entry
    $out = (& $bun.FullName -e "import {fingerprintStatus} from './src/marvis/fingerprint.mjs'; const s = fingerprintStatus(); console.log('verify ' + s.backend + ' len=' + s.qimei36Length + ' native=' + s.native + (s.error ? ' err=' + s.error : ''))" 2>&1 | Out-String).Trim()
    Pop-Location
    L $out
  }
}
foreach ($pkg in (Get-ChildItem -LiteralPath $nm -Directory | Where-Object { $_.Name -eq 'magpie-marvis' })) {
  $d = Join-Path (Join-Path $pkg.FullName 'native') $keep
  $s = Join-Path $bk $keep
  if ((Test-Path $d) -and -not (Test-Path $s)) { Copy-Item -LiteralPath $d -Destination $s -Force; L ('BACKUP ' + $keep) }
}
if ($n -gt 0 -or $b -gt 0) { L ('done restored=' + $n + ' backed=' + $b) }
