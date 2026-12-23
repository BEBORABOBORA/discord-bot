import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeHistory,
  analyzePeople,
  pickSamples,
  topWords,
  parseProfileJson,
  buildProfilePrompt,
  parseArgs,
} from '../bot/profiles.js';

const CHANNEL = '123456789012345678';

function message(id, ts, content, author = { id: 'u1', name: 'b4ller', nick: 'Баллер', bot: false }) {
  return {
    event: 'message',
    id,
    channelId: CHANNEL,
    ts,
    author,
    content,
    attachments: [],
  };
}

test('mergeHistory: правки применяются, удалённые исключаются, боты отсеиваются', () => {
  const rows = mergeHistory([
    message('1', '2026-12-01T10:00:00.000Z', 'старое'),
    message('2', '2026-12-01T10:01:00.000Z', 'удалённое'),
    message('3', '2026-12-01T10:02:00.000Z', 'привет', { id: 'bot', name: 'bot', bot: true }),
    message('4', '2026-12-01T10:03:00.000Z', 'останется'),
  ], [
    { event: 'edit', id: '1', channelId: CHANNEL, ts: '2026-12-01T10:05:00.000Z', editedTs: '2026-12-01T10:05:00.000Z', content: 'новое' },
    { event: 'delete', id: '2', channelId: CHANNEL, ts: '2026-12-01T10:06:00.000Z' },
  ], { channelId: CHANNEL });

  assert.deepEqual(rows.map((r) => r.id), ['1', '4']);
  assert.equal(rows[0].content, 'новое');
  assert.deepEqual(rows[0].history, [
    { content: 'старое', ts: '2026-12-01T10:05:00.000Z' },
  ]);
});

test('mergeHistory: цепочка правок сохраняет все версии «до изменения»', () => {
  const rows = mergeHistory([
    message('1', '2026-12-01T10:00:00.000Z', 'версия 1'),
  ], [
    { event: 'edit', id: '1', channelId: CHANNEL, ts: '2026-12-01T10:05:00.000Z', editedTs: '2026-12-01T10:05:00.000Z', content: 'версия 2' },
    { event: 'edit', id: '1', channelId: CHANNEL, ts: '2026-12-01T10:07:00.000Z', editedTs: '2026-12-01T10:07:00.000Z', content: 'версия 3' },
    { event: 'edit', id: '1', channelId: CHANNEL, ts: '2026-12-01T10:08:00.000Z', editedTs: '2026-12-01T10:08:00.000Z', content: 'версия 3' },
  ], { channelId: CHANNEL });

  assert.equal(rows[0].content, 'версия 3');
  assert.deepEqual(rows[0].history, [
    { content: 'версия 1', ts: '2026-12-01T10:05:00.000Z' },
    { content: 'версия 2', ts: '2026-12-01T10:07:00.000Z' },
  ]);
});

test('mergeHistory: includeDeleted отдаёт удалённые с временем удаления', () => {
  const rows = mergeHistory([
    message('1', '2026-12-01T10:00:00.000Z', 'удалённое'),
  ], [
    { event: 'delete', id: '1', channelId: CHANNEL, ts: '2026-12-01T10:06:00.000Z' },
    { event: 'delete', id: '2', channelId: CHANNEL, ts: '2026-12-01T10:07:00.000Z' },
  ], { channelId: CHANNEL, includeDeleted: true });

  const one = rows.find((row) => row.id === '1');
  assert.equal(one.deleted, true);
  assert.equal(one.deletedTs, '2026-12-01T10:06:00.000Z');

  const two = rows.find((row) => row.id === '2');
  assert.equal(two.deleted, true);
  assert.equal(two.deletedTs, '2026-12-01T10:07:00.000Z');
});

test('mergeHistory: чужой канал и старые/новые дубли не ломают склейку', () => {
  const rows = mergeHistory([
    message('1', '2026-12-01T10:00:00.000Z', 'выгрузка'),
    { ...message('1', '2026-12-01T10:00:00.000Z', 'выгрузка'), channelId: 'other' },
    { ...message('2', '2026-12-01T10:01:00.000Z', 'чужой'), channelId: 'other' },
  ], [
    { ...message('1', '2026-12-01T10:00:00.000Z', 'живой'), transcript: 'голос' },
  ], { channelId: CHANNEL });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, 'выгрузка');
  assert.equal(rows[0].transcript, 'голос');
});

test('analyzePeople: считает текст, голос, месяцы и не берёт команды', () => {
  const rows = [
    message('1', '2026-01-10T10:00:00.000Z', 'привет как дела'),
    message('2', '2026-02-10T10:00:00.000Z', '!ping'),
    {
      ...message('3', '2026-02-11T10:00:00.000Z', ''),
      attachments: [{ name: 'voice.ogg', contentType: 'audio/ogg' }],
    },
    message('4', '2026-02-12T10:00:00.000Z', 'go dota'),
  ];
  const [person] = analyzePeople(rows);

  assert.equal(person.username, 'b4ller');
  assert.equal(person.messages, 4);
  assert.equal(person.textMessages, 2);
  assert.equal(person.voice, 1);
  assert.equal(person.months.get('2026-01'), 1);
  assert.equal(person.months.get('2026-02'), 3);
  assert.deepEqual(person.texts.map((m) => m.content), ['привет как дела', 'go dota']);
});

test('pickSamples: выборка идёт по месяцам, а не только по свежим сообщениям', () => {
  const texts = [];
  for (let month = 1; month <= 6; month += 1) {
    for (let i = 1; i <= 5; i += 1) {
      texts.push({
        id: `${month}-${i}`,
        ts: `2026-0${month}-1${i}T10:00:00.000Z`,
        content: `сообщение месяца ${month} номер ${i} с текстом`,
      });
    }
  }
  const samples = pickSamples(texts, { perMonth: 2, limit: 100 });
  assert.equal(samples.length, 12);
  assert.deepEqual([...new Set(samples.map((m) => m.ts.slice(5, 7)))], ['01', '02', '03', '04', '05', '06']);
});

test('topWords: отбрасывает стоп-слова, ссылки и короткие слова', () => {
  const words = topWords([
    'это просто пиздец https://example.com dota dota dota',
    'ну да, dota и телефон',
  ]);
  assert.deepEqual(words.slice(0, 2).map((w) => w.word), ['dota', 'телефон']);
});

test('parseProfileJson: достаёт JSON из markdown-обёртки', () => {
  const profile = parseProfileJson('```json\n{"summary":"играет в доту","topics":["дota"],"style":"коротко"}\n```');
  assert.deepEqual(profile, { summary: 'играет в доту', topics: ['дota'], style: 'коротко' });
  assert.equal(parseProfileJson('не json'), null);
  assert.equal(parseProfileJson('{"topics":[]}'), null);
});

test('buildProfilePrompt: статистика, примеры и требование JSON', () => {
  const person = {
    id: 'u1',
    username: 'b4ller',
    nicks: new Set(['Баллер']),
    messages: 10,
    textMessages: 8,
    voice: 2,
    attachments: 3,
    firstTs: '2026-01-01T00:00:00.000Z',
    lastTs: '2026-02-01T00:00:00.000Z',
    months: new Map([['2026-01', 5], ['2026-02', 5]]),
    texts: [{ id: '1', ts: '2026-01-01T00:00:00.000Z', content: 'играю в доту' }],
  };
  const prompt = buildProfilePrompt(person, person.texts);
  assert.match(prompt, /Участник: b4ller/);
  assert.match(prompt, /Баллер/);
  assert.match(prompt, /2026-01:5/);
  assert.match(prompt, /играю в доту/);
  assert.match(prompt, /строго JSON/);
});

test('parseArgs: основные флаги', () => {
  const opts = parseArgs(['--dry-run', '--limit', '3', '--only', 'kitmav,b4ller', '--delay', '1000']);
  assert.equal(opts.dryRun, true);
  assert.equal(opts.limit, 3);
  assert.deepEqual(opts.only, ['kitmav', 'b4ller']);
  assert.equal(opts.delayMs, 1000);
});
