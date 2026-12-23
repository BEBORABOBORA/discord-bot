import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  archivePath, toArchiveRecord, toEditRecord, toDeleteRecord,
  idIsNewer, collectGap, createArchive,
} from '../bot/archive.js';

const CHANNEL = '123456789012345678';

const msg = (id, over = {}) => ({
  id,
  timestamp: `2026-12-08T10:00:0${id.slice(-1)}.000000+00:00`,
  edited_timestamp: null,
  type: 0,
  author: { id: 'u1', username: 'b4ller', global_name: null, bot: false },
  member: { nick: null },
  content: `msg ${id}`,
  attachments: [],
  embeds: [],
  reactions: [],
  mentions: [],
  message_reference: null,
  ...over,
});

const tmp = async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'archive-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'live.jsonl');
};

const readLines = (file) =>
  fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

test('toArchiveRecord: формат экспорта + transcript', () => {
  const record = toArchiveRecord(msg('100'), CHANNEL, { transcript: 'привет' });
  assert.equal(record.id, '100');
  assert.equal(record.channelId, CHANNEL);
  assert.equal(record.event, 'message');
  assert.equal(record.content, 'msg 100');
  assert.equal(record.transcript, 'привет');
  assert.equal(record.author.name, 'b4ller');

  const text = toArchiveRecord(msg('101'), CHANNEL);
  assert.equal(text.transcript, null);
});

test('toEditRecord: отдельное событие с новым текстом и временем правки', () => {
  const edited = toEditRecord(msg('5', {
    content: 'новый текст',
    edited_timestamp: '2026-12-08T11:00:00.000000+00:00',
  }), CHANNEL);

  assert.equal(edited.event, 'edit');
  assert.equal(edited.id, '5');
  assert.equal(edited.content, 'новый текст');
  assert.equal(edited.ts, '2026-12-08T11:00:00.000000+00:00');
  assert.equal(edited.editedTs, '2026-12-08T11:00:00.000000+00:00');
});

test('toDeleteRecord: id и время, без текста', () => {
  const record = toDeleteRecord({ id: '7', channel: { id: CHANNEL } }, CHANNEL, '2026-12-08T12:00:00.000Z');
  assert.deepEqual(record, {
    event: 'delete', id: '7', channelId: CHANNEL, ts: '2026-12-08T12:00:00.000Z',
  });
  assert.equal(toDeleteRecord('8', CHANNEL).id, '8');
});

test('idIsNewer: сравнивает снежинки по значению, а не по длине строки', () => {
  assert.equal(idIsNewer('99999999999999999', '100000000000000000'), false);
  assert.equal(idIsNewer('100000000000000001', '99999999999999999'), true);
  assert.equal(idIsNewer('5', '5'), false);
});

test('collectGap: склеивает страницы и останавливается на lastId', async () => {
  const pages = {
    null: [msg('9'), msg('8'), msg('7')],
    '7': [msg('6'), msg('5'), msg('4')],
  };
  const seenBefore = [];
  const messages = await collectGap({
    lastId: '4',
    pageSize: 3,
    fetchPage: async (before) => {
      seenBefore.push(before);
      return pages[String(before)] ?? [];
    },
  });

  assert.deepEqual(seenBefore, [null, '7']);
  assert.deepEqual(messages.map((m) => m.id), ['5', '6', '7', '8', '9']);
});

test('collectGap: всё уже есть — ни одного запроса сверх первого', async () => {
  let calls = 0;
  const messages = await collectGap({
    lastId: '10',
    fetchPage: async () => { calls += 1; return [msg('9'), msg('8')]; },
  });
  assert.equal(calls, 1);
  assert.deepEqual(messages, []);
});

test('createArchive: пишет, дедуплицирует и пропускает чужой канал', async (t) => {
  const file = await tmp(t);
  const archive = createArchive({ channelId: CHANNEL, file });

  assert.equal(await archive.save(msg('1')), true);
  assert.equal(await archive.save(msg('1')), false); // повтор
  assert.equal(await archive.save(msg('2', { channel: { id: 'other' } })), false);
  assert.equal(await archive.save({ ...msg('6'), channelId: 'other' }), false);

  // Голосовое сохраняется позже текстов, но с его id — не должно отброситься.
  await archive.save(msg('4'));
  assert.equal(await archive.save(msg('3'), { transcript: 'сказал' }), true);

  const lines = readLines(file);
  assert.deepEqual(lines.map((r) => r.id), ['1', '4', '3']);
  assert.equal(lines.at(-1).transcript, 'сказал');
});

test('createArchive: правка и удаление дописываются событиями, без перезаписи', async (t) => {
  const file = await tmp(t);
  const archive = createArchive({ channelId: CHANNEL, file });

  await archive.save(msg('10'));
  const edited = { ...msg('10'), content: 'исправлено', edited_timestamp: '2026-12-08T11:00:00.000+00:00' };
  assert.equal(await archive.saveEdit(edited), true);
  assert.equal(await archive.saveEdit(edited), false); // повтор того же события
  assert.equal(await archive.saveEdit({ ...edited, edited_timestamp: '2026-12-08T11:05:00.000+00:00' }), true);
  assert.equal(await archive.saveEdit({ ...edited, channel: { id: 'other' } }), false);
  assert.equal(await archive.saveEdit({ ...edited, channel: undefined, channelId: 'other' }), false);

  assert.equal(await archive.saveDelete({ id: '10', channel: { id: CHANNEL } }), true);
  assert.equal(await archive.saveDelete({ id: '10', channel: { id: CHANNEL } }), false);
  assert.equal(await archive.saveDelete({ id: '10', channelId: CHANNEL }), false);
  assert.equal(await archive.saveDelete({ id: '11', channel: { id: 'other' } }), false);

  const lines = readLines(file);
  assert.deepEqual(lines.map((r) => r.event), ['message', 'edit', 'edit', 'delete']);
  assert.equal(lines[0].content, 'msg 10'); // исходная версия цела
  assert.equal(lines[1].content, 'исправлено');
  assert.equal(lines.at(-1).id, '10');
});

test('catchUp: дописывает пропущенное в хронологическом порядке', async (t) => {
  const file = await tmp(t);
  await fsp.writeFile(file, `${JSON.stringify(toArchiveRecord(msg('100'), CHANNEL))}\n`);

  const archive = createArchive({ channelId: CHANNEL, file });
  const result = await archive.catchUp({
    fetchPage: async (before) => {
      if (before === null) return [msg('104'), msg('103'), msg('102'), msg('101')];
      return [msg('100'), msg('99')];
    },
  });

  assert.equal(result.added, 4);
  const lines = readLines(file);
  assert.deepEqual(lines.map((r) => r.id), ['100', '101', '102', '103', '104']);
});

test('catchUp: без файла делает стартовый срез из свежих сообщений', async (t) => {
  const file = await tmp(t);
  const archive = createArchive({ channelId: CHANNEL, file });
  const result = await archive.catchUp({
    fetchPage: async () => [msg('3'), msg('2'), msg('1')],
  });

  assert.equal(result.added, 3);
  assert.equal(result.seeded, true);
  assert.deepEqual(readLines(file).map((r) => r.id), ['1', '2', '3']);
});

test('catchUp: пустой файл тоже считается стартовым срезом', async (t) => {
  const file = await tmp(t);
  await fsp.writeFile(file, '');
  const archive = createArchive({ channelId: CHANNEL, file });
  const result = await archive.catchUp({ fetchPage: async () => [msg('2'), msg('1')] });
  assert.deepEqual(readLines(file).map((r) => r.id), ['1', '2']);
  assert.equal(result.seeded, true);
});

test('catchUp: файл другого канала не трогает', async (t) => {
  const file = await tmp(t);
  await fsp.writeFile(file, `${JSON.stringify(toArchiveRecord(msg('1'), 'other'))}\n`);

  const archive = createArchive({ channelId: CHANNEL, file });
  await assert.rejects(
    archive.catchUp({ fetchPage: async () => [] }),
    /принадлежит каналу other/,
  );
});

test('archivePath: exports/live-<id>.jsonl', () => {
  assert.match(archivePath(CHANNEL), /exports[\\/]live-123456789012345678\.jsonl$/);
});
