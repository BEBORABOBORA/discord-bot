import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseVoiceLogLine,
  importVoiceLogFromText,
  parseVoicePeriod,
  summarizeVoice,
  formatVoiceTop,
  buildVoiceDigestMessages,
  fallbackVoiceDigest,
  isMat,
} from '../bot/voicestats.js';

const NOW = new Date(2026, 11, 19, 15, 0, 0).getTime();
const at = (day, h, m) => new Date(2026, 11, day, h, m, 0).getTime();

test('parseVoiceLogLine разбирает строку лога с именем и текстом', () => {
  const parsed = parseVoiceLogLine('[2026-12-19 19:38:47] Голос Вася: «Привет, блять!».');
  assert.deepEqual(parsed, {
    ts: new Date(2026, 11, 19, 19, 38, 47).getTime(),
    name: 'Вася',
    text: 'Привет, блять!',
  });
});

test('parseVoiceLogLine: имя с пробелами, кавычки внутри текста, BOM', () => {
  const parsed = parseVoiceLogLine('\uFEFF[2026-12-19 19:41:45] Голос не гр амотный: «Он сказал «да» и ушёл».');
  assert.equal(parsed.name, 'не гр амотный');
  assert.equal(parsed.text, 'Он сказал «да» и ушёл');
  assert.equal(parsed.ts, new Date(2026, 11, 19, 19, 41, 45).getTime());
});

test('parseVoiceLogLine: мусор и пустой текст отбрасываются', () => {
  assert.equal(parseVoiceLogLine('мусор'), null);
  assert.equal(parseVoiceLogLine('[2026-12-19 19:38:47] Голос Вася: «».'), null);
});

test('importVoiceLogFromText берёт только подходящие строки', () => {
  const text = [
    '[2026-12-19 19:38:47] Голос Вася: «Первая фраза».',
    'какая-то другая строка',
    '[2026-12-19 19:38:48] Голос Петя: «Вторая фраза».',
  ].join('\n');
  const entries = importVoiceLogFromText(text);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => e.name), ['Вася', 'Петя']);
  assert.deepEqual(entries.map((e) => e.text), ['Первая фраза', 'Вторая фраза']);
});

test('parseVoicePeriod: сегодня, 7д, всё и ошибка', () => {
  assert.deepEqual(parseVoicePeriod('', NOW), {
    ok: true,
    since: at(19, 0, 0),
    label: 'сегодня',
  });
  assert.deepEqual(parseVoicePeriod('день', NOW), {
    ok: true,
    since: at(19, 0, 0),
    label: 'сегодня',
  });
  const week = parseVoicePeriod('7д', NOW);
  assert.equal(week.ok, true);
  assert.equal(week.since, NOW - 7 * 86_400_000);
  assert.equal(week.label, '7 дней');
  assert.deepEqual(parseVoicePeriod('всё', NOW).ok, true);
  assert.equal(parseVoicePeriod('всё', NOW).since, 0);
  assert.equal(parseVoicePeriod('мусор', NOW).ok, false);
  assert.equal(parseVoicePeriod('0д', NOW).ok, false);
});

test('isMat ловит мат и не трогает обычные слова', () => {
  assert.equal(isMat('ну ты и хуй'), true);
  assert.equal(isMat('привет'), false);
  assert.equal(isMat('тебя ждут ребята'), false);
  assert.equal(isMat('Блять, опять'), true);
  assert.equal(isMat('ёбаный насос'), true);
});

test('summarizeVoice считает фразы, говорящих, слова, мат и громкость', () => {
  const entries = [
    { ts: NOW - 1000, name: 'Вася', text: 'Привет, пицца и пицца!', seconds: 10, rms: 0.02 },
    { ts: NOW - 2000, name: 'Петя', text: 'Ну ты и хуй, блять!', seconds: 20, rms: 0.2 },
    { ts: NOW - 3000, name: 'Вася', text: 'Да.', seconds: 3, rms: 0.05 },
  ];
  const stats = summarizeVoice(entries, { since: NOW - 10_000, now: NOW, random: () => 0 });
  assert.equal(stats.total, 3);
  assert.deepEqual(stats.speakers, [
    { name: 'Вася', count: 2, seconds: 13 },
    { name: 'Петя', count: 1, seconds: 20 },
  ]);
  assert.deepEqual(stats.words[0], { word: 'пицца', count: 2 });
  assert.equal(stats.words.length, 3);
  assert.equal(stats.matCount, 1);
  assert.equal(stats.loudest.name, 'Петя');
  assert.equal(stats.quote.text, 'Привет, пицца и пицца!');
});

test('summarizeVoice: период, случайная цитата и отсутствие громкости', () => {
  const entries = [
    { ts: NOW - 1000, name: 'Вася', text: 'Короткая фраза без громкости' },
    { ts: NOW - 999_000, name: 'Петя', text: 'Старая фраза про пиццу' },
  ];
  const fresh = summarizeVoice(entries, { since: NOW - 5000, now: NOW, random: () => 0.99 });
  assert.equal(fresh.total, 1);
  assert.equal(fresh.quote.name, 'Вася');
  assert.equal(fresh.loudest, null);

  const all = summarizeVoice(entries, { since: 0, now: NOW, random: () => 0.99 });
  assert.equal(all.total, 2);
  assert.equal(all.quote.name, 'Петя');
});

test('formatVoiceTop показывает основные блоки', () => {
  const entries = [
    { ts: NOW - 1000, name: 'Вася', text: 'Привет, пицца и пицца!', seconds: 10, rms: 0.02 },
    { ts: NOW - 2000, name: 'Петя', text: 'Ну ты и хуй, блять!', seconds: 20, rms: 0.2 },
  ];
  const stats = summarizeVoice(entries, { since: 0, now: NOW, random: () => 0 });
  const text = formatVoiceTop(stats, 'сегодня');
  assert.match(text, /сегодня/);
  assert.match(text, /Фраз: 2/);
  assert.match(text, /Топ говорящих/);
  assert.match(text, /Любимые слова/);
  assert.match(text, /мат/i);
  assert.match(text, /Петя/);
  assert.match(text, /пицца/);
});

test('buildVoiceDigestMessages и fallbackVoiceDigest', () => {
  const entries = [
    { ts: NOW - 1000, name: 'Вася', text: 'Привет, пицца и пицца!', seconds: 10 },
  ];
  const stats = summarizeVoice(entries, { since: 0, now: NOW, random: () => 0 });
  const messages = buildVoiceDigestMessages({ entries, stats, label: 'сегодня' });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /Вася: Привет, пицца и пицца!/);

  const fallback = fallbackVoiceDigest(stats, 'сегодня');
  assert.match(fallback, /сегодня/);
  assert.match(fallback, /Вася/);
  assert.match(fallback, /Фраз/);
  assert.equal(fallbackVoiceDigest(summarizeVoice([], { now: NOW }), 'сегодня'), 'В войсе пока тихо.');
});
