$pidFile = Join-Path $PSScriptRoot 'bot.pid'
if (-not (Test-Path $pidFile)) {
    Write-Host 'bot.pid не найден — похоже, бот не запущен.'
    exit 0
}
$procId = (Get-Content $pidFile | Select-Object -First 1).Trim()
if (-not $procId) {
    Write-Host 'bot.pid пустой — нечего останавливать.'
    exit 0
}
try {
    Stop-Process -Id ([int]$procId) -Force -ErrorAction Stop
    Write-Host "Бот остановлен (PID $procId)."
} catch {
    Write-Host "Процесс $procId уже не работает."
}
Remove-Item $pidFile -Force -ErrorAction SilentlyContinue

# whisper-server (whisper.cpp) гасится самим ботом при старте (taskkill), модель ~190 МБ
# грузится быстро, поэтому здесь его отдельно не трогаем.
