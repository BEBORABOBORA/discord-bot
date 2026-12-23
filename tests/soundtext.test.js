import test from 'node:test';
import assert from 'node:assert/strict';
import { transcribeAll, groupSimilarSounds, formatSoundList } from '../bot/soundtext.js';

const sounds = [
  { name: 'cached', path: 'cached.mp3' },
  { name: 'text', path: 'text.mp3' },
  { name: 'empty', path: 'empty.mp3' },
  { name: 'bad', path: 'bad.mp3' },
];

test('transcribeAll: считает текст, пустые, ошибки и пропускает кэш', async () => {
  const result = await transcribeAll(sounds, {
    logger: () => {},
    pauseMs: 0,
    persist: false,
    lookup: (s) => (s.name === 'cached' ? { text: 'уже есть' } : null),
    transcribe: async (s) => {
      if (s.name === 'text') return 'привет';
      if (s.name === 'empty') return '';
      throw new Error('boom');
    },
  });

  assert.deepEqual(result, { total: 4, ready: 2, empty: 1, failed: 1, skipped: 1 });
});

test('transcribeAll: shouldStop прерывает после текущего файла', async () => {
  let calls = 0;
  const result = await transcribeAll(sounds, {
    logger: () => {},
    pauseMs: 0,
    persist: false,
    lookup: () => null,
    shouldStop: () => calls >= 1,
    transcribe: async () => {
      calls += 1;
      return 'ок';
    },
  });

  assert.equal(calls, 1);
  assert.equal(result.ready, 1);
  assert.equal(result.failed, 0);
});

function grouped(texts) {
  const list = Object.keys(texts).map((p) => ({ name: p, path: p }));
  return groupSimilarSounds(list, {
    lookup: (s) => (texts[s.path] ? { text: texts[s.path] } : null),
  });
}

test('groupSimilarSounds: одинаковый текст после нормализации — одна группа', () => {
  const groups = grouped({
    'a.wav': 'Взорвалась Беларусь!',
    'b.mp3': 'взорвалась беларусь',
    'c.mp3': 'совсем другое',
  });

  assert.equal(groups.get('a.wav'), 'a.wav');
  assert.equal(groups.get('b.mp3'), 'a.wav');
  assert.equal(groups.get('c.mp3'), 'c.mp3');
});

test('groupSimilarSounds: похожий текст по словам — одна группа', () => {
  const groups = grouped({
    'a.mp3': 'когда тебе засовывают в горло надо реально расслабиться',
    'b.mp3': 'когда тебе засовывают в горло тебе надо реально расслабиться',
  });

  assert.equal(groups.get('b.mp3'), 'a.mp3');
});

test('groupSimilarSounds: пустые расшифровки не объединяются', () => {
  const groups = grouped({ 'a.mp3': '', 'b.mp3': '', 'c.mp3': '' });

  assert.equal(groups.get('a.mp3'), 'a.mp3');
  assert.equal(groups.get('b.mp3'), 'b.mp3');
  assert.equal(groups.get('c.mp3'), 'c.mp3');
});

test('groupSimilarSounds: канонический ключ — самый маленький путь', () => {
  const groups = grouped({
    'z.mp3': 'одинаковый текст',
    'a.mp3': 'одинаковый текст',
  });

  assert.equal(groups.get('z.mp3'), 'a.mp3');
  assert.equal(groups.get('a.mp3'), 'a.mp3');
});

test('formatSoundList: перечисляет имена звуков через запятую', () => {
  assert.equal(
    formatSoundList([{ name: 'броколии', path: 'броколии.m4a' }, { name: 'я черный', path: 'я черный.m4a' }]),
    'броколии, я черный',
  );
  assert.equal(formatSoundList([]), '');
});
