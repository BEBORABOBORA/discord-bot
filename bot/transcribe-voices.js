// Расшифровка голосовых из архива через уже запущенный whisper-server (порт 8123).
// Результат — exports/voice-transcripts.json, его читает панель администратора.
//
// Запуск: npm run transcribe
// Флаги: --limit 20, --only <id>, --refresh, --dry-run,
//        --delay 250, --out FILE, --export FILE, --live FILE

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ROOT, readEnv } from './env.js';
import { convertToWav, ASR_PROMPT, cleanText } from './listen.js';
import {
  readJsonl,
  mergeHistory,
  defaultExportFile,
  defaultLiveFile,
} from './profiles.js';

const WHISPER_URL = 'http://127.0.0.1:8123';
const TMP_DIR = path.join(ROOT, 'tmp', 'voices-dl');

function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    limit: 0,
    only: [],
    refresh: false,
    dryRun: false,
    delayMs: 250,
    out: path.join(ROOT, 'exports', 'voice-transcripts.json'),
    exportFile: '',
    liveFile: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => String(argv[++i] || '');
    if (arg === '--limit') opts.limit = Number(next()) || 0;
    else if (arg === '--only') opts.only = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--refresh') opts.refresh = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--delay') opts.delayMs = Number(next()) || 0;
    else if (arg === '--out') opts.out = next() || opts.out;
    else if (arg === '--export') opts.exportFile = next();
    else if (arg === '--live') opts.liveFile = next();
    else if (arg === '--help' || arg === '-h') opts.help = true;
  }
  return opts;
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function isVoiceAttachment(a) {
  return String(a?.contentType || '').startsWith('audio')
    || /\.(ogg|opus|mp3|m4a|wav)$/i.test(String(a?.name || ''));
}

function urlExpired(url) {
  try {
    const ex = new URL(url).searchParams.get('ex');
    if (!ex) return false;
    const time = Number.parseInt(ex, 16) * 1000;
    return Number.isFinite(time) && time < Date.now();
  } catch {
    return true;
  }
}

function loadSidecar(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return {
      version: 1,
      byId: data?.byId && typeof data.byId === 'object' ? data.byId : {},
      failed: data?.failed && typeof data.failed === 'object' ? data.failed : {},
    };
  } catch {
    return { version: 1, byId: {}, failed: {} };
  }
}

function saveSidecar(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  data.updatedAt = new Date().toISOString();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

async function whisperAlive() {
  try {
    const res = await fetch(`${WHISPER_URL}/`, { signal: AbortSignal.timeout(2000) });
    return res.status < 500;
  } catch {
    return false;
  }
}

async function download(url, file) {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`скачивание HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('пустой файл');
  await fsp.writeFile(file, buf);
  return buf.length;
}

async function transcribeFile(file) {
  const buf = await fsp.readFile(file);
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
  return cleanText(String(data.text ?? ''));
}

async function main() {
  const opts = parseArgs();
  if (opts.help) {
    console.log('Использование: node transcribe-voices.js [--limit N] [--only id1,id2] [--refresh]');
    console.log('  --dry-run     только посчитать, ничего не скачивать');
    console.log('  --delay MS    пауза между файлами (по умолчанию 250)');
    console.log('  --out FILE    куда писать расшифровки');
    return;
  }

  const env = readEnv();
  if (!env.channelId) throw new Error('В .env нет CHANNEL_ID');

  const exportFile = opts.exportFile || defaultExportFile(env.channelId);
  const liveFile = opts.liveFile || defaultLiveFile(exportFile);
  const rows = mergeHistory(readJsonl(exportFile), readJsonl(liveFile), { channelId: env.channelId });

  const sidecar = loadSidecar(opts.out);
  const only = new Set(opts.only);
  const voices = [];
  for (const row of rows) {
    const attachment = (row.attachments || []).find(isVoiceAttachment);
    if (!attachment) continue;
    voices.push({ row, attachment });
  }

  const targets = voices.filter(({ row }) => {
    if (only.size && !only.has(row.id) && !only.has(row.author?.name)) return false;
    if (String(row.transcript || '').trim()) return false;
    if (!opts.refresh && sidecar.byId[row.id]?.text) return false;
    if (!opts.refresh && sidecar.failed[row.id]) return false;
    return true;
  });

  const limited = opts.limit > 0 ? targets.slice(0, opts.limit) : targets;
  console.log(`Голосовых в архиве: ${voices.length}`);
  console.log(`Без расшифровки: ${voices.filter(({ row }) => !String(row.transcript || '').trim()).length}`);
  console.log(`К обработке: ${limited.length}`);

  if (!limited.length) return;
  if (opts.dryRun) {
    for (const { row } of limited.slice(0, 10)) console.log(' ', row.ts, row.id);
    console.log('--dry-run: ничего не изменено.');
    return;
  }

  if (!await whisperAlive()) {
    throw new Error(`whisper-server не отвечает на ${WHISPER_URL}. Запусти бота (он поднимает Whisper) и повтори.`);
  }

  fs.mkdirSync(TMP_DIR, { recursive: true });
  let done = 0;
  let empty = 0;
  let failed = 0;

  for (let index = 0; index < limited.length; index += 1) {
    const { row, attachment } = limited[index];
    const label = `[${index + 1}/${limited.length}] ${row.ts} ${row.id}`;
    console.log(label);

    if (urlExpired(attachment.url)) {
      sidecar.failed[row.id] = `ссылка протухла (${row.ts})`;
      done += 1;
      console.log('  ссылка уже протухла — пропускаю');
      continue;
    }

    const ext = path.extname(String(attachment.name || '')) || '.ogg';
    // Имя входа отличается от выхода: иначе для .wav ffmpeg получает
    // один и тот же файл и отказывается перезаписывать его на месте.
    const input = path.join(TMP_DIR, `${row.id}-src${ext}`);
    const wav = path.join(TMP_DIR, `${row.id}.wav`);

    try {
      const size = await download(attachment.url, input);
      await convertToWav(input, wav, { sampleRate: 16000, channels: 1 });
      const text = await transcribeFile(wav);

      if (text) {
        sidecar.byId[row.id] = {
          text,
          at: new Date().toISOString(),
          attachmentId: attachment.id || null,
          name: attachment.name || null,
          size,
        };
        delete sidecar.failed[row.id];
        console.log(`  ${text.slice(0, 140)}`);
      } else {
        sidecar.failed[row.id] = 'тишина или неразборчиво';
        empty += 1;
        console.log('  пусто');
      }
    } catch (error) {
      sidecar.failed[row.id] = error.message;
      failed += 1;
      console.log(`  ошибка: ${error.message}`);
    } finally {
      await fsp.rm(input, { force: true });
      await fsp.rm(wav, { force: true });
    }

    done += 1;
    saveSidecar(opts.out, sidecar);
    if (opts.delayMs > 0 && index < limited.length - 1) await sleep(opts.delayMs);
  }

  console.log('');
  console.log(`Готово: обработано ${done}, пусто ${empty}, ошибок ${failed}.`);
  console.log(`Расшифровки: ${opts.out} (всего ${Object.keys(sidecar.byId).length})`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
