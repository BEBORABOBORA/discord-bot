# Скачивает Piper и русские голоса (Дмитрий, Ирина, Денис) в .\piper, затем чинит конфиги моделей.
# Запуск: powershell -ExecutionPolicy Bypass -File .\setup-piper.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$piper = Join-Path $root 'piper'
$models = Join-Path $piper 'models'
New-Item -ItemType Directory -Force -Path $models | Out-Null

if (-not (Test-Path (Join-Path $piper 'piper.exe'))) {
  $zip = Join-Path $env:TEMP 'piper_windows_amd64.zip'
  Write-Host 'Скачиваю Piper...'
  curl.exe -L --fail -o $zip 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip'
  $extract = Join-Path $env:TEMP 'piper-extract'
  Remove-Item $extract -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive -Path $zip -DestinationPath $extract -Force
  Copy-Item (Join-Path $extract 'piper\*') -Destination $piper -Recurse -Force
  Remove-Item $extract -Recurse -Force
  Remove-Item $zip -Force
}

$voices = @(
  @{ Name = 'dmitri'; Label = 'Дмитрий'; Path = 'dmitri/medium/ru_RU-dmitri-medium.onnx' },
  @{ Name = 'irina'; Label = 'Ирина'; Path = 'irina/medium/ru_RU-irina-medium.onnx' },
  @{ Name = 'denis'; Label = 'Денис'; Path = 'denis/medium/ru_RU-denis-medium.onnx' }
)
$base = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/ru/ru_RU'
foreach ($v in $voices) {
  $model = Join-Path $models "ru_RU-$($v.Name)-medium.onnx"
  $config = "$model.json"
  $url = "$base/$($v.Path)"
  if (-not (Test-Path $model)) {
    Write-Host "Скачиваю голос $($v.Label) (~63 МБ)..."
    curl.exe -L --fail -o $model $url
  }
  if (-not (Test-Path $config)) {
    curl.exe -L --fail -o $config "$url.json"
  }
}

Push-Location $root
try {
  node .\bot\fix-piper-config.mjs
} finally {
  Pop-Location
}

Write-Host 'Готово. Проверка: node --test tests/tts.test.js'
