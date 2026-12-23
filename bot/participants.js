// Знания бота о людях в чате: кто что пишет, о чём говорит и как себя ведёт.
// Статичные профили лежат в participants.json, живая статистика — в
// participants-state.json. Здесь только чистые функции, чтобы всё тестировалось.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_SERVER = 'не GARTIС';
export const DEFAULT_CHANNEL = 'чатъ';
export const KNOWLEDGE_LIMIT = 1600;
export const MAX_USERS = 200;
const UNKNOWN_LIMIT = 3;
const MAX_LINE = 240;

/** Приводит ник к виду, по которому можно сравнивать: без @, !, регистра и ё. */
export function normalizeName(value) {
  return String(value ?? '')
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^[!@]+/, '')
    .replace(/ё/gi, 'е')
    .replace(/[#*`~_]/g, '')
    .replace(/[.,;:!?()[\]{}«»"']/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function toList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value.split(/[,;]/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function normalizePerson(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.id || raw.name || raw.username || raw.ник || '')
    .replace(/^@/, '')
    .trim();
  if (!name) return null;

  const aliases = toList(raw.aliases ?? raw.alias ?? raw.алиасы)
    .map((alias) => alias.replace(/^@/, '').trim())
    .filter((alias) => alias && normalizeName(alias) !== normalizeName(name));

  return {
    name,
    aliases: [...new Set(aliases)],
    summary: firstText(raw.summary, raw.описание, raw.about),
    topics: toList(raw.topics ?? raw.темы),
    style: firstText(raw.style, raw.стиль, raw.манера),
    notes: firstText(raw.notes, raw.заметки),
  };
}

/**
 * Разбирает participants.json. Принимает строку, массив людей или объект.
 * Всегда возвращает объект — при ошибке people пустой, а в error причина.
 */
export function parseParticipants(raw) {
  const base = {
    people: [],
    server: DEFAULT_SERVER,
    channel: DEFAULT_CHANNEL,
    about: '',
    error: '',
  };

  let data = raw;
  if (typeof raw === 'string') {
    const text = raw.replace(/^\uFEFF/, '').trim();
    if (!text) return { ...base, error: 'файл пустой' };
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ...base, error: `JSON не читается: ${e.message}` };
    }
  }

  if (Array.isArray(data)) data = { people: data };
  if (!data || typeof data !== 'object') {
    return { ...base, error: 'ожидается объект с полем people' };
  }

  let list = [];
  const source = data.people ?? data.участники;
  if (Array.isArray(source)) {
    list = source;
  } else if (source && typeof source === 'object') {
    list = Object.entries(source).map(([key, value]) => (
      value && typeof value === 'object' ? { id: key, ...value } : { id: key, summary: String(value ?? '') }
    ));
  }

  const people = [];
  const seen = new Set();
  for (const item of list) {
    const person = normalizePerson(item);
    if (!person) continue;
    const key = normalizeName(person.name);
    if (seen.has(key)) continue;
    seen.add(key);
    people.push(person);
    if (people.length >= 50) break;
  }

  return {
    people,
    server: firstText(data.server, data.сервер) || DEFAULT_SERVER,
    channel: firstText(data.channel, data.канал) || DEFAULT_CHANNEL,
    about: firstText(data.about, data.описание),
    error: people.length ? '' : 'ни одного участника не найдено',
  };
}

/** Ищет человека по любому из имён: ник, алиас, displayName. */
export function matchPerson(people, ...names) {
  const candidates = names.map(normalizeName).filter(Boolean);
  if (!candidates.length) return null;

  let best = null;
  let bestScore = 0;
  for (const person of people || []) {
    const keys = [person.name, ...(person.aliases || [])].map(normalizeName).filter(Boolean);
    for (const candidate of candidates) {
      for (const key of keys) {
        let score = 0;
        if (candidate === key) score = 3;
        else if (key.length >= 4 && candidate.includes(key)) score = 2;
        else if (candidate.length >= 4 && key.includes(candidate)) score = 1;
        if (score > bestScore) {
          bestScore = score;
          best = person;
        }
      }
    }
  }
  return best;
}

/** Ищет живую статистику по имени — даже если профиля в participants.json нет. */
export function findEntryByName(stats, ...names) {
  const candidates = names.map(normalizeName).filter(Boolean);
  if (!candidates.length) return null;

  let best = null;
  let bestScore = 0;
  for (const entry of Object.values(stats?.users || {})) {
    const keys = [entry.username, entry.displayName].map(normalizeName).filter(Boolean);
    for (const candidate of candidates) {
      for (const key of keys) {
        let score = 0;
        if (candidate === key) score = 3;
        else if (key.length >= 4 && candidate.includes(key)) score = 2;
        else if (candidate.length >= 4 && key.includes(candidate)) score = 1;
        if (score > bestScore) {
          bestScore = score;
          best = entry;
        }
      }
    }
  }
  return best;
}

export function findStatsEntry(stats, person) {
  if (!person) return null;
  return findEntryByName(stats, person.name, ...(person.aliases || []));
}

/**
 * Профиль + статистика по любому имени. displayName из Discord обычно не
 * совпадает с юзом в participants.json, поэтому ищем через статистику.
 */
export function resolvePerson(people, stats, ...names) {
  const entry = findEntryByName(stats, ...names);
  const person = matchPerson(people, ...names, entry?.username, entry?.displayName);
  return { person, entry: entry || findStatsEntry(stats, person) };
}

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** «5 мин назад», «2 ч назад», «3 дн назад». */
export function relativeTime(at, now = Date.now()) {
  const time = Number(at || 0);
  if (!Number.isFinite(time) || time <= 0) return '';
  const diff = Math.max(0, now - time);
  if (diff < 60_000) return 'только что';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  return `${Math.round(hours / 24)} дн назад`;
}

/** Короткая сводка активности: «12 сообщений, 2 фразы в войсе, 5 мин назад». */
export function activityNote(entry, now = Date.now()) {
  if (!entry) return '';
  const messages = Number(entry.messages) || 0;
  const voice = Number(entry.voice) || 0;
  const bits = [];
  if (messages) bits.push(`${messages} ${plural(messages, 'сообщение', 'сообщения', 'сообщений')}`);
  if (voice) bits.push(`${voice} ${plural(voice, 'фраза', 'фразы', 'фраз')} в войсе`);
  if (entry.lastSeen) {
    const when = relativeTime(entry.lastSeen, now);
    if (when) bits.push(`последний раз ${when}`);
  }
  return bits.join(', ');
}

function pruneUsers(users) {
  const rows = Object.entries(users);
  if (rows.length <= MAX_USERS) return users;
  rows.sort((a, b) => (Number(b[1].lastSeen) || 0) - (Number(a[1].lastSeen) || 0));
  return Object.fromEntries(rows.slice(0, MAX_USERS));
}

/**
 * Записывает сообщение или голосовую фразу в живую статистику.
 * Возвращает новый объект { users } — исходный не меняется.
 */
export function recordActivity(stats, {
  userId,
  username = '',
  displayName = '',
  kind = 'text',
  text = '',
  at = Date.now(),
} = {}) {
  const users = { ...(stats?.users || {}) };
  const id = String(userId ?? '').trim() || normalizeName(username);
  if (!id) return { users };

  const prev = users[id] || {
    username: '',
    displayName: '',
    messages: 0,
    voice: 0,
    lastSeen: 0,
    lastText: '',
  };
  const isVoice = kind === 'voice';
  const cleanText = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  users[id] = {
    ...prev,
    username: username || prev.username,
    displayName: displayName || prev.displayName || prev.username,
    messages: (Number(prev.messages) || 0) + (isVoice ? 0 : 1),
    voice: (Number(prev.voice) || 0) + (isVoice ? 1 : 0),
    lastSeen: at,
    lastText: cleanText || prev.lastText || '',
  };

  return { users: pruneUsers(users) };
}

/** Люди, которые пишут, но профиля в participants.json у них нет. */
export function activeUnknown(stats, people, limit = UNKNOWN_LIMIT) {
  const rows = Object.values(stats?.users || {})
    .filter((entry) => (Number(entry.messages) || 0) + (Number(entry.voice) || 0) > 0)
    .sort((a, b) => (b.messages + b.voice) - (a.messages + a.voice));

  const found = [];
  for (const entry of rows) {
    const name = entry.displayName || entry.username;
    if (!name) continue;
    if (matchPerson(people, entry.username, entry.displayName)) continue;
    found.push(entry);
    if (found.length >= limit) break;
  }
  return found;
}

/** Одна строка про человека: «kitmav — мемы…; темы: игры; в чате: 12 сообщений». */
export function describePerson(person, entry = null, now = Date.now(), label = '') {
  const bits = [];
  // Сводка из participants.json часто начинается с юза («b4ller — очень активный»).
  // С серверным ником это даёт «кончил в арбуз (юзер b4ller) — b4ller — …».
  const prefix = `${person.name} — `;
  const summary = person.summary?.startsWith(prefix) ? person.summary.slice(prefix.length) : person.summary;
  if (summary) bits.push(summary);
  if (person.topics?.length) bits.push(`темы: ${person.topics.join(', ')}`);
  if (person.style) bits.push(person.style);
  if (person.notes) bits.push(person.notes);
  if (entry) {
    const live = activityNote(entry, now);
    if (live) bits.push(`в чате: ${live}`);
  }
  const name = label || person.name;
  const text = bits.join('; ');
  if (!text) return name;
  return `${name} — ${text.slice(0, MAX_LINE)}`;
}

/**
 * Блок знаний для системного промпта: профиль собеседника + roster остальных
 * + активные незнакомцы. Длинный текст аккуратно подрезается до limit.
 */
export function buildKnowledge({
  data = null,
  authorName = '',
  stats = null,
  now = Date.now(),
  limit = KNOWLEDGE_LIMIT,
} = {}) {
  const {
    people = [],
    server = DEFAULT_SERVER,
    channel = DEFAULT_CHANNEL,
    about = '',
  } = data || {};

  const { person: author, entry: authorEntry } = authorName
    ? resolvePerson(people, stats, authorName)
    : { person: null, entry: null };

  // Показываем серверный ник и юз: по юзу в профиле, по нику к нему обращаются.
  const label = (person, entry) => {
    const nick = entry?.displayName;
    return nick && normalizeName(nick) !== normalizeName(person.name)
      ? `${nick} (юзер ${person.name})`
      : person.name;
  };

  const head = [
    `Люди в чате «${channel}» (сервер «${server}»). Это наблюдения из переписки, а не оценки.`,
  ];
  if (about) head.push(`Общее: ${about}.`);

  const authorLine = author
    ? `Сейчас с тобой говорит ${describePerson(author, authorEntry, now, label(author, authorEntry))}.`
    : authorName
      ? `Сейчас с тобой говорит ${authorName}${authorEntry ? ` (${activityNote(authorEntry, now)})` : ''}. Профиля у него пока нет — факты о нём не выдумывай.`
      : '';

  let roster = people
    .filter((person) => person !== author)
    .map((person) => {
      const entry = findStatsEntry(stats, person);
      return `- ${describePerson(person, entry, now, label(person, entry))}`;
    });

  const unknown = activeUnknown(stats, people, UNKNOWN_LIMIT + 1)
    .filter((entry) => entry !== authorEntry)
    .slice(0, UNKNOWN_LIMIT)
    .map((entry) => `${entry.displayName || entry.username} (${entry.messages + entry.voice} сообщ.)`);
  const unknownLine = unknown.length
    ? `Ещё пишут, но профилей пока нет: ${unknown.join(', ')}.`
    : '';

  const render = (lines) => [...head, authorLine, ...lines, unknownLine].filter(Boolean).join('\n');

  let text = render(roster);
  while (text.length > limit && roster.length > 1) {
    roster = roster.slice(0, -1);
    text = render(roster);
  }
  if (text.length > limit) {
    text = `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
  }
  return text;
}

/** Карточка для команды !кто: профиль + живая статистика + последняя реплика. */
export function formatPersonCard(person, entry = null, now = Date.now()) {
  const name = entry?.displayName || person?.name || entry?.username || 'кто-то';
  const alias = person?.name && name !== person.name ? ` (юзер ${person.name})` : '';
  const lines = [`👤 **${name}**${alias}`];

  if (person?.summary) lines.push(person.summary);
  if (person?.topics?.length) lines.push(`Темы: ${person.topics.join(', ')}.`);
  if (person?.style) lines.push(`Манера: ${person.style}.`);
  if (person?.notes) lines.push(`Заметки: ${person.notes}.`);

  const live = activityNote(entry, now);
  lines.push(live ? `В чате: ${live}.` : 'В чате: пока не попадался.');
  if (entry?.lastText) lines.push(`Последнее: «${entry.lastText}»`);
  if (!person) lines.push('Профиля в participants.json пока нет — это только мои наблюдения.');

  return lines.join('\n');
}

/** Список всех, кого знает бот, — для команды !люди. */
export function listKnown(data, stats, now = Date.now()) {
  const people = data?.people || [];
  const channel = data?.channel || DEFAULT_CHANNEL;
  const lines = [
    `Знаю ${people.length} ${plural(people.length, 'человек', 'человека', 'человек')} из чата «${channel}»:`,
  ];

  people.forEach((person, index) => {
    const entry = findStatsEntry(stats, person);
    const live = activityNote(entry, now);
    lines.push(`${index + 1}. ${person.name}${live ? ` — ${live}` : ''}`);
  });

  const unknown = activeUnknown(stats, people, UNKNOWN_LIMIT);
  if (unknown.length) {
    const names = unknown.map((entry) => (
      `${entry.displayName || entry.username} (${entry.messages + entry.voice})`
    ));
    lines.push(`Без профиля, но пишут: ${names.join(', ')}.`);
  }
  if (!people.length) lines.push('participants.json пустой — добавь людей, и я их запомню.');

  return lines.join('\n');
}

// Запуск руками: node participants.js [ник] — проверка знаний без Discord.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const data = parseParticipants(fs.readFileSync(path.join(root, 'participants.json'), 'utf8'));
  if (data.error) console.log(`participants.json: ${data.error}`);

  const query = process.argv.slice(2).join(' ').trim();
  if (query) {
    const person = matchPerson(data.people, query);
    console.log(formatPersonCard(person, null));
  } else {
    console.log(listKnown(data, null));
    console.log('\n---\nКак это видит AI:\n');
    console.log(buildKnowledge({ data, authorName: data.people[0]?.name || '' }));
  }
}
