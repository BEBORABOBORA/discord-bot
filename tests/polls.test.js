import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePoll, createPoll, castVote, tally, formatResults, closePoll, prunePolls, POLL_LIMIT,
} from '../bot/polls.js';

const NOW = new Date(2026, 11, 5, 12, 0, 0).getTime();
const make = (over = {}) => createPoll({
  id: 'p1', messageId: 'm1', channelId: 'c1',
  question: 'Куда?', options: ['Бар', 'Кино'], authorId: 'u1', createdAt: NOW, ...over,
});

test('parsePoll: вопрос и варианты', () => {
  assert.deepEqual(parsePoll('Куда идём? | В бар | В кино'), {
    ok: true, question: 'Куда идём?', options: ['В бар', 'В кино'],
  });
});

test('parsePoll: 1, 6, пустой и повторяющийся вариант — ошибка', () => {
  assert.equal(parsePoll('Вопрос | Один').ok, false);
  assert.equal(parsePoll('Вопрос | 1 | 2 | 3 | 4 | 5 | 6').ok, false);
  assert.equal(parsePoll('Вопрос | Бар |  | Кино').ok, false);
  assert.equal(parsePoll('Вопрос | Бар | бар').ok, false);
});

test('castVote: голос, смена и снятие', () => {
  const first = castVote(make(), 'u2', 0);
  assert.equal(first.action, 'voted');
  assert.deepEqual(first.poll.votes, { u2: 0 });
  const changed = castVote(first.poll, 'u2', 1);
  assert.equal(changed.action, 'changed');
  assert.deepEqual(changed.poll.votes, { u2: 1 });
  const removed = castVote(changed.poll, 'u2', 1);
  assert.equal(removed.action, 'removed');
  assert.deepEqual(removed.poll.votes, {});
});

test('castVote: закрытый опрос и плохой индекс отклоняются', () => {
  const closed = { ...make(), closed: true };
  const closedResult = castVote(closed, 'u2', 0);
  assert.match(closedResult.error, /закрыт/);
  assert.deepEqual(closedResult.poll, closed);

  const open = make();
  const bad = castVote(open, 'u2', 9);
  assert.match(bad.error, /варианта/);
  assert.deepEqual(bad.poll.votes, {});
  assert.equal(bad.action, null);
});

test('tally и formatResults', () => {
  const poll = { ...make(), votes: { u2: 0, u3: 1, u4: 1 } };
  assert.deepEqual(tally(poll), { counts: [1, 2], total: 3 });
  assert.match(formatResults(poll), /Бар — 1/);
  assert.match(formatResults(poll), /Кино — 2/);
  assert.match(formatResults(poll), /Всего голосов: 3/);
});

test('closePoll: автор, админ и чужой', () => {
  assert.match(closePoll(make(), { userId: 'other' }).error, /автор или админ/);
  assert.equal(closePoll(make(), { userId: 'u1' }).error, null);
  assert.equal(closePoll(make(), { userId: 'admin', canManage: true }).error, null);
  assert.match(closePoll({ ...make(), closed: true }, { userId: 'u1' }).error, /уже закрыт/);
});

test('prunePolls: старый закрытый удаляется, открытый и свежий остаются', () => {
  const oldClosed = { ...make({ id: 'old' }), closed: true, closedAt: NOW - 8 * 86_400_000 };
  const freshClosed = { ...make({ id: 'fresh' }), closed: true, closedAt: NOW - 86_400_000 };
  const open = make({ id: 'open' });
  const result = prunePolls([oldClosed, freshClosed, open], NOW);
  assert.deepEqual(result.map((p) => p.id).sort(), ['fresh', 'open']);
});

test('prunePolls: не больше лимита', () => {
  const list = Array.from({ length: POLL_LIMIT + 5 }, (_, i) => make({ id: `p${i}`, createdAt: NOW - i }));
  assert.equal(prunePolls(list, NOW).length, POLL_LIMIT);
});
