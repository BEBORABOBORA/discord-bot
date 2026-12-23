import test from 'node:test';
import assert from 'node:assert/strict';
import { splitWords, recordWords, topWords, formatTopWords } from '../bot/wordstats.js';

test('splitWords: нижний регистр, ё→е, без стоп-слов, ссылок и упоминаний', () => {
  const words = splitWords('Ёжик, КОРОЧЕ, <@123456789> https://example.com типа Ёлка!');
  assert.deepEqual(words, ['ежик', 'елка']);
});

test('recordWords: копит слова и не теряет данные активности', () => {
  const stats = { users: { u1: { username: 'vasya', messages: 5, words: {}, total: 0 } } };
  const first = recordWords(stats, { userId: 'u1', text: 'мем мем игра', at: 1 });
  const second = recordWords(first.stats, { userId: 'u1', text: 'мем', at: 2 });

  const entry = second.stats.users.u1;
  assert.equal(entry.username, 'vasya');
  assert.equal(entry.messages, 5);
  assert.equal(entry.words.мем, 3);
  assert.equal(entry.words.игра, 1);
  assert.equal(entry.total, 4);
  assert.equal(entry.lastSeen, 2);
  assert.equal(second.added, 1);
});

test('recordWords: пустой userId ничего не меняет', () => {
  const stats = { users: {} };
  assert.deepEqual(recordWords(stats, { userId: '', text: 'мем' }), { stats, added: 0 });
});

test('topWords: у пользователя сортирует по частоте и режет по limit', () => {
  const stats = recordWords({ users: {} }, { userId: 'u1', text: 'мем мем игра игра игра чат' }).stats;
  const result = topWords(stats, { userId: 'u1', limit: 2 });
  assert.deepEqual(result.words, [
    { word: 'игра', count: 3 },
    { word: 'мем', count: 2 },
  ]);
  assert.equal(result.total, 6);
});

test('topWords: общий топ складывает всех', () => {
  let stats = recordWords({ users: {} }, { userId: 'u1', text: 'мем мем' }).stats;
  stats = recordWords(stats, { userId: 'u2', text: 'мем игра' }).stats;
  const result = topWords(stats);
  assert.deepEqual(result.words[0], { word: 'мем', count: 3 });
  assert.equal(result.total, 4);
});

test('formatTopWords: упоминание, нумерация и склонение', () => {
  const text = formatTopWords({ userId: '42', words: [{ word: 'мем', count: 2 }], total: 2 });
  assert.match(text, /<@42>/);
  assert.match(text, /1\. \*\*мем\*\* — 2 раза/);
  assert.equal(formatTopWords({ userId: '42', words: [], total: 0 }), 'У пользователя <@42> пока нет отслеживаемых слов.');
});
