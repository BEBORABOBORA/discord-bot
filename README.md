# Discord-бот «чат»

[English version →](README.en.md)

Discord-бот для дружеского сервера: живёт в текстовом канале и в голосовом войсе, общается с помощью ИИ, расшифровывает речь, озвучивает ответы, играет звуки из папки `eblani/`, ведёт статистику и развлекает чат командами.

Токены и ключи хранятся только в `.env`; личные данные и тяжёлые бинарники в репозиторий не попадают.

## Возможности

- **ИИ-собеседник** — отвечает в чате, когда к нему обращаются по имени или реплаем; видит картинки, помнит последние сообщения и фразы из войса, поддерживает несколько OpenAI-совместимых провайдеров с гонкой и фоллбеком.
- **Голосовой канал** — автовход при появлении людей, приветствия/прощания, расшифровка речи через whisper.cpp или Groq, статистика войса, ИИ-итоги, TTS-озвучка (Piper + опционально Fish Audio), звуковая панель, ротация звуков, триггеры на ключевые слова, автомемы и ручные мемы.
- **Чат и развлечения** — напоминания (разовые и ежедневные), дни рождения, цитатник, опросы с кнопками, дайджесты чата, генерация картинок, погода, курсы валют, TCP-пинг, предсказания, гороскопы, монетка, кубик и выбор из вариантов.
- **Люди и архив** — экспорт истории канала в JSONL, живой архив сообщений/правок/удалений, профили участников, команды `!люди` и `!кто`.
- **Локальная админ-панель** — управление голосом, TTS, звуками, мемами, автовходом и режимами «цундере»/«фембой» на `http://127.0.0.1:8787`.
- **Автоматизации** — dead chat после 8 часов тишины, страж реакций, анонсы дней рождения, запись войс-статистики.

## Стек

- **Node.js 22+** (ESM, `"type": "module"`)
- `discord.js` v14, `@discordjs/voice`, `@snazzah/davey`, `libsodium-wrappers`, `opusscript`, `ffmpeg-static`, `prism-media`
- **STT:** локальный [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`whisper-server.exe`, модель `ggml-small-q5_1`) или облако Groq
- **TTS:** локальный [Piper](https://github.com/rhasspy/piper) с русскими голосами; опционально Fish Audio
- **Тесты:** встроенный `node --test` (запуск: `npm test`)

## Структура проекта

| Путь | Назначение |
|------|------------|
| `bot/bot.js` | Основная логика бота: Discord, команды, войс, реакции, ИИ, автоматизации |
| `bot/ai.js` | Промпт, память и клиент OpenAI-совместимого API |
| `bot/env.js` | Чтение `.env` и настройка AI-провайдеров |
| `bot/listen.js` | Запуск `whisper-server`, запись голоса, Groq STT |
| `bot/tts.js` | Озвучка: Fish Audio и локальный Piper |
| `bot/send.js`, `bot/check.js`, `bot/export.js`, `bot/archive.js` | Отправка сообщений, проверка токена, экспорт и живой архив |
| `bot/participants.js`, `bot/profiles.js` | Профили участников и их сборка по истории |
| `bot/transcribe-voices.js` | Расшифровка голосовых из архива через whisper-server |
| `bot/voicefx.js`, `bot/rotation.js`, `bot/memes*.js` | Триггеры, ротация звуков, мемы |
| `bot/utilities.js`, `bot/fun.js`, `bot/reminders.js`, `bot/birthdays.js`, `bot/quotes.js`, `bot/polls.js`, `bot/digest.js` | Полезные команды и развлечения |
| `admin/` | Локальная панель администратора |
| `tests/` | Автотесты (`npm test`) |
| `setup-whisper.ps1` | Скачивает whisper.cpp и модель в `whisper/` |
| `setup-piper.ps1` | Скачивает Piper и русские голоса в `piper/` |
| `install-autostart.ps1`, `install-admin.ps1`, `stop-bot.ps1` | Автозапуск бота/панели и остановка (Windows) |
| `start.bat`, `start-hidden.vbs`, `start-admin.vbs` | Запуск бота и панели |
| `Dockerfile`, `fly.toml`, `deploy-fly.ps1`, `DEPLOY-FLY.md` | Деплой на Fly.io (STT через Groq) |
| `.env.example` | Шаблон настроек; скопируй в `.env` |

Не коммитятся (см. `.gitignore`): `.env`, `node_modules/`, `whisper/`, `piper/`, `eblani/`, `exports/`, `tmp/`, логи, runtime-состояние, `participants.json`, `birthdays.json`, `triggers.json`, `voice-log.jsonl`, `bot/ai.js.backup`, `docs/superpowers/`.

## Установка

### 1. Требования

- Windows 10/11 x64 — основной сценарий для локального войса и PowerShell-скриптов (на Linux/macOS код тоже запускается, но готовые setup-скрипты рассчитаны на Windows).
- [Node.js 22 LTS](https://nodejs.org/) или новее.
- Аккаунт Discord и доступ к [Discord Developer Portal](https://discord.com/developers/applications).

```powershell
git clone https://github.com/BEBORABOBORA/discord-bot.git
cd discord-bot
npm install
```

### 2. Создай приложение и бота в Discord

1. Открой https://discord.com/developers/applications → **New Application**.
2. Перейди в **Bot** → **Reset Token** → скопируй токен в `.env` (позже токен можно перевыпустить).
3. Включи **Privileged Gateway Intents** → **Message Content Intent**.
4. Пригласи бота на сервер: **OAuth2 → URL Generator**, scopes `bot`, permissions: `View Channels`, `Send Messages`, `Read Message History`, `Attach Files`, `Connect`, `Speak` (для реакций и опросов при необходимости добавь `Add Reactions`, `Embed Links`). Либо запусти `npm run check` — он покажет готовую ссылку-приглашение.

### 3. Получи `CHANNEL_ID`

В Discord включи **Настройки → Дополнительно → Режим разработчика**, затем правый клик по нужному текстовому каналу → **Копировать ID**.

`npm run check` проверит токен, покажет серверы и ID каналов.

### 4. Создай `.env`

```powershell
Copy-Item .env.example .env
```

Заполни минимум:

```ini
DISCORD_TOKEN=твой_токен_бота
CHANNEL_ID=123456789012345678
STATUS_TEXT=в чат
```

Остальные ключи — по желанию, см. раздел «Настройка».

### 5. Установи Whisper (локальное распознавание речи)

Нужен, если `STT_PROVIDER=local` (по умолчанию). Скрипт скачивает whisper.cpp и модель `ggml-small-q5_1` (~181 МБ):

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-whisper.ps1
```

- По умолчанию ставится лёгкая CPU-сборка — работает без видеокарты.
- Для NVIDIA GPU: `.\setup-whisper.ps1 -Cuda` (скачает CUDA-сборку, ~735 МБ).
- Бинарники кладутся в `whisper\bin-cuda\Release`, модель — в `whisper\models\ggml-small-q5_1.bin`. Именно эти пути ждёт `bot/listen.js`.

**Альтернатива без локального Whisper:** задай в `.env`

```ini
STT_PROVIDER=groq
GROQ_API_KEY=твой_ключ_groq
```

Ключ Groq: https://console.groq.com → **API Keys**. Модель по умолчанию — `whisper-large-v3-turbo`.

### 6. Установи Piper и голоса (локальная озвучка)

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-piper.ps1
```

Скрипт скачает Piper и русские голоса Дмитрий, Ирина и Денис (~63 МБ каждый) в `piper/`, затем поправит конфиги моделей. Проверка: `node --test tests/tts.test.js`.

Опционально можно добавить `FISH_API_KEY` (https://fish.audio/) — тогда режимы «цундере» и «фембой» озвучиваются голосами Fish Audio, а при ошибке или без ключа бот откатывается на Piper.

### 7. Запуск

```powershell
npm run check   # проверить токен и каналы
npm start       # запустить бота (лог пишется в bot.log)
```

В логе появится `Онлайн: ...`, `Канал: #...`, а при локальном STT — сообщение о запуске `whisper-server`. Остановить бота: `Ctrl+C` или `powershell -ExecutionPolicy Bypass -File .\stop-bot.ps1`.

Проверь бота в Discord командой `!ping` или `!help`.

### 8. Автозапуск и админ-панель (Windows, опционально)

```powershell
powershell -ExecutionPolicy Bypass -File .\install-autostart.ps1
powershell -ExecutionPolicy Bypass -File .\install-admin.ps1
```

- `install-autostart.ps1` создаёт задачу планировщика `DiscordChatBot` (запуск через `start-hidden.vbs` при входе в Windows). Удалить: `uninstall-autostart.ps1`.
- `install-admin.ps1` создаёт задачу `DiscordChatAdmin` и ярлык на рабочем столе; панель доступна на `http://127.0.0.1:8787`, только с этого компьютера.

Без установки задач панель запускается командой `npm run admin` (или `npm run admin -- --port 8788 --no-open`).

## Настройка

Все параметры читаются из `.env` (см. `.env.example`). Ключи никогда не попадают в код и репозиторий.

### Основные переменные

| Переменная | Обязательна | Описание |
|---|---|---|
| `DISCORD_TOKEN` | да | Токен бота из Discord Developer Portal → Bot → Reset Token |
| `CHANNEL_ID` | да | ID текстового канала, где работает бот |
| `STATUS_TEXT` | нет | Текст статуса «Смотрит: …», по умолчанию `в чат` |
| `STT_PROVIDER` | нет | `local` (whisper.cpp) или `groq` (облако) |
| `GROQ_API_KEY` | для Groq | Ключ https://console.groq.com |
| `GROQ_MODEL` | нет | Модель Groq, по умолчанию `whisper-large-v3-turbo` |
| `AI_ENABLED` | нет | `false` полностью отключает ИИ-ответы и команды с ИИ |
| `AI_BASE_URL` | нет | Базовый URL OpenAI-совместимого API |
| `AI_API_KEY` | да для AI | Ключ провайдера (например, Pollinations) |
| `AI_MODEL` | нет | Основная модель |
| `AI_FALLBACK_MODEL` | нет | Модель, которую бот просит при ошибке `400/404` |
| `AI_KEYLESS` | нет | `true` для провайдера без ключа (по умолчанию включается сам для Pollinations) |
| `AI_COOLDOWN_MIN` | нет | Пауза после серии ошибок, по умолчанию 5 минут |
| `AI_BACKUP_*` … `AI_BACKUP10_*` | нет | Дополнительные провайдеры: `_BASE_URL`, `_API_KEY`, `_MODEL`, `_KEYLESS` |
| `AI_VISION_BASE_URL`, `AI_VISION_MODEL`, `AI_VISION_API_KEY`, `AI_VISION_KEYLESS` | нет | Отдельный провайдер для распознавания картинок |
| `FISH_API_KEY`, `FISH_TTS_MODEL` | нет | Голоса Fish Audio; без них используется Piper |
| `ADMIN_PORT` | нет | Порт локальной админ-панели, по умолчанию 8787 |

### Где взять ключи

- **Discord token** — https://discord.com/developers/applications → твоё приложение → **Bot → Reset Token**. Если токен утёк, перевыпусти его там же.
- **Pollinations (ИИ и зрение)** — https://enter.pollinations.ai. В `.env.example` указан шлюз `https://gen.pollinations.ai/v1`; в `AI_MODEL` / `AI_FALLBACK_MODEL` подставь любую доступную модель, например популярные `gpt-4o-mini` или `llama-3.3-70b-instruct`.
- **Groq (облачный STT)** — https://console.groq.com → **API Keys**. Нужен только при `STT_PROVIDER=groq`; в `GROQ_MODEL` можно указать любую модель распознавания речи, например `whisper-large-v3-turbo`.
- **Fish Audio (опционально)** — https://fish.audio/; в `FISH_TTS_MODEL` можно оставить модель по умолчанию. При ошибке Fish бот мгновенно озвучивает ответ через Piper.
- **Z.ai (опционально)** — https://z.ai/manage-apikey/apikey-list, бесплатные модели для текста и зрения (например, семейства GLM-4 / GLM-4V); подключи через `AI_BACKUP4_*` / `AI_VISION_*`.
- **Cloudflare Workers AI (опционально)** — https://dash.cloudflare.com/: Account ID и API-токен с доступом Workers AI; подключи через `AI_BACKUP3_*`.

### Другой AI-провайдер

Подойдёт любой OpenAI-совместимый endpoint (Ollama, LM Studio, OpenRouter, SambaNova и т.п.):

```ini
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_API_KEY=ollama
AI_MODEL=qwen2.5:3b-instruct
AI_FALLBACK_MODEL=
AI_KEYLESS=false
```

Если в основном провайдере ошибка авторизации/сети, бот не зависает: запросы к резервным слотам `AI_BACKUP*` идут параллельно, а при `400/404` бот повторяет запрос с `AI_FALLBACK_MODEL`.

## Команды

Полный список доступен в `!help` и `!возможности`. Основные:

| Категория | Команды |
|---|---|
| Базовые | `!ping`, `!stats`, `!time`, `!server`, `!user`, `!avatar`, `!whois`, `!invite`, `!help` |
| Голос | `!voice on`, `!voice off`, `!voice log`, `!say <текст>`, `!скип` / `!skip`, `!топ войса [день\|7д\|всё]`, `!итоги войса [период]` |
| Звуки и мемы | `!sound [запрос]`, `!sounds`, `!звуки распознать`, `!звуки стоп`, `!мем <текст>`, `!мемы` |
| Напоминания и ДР | `!напомни 30м <текст>`, `!напомни каждый день 9:00 <текст>`, `!напоминания`, `!забудь N`, `!др 12.05`, `!др`, `!др удалить` |
| Цитаты и опросы | `!цитата [запрос]`, `!цитата случайная`, `!цитата удалить N`, `!цитаты`, `!опрос Вопрос? \| A \| B`, `!опрос итог` |
| Полезное | `!погода [город]`, `!курс [usd\|eur]`, `!пинг host[:port]`, `!дайджест 2ч`, `!дайджест вчера`, `!люди`, `!кто <имя>` |
| Развлечения | `!нарисуй <промпт>`, `!предсказание`, `!гороскоп`, `!монетка`, `!кубик [N]`, `!выбери A \| B` |
| Режимы | `!цундере` / `!цун`, `!фембой` / `!фем` / `!femboy` |

## Личные файлы и папки

Эти данные создаются во время работы и не входят в репозиторий:

- `participants.json` — профили участников для ИИ и команд `!люди` / `!кто`. Можно собрать по истории: `npm run export` → `npm run profiles` (нужен AI-ключ). Без файла бот работает с пустыми профилями.
- `birthdays.json` — дни рождения, сохраняются после `!др 12.05`. Без файла просто нет сохранённых ДР.
- `voice-log.jsonl` — статистика голосового канала.
- `triggers.json` — личные триггеры-звуки. Формат: `{"ключевое слово": ["файл.mp3"]}`; скопируй `triggers.example.json` в `triggers.json` и укажи свои звуки из `eblani/`.
- `eblani/` — звуки и мемы (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.opus`, `.flac`, `.aac`, `.webm`, до 30 МБ на файл). Подпапки `eblani/привет/`, `eblani/пока/`, `eblani/мемы/` используются для приветствий, прощаний и автомемов.
- `piper/`, `whisper/` — локальные бинарники и модели (скачиваются setup-скриптами).
- Логи и runtime: `bot.log`, `bot.pid`, `voice-state.json`, `memory-state.json`, `participants-state.json`, `digest.json`, `polls.json`, `quotes.json`, `reminders.json`, `sound-rotation.json`, `bot-settings.json` и другие — перечислены в `.gitignore`.

## Скрипты npm

| Команда | Что делает |
|---|---|
| `npm start` | Запуск бота (`node bot/bot.js`) |
| `npm run check` | Проверка токена, серверов и ID каналов |
| `npm run send -- "текст"` | Отправить сообщение в канал из `.env` (или `--channel <id>`) |
| `npm run export` | Экспорт истории канала в `exports/chat-<id>.jsonl` |
| `npm run people` | Показать профили/статистику участников |
| `npm run profiles` | Собрать/обновить `participants.json` по архиву истории |
| `npm run transcribe` | Расшифровать голосовые вложения из архива |
| `npm run ai -- "вопрос"` | Проверить AI-ответ в консоли |
| `npm run admin` | Запустить локальную админ-панель |
| `npm test` | Прогнать автотесты (`node --test`) |

Подробности по флагам: `npm run export -- --help`, `npm run profiles -- --dry-run`, `npm run transcribe -- --help`.

## Тесты

```powershell
npm test
```

Тесты не требуют Discord-токена, сети или локального Whisper: внешние вызовы подменяются. После изменений убедись, что все тесты проходят.

## Деплой в облако (Fly.io)

Для работы 24/7 без домашнего ПК:

1. Включи `STT_PROVIDER=groq` и получи `GROQ_API_KEY`.
2. Следуй [DEPLOY-FLY.md](DEPLOY-FLY.md): установка `flyctl`, вход, `deploy-fly.ps1` или ручные команды.

В облаке не будет локальных `whisper/`, `piper/`, `eblani/` и личных JSON — это нормально. Локальный и облачный бот не должны работать одновременно с одним токеном.

## Безопасность

- `.env` исключён из git через `.gitignore`; не добавляй его принудительно.
- Никогда не публикуй токены и ключи в issues/логах/скриншотах. При утечке — **Reset Token** в Developer Portal и перевыпуск ключа у провайдера.
- Админ-панель слушает только `127.0.0.1` и не предназначена для публикации в интернет.
- Личные данные (`participants.json`, `birthdays.json`, `voice-log.jsonl`, `triggers.json`, `docs/superpowers/`, `bot/ai.js.backup`) намеренно отсутствуют в репозитории.

## Если что-то не работает

| Симптом | Что проверить |
|---|---|
| `401 Unauthorized` | Токен в `.env` неверный или отозван → Reset Token |
| `Unknown Channel` | Неверный `CHANNEL_ID` или бот не видит канал |
| `Missing Access` | У бота нет прав `View Channels`, `Send Messages` и др. |
| `Used disallowed intents` | В Developer Portal не включён **Message Content Intent** |
| Нет ответов ИИ | `AI_ENABLED=true`, правильные `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`; проверь `npm run ai -- "привет"` |
| Нет расшифровки голоса | Для `local` — установлен ли `setup-whisper.ps1`, запущен ли `whisper-server`; для `groq` — `GROQ_API_KEY` |
| Нет озвучки | Запусти `setup-piper.ps1`; проверь `node --test tests/tts.test.js`; для Fish — `FISH_API_KEY` |
| Бот не заходит в войс | Права `Connect` и `Speak`, а также `GuildVoiceStates` intent включён в коде |
| Двойные ответы | Запущены две копии бота с одним токеном — останови лишнюю |
| Порт 8787 занят | Запусти `npm run admin -- --port 8788` или укажи `ADMIN_PORT` |
