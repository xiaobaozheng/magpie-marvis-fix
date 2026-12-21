param([string]$Action = 'menu')

$ErrorActionPreference = 'Stop'
$cfg      = Join-Path (Join-Path $env:USERPROFILE '.config') 'magpie'
$guard    = Join-Path $cfg 'marvis-guard.ps1'
$log      = Join-Path $cfg 'marvis-guard.log'
$taskName = 'MagpieMarvisNativeGuard'

function L($m) {
  $line = ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss')) + '  [ctl] ' + $m
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}

function Get-State {
  $t = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if (-not $t) { return 'missing' }
  if ($t.State -eq 'Disabled') { return 'off' }
  return 'on'
}

function Show-State {
  $s = Get-State
  if ($s -eq 'on') {
    Write-Host '  守护状态: 已开启 (每小时一次)' -ForegroundColor Green
  } elseif ($s -eq 'off') {
    Write-Host '  守护状态: 已关闭' -ForegroundColor Yellow
  } else {
    Write-Host '  守护状态: 未安装' -ForegroundColor Red
    return
  }
  $i = Get-ScheduledTaskInfo -TaskName $taskName
  Write-Host ('  上次运行: ' + $i.LastRunTime + '   结果: ' + $i.LastTaskResult)
  Write-Host ('  下次运行: ' + $i.NextRunTime)
}

function Do-On {
  Enable-ScheduledTask -TaskName $taskName | Out-Null
  L 'enabled'
  Write-Host '  已开启。' -ForegroundColor Green
}

function Do-Off {
  Disable-ScheduledTask -TaskName $taskName | Out-Null
  L 'disabled'
  Write-Host '  已关闭，不会自动检查。' -ForegroundColor Yellow
}

function Do-Run {
  Write-Host '  正在运行一次...' -ForegroundColor Cyan
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $guard
  Start-Sleep -Milliseconds 800
  $i = Get-ScheduledTaskInfo -TaskName $taskName -ErrorAction SilentlyContinue
  if (Test-Path $log) { Get-Content -LiteralPath $log -Tail 4 | ForEach-Object { Write-Host ('  ' + $_) } }
  if ($i) { Write-Host ('  任务结果码: ' + $i.LastTaskResult) }
}

if ($Action -eq 'menu' -or $Action -eq '') {
  while ($true) {
    Write-Host ''
    Write-Host '=== Marvis 指纹守护 ===' -ForegroundColor Cyan
    Show-State
    Write-Host ''
    Write-Host '  1) 开启    2) 关闭    3) 立即运行一次    0) 退出'
    $c = Read-Host '  选择'
    switch ($c.Trim()) {
      '1' { Do-On }
      '2' { Do-Off }
      '3' { Do-Run }
      '0' { return }
      default { Write-Host '  没这个选项。' -ForegroundColor Red }
    }
  }
}

switch ($Action.ToLower()) {
  'on'     { Do-On; Show-State }
  'off'    { Do-Off; Show-State }
  'run'    { Do-Run }
  'status' { Show-State }
  default  { Write-Host ('未知操作: ' + $Action + ' (可用: on / off / run / status)') }
}
