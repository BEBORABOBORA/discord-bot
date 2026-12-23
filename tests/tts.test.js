import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripForSpeech, truncateForSpeech, createTts, emojiToSpeech, FISH_VOICES } from '../bot/tts.js';

test('stripForSpeech убирает markdown и ссылки', () => {
  assert.equal(
    stripForSpeech('**привет** `код` https://x.y [ссылка](https://a.b)'),
    'привет код ссылка',
  );
});

test('stripForSpeech убирает эмодзи', () => {
  assert.equal(stripForSpeech('привет 😀 мир 😊'), 'привет мир');
  assert.equal(stripForSpeech('🎉🎊🎁'), '');
  assert.equal(stripForSpeech('текст 😀 с 😊 эмодзи'), 'текст с эмодзи');
});

test('emojiToSpeech заменяет эмодзи на названия', () => {
  assert.equal(emojiToSpeech('Привет 😀 😊 🎉'), 'Привет смайлик улыбка поппер');
  assert.equal(emojiToSpeech('👍👎'), 'лайк дизлайк');
  assert.equal(emojiToSpeech('нет эмодзи'), 'нет эмодзи');
  assert.equal(emojiToSpeech('😀😀😀'), 'смайлик смайлик смайлик');
});

test('truncateForSpeech режет длинный текст', () => {
  const long = 'слово '.repeat(100);
  const out = truncateForSpeech(long, 50);
  assert.ok(out.length <= 50, String(out.length));
  assert.ok(out.endsWith('…'));
  assert.equal(truncateForSpeech('коротко', 50), 'коротко');
  assert.equal(truncateForSpeech('', 50), '');
});

test('createTts синтезирует wav → ogg', async (t) => {
  const tts = createTts({ root: process.cwd() });
  if (!tts.available()) {
    t.skip('piper не установлен');
    return;
  }
  const ogg = await tts.synthesize('Привет');
  try {
    const buf = fs.readFileSync(ogg);
    assert.equal(buf.subarray(0, 4).toString(), 'OggS');
  } finally {
    fs.rmSync(ogg, { force: true });
  }
});

test('createTts: голоса цундере и фембой дают ogg', async (t) => {
  const root = process.cwd();
  const tts = createTts({ root });
  const models = ['ru_RU-irina-medium.onnx', 'ru_RU-denis-medium.onnx'];
  if (!tts.available() || !models.every((m) => fs.existsSync(path.join(root, 'piper', 'models', m)))) {
    t.skip('piper или голоса режимов не установлены');
    return;
  }
  for (const voice of ['tsundere', 'femboy']) {
    const ogg = await tts.synthesize('привет', { voice });
    try {
      assert.equal(fs.readFileSync(ogg).subarray(0, 4).toString(), 'OggS');
    } finally {
      fs.rmSync(ogg, { force: true });
    }
  }
});

test('createTts: при ошибке Fish озвучка откатывается на локальный голос', async (t) => {
  const root = process.cwd();
  const falls = [];
  let call;
  const tts = createTts({
    root,
    fishApiKey: 'test-key',
    fishFetch: async (url, opts) => {
      call = { url, opts, body: JSON.parse(opts.body) };
      return new Response('nope', { status: 401 });
    },
    onFallback: (msg) => falls.push(msg),
  });
  if (!tts.available() || !fs.existsSync(path.join(root, 'piper', 'models', 'ru_RU-irina-medium.onnx'))) {
    t.skip('piper или голос цундере не установлены');
    return;
  }
  const ogg = await tts.synthesize('привет', { voice: 'tsundere' });
  try {
    assert.equal(fs.readFileSync(ogg).subarray(0, 4).toString(), 'OggS');
    assert.match(call.url, /fish\.audio/);
    assert.equal(call.opts.headers.Authorization, 'Bearer test-key');
    assert.equal(call.body.reference_id, FISH_VOICES.tsundere);
    assert.equal(falls.length, 1);
    assert.match(falls[0], /Fish TTS/);
  } finally {
    fs.rmSync(ogg, { force: true });
  }
});
