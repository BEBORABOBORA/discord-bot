$ErrorActionPreference = 'Stop'

$taskName = 'DiscordChatBot'
$ps1 = Join-Path $PSScriptRoot 'start-hidden.vbs'
if (-not (Test-Path $ps1)) {
    throw "Не найден start-hidden.vbs рядом со скриптом: $PSScriptRoot"
}

$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$action = New-ScheduledTaskAction -Execute $wscript -Argument "`"$ps1`"" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'Discord-бот, который держит соединение и статус онлайн' -Force | Out-Null
Write-Host "Автозапуск установлен: задача '$taskName' при входе в Windows."
Write-Host 'Проверить:  Get-ScheduledTask -TaskName DiscordChatBot'
