# Discord Chat Bot

[Русская версия →](README.md)

A Discord bot for a friend server: it lives in a text channel and voice chat, chats via AI, transcribes speech, voices replies, plays sounds from `eblani/`, keeps statistics, and entertains the chat with commands.

Tokens and API keys live only in `.env`; personal data and heavy binaries are not committed.

## Features

- **AI chat** — replies in the channel when addressed by name or reply; understands images, remembers recent messages and voice phrases, and supports multiple OpenAI-compatible providers with racing and fallbacks.
- **Voice channel** — joins automatically when people show up, greets/leaves with sounds, transcribes speech with whisper.cpp or Groq, keeps voice stats and AI summaries, voices replies with TTS (Piper + optional Fish Audio), plays a sound board, rotates sounds, reacts to trigger words, and creates automatic/manual memes.
- **Chat & fun** — reminders (one-off and daily), birthdays, quotes, button polls, chat digests, image generation, weather, exchange rates, TCP ping, predictions, horoscopes, coin flip, dice, and option picker.
- **People & archive** — export channel history to JSONL, live archive of messages/edits/deletes, participant profiles, `!люди` and `!кто` commands.
- **Local admin panel** — toggles voice, TTS, sounds, memes, auto-join, and tsundere/femboy modes at `http://127.0.0.1:8787`.
- **Automations** — dead chat after 8 hours of silence, reaction spam guard, birthday announcements, and voice stats logging.

## Stack

- **Node.js 22+** (ESM, `"type": "module"`)
- `discord.js` v14, `@discordjs/voice`, `@snazzah/davey`, `libsodium-wrappers`, `opusscript`, `ffmpeg-static`, `prism-media`
- **STT:** local [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`whisper-server.exe`, `ggml-small-q5_1` model) or Groq cloud
- **TTS:** local [Piper](https://github.com/rhasspy/piper) with Russian voices; optional Fish Audio
- **Tests:** built-in `node --test` (run with `npm test`)

## Project layout

| Path | Purpose |
|------|---------|
| `bot/bot.js` | Main bot logic: Discord, commands, voice, reactions, AI, automations |
| `bot/ai.js` | Prompt, memory, and OpenAI-compatible API client |
| `bot/env.js` | `.env` loading and AI provider setup |
| `bot/listen.js` | Starts `whisper-server`, captures voice, Groq STT |
| `bot/tts.js` | Speech synthesis: Fish Audio and local Piper |
| `bot/send.js`, `bot/check.js`, `bot/export.js`, `bot/archive.js` | Send messages, verify token, export, live archive |
| `bot/participants.js`, `bot/profiles.js` | Participant profiles and profile building from history |
| `bot/transcribe-voices.js` | Transcribe archived voice messages via whisper-server |
| `bot/voicefx.js`, `bot/rotation.js`, `bot/memes*.js` | Triggers, sound rotation, memes |
| `bot/utilities.js`, `bot/fun.js`, `bot/reminders.js`, `bot/birthdays.js`, `bot/quotes.js`, `bot/polls.js`, `bot/digest.js` | Utility and fun commands |
| `admin/` | Local admin panel |
| `tests/` | Automated tests (`npm test`) |
| `setup-whisper.ps1` | Downloads whisper.cpp and the model into `whisper/` |
| `setup-piper.ps1` | Downloads Piper and Russian voices into `piper/` |
| `install-autostart.ps1`, `install-admin.ps1`, `stop-bot.ps1` | Autostart/stop helpers (Windows) |
| `start.bat`, `start-hidden.vbs`, `start-admin.vbs` | Windows launchers |
| `Dockerfile`, `fly.toml`, `deploy-fly.ps1`, `DEPLOY-FLY.md` | Fly.io deployment (STT via Groq) |
| `.env.example` | Settings template; copy to `.env` |

Not tracked (see `.gitignore`): `.env`, `node_modules/`, `whisper/`, `piper/`, `eblani/`, `exports/`, `tmp/`, logs, runtime state, `participants.json`, `birthdays.json`, `triggers.json`, `voice-log.jsonl`, `bot/ai.js.backup`, `docs/superpowers/`.

## Installation

### 1. Requirements

- Windows 10/11 x64 — main target for local voice and PowerShell scripts (the code itself runs on Linux/macOS too, but bundled setup scripts are Windows-only).
- [Node.js 22 LTS](https://nodejs.org/) or newer.
- A Discord account and access to the [Discord Developer Portal](https://discord.com/developers/applications).

```powershell
git clone https://github.com/BEBORABOBORA/discord-bot.git
cd discord-bot
npm install
```

### 2. Create the Discord application and bot

1. Open https://discord.com/developers/applications → **New Application**.
2. Go to **Bot** → **Reset Token** → copy the token into `.env` (you can reset it later).
3. Enable **Privileged Gateway Intents** → **Message Content Intent**.
4. Invite the bot: **OAuth2 → URL Generator**, scopes `bot`, permissions: `View Channels`, `Send Messages`, `Read Message History`, `Attach Files`, `Connect`, `Speak` (add `Add Reactions`, `Embed Links` if needed). Or run `npm run check` to print an invite URL.

### 3. Get `CHANNEL_ID`

Enable **Settings → Advanced → Developer Mode** in Discord, right-click the target text channel → **Copy ID**.

`npm run check` validates the token and lists servers and channel IDs.

### 4. Create `.env`

```powershell
Copy-Item .env.example .env
```

Fill in at least:

```ini
DISCORD_TOKEN=your_discord_bot_token
CHANNEL_ID=123456789012345678
STATUS_TEXT=в чат
```

Other keys are optional; see “Configuration”.

### 5. Install Whisper (local speech recognition)

Needed when `STT_PROVIDER=local` (default). The script downloads whisper.cpp and `ggml-small-q5_1` (~181 MB):

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-whisper.ps1
```

- Default: lightweight CPU build, works without a GPU.
- For an NVIDIA GPU: `.\setup-whisper.ps1 -Cuda` (downloads the CUDA build, ~735 MB).
- Binaries go to `whisper\bin-cuda\Release`; the model goes to `whisper\models\ggml-small-q5_1.bin` — exactly where `bot/listen.js` expects them.

**Alternative without local Whisper:**

```ini
STT_PROVIDER=groq
GROQ_API_KEY=your_groq_key
```

Get a Groq key at https://console.groq.com → **API Keys**. Default model is `whisper-large-v3-turbo`.

### 6. Install Piper and voices (local TTS)

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-piper.ps1
```

Downloads Piper and Russian voices Dmitry, Irina, and Denis (~63 MB each) into `piper/`, then fixes model configs. Verify with `node --test tests/tts.test.js`.

Optionally add `FISH_API_KEY` from https://fish.audio/ — tsundere/femboy modes will use Fish Audio voices and fall back to Piper on any error or when the key is absent.

### 7. Run

```powershell
npm run check   # validate token and channels
npm start       # start the bot (logs go to bot.log)
```

The log should show `Онлайн: ...`, `Канал: #...`, and a `whisper-server` startup line when using local STT. Stop with `Ctrl+C` or `powershell -ExecutionPolicy Bypass -File .\stop-bot.ps1`.

Test the bot in Discord with `!ping` or `!help`.

### 8. Autostart and admin panel (Windows, optional)

```powershell
powershell -ExecutionPolicy Bypass -File .\install-autostart.ps1
powershell -ExecutionPolicy Bypass -File .\install-admin.ps1
```

- `install-autostart.ps1` creates the `DiscordChatBot` scheduled task (runs `start-hidden.vbs` at logon). Remove with `uninstall-autostart.ps1`.
- `install-admin.ps1` creates the `DiscordChatAdmin` task and a desktop shortcut; the panel listens at `http://127.0.0.1:8787` on this machine only.

Or start the panel manually: `npm run admin` (or `npm run admin -- --port 8788 --no-open`).

## Configuration

All settings are read from `.env` (see `.env.example`). Keys are never hardcoded or committed.

### Main variables

| Variable | Required | Description |
|---|---|---|
| `DISCORD_TOKEN` | yes | Bot token from Discord Developer Portal → Bot → Reset Token |
| `CHANNEL_ID` | yes | Text channel ID where the bot operates |
| `STATUS_TEXT` | no | “Watching: …” status text, default `в чат` |
| `STT_PROVIDER` | no | `local` (whisper.cpp) or `groq` (cloud) |
| `GROQ_API_KEY` | for Groq | Key from https://console.groq.com |
| `GROQ_MODEL` | no | Groq model, default `whisper-large-v3-turbo` |
| `AI_ENABLED` | no | `false` disables AI replies and AI commands completely |
| `AI_BASE_URL` | no | OpenAI-compatible API base URL |
| `AI_API_KEY` | yes for AI | Provider key (e.g. Pollinations) |
| `AI_MODEL` | no | Primary model |
| `AI_FALLBACK_MODEL` | no | Model retried on `400/404` errors |
| `AI_KEYLESS` | no | `true` for keyless providers (auto-enabled for Pollinations) |
| `AI_COOLDOWN_MIN` | no | Cooldown after repeated errors, default 5 minutes |
| `AI_BACKUP_*` … `AI_BACKUP10_*` | no | Extra providers: `_BASE_URL`, `_API_KEY`, `_MODEL`, `_KEYLESS` |
| `AI_VISION_BASE_URL`, `AI_VISION_MODEL`, `AI_VISION_API_KEY`, `AI_VISION_KEYLESS` | no | Separate provider for image understanding |
| `FISH_API_KEY`, `FISH_TTS_MODEL` | no | Fish Audio voices; Piper is used without them |
| `ADMIN_PORT` | no | Local admin panel port, default 8787 |

### Where to get keys

- **Discord token** — https://discord.com/developers/applications → your app → **Bot → Reset Token**. If leaked, reset it there.
- **Pollinations (AI and vision)** — https://enter.pollinations.ai. `.env.example` uses gateway `https://gen.pollinations.ai/v1`; set `AI_MODEL` / `AI_FALLBACK_MODEL` to any available model, for example popular `gpt-4o-mini` or `llama-3.3-70b-instruct`.
- **Groq (cloud STT)** — https://console.groq.com → **API Keys**. Needed only with `STT_PROVIDER=groq`; `GROQ_MODEL` accepts any speech-recognition model, e.g. `whisper-large-v3-turbo`.
- **Fish Audio (optional)** — https://fish.audio/; keep the default model in `FISH_TTS_MODEL`. On failure the bot immediately falls back to Piper.
- **Z.ai (optional)** — https://z.ai/manage-apikey/apikey-list, free models for text and vision (e.g. the GLM-4 / GLM-4V family); wire via `AI_BACKUP4_*` / `AI_VISION_*`.
- **Cloudflare Workers AI (optional)** — https://dash.cloudflare.com/: Account ID and an API token with Workers AI access; wire via `AI_BACKUP3_*`.

### Using another AI provider

Any OpenAI-compatible endpoint works (Ollama, LM Studio, OpenRouter, SambaNova, etc.):

```ini
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_API_KEY=ollama
AI_MODEL=qwen2.5:3b-instruct
AI_FALLBACK_MODEL=
AI_KEYLESS=false
```

If the primary provider fails with auth/network errors, backup slots `AI_BACKUP*` are queried in parallel; on `400/404` the bot retries with `AI_FALLBACK_MODEL`.

## Commands

See `!help` and `!возможности` in Discord. Main groups:

| Category | Commands |
|---|---|
| Basics | `!ping`, `!stats`, `!time`, `!server`, `!user`, `!avatar`, `!whois`, `!invite`, `!help` |
| Voice | `!voice on`, `!voice off`, `!voice log`, `!say <text>`, `!скип` / `!skip`, `!топ войса [день\|7д\|всё]`, `!итоги войса [period]` |
| Sounds & memes | `!sound [query]`, `!sounds`, `!звуки распознать`, `!звуки стоп`, `!мем <text>`, `!мемы` |
| Reminders & birthdays | `!напомни 30м <text>`, `!напомни каждый день 9:00 <text>`, `!напоминания`, `!забудь N`, `!др 12.05`, `!др`, `!др удалить` |
| Quotes & polls | `!цитата [query]`, `!цитата случайная`, `!цитата удалить N`, `!цитаты`, `!опрос Question? \| A \| B`, `!опрос итог` |
| Utilities | `!погода [city]`, `!курс [usd\|eur]`, `!пинг host[:port]`, `!дайджест 2ч`, `!дайджест вчера`, `!люди`, `!кто <name>` |
| Fun | `!нарисуй <prompt>`, `!предсказание`, `!гороскоп`, `!монетка`, `!кубик [N]`, `!выбери A \| B` |
| Modes | `!цундере` / `!цун`, `!фембой` / `!фем` / `!femboy` |

## Personal files and folders

These are created at runtime and never committed:

- `participants.json` — participant profiles for AI and `!люди` / `!кто`. Build from history: `npm run export` → `npm run profiles` (requires an AI key). Without the file, profiles are empty.
- `birthdays.json` — saved birthdays after `!др 12.05`; empty if absent.
- `voice-log.jsonl` — voice channel statistics.
- `triggers.json` — personal sound triggers. Format: `{"keyword": ["file.mp3"]}`; copy `triggers.example.json` to `triggers.json` and point to sounds in `eblani/`.
- `eblani/` — sounds and memes (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.opus`, `.flac`, `.aac`, `.webm`, max 30 MB each). Subfolders `eblani/привет/`, `eblani/пока/`, `eblani/мемы/` are used for greetings, farewells, and auto-memes.
- `piper/`, `whisper/` — local binaries and models (downloaded by setup scripts).
- Logs and runtime state: `bot.log`, `bot.pid`, `voice-state.json`, `memory-state.json`, `participants-state.json`, `digest.json`, `polls.json`, `quotes.json`, `reminders.json`, `sound-rotation.json`, `bot-settings.json`, etc. — all listed in `.gitignore`.

## npm scripts

| Command | Description |
|---|---|
| `npm start` | Start the bot (`node bot/bot.js`) |
| `npm run check` | Validate token, servers, and channel IDs |
| `npm run send -- "text"` | Send a message to `CHANNEL_ID` (or `--channel <id>`) |
| `npm run export` | Export channel history to `exports/chat-<id>.jsonl` |
| `npm run people` | Show participant profiles/stats |
| `npm run profiles` | Build/update `participants.json` from history |
| `npm run transcribe` | Transcribe archived voice attachments |
| `npm run ai -- "question"` | Test an AI reply in the terminal |
| `npm run admin` | Start the local admin panel |
| `npm test` | Run the test suite (`node --test`) |

More flags: `npm run export -- --help`, `npm run profiles -- --dry-run`, `npm run transcribe -- --help`.

## Tests

```powershell
npm test
```

Tests need no Discord token, network, or local Whisper — external calls are mocked. Make sure all tests pass after your changes.

## Cloud deployment (Fly.io)

To run 24/7 without a home PC:

1. Set `STT_PROVIDER=groq` and get `GROQ_API_KEY`.
2. Follow [DEPLOY-FLY.md](DEPLOY-FLY.md) (in Russian): install `flyctl`, log in, run `deploy-fly.ps1` or the manual steps.

The cloud image has no local `whisper/`, `piper/`, `eblani/`, or personal JSON files. Do not run local and cloud bots with the same token at the same time.

## Security

- `.env` is ignored by git; do not force-add it.
- Never post tokens or keys in issues, logs, or screenshots. If leaked, use **Reset Token** in the Developer Portal and rotate the provider key.
- The admin panel binds only to `127.0.0.1` and is not meant to be exposed to the internet.
- Personal data (`participants.json`, `birthdays.json`, `voice-log.jsonl`, `triggers.json`, `docs/superpowers/`, `bot/ai.js.backup`) is intentionally absent from the repository.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `401 Unauthorized` | Wrong or revoked `DISCORD_TOKEN` → Reset Token |
| `Unknown Channel` | Wrong `CHANNEL_ID` or the bot cannot see the channel |
| `Missing Access` | Bot lacks `View Channels`, `Send Messages`, etc. |
| `Used disallowed intents` | **Message Content Intent** is disabled in the Developer Portal |
| AI does not reply | `AI_ENABLED=true`, correct `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`; test with `npm run ai -- "hello"` |
| Voice not transcribed | For `local`: run `setup-whisper.ps1` and check `whisper-server`; for `groq`: check `GROQ_API_KEY` |
| No TTS audio | Run `setup-piper.ps1`; check `node --test tests/tts.test.js`; for Fish — `FISH_API_KEY` |
| Bot does not join voice | Permissions `Connect` and `Speak`; `GuildVoiceStates` intent is enabled in code |
| Duplicate replies | Two bot instances share one token — stop the extra one |
| Port 8787 is busy | Run `npm run admin -- --port 8788` or set `ADMIN_PORT` |
