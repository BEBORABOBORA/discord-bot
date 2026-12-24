import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import ffmpegPath from 'ffmpeg-static';
import { Client, GatewayIntentBits, ActivityType, Events, Partials, MessageFlags, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import {
  joinVoiceChannel,
  getVoiceConnection,
  createAudioPlayer,
  createAudioResource,
  entersState,
  AudioPlayerStatus,
  StreamType,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import { ROOT, readEnv } from './env.js';
import { startWhisperServer, listenToConnection, stopWhisperServer, transcribeAudioFile } from './listen.js';
import { lookupSoundText, transcribeSound, transcribeAll, listSounds, formatSoundList, soundTextStats } from './soundtext.js';
import { parseVoiceCommand } from './voicecommand.js';
import { createChatBrain, shouldReply, splitMessage, isAddressed, collectImageAttachments, collectTextAttachments, stripBotAddress } from './ai.js';
import { createMemeStore } from './memes-store.js';
import { scoreUtterance, canAutoClip, isDuplicateMeme, memeFileName } from './memes.js';
import { getCapabilitiesSummary } from './capabilities.js';
import { createReactionGuard } from './reactions.js';
import { createArchive } from './archive.js';
import { createTts, stripForSpeech, truncateForSpeech, emojiToSpeech } from './tts.js';
import { parseReminder, selectDue, formatDue, rescheduleReminder, MAX_REMINDERS } from './reminders.js';
import { addQuote, pickQuote, listQuotes, removeQuoteByNumber, formatQuote, QUOTE_TEXT_MAX } from './quotes.js';
import { parsePoll, createPoll, castVote, tally, formatResults, closePoll, prunePolls } from './polls.js';
import {
  parseDraw, buildImageUrl, remainingCooldown, checkImageResponse,
  DRAW_TIMEOUT_MS, DRAW_MAX_BYTES,
} from './art.js';
import {
  parseDigestPeriod, localDateKey, shouldAutoDigest, isChatMessage,
  collectStats, buildDigestMessages, fallbackDigest, cleanDigest,
  DIGEST_MAX_MESSAGES,
} from './digest.js';
import { parseBirthday, upcomingBirthdays, planBirthdayAnnouncements } from './birthdays.js';
import { recordWords, topWords, formatTopWords } from './wordstats.js';
import {
  parseVoicePeriod, summarizeVoice, formatVoiceTop,
  buildVoiceDigestMessages, fallbackVoiceDigest, importVoiceLogFromText,
} from './voicestats.js';
import { fetchWeather, fetchRates, formatRates, parsePingTarget, tcpPing } from './utilities.js';
import {
  buildJokeMessages, fallbackJoke, jokeDateKey,
  flipCoin, parseDice, rollDie, parseChoose, pickChoice,
} from './fun.js';
import { findTriggerMatches, parseTriggersWithError, pickFxSound, buildFxSpeech, classifyVoiceMove, shouldLeaveEmpty } from './voicefx.js';
import { createSoundRotation } from './rotation.js';
import {
  isVoiceMessage,
  pickVoiceAttachment,
  formatVoiceReply,
  isVoiceTooLarge,
  VOICE_MAX_BYTES,
} from './voice.js';
import {
  parseParticipants,
  buildKnowledge,
  findEntryByName,
  resolvePerson,
  formatPersonCard,
  listKnown,
  recordActivity,
  DEFAULT_SERVER,
  DEFAULT_CHANNEL,
} from './participants.js';
import {
  DEFAULT_SETTINGS,
  SETTING_KEYS,
  SOUND_DELAY_DEFAULT_SEC,
  applySetting,
  controlStateView,
  createControlServer,
} from '../admin/admin-control.js';

const LOG_FILE = path.join(ROOT, 'bot.log');
const PID_FILE = path.join(ROOT, 'bot.pid');
const tts = createTts({ onFallback: (msg) => log(msg) });

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
});

function formatLocal(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

function log(...args) {
  const line = `[${formatLocal()}] ${args.map((a) => (a instanceof Error ? a.stack : a)).join(' ')}`;
  // console.log может бросить EPIPE, если бот запущен без консоли
  // (Start-Process -NoNewWindow, планировщик). Раньше это вызывало
  // бесконечный цикл: uncaughtException → log() → console.log() → EPIPE.
  try {
    console.log(line);
  } catch {
    // консоль недоступна — тихо пишем только в файл
  }
  try {
    const isNew = !fs.existsSync(LOG_FILE);
    fs.appendFileSync(LOG_FILE, (isNew ? '\uFEFF' : '') + line + '\n');
  } catch {
    // лог — не повод падать
  }
}

// Имя на сервере, а не юз: бот должен звать «кончил в арбуз», а не «b4ller».
function serverName(user, member) {
  return member?.displayName || user?.displayName || user?.username || 'кто-то';
}

function loadJson(file, fallback) {
  try {
    // Файл мог быть записан нолями после сбоя — чистим их перед парсингом.
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\0/g, '').trim();
    if (!raw) return fallback;
    const data = JSON.parse(raw);
    if (Array.isArray(fallback)) {
      return Array.isArray(data) ? data.filter((item) => item && typeof item === 'object') : fallback;
    }
    return data && typeof data === 'object' ? data : fallback;
  } catch (e) {
    if (e?.code !== 'ENOENT') log(`Не удалось прочитать ${path.basename(file)}: ${e.message}`);
    return fallback;
  }
}

function saveJson(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function makeId(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function pollText(poll) {
  return `📊 **${poll.question}**\n${poll.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`;
}

function pollComponents(poll) {
  const row = new ActionRowBuilder().addComponents(
    ...poll.options.map((option, i) => new ButtonBuilder()
      .setCustomId(`poll:${poll.id}:${i}`)
      .setLabel(`${i + 1}. ${Array.from(option).slice(0, 76).join('')}`.slice(0, 80))
      .setStyle(ButtonStyle.Primary)),
  );
  return [row];
}

async function sendLong(channel, content, replyTo = null) {
  const parts = splitMessage(content);
  for (const part of parts) {
    if (replyTo) {
      await replyTo.reply({ content: part, allowedMentions: { repliedUser: false, parse: [] } });
      replyTo = null;
    } else {
      await channel.send({ content: part, allowedMentions: { parse: [] } });
    }
  }
}

async function handleVoiceMessage(message) {
  const attachment = pickVoiceAttachment([...message.attachments.values()]);
  if (!attachment) {
    if (archive) await archive.save(message);
    return;
  }
  if (isVoiceTooLarge(attachment.size)) {
    log(`ГС: файл больше ${Math.round(VOICE_MAX_BYTES / 1024 / 1024)} МБ, пропускаю.`);
    if (archive) await archive.save(message);
    return;
  }

  const dir = path.join(ROOT, 'tmp', 'voice-msg');
  fs.mkdirSync(dir, { recursive: true });
  const oggPath = path.join(dir, `${message.id}-${Date.now()}.ogg`);
  const name = serverName(message.author, message.member);
  let transcript = null;

  try {
    const res = await fetch(attachment.url);
    if (!res.ok) throw new Error(`скачивание HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (isVoiceTooLarge(buf.length)) throw new Error('файл больше лимита');
    fs.writeFileSync(oggPath, buf);

    const text = await transcribeAudioFile(oggPath, log);
    if (!text || text.length < 2) {
      log(`ГС ${name}: пустая расшифровка.`);
      return;
    }
    transcript = text;

    notePerson({
      id: message.author.id,
      username: message.author.username,
      displayName: name,
      kind: 'voice',
      text,
    });
    noteWords(message.author.id, text);
    brain.rememberVoice({ author: name, text });
    const result = await brain.ask({
      authorName: name,
      text,
      source: 'voice',
      knowledge: peopleKnowledge(name),
    });
    if (!result) return;

    if (result.ok) {
      brain.rememberChat({ author: client.user.username, text: result.text, isBot: true });
      noteWords(client.user.id, result.text);
    }
    const body = result.ok ? result.text : result.notice;
    if (!body) return;
    await sendLong(message.channel, formatVoiceReply(name, text, body), message);
    if (result.ok && botSettings.tts) speak(result.text);
  } catch (e) {
    const code = e.cause?.code ? ` (${e.cause.code})` : '';
    log('ГС:', `${e.message}${code}`);
  } finally {
    fs.rmSync(oggPath, { force: true });
    if (archive) await archive.save(message, { transcript });
  }
}

const {
  token,
  channelId,
  statusText,
  sttProvider,
  aiApiKey,
  aiKeyless,
  aiBaseUrl,
  aiModel,
  aiFallbackModel,
  aiCooldownMin,
  aiBackups,
  aiVisionBaseUrl,
  aiVisionModel,
  aiVisionApiKey,
  aiVisionKeyless,
  aiVisionEnabled,
  aiEnabled,
} = readEnv();
const sttLabel = sttProvider === 'groq' ? 'Groq' : 'локальный Whisper';

const archive = channelId ? createArchive({ channelId, logger: log }) : null;

const MEMORY_FILE = path.join(ROOT, 'memory-state.json');

const brain = createChatBrain({
  apiKey: aiApiKey,
  keyless: aiKeyless,
  baseUrl: aiBaseUrl,
  model: aiModel,
  fallbackModel: aiFallbackModel,
  backup: aiBackups,
  vision: aiVisionEnabled ? {
    apiKey: aiVisionApiKey,
    keyless: aiVisionKeyless,
    baseUrl: aiVisionBaseUrl,
    model: aiVisionModel,
  } : null,
  cooldownMin: aiCooldownMin,
  enabled: aiEnabled,
  historyFile: MEMORY_FILE,
  logger: log,
});

// ===== Состояние и настройки бота, которые можно менять из панели =====
let guildId = null;

const SETTINGS_FILE = path.join(ROOT, 'bot-settings.json');
// Старый файл оставлен только для миграции: дальше источник истины — bot-settings.json.
const VOICE_STATE_FILE = path.join(ROOT, 'voice-state.json');

function loadLegacyVoiceEnabled() {
  try {
    const data = JSON.parse(fs.readFileSync(VOICE_STATE_FILE, 'utf8'));
    if (typeof data.enabled === 'boolean') return data.enabled;
  } catch {
    // файла нет — по умолчанию включено
  }
  return true;
}

function loadBotSettings() {
  let settings = { ...DEFAULT_SETTINGS, voice: loadLegacyVoiceEnabled() };
  const saved = loadJson(SETTINGS_FILE, null);
  if (saved && typeof saved === 'object') {
    for (const key of SETTING_KEYS) {
      if (!(key in saved)) continue;
      const result = applySetting(settings, key, saved[key]);
      if (result.ok) settings = result.settings;
    }
  }
  return settings;
}

let botSettings = loadBotSettings();
let voiceEnabled = botSettings.voice;
brain.setModes(botSettings);

function persistBotSettings() {
  try {
    saveJson(SETTINGS_FILE, botSettings);
  } catch (e) {
    log('Не сохранил bot-settings.json:', e.message);
  }
}

function applyControlEffect(effect) {
  if (effect === 'whisper-start') {
    startWhisperServer(log).catch((e) => log('Whisper:', e.message));
  } else if (effect === 'whisper-stop') {
    stopWhisperServer();
  } else if (effect === 'join-occupied') {
    joinOccupiedVoice();
  } else if (effect === 'sound-delay') {
    nextSoundAt = Date.now() + soundDelayMs();
  }
}

function setBotSetting(key, value) {
  const result = applySetting(botSettings, key, value);
  if (!result.ok) return result;
  if (result.changed) {
    botSettings = result.settings;
    voiceEnabled = botSettings.voice;
    brain.setModes(botSettings);
    persistBotSettings();
    for (const effect of result.effects) applyControlEffect(effect);
    const shown = typeof value === 'number' ? `${value} с` : value ? 'включена' : 'выключена';
    log(`Настройка «${key}»: ${shown}.`);
  }
  return { ok: true, settings: { ...botSettings }, changed: result.changed };
}

// Сразу фиксируем файл, в том числе при первом запуске после миграции.
persistBotSettings();

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

// Не даём запустить вторую копию бота: она подключилась бы к тому же шлюзу
// и начала бы дублировать ответы и озвучку.
function claimInstanceLock() {
  try {
    fs.writeFileSync(PID_FILE, String(process.pid), { flag: 'wx' });
    return true;
  } catch (e) {
    if (e?.code !== 'EEXIST') {
      log('Не удалось записать bot.pid:', e.message);
      return true;
    }
  }

  let pid = 0;
  try {
    pid = Number(fs.readFileSync(PID_FILE, 'utf8').replace(/^\uFEFF/, '').trim()) || 0;
  } catch {
    // файл успели удалить — считаем, что блокировки нет
  }

  if (pid > 0 && pid !== process.pid && isProcessAlive(pid)) {
    log(`Уже запущен другой бот (PID ${pid}). Выхожу, чтобы не было двух копий.`);
    return false;
  }

  if (pid <= 0) {
    try {
      const st = fs.statSync(PID_FILE);
      if (Date.now() - st.mtimeMs < 10_000) {
        log('Похоже, другой бот уже запускается. Выхожу.');
        return false;
      }
    } catch {
      // файла уже нет — можно писать
    }
  }

  try {
    fs.writeFileSync(PID_FILE, String(process.pid));
  } catch (e) {
    log('Не удалось обновить bot.pid:', e.message);
  }
  return true;
}

if (!claimInstanceLock()) process.exit(0);

// ===== Люди и активность =====
const PEOPLE_FILE = path.join(ROOT, 'participants-state.json');
const PEOPLE_SAVE_MS = 60 * 1000;

let peopleStats = loadJson(PEOPLE_FILE, { users: {} });
let peopleDirty = false;

function notePerson(person) {
  peopleStats = recordActivity(peopleStats, { ...person, at: Date.now() });
  peopleDirty = true;
}

function noteWords(userId, text) {
  peopleStats = recordWords(peopleStats, { userId, text }).stats;
  peopleDirty = true;
}

function savePeopleState() {
  if (!peopleDirty) return;
  try {
    saveJson(PEOPLE_FILE, peopleStats);
    peopleDirty = false;
  } catch (e) {
    log('Не удалось сохранить состояние людей:', e.message);
  }
}

setInterval(savePeopleState, PEOPLE_SAVE_MS);

function peopleKnowledge(name) {
  try {
    const participantsData = parseParticipants(loadJsonParticipants());
    const entry = findEntryByName(peopleStats, name);
    return buildKnowledge({
      data: { people: participantsData, server: DEFAULT_SERVER, channel: DEFAULT_CHANNEL },
      authorName: name,
      stats: entry || null,
    });
  } catch {
    return '';
  }
}

function loadJsonParticipants() {
  try {
    const raw = fs.readFileSync(path.join(ROOT, 'participants.json'), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const reactionGuard = createReactionGuard();

client.on(Events.MessageReactionAdd, async (reaction, user) => {
  try {
    if (user.bot) return;
    if (reaction.partial) await reaction.fetch();
    if (reaction.message.partial) await reaction.message.fetch();
    if (reaction.message.channel.id !== channelId) return;
    if (reactionGuard.hit(user.id) !== 'warn') return;
    await user.send('хватит реакции ставить — напиши что-нибудь в чат!');
  } catch (e) {
    // ЛС закрыты или реакция уже удалена — не критично
  }
});

// Кнопки опросов
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (!interaction.isButton()) return;
    if (!interaction.customId.startsWith('poll:')) return;
    if (interaction.channelId !== channelId) return;

    const [, pollId, rawIndex] = interaction.customId.split(':');
    const poll = polls.find((p) => p.id === pollId);
    if (!poll) {
      await interaction.reply({ content: 'Этот опрос устарел.', flags: MessageFlags.Ephemeral });
      return;
    }

    const result = castVote(poll, interaction.user.id, Number(rawIndex));
    if (result.error) {
      await interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
      return;
    }

    polls = polls.map((p) => (p.id === pollId ? result.poll : p));
    saveJson(POLLS_FILE, polls);

    const { counts, total } = tally(result.poll);
    const lines = result.poll.options.map((o, i) => `${o}: ${counts[i]}`).join('\n');
    const action = result.action === 'removed'
      ? 'Голос снят.'
      : result.action === 'changed'
        ? 'Голос изменён.'
        : 'Голос принят.';
    await interaction.reply({
      content: `${action}\n${lines}\nВсего: ${total}`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (e) {
    log('Ошибка опроса:', e.message);
  }
});

const ACTIVITY_FILE = path.join(ROOT, 'last-activity.json');
const DEAD_CHAT_MS = 8 * 60 * 60 * 1000; // 8 часов
const DEAD_CHAT_GIF = 'https://tenor.com/view/dead-chat-dead-chat-skeleton-gif-25954239';

function loadActivity() {
  try {
    const data = JSON.parse(fs.readFileSync(ACTIVITY_FILE, 'utf8'));
    if (typeof data.last === 'number') return data.last;
  } catch {
    // файла нет — считаем, что чат был активен только что
  }
  return Date.now();
}

function markActivity() {
  lastActivity = Date.now();
  try {
    fs.writeFileSync(ACTIVITY_FILE, JSON.stringify({ last: lastActivity }));
  } catch {
    // не критично
  }
}

let lastActivity = loadActivity();

async function syncLastActivityFromChannel(channel) {
  try {
    const messages = await channel.messages.fetch({ limit: 100 });
    let last = null;
    for (const message of messages.values()) {
      if (!message.author.bot && (!last || message.createdTimestamp > last)) {
        last = message.createdTimestamp;
      }
    }
    if (last) lastActivity = last;
  } catch {
    // не критично
  }
}

let voiceStatusSince = Date.now();
let voiceRecoverAt = 0;
let voiceCleanup = null;

// ===== Голосовые фразы =====

async function runVoiceCommand(userId, command) {
  const ch = client.channels.cache.get(channelId)
    || (await client.channels.fetch(channelId).catch(() => null));
  if (!ch) return;

  const guild = ch.guild;
  const member = guild?.members?.cache?.get(userId) || null;
  const user = member?.user || client.users.cache.get(userId) || null;
  const username = user?.username || 'кто-то';
  const displayName = serverName(user, member);

  const fake = {
    id: `voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    content: command,
    author: {
      id: userId,
      username,
      tag: `${username}#0000`,
      bot: false,
      displayAvatarURL: () => '',
    },
    member,
    guild,
    channel: ch,
    mentions: {
      has: () => false,
      members: { first: () => null },
    },
    attachments: new Map(),
    flags: { has: () => false },
    reference: null,
    partial: false,
    fetchReference: async () => null,
    delete: async () => {},
    reply: (payload) => {
      const body = typeof payload === 'string' ? { content: payload } : payload;
      return ch.send({ allowedMentions: { parse: [] }, ...body });
    },
  };

  log(`Голосовая команда: «${command}» от ${displayName}.`);
  await handleChatMessage(fake, { source: 'voice', remember: false });
}

async function handleVoiceTranscript(userId, text) {
  try {
    const guild = client.guilds.cache.get(guildId);
    const member = guild?.members?.cache?.get(userId) || null;
    const user = client.users.cache.get(userId) || member?.user || null;
    const name = serverName(user, member);
    log(`Голос ${name}: «${text.slice(0, 200)}».`);
    notePerson({
      id: userId,
      username: user?.username || '',
      displayName: name,
      kind: 'voice',
      text,
    });
    noteWords(userId, text);
    if (!voiceEnabled) return;

    // «опездол скип» и другие команды из войса выполняем как обычные из чата.
    const voiceCommand = parseVoiceCommand(text);
    if (voiceCommand) {
      await runVoiceCommand(userId, voiceCommand);
      return;
    }

    brain.rememberVoice({ author: name, text });

    // Триггер-слова: реагируем на речь звуком из eblani.
    const matches = findTriggerMatches(text, triggers);
    const now = Date.now();
    let chosen = null;
    for (const match of matches) {
      if (now - (triggerLast.get(match.word) || 0) < TRIGGER_COOLDOWN_MS) continue;
      const sound = match.files
        .map(findSoundByName)
        .find((s) => s && soundRotation.isAvailable(s));
      if (sound) {
        chosen = { match, sound };
        break;
      }
    }

    if (!chosen && matches.length) {
      const word = matches[0].word;
      if (!missingTriggers.has(word)) {
        missingTriggers.add(word);
        log(`Триггер «${word}»: файл не найден в eblani.`);
      }
    }

    if (
      chosen
      && now - lastTriggerAt >= TRIGGER_GLOBAL_COOLDOWN_MS
      && audioPending === 0
    ) {
      lastTriggerAt = now;
      triggerLast.set(chosen.match.word, now);
      log(`Триггер «${chosen.match.word}» → «${chosen.sound.name}».`);
      void playSound(chosen.sound);
    }

    if (!isAddressed(text)) return;

    // Убираем только обращение к боту, не трогая слово в самом вопросе.
    const cleanText = stripBotAddress(text);

    const result = await brain.ask({
      authorName: name,
      text: cleanText,
      source: 'voice',
      knowledge: peopleKnowledge(name),
    });
    if (!result) return;

    const ch = client.channels.cache.get(channelId)
      || (await client.channels.fetch(channelId).catch(() => null));
    if (!ch) return;

    const body = result.ok ? result.text : result.notice;
    if (result.ok) {
      brain.rememberChat({ author: client.user.username, text: result.text, isBot: true });
    }
    await sendLong(ch, `🎤 **${name}** → ${body}`);
    if (result.ok && botSettings.tts) speak(result.text);
  } catch (e) {
    log('AI (войс):', e.message);
  }
}

async function handleChatMessage(message, { source = 'text', remember = true } = {}) {
  if (message.author.id === client.user.id) return; // не отвечаем на себя
  if (message.channel.id !== channelId) return; // только в нашем канале
  if (!message.author.bot) markActivity(); // живая активность
  if (!message.author.bot) reactionGuard.reset(message.author.id);

  const content = message.content.trim();
  // простой протокол: сообщения, начинающиеся с !, считаем командами
  if (content.startsWith('!')) {
    const parts = content.slice(1).trim().split(/\s+/);
    const base = (parts[0] || '').toLowerCase();
    const arg = (parts[1] || '').toLowerCase();

    // Расшифровка голоса: !voice on / !voice off
    if (base === 'voice' || base === 'голос') {
      if (arg === 'off' || arg === 'выкл' || arg === 'выключить') {
        const result = setBotSetting('voice', false);
        if (!result.ok) {
          await message.reply(`Не удалось выключить: ${result.error}`);
          return;
        }
        await message.reply(
          `Расшифровка голоса выключена (${sttLabel}). !voice on — включить обратно.`,
        );
      } else if (arg === 'on' || arg === 'вкл' || arg === 'включить') {
        const result = setBotSetting('voice', true);
        if (!result.ok) {
          await message.reply(`Не удалось включить: ${result.error}`);
          return;
        }
        await message.reply(`Расшифровка голоса включена (${sttLabel}), запускаю.`);
      } else if (arg === 'log' || arg === 'лог') {
        const lines = brain.getVoiceLog(10);
        if (!lines.length) {
          await message.reply('Пока нет распознанных фраз.');
        } else {
          const body = lines
            .map((l, i) => `${i + 1}. ${l.isBot ? '🤖 ' : ''}${l.author}: ${l.text.slice(0, 200)}`)
            .join('\n');
          await message.reply({
            content: `Последние фразы из войса:\n${body}`,
            allowedMentions: { parse: [] },
          });
        }
      } else {
        await message.reply(
          `Расшифровка голоса: ${voiceEnabled ? 'включена' : 'выключена'} (${sttLabel}).\n!voice on — включить, !voice off — выключить, !voice log — последние фразы.`,
        );
      }
      return;
    }

    // Режимы цундере/фембой: одна команда переключает вкл/выкл.
    if (base === 'цундере' || base === 'цун') {
      const next = !botSettings.tsundere;
      const result = setBotSetting('tsundere', next);
      if (!result.ok) {
        await message.reply(`Не удалось переключить: ${result.error}`);
        return;
      }
      await message.reply(`Режим цундере ${next ? 'включен' : 'выключен'}.`);
      return;
    }
    if (base === 'фембой' || base === 'femboy' || base === 'фем') {
      const next = !botSettings.femboy;
      const result = setBotSetting('femboy', next);
      if (!result.ok) {
        await message.reply(`Не удалось переключить: ${result.error}`);
        return;
      }
      await message.reply(`Режим фембой ${next ? 'включен' : 'выключен'}.`);
      return;
    }

    // Мгновенный скип текущего звука и очереди озвучки.
    if (base === 'скип' || base === 'skip') {
      const { hadWork, dropped } = skipAudio();
      log(`Скип: ${hadWork ? 'оборвал звук' : 'было тихо'}${dropped ? `, выкинул из очереди ${dropped}` : ''}.`);
      await message.delete().catch((e) => log('Не смог удалить сообщение !скип:', e.message));
      return;
    }

    // Озвучка текста в голосовом канале
    if (base === 'say' || base === 'скажи') {
      const rest = content.slice(1).trim().replace(/^\S+\s*/, '');
      if (!rest) {
        await message.reply('Напиши текст: !say привет');
        return;
      }

      const authorVc = message.member?.voice?.channel;
      const myVcId = message.guild?.members?.me?.voice?.channelId;
      if (authorVc && message.guild) {
        if (myVcId !== authorVc.id) {
          const old = getVoiceConnection(guildId);
          stopListening();
          old?.destroy();
          joinInChannel(authorVc, message.guild);
        }
        const conn = getVoiceConnection(guildId);
        try {
          if (conn) await entersState(conn, VoiceConnectionStatus.Ready, 15000);
        } catch {
          // если не успели — всё равно пробуем
        }
        speak(rest, { force: true, emojiToSpeech: true });
      } else if (!getVoiceConnection(guildId)) {
        await message.reply('Я не в голосовом канале. Зайди в войс — я подтянусь, и тогда скажу.');
      } else {
        speak(rest, { force: true, emojiToSpeech: true });
      }
      return;
    }

    // Локальные звуки из папки eblani
    if (base === 'sound' || base === 'звук') {
      refreshSounds();
      if (!getVoiceConnection(guildId)) {
        await message.reply('Я не в голосовом канале. Зайди в войс — я подтянусь, и тогда сыграю.');
      } else if (!soundboard.length) {
        await message.reply('Папка eblani пустая или звуки ещё не загрузились.');
      } else {
        const query = content.slice(1).trim().replace(/^\S+\s*/, '').toLowerCase();
        if (query) {
          const found = soundboard.find((s) => s.name.toLowerCase().includes(query));
          if (!found) {
            await message.reply(`Не нашёл звук «${query}». !sounds — список.`);
            return;
          }
          await playSound(found);
        } else {
          await playRandomSound();
        }
      }
      return;
    }
    if (base === 'sounds' || base === 'звуки') {
      refreshSounds();

      // Распознавание содержимого мемов через Whisper.
      if (arg === 'распознать' || arg === 'transcribe') {
        if (soundBulkRunning) {
          await message.reply('Уже распознаю звуки. !звуки стоп — остановить.');
          return;
        }
        if (!soundboard.length) {
          await message.reply('Папка eblani пустая или звуки ещё не загрузились.');
          return;
        }
        soundBulkRunning = true;
        soundBulkStop = false;
        await message.reply(`Начинаю распознавать ${soundboard.length} звуков. !звуки стоп — остановить.`);
        try {
          await transcribeAll(soundboard, log);
          for (const sound of soundboard) {
            const text = lookupSoundText(sound);
            if (text) {
              log(`Звук загружен: ${sound.name} → «${text.slice(0, 60)}».`);
            }
          }
        } finally {
          soundBulkRunning = false;
          soundBulkStop = false;
        }
        await message.reply('Все звуки распознаны.');
        return;
      }
      if (arg === 'стоп' || arg === 'stop') {
        soundBulkStop = true;
        await message.reply('Останавливаю после текущего файла.');
        return;
      }
      const allSounds = listSounds();
      const stats = soundTextStats(allSounds);
      await sendLong(
        message.channel,
        `Звуки из eblani (${allSounds.length}):\n${formatSoundList(allSounds)}\n\n`
        + `Приветствие: ${soundboard.length}, прощание: ${soundboard.length}.\n`
        + `Распознано: ${stats.ready}/${stats.total}.\n`
        + `На паузе после недавнего проигрывания: ${soundRotation.pausedCount(soundboard)}.`,
        message,
      );
      return;
    }

    // ===== Картинки =====
    if (base === 'нарисуй' || base === 'draw') {
      const parsed = parseDraw(content.replace(/^!\S+\s*/, ''));
      if (!parsed.ok) {
        await message.reply(parsed.error);
        return;
      }
      const left = remainingCooldown(lastDrawAt, Date.now());
      if (left > 0) {
        await message.reply(`Подожди ${Math.ceil(left / 1000)} сек. — картинки не чаще раза в 45 секунд.`);
        return;
      }
      lastDrawAt = Date.now();
      try {
        const url = buildImageUrl(parsed.prompt, { seed: Math.floor(Math.random() * 1_000_000_000) });
        const res = await fetch(url, { signal: AbortSignal.timeout(DRAW_TIMEOUT_MS) });
        const check = checkImageResponse(res);
        if (!check.ok) {
          const wait = check.retryAfterSec ? ` Подожди ${check.retryAfterSec} сек.` : '';
          await message.reply(`${check.error}${wait}`);
          return;
        }
        const buffer = Buffer.from(await res.arrayBuffer());
        if (!buffer.length || buffer.length > DRAW_MAX_BYTES) {
          await message.reply('Картинка не получилась или слишком большая. Попробуй ещё.');
          return;
        }
        await message.reply({
          content: `🎨 **${parsed.prompt}**`,
          files: [{ attachment: buffer, name: 'draw.jpg' }],
          allowedMentions: { parse: [] },
        });
      } catch (e) {
        log('Не смог нарисовать:', e.message);
        const noFiles = e?.code === 50013 || /Missing Permissions/i.test(e.message);
        await message.reply(noFiles
          ? 'Мне не хватает права «Прикреплять файлы» в #чатъ.'
          : 'Не смог нарисовать — попробуй ещё раз.');
      }
      return;
    }

    // ===== Напоминания =====
    if (base === 'напомни' || base === 'remind') {
      const parsed = parseReminder(content.replace(/^!\S+\s*/, ''), Date.now());
      if (!parsed.ok) {
        await message.reply(`${parsed.error}\nПример: !напомни 30м выпить чай или !напомни каждый день 9:00 зарядка`);
        return;
      }
      const mine = reminders.filter((r) => r.userId === message.author.id);
      if (mine.length >= MAX_REMINDERS) {
        await message.reply(`У тебя уже ${MAX_REMINDERS} активных напоминаний. Сначала !забудь что-нибудь.`);
        return;
      }
      const reminder = {
        id: makeId('r'),
        userId: message.author.id,
        userTag: message.author.tag,
        text: parsed.text,
        dueAt: parsed.dueAt,
        createdAt: Date.now(),
        channelId: message.channel.id,
        messageId: message.id,
        dm: parsed.dm,
        repeat: parsed.repeat || null,
      };
      reminders.push(reminder);
      saveJson(REMINDERS_FILE, reminders);
      await message.reply({
        content: `Ок, напомню ${formatDue(reminder.dueAt)}${reminder.dm ? ' в ЛС' : ''}: «${reminder.text}»`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (base === 'напоминания' || base === 'reminders') {
      const mine = reminders
        .filter((r) => r.userId === message.author.id)
        .sort((a, b) => a.dueAt - b.dueAt);
      if (!mine.length) {
        await message.reply('У тебя нет активных напоминаний.');
        return;
      }
      const body = mine
        .map((r, i) => `${i + 1}. ${formatDue(r.dueAt)}${r.repeat === 'daily' ? ' (ежедневно)' : ''}${r.dm ? ' (в ЛС)' : ''} — ${r.text}`)
        .join('\n');
      await sendLong(message.channel, `Твои напоминания:\n${body}`, message);
      return;
    }

    if (base === 'забудь' || base === 'forget') {
      const n = Number(content.trim().split(/\s+/)[1]);
      const mine = reminders
        .filter((r) => r.userId === message.author.id)
        .sort((a, b) => a.dueAt - b.dueAt);
      if (!Number.isInteger(n) || n < 1 || n > mine.length) {
        await message.reply('Укажи номер из !напоминания, например: !забудь 2');
        return;
      }
      const [removed] = mine.slice(n - 1, n);
      reminders = reminders.filter((r) => r.id !== removed.id);
      saveJson(REMINDERS_FILE, reminders);
      await message.reply({
        content: `Убрал напоминание: «${removed.text}»`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    // ===== Цитатник =====
    if (base === 'цитата' || base === 'quote') {
      const rest = content.replace(/^!\S+\s*/, '').trim();

      if (/^(случайная|random)$/i.test(rest)) {
        const found = pickQuote(quotes);
        await message.reply(found
          ? { content: formatQuote(found), allowedMentions: { parse: [] } }
          : 'Цитат пока нет.');
        return;
      }

      if (/^(удалить|delete)\b/i.test(rest)) {
        const n = Number(rest.split(/\s+/)[1]);
        const removed = removeQuoteByNumber(quotes, n, {
          userId: message.author.id,
          canManage: Boolean(message.member?.permissions.has(PermissionFlagsBits.ManageGuild)),
        });
        if (removed.error) {
          await message.reply(removed.error);
          return;
        }
        quotes = removed.list;
        saveJson(QUOTES_FILE, quotes);
        await message.reply({
          content: `Удалил: ${formatQuote(removed.quote)}`,
          allowedMentions: { parse: [] },
        });
        return;
      }

      if (rest) {
        const mentioned = message.mentions.users.first();
        const found = pickQuote(quotes, {
          authorId: mentioned?.id || null,
          authorName: mentioned ? null : rest,
        });
        await message.reply(found
          ? { content: formatQuote(found), allowedMentions: { parse: [] } }
          : `Не нашёл цитат ${mentioned ? `у ${mentioned.displayName || mentioned.username}` : `по запросу «${rest}»`}.`);
        return;
      }

      let target = null;
      if (message.reference?.messageId) {
        target = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
        if (!target) {
          await message.reply('Сообщение из реплая не нашлось — возможно, оно удалено.');
          return;
        }
      }
      if (!target) {
        const recent = await message.channel.messages.fetch({ limit: 10, before: message.id });
        target = recent.find((m) => !m.author.bot && m.content.trim() && !m.content.trim().startsWith('!')) || null;
      }
      if (!target || !target.content.trim()) {
        await message.reply('Не нашёл сообщение для цитаты. Ответь реплаем на нужное сообщение.');
        return;
      }

      const candidate = {
        id: makeId('q'),
        text: target.content.trim().slice(0, QUOTE_TEXT_MAX),
        authorId: target.author.id,
        authorName: serverName(target.author, target.member),
        authorUsername: target.author.username,
        addedBy: message.author.id,
        messageId: target.id,
        channelId: target.channel.id,
        jumpUrl: target.url,
        messageCreatedAt: target.createdTimestamp,
        createdAt: Date.now(),
      };
      const added = addQuote(quotes, candidate);
      if (added.error) {
        await message.reply(added.error);
        return;
      }
      quotes = added.list;
      saveJson(QUOTES_FILE, quotes);
      await message.reply({
        content: `Сохранил: ${formatQuote(candidate)}`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (base === 'цитаты' || base === 'quotes') {
      const recent = listQuotes(quotes, 10);
      if (!recent.length) {
        await message.reply('Цитат пока нет. Ответь реплаем на сообщение и напиши !цитата.');
        return;
      }
      const body = recent.map((item, i) => `${i + 1}. ${formatQuote(item)}`).join('\n');
      await sendLong(message.channel, `Последние цитаты:\n${body}`, message);
      return;
    }

    // ===== Опросы =====
    if (base === 'опрос' || base === 'poll') {
      const input = content.replace(/^!\S+\s*/, '').trim();

      if (/^(итог|results?)$/i.test(input)) {
        const canManage = Boolean(message.member?.permissions.has(PermissionFlagsBits.ManageGuild));
        let target = null;
        if (message.reference?.messageId) {
          target = polls.find((p) => p.messageId === message.reference.messageId) || null;
        } else {
          target = polls
            .filter((p) => !p.closed && p.authorId === message.author.id)
            .sort((a, b) => b.createdAt - a.createdAt)[0] || null;
        }
        if (!target) {
          await message.reply('Не понял, какой опрос закрывать. Ответь реплаем на сообщение с опросом.');
          return;
        }
        const closed = closePoll(target, { userId: message.author.id, canManage });
        if (closed.error) {
          await message.reply(closed.error);
          return;
        }
        polls = polls.map((p) => (p.id === target.id ? closed.poll : p));
        saveJson(POLLS_FILE, polls);

        const channel = message.guild?.channels.cache.get(target.channelId)
          || await client.channels.fetch(target.channelId).catch(() => null);
        const pollMessage = channel
          ? await channel.messages.fetch(target.messageId).catch(() => null)
          : null;
        if (pollMessage) {
          await pollMessage.edit({
            content: `${pollText(closed.poll)}\n\n**Итоги:**\n${formatResults(closed.poll)}`,
            components: [],
            allowedMentions: { parse: [] },
          });
        }
        await message.reply({
          content: `Опрос закрыт.\n${formatResults(closed.poll)}`,
          allowedMentions: { parse: [] },
        });
        return;
      }

      const parsed = parsePoll(input);
      if (!parsed.ok) {
        await message.reply(`${parsed.error}\nПример: !опрос Куда идём? | В бар | В кино`);
        return;
      }

      const poll = createPoll({
        id: makeId('p'),
        channelId: message.channel.id,
        question: parsed.question,
        options: parsed.options,
        authorId: message.author.id,
        createdAt: Date.now(),
      });
      const sent = await message.channel.send({
        content: `${pollText(poll)}\n\nГолосуй кнопками.`,
        components: pollComponents(poll),
        allowedMentions: { parse: [] },
      });
      poll.messageId = sent.id;
      polls.push(poll);
      polls = prunePolls(polls, Date.now());
      saveJson(POLLS_FILE, polls);
      return;
    }

    // ===== Дайджест =====
    if (base === 'дайджест' || base === 'digest') {
      const parsed = parseDigestPeriod(content.replace(/^!\S+\s*/, ''));
      if (!parsed.ok) {
        await message.reply(parsed.error);
        return;
      }
      try {
        await runDigest({ hours: parsed.hours });
      } catch (e) {
        log('Ошибка дайджеста:', e.message);
        const noPerms = e?.code === 50013 || /Missing Permissions/i.test(e.message);
        await message.reply(noPerms
          ? 'Мне не хватает права «Читать историю сообщений» в #чатъ.'
          : 'Не смог собрать дайджест — попробуй ещё раз.');
      }
      return;
    }

    // ===== Топ слов =====
    if (base === 'топслов') {
      const targetUser = message.mentions.users.first()?.id || message.author.id;
      const result = topWords(peopleStats, { userId: targetUser, limit: 10 });
      await message.reply(formatTopWords(result));
      return;
    }

    // ===== Люди =====
    if (base === 'люди' || base === 'people') {
      const data = parseParticipants(loadJsonParticipants());
      await sendLong(message.channel, listKnown(data, peopleStats), message);
      return;
    }
    if (base === 'кто' || base === 'who') {
      const name = content.replace(/^!\S+\s*/, '').trim();
      const mentioned = message.mentions.users.first();
      const query = message.mentions.members.first()?.displayName
        || mentioned?.displayName
        || mentioned?.username
        || name;
      if (!query) {
        await message.reply('Напиши имя: !кто kitmav');
        return;
      }
      const data = parseParticipants(loadJsonParticipants());
      const { person, entry } = resolvePerson(data.people, peopleStats, query);
      if (!person) {
        await message.reply(`Не знаю «${query}».`);
        return;
      }
      await sendLong(message.channel, formatPersonCard(person, entry), message);
      return;
    }

    // ===== Возможности бота =====
    if (base === 'возможности' || base === 'features' || base === 'чтоумеешь' || base === 'chayoumeesh') {
      await message.reply(getCapabilitiesSummary());
      return;
    }

    // ===== Дни рождения =====
    if (base === 'др' || base === 'днюха') {
      const input = content.replace(/^!\S+\s*/, '').trim();
      const pad = (n) => String(n).padStart(2, '0');

      if (!input) {
        const upcoming = upcomingBirthdays(birthdayEntries(), Date.now(), 10);
        if (!upcoming.length) {
          await message.reply('Пока никто не указал день рождения. Напиши: !др 12.05');
          return;
        }
        const lines = upcoming.map((entry) => {
          const when = entry.inDays === 0
            ? 'сегодня'
            : entry.inDays === 1
              ? 'завтра'
              : `через ${entry.inDays} дн.`;
          return `${pad(entry.day)}.${pad(entry.month)} — <@${entry.userId}> (${when})`;
        });
        await sendLong(message.channel, `🎂 Ближайшие дни рождения:\n${lines.join('\n')}`, message);
        return;
      }

      if (/^(удалить|delete)$/i.test(input)) {
        if (!birthdayState.users[message.author.id]) {
          await message.reply('У тебя не указан день рождения.');
          return;
        }
        delete birthdayState.users[message.author.id];
        saveJson(BIRTHDAYS_FILE, birthdayState);
        await message.reply('Убрал твой день рождения из списка.');
        return;
      }

      const parsed = parseBirthday(input);
      if (!parsed.ok) {
        await message.reply(`${parsed.error}\nПример: !др 12.05`);
        return;
      }
      birthdayState.users[message.author.id] = {
        day: parsed.day,
        month: parsed.month,
        name: serverName(message.author, message.member),
      };
      saveJson(BIRTHDAYS_FILE, birthdayState);
      await message.reply(`🎂 Запомнил: ${pad(parsed.day)}.${pad(parsed.month)}`);
      return;
    }

    // ===== Войс-статистика =====
    if (base === 'топ' || base === 'итоги') {
      const voiceMatch = content.match(/^!\S+\s+войс(?:а)?(?:\s+(.*))?$/i);
      if (voiceMatch) {
        const now = Date.now();
        const period = parseVoicePeriod(voiceMatch[1] || '', now);
        if (!period.ok) {
          await message.reply(period.error);
          return;
        }
        const stats = summarizeVoice(voiceLog, { since: period.since, now });
        if (base === 'топ') {
          await sendLong(message.channel, formatVoiceTop(stats, period.label), message);
          return;
        }
        if (!stats.total) {
          await message.reply('В войсе пока тихо.');
          return;
        }
        const entries = voiceLog.filter((entry) => entry.ts >= period.since && entry.ts <= now);
        let text = '';
        try {
          const result = await brain.complete(
            buildVoiceDigestMessages({ entries, stats, label: period.label }),
            { maxTokens: 500, temperature: 0.8, timeoutMs: 30000 },
          );
          if (result?.ok) text = cleanDigest(result.text);
        } catch (e) {
          log('Итоги войса:', e.message);
        }
        if (!text) text = fallbackVoiceDigest(stats, period.label);
        await sendLong(message.channel, `🎙 **Итоги войса — ${period.label}**\n${text}`, message);
        return;
      }
    }

    // ===== Быстрые утилиты =====
    if (base === 'погода' || base === 'weather') {
      const city = content.replace(/^!\S+\s*/, '').trim() || 'Москва';
      const res = await fetchWeather(city);
      await message.reply({ content: res.ok ? res.text : res.error, allowedMentions: { parse: [] } });
      return;
    }

    if (base === 'курс' || base === 'rates') {
      const raw = content.replace(/^!\S+\s*/, '').trim().toLowerCase().split(/\s+/)[0] || '';
      const aliases = { доллар: 'USD', доллары: 'USD', бакс: 'USD', евро: 'EUR' };
      const code = aliases[raw] || raw.toUpperCase();
      const codes = code ? [code] : ['USD', 'EUR'];
      if (code && !/^[A-Z]{3}$/.test(code)) {
        await message.reply('Формат: !курс usd или !курс eur');
        return;
      }
      const now = Date.now();
      if (!ratesCache || now - ratesCacheAt >= RATES_TTL_MS) {
        const res = await fetchRates();
        if (!res.ok) {
          await message.reply(res.error);
          return;
        }
        ratesCache = res.data;
        ratesCacheAt = now;
      }
      await message.reply({
        content: `Курс ЦБ:\n${formatRates(ratesCache, codes)}`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (base === 'пинг') {
      const parsed = parsePingTarget(content.replace(/^!\S+\s*/, '').trim());
      if (!parsed.ok) {
        await message.reply(`${parsed.error}\nПример: !пинг play.example.com:25565`);
        return;
      }
      const ms = await tcpPing(parsed.host, parsed.port);
      await message.reply({
        content: ms === null
          ? `❌ ${parsed.host}:${parsed.port} не отвечает (таймаут 3 с).`
          : `🏓 ${parsed.host}:${parsed.port} — ${ms} мс`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    // ===== ИИ-шутки и рандом =====
    if (base === 'предсказание' || base === 'гороскоп') {
      const kind = base === 'гороскоп' ? 'horoscope' : 'prediction';
      const now = Date.now();
      const date = jokeDateKey(now);
      const cacheKey = `${kind}:${message.author.id}`;
      const cached = jokeCache.get(cacheKey);
      if (cached && cached.date === date) {
        await message.reply(cached.text);
        return;
      }
      const name = serverName(message.author, message.member);
      const birthday = birthdayState.users[message.author.id] || null;
      let text = '';
      try {
        const result = await brain.complete(
          buildJokeMessages(kind, { name, knowledge: peopleKnowledge(name), birthday, now }),
          { maxTokens: 220, temperature: 0.95, timeoutMs: 20000 },
        );
        if (result?.ok) text = cleanDigest(result.text);
      } catch (e) {
        log('ИИ-шутка:', e.message);
      }
      if (!text) text = fallbackJoke(kind, { name, birthday });
      jokeCache.set(cacheKey, { date, text });
      const title = kind === 'horoscope' ? '♈ Гороскоп' : '🔮 Предсказание';
      await message.reply({ content: `${title}:\n${text}`, allowedMentions: { parse: [] } });
      return;
    }

    if (base === 'монетка') {
      await message.reply(`🪙 ${flipCoin()}`);
      return;
    }

    if (base === 'орел') {
      await message.reply(`🪙 Орел!`);
      return;
    }

    if (base === 'решка') {
      await message.reply(`🪙 Решка!`);
      return;
    }

    if (base === 'кубик') {
      const parsed = parseDice(content.replace(/^!\S+\s*/, ''));
      if (!parsed.ok) {
        await message.reply(parsed.error);
        return;
      }
      await message.reply(`🎲 Выпало: ${rollDie(parsed.sides)} (кубик ${parsed.sides})`);
      return;
    }

    if (base === 'выбери') {
      const parsed = parseChoose(content.replace(/^!\S+\s*/, ''));
      if (!parsed.ok) {
        await message.reply(parsed.error);
        return;
      }
      await message.reply(`🤔 Я выбираю: **${pickChoice(parsed.options)}**`);
      return;
    }

    // ===== Простые ответы =====
    const NEW_COMMANDS = [
      'напомни', 'напоминания', 'забудь', 'цитата', 'цитаты', 'опрос', 'нарисуй', 'дайджест',
      'др', 'днюха', 'погода', 'курс', 'пинг',
      'предсказание', 'гороскоп', 'монетка', 'кубик', 'выбери',
    ];
    const replies = {
      ping: 'pong',
      stats: 'Бот онлайн. Пишет в #чатъ',
      жру: 'Я сейчас жру',
      возможности: getCapabilitiesSummary(),
      who: 'Напиши !кто <имя>',
      help: `Команды: !ping, !stats, !жру, !люди, !кто <имя>, !time, !server, !user, !avatar, !whois, !invite, !say, !sound, !sounds, !voice on/off/log, !скип, !цундере (!цун), !фембой (!фем, !femboy).\nРежимы переключаются одной командой: !цундере / !цун и !фембой / !фем.\nВойс: !топ войса [день|7д|всё], !итоги войса [период].\nПолезное: !напомни 30м ... / !напомни каждый день 9:00 ..., !напоминания, !забудь N, !др 12.05, !др (список или «удалить»), !погода [город], !курс [usd|eur], !пинг host[:port].\nРазвлечения: !дайджест, !нарисуй, !предсказание, !гороскоп, !монетка, !кубик [N], !выбери A | B.`,
      time: `Сейчас ${formatLocal()} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
      server: 'Это сервер не GARTIС',
      user: `Твой ник: ${serverName(message.author, message.member)}\nЮз: ${message.author.username}`,
      avatar: `Аватар: ${message.author.displayAvatarURL({ dynamic: true })}`,
      whois: `ID: ${message.author.id}\nТег: ${message.author.tag}`,
      invite: 'Ссылка-приглашение: https://discord.com/oauth2/authorize?client_id=1578135696705593424&scope=bot&permissions=101376',
      vote: 'Голосовать можно тут: discord.gg/...',
      pingpong: 'Пинг-Понг!',
      hello: 'Привет!',
      bye: 'Пока!',
      lol: 'LoL)',
      cringe: 'Кринж...',
      sus: 'Sus...',
      toxic: 'Токсично',
      gg: 'GG',
      wp: 'Well played',
      report: 'Сообщение отправлено в поддержку',
      suggest: 'Suggestion',
      pingtest: 'Пинг check',
      bot: 'Я бот',
      nope: 'Nope',
      maybe: 'Maybe',
      idk: "I don't know",
      lenny: '( ͡° ͜ʖ ͡°)',
      shrug: '¯\\_(ツ)_/¯',
      tableflip: '(╯°□°）╯︵ ┻━┻',
      unflip: '┻━┻︵ (°□°)︵ ︵ ┻━┻',
      meme: 'Мем дня',
      roast: 'Роаст',
      compliment: 'Комплимент',
      n: 'https://media.discordapp.net/attachments/1003470289499340850/1004065785242730607/wqolsfkjwefe.gif',
      chicken: 'https://cdn.discordapp.com/attachments/1042894208794624072/1139474342900682852/attachment-7.gif?ex=6b13216d&is=6b11cfed&hm=6c700cea0a6831ee3f8cec4e970e4fd752247bb537ad4b9600f3233db58b803c&',
      kfc: 'https://cdn.discordapp.com/attachments/1042894208794624072/1139474342900682852/attachment-7.gif?ex=6b13216d&is=6b11cfed&hm=6c700cea0a6831ee3f8cec4e970e4fd752247bb537ad4b9600f3233db58b803c&',
      z: '```\nZZZZZZZZZZZZZZZZ\nZZZZZZZZZZZZZZZZ\n            ZZZZ\n           ZZZZ\n          ZZZZ\n         ZZZZ\n        ZZZZ\n       ZZZZ\n      ZZZZ\n     ZZZZ\n    ZZZZ\n   ZZZZ\n  ZZZZ\nZZZZZZZZZZZZZZZZ\nZZZZZZZZZZZZZZZZ\n```',
    };
    const reply = base === 'features' || base === 'чтоумеешь' || base === 'chayoumeesh'
      ? getCapabilitiesSummary()
      : replies[base] || `Неизвестная команда: ${base}\nНапиши !help.`;
    await sendLong(message.channel, reply, message);
    return;
  }

  const displayName = serverName(message.author, message.member);
  const cleanText = stripBotAddress(content
    .replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '')
    .replace(/<@!?(\d+)>/g, (raw, id) => {
      const mem = message.mentions.members?.get(id);
      return mem ? `${serverName(mem.user, mem)} (юзер ${mem.user.username})` : raw;
    }));
  brain.rememberChat({ author: displayName, text: cleanText || content, isBot: false });
  noteWords(message.author.id, content);

  let replyToBot = false;
  if (message.reference?.messageId) {
    const ref = await message.fetchReference().catch(() => null);
    replyToBot = ref?.author?.id === client.user.id;
  }

  if (!shouldReply({
    text: content,
    authorIsBot: message.author.bot,
    isSelf: message.author.id === client.user.id,
    mentioned: message.mentions.has(client.user),
    replyToBot,
  })) return;

  // Собираем изображения из вложений, embed и ссылок Discord (только картинки, до 8 МБ)
  const images = collectImageAttachments(message.attachments.values(), content, message.embeds);
  const files = collectTextAttachments(message.attachments.values());

  const result = await brain.ask({
    authorName: displayName,
    text: cleanText || content,
    source: 'text',
    knowledge: peopleKnowledge(displayName),
    images,
    files,
  });
  if (!result) return;

  if (result.ok) {
    brain.rememberChat({ author: client.user.username, text: result.text, isBot: true });
    await sendLong(message.channel, result.text, message);
    if (botSettings.tts) speak(result.text);
  } else if (result.notice) {
    await message.reply({ content: result.notice, allowedMentions: { repliedUser: false } });
  }
}

client.on(Events.MessageCreate, (message) => {
  // Голосовые архивируются в handleVoiceMessage — уже с расшифровкой.
  const isVoice = isVoiceMessage({
    hasFlag: message.flags.has(MessageFlags.IsVoiceMessage),
    attachments: [...message.attachments.values()],
  });
  if (archive && message.channelId === channelId && !isVoice) {
    void archive.save(message);
  }

  void handleChatMessage(message, { source: 'text' });
});

client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
  try {
    if (!archive || newMessage.channelId !== channelId) return;

    let next = newMessage;
    if (next.partial) {
      next = await next.fetch().catch(() => null);
      if (!next) return;
    }

    if (oldMessage?.content != null && oldMessage.content === next.content) return;
    if (!next.editedTimestamp) return;

    if (await archive.saveEdit(next)) log(`Архив: правка ${next.id}.`);
  } catch (e) {
    log('Архив (правка):', e.message);
  }
});

client.on(Events.MessageDelete, (message) => {
  if (!archive || message.channelId !== channelId) return;
  void archive.saveDelete(message);
  log(`Архив: удаление ${message.id}.`);
});

client.on(Events.MessageBulkDelete, (messages, channel) => {
  if (!archive || channel?.id !== channelId) return;
  for (const message of messages.values()) void archive.saveDelete(message);
  log(`Архив: массовое удаление ${messages.size} сообщений.`);
});

// Dead chat: если в канале тихо 8 часов — кидаем гифку
setInterval(async () => {
  try {
    if (!channelId) return;
    if (Date.now() - lastActivity < DEAD_CHAT_MS) return;
    const ch = await client.channels.fetch(channelId).catch(() => null);
    if (!ch) return;
    markActivity();
    await ch.send(DEAD_CHAT_GIF);
    log('Dead chat: 8 часов тишины, отправил гифку.');
  } catch (e) {
    log('Ошибка dead-chat:', e.message);
  }
}, 5 * 60 * 1000); // проверка каждые 5 минут

// ===== Локальные звуки из папки eblani =====
const SOUND_CHECK_MS = 5 * 1000;
const SOUND_DIR = path.join(ROOT, 'eblani');
const SOUND_EXT = new Set(['.mp3', '.m4a', '.wav', '.ogg', '.opus', '.flac', '.aac', '.webm']);
const SOUND_MAX_BYTES = 30 * 1024 * 1024; // слишком длинные записи не играем

let soundboard = [];
let greetSounds = [];
let byeSounds = [];
let nextSoundAt = 0;
let soundPlayer = null;
let soundBulkRunning = false;
let soundBulkStop = false;

// ===== Автомемы из войса: громкие фразы режем в eblani/мемы =====
const MEME_DIR = path.join(SOUND_DIR, 'мемы');
const memeStore = createMemeStore({
  dir: MEME_DIR,
  indexFile: path.join(MEME_DIR, 'memes.json'),
  logger: log,
});
let lastMemeAt = Math.max(0, ...memeStore.all().map((m) => Number(m.at) || 0));
let memeHourStart = Date.now();
let memeHourCount = 0;

// Последние N фраз из голосового канала — контекст для уловки мему (смех/мат после фразы).
const MELLO_MAX_CONTEXT = 12;

async function maybeSaveMeme(entry) {
  try {
    if (!botSettings.memes || !voiceEnabled) return;
    const text = String(entry?.text || '').trim();
    const context = (await brain?.getVoiceLog?.(MELLO_MAX_CONTEXT) || [])
      .map((item) => item.text)
      .filter(Boolean);
    const { auto } = scoreUtterance({
      text,
      rms: entry?.rms,
      peak: entry?.peak,
      seconds: entry?.seconds,
      context,
    });
    if (!auto) return;

    const at = Date.now();
    if (at - memeHourStart >= 3_600_000) {
      memeHourStart = at;
      memeHourCount = 0;
    }
    if (!canAutoClip({ now: at, lastAt: lastMemeAt, hourCount: memeHourCount }).ok) return;
    if (isDuplicateMeme(memeStore.all(), { userId: entry.userId, text, now: at })) return;

    const member = client.guilds.cache.get(guildId)?.members?.cache?.get(entry.userId) || null;
    const user = serverName(client.users.cache.get(entry.userId) || member?.user, member);
    const record = await memeStore.add({
      pcm: entry.pcm,
      name: memeFileName({ at, user, text }),
      meta: {
        userId: entry.userId,
        user,
        text,
        seconds: Math.round(entry.seconds * 10) / 10,
      },
    });
    lastMemeAt = at;
    memeHourCount += 1;
    memeStore.prune();
    log(`Автомем: «${text.slice(0, 60)}» → ${record.file}`);
  } catch (e) {
    log('Автомем:', e.message);
  }
}

// Ротация: один и тот же звук возвращается только после 30–40 других.
const SOUND_ROTATION_FILE = path.join(ROOT, 'sound-rotation.json');
const soundRotation = createSoundRotation({ minGap: 30, maxGap: 40 });
let rotationDirty = false;

try {
  soundRotation.restore(loadJson(SOUND_ROTATION_FILE, {}));
} catch {
  // битый файл — начинаем с чистой ротации
}
log(`Ротация звуков: пауза ${soundRotation.minGap}–${soundRotation.maxGap}, сыграно ${soundRotation.playCount}.`);

function saveSoundRotation() {
  if (!rotationDirty) return;
  try {
    saveJson(SOUND_ROTATION_FILE, soundRotation.snapshot());
    rotationDirty = false;
  } catch (e) {
    log('Не сохранил sound-rotation.json:', e.message);
  }
}
setInterval(saveSoundRotation, 5000);

// ===== Триггер-слова в живой речи =====
const TRIGGERS_FILE = path.join(ROOT, 'triggers.json');
const TRIGGER_COOLDOWN_MS = 20 * 1000;
const TRIGGER_GLOBAL_COOLDOWN_MS = 5 * 1000;
let triggers = {};
const triggerLast = new Map();
const missingTriggers = new Set();
let lastTriggerAt = 0;

function loadTriggers() {
  try {
    const { triggers: parsed, error } = parseTriggersWithError(
      fs.readFileSync(TRIGGERS_FILE, 'utf8'),
    );
    triggers = parsed;
    missingTriggers.clear();
    if (error) {
      log(`triggers.json: ${error} — триггеры выключены.`);
    }
  } catch (e) {
    log('triggers.json: не удалось загрузить —', e.message);
  }
}

function refreshSounds() {
  try {
    const files = fs.readdirSync(SOUND_DIR).filter((f) => SOUND_EXT.has(path.extname(f).toLowerCase()));
    soundboard = files.map((f) => ({ name: f, path: path.join(SOUND_DIR, f) }));
  } catch {
    soundboard = [];
  }
  greetSounds = [];
  byeSounds = [];
}

function findSoundByName(name) {
  return soundboard.find((s) => s.name.toLowerCase() === name.toLowerCase()) || null;
}

setInterval(async () => {
  try {
    if (!guildId) return;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;
    if (!getVoiceConnection(guild.id)) return;
    if (humansInChannel(guild, currentVoiceChannelId()) === 0) {
      void leaveIfEmpty(guild);
      return;
    }
    if (!botSettings.sounds) return;
    if (audioPending > 0) return;
    if (getSoundPlayer().state.status !== AudioPlayerStatus.Idle) return;
    if (Date.now() < nextSoundAt) return;
    scheduleNextRandomSound();
    await playRandomSound();
  } catch (e) {
    log('Ошибка случайного звука:', e.message);
  }
}, SOUND_CHECK_MS);

// Обновляем список звуков раз в 10 минут (если добавили новые)
setInterval(() => {
  refreshSounds();
}, 10 * 60 * 1000);

// ===== Голосовые каналы =====
function stopListening() {
  if (voiceCleanup) {
    try {
      voiceCleanup();
    } catch {
      // ignore
    }
    voiceCleanup = null;
  }
}

function currentVoiceChannelId() {
  if (!guildId) return null;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  return guild.members.me?.voice?.channelId || null;
}

function joinInChannel(channel, guild, { greetMembers = [], greetMember = null } = {}) {
  try {
    const conn = joinVoiceChannel({
      channelId: channel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, // «наушники» включены
      selfMute: false, // «микрофон» включён
    });
    conn.on('error', (e) => log('Ошибка голосового соединения:', e.message));
    conn.on('stateChange', (oldState, newState) => {
      voiceStatusSince = Date.now();
      if (oldState.status !== newState.status) {
        log(`Голос: ${oldState.status} → ${newState.status}.`);
      }
    });
    voiceStatusSince = Date.now();
    conn.subscribe(getSoundPlayer());
    scheduleNextRandomSound();
    stopListening();
    voiceCleanup = listenToConnection(
      conn,
      guild,
      (userId, text) => handleVoiceTranscript(userId, text),
      log,
      () => voiceEnabled,
      {
        onUtterance: (entry) => void maybeSaveMeme(entry),
        onTranscript: (entry) => recordVoiceEntry(entry),
      },
    );
    log(`Захожу в голосовой канал #${channel.name} (${channel.id}); микрофон и наушники включены.`);

    const toGreet = greetMembers.length ? greetMembers : (greetMember ? [greetMember] : []);
    for (const member of toGreet) {
      void entersState(conn, VoiceConnectionStatus.Ready, 15000)
        .then(() => playFx('greet', member))
        .catch(() => {});
    }
    return conn;
  } catch (e) {
    log('Не удалось зайти в голосовой канал:', e.message);
    return null;
  }
}

function joinOccupiedVoice() {
  if (!guildId || !botSettings.autoJoin) return null;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  const occupied = guild.channels.cache.find(
    (vc) => vc.isVoiceBased?.() && vc.members?.some((m) => !m.user.bot),
  );
  const humans = occupied?.members?.filter((m) => !m.user.bot) || [];
  if (!occupied || getVoiceConnection(guild.id) || humans.length === 0) return null;
  return joinInChannel(occupied, guild, { greetMembers: humans });
}

function humansInChannel(guild, channelId) {
  if (!channelId) return 0;
  const ch = guild.channels.cache.get(channelId);
  return ch ? ch.members.filter((m) => !m.user.bot).size : 0;
}

async function leaveIfEmpty(guild, byeDone = null) {
  const conn = getVoiceConnection(guild.id);
  if (!conn) return;
  const myChannelId = guild.members.me?.voice?.channelId || conn.joinConfig?.channelId || null;

  if (!myChannelId) {
    stopListening();
    try {
      conn.destroy();
    } catch {
      // уже уничтожено
    }
    return;
  }
  if (humansInChannel(guild, myChannelId) > 0) return;

  const minWait = new Promise((resolve) => setTimeout(resolve, 3000));
  const maxWait = new Promise((resolve) => setTimeout(resolve, 8000));
  const byeWait = byeDone ? Promise.resolve(byeDone).catch(() => {}) : Promise.resolve();
  await Promise.race([Promise.all([minWait, byeWait]), maxWait]);

  const stillAlone = shouldLeaveEmpty({
    connection: conn,
    currentConnection: getVoiceConnection(guild.id),
    channelId: myChannelId,
    currentChannelId: guild.members.me?.voice?.channelId || conn.joinConfig?.channelId || null,
    humans: humansInChannel(guild, myChannelId),
  });
  if (!stillAlone) return;

  stopListening();
  try {
    conn.destroy();
  } catch {
    // уже уничтожено
  }
  log('В голосовом канале никого не осталось — выхожу.');
}

// ===== Озвучка ответов в голосовом канале (Piper) =====
const speechQueue = [];
let speaking = false;

function inVoiceWithPeople() {
  if (!guildId) return false;
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return false;
  if (!getVoiceConnection(guildId)) return false;
  return humansInChannel(guild, currentVoiceChannelId()) > 0;
}

// Все звуки и озвучка идут через одну очередь, чтобы не перебивать друг друга.
let audioChain = Promise.resolve();
let audioPending = 0;
// Скип: токен растёт при каждом !скип, чтобы уже начатая подготовка звука
// (транскод/синтез) не вылезла в канал после обрыва.
let audioSkipToken = 0;
const playbackWaiters = new Set();

function enqueueAudio(task) {
  audioPending += 1;
  const run = audioChain.then(task, task);
  audioChain = run.catch(() => {}).finally(() => {
    audioPending -= 1;
  });
  return run;
}

function waitForPlaybackEnd(player, timeoutMs = 120000, conn = null) {
  if (conn && conn.state.status === VoiceConnectionStatus.Destroyed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let started = false;
    let finished = false;
    const onPlaying = () => {
      started = true;
    };
    const onIdle = () => {
      if (started) done();
    };
    const onState = (_old, next) => {
      if (next.status === VoiceConnectionStatus.Destroyed) done();
    };
    const done = () => {
      if (finished) return;
      finished = true;
      playbackWaiters.delete(done);
      clearTimeout(timer);
      player.off(AudioPlayerStatus.Playing, onPlaying);
      player.off(AudioPlayerStatus.Idle, onIdle);
      if (conn) conn.off('stateChange', onState);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    playbackWaiters.add(done);
    player.on(AudioPlayerStatus.Playing, onPlaying);
    player.on(AudioPlayerStatus.Idle, onIdle);
    if (conn) conn.on('stateChange', onState);
  });
}

/**
 * Мгновенно обрывает текущий звук/озвучку и чистит очередь.
 * Возвращает, было ли что скипать, и сколько фраз выкинуто.
 */
function skipAudio() {
  const player = soundPlayer;
  const playing = Boolean(player && player.state.status !== AudioPlayerStatus.Idle);
  const queued = speechQueue.splice(0);
  for (const item of queued) item.resolve?.(false);

  const hadWork = playing || audioPending > 0 || queued.length > 0;
  audioSkipToken += 1;

  if (player) {
    try {
      player.stop(true);
    } catch (e) {
      log('Скип звука:', e.message);
    }
  }
  // Разбудить ожидающих окончания, если плеер ещё не успел перейти в Playing.
  for (const done of [...playbackWaiters]) done();

  return { hadWork, dropped: queued.length };
}

/** Ставит текст в очередь на озвучку. force — говорить даже если в канале нет людей. */
// Discord не присылает боту его собственный звук. Чтобы «слух» был полным,
// запоминаем то, что бот сказал или проиграл, в общую голосовую память.
function rememberOwnVoice(text, { kind = 'speech' } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return;
  brain.rememberVoice({
    author: client.user?.username || 'не опездол',
    text: clean,
    isBot: true,
    kind,
  });
}

function speak(text, { force = false, stripEmoji = true, emojiToSpeech: useEmojiToSpeech = false } = {}) {
  if (!guildId || !getVoiceConnection(guildId)) return Promise.resolve(false);
  if (!force && !inVoiceWithPeople()) return Promise.resolve(false);

  let processed = text;
  if (useEmojiToSpeech) {
    processed = emojiToSpeech(text);
  } else if (stripEmoji) {
    processed = stripForSpeech(text);
  }
  const clean = truncateForSpeech(processed);
  if (!clean) return Promise.resolve(false);

  if (speechQueue.length >= 5) {
    const dropped = speechQueue.shift();
    dropped?.resolve?.(false);
  }

  return new Promise((resolve) => {
    // Голос выбираем в момент постановки фразы, чтобы он совпадал с режимом ответа.
    const voice = botSettings.tsundere ? 'tsundere' : botSettings.femboy ? 'femboy' : 'default';
    speechQueue.push({ text: clean, voice, resolve });
    void pumpSpeechQueue();
  });
}

async function pumpSpeechQueue() {
  if (speaking) return;
  speaking = true;
  try {
    while (speechQueue.length) {
      if (!guildId || !getVoiceConnection(guildId)) {
        for (const item of speechQueue.splice(0)) item.resolve?.(false);
        break;
      }
      const item = speechQueue.shift();
      const token = audioSkipToken;
      try {
        await enqueueAudio(async () => {
          if (token !== audioSkipToken) return false;
          const conn = guildId ? getVoiceConnection(guildId) : null;
          if (!conn) throw new Error('нет голосового соединения');
          const guild = guildId ? client.guilds.cache.get(guildId) : null;
          const expectedChannelId = guild?.members.me?.voice?.channelId || null;

          const ogg = await tts.synthesize(item.text, { voice: item.voice });
          let buf;
          try {
            buf = fs.readFileSync(ogg);
          } finally {
            fs.rmSync(ogg, { force: true });
          }

          if (token !== audioSkipToken) return false;

          if (expectedChannelId && guild?.members.me?.voice?.channelId !== expectedChannelId) {
            throw new Error('канал сменился');
          }

          const player = getSoundPlayer();
          // PassThrough — бинарный поток; Readable.from(buf) даёт object mode,
          // на котором demuxProbe падает.
          const stream = new PassThrough();
          stream.end(buf);
          const done = waitForPlaybackEnd(player, 120000, conn);
          player.play(
            createAudioResource(stream, {
              inputType: StreamType.OggOpus,
              metadata: { tts: true },
            }),
          );
          // Discord не отдаёт боту его собственный звук, поэтому «слышим себя»
          // сами: запоминаем фразу в ту же голосовую память, что и речь людей.
          rememberOwnVoice(item.text);
          log(`Озвучиваю: «${item.text.slice(0, 80)}${item.text.length > 80 ? '…' : ''}».`);
          await done;
        });
        item.resolve?.(token === audioSkipToken);
      } catch (e) {
        log('Озвучка:', e.message);
        item.resolve?.(false);
      }
    }
  } finally {
    speaking = false;
  }
}

// ===== Приветствие и прощание в войсе =====
const FX_COOLDOWN_MS = 10 * 1000;
let lastFxAt = 0;

function playFx(kind, member) {
  if (!guildId || !getVoiceConnection(guildId)) return Promise.resolve(false);
  if (Date.now() - lastFxAt < FX_COOLDOWN_MS) return Promise.resolve(false);
  if (audioPending > 0) return Promise.resolve(false);

  const speech = buildFxSpeech(kind, member, botSettings);

  // Приветствие всегда озвучиваем с именем, звук из eblani для входа не берём.
  if (kind === 'greet') {
    if (!speech) return Promise.resolve(false);
    lastFxAt = Date.now();
    log(`Войс-фикс: привет → «${speech}».`);
    return speak(speech);
  }

  const sound = pickFxSound(
    { greet: greetSounds, bye: byeSounds, all: soundboard },
    kind,
    Math.random,
    soundRotation.isAvailable,
  );
  if (!sound && !speech) return Promise.resolve(false);

  lastFxAt = Date.now();
  const guild = client.guilds.cache.get(guildId);
  const expectedChannelId = guild?.members.me?.voice?.channelId || null;

  if (sound) {
    log(`Войс-фикс: пока → «${sound.name}».`);
    return playSound(sound, { expectedChannelId });
  }

  return speak(speech, { force: true });
}

// Конвертируем звук в Opus заранее: встроенный ffmpeg из prism-media
// падает на этом ПК (ERR_METHOD_NOT_IMPLEMENTED: FFmpeg._write).
function soundToOgg(inputPath) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('ffmpeg-static не установлен'));
      return;
    }
    const proc = spawn(ffmpegPath, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', inputPath,
      '-c:a', 'libopus', '-b:a', '96k', '-ar', '48000', '-ac', '2',
      '-f', 'ogg', 'pipe:1',
    ]);
    const chunks = [];
    let err = '';
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => { err = `${err}${c}`.slice(-2000); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg exited ${code}: ${err.slice(-500)}`));
        return;
      }
      const buf = Buffer.concat(chunks);
      if (!buf.length) reject(new Error('ffmpeg вернул пустой файл'));
      else resolve(buf);
    });
  });
}

async function playSound(sound, { expectedChannelId = currentVoiceChannelId() } = {}) {
  try {
    const stat = fs.statSync(sound.path);
    if (!stat.size || stat.size > SOUND_MAX_BYTES) {
      log(`Звук «${sound.name}» пропущен: пустой или больше ${Math.round(SOUND_MAX_BYTES / 1024 / 1024)} МБ.`);
      return false;
    }
  } catch (e) {
    log(`Звук «${sound.name}» не найден: ${e.message}`);
    return false;
  }

  const token = audioSkipToken;
  return enqueueAudio(async () => {
    if (token !== audioSkipToken) return false;
    const conn = guildId ? getVoiceConnection(guildId) : null;
    if (!conn) throw new Error('нет голосового соединения');
    const guild = guildId ? client.guilds.cache.get(guildId) : null;
    const expectedChannel = guild?.members.me?.voice?.channelId || null;

    if (expectedChannelId && expectedChannel !== expectedChannelId) {
      throw new Error('канал сменился');
    }

    let buf;
    try {
      buf = await soundToOgg(sound.path);
    } catch (e) {
      log(`Не удалось подготовить звук «${sound.name}»: ${e.message}`);
      return false;
    }
    if (token !== audioSkipToken) return false;

    const player = getSoundPlayer();
    const stream = new PassThrough();
    stream.end(buf);
    const done = waitForPlaybackEnd(player, 120000, conn);
    player.play(createAudioResource(stream, {
      inputType: StreamType.OggOpus,
      metadata: { sound: true },
    }));
    // Discord не отдаёт боту его собственный звук, поэтому «слышим» его сами:
    // в голосовую память идёт имя файла и, если есть, его расшифровка.
    const cached = lookupSoundText(sound);
    const heard = cached?.text
      ? `звук «${sound.name}»: ${cached.text}`
      : `звук: ${sound.name}`;
    rememberOwnVoice(heard, { kind: 'sound' });
    log(`Играю звук: «${sound.name}».`);
    await done;
  });
}

function getSoundPlayer() {
  if (!soundPlayer) {
    soundPlayer = createAudioPlayer();
    // ffmpeg может упасть на битом файле — не даём ошибке стать uncaughtException
    soundPlayer.on('error', (error) => {
      log('Ошибка аудиоплеера:', error.message || error);
    });
  }
  return soundPlayer;
}

async function playRandomSound() {
  if (!soundboard.length) return false;
  const chosen = soundRotation.pick(soundboard);
  if (!chosen) return false;
  soundRotation.markPlayed(chosen);
  rotationDirty = true;
  log(`Играю звук: «${chosen.name}». Вернётся после ${soundRotation.minGap}–${soundRotation.maxGap} других звуков.`);
  return playSound(chosen);
}

function soundDelayMs() {
  const sec = Number(botSettings.soundDelaySec);
  return (Number.isFinite(sec) && sec >= 0 ? sec : SOUND_DELAY_DEFAULT_SEC) * 1000;
}

function scheduleNextRandomSound() {
  nextSoundAt = Date.now() + soundDelayMs();
}

// ===== Войс-лог и статистика =====
const VOICE_LOG_FILE = path.join(ROOT, 'voice-log.jsonl');

function readVoiceLogFile() {
  try {
    const raw = fs.readFileSync(VOICE_LOG_FILE, 'utf8').replace(/^\uFEFF/, '');
    const entries = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const data = JSON.parse(trimmed);
        if (data && typeof data === 'object' && typeof data.text === 'string' && data.text.trim()) {
          entries.push(data);
        }
      } catch {
        // битая строка не должна ронять весь лог
      }
    }
    return entries;
  } catch (e) {
    if (e?.code !== 'ENOENT') log(`Не удалось прочитать ${path.basename(VOICE_LOG_FILE)}: ${e.message}`);
    return null;
  }
}

function loadVoiceLog() {
  const existing = readVoiceLogFile();
  if (existing !== null) return existing;

  // Файла ещё нет — один раз импортируем историю фраз из bot.log.
  let imported = [];
  try {
    imported = importVoiceLogFromText(fs.readFileSync(LOG_FILE, 'utf8'));
  } catch {
    imported = [];
  }
  if (imported.length) {
    try {
      fs.writeFileSync(
        VOICE_LOG_FILE,
        `${imported.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
      );
      log(`Войс-лог: импортировал ${imported.length} старых фраз из bot.log.`);
    } catch (e) {
      log('Не сохранил voice-log.jsonl:', e.message);
    }
  }
  return imported;
}

let voiceLog = loadVoiceLog();

function recordVoiceEntry(entry) {
  const text = String(entry?.text || '').trim();
  if (!text) return;
  const userId = entry?.userId || '';
  const guild = guildId ? client.guilds.cache.get(guildId) : null;
  const member = guild?.members?.cache?.get(userId) || null;
  const user = client.users.cache.get(userId) || member?.user || null;
  const name = serverName(user, member);
  const record = {
    ts: Number.isFinite(entry?.at) ? entry.at : Date.now(),
    userId,
    name,
    text,
    seconds: Number.isFinite(entry?.seconds) ? Math.round(entry.seconds * 10) / 10 : null,
    rms: Number.isFinite(entry?.rms) ? entry.rms : null,
    peak: Number.isFinite(entry?.peak) ? entry.peak : null,
  };
  voiceLog.push(record);
  try {
    fs.appendFile(VOICE_LOG_FILE, `${JSON.stringify(record)}\n`, (e) => {
      if (e) log('voice-log.jsonl:', e.message);
    });
  } catch (e) {
    log('voice-log.jsonl:', e.message);
  }
}

// ===== Дни рождения =====
const BIRTHDAYS_FILE = path.join(ROOT, 'birthdays.json');
const loadedBirthdays = loadJson(BIRTHDAYS_FILE, null);
let birthdayState = {
  ...(loadedBirthdays && typeof loadedBirthdays === 'object' ? loadedBirthdays : {}),
  users: loadedBirthdays?.users && typeof loadedBirthdays.users === 'object' ? loadedBirthdays.users : {},
  lastToday: typeof loadedBirthdays?.lastToday === 'string' ? loadedBirthdays.lastToday : '',
  lastTomorrow: typeof loadedBirthdays?.lastTomorrow === 'string' ? loadedBirthdays.lastTomorrow : '',
};

function birthdayEntries() {
  return Object.entries(birthdayState.users || {})
    .map(([userId, info]) => ({ userId, ...(info || {}) }));
}

// ===== Напоминания =====
const REMINDERS_FILE = path.join(ROOT, 'reminders.json');
let reminders = Array.isArray(loadJson(REMINDERS_FILE, [])) ? loadJson(REMINDERS_FILE, []) : [];

// ===== Цитатник =====
const QUOTES_FILE = path.join(ROOT, 'quotes.json');
let quotes = loadJson(QUOTES_FILE, []);

// ===== Опросы =====
const POLLS_FILE = path.join(ROOT, 'polls.json');
let polls = prunePolls(loadJson(POLLS_FILE, []), Date.now());
saveJson(POLLS_FILE, polls);

// ===== Картинки =====
let lastDrawAt = 0;

// ===== Курсы валют =====
const RATES_TTL_MS = 30 * 60 * 1000;
let ratesCache = null;
let ratesCacheAt = 0;

// ===== Кэш ИИ-шуток на день =====
const jokeCache = new Map();

async function deliverReminder(reminder) {
  const guild = guildId ? client.guilds.cache.get(guildId) : null;
  const channel = guild?.channels.cache.get(reminder.channelId)
    || await client.channels.fetch(reminder.channelId).catch(() => null)
    || client.channels.cache.get(channelId)
    || await client.channels.fetch(channelId).catch(() => null);
  if (!channel) return;

  const late = reminder.late ? ' (пока я лежал)' : '';
  const body = `⏰ <@${reminder.userId}>${late} ${reminder.text}`;
  const payload = { content: body, allowedMentions: { users: [reminder.userId], parse: [] } };

  if (reminder.dm) {
    const user = await client.users.fetch(reminder.userId).catch(() => null);
    if (user) {
      try {
        await user.send(`⏰${late} ${reminder.text}`);
        return;
      } catch {
        // ЛС закрыты — пишем в канал
      }
    }
  }

  try {
    const source = reminder.messageId
      ? await channel.messages.fetch(reminder.messageId).catch(() => null)
      : null;
    if (source) await source.reply(payload);
    else await channel.send(payload);
  } catch (e) {
    log(`Напоминание ${reminder.id}: ошибка доставки — ${e.message}`);
  }
}

async function deliverReminders() {
  if (!guildId || !reminders.length) return;
  const now = Date.now();
  const { due, dropped, keep } = selectDue(reminders, now);
  if (!due.length && !dropped.length) return;
  if (dropped.length) log(`Пропущено просроченных напоминаний: ${dropped.length}.`);
  const nextDaily = due
    .map((reminder) => {
      const { late, ...base } = reminder;
      return rescheduleReminder(base, now);
    })
    .filter(Boolean);
  reminders = [...keep, ...nextDaily];
  saveJson(REMINDERS_FILE, reminders); // убираем/переносим до отправки, чтобы не задублировать
  for (const reminder of due) {
    try {
      await deliverReminder(reminder);
    } catch (e) {
      log(`Напоминание ${reminder.id}: ошибка доставки — ${e.message}`);
    }
  }
}

setInterval(() => {
  void deliverReminders();
}, 20 * 1000);

// ===== Анонсы дней рождения =====
async function deliverBirthdays() {
  try {
    if (!guildId || !channelId) return;
    const result = planBirthdayAnnouncements({
      entries: birthdayEntries(),
      now: Date.now(),
      state: birthdayState,
    });
    if (!result.messages.length) return;
    const ch = client.channels.cache.get(channelId)
      || await client.channels.fetch(channelId).catch(() => null);
    if (!ch) return;
    for (const content of result.messages) {
      await ch.send({ content, allowedMentions: { parse: ['users'] } });
    }
    birthdayState = result.state;
    saveJson(BIRTHDAYS_FILE, birthdayState);
  } catch (e) {
    log('Дни рождения:', e.message);
  }
}

setInterval(() => {
  void deliverBirthdays();
}, 60 * 1000);

// ===== Дайджест =====
const DIGEST_FILE = path.join(ROOT, 'digest.json');
let digestState = loadJson(DIGEST_FILE, { lastAutoDate: null });
let digestRunning = false;
let autoDigestRetryAt = 0;

function saveDigestState() {
  try {
    saveJson(DIGEST_FILE, digestState);
  } catch (e) {
    log('Не сохранил digest.json:', e.message);
  }
}

setInterval(async () => {
  if (!guildId || digestRunning) return;
  const now = Date.now();
  if (now < autoDigestRetryAt) return;
  if (!shouldAutoDigest({ now, lastDate: digestState.lastAutoDate })) return;

  const previous = digestState.lastAutoDate;
  const today = localDateKey(now);
  digestState = { ...digestState, lastAutoDate: today };
  saveDigestState();

  try {
    await runDigest({ hours: 24, auto: true });
  } catch (e) {
    log('Ошибка автодайджеста:', e.message);
    digestState = { ...digestState, lastAutoDate: previous };
    saveDigestState();
    autoDigestRetryAt = Date.now() + 10 * 60_000;
  }
}, 60 * 1000);

async function runDigest({ hours, auto = false }) {
  if (digestRunning) return;
  digestRunning = true;
  try {
    const guild = guildId ? client.guilds.cache.get(guildId) : null;
    const channel = guild?.channels.cache.get(channelId)
      || await client.channels.fetch(channelId).catch(() => null);
    if (!channel) throw new Error('Канал #чатъ не найден.');

    const messages = await fetchChatMessages(channel, Date.now() - hours * 3600000);
    if (!messages.length) {
      if (!auto) await channel.send('За это время в чате тихо.');
      return;
    }

    const stats = collectStats(messages);
    let text = '';
    let usedAi = false;
    // Дайджест делает только GPT-6 Luna — она умнее остальных моделей.
    const result = await brain.complete(
      buildDigestMessages({ messages, hours }),
      { maxTokens: 1500, temperature: 0.7, timeoutMs: 60000, requireComplete: true, lunaOnly: true },
    );
    if (result?.ok) {
      text = cleanDigest(result.text);
      usedAi = Boolean(text);
    }
    if (!text) text = fallbackDigest({ messages, stats, hours, now: Date.now() });

    await sendLong(channel, `📰 **Дайджест #чатъ за ${hours} ч**\n\n${text}`);
    log(`Дайджест за ${hours} ч: ${messages.length} сообщений, ${usedAi ? 'AI' : 'fallback'}.`);
  } finally {
    digestRunning = false;
  }
}

async function fetchChatMessages(channel, since, max = DIGEST_MAX_MESSAGES) {
  const all = [];
  let before = null;
  while (all.length < max) {
    const batch = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    });
    if (!batch.size) break;
    let reached = false;
    for (const m of batch.values()) {
      if (m.createdTimestamp < since) {
        reached = true;
        continue;
      }
      if (!isChatMessage(m)) continue;
      all.push({
        author: m.member?.displayName || m.author.username,
        text: m.content.trim(),
        at: m.createdTimestamp,
      });
    }
    before = batch.last()?.id || null;
    if (reached || batch.size < 100) break;
  }
  all.sort((a, b) => a.at - b.at);
  return all.slice(-max);
}

// ===== Голосовой сторож =====
// Раз в 20 секунд проверяем, что голосовое соединение живо. Discord может
// показывать бота в канале, хотя UDP/WebSocket до голосового сервера уже
// разорван. Без этого сторожa бот остаётся «в канале», но не слышит и не
// озвучивает до ручного перезапуска.
setInterval(() => {
  try {
    if (!guildId) return;
    const guild = client.guilds.cache.get(guildId);
    if (!guild) return;

    // Если Discord считает, что бот не в голосовом канале, не навязываемся:
    // возможно, его отключили вручную.
    const channelId = guild.members.me?.voice?.channelId || null;
    if (!channelId) return;
    if (humansInChannel(guild, channelId) === 0) return;

    const conn = getVoiceConnection(guild.id);
    const status = conn?.state.status || 'missing';
    const now = Date.now();
    const connecting = status === VoiceConnectionStatus.Signalling
      || status === VoiceConnectionStatus.Connecting;

    const broken = !conn || status === VoiceConnectionStatus.Disconnected
      || status === VoiceConnectionStatus.Destroyed;
    const stuck = connecting && now - voiceStatusSince > 45000;
    if (!broken && !stuck) return;
    if (now < voiceRecoverAt) return;

    voiceRecoverAt = now + 30000;
    log(`Голос: соединение не работает (${status}), переподключаюсь в #${guild.channels.cache.get(channelId)?.name || channelId}.`);
    stopListening();
    if (conn) {
      try {
        conn.destroy();
      } catch {
        // уже уничтожено
      }
    }
    const channel = guild.channels.cache.get(channelId);
    if (channel) joinInChannel(channel, guild);
  } catch (e) {
    log('Голос-сторож:', e.message);
  }
}, 20000);

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  try {
    const guild = newState.guild;
    if (!guildId || guild.id !== guildId) return;

    const myChannelId = guild.members.me?.voice?.channelId || null;
    const isBot = Boolean(newState.member?.user?.bot || oldState.member?.user?.bot);
    const action = classifyVoiceMove({
      oldChannelId: oldState.channelId,
      newChannelId: newState.channelId,
      botChannelId: myChannelId,
      isBot,
    });

    let byeDone = null;
    if (action) {
      const playback = playFx(action, newState.member || oldState.member);
      if (action === 'bye') byeDone = playback;
    }

    if (!newState.channelId) {
      // кто-то вышел из голосового
      void leaveIfEmpty(guild, byeDone);
      return;
    }
    if (isBot) return; // другие боты не считаются

    if (newState.channelId === myChannelId) return; // бот уже там

    if (!botSettings.autoJoin) return;

    const conn = getVoiceConnection(guild.id);
    if (conn && myChannelId) {
      const humans = humansInChannel(guild, myChannelId);
      if (humans > 0) return; // в старом канале ещё есть люди — не прыгаем
      stopListening();
      try {
        conn.destroy();
      } catch {
        // уже уничтожено
      }
    }

    joinInChannel(newState.channel, guild, { greetMember: conn ? null : newState.member });
  } catch (e) {
    log('Ошибка voiceStateUpdate:', e.message);
  }
});

client.once(Events.ClientReady, async (c) => {
  log(`Онлайн: ${c.user.tag} (id ${c.user.id})`);
  if (voiceEnabled) {
    startWhisperServer(log).catch((e) => log('Whisper:', e.message));
  } else {
    log('Расшифровка голоса выключена (!voice on — включить).');
  }

  try {
    c.user.setPresence({
      status: 'online',
      activities: [{ type: ActivityType.Watching, name: statusText }],
    });
  } catch (e) {
    log('Не удалось выставить статус:', e.message);
  }

  if (!channelId) {
    log('CHANNEL_ID не задан — бот онлайн, но канал для сообщений неизвестен.');
    return;
  }

  try {
    const ch = await c.channels.fetch(channelId);
    if (!ch) throw new Error('канал не найден или бот не на сервере');
    log(`Канал: #${ch.name} (${ch.id})${ch.guild ? `, сервер «${ch.guild.name}»` : ''}`);

    await syncLastActivityFromChannel(ch);

    const me = ch.guild?.members?.me;
    const perms = me ? ch.permissionsFor(me) : null;
    if (perms && !perms.has('SendMessages')) {
      log('ВНИМАНИЕ: у бота нет права «Отправлять сообщения» в этом канале.');
    }

    if (ch.guild) {
      guildId = ch.guild.id;
      refreshSounds();
      loadTriggers();
      const occupied = ch.guild.channels.cache.find(
        (vc) => vc.isVoiceBased?.() && vc.members?.some((m) => !m.user.bot),
      );
      if (occupied && !getVoiceConnection(ch.guild.id)) {
        if (botSettings.autoJoin) {
          const humans = occupied.members.filter((m) => !m.user.bot);
          joinInChannel(occupied, ch.guild, { greetMembers: humans });
        }
      }
    }
  } catch (e) {
    log(`Не удалось открыть канал ${channelId}: ${e.message}`);
  }
});

client.on(Events.Error, (e) => log('Ошибка клиента:', e));
client.on(Events.Warn, (m) => log('Предупреждение:', m));
client.on(Events.ShardDisconnect, (e, id) =>
  log(`Соединение шарда ${id} разорвано (код ${e?.code}). Переподключаюсь…`),
);
client.on(Events.ShardReconnecting, (id) => log(`Шард ${id} переподключается…`));
client.on(Events.ShardResume, (id, n) => log(`Шард ${id} восстановлен (${n} событий).`));

let controlServer = null;

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log(`Получен ${sig}, выключаюсь.`);
    savePeopleState();
    stopListening();
    stopWhisperServer();
    if (controlServer) {
      try {
        controlServer.close();
      } catch {
        // ignore
      }
    }
    try {
      client.destroy();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(PID_FILE, { force: true });
    } catch {
      // ignore
    }
    process.exit(0);
  });
}

// Защита от зацикливания: одинаковые ошибки не должны завалить bot.log
// десятками тысяч строк (бывало 229k EPIPE за ночь → лог 218 МБ).
let lastCrashSignature = '';
let lastCrashAt = 0;

function logCrash(kind, error) {
  const code = error?.code ? `:${error.code}` : '';
  const message = String(error?.message || error || '').slice(0, 200);
  const signature = `${kind}|${code}|${message}`;
  const now = Date.now();
  if (signature === lastCrashSignature && now - lastCrashAt < 10_000) return;
  lastCrashSignature = signature;
  lastCrashAt = now;
  log(kind + ':', error);
}

process.on('unhandledRejection', (e) => logCrash('unhandledRejection', e));
process.on('uncaughtException', (e) => logCrash('uncaughtException', e));

// ===== Управление из панели =====

async function sayAsBot({ text, chat, voice }) {
  const results = { ok: true, chatSaved: false, voiceSaved: false };
  if (chat) {
    const ch = client.channels.cache.get(channelId)
      || (await client.channels.fetch(channelId).catch(() => null));
    if (!ch) return { ok: false, error: 'Канал #чатъ не найден' };
    try {
      await ch.send({ content: text, allowedMentions: { parse: [] } });
      results.chatSaved = true;
      log(`Управление: сказано в чат — «${text.slice(0, 80)}».`);
    } catch (e) {
      return { ok: false, error: `Не удалось отправить в чат: ${e.message}` };
    }
  }
  if (voice) {
    if (!guildId || !getVoiceConnection(guildId)) {
      if (!results.chatSaved) return { ok: false, error: 'Бот не в голосовом канале' };
      return { ...results, ok: false, error: 'Бот не в голосовом канале' };
    }
    void speak(text, { force: true });
    results.voiceSaved = true;
    log(`Управление: озвучено в войс — «${text.slice(0, 80)}».`);
  }
  return { ok: true, chat: results.chatSaved, voice: results.voiceSaved };
}

async function reconnectVoice() {
  if (!guildId) return { ok: false, error: 'Сервер ещё не готов' };
  const guild = client.guilds.cache.get(guildId);
  const channelIdNow = guild ? guild.members.me?.voice?.channelId || null : null;
  if (!channelIdNow) return { ok: false, error: 'Бот не в голосовом канале' };
  const channel = guild.channels.cache.get(channelIdNow);
  if (!channel) return { ok: false, error: 'Голосовой канал не найден' };
  stopListening();
  const oldConn = getVoiceConnection(guild.id);
  if (oldConn) {
    try {
      oldConn.destroy();
    } catch {
      // уже уничтожено
    }
  }
  const conn = joinInChannel(channel, guild);
  if (!conn) return { ok: false, error: 'Не удалось подключиться' };
  try {
    await entersState(conn, VoiceConnectionStatus.Ready, 10000);
  } catch {
    // соединение ещё поднимается — панель покажет статус
  }
  return { ok: true, channelId: channel.id, channelName: channel.name };
}

function controlState() {
  const guild = guildId ? client.guilds.cache.get(guildId) : null;
  const conn = guild ? getVoiceConnection(guild.id) : null;
  const myChannelId = guild ? guild.members.me?.voice?.channelId || null : null;
  const channel = myChannelId && guild ? guild.channels.cache.get(myChannelId) : null;
  const humans = myChannelId && guild ? humansInChannel(guild, myChannelId) : 0;
  let aiStatus = null;
  try { aiStatus = brain.getAiStatus ? brain.getAiStatus() : null; } catch { aiStatus = null; }
  return controlStateView({
    pid: process.pid,
    settings: botSettings,
    voice: {
      connected: Boolean(conn),
      status: conn ? conn.state.status : 'missing',
      channelId: myChannelId,
      channelName: channel ? channel.name : null,
      humans,
    },
    ai: aiStatus,
  });
}

// ===== Запуск =====

// Догоняем то, что пришло, пока бот был выключен. Делаем до login,
// чтобы не спорить с живым потоком сообщений за один и тот же файл.
if (archive) {
  try {
    const { added, seeded } = await archive.catchUp({ token });
    if (seeded) log(`Архив: стартовый срез, сохранил ${added} последних сообщений.`);
    else if (added > 0) log(`Архив: догнал ${added} сообщений с прошлого запуска.`);
  } catch (e) {
    log('Архив: не удалось догнать историю:', e.message);
  }
}

try {
  await client.login(token);
  fs.writeFileSync(PID_FILE, String(process.pid));
  log(`PID ${process.pid} записан в bot.pid`);
  // Запуск служебного сервера управления
  controlServer = createControlServer({
    getState: controlState,
    say: sayAsBot,
    setSetting: setBotSetting,
    reconnectVoice,
    log,
  });
} catch (e) {
  log('Не удалось подключиться:', e.message);
  if (/token/i.test(e.message)) {
    log('Похоже, токен неверный. Скопируй заново: Developer Portal → Bot → Reset Token.');
  }
  process.exit(1);
}

