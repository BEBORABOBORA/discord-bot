import test from 'node:test';
import assert from 'node:assert/strict';
import {
  zodiacSign,
  buildJokeMessages,
  fallbackJoke,
  jokeDateKey,
  flipCoin,
  parseDice,
  rollDie,
  parseChoose,
  pickChoice,
} from '../bot/fun.js';

const NOW = new Date(2026, 11, 19, 15, 0, 0).getTime();

test('zodiacSign: границы знаков', () => {
  assert.equal(zodiacSign(20, 3), 'Овен');
  assert.equal(zodiacSign(19, 4), 'Овен');
  assert.equal(zodiacSign(20, 4), 'Телец');
  assert.equal(zodiacSign(22, 12), 'Козерог');
  assert.equal(zodiacSign(19, 1), 'Козерог');
  assert.equal(zodiacSign(20, 1), 'Водолей');
  assert.equal(zodiacSign(19, 2), 'Рыбы');
  assert.equal(zodiacSign(21, 3), 'Овен');
});

test('buildJokeMessages: предсказание содержит имя и знание', () => {
  const messages = buildJokeMessages('prediction', {
    name: 'Вася',
    knowledge: 'любит пиццу и котиков',
    birthday: null,
    now: NOW,
  });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /Вася/);
  assert.match(messages[1].content, /пиццу и котиков/);
});

test('buildJokeMessages: гороскоп подставляет знак по дате рождения', () => {
  const messages = buildJokeMessages('horoscope', {
    name: 'Вася',
    knowledge: '',
    birthday: { day: 12, month: 5 },
    now: NOW,
  });
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /Телец/);
  assert.match(messages[1].content, /Вася/);
});

test('fallbackJoke: непустые для обоих видов и содержат имя', () => {
  for (const kind of ['prediction', 'horoscope']) {
    for (const value of [0, 0.3, 0.6, 0.99]) {
      const text = fallbackJoke(kind, {
        name: 'Вася',
        birthday: { day: 12, month: 5 },
        random: () => value,
      });
      assert.equal(typeof text, 'string');
      assert.ok(text.length > 0);
      assert.match(text, /Вася/);
    }
  }
});

test('jokeDateKey: локальная дата YYYY-MM-DD', () => {
  assert.equal(jokeDateKey(NOW), '2026-12-19');
  assert.equal(jokeDateKey(new Date(2026, 0, 5, 0, 30)), '2026-01-05');
});

test('flipCoin: Орёл при малом random, Решка при большом', () => {
  assert.equal(flipCoin(() => 0), 'Орёл');
  assert.equal(flipCoin(() => 0.99), 'Решка');
});

test('parseDice и rollDie', () => {
  assert.deepEqual(parseDice(''), { ok: true, sides: 6 });
  assert.deepEqual(parseDice('20'), { ok: true, sides: 20 });
  assert.deepEqual(parseDice('2'), { ok: true, sides: 2 });
  assert.deepEqual(parseDice('1000'), { ok: true, sides: 1000 });
  for (const bad of ['1', '1001', 'abc', '-5', '6.5']) {
    assert.equal(parseDice(bad).ok, false, bad);
  }
  assert.equal(rollDie(6, () => 0), 1);
  assert.equal(rollDie(6, () => 0.999), 6);
});

test('parseChoose и pickChoice', () => {
  assert.deepEqual(parseChoose('пицца | суши'), { ok: true, options: ['пицца', 'суши'] });
  assert.deepEqual(parseChoose(' а | б | в '), { ok: true, options: ['а', 'б', 'в'] });
  assert.equal(parseChoose('один').ok, false);
  assert.equal(parseChoose(' | ').ok, false);
  const many = Array.from({ length: 21 }, (_, i) => `в${i}`).join('|');
  assert.equal(parseChoose(many).ok, false);
  assert.equal(pickChoice(['a', 'b'], () => 0.99), 'b');
});
