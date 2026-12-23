const DAY = 24 * 60 * 60 * 1000;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(month, year = 2024) {
  if (month === 2 && isLeapYear(year)) return 29;
  return MONTH_DAYS[month - 1];
}

function validDayMonth(day, month) {
  return Number.isInteger(day) && Number.isInteger(month)
    && month >= 1 && month <= 12
    && day >= 1 && day <= daysInMonth(month, 2024);
}

export function parseBirthday(input) {
  const match = String(input || '').trim().match(/^(\d{1,2})[.\-/](\d{1,2})$/);
  if (!match) return { ok: false, error: 'Формат: !др 12.05 (день.месяц)' };
  const day = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return { ok: false, error: 'Месяц должен быть от 1 до 12.' };
  if (day < 1 || day > daysInMonth(month, 2024)) {
    return { ok: false, error: 'Такой даты не бывает.' };
  }
  return { ok: true, day, month };
}

export function localDateKey(now) {
  const date = now instanceof Date ? now : new Date(now);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Дней до ближайшего дня рождения; 0 — сегодня. 29.02 в невисокосный год — 28.02. */
export function daysUntilBirthday(day, month, now = Date.now()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const year = today.getFullYear();

  const makeDate = (y) => {
    const actualDay = month === 2 && day === 29 && !isLeapYear(y) ? 28 : day;
    const date = new Date(y, month - 1, actualDay, 0, 0, 0, 0);
    date.setHours(0, 0, 0, 0);
    return date;
  };

  let target = makeDate(year);
  if (target.getTime() < today.getTime()) target = makeDate(year + 1);
  return Math.round((target.getTime() - today.getTime()) / DAY);
}

export function upcomingBirthdays(entries = [], now = Date.now(), limit = 5) {
  const list = (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      if (!entry) return null;
      const day = Number(entry.day);
      const month = Number(entry.month);
      if (!validDayMonth(day, month)) return null;
      return { ...entry, day, month, inDays: daysUntilBirthday(day, month, now) };
    })
    .filter(Boolean)
    .sort((a, b) =>
      a.inDays - b.inDays
      || String(a.name || '').localeCompare(String(b.name || ''), 'ru')
      || String(a.userId || '').localeCompare(String(b.userId || '')));

  return list.slice(0, limit);
}

export function planBirthdayAnnouncements({ entries = [], now = Date.now(), state = {} } = {}) {
  const messages = [];
  const nextState = { ...state };
  const date = now instanceof Date ? now : new Date(now);
  const hour = date.getHours();
  const key = localDateKey(date);
  const list = Array.isArray(entries) ? entries : [];

  if (hour >= 10 && nextState.lastToday !== key) {
    const today = list.filter((entry) =>
      entry && daysUntilBirthday(Number(entry.day), Number(entry.month), now) === 0);
    if (today.length) {
      const mentions = today.map((entry) => `<@${entry.userId}>`).join(', ');
      messages.push(`🎂 Сегодня день рождения у ${mentions}!`);
      nextState.lastToday = key;
    }
  }

  if (hour >= 20 && nextState.lastTomorrow !== key) {
    const tomorrow = list.filter((entry) =>
      entry && daysUntilBirthday(Number(entry.day), Number(entry.month), now) === 1);
    if (tomorrow.length) {
      const mentions = tomorrow.map((entry) => `<@${entry.userId}>`).join(', ');
      messages.push(`🎉 Завтра день рождения у ${mentions} — не забудьте поздравить!`);
      nextState.lastTomorrow = key;
    }
  }

  return { messages, state: nextState };
}
