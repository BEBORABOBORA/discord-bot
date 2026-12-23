import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReminder, selectDue, formatDue, rescheduleReminder, MAX_TEXT } from '../bot/reminders.js';

const NOW = new Date(2026, 11, 5, 12, 0, 0).getTime();
const at = (day, h, m) => new Date(2026, 11, day, h, m, 0).getTime();
const r = (id, dueAt) => ({
  id, userId: 'u1', userTag: 'u#1', text: 'т', dueAt,
  createdAt: NOW, channelId: 'c1', messageId: 'm1', dm: false,
});

test('parseReminder: 30м', () => {
  assert.deepEqual(parseReminder('30м выпить чай', NOW), {
    ok: true, dueAt: NOW + 30 * 60_000, text: 'выпить чай', dm: false,
  });
  assert.equal(parseReminder('30мин выпить чай', NOW).dueAt, NOW + 30 * 60_000);
  assert.equal(parseReminder('2 часа выпить чай', NOW).dueAt, NOW + 2 * 3_600_000);
});

test('parseReminder: 1ч30м', () => {
  assert.deepEqual(parseReminder('1ч30м позвонить', NOW), {
    ok: true, dueAt: NOW + 90 * 60_000, text: 'позвонить', dm: false,
  });
});

test('parseReminder: минута и минуты не портят текст', () => {
  assert.equal(parseReminder('2 минуты позвонить', NOW).text, 'позвонить');
  assert.equal(parseReminder('1 минута позвонить', NOW).text, 'позвонить');
});

test('parseReminder: границы 30 секунд и 365 дней', () => {
  const now30 = new Date(2026, 11, 5, 18, 29, 30).getTime();
  assert.equal(parseReminder('18:30 в зал', now30).ok, true);
  const now29 = new Date(2026, 11, 5, 18, 29, 31).getTime();
  assert.equal(parseReminder('18:30 в зал', now29).ok, false);
  assert.equal(parseReminder('365д ровно', NOW).ok, true);
  assert.equal(parseReminder('366д много', NOW).ok, false);
});

test('parseReminder: 2д', () => {
  assert.equal(parseReminder('2д оплатить', NOW).dueAt, NOW + 2 * 86_400_000);
});

test('parseReminder: 18:30 сегодня', () => {
  assert.equal(parseReminder('18:30 в зал', NOW).dueAt, at(5, 18, 30));
});

test('parseReminder: прошедшее 09:00 → завтра', () => {
  assert.equal(parseReminder('09:00 кофе', NOW).dueAt, at(6, 9, 0));
});

test('parseReminder: завтра 9:00', () => {
  assert.equal(parseReminder('завтра 9:00 интернет', NOW).dueAt, at(6, 9, 0));
});

test('parseReminder: флаг в лс', () => {
  const parsed = parseReminder('в лс 18:30 позвонить маме', NOW);
  assert.equal(parsed.dm, true);
  assert.equal(parsed.text, 'позвонить маме');
});

test('parseReminder: мусор, пустой текст, 0м, 400д и длинный текст', () => {
  assert.equal(parseReminder('скоро поспать', NOW).ok, false);
  assert.equal(parseReminder('30м', NOW).ok, false);
  assert.equal(parseReminder('0м сейчас', NOW).ok, false);
  assert.equal(parseReminder('400д когда-нибудь', NOW).ok, false);
  assert.equal(parseReminder(`30м ${'x'.repeat(MAX_TEXT + 1)}`, NOW).ok, false);
});

test('selectDue: 10 секунд просрочки — без пометки', () => {
  const { due, dropped } = selectDue([r('a', NOW - 10_000)], NOW);
  assert.equal(due.length, 1);
  assert.equal(due[0].late, false);
  assert.equal(dropped.length, 0);
});

test('selectDue: 10 минут — late', () => {
  const { due } = selectDue([r('a', NOW - 10 * 60_000)], NOW);
  assert.equal(due[0].late, true);
  assert.equal(selectDue([r('b', NOW - 5 * 60_000)], NOW).due[0].late, false);
  assert.equal(selectDue([r('c', NOW - 6 * 3_600_000)], NOW).due.length, 1);
});

test('selectDue: больше 6 часов — dropped', () => {
  const { due, dropped } = selectDue([r('a', NOW - 7 * 3_600_000)], NOW);
  assert.equal(due.length, 0);
  assert.equal(dropped.length, 1);
});

test('selectDue: будущее остаётся', () => {
  const { keep } = selectDue([r('a', NOW + 60_000)], NOW);
  assert.equal(keep.length, 1);
});

test('formatDue: 05.12 в 18:30', () => {
  assert.equal(formatDue(at(5, 18, 30)), '05.12 в 18:30');
});

test('parseReminder: каждый день 9:00 — ближайшее 9:00 и repeat daily', () => {
  const parsed = parseReminder('каждый день 9:00 зарядка', NOW);
  assert.deepEqual(parsed, {
    ok: true, dueAt: at(6, 9, 0), text: 'зарядка', dm: false, repeat: 'daily',
  });
  const withV = parseReminder('каждый день в 9:00 зарядка', NOW);
  assert.equal(withV.ok, true);
  assert.equal(withV.repeat, 'daily');
  assert.equal(withV.dueAt, at(6, 9, 0));
  assert.equal(withV.text, 'зарядка');

  const morning = new Date(2026, 11, 5, 8, 0, 0).getTime();
  assert.equal(parseReminder('каждый день 9:00 зарядка', morning).dueAt, at(5, 9, 0));
});

test('parseReminder: ежедневное меньше чем за 30 секунд переносится на завтра', () => {
  const almostNine = new Date(2026, 11, 5, 8, 59, 45).getTime();
  const parsed = parseReminder('каждый день 9:00 зарядка', almostNine);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dueAt, at(6, 9, 0));
  assert.equal(parsed.repeat, 'daily');
});

test('parseReminder: завтра/сегодня с необязательным «в»', () => {
  const tomorrow = parseReminder('завтра в 18:00 позвонить', NOW);
  assert.equal(tomorrow.ok, true);
  assert.equal(tomorrow.dueAt, at(6, 18, 0));
  assert.equal(tomorrow.text, 'позвонить');

  const today = parseReminder('сегодня в 18:00 позвонить', NOW);
  assert.equal(today.ok, true);
  assert.equal(today.dueAt, at(5, 18, 0));
  assert.equal(today.text, 'позвонить');
});

test('rescheduleReminder: переносит daily на следующий день, обычные — null', () => {
  const reminder = { id: 'r1', repeat: 'daily', dueAt: at(5, 9, 0), text: 'зарядка' };
  const next = rescheduleReminder(reminder, at(5, 9, 0) + 1000);
  assert.equal(next.dueAt, at(6, 9, 0));
  assert.equal(next.id, 'r1');
  assert.equal(reminder.dueAt, at(5, 9, 0));

  const afterMissedDays = rescheduleReminder(reminder, at(8, 12, 0));
  assert.equal(afterMissedDays.dueAt, at(9, 9, 0));

  assert.equal(rescheduleReminder({ id: 'r2', dueAt: at(5, 9, 0) }, NOW), null);
  assert.equal(rescheduleReminder({ id: 'r3', repeat: 'daily', dueAt: at(5, 9, 0) }, NOW).dueAt, at(6, 9, 0));
});
