import { splitWords } from './wordstats.js';

const DAY = 24 * 60 * 60 * 1000;
const LOG_LINE_RE = /^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\]\s+Голос\s+(.+?):\s+«([\s\S]+)»\.?\s*$/u;
const MAT_RE = /(?:бля|ху[йяеёию]|пизд|залуп|пид[оа]р|(?<![а-яa-z])(?:еб[а-я]|сук[аи](?![а-яa-z])|муд(?:[ао]|ил))|(?:за|на|у|отъ?|подъ?|разъ?|про|вы|по|пере|недо|долбо)еб)/iu;

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function daysLabel(count) {
  return `${count} ${plural(count, 'день', 'дня', 'дней')}`;
}

function shortText(text, max = 140) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function pickRandom(items, random) {
  const index = Math.min(Math.max(0, Math.floor(random() * items.length)), items.length - 1);
  return items[index];
}

/** Разбирает строку старого bot.log вида «[2026-12-19 19:38:47] Голос Вася: «Привет».». */
export function parseVoiceLogLine(line) {
  const raw = String(line || '').replace(/^\uFEFF/, '').trim();
  const match = raw.match(LOG_LINE_RE);
  if (!match) return null;
  const [, year, month, day, hours, minutes, seconds, name, text] = match;
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return null;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  const cleanText = text.trim();
  if (!cleanText) return null;
  const ts = new Date(
    Number(year), Number(month) - 1, Number(day),
    Number(hours), Number(minutes), Number(seconds), 0,
  ).getTime();
  if (!Number.isFinite(ts)) return null;
  return { ts, name: name.trim(), text: cleanText };
}

export function importVoiceLogFromText(text) {
  const entries = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const parsed = parseVoiceLogLine(line);
    if (parsed) entries.push(parsed);
  }
  return entries;
}

export function parseVoicePeriod(input, now = Date.now()) {
  const text = String(input || '').trim().toLowerCase().replace(/ё/g, 'е');
  if (!text || text === 'день' || text === 'сегодня' || text === 'today') {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    return { ok: true, since: date.getTime(), label: 'сегодня' };
  }
  if (text === 'неделя' || text === 'week') {
    return { ok: true, since: now - 7 * DAY, label: daysLabel(7) };
  }
  if (text === 'всё' || text === 'все' || text === 'all') {
    return { ok: true, since: 0, label: 'всё время' };
  }
  const match = text.match(/^(\d+)\s*(?:д|дн|дня|дней)$/);
  if (match) {
    const days = Number(match[1]);
    if (days >= 1 && days <= 365) {
      return { ok: true, since: now - days * DAY, label: daysLabel(days) };
    }
  }
  return {
    ok: false,
    error: 'Не понял период. Пример: !топ войса день, 7д или всё.',
  };
}

export function isMat(text) {
  const clean = String(text || '').toLowerCase().replace(/ё/g, 'е');
  return MAT_RE.test(clean);
}

function loudness(entry) {
  for (const key of ['rms', 'peak']) {
    const value = entry?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return -1;
}

export function summarizeVoice(entries = [], {
  since = 0,
  now = Date.now(),
  random = Math.random,
} = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter((entry) => {
    if (!entry || typeof entry.text !== 'string' || !entry.text.trim()) return false;
    const ts = Number(entry.ts);
    return Number.isFinite(ts) && ts >= since && ts <= now;
  });

  const speakerMap = new Map();
  const wordMap = new Map();
  let matCount = 0;
  let loudest = null;
  let bestLevel = -1;

  for (const entry of list) {
    const name = String(entry.name || 'кто-то');
    const prev = speakerMap.get(name) || { name, count: 0, seconds: 0 };
    prev.count += 1;
    prev.seconds += Number(entry.seconds) || 0;
    speakerMap.set(name, prev);

    for (const word of splitWords(entry.text)) {
      wordMap.set(word, (wordMap.get(word) || 0) + 1);
    }
    if (isMat(entry.text)) matCount += 1;

    const level = loudness(entry);
    if (!loudest || level > bestLevel) {
      loudest = entry;
      bestLevel = level;
    }
  }

  const speakers = [...speakerMap.values()].sort((a, b) =>
    b.count - a.count || b.seconds - a.seconds || a.name.localeCompare(b.name, 'ru'));
  const words = [...wordMap.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word, 'ru'))
    .slice(0, 5);

  const quotePool = list.filter((entry) => entry.text.trim().length >= 8);
  const quoteSource = quotePool.length ? quotePool : list;
  const quote = quoteSource.length ? { ...pickRandom(quoteSource, random) } : null;

  return {
    total: list.length,
    speakers,
    words,
    matCount,
    loudest: bestLevel >= 0 ? { ...loudest } : null,
    quote,
  };
}

export function formatVoiceTop(stats, label) {
  const lines = [`🎙 Войс-статистика (${label})`, `Фраз: ${stats.total}`];
  if (!stats.total) {
    lines.push('В войсе пока тихо.');
    return lines.join('\n');
  }

  lines.push('Топ говорящих:');
  stats.speakers.slice(0, 5).forEach((speaker, index) => {
    const seconds = speaker.seconds ? `, ${Math.round(speaker.seconds)} сек` : '';
    lines.push(`${index + 1}. ${speaker.name} — ${speaker.count} ${plural(speaker.count, 'фраза', 'фразы', 'фраз')}${seconds}`);
  });

  if (stats.words.length) {
    lines.push('Любимые слова:');
    stats.words.forEach(({ word, count }, index) => {
      lines.push(`${index + 1}. ${word} — ${count}`);
    });
  }

  lines.push(`Мат: в ${stats.matCount} ${plural(stats.matCount, 'фразе', 'фразах', 'фразах')}`);
  if (stats.loudest) {
    lines.push(`Самый громкий момент: ${stats.loudest.name} — «${shortText(stats.loudest.text)}»`);
  }
  if (stats.quote) {
    lines.push(`Цитата: ${stats.quote.name} — «${shortText(stats.quote.text)}»`);
  }
  return lines.join('\n');
}

export function buildVoiceDigestMessages({ entries = [], stats, label }) {
  const system = `Ты — «не опездол», саркастичный, но добрый участник Discord-сервера «не GARTIС». Составь короткий смешной пересказ голосового канала за период «${label}»: 3–6 предложений, по-русски, без оскорблений и без выдуманных фактов. Опирайся на статистику и фразы, не упоминай людей через @.`;
  const speakers = stats.speakers.slice(0, 5)
    .map((s) => `${s.name} (${s.count})`)
    .join(', ') || '—';
  const lines = entries.slice(-60).map((entry) =>
    `${entry.name}: ${shortText(entry.text, 200)}`);
  const header = `Период: ${label}. Фраз: ${stats.total}. Говорящие: ${speakers}.`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `${header}\nФразы:\n${lines.join('\n')}` },
  ];
}

export function fallbackVoiceDigest(stats, label) {
  if (!stats.total) return 'В войсе пока тихо.';
  const lines = [
    `Фраз за ${label}: ${stats.total}${stats.matCount ? `, мат — в ${stats.matCount}` : ''}.`,
  ];
  if (stats.speakers.length) {
    const top = stats.speakers.slice(0, 3)
      .map((s) => `${s.name} (${s.count})`)
      .join(', ');
    lines.push(`Активнее всех: ${top}.`);
  }
  if (stats.words.length) {
    const top = stats.words.slice(0, 5)
      .map((w) => `${w.word} (${w.count})`)
      .join(', ');
    lines.push(`Любимые слова: ${top}.`);
  }
  if (stats.quote) {
    lines.push(`💬 «${shortText(stats.quote.text)}» — ${stats.quote.name}`);
  }
  return lines.join('\n');
}
