import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { readEnv, ROOT } from './env.js';

const API = 'https://discord.com/api/v10';
const PAGE = 100;
export { PAGE };


const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Путь по умолчанию: exports/chat-<id>.jsonl рядом с ботом. */
export function defaultOutPath(channelId) {
  return path.join(ROOT, 'exports', `chat-${channelId}.jsonl`);
}

/** Разбор аргументов командной строки. Ошибок не кидает — удобно тестировать. */
export function parseArgs(argv, envChannelId = '') {
  const opts = { channelId: (envChannelId || '').trim(), out: '', max: 0, fresh: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' || arg === '-o') opts.out = (argv[++i] || '').trim();
    else if (arg === '--max') opts.max = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === '--fresh') opts.fresh = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (!arg.startsWith('-') && !opts.channelId) opts.channelId = arg.trim();
  }
  return opts;
}

function truncate(text, limit = 500) {
  if (typeof text !== 'string') return null;
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** Массив, Collection или Manager → массив. */
function toArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (value.cache && typeof value.cache.values === 'function') return [...value.cache.values()];
  if (typeof value.values === 'function') return [...value.values()];
  return [];
}

/** REST отдаёт ISO-строку, discord.js — Date или миллисекунды. */
function iso(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Приводит сообщение из REST или из gateway к плоской записи JSONL. */
export function toRecord(message, channelId) {
  const mentions = message.mentions?.users
    ? toArray(message.mentions.users)
    : toArray(message.mentions);

  return {
    id: message.id,
    channelId,
    ts: iso(message.timestamp ?? message.createdTimestamp ?? message.createdAt),
    editedTs: iso(message.edited_timestamp ?? message.editedTimestamp),
    type: message.type,
    author: {
      id: message.author?.id ?? null,
      name: message.author?.username ?? null,
      nick: message.member?.nick || message.author?.global_name || message.author?.globalName || null,
      bot: Boolean(message.author?.bot),
    },
    content: message.content ?? '',
    attachments: toArray(message.attachments).map((a) => ({
      id: a.id,
      name: a.filename ?? a.name,
      url: a.url,
      size: a.size,
      contentType: a.content_type ?? a.contentType ?? null,
    })),
    embeds: toArray(message.embeds).map((e) => ({
      type: e.type ?? null,
      url: e.url ?? null,
      title: e.title ?? null,
      description: truncate(e.description),
    })),
    reactions: toArray(message.reactions).map((r) => ({
      emoji: r.emoji?.name ?? '',
      count: r.count,
    })),
    mentions: mentions.map((u) => ({
      id: u.id,
      name: u.global_name || u.globalName || u.username,
    })),
    replyTo: message.message_reference?.message_id ?? message.reference?.messageId ?? null,
  };
}

/** Последняя целая запись в JSONL — с неё продолжаем после обрыва. */
export async function readLastRecord(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (!size) return null;
    const len = Math.min(size, 128 * 1024);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const record = JSON.parse(line);
        if (record?.id) return record;
      } catch {
        // обрезанная строка после kill — пропускаем
      }
    }
    return null;
  } finally {
    await fh.close();
  }
}

/** Канал, для которого уже писался файл (защита от продолжения чужого файла). */
export async function readFirstChannelId(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(8 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const line = buf.toString('utf8', 0, bytesRead).split('\n')[0].trim();
    if (!line) return null;
    return JSON.parse(line)?.channelId ?? null;
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

/** При дописывании файл должен оканчиваться переводом строки. */
async function ensureTrailingNewline(file) {
  const fh = await fsp.open(file, 'r+');
  try {
    const { size } = await fh.stat();
    if (!size) return;
    const buf = Buffer.alloc(1);
    await fh.read(buf, 0, 1, size - 1);
    if (buf[0] !== 0x0a) await fh.appendFile('\n');
  } finally {
    await fh.close();
  }
}

function describeFetchError(status, statusText, body) {
  const hint = {
    401: 'токен неверный или отозван',
    403: 'у бота нет прав View Channel / Read Message History',
    404: 'канал не найден или бот не на сервере',
  }[status];
  const detail = typeof body === 'string' ? body : JSON.stringify(body);
  return `${status} ${statusText}${hint ? ` (${hint})` : ''}: ${detail}`;
}

export async function discordApi(pathname, token) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + pathname, {
      headers: { Authorization: `Bot ${token}` },
    });

    if (res.status === 429) {
      const body = await res.json().catch(() => ({}));
      const wait = Math.ceil((Number(body.retry_after) || 1) * 1000) + 250;
      console.log(`  лимит Discord, пауза ${(wait / 1000).toFixed(1)} с`);
      await sleep(wait);
      continue;
    }

    if (res.status >= 500 && attempt < 5) {
      await sleep(1000 * (attempt + 1));
      continue;
    }

    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!res.ok) throw new Error(describeFetchError(res.status, res.statusText, data));
    return data;
  }
}

export function printHelp() {
  console.log(`
Экспорт истории канала в JSONL.

  node export.js                        # канал из CHANNEL_ID
  node export.js 123456789012345678     # конкретный канал
  node export.js --max 500              # остановиться после 500 сообщений (проверка)
  node export.js --out chat.jsonl       # свой файл
  node export.js --fresh                # начать заново, игнорировать старый файл

По умолчанию пишет в exports/chat-<id>.jsonl. Если файл уже есть,
продолжает с последнего сообщения в нём — можно прервать и запустить снова.
Токен берётся из .env (DISCORD_TOKEN).

Работает только через REST, поэтому не мешает запущенному боту.
Удалённые сообщения недоступны, правки отдаются только в последней версии.
Ссылки на вложения со временем протухают.
`);
}

async function main() {
  const { token, channelId: envChannel } = readEnv();
  const opts = parseArgs(process.argv.slice(2), envChannel);

  if (opts.help) {
    printHelp();
    return;
  }
  if (!token) {
    console.error('Нет DISCORD_TOKEN в .env');
    process.exit(1);
  }
  if (!opts.channelId) {
    printHelp();
    console.error('Не указан канал: задай CHANNEL_ID в .env или передай ID аргументом.');
    process.exit(1);
  }

  const out = opts.out ? path.resolve(opts.out) : defaultOutPath(opts.channelId);
  await fsp.mkdir(path.dirname(out), { recursive: true });

  const channel = await discordApi(`/channels/${opts.channelId}`, token);
  const title = channel.name ? `#${channel.name}` : opts.channelId;

  let before = null;
  let flags = 'w';
  if (!opts.fresh && fs.existsSync(out)) {
    const owner = await readFirstChannelId(out);
    if (owner && owner !== opts.channelId) {
      console.error(`Файл ${out} уже содержит канал ${owner}. Возьмите другой --out или --fresh.`);
      process.exit(1);
    }
    const last = await readLastRecord(out);
    if (last?.id) {
      before = last.id;
      flags = 'a';
      await ensureTrailingNewline(out);
      console.log(`Продолжаю ${out} с ${last.ts ?? last.id}`);
    }
  }

  console.log(`Экспорт ${title} (${opts.channelId}) → ${out}`);

  const stream = fs.createWriteStream(out, { flags });
  const started = Date.now();
  let fetched = 0;
  let oldest = null;

  try {
    for (;;) {
      const query = new URLSearchParams({ limit: String(PAGE) });
      if (before) query.set('before', before);
      const batch = await discordApi(`/channels/${opts.channelId}/messages?${query}`, token);

      if (!Array.isArray(batch) || batch.length === 0) break;

      let reachedMax = false;
      for (const message of batch) {
        stream.write(`${JSON.stringify(toRecord(message, opts.channelId))}\n`);
        fetched += 1;
        oldest = message;
        before = message.id;
        if (opts.max && fetched >= opts.max) {
          reachedMax = true;
          break;
        }
      }

      const lastBatch = batch.length < PAGE;
      if (fetched % 1000 === 0 || lastBatch || reachedMax) {
        const seconds = Math.max((Date.now() - started) / 1000, 1);
        const rate = fetched / seconds;
        const date = oldest?.timestamp?.slice(0, 10) ?? '?';
        console.log(`  ${fetched} сообщений, дошли до ${date}, ${rate.toFixed(1)} сообщ/с`);
      }

      if (reachedMax) break;
      if (lastBatch) break;
    }
  } finally {
    stream.end();
    await once(stream, 'finish').catch(() => {});
  }

  const { size } = await fsp.stat(out);
  const since = oldest?.timestamp?.slice(0, 10);
  console.log(
    `Готово: ${fetched} сообщений${since ? `, самая старая дата в этой пачке: ${since}` : ''}, ` +
    `файл ${(size / 1024 / 1024).toFixed(1)} МБ → ${out}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('Экспорт не удался:', error.message);
    process.exit(1);
  });
}
