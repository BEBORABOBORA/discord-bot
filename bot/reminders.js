const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MAX_REMINDERS = 20;
export const MAX_TEXT = 300;
export const MIN_DELAY_MS = 30_000;
export const MAX_HORIZON_MS = 365 * DAY;

const UNIT_MS = new Map([
  ['м', MINUTE],
  ['мин', MINUTE],
  ['минута', MINUTE],
  ['минуты', MINUTE],
  ['минут', MINUTE],
  ['ч', HOUR],
  ['час', HOUR],
  ['часа', HOUR],
  ['часов', HOUR],
  ['д', DAY],
  ['дн', DAY],
  ['день', DAY],
  ['дня', DAY],
  ['дней', DAY],
]);

const UNIT_RE = /^(\d+)\s*(минута|минуты|минут|мин|м|часов|часа|час|ч|дней|дня|день|дн|д)\s*(.*)$/i;

function localAt(now, dayOffset, hours, minutes) {
  const date = new Date(now);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hours, minutes, 0, 0);
  return date.getTime();
}

function validTime(hours, minutes) {
  return hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59;
}

function finish(dueAt, text, dm, now) {
  const clean = String(text || '').trim();
  if (!clean) return { ok: false, error: 'Напиши, о чём напомнить.' };
  if (clean.length > MAX_TEXT) {
    return { ok: false, error: `Текст длиннее ${MAX_TEXT} символов.` };
  }
  const delay = dueAt - now;
  if (delay < MIN_DELAY_MS) {
    return { ok: false, error: 'Слишком близко — минимум 30 секунд.' };
  }
  if (delay > MAX_HORIZON_MS) {
    return { ok: false, error: 'Слишком далеко — максимум 365 дней.' };
  }
  return { ok: true, dueAt, text: clean, dm };
}

/**
 * Разбирает аргументы !напомни.
 * @param {string} input
 * @param {number} now
 */
export function parseReminder(input, now) {
  let rest = String(input || '').trim();
  let dm = false;

  const dmMatch = rest.match(/^в\s+(лс|личку)\s+/i);
  if (dmMatch) {
    dm = true;
    rest = rest.slice(dmMatch[0].length).trim();
  }
  if (!rest) return { ok: false, error: 'Формат: !напомни 30м выпить чай.' };

  const daily = rest.match(/^каждый\s+день\s+(?:в\s+)?(\d{1,2})[:.](\d{2})(?:\s+(.*))?$/i);
  if (daily) {
    const hours = Number(daily[1]);
    const minutes = Number(daily[2]);
    if (!validTime(hours, minutes)) return { ok: false, error: 'Неверное время.' };
    let dueAt = localAt(now, 0, hours, minutes);
    if (dueAt - now < MIN_DELAY_MS) dueAt = localAt(now, 1, hours, minutes);
    const done = finish(dueAt, daily[3] || '', dm, now);
    return done.ok ? { ...done, repeat: 'daily' } : done;
  }

  let total = 0;
  let matchedDuration = false;
  let cursor = rest;
  while (true) {
    const match = cursor.match(UNIT_RE);
    if (!match) break;
    matchedDuration = true;
    total += Number(match[1]) * UNIT_MS.get(match[2].toLowerCase());
    cursor = match[3].trim();
  }
  if (matchedDuration) {
    return finish(now + total, cursor, dm, now);
  }

  const tomorrow = rest.match(/^завтра\s+(?:в\s+)?(\d{1,2})[:.](\d{2})(?:\s+(.+))?$/i);
  if (tomorrow) {
    const hours = Number(tomorrow[1]);
    const minutes = Number(tomorrow[2]);
    if (!validTime(hours, minutes)) return { ok: false, error: 'Неверное время.' };
    return finish(localAt(now, 1, hours, minutes), tomorrow[3] || '', dm, now);
  }

  const today = rest.match(/^(?:сегодня\s+)?(?:в\s+)?(\d{1,2})[:.](\d{2})(?:\s+(.+))?$/i);
  if (today) {
    const hours = Number(today[1]);
    const minutes = Number(today[2]);
    if (!validTime(hours, minutes)) return { ok: false, error: 'Неверное время.' };
    let dueAt = localAt(now, 0, hours, minutes);
    if (dueAt <= now) dueAt = localAt(now, 1, hours, minutes);
    return finish(dueAt, today[3] || '', dm, now);
  }

  return {
    ok: false,
    error: 'Не понял время. Примеры: 30м, 1ч30м, 2д, 18:30, завтра 9:00, каждый день 9:00.',
  };
}

/** Следующее срабатывание ежедневного напоминания; для обычных — null. */
export function rescheduleReminder(reminder, now = Date.now()) {
  if (!reminder || reminder.repeat !== 'daily' || !Number.isFinite(reminder.dueAt)) return null;
  const date = new Date(reminder.dueAt);
  const hours = date.getHours();
  const minutes = date.getMinutes();
  let next = localAt(reminder.dueAt, 1, hours, minutes);
  while (next <= now) next = localAt(next, 1, hours, minutes);
  return { ...reminder, dueAt: next };
}

/** Делит напоминания на доставленные, выброшенные и оставшиеся. */
export function selectDue(reminders = [], now = Date.now()) {
  const due = [];
  const dropped = [];
  const keep = [];

  for (const reminder of reminders) {
    if (reminder.dueAt > now) {
      keep.push(reminder);
      continue;
    }
    if (now - reminder.dueAt > 6 * HOUR) {
      dropped.push(reminder);
      continue;
    }
    due.push({ ...reminder, late: now - reminder.dueAt > 5 * MINUTE });
  }

  return { due, dropped, keep };
}

/** Локальное время в формате 05.12 в 18:30. */
export function formatDue(dueAt) {
  const date = new Date(dueAt);
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)} в ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
