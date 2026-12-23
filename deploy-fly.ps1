param(
    [string]$App = 'discord-chat-bot-example',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Fail($msg) {
    Write-Host "ОШИБКА: $msg" -ForegroundColor Red
    exit 1
}

# --- flyctl ---
$fly = (Get-Command flyctl -ErrorAction SilentlyContinue).Source
if (-not $fly) {
    $fly = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\flyctl.exe'
}
if (-not (Test-Path $fly)) {
    Fail 'flyctl не найден. Установи: winget install -e --id Fly-io.flyctl'
}

# Нативные команды пишут в stderr — при ErrorActionPreference=Stop это
# превращается в исключение, поэтому зовём их через обёртку.
function Invoke-Fly {
    param([string[]]$FlyArgs)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $fly @FlyArgs 2>&1 | ForEach-Object { Write-Host $_ }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prev
    return $code
}

# --- .env ---
$envFile = Join-Path $PSScriptRoot '.env'
if (-not (Test-Path $envFile)) { Fail 'нет файла .env' }

$cfg = @{}
foreach ($line in (Get-Content $envFile -Encoding UTF8)) {
    if ($line -match '^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$') {
        $key = $Matches[1]
        $val = $Matches[2].Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        $cfg[$key] = $val
    }
}

foreach ($required in 'DISCORD_TOKEN', 'CHANNEL_ID', 'GROQ_API_KEY') {
    if (-not $cfg[$required]) {
        if ($required -eq 'GROQ_API_KEY') {
            Fail 'в .env нет GROQ_API_KEY. Возьми ключ на https://console.groq.com и добавь строку GROQ_API_KEY=gsk_...'
        }
        Fail "в .env не задан $required"
    }
}

# --- вход в Fly ---
if (-not $DryRun) {
    $code = Invoke-Fly @('auth', 'whoami')
    if ($code -ne 0) {
        Fail "ты не вошёл в Fly.io. Выполни: `"$fly`" auth login"
    }
}

# --- имя приложения в fly.toml ---
$tomlPath = Join-Path $PSScriptRoot 'fly.toml'
$toml = Get-Content $tomlPath -Raw -Encoding UTF8
$toml = [regex]::Replace($toml, '(?m)^app\s*=\s*".*?"', "app = `"$App`"")
if (-not $DryRun) {
    [System.IO.File]::WriteAllText($tomlPath, $toml, [System.Text.UTF8Encoding]::new($false))
}

Write-Host "Приложение: $App" -ForegroundColor Cyan
Write-Host 'Секреты: DISCORD_TOKEN, CHANNEL_ID, GROQ_API_KEY' -ForegroundColor Cyan

if ($DryRun) {
    Write-Host '[dry-run] создание приложения, секретов и деплой пропущены.' -ForegroundColor Yellow
    exit 0
}

Write-Host 'Создаю приложение (если уже есть — пропускаю)...'
$code = Invoke-Fly @('apps', 'create', $App)
if ($code -ne 0) {
    Write-Host 'Приложение уже существует или имя занято — продолжаю.' -ForegroundColor Yellow
}

Write-Host 'Загружаю секреты...'
$code = Invoke-Fly @(
    'secrets', 'set', '--app', $App, '--stage',
    "DISCORD_TOKEN=$($cfg['DISCORD_TOKEN'])",
    "CHANNEL_ID=$($cfg['CHANNEL_ID'])",
    "GROQ_API_KEY=$($cfg['GROQ_API_KEY'])"
)
if ($code -ne 0) { Fail 'не удалось задать секреты (имя приложения занято другим аккаунтом?)' }

# Локальный и облачный бот с одним токеном = двойные ответы
$stopScript = Join-Path $PSScriptRoot 'stop-bot.ps1'
if ((Test-Path (Join-Path $PSScriptRoot 'bot.pid')) -and (Test-Path $stopScript)) {
    Write-Host 'Останавливаю локального бота, чтобы не было двойных ответов...'
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & powershell -ExecutionPolicy Bypass -File $stopScript
    $ErrorActionPreference = $prev
}

Write-Host 'Деплой...' -ForegroundColor Cyan
$code = Invoke-Fly @('deploy', '--app', $App)
if ($code -ne 0) { Fail 'деплой не удался — смотри вывод выше' }

Write-Host ''
Write-Host 'Готово. Проверка:' -ForegroundColor Green
Invoke-Fly @('status', '--app', $App) | Out-Null
Write-Host ''
Write-Host "Логи: `"$fly`" logs --app $App"
