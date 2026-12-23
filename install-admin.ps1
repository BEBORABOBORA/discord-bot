$ErrorActionPreference = 'Stop'

$taskName = 'DiscordChatAdmin'
$vbs = Join-Path $PSScriptRoot 'start-admin.vbs'
if (-not (Test-Path $vbs)) {
    throw "Не найден start-admin.vbs в папке проекта: $PSScriptRoot"
}

$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'

# 1. Автозапуск панели при входе в Windows (без окна и без браузера).
$action = New-ScheduledTaskAction -Execute $wscript -Argument "`"$vbs`" --no-open" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'Локальная панель администратора Discord-бота: архив, логи, ошибки, люди' -Force | Out-Null

# 2. Ярлык на рабочем столе.
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'Панель бота.lnk'
$iconSource = Join-Path $PSScriptRoot 'admin\admin.ico'
# Проводник Windows не подхватывает .ico из папки проекта на D:
# (показывает заглушку «документ»), поэтому кладём копию в профиль.
$iconDir = Join-Path $env:LOCALAPPDATA 'DiscordChatAdmin'
$icon = Join-Path $iconDir 'panel.ico'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($lnkPath)
$shortcut.TargetPath = $wscript
$shortcut.Arguments = "`"$vbs`""
$shortcut.WorkingDirectory = $PSScriptRoot
$shortcut.Description = 'Панель администратора: сообщения, логи, ошибки, голосовые, люди'
if (Test-Path $iconSource) {
    New-Item -ItemType Directory -Force -Path $iconDir | Out-Null
    Copy-Item $iconSource $icon -Force
    $shortcut.IconLocation = "$icon,0"
}
$shortcut.Save()

# 3. Запустить сейчас, если панель ещё не отвечает.
$alive = $false
try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 2
    $alive = $response.StatusCode -eq 200
} catch {
    $alive = $false
}

if (-not $alive) {
    Start-ScheduledTask -TaskName $taskName
    Start-Sleep -Seconds 2
    Write-Host 'Панель запущена в фоне.'
} else {
    Write-Host 'Панель уже работает — второй экземпляр не нужен.'
}

Write-Host ''
Write-Host "Автозапуск: задача '$taskName' при входе в Windows."
Write-Host "Ярлык:     $lnkPath"
Write-Host 'Проверка:  Get-ScheduledTask -TaskName DiscordChatAdmin'
Write-Host 'Открыть:   http://127.0.0.1:8787'
