<#
  把 marvis-guard 装到 %USERPROFILE%\.config\magpie\ 并注册每小时跑一次的计划任务。
  用法： powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
  卸载： powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
#>
param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$here     = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfg      = Join-Path $env:USERPROFILE '.config\magpie'
$taskName = 'MagpieMarvisNativeGuard'
$files    = 'marvis-guard.ps1', 'marvis-guard-toggle.ps1', 'marvis-guard.cmd'

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host '已移除计划任务。脚本和备份保留在' $cfg -ForegroundColor Yellow
  return
}

New-Item -ItemType Directory -Force -Path $cfg | Out-Null
foreach ($f in $files) {
  Copy-Item -LiteralPath (Join-Path $here $f) -Destination (Join-Path $cfg $f) -Force
}

$guard  = Join-Path $cfg 'marvis-guard.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $guard + '"')
$trigger        = New-ScheduledTaskTrigger -AtLogOn
$trigger.Repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) `
  -RepetitionInterval (New-TimeSpan -Hours 1)).Repetition

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Description '恢复 magpie-marvis 的 native 指纹文件' -Force | Out-Null
Enable-ScheduledTask -TaskName $taskName | Out-Null

Write-Host '首次运行，把当前可用文件存成基线...' -ForegroundColor Cyan
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $guard
$i = Get-ScheduledTaskInfo -TaskName $taskName
Write-Host ('  任务已注册，下次运行: ' + $i.NextRunTime) -ForegroundColor Green
Write-Host ('  日志: ' + (Join-Path $cfg 'marvis-guard.log'))
