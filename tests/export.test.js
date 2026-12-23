import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseArgs, toRecord, readLastRecord, readFirstChannelId,
} from '../bot/export.js';

const CHANNEL = '123456789012345678';

const msg = (over = {}) => ({
  id: '100',
  timestamp: '2026-12-08T10:00:00.000000+00:00',
  edited_timestamp: null,
  type: 0,
  author: { id: 'u1', username: 'b4ller', global_name: 'B4ller', bot: false },
  member: { nick: 'Баллер' },
  content: 'привет',
  attachments: [],
  embeds: [],
  reactions: [],
  mentions: [],
  message_reference: null,
  ...over,
});

test('parseArgs: канал из env и из аргумента', () => {
  assert.equal(parseArgs([], CHANNEL).channelId, CHANNEL);
  assert.equal(parseArgs(['999'], CHANNEL).channelId, CHANNEL); // аргумент уступает env
  assert.equal(parseArgs(['999'], '').channelId, '999');
});

test('parseArgs: флаги --out, --max, --fresh, --help', () => {
  const opts = parseArgs(['--out', 'x.jsonl', '--max', '500', '--fresh'], CHANNEL);
  assert.equal(opts.out, 'x.jsonl');
  assert.equal(opts.max, 500);
  assert.equal(opts.fresh, true);
  assert.equal(parseArgs(['-h'], '').help, true);
  assert.equal(parseArgs(['--max', 'abc'], '').max, 0);
});

test('toRecord: основные поля, ник, вложения, реакции, реплай', () => {
  const record = toRecord(msg({
    attachments: [{
      id: 'a1', filename: 'pic.png', url: 'https://cdn/x', size: 42, content_type: 'image/png',
    }],
    reactions: [{ emoji: { name: '🔥' }, count: 3 }],
    mentions: [{ id: 'u2', username: 'petya', global_name: 'Петя' }],
    message_reference: { message_id: '99' },
  }), CHANNEL);

  assert.equal(record.id, '100');
  assert.equal(record.channelId, CHANNEL);
  assert.equal(record.ts, '2026-12-08T10:00:00.000000+00:00');
  assert.deepEqual(record.author, { id: 'u1', name: 'b4ller', nick: 'Баллер', bot: false });
  assert.equal(record.content, 'привет');
  assert.deepEqual(record.attachments[0], {
    id: 'a1', name: 'pic.png', url: 'https://cdn/x', size: 42, contentType: 'image/png',
  });
  assert.deepEqual(record.reactions[0], { emoji: '🔥', count: 3 });
  assert.deepEqual(record.mentions[0], { id: 'u2', name: 'Петя' });
  assert.equal(record.replyTo, '99');
});

test('toRecord: сообщение без контента (только вложение) не теряется', () => {
  const record = toRecord(msg({ content: '', attachments: [{ id: 'a1', filename: 'x.ogg', url: 'u', size: 1 }] }), CHANNEL);
  assert.equal(record.content, '');
  assert.equal(record.attachments.length, 1);
  assert.equal(record.attachments[0].contentType, null);
  assert.equal(record.editedTs, null);
  assert.equal(record.replyTo, null);
});

test('toRecord: сообщение из gateway (discord.js) — Collection, Date, camelCase', () => {
  const message = {
    id: '200',
    createdTimestamp: Date.parse('2026-12-08T12:00:00.000Z'),
    editedTimestamp: null,
    type: 0,
    author: { id: 'u1', username: 'b4ller', globalName: 'B4', bot: false },
    member: { nick: 'Баллер' },
    content: 'из gateway',
    attachments: new Map([['a1', {
      id: 'a1', name: 'pic.png', url: 'https://cdn/x', size: 10, contentType: 'image/png',
    }]]),
    embeds: [],
    reactions: { cache: new Map([['r1', { emoji: { name: '🔥' }, count: 2 }]]) },
    mentions: { users: new Map([['u2', { id: 'u2', username: 'petya', globalName: 'Петя' }]]) },
    reference: { messageId: '199' },
  };

  const record = toRecord(message, CHANNEL);
  assert.equal(record.ts, '2026-12-08T12:00:00.000Z');
  assert.equal(record.editedTs, null);
  assert.deepEqual(record.author, { id: 'u1', name: 'b4ller', nick: 'Баллер', bot: false });
  assert.deepEqual(record.attachments[0], {
    id: 'a1', name: 'pic.png', url: 'https://cdn/x', size: 10, contentType: 'image/png',
  });
  assert.deepEqual(record.reactions[0], { emoji: '🔥', count: 2 });
  assert.deepEqual(record.mentions[0], { id: 'u2', name: 'Петя' });
  assert.equal(record.replyTo, '199');
});

test('readLastRecord: берёт последнюю целую строку и переживает обрыв', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'export-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const file = path.join(dir, 'chat.jsonl');
  await fsp.writeFile(file,
    `${JSON.stringify({ id: '1', channelId: CHANNEL })}\n` +
    `${JSON.stringify({ id: '2', channelId: CHANNEL })}\n` +
    '{"id":"3","chan');

  const last = await readLastRecord(file);
  assert.equal(last.id, '2');
});

test('readLastRecord: пустой файл — null', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'export-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const file = path.join(dir, 'empty.jsonl');
  await fsp.writeFile(file, '');
  assert.equal(await readLastRecord(file), null);
});

test('readFirstChannelId: достаёт канал из первой записи', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'export-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const file = path.join(dir, 'chat.jsonl');
  await fsp.writeFile(file, `${JSON.stringify({ id: '1', channelId: CHANNEL })}\n`);
  assert.equal(await readFirstChannelId(file), CHANNEL);
});
