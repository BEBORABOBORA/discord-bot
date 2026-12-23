// Локальная панель администратора: читает архив, bot.log и профили,
// отдаёт JSON для admin.html. Слушает только 127.0.0.1.
//
// Запуск: npm run admin
// Флаги: --port 8787, --no-open

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ROOT, readEnv } from '../bot/env.js';
import {
  defaultExportFile,
  defaultLiveFile,
  readJsonl,
  mergeHistory,
  analyzePeople,
} from '../bot/profiles.js';
import { parseParticipants, findStatsEntry, normalizeName } from '../bot/participants.js';

const HOST = '127.0.0.1';
const ADMIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(ROOT, 'bot.log');
const PID_FILE = path.join(ROOT, 'bot.pid');
const MEMORY_FILE = path.join(ROOT, 'memory-state.json');
const PEOPLE_FILE = path.join(ROOT, 'participants.json');
const PEOPLE_STATE_FILE = path.join(ROOT, 'participants-state.json');
const VOICE_TRANSCRIPTS_FILE = path.join(ROOT, 'exports', 'voice-transcripts.json');
const MEME_DIR = path.join(ROOT, 'eblani', 'мемы');
const MEMES_FILE = path.join(MEME_DIR, 'memes.json');
const LOG_TAIL_BYTES = 3 * 1024 * 1024;
// Панель по умолчанию показывает только свежие записи: парсить и тащить
// в браузер весь трёхмегабайтный хвост лога слишком тяжело.
export const LOG_WINDOW_MIN = 5;

// Бот служит управление на 127.0.0.1:8788; панель проксирует на него через /api/control.
const BOT_CONTROL_HOST = '127.0.0.1';
const BOT_CONTROL_PORT = 8788;
const CONTROL_PATH_PREFIX = '/control';
const CONTROL_BODY_LIMIT = 8 * 1024;
const CONTROL_TIMEOUT_MS = 5000;

const env = readEnv();
const channelId = env.channelId || '';

function parseArgv(argv) {
  const opts = { port: Number(process.env.ADMIN_PORT) || 8787, open: true };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--port') opts.port = Number(argv[++i]) || opts.port;
    else if (argv[i] === '--no-open') opts.open = false;
  }
  return opts;
}

const opts = parseArgv(process.argv.slice(2));

function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function notFound(res) {
  json(res, { error: 'Не найдено' }, 404);
}

// Пускаем только запросы с нашего локального origin (или без Origin — curl/скрипты).
export function isAllowedPanelOrigin(origin, port = opts.port) {
  if (!origin) return true;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) return false;
  return Number(parsed.port) === Number(port);
}

function fileSig(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'none';
  }
}

function fileInfo(file) {
  try {
    const stat = fs.statSync(file);
    return { path: file, exists: true, size: stat.size, mtime: stat.mtime.toISOString() };
  } catch {
    return { path: file, exists: false, size: 0, mtime: null };
  }
}

function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function readPid() {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return { pid: null, alive: false };
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch (e) {
      alive = e?.code === 'EPERM';
    }
    return { pid, alive };
  } catch {
    return { pid: null, alive: false };
  }
}

// ===== История чата =====

let historyCache = { key: '', at: 0, rows: [], authors: [], files: {} };

function getHistory(force = false) {
  const exportFile = defaultExportFile(channelId);
  const liveFile = defaultLiveFile(exportFile);
  const key = `${exportFile}|${fileSig(exportFile)}|${liveFile}|${fileSig(liveFile)}|${fileSig(VOICE_TRANSCRIPTS_FILE)}`;

  if (!force && historyCache.key === key && Date.now() - historyCache.at < 10_000) {
    return historyCache;
  }

  const exportRows = readJsonl(exportFile);
  const liveRows = liveFile ? readJsonl(liveFile) : [];
  const rows = mergeHistory(exportRows, liveRows, { channelId, includeDeleted: true });

  const transcripts = readJsonSafe(VOICE_TRANSCRIPTS_FILE, { byId: {} });
  if (transcripts?.byId) {
    for (const row of rows) {
      if (String(row.transcript || '').trim()) continue;
      const found = transcripts.byId[row.id];
      if (found?.text) row.transcript = String(found.text);
    }
  }

  const people = analyzePeople(rows.filter((row) => !row.deleted));
  const authors = people.map((person) => ({
    id: person.id,
    username: person.username,
    nicks: [...person.nicks],
    messages: person.messages,
    textMessages: person.textMessages,
    voice: person.voice,
    attachments: person.attachments,
    firstTs: person.firstTs,
    lastTs: person.lastTs,
  })).sort((a, b) => b.messages - a.messages);

  historyCache = {
    key,
    at: Date.now(),
    rows,
    authors,
    deleted: rows.filter((row) => row.deleted).length,
    transcripts: rows.filter((row) => String(row.transcript || '').trim()).length,
    files: {
      exportFile,
      liveFile,
      exportRows: exportRows.length,
      liveRows: liveRows.length,
      export: fileInfo(exportFile),
      live: liveFile ? fileInfo(liveFile) : null,
      transcripts: fileInfo(VOICE_TRANSCRIPTS_FILE),
    },
  };
  return historyCache;
}

function messageView(row) {
  return {
    id: row.id,
    ts: row.ts,
    editedTs: row.editedTs || null,
    author: {
      id: row.author?.id || null,
      name: row.author?.name || null,
      nick: row.author?.nick || null,
    },
    content: row.content || '',
    history: (row.history || []).map((item) => ({
      content: item.content || '',
      ts: item.ts || null,
    })),
    transcript: row.transcript || null,
    kind: rowKind(row),
    deleted: Boolean(row.deleted),
    deletedTs: row.deletedTs || null,
    attachments: (row.attachments || []).map((a) => ({
      id: a.id,
      name: a.name,
      url: a.url,
      size: a.size,
      contentType: a.contentType,
      kind: attachmentKind(a),
    })),
    reactions: row.reactions || [],
    replyTo: row.replyTo || null,
  };
}

function parseDay(value, endOfDay = false) {
  if (!value) return null;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(time)) return null;
  return endOfDay ? time + 86_399_999 : time;
}

function hasVoiceAttachment(row) {
  return (row.attachments || []).some((a) => String(a?.contentType || '').startsWith('audio')
    || /\.(ogg|opus|mp3|m4a|wav)$/i.test(String(a?.name || '')));
}

export function attachmentKind(a) {
  const type = String(a?.contentType || '').toLowerCase();
  const name = String(a?.name || '').toLowerCase();
  if (type === 'image/gif' || name.endsWith('.gif')) return 'gif';
  if (type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|avif)$/i.test(name)) return 'image';
  return null;
}

export function rowKind(row) {
  const kinds = (row.attachments || []).map(attachmentKind).filter(Boolean);
  if (kinds.includes('gif')) return 'gif';
  if (kinds.includes('image')) return 'image';
  if (String(row.content || '').trim()) return 'text';
  return 'other';
}

function matchesQuery(row, q) {
  if (!q) return true;
  const author = row.author || {};
  const haystack = [
    row.content,
    ...(row.history || []).map((item) => item.content),
    row.transcript,
    author.name,
    author.nick,
    author.id,
    row.id,
  ].join(' ').toLowerCase();
  return haystack.includes(q);
}

function matchesAuthor(row, author) {
  if (!author) return true;
  const needle = author.toLowerCase();
  const a = row.author || {};
  return [a.id, a.name, a.nick].filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(needle));
}

function matchesRange(row, from, to) {
  if (!from && !to) return true;
  const time = Date.parse(row.ts || '');
  if (!Number.isFinite(time)) return false;
  if (from && time < from) return false;
  if (to && time > to) return false;
  return true;
}

function paginate(rows, page, pageSize) {
  const total = rows.length;
  const size = Math.min(Math.max(Number(pageSize) || 50, 1), 200);
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const start = (current - 1) * size;
  return { total, pages, page: current, pageSize: size, items: rows.slice(start, start + size) };
}

// ===== Логи =====

function tailText(file, maxBytes) {
  try {
    const stat = fs.statSync(file);
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    if (length <= 0) return '';
    const fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(length);
    try {
      fs.readSync(fd, buffer, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    let text = buffer.toString('utf8');
    if (start > 0) {
      const firstBreak = text.indexOf('\n');
      if (firstBreak >= 0) text = text.slice(firstBreak + 1);
    }
    return text;
  } catch {
    return '';
  }
}

export function levelOf(text) {
  const value = String(text || '');
  if (/(unhandledRejection|uncaughtException|\bERROR\b|ОШИБКА|TypeError|ReferenceError|SyntaxError|RangeError|DiscordAPIError|Error:|Traceback|ECONNRESET|ETIMEDOUT|Permission denied)/i.test(value)) {
    return 'error';
  }
  if (/(warn|лимит|пауза|не удалось|не смог|не ответил|ошибка|failed|timeout)/i.test(value)) {
    return 'warn';
  }
  return 'info';
}

function localLogStamp(ms) {
  const date = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} `
    + `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

// В bot.log время локальное, формат «YYYY-MM-DD HH:mm:ss», поэтому строки
// можно сравнивать без парсинга дат. minutes <= 0 — без ограничения по времени.
export function recentLogEntries(entries, minutes = LOG_WINDOW_MIN, nowMs = Date.now()) {
  const value = Number(minutes);
  if (!Number.isFinite(value) || value <= 0) return entries;
  const cutoff = localLogStamp(nowMs - value * 60_000);
  return entries.filter((entry) => String(entry?.ts || '') >= cutoff);
}

export function parseLogWindow(raw, fallback = LOG_WINDOW_MIN) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (String(raw).trim().toLowerCase() === 'all') return 0;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

// Последняя строка «AI: ответ готов (<модель>, <провайдер>).» из bot.log.
export function parseLastAiReply(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    const match = String(entry?.text || '').match(/^AI: ответ готов \((.+), ([^()]+)\)\.?$/);
    if (match) return { model: match[1].trim(), provider: match[2].trim(), ts: entry.ts || null };
  }
  return null;
}

export function parseLogLines(lines) {
  const entries = [];
  for (const line of lines) {
    const match = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]\s?(.*)$/);
    if (match) {
      entries.push({ ts: match[1], text: match[2], level: levelOf(match[2]) });
      continue;
    }
    if (entries.length && line.trim()) {
      const current = entries[entries.length - 1];
      current.text += `\n${line}`;
      current.level = levelOf(current.text);
    }
  }
  return entries;
}

export function isWhisperLog(entry) {
  const text = typeof entry === 'string' ? entry : entry?.text;
  return /^\s*whisper:\s*/i.test(String(text || ''));
}

export function logEntriesForSource(entries, source = 'bot') {
  const whisper = source === 'whisper';
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => isWhisperLog(entry) === whisper);
}

let logCache = { key: '', at: 0, entries: [] };

function getLogs(force = false) {
  const key = fileSig(LOG_FILE);
  if (!force && logCache.key === key && Date.now() - logCache.at < 3_000) {
    return logCache;
  }
  const entries = parseLogLines(tailText(LOG_FILE, LOG_TAIL_BYTES).split(/\r?\n/));
  logCache = { key, at: Date.now(), entries };
  return logCache;
}

// ===== Люди =====

function getPeople() {
  const parsed = parseParticipants(readJsonSafe(PEOPLE_FILE, { people: [] }));
  const state = readJsonSafe(PEOPLE_STATE_FILE, { users: {} });
  const history = getHistory();
  const normalizedAuthors = history.authors.map((author) => ({
    ...author,
    keys: [author.username, ...author.nicks].map(normalizeName).filter(Boolean),
  }));

  const people = parsed.people.map((person) => {
    const keys = [person.name, ...(person.aliases || [])].map(normalizeName).filter(Boolean);
    const found = normalizedAuthors.find((author) => author.keys.some((key) => keys.includes(key)));
    return {
      ...person,
      live: findStatsEntry(state, person),
      history: found ? {
        messages: found.messages,
        textMessages: found.textMessages,
        voice: found.voice,
        firstTs: found.firstTs,
        lastTs: found.lastTs,
      } : null,
    };
  });

  return {
    server: parsed.server,
    channel: parsed.channel,
    about: parsed.about,
    updatedAt: parseUpdatedAt(PEOPLE_FILE),
    people,
  };
}

function parseUpdatedAt(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return raw.updatedAt || null;
  } catch {
    return null;
  }
}

// ===== Обзор =====

function lastDays(rows, days = 14) {
  const counts = new Map();
  const now = new Date();
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() - i);
    counts.set(date.toISOString().slice(0, 10), 0);
  }
  for (const row of rows) {
    const key = String(row.ts || '').slice(0, 10);
    if (counts.has(key)) counts.set(key, counts.get(key) + 1);
  }
  return [...counts.entries()].map(([date, count]) => ({ date, count }));
}

function overview() {
  const history = getHistory();
  const allLogs = getLogs().entries;
  const logs = recentLogEntries(logEntriesForSource(allLogs, 'bot'), LOG_WINDOW_MIN);
  const errors = logs.filter((entry) => entry.level === 'error');
  const warns = logs.filter((entry) => entry.level === 'warn');
  const memory = readJsonSafe(MEMORY_FILE, { chat: [], voice: [], sound: [] });
  const people = getPeople();
  const bot = readPid();
  const last = history.rows.at(-1) || null;
  const first = history.rows[0] || null;

  return {
    generatedAt: new Date().toISOString(),
    history: {
      messages: history.rows.length,
      deleted: history.deleted || 0,
      transcripts: history.transcripts || 0,
      firstTs: first?.ts || null,
      lastTs: last?.ts || null,
      exportRows: history.files.exportRows,
      liveRows: history.files.liveRows,
      export: history.files.export,
      live: history.files.live,
    },
    authors: history.authors.slice(0, 10),
    authorCount: history.authors.length,
    activity: lastDays(history.rows, 14),
    recent: history.rows.slice(-6).reverse().map(messageView),
    logs: {
      total: logs.length,
      errors: errors.length,
      warns: warns.length,
      windowMin: LOG_WINDOW_MIN,
      lastError: errors.at(-1) || null,
    },
    aiReply: parseLastAiReply(allLogs),
    bot: {
      ...bot,
      log: fileInfo(LOG_FILE),
      pidFile: fileInfo(PID_FILE),
    },
    memory: {
      chat: Array.isArray(memory.chat) ? memory.chat.length : 0,
      voice: Array.isArray(memory.voice) ? memory.voice.length : 0,
      sound: Array.isArray(memory.sound) ? memory.sound.length : 0,
      savedAt: memory.savedAt || null,
    },
    people: {
      count: people.people.length,
      updatedAt: people.updatedAt,
      channel: people.channel,
    },
    errors: errors.slice(-5).reverse(),
  };
}

// ===== HTTP =====

const STATIC = {
  '/': ['admin.html', 'text/html; charset=utf-8'],
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/admin.html': ['admin.html', 'text/html; charset=utf-8'],
  '/admin.css': ['admin.css', 'text/css; charset=utf-8'],
  '/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
};

function serveStatic(res, file, type) {
  const full = path.join(ADMIN_DIR, file);
  try {
    const body = fs.readFileSync(full);
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      'Content-Length': body.length,
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Файл панели не найден');
  }
}

function handleApi(req, res, url) {
  const params = url.searchParams;

  if (url.pathname === '/api/health') {
    const bot = readPid();
    return json(res, {
      ok: true,
      generatedAt: new Date().toISOString(),
      bot,
      log: fileInfo(LOG_FILE),
      export: fileInfo(defaultExportFile(channelId)),
      memory: fileInfo(MEMORY_FILE),
    });
  }

  if (url.pathname === '/api/overview') {
    return json(res, overview());
  }

  if (url.pathname === '/api/messages') {
    const history = getHistory();
    const q = String(params.get('q') || '').trim().toLowerCase();
    const author = String(params.get('author') || '').trim();
    const from = parseDay(params.get('from'));
    const to = parseDay(params.get('to'), true);
    const order = params.get('order') === 'asc' ? 'asc' : 'desc';
    const kind = ['image', 'gif', 'text'].includes(String(params.get('kind') || ''))
      ? String(params.get('kind'))
      : 'all';

    let rows = history.rows.filter((row) => matchesQuery(row, q)
      && matchesAuthor(row, author)
      && matchesRange(row, from, to)
      && (kind === 'all' || rowKind(row) === kind));

    rows = [...rows].sort((a, b) => {
      const left = Date.parse(a.ts || '') || 0;
      const right = Date.parse(b.ts || '') || 0;
      return order === 'asc' ? left - right : right - left;
    });

    const result = paginate(rows, params.get('page'), params.get('pageSize'));
    return json(res, {
      ...result,
      items: result.items.map(messageView),
      authors: history.authors,
    });
  }

  if (url.pathname === '/api/authors') {
    const history = getHistory();
    return json(res, { authors: history.authors });
  }

  if (url.pathname === '/api/voices') {
    const history = getHistory();
    const q = String(params.get('q') || '').trim().toLowerCase();
    let rows = history.rows.filter((row) => (row.transcript || hasVoiceAttachment(row))
      && matchesQuery(row, q));
    const stats = {
      total: rows.length,
      transcribed: rows.filter((row) => String(row.transcript || '').trim()).length,
    };
    rows = [...rows].sort((a, b) => (Date.parse(b.ts || '') || 0) - (Date.parse(a.ts || '') || 0));
    const result = paginate(rows, params.get('page'), params.get('pageSize'));
    return json(res, { ...result, stats, items: result.items.map(messageView) });
  }

  if (url.pathname === '/api/logs') {
    const minutes = parseLogWindow(params.get('minutes'));
    const source = params.get('source') === 'whisper' ? 'whisper' : 'bot';
    const sourceLogs = logEntriesForSource(getLogs().entries, source);
    const logs = recentLogEntries(sourceLogs, minutes);
    const level = String(params.get('level') || 'all');
    const q = String(params.get('q') || '').trim().toLowerCase();
    const counts = {
      all: logs.length,
      error: logs.filter((entry) => entry.level === 'error').length,
      warn: logs.filter((entry) => entry.level === 'warn').length,
      info: logs.filter((entry) => entry.level === 'info').length,
    };

    let rows = logs.filter((entry) => (level === 'all' || entry.level === level)
      && (!q || entry.text.toLowerCase().includes(q) || entry.ts.includes(q)));
    rows = [...rows].reverse();

    const result = paginate(rows, params.get('page'), params.get('pageSize'));
    return json(res, { ...result, counts, minutes, source });
  }

  if (url.pathname === '/api/people') {
    return json(res, getPeople());
  }

  if (url.pathname === '/api/memes') {
    const q = String(params.get('q') || '').trim().toLowerCase();
    const pageSize = Math.min(Math.max(Number(params.get('pageSize')) || 50, 1), 200);
    const page = Math.max(Number(params.get('page')) || 1, 1);
    let items = [];
    try {
      const index = readJsonSafe(MEMES_FILE, { items: [] });
      items = Array.isArray(index.items) ? index.items : [];
    } catch {
      items = [];
    }
    if (q) {
      const needle = q;
      items = items.filter((item) => {
        const haystack = [
          String(item?.file || ''),
          String(item?.user || ''),
          String(item?.text || ''),
          String(item?.text2 || ''),
        ].join(' ').toLowerCase();
        return haystack.includes(needle);
      });
    }
    items = [...items].sort((a, b) => Number(b?.at || 0) - Number(a?.at || 0));
    const total = items.length;
    const start = (page - 1) * pageSize;
    const paged = items.slice(start, start + pageSize);
    return json(res, {
      total,
      page,
      pageSize,
      pages: Math.max(1, Math.ceil(total / pageSize)),
      generatedAt: new Date().toISOString(),
      items: paged.map((item) => ({
        file: String(item?.file || ''),
        user: String(item?.user || 'кто-то'),
        text: String(item?.text || item?.text2 || ''),
        at: Number(item?.at) || null,
        size: Number(item?.size) || null,
        seconds: Number(item?.seconds) || null,
        url: `/memes/audio/${encodeURIComponent(item?.file || '')}`,
      })),
    });
  }

  return notFound(res);
}

// ===== Прокси управления ботом =====

function readRequestBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('body-too-large'), { code: 'BODY_TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function botRequest({ method, path, body }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const headers = {
      'x-admin-control': 'panel',
      // Бот ждёт Origin от стандартного порта панели (8787).
      'Origin': `http://${HOST}:8787`,
    };
    let payload = null;
    if (body != null) {
      payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }

    const req = http.request({
      host: BOT_CONTROL_HOST,
      port: BOT_CONTROL_PORT,
      path,
      method,
      headers,
      timeout: CONTROL_TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let data = null;
        try {
          data = raw ? JSON.parse(raw) : null;
        } catch {
          data = { error: 'Бот вернул некорректный ответ' };
        }
        finish({ status: res.statusCode || 502, data });
      });
    });

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', (error) => {
      finish({
        status: 503,
        data: {
          error: 'Бот недоступен — запусти его или подожди пару секунд.',
          code: error?.code || null,
        },
      });
    });

    if (payload) req.write(payload);
    req.end();
  });
}

async function handleControl(req, res, url) {
  const origin = req.headers.origin;
  if (!isAllowedPanelOrigin(origin)) {
    return json(res, { error: 'Origin не разрешён' }, 403);
  }

  if (url.pathname === '/api/control' && req.method === 'GET') {
    // GET /api/control -> GET /state на боте
    const result = await botRequest({ method: 'GET', path: '/state' });
    return json(res, result.data ?? { error: 'Пустой ответ бота' }, result.status);
  }

  if (url.pathname === '/api/control' && req.method === 'POST') {
    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (!type.startsWith('application/json')) {
      return json(res, { error: 'Нужен Content-Type: application/json' }, 415);
    }
    let body;
    try {
      const raw = await readRequestBody(req, CONTROL_BODY_LIMIT);
      body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
    } catch (error) {
      if (error?.code === 'BODY_TOO_LARGE') {
        return json(res, { error: 'Слишком большое тело запроса (макс. 8 КБ)' }, 413);
      }
      return json(res, { error: 'Некорректный JSON' }, 400);
    }

    const result = await botRequest({ method: 'POST', path: CONTROL_PATH_PREFIX, body });
    return json(res, result.data ?? { error: 'Пустой ответ бота' }, result.status);
  }

  return notFound(res);
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || HOST}`);
  } catch {
    return notFound(res);
  }

  if (url.pathname === '/api/control') {
    try {
      return await handleControl(req, res, url);
    } catch (error) {
      console.error('admin control:', error);
      return json(res, { error: error.message || 'Ошибка прокси' }, 500);
    }
  }

  if (req.method !== 'GET') {
    res.writeHead(405, { Allow: 'GET' });
    return res.end();
  }

  if (url.pathname.startsWith('/api/')) {
    try {
      return handleApi(req, res, url);
    } catch (error) {
      console.error('admin:', error);
      return json(res, { error: error.message || 'Внутренняя ошибка' }, 500);
    }
  }

  if (STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    return serveStatic(res, file, type);
  }

  if (url.pathname.startsWith('/memes/audio/')) {
    const fileName = decodeURIComponent(url.pathname.slice('/memes/audio/'.length));
    const full = path.normalize(path.join(MEME_DIR, fileName));
    const normDir = path.normalize(MEME_DIR);
    if (!full.startsWith(normDir)) return notFound(res);
    try {
      const body = fs.readFileSync(full);
      res.writeHead(200, {
        'Content-Type': 'audio/ogg',
        'Cache-Control': 'no-cache',
        'Content-Length': body.length,
      });
      res.end(body);
    } catch {
      return notFound(res);
    }
  }

  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  return notFound(res);
});

function openInBrowser(address) {
  if (process.platform !== 'win32') return false;
  try {
    spawn('cmd.exe', ['/c', 'start', '', address], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    const address = `http://${HOST}:${opts.port}`;
    // Второй запуск (ярлык или автозапуск при уже работающей панели):
    // просто открываем браузер на существующем экземпляре.
    if (opts.open) {
      console.log(`Панель уже запущена: ${address}`);
      openInBrowser(address);
      process.exit(0);
    }
    console.error(`Порт ${opts.port} уже занят. Запусти с --port 8788`);
  } else {
    console.error('admin:', error.message);
  }
  process.exit(1);
});

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  server.listen(opts.port, HOST, () => {
    const address = `http://${HOST}:${opts.port}`;
    console.log(`Панель администратора: ${address}`);
    console.log('Остановить: Ctrl+C');
    if (opts.open) openInBrowser(address);
  });
}
