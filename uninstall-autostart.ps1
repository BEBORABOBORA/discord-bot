$taskName = 'DiscordChatBot'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if (-not $task) {
    Write-Host "Задача '$taskName' не найдена — автозапуск и так не установлен."
    exit 0
}
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
Write-Host "Автозапуск удалён: задача '$taskName'."
