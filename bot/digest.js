import { looksLikeReasoning } from './ai.js';

export const DIGEST_DEFAULT_HOURS = 6;
export const DIGEST_MAX_HOURS = 168;
export const DIGEST_MAX_MESSAGES = 1000;
export const DIGEST_PROMPT_MESSAGES = 60;
export const DIGEST_PROMPT_CHARS = 12_000;
export const DIGEST_MESSAGE_CHARS = 200;
export const DIGEST_HOUR = 21;
export const DIGEST_TIMEZONE = 'Europe/Moscow';

const DATE_FMT = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DIGEST_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const HOUR_FMT = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DIGEST_TIMEZONE,
  hour: '2-digit',
  hourCycle: 'h23',
});
const TIME_FMT = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DIGEST_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function parts(fmt, now) {
  const result = {};
  for (const part of fmt.formatToParts(new Date(now))) {
    if (part.type !== 'literal') result[part.type] = part.value;
  }
  return result;
}

/** 'YYYY-MM-DD' по Москве. */
export function localDateKey(now) {
  const p = parts(DATE_FMT, now);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Час 0–23 по Москве. */
export function localHour(now) {
  return Number(parts(HOUR_FMT, now).hour);
}

function moscowTime(now) {
  const p = parts(TIME_FMT, now);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** Разбирает '6ч', '24ч', '1д'; пусто — 6 часов. */
export function parseDigestPeriod(input) {
  const text = String(input || '').trim().toLowerCase();
  if (!text) return { ok: true, hours: DIGEST_DEFAULT_HOURS };

  const match = text.match(/^(\d+)\s*(часов|часа|час|ч|дней|дня|день|дн|д)$/);
  if (!match) {
    return { ok: false, error: 'Не понял период. Пример: !дайджест 6ч или !дайджест 24ч' };
  }
  const amount = Number(match[1]);
  const isDays = /^д/.test(match[2]);
  const hours = amount * (isDays ? 24 : 1);
  if (hours < 1 || hours > DIGEST_MAX_HOURS) {
    return { ok: false, error: 'Период — от 1 часа до 7 суток.' };
  }
  return { ok: true, hours };
}

/** Пора ли запускать автодайджест. */
export function shouldAutoDigest({ now, lastDate = null, hour = DIGEST_HOUR } = {}) {
  if (localHour(now) < hour) return false;
  return lastDate !== localDateKey(now);
}

/** Сообщение годится для дайджеста: не бот, не пустое, не команда. */
export function isChatMessage(message) {
  const content = message?.content;
  if (message?.author?.bot) return false;
  if (typeof content !== 'string') return false;
  const text = content.trim();
  return Boolean(text) && !text.startsWith('!');
}

/** Всего сообщений и активность по авторам. */
export function collectStats(messages) {
  const counts = new Map();
  for (const message of messages) {
    const name = String(message.author || 'кто-то');
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const authors = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ru'));
  return { total: messages.length, authors };
}

/** Готовые messages для brain.complete. */
export function buildDigestMessages({ messages, hours } = {}) {
  const system = `Ты — «не опездол», участник Discord-сервера «не GARTIС». Составь короткий дайджест чата за последние ${hours} ч.
Требования (соблюдай в точности, независимо от модели):
- 8–12 строк: один абзац «что обсуждали», затем 2–5 коротких пунктов, затем одна цитата.
- Пиши по-русски, живо и по делу, без выдумок и без упоминаний людей через @.
- Не пересказывай каждое сообщение, выдели главное и настроение чата.
- Не показывай рассуждения, план, подсчёты строк и английский текст — сразу готовый дайджест.
- Тон: саркастичный, но добрый участник сервера — не помощник, не цундере, не фембой, без ролей и без отыгрыша.
- Если обсуждали ерунду — так и скажи, но с юмором.`;

  const selected = messages.slice(-DIGEST_PROMPT_MESSAGES);
  const header = 'Сообщения:';
  const lines = [];
  let used = header.length + 1;

  for (let i = selected.length - 1; i >= 0; i -= 1) {
    const message = selected[i];
    const text = String(message.text || '').slice(0, DIGEST_MESSAGE_CHARS);
    const line = `${moscowTime(message.at)} ${message.author}: ${text}`;
    if (used + line.length + 1 > DIGEST_PROMPT_CHARS && lines.length) break;
    lines.push(line);
    used += line.length + 1;
  }
  lines.reverse();

  return [
    { role: 'system', content: system },
    { role: 'user', content: `${header}\n${lines.join('\n')}` },
  ];
}

/** Сводка без AI: счётчики, топ авторов и случайная фраза. */
export function fallbackDigest({ messages, stats, random = Math.random }) {
  if (!messages.length) return 'За это время в чате тихо.';

  const top = stats.authors
    .slice(0, 3)
    .map((author) => `${author.name} (${author.count})`)
    .join(', ');
  const index = Math.min(Math.floor(random() * messages.length), messages.length - 1);
  const picked = messages[index] || messages[0];
  const quote = String(picked.text || '').slice(0, DIGEST_MESSAGE_CHARS);

  return `Сообщений: ${stats.total}. Активнее всех: ${top}.\n`
    + `💬 «${quote}» — ${picked.author}`;
}

// Заголовок добавляет вызывающий код. Ответ AI годен, только если это
// русский текст, а не английские рассуждения reasoning-модели.
function isUnsuitableAiText(text) {
  if (!text || looksLikeReasoning(text)) return true;
  const cyrillic = (text.match(/[а-яё]/gi) || []).length;
  const latin = (text.match(/[a-z]/gi) || []).length;
  return cyrillic === 0 || latin > cyrillic;
}

/** Убирает префикс имени и внешние кавычки из ответа AI. */
export function cleanDigest(text) {
  const original = String(text || '').trim();
  let result = original;
  // Префикс имени бота: «оп ездол», «оп-ездол», «опедol», «не опездол» и т.п.
  result = result.replace(/^(?:не\s+)?[о0о]п[- ]?[еэи]з?[еэ]?д[о0о]л\s*[:,-]?\s*/iu, '');
  // Внешние кавычки (вся строка или fragment в начале/конце).
  result = result.replace(/^«([\s\S]*)»$/, '$1').replace(/^"([\s\S]*)"$/, '$1');
  result = result.replace(/^«([\s\S]*)»\s*$/, '$1').replace(/^\s*«([\s\S]*)»/, '$1');
  result = result.trim();
  // Если чистка стёрла всё — вернём исходник, чтобы не показывать пустоту.
  if (!result) return original;
  // Пустой ответ уводит вызывающий код на запасной дайджест/шутку.
  return isUnsuitableAiText(result) ? '' : result;
}
