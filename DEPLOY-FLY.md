# Деплой на Fly.io

Бот в облаке работает **без локального Whisper**: на Fly нет GPU, поэтому распознавание идёт через **Groq** (`whisper-large-v3-turbo`). Команды, звуковая панель, заход в войс и dead chat работают как обычно.

> В облако не попадают `.env`, `participants.json`, `triggers.json`, `birthdays.json`, `voice-log.jsonl`, папка `eblani/` и локальные бинарники. Контейнер эфемерный: runtime-состояние сбрасывается при перезапуске.

## Что нужно

1. Аккаунт Fly.io — https://fly.io/app/sign-up (скорее всего попросят карту).
2. Ключ Groq — https://console.groq.com → **API Keys** → **Create API Key**. Ключ начинается с `gsk_`.
3. `flyctl` на компьютере:

```powershell
winget install -e --id Fly-io.flyctl
```

После установки открой новое окно PowerShell и проверь:

```powershell
fly version
```

## Быстрый путь: один скрипт

Добавь ключ Groq в `.env` рядом с проектом:

```ini
STT_PROVIDER=groq
GROQ_API_KEY=gsk_твой_ключ
```

Затем из папки проекта:

```powershell
fly auth login
powershell -ExecutionPolicy Bypass -File .\deploy-fly.ps1 -App твоё-уникальное-имя
```

Скрипт сам пропишет имя в `fly.toml`, создаст приложение, загрузит секреты из `.env` и задеплоит. Проверить без изменений: добавь `-DryRun`.

Дальше — раздел «Вручную», если хочешь делать по шагам.

## Вручную

### 1. Останови локального бота

Нельзя, чтобы локальный и облачный бот работали одновременно с одним токеном — будут двойные ответы.

```powershell
powershell -ExecutionPolicy Bypass -File .\stop-bot.ps1
```

### 2. Выбери уникальное имя приложения

Имя `discord-chat-bot-example` из `fly.toml` почти наверняка занято. Придумай своё, например `my-discord-chat-bot-12345`, и поменяй его в `fly.toml`:

```toml
app = "my-discord-chat-bot-12345"
```

Регион можно оставить `ams` (Амстердам) или поменять на `fra` (Франкфурт) / `waw` (Варшава).

### 3. Войди и создай приложение

```powershell
fly auth login
fly apps create my-discord-chat-bot-12345
```

### 4. Задай секреты

Токен и ключ не попадают в образ и в git — они хранятся как secrets Fly.

```powershell
fly secrets set DISCORD_TOKEN="твой_токен" CHANNEL_ID="123456789012345678" GROQ_API_KEY="gsk_..."
```

`STATUS_TEXT` и `STT_PROVIDER=groq` уже заданы в `fly.toml`.

### 5. Задеплой

```powershell
fly deploy
```

Первый деплой занимает несколько минут: собирается образ, ставятся зависимости.

### 6. Проверь

```powershell
fly status
fly logs
```

В логах должно быть:

```
Онлайн: <имя бота>
STT: Groq (whisper-large-v3-turbo)
```

Бот появится онлайн в Discord. Зайди в войс — он подтянется. Расшифровка пишется в канал из `CHANNEL_ID`.

## Если что-то не так

| Симптом | Что делать |
|---|---|
| `Cannot perform IP discovery - socket closed` | Fly не пропускает UDP в этом регионе. Попробуй другой `primary_region` или VPS |
| Бот не в войсе | Проверь право **Connect** у бота |
| Нет расшифровки | Проверь `GROQ_API_KEY` и лимиты Groq; `fly logs` покажет ошибку |
| `app already exists` | Имя занято — поменяй `app` в `fly.toml` |
| Двойные ответы | Где-то ещё запущен локальный бот — останови его |
| Бот офлайн | `fly status`; если машина остановлена — `fly machines list` и `fly machines start <id>` |

## Важно

- Контейнер эфемерный: `last-activity.json`, `voice-state.json`, `bot.pid` сбрасываются при перезапуске. Это нормально: dead chat начинает отсчёт заново, расшифровка включается по умолчанию.
- Локальный Whisper в образ **не входит** — папка `whisper/` исключена через `.dockerignore`.
- Стоимость: маленькая машина `shared-cpu-1x` / 512 МБ — ориентировочно несколько долларов в месяц, проверь актуальные цены на fly.io.
- Удалить облачного бота: `fly apps destroy my-discord-chat-bot-12345`.
- Вернуться к локальной версии: запусти `start.bat` (или перезагрузись — сработает автозапуск), предварительно удалив облако.
