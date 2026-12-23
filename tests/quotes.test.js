import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addQuote, pickQuote, listQuotes, removeQuoteByNumber, formatQuote, QUOTE_LIMIT,
} from '../bot/quotes.js';

const NOW = new Date(2026, 11, 5, 12, 0, 0).getTime();
const q = (over = {}) => ({
  id: 'q1', text: 'Привет', authorId: 'a1', authorName: 'Вася',
  authorUsername: 'vasya', addedBy: 'u1', messageId: 'm1', channelId: 'c1',
  jumpUrl: 'https://discord.com/channels/1/2/3',
  messageCreatedAt: new Date(2026, 11, 5, 10, 0, 0).getTime(),
  createdAt: NOW, ...over,
});

test('formatQuote: текст, автор, дата и ссылка', () => {
  assert.equal(
    formatQuote(q()),
    '💬 «Привет» — **Вася**, 05.12.2026 ([ссылка](https://discord.com/channels/1/2/3))',
  );
});

test('addQuote: дубликат по messageId отклоняется', () => {
  const first = addQuote([], q());
  const second = addQuote(first.list, q({ id: 'q2' }));
  assert.equal(second.list.length, 1);
  assert.match(second.error, /уже сохранена/);
});

test('addQuote: лимит вытесняет самую старую по createdAt', () => {
  const list = Array.from({ length: QUOTE_LIMIT }, (_, i) =>
    q({ id: `old-${i}`, messageId: `m-${i}`, createdAt: NOW - i }));
  const { list: next } = addQuote(list, q({ id: 'new', messageId: 'm-new', createdAt: NOW + 1 }));
  assert.equal(next.length, QUOTE_LIMIT);
  assert.equal(next.some((item) => item.id === `old-${QUOTE_LIMIT - 1}`), false);
});

test('pickQuote: фильтр по автору и детерминированный random', () => {
  const list = [q(), q({ id: 'q2', authorId: 'a2', authorName: 'Петя', authorUsername: 'petya' })];
  assert.equal(pickQuote(list, { authorId: 'a2', random: () => 0 }).id, 'q2');
  assert.equal(pickQuote(list, { authorName: 'петя', random: () => 0 }).id, 'q2');
  assert.equal(pickQuote([], { random: () => 0 }), null);
});

test('removeQuoteByNumber: автор удаляет свою, чужой без прав — нет', () => {
  const list = [q(), q({ id: 'q2', messageId: 'm2', createdAt: NOW + 1 })];
  const denied = removeQuoteByNumber(list, 1, { userId: 'other' });
  assert.match(denied.error, /тот, кто сохранил/);
  assert.equal(denied.list.length, 2);
  const removed = removeQuoteByNumber(list, 1, { userId: 'u1' });
  assert.equal(removed.error, null);
  assert.equal(removed.quote.id, 'q2');
  assert.equal(removed.list.length, 1);
});

test('removeQuoteByNumber: админ удаляет чужую', () => {
  const list = [q()];
  const removed = removeQuoteByNumber(list, 1, { userId: 'admin', canManage: true });
  assert.equal(removed.error, null);
  assert.equal(removed.list.length, 0);
});

test('listQuotes: новые первыми, limit работает', () => {
  const list = [q(), q({ id: 'q2', createdAt: NOW + 1 }), q({ id: 'q3', createdAt: NOW + 2 })];
  assert.deepEqual(listQuotes(list, 2).map((item) => item.id), ['q3', 'q2']);
});
