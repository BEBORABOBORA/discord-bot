# Скачивает whisper.cpp и модель ggml-small-q5_1 в .\whisper.
# По умолчанию ставит лёгкую CPU-сборку; с -Cuda — CUDA-сборку (~735 МБ) для NVIDIA GPU.
# Бинарники кладутся в whisper\bin-cuda\Release — этот путь ждёт bot/listen.js.
# Запуск: powershell -ExecutionPolicy Bypass -File .\setup-whisper.ps1
# CUDA:   powershell -ExecutionPolicy Bypass -File .\setup-whisper.ps1 -Cuda
param(
  [switch]$Cuda,
  [string]$Release = 'b5907',
  [string]$CudaVersion = '12.4.0'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$whisper = Join-Path $root 'whisper'
$models = Join-Path $whisper 'models'
$releaseDir = Join-Path $whisper 'bin-cuda\Release'
New-Item -ItemType Directory -Force -Path $models, $releaseDir | Out-Null

$server = Join-Path $releaseDir 'whisper-server.exe'
if (-not (Test-Path $server)) {
  $asset = if ($Cuda) { "whisper-bin-win-cuda-$CudaVersion-x64.zip" } else { 'whisper-bin-x64.zip' }
  $url = "https://github.com/ggml-org/whisper.cpp/releases/download/$Release/$asset"
  $zip = Join-Path $env:TEMP "whisper-$Release-$asset"
  $extract = Join-Path $env:TEMP 'whisper-extract'

  Write-Host "Скачиваю whisper.cpp ($asset)..."
  curl.exe -L --fail -o $zip $url
  if ($LASTEXITCODE -ne 0) { throw "Не удалось скачать $url" }

  Remove-Item $extract -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive -Path $zip -DestinationPath $extract -Force
  $found = Get-ChildItem -Path $extract -Recurse -Filter 'whisper-server.exe' | Select-Object -First 1
  if (-not $found) { throw 'В скачанном архиве не найден whisper-server.exe' }

  Copy-Item (Join-Path $found.Directory.FullName '*') -Destination $releaseDir -Recurse -Force
  Remove-Item $extract -Recurse -Force
  Remove-Item $zip -Force
}

$model = Join-Path $models 'ggml-small-q5_1.bin'
if (-not (Test-Path $model)) {
  $modelUrl = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin'
  $part = "$model.part"
  Write-Host 'Скачиваю модель ggml-small-q5_1.bin (~181 МБ)...'
  curl.exe -L --fail -o $part $modelUrl
  if ($LASTEXITCODE -ne 0) {
    Remove-Item $part -Force -ErrorAction SilentlyContinue
    throw "Не удалось скачать $modelUrl"
  }
  Move-Item -Path $part -Destination $model -Force
}

Write-Host 'Готово. Whisper установлен в .\whisper.'
Write-Host 'Проверка: npm start — в bot.log появится «whisper-server поднялся».'
