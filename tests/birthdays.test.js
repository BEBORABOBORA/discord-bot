import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBirthday,
  daysUntilBirthday,
  upcomingBirthdays,
  planBirthdayAnnouncements,
  localDateKey,
} from '../bot/birthdays.js';

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min, 0, 0).getTime();
const NOW = at(2026, 12, 5);
const EMPTY_STATE = { users: {}, lastToday: '', lastTomorrow: '' };

test('parseBirthday: валидные и невалидные даты', () => {
  assert.deepEqual(parseBirthday('12.05'), { ok: true, day: 12, month: 5 });
  assert.deepEqual(parseBirthday('1.2'), { ok: true, day: 1, month: 2 });
  assert.deepEqual(parseBirthday('29.02'), { ok: true, day: 29, month: 2 });
  for (const bad of ['32.01', '00.10', '12.13', '12.00', '31.04', '25.12.2020', 'абв', '']) {
    assert.equal(parseBirthday(bad).ok, false, bad);
  }
});

test('daysUntilBirthday: сегодня, завтра, прошло в этом году', () => {
  assert.equal(daysUntilBirthday(5, 12, NOW), 0);
  assert.equal(daysUntilBirthday(6, 12, NOW), 1);
  assert.equal(daysUntilBirthday(4, 12, NOW), 364);
});

test('daysUntilBirthday: 29.02 в невисокосном году празднуется 28.02', () => {
  assert.equal(daysUntilBirthday(29, 2, at(2026, 2, 27)), 1);
  assert.equal(daysUntilBirthday(29, 2, at(2026, 2, 28)), 0);
  assert.equal(daysUntilBirthday(29, 2, at(2028, 2, 28)), 1);
});

test('upcomingBirthdays сортирует по близости и режет по limit', () => {
  const entries = [
    { userId: 'u2', name: 'Петя', day: 6, month: 12 },
    { userId: 'u1', name: 'Вася', day: 5, month: 12 },
    { userId: 'u3', name: 'Маша', day: 4, month: 12 },
  ];
  const upcoming = upcomingBirthdays(entries, NOW, 2);
  assert.deepEqual(upcoming.map((e) => e.userId), ['u1', 'u2']);
  assert.equal(upcoming[0].inDays, 0);
  assert.equal(upcoming[1].inDays, 1);
  assert.equal(upcoming[0].day, 5);
});

test('planBirthdayAnnouncements: до 10:00 тихо', () => {
  const entries = [{ userId: 'u1', name: 'Вася', day: 5, month: 12 }];
  const result = planBirthdayAnnouncements({
    entries,
    now: at(2026, 12, 5, 9, 0),
    state: EMPTY_STATE,
  });
  assert.deepEqual(result.messages, []);
  assert.equal(result.state.lastToday, '');
  assert.equal(result.state.lastTomorrow, '');
});

test('planBirthdayAnnouncements: в 10:00 анонс сегодня и без повторов', () => {
  const entries = [
    { userId: 'u1', name: 'Вася', day: 5, month: 12 },
    { userId: 'u2', name: 'Петя', day: 6, month: 12 },
  ];
  const state = { ...EMPTY_STATE };
  const first = planBirthdayAnnouncements({
    entries,
    now: at(2026, 12, 5, 10, 0),
    state,
  });
  assert.equal(first.messages.length, 1);
  assert.match(first.messages[0], /<@u1>/);
  assert.match(first.messages[0], /Сегодня/);
  assert.equal(first.state.lastToday, '2026-12-05');
  assert.equal(state.lastToday, '');

  const repeat = planBirthdayAnnouncements({
    entries,
    now: at(2026, 12, 5, 11, 0),
    state: first.state,
  });
  assert.deepEqual(repeat.messages, []);
});

test('planBirthdayAnnouncements: до 20:00 без завтрашнего анонса, в 20:00 — анонс', () => {
  const entries = [
    { userId: 'u1', name: 'Вася', day: 5, month: 12 },
    { userId: 'u2', name: 'Петя', day: 6, month: 12 },
  ];
  const state = { ...EMPTY_STATE, lastToday: '2026-12-05' };

  const early = planBirthdayAnnouncements({
    entries,
    now: at(2026, 12, 5, 19, 59),
    state,
  });
  assert.deepEqual(early.messages, []);
  assert.equal(early.state.lastTomorrow, '');

  const evening = planBirthdayAnnouncements({
    entries,
    now: at(2026, 12, 5, 20, 0),
    state,
  });
  assert.equal(evening.messages.length, 1);
  assert.match(evening.messages[0], /<@u2>/);
  assert.match(evening.messages[0], /Завтра/);
  assert.equal(evening.state.lastTomorrow, '2026-12-05');

  const repeat = planBirthdayAnnouncements({
    entries,
    now: at(2026, 12, 5, 21, 0),
    state: evening.state,
  });
  assert.deepEqual(repeat.messages, []);
});

test('planBirthdayAnnouncements: 29.02 в невисокосный год анонсируется 28.02', () => {
  const entries = [{ userId: 'u1', name: 'Вася', day: 29, month: 2 }];
  const dayBefore = planBirthdayAnnouncements({
    entries,
    now: at(2027, 2, 27, 20, 0),
    state: { ...EMPTY_STATE, lastToday: '2027-02-27' },
  });
  assert.equal(dayBefore.messages.length, 1);
  assert.match(dayBefore.messages[0], /Завтра/);
  assert.match(dayBefore.messages[0], /<@u1>/);

  const onDay = planBirthdayAnnouncements({
    entries,
    now: at(2027, 2, 28, 10, 0),
    state: { ...EMPTY_STATE, lastTomorrow: '2027-02-27' },
  });
  assert.equal(onDay.messages.length, 1);
  assert.match(onDay.messages[0], /Сегодня/);
  assert.match(onDay.messages[0], /<@u1>/);
});

test('localDateKey: локальная дата YYYY-MM-DD', () => {
  assert.equal(localDateKey(new Date(2026, 11, 19, 23, 0)), '2026-12-19');
  assert.equal(localDateKey(new Date(2026, 0, 5, 0, 5)), '2026-01-05');
});
