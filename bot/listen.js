import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import prism from 'prism-media';
import ffmpegPath from 'ffmpeg-static';
import { EndBehaviorType } from '@discordjs/voice';
import { ROOT, readEnv } from './env.js';
import { normalizeVoiceText } from './voice.js';
import { pcmStats, pickLoudestWindow } from './memes.js';

const ENV = readEnv();
const STT_PROVIDER = (ENV.sttProvider || 'local').toLowerCase();
const GROQ_API_KEY = ENV.groqApiKey;
const GROQ_MODEL = ENV.groqModel || 'whisper-large-v3-turbo';
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

const WHISPER_ROOT = path.join(ROOT, 'whisper');
const WHISPER_BIN = path.join(WHISPER_ROOT, 'bin-cuda', 'Release');
const WHISPER_MODEL = path.join(WHISPER_ROOT, 'models', 'ggml-small-q5_1.bin');
const WHISPER_PORT = 8123;
const WHISPER_URL = `http://127.0.0.1:${WHISPER_PORT}`;
const TMP_DIR = path.join(ROOT, 'tmp', 'voice');

// Последние фразы в памяти: нужны команде !мем, даже если Whisper ещё думает.
const RECENT_TTL_MS = 2 * 60 * 1000;
const RECENT_MAX = 20;
const recentUtterances = new Map();

function rememberUtterance(entry) {
  const now = Date.now();
  for (const [id, item] of recentUtterances) {
    if (now - item.at > RECENT_TTL_MS) recentUtterances.delete(id);
  }
  recentUtterances.set(entry.userId, entry);
  while (recentUtterances.size > RECENT_MAX) {
    const oldest = recentUtterances.keys().next().value;
    recentUtterances.delete(oldest);
  }
}

/** Последняя фраза конкретного человека (или null). */
export function getRecentUtterance(userId) {
  const item = recentUtterances.get(String(userId));
  if (!item) return null;
  if (Date.now() - item.at > RECENT_TTL_MS) {
    recentUtterances.delete(String(userId));
    return null;
  }
  return item;
}

/** Самая свежая фраза из войса (или null). */
export function getLatestUtterance() {
  let latest = null;
  for (const item of recentUtterances.values()) {
    if (Date.now() - item.at > RECENT_TTL_MS) continue;
    if (!latest || item.at > latest.at) latest = item;
  }
  return latest;
}

export const ASR_PROMPT =
  'Не опездол, опездол, бот, чат, ГАРТИС, b4ller, kitmav, мем, войс, гифка.';

const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const BITS = 16;

let logFn = console.log;
let serverProc = null;
let readyPromise = null;
let readyResolve = null;
let restartPromise = null;

function log(...args) {
  logFn(...args);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function pcmToWav(pcm) {
  const header = Buffer.alloc(44);
  const byteRate = (SAMPLE_RATE * CHANNELS * BITS) / 8;
  const blockAlign = (CHANNELS * BITS) / 8;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(BITS, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function transcribeFile(wavPath) {
  if (STT_PROVIDER === 'groq') return transcribeGroq(wavPath);
  return transcribeLocal(wavPath);
}

async function transcribeGroq(wavPath) {
  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY не задан');
  const buf = fs.readFileSync(wavPath);
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', GROQ_MODEL);
  form.append('language', 'ru');
  form.append('prompt', ASR_PROMPT);
  form.append('response_format', 'json');
  form.append('temperature', '0');

  const res = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
    body: form,
  });
  if (!res.ok) {
    const details = await res.text().catch(() => '');
    throw new Error(`Groq HTTP ${res.status}: ${details.slice(0, 200)}`);
  }
  const data = await res.json();
  return String(data.text ?? '').trim();
}

export function isWhisperDown(err) {
  if (!err) return false;
  const code = err.cause?.code;
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return true;
  if (/fetch failed/i.test(String(err.message))) return true;
  return /whisper HTTP 5\d\d/.test(String(err.message));
}

function ensureWhisperRestart() {
  if (!restartPromise) {
    restartPromise = (async () => {
      stopWhisperServer();
      const ok = await startWhisperServer(logFn);
      restartPromise = null;
      return ok;
    })();
  }
  return restartPromise;
}

async function transcribeLocal(wavPath) {
  try {
    return await transcribeLocalOnce(wavPath);
  } catch (e) {
    if (!isWhisperDown(e)) throw e;
    log(`Whisper не отвечает (${e.cause?.code || e.message}), перезапускаю.`);
    const ok = await ensureWhisperRestart();
    if (!ok) throw e;
    return transcribeLocalOnce(wavPath);
  }
}

async function transcribeLocalOnce(wavPath) {
  const buf = fs.readFileSync(wavPath);
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/wav' }), 'audio.wav');
  form.append('language', 'ru');
  form.append('prompt', ASR_PROMPT);
  form.append('response_format', 'json');
  form.append('temperature', '0');
  form.append('beam_size', '1');

  const res = await fetch(`${WHISPER_URL}/inference`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`whisper HTTP ${res.status}`);
  const data = await res.json();
  return String(data.text ?? '').trim();
}

export function cleanText(text) {
  let t = normalizeVoiceText(text).replace(/\s+/g, ' ').trim();
  t = t.replace(/^[-–—\s]+/, '');
  if (!t) return '';
  // типичные галлюцинации Whisper на тишине/музыке
  const junk = [
    /^\[.*\]$/i,
    /^\(.*\)$/i,
    /^♪+$/,
    /продолжение следует/i,
    /спасибо за просмотр/i,
    /субтитры (делал|создавал|подготовил)/i,
    /редактор субтитров/i,
    /корректор/i,
    /^музыка$/i,
  ];
  if (junk.some((re) => re.test(t))) return '';
  return t.slice(0, 1900);
}

export function startWhisperServer(logger = console.log) {
  logFn = logger;
  if (readyPromise) return readyPromise;

  fs.mkdirSync(TMP_DIR, { recursive: true });

  if (STT_PROVIDER === 'groq') {
    if (!GROQ_API_KEY) {
      log('STT: выбран Groq, но GROQ_API_KEY не задан — расшифровка работать не будет.');
    } else {
      log(`STT: Groq (${GROQ_MODEL}); локальный Whisper не используется.`);
    }
    readyPromise = Promise.resolve(true);
    readyResolve = null;
    return readyPromise;
  }

  readyPromise = new Promise((resolve) => {
    readyResolve = resolve;
  });

  fs.mkdirSync(TMP_DIR, { recursive: true });

  if (!fs.existsSync(WHISPER_BIN) || !fs.existsSync(WHISPER_MODEL)) {
    log('Whisper не найден: нет', WHISPER_BIN, 'или модели', WHISPER_MODEL);
    readyResolve(false);
    return readyPromise;
  }

  // убираем зависший сервер от прошлого запуска (только Windows)
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/F', '/IM', 'whisper-server.exe'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {});
    } catch {
      // ignore
    }
  }

  setTimeout(() => {
    try {
      serverProc = spawn(
        path.join(WHISPER_BIN, 'whisper-server.exe'),
        [
          '-m', WHISPER_MODEL,
          '-t', '6',
          '-bs', '1',
          '--host', '127.0.0.1',
          '--port', String(WHISPER_PORT),
        ],
        { cwd: WHISPER_BIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      serverProc.stdout.on('data', (d) => {
        const s = String(d).trim();
        if (s) log('whisper:', s);
      });
      serverProc.stderr.on('data', (d) => {
        const s = String(d).trim();
        if (s) log('whisper:', s);
      });
      serverProc.on('exit', (code) => {
        log(`whisper-server остановился (код ${code}).`);
        serverProc = null;
        if (readyResolve) {
          try {
            readyResolve(false);
          } catch {
            // ignore
          }
        }
        readyPromise = null;
        readyResolve = null;
      });
    } catch (e) {
      log('Не удалось запустить whisper-server:', e.message);
      readyResolve(false);
      return;
    }
    waitForServer();
  }, 1200);

  return readyPromise;
}

async function waitForServer() {
  for (let i = 0; i < 120; i += 1) {
    try {
      const r = await fetch(`${WHISPER_URL}/`, { signal: AbortSignal.timeout(1500) });
      if (r.status < 500) {
        log('whisper-server поднялся.');
        await warmUp();
        readyResolve(true);
        return;
      }
    } catch {
      // ещё не поднялся
    }
    await sleep(1000);
  }
  log('whisper-server не поднялся за 2 минуты.');
  readyResolve(false);
}

async function warmUp() {
  try {
    const silence = Buffer.alloc(SAMPLE_RATE * (BITS / 8) * CHANNELS); // 1 секунда тишины
    const wav = path.join(TMP_DIR, 'warmup.wav');
    fs.writeFileSync(wav, pcmToWav(silence));
    await transcribeFile(wav);
    fs.rmSync(wav, { force: true });
    log('Whisper прогрет, GPU готов.');
  } catch (e) {
    log('Whisper warmup:', e.message);
  }
}

export function convertToWav(
  inputPath,
  outputPath,
  { sampleRate = SAMPLE_RATE, channels = CHANNELS } = {},
) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('ffmpeg-static не установлен'));
      return;
    }
    const proc = spawn(ffmpegPath, [
      '-y',
      '-i', inputPath,
      '-ar', String(sampleRate),
      '-ac', String(channels),
      '-f', 'wav',
      outputPath,
    ]);
    let err = '';
    proc.stderr.on('data', (chunk) => {
      err = `${err}${chunk}`.slice(-4000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-500)}`));
    });
  });
}

export async function transcribePcm(pcm) {
  if (!readyPromise) startWhisperServer(logFn);
  await readyPromise;
  const wavPath = path.join(TMP_DIR, `utt-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  fs.writeFileSync(wavPath, pcmToWav(pcm));
  try {
    return cleanText(await transcribeFile(wavPath));
  } finally {
    fs.rmSync(wavPath, { force: true });
  }
}

export async function transcribeAudioFile(
  inputPath,
  logger,
  { sampleRate = SAMPLE_RATE, channels = CHANNELS } = {},
) {
  if (logger) logFn = logger;
  if (!readyPromise) startWhisperServer(logFn);
  const ok = await readyPromise;
  if (!ok) {
    readyPromise = null;
    throw new Error('Whisper не запущен');
  }

  const wavPath = path.join(
    TMP_DIR,
    `msg-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`,
  );
  try {
    await convertToWav(inputPath, wavPath, { sampleRate, channels });
    return cleanText(await transcribeFile(wavPath));
  } finally {
    fs.rmSync(wavPath, { force: true });
  }
}

/** Распознаёт локальный звук/мем: 16 кГц mono — быстрее и без лишнего веса. */
export async function transcribeSoundFile(inputPath, logger) {
  return transcribeAudioFile(inputPath, logger, { sampleRate: 16000, channels: 1 });
}

export function stopWhisperServer() {
  if (readyResolve) {
    try {
      readyResolve(false);
    } catch {
      // ignore
    }
  }
  readyPromise = null;
  readyResolve = null;
  if (serverProc) {
    try {
      serverProc.kill();
    } catch {
      // ignore
    }
    serverProc = null;
  }
}

/**
 * Слушает голосовой канал и отдаёт распознанные фразы через onText(userId, text).
 */
export function listenToConnection(
  connection,
  guild,
  onText,
  logger = console.log,
  isEnabled = () => true,
  hooks = {},
) {
  logFn = logger;
  const receiver = connection.receiver;
  const active = new Set();

  const onStart = (userId) => {
    if (!isEnabled()) return;
    if (active.has(userId)) return;
    const member = guild?.members?.cache?.get(userId);
    if (member?.user?.bot) return;

    active.add(userId);
    const opus = receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 900 },
    });
    const decoder = new prism.opus.Decoder({
      rate: SAMPLE_RATE,
      channels: CHANNELS,
      frameSize: 960,
    });
    const chunks = [];
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      active.delete(userId);
      try {
        opus.destroy();
      } catch {
        // ignore
      }
      if (!isEnabled()) return;
      const pcm = Buffer.concat(chunks);
      const seconds = pcm.length / (SAMPLE_RATE * (BITS / 8) * CHANNELS);
      if (seconds < 0.7) return;
      const stats = pcmStats(pcm);
      if (stats.rms < 0.008) return;

      // Держим в памяти не больше 12 секунд — самый громкий кусок фразы.
      // Так 10–15 последних фраз не съедают сотни мегабайт.
      const clipped = pickLoudestWindow(pcm);
      const entry = {
        userId,
        pcm: clipped.pcm,
        seconds: clipped.seconds,
        rms: clipped.rms,
        peak: clipped.peak,
        at: Date.now(),
        text: '',
        saved: false,
      };
      rememberUtterance(entry);
      try {
        hooks.onUtterance?.(entry);
      } catch (e) {
        log('onUtterance:', e.message);
      }

      Promise.resolve()
        .then(() => transcribePcm(pcm))
        .then((text) => {
          entry.text = text || '';
          try {
            hooks.onTranscript?.(entry);
          } catch (e) {
            log('onTranscript:', e.message);
          }
          if (text) return onText(userId, text);
          return null;
        })
        .catch((e) => {
          log('Распознавание:', e.message);
          // Даже если Whisper упал, громкую фразу не теряем: отдаём её без текста.
          try {
            hooks.onTranscript?.(entry);
          } catch (hookError) {
            log('onTranscript:', hookError.message);
          }
        });
    };

    opus.pipe(decoder);
    decoder.on('data', (c) => chunks.push(c));
    decoder.on('end', finish);
    opus.on('close', () => {
      try {
        decoder.end();
      } catch {
        // ignore
      }
    });
    opus.on('error', finish);
    decoder.on('error', finish);

    // не даём одному монологу копиться бесконечно
    setTimeout(() => {
      if (!finished) {
        log('Слишком длинная фраза — обрезаю.');
        finish();
      }
    }, 30_000);
  };

  receiver.speaking.on('start', onStart);

  return () => {
    receiver.speaking.off('start', onStart);
    for (const stream of receiver.subscriptions.values()) {
      try {
        stream.destroy();
      } catch {
        // ignore
      }
    }
  };
}
