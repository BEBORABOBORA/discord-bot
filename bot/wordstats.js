// wordstats.js
// Статистика коронных фраз / слов-паразитов из текста чата и расшифрованных гс.
// Хранится в participants-state.json: stats.users[id].words — бот сохраняет его раз в минуту.

const MIN_WORD_LEN = 3;
const TOP_WORDS_PER_USER = 10;

// Шум, который неинтересно показывать.
const STOP_WORDS = new Set([
  'это', 'этот', 'эта', 'эти', 'этих', 'этом', 'этому',
  'я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они', 'его', 'её', 'их', 'им',
  'со', 'в', 'во', 'на', 'не', 'ни', 'за', 'от', 'из', 'по', 'до', 'при',
  'и', 'или', 'но', 'а', 'да', 'же', 'ли', 'бы', 'б', 'у', 'к',
  'с', 'что', 'как', 'где', 'когда', 'зачем', 'почему',
  'который', 'которая', 'которое',
  'либо', 'кто', 'тот', 'та', 'те', 'такой', 'такая', 'такое',
  'такие', 'все', 'всё', 'всех', 'всем', 'всего', 'каждый', 'другой',
  'иной', 'сам', 'сама', 'нужно', 'можно', 'нельзя',
  'хотеть', 'мочь', 'быть', 'есть', 'если', 'тогда',
  'теперь', 'сегодня', 'завтра', 'вчера', 'утро', 'день', 'вечер',
  'ночь', 'час', 'минута', 'секунда', 'раз', 'два', 'три', 'один',
  'через', 'без', 'над', 'под', 'перед', 'после',
  'между', 'около', 'вокруг', 'мне', 'тебе', 'ему', 'ей', 'нам',
  'вам', 'ним', 'себе', 'своим', 'своя', 'своё', 'свои',
  'своих', 'себя', 'собой',
  'ну', 'аа', 'ээ', 'мм', 'оо', 'ааа', 'эээ', 'ммм', 'ооо',
  'короче', 'типа', 'таково', 'вроде', 'наверное',
  'пожалуй', 'благодарю', 'спасибо', 'пожалуйста', 'привет',
  'пока', 'нет', 'ок', 'окей',
]);

export function splitWords(text) {
  if (!text) return [];
  const words = String(text)
    .toLowerCase()
    .replace(/ё/gi, 'е')
    .replace(/https?:\/\/\S+/g, ' ') // ссылки
    .replace(/<[^>]+>/g, ' ') // упоминания и кастомные эмодзи
    .replace(/[^a-zа-я0-9_]+/gi, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.filter((w) => w.length >= MIN_WORD_LEN && !STOP_WORDS.has(w));
}

export function recordWords(stats, { userId, text, at = Date.now() } = {}) {
  const id = String(userId ?? '').trim();
  if (!id) return { stats, added: 0 };

  const users = { ...(stats?.users || {}) };
  const prev = users[id] || { words: {}, total: 0, lastSeen: 0 };

  const counts = { ...(prev.words || {}) };
  let added = 0;
  for (const w of splitWords(text)) {
    counts[w] = (Number(counts[w]) || 0) + 1;
    added += 1;
  }

  users[id] = {
    ...prev,
    words: counts,
    total: Number(prev.total || 0) + added,
    lastSeen: at,
  };

  return { stats: { ...stats, users }, added };
}

export function topWords(stats, { userId, limit = TOP_WORDS_PER_USER } = {}) {
  const users = stats?.users || {};
  if (userId) {
    const entry = users[String(userId)];
    if (!entry || !entry.words) return { userId, words: [], total: 0 };
    const rows = Object.entries(entry.words).sort((a, b) => b[1] - a[1]).slice(0, limit);
    return { userId, words: rows.map(([w, c]) => ({ word: w, count: c })), total: entry.total || 0 };
  }

  // Общий топ — складываем counts всех пользователей.
  const global = {};
  let total = 0;
  for (const entry of Object.values(users)) {
    total += Number(entry.total || 0);
    for (const [w, c] of Object.entries(entry.words || {})) {
      global[w] = (Number(global[w]) || 0) + Number(c || 0);
    }
  }
  const rows = Object.entries(global).sort((a, b) => b[1] - a[1]).slice(0, limit);
  return { userId: null, words: rows.map(([w, c]) => ({ word: w, count: c })), total };
}

export function formatTopWords(result) {
  const { userId, words, total } = result;
  if (!words.length) {
    return userId
      ? `У пользователя <@${userId}> пока нет отслеживаемых слов.`
      : 'В чате пока нет отслеживаемых слов.';
  }

  const lines = userId
    ? [`📊 Топ слов у <@${userId}> (всего ${total}):`]
    : [`📊 Общий топ слов в чате (всего ${total}):`];

  words.forEach(({ word, count }, i) => {
    lines.push(`${i + 1}. **${word}** — ${count} ${plural(count, 'раз', 'раза', 'раз')}`);
  });

  return lines.join('\n');
}

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}
