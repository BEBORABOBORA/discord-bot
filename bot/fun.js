import { localDateKey } from './birthdays.js';

export const jokeDateKey = localDateKey;

const ZODIAC_STARTS = [
  [1, 20, 'Водолей'],
  [2, 19, 'Рыбы'],
  [3, 20, 'Овен'],
  [4, 20, 'Телец'],
  [5, 21, 'Близнецы'],
  [6, 21, 'Рак'],
  [7, 23, 'Лев'],
  [8, 23, 'Дева'],
  [9, 23, 'Весы'],
  [10, 23, 'Скорпион'],
  [11, 22, 'Стрелец'],
  [12, 22, 'Козерог'],
];

export function zodiacSign(day, month) {
  const d = Number(day);
  const m = Number(month);
  let sign = 'Козерог';
  for (const [startMonth, startDay, name] of ZODIAC_STARTS) {
    if (m > startMonth || (m === startMonth && d >= startDay)) sign = name;
  }
  return sign;
}

function localDateText(now) {
  const date = now instanceof Date ? now : new Date(now);
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

export function buildJokeMessages(kind, { name = 'друг', knowledge = '', birthday = null, now = Date.now() } = {}) {
  const isHoroscope = kind === 'horoscope';
  const sign = birthday ? zodiacSign(birthday.day, birthday.month) : null;
  const system = isHoroscope
    ? 'Ты — «не опездол», саркастичный, но добрый друг. Придумай короткий шутливый гороскоп на сегодня (1–3 предложения, по-русски, без оскорблений и реальных предсказаний-угроз).'
    : 'Ты — «не опездол», саркастичный, но добрый друг. Придумай короткое шутливое предсказание на сегодня (1–3 предложения, по-русски, без оскорблений и реальных предсказаний-угроз).';
  const lines = [
    `Сейчас ${localDateText(now)}.`,
    `Имя: ${name}.`,
  ];
  if (sign) lines.push(`Знак зодиака: ${sign}.`);
  if (knowledge) lines.push(`Что известно о человеке: ${knowledge}.`);
  return [
    { role: 'system', content: system },
    { role: 'user', content: lines.join('\n') },
  ];
}

const PREDICTION_FALLBACKS = [
  (name) => `🔮 ${name}, сегодня звёзды советуют не спорить с холодильником — он всё равно сильнее.`,
  (name) => `🔮 ${name}, день сложится удачно, если начать с чего-нибудь вкусного и не проверять рабочий чат до обеда.`,
  (name) => `🔮 ${name}, тебя ждёт неожиданная находка — скорее всего, та самая вещь, которую ты искал вчера.`,
  (name) => `🔮 ${name}, сегодня твой главный талант — вовремя сделать вид, что всё по плану.`,
  (name) => `🔮 ${name}, удача рядом: главное — не забыть выйти из дома с нормальным настроением.`,
];

const HOROSCOPE_FALLBACKS = [
  (name, sign) => `♈ ${name}${sign ? ` (${sign})` : ''}: сегодня отличный день, чтобы отложить важные дела и сделать что-то приятное.`,
  (name, sign) => `♈ ${name}${sign ? ` (${sign})` : ''}: звёзды обещают маленький сюрприз и большую порцию лени — используй с умом.`,
  (name, sign) => `♈ ${name}${sign ? ` (${sign})` : ''}: день подходит для вкусной еды, тёплых сообщений и честного «мне лень».`,
  (name, sign) => `♈ ${name}${sign ? ` (${sign})` : ''}: сегодня лучше слушать интуицию, особенно если она говорит «возьми ещё один пирожок».`,
  (name, sign) => `♈ ${name}${sign ? ` (${sign})` : ''}: удача на твоей стороне — не трать её на пустые споры.`,
];

export function fallbackJoke(kind, { name = 'друг', birthday = null, random = Math.random } = {}) {
  const pool = kind === 'horoscope' ? HOROSCOPE_FALLBACKS : PREDICTION_FALLBACKS;
  const sign = birthday ? zodiacSign(birthday.day, birthday.month) : null;
  const index = Math.min(Math.max(0, Math.floor(random() * pool.length)), pool.length - 1);
  return pool[index](name, sign);
}

export function flipCoin(random = Math.random) {
  return random() < 0.5 ? 'Орёл' : 'Решка';
}

export function parseDice(input) {
  const text = String(input ?? '').trim();
  if (!text) return { ok: true, sides: 6 };
  if (!/^\d+$/.test(text)) {
    return { ok: false, error: 'Кубик: укажи стороны от 2 до 1000.' };
  }
  const sides = Number(text);
  if (sides < 2 || sides > 1000) {
    return { ok: false, error: 'Кубик: укажи стороны от 2 до 1000.' };
  }
  return { ok: true, sides };
}

export function rollDie(sides, random = Math.random) {
  const count = Number(sides);
  if (!Number.isInteger(count) || count < 2) return 1;
  return Math.min(count, Math.max(1, Math.floor(random() * count) + 1));
}

export function parseChoose(input) {
  const options = String(input ?? '')
    .split('|')
    .map((option) => option.trim())
    .filter(Boolean);
  if (options.length < 2) {
    return { ok: false, error: 'Напиши минимум два варианта через |. Пример: !выбери пицца | суши' };
  }
  if (options.length > 20) {
    return { ok: false, error: 'Слишком много вариантов — максимум 20.' };
  }
  return { ok: true, options };
}

export function pickChoice(options, random = Math.random) {
  const list = Array.isArray(options) ? options : [];
  if (!list.length) return '';
  const index = Math.min(Math.max(0, Math.floor(random() * list.length)), list.length - 1);
  return list[index];
}
