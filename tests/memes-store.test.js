import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pcmToOgg, createMemeStore } from '../bot/memes-store.js';

function pcmOf(seconds, value = 1000, rate = 48000, channels = 2) {
  const samples = Math.floor(seconds * rate * channels);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) buf.writeInt16LE(value, i * 2);
  return buf;
}

function tmpDir() {
  const root = path.join(process.cwd(), 'tmp');
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, 'memes-test-'));
}

test('pcmToOgg: делает ogg/opus из сырого PCM', async () => {
  const ogg = await pcmToOgg(pcmOf(0.4));
  assert.ok(ogg.length > 100);
  assert.equal(ogg.subarray(0, 4).toString(), 'OggS');
});

test('createMemeStore: add пишет файл и индекс, load читает', async () => {
  const dir = tmpDir();
  const indexFile = path.join(dir, 'memes.json');
  try {
    const store = createMemeStore({ dir: path.join(dir, 'мемы'), indexFile });
    const record = await store.add({
      pcm: pcmOf(0.3, 5000),
      name: 'мем тест — да бля.ogg',
      meta: { user: 'tester', userId: 'u1', text: 'да бля', source: 'auto', at: 123 },
    });
    assert.equal(record.file, 'мем тест — да бля.ogg');
    assert.ok(fs.existsSync(path.join(dir, 'мемы', record.file)));

    const second = createMemeStore({ dir: path.join(dir, 'мемы'), indexFile });
    assert.equal(second.load().length, 1);
    assert.equal(second.load()[0].text, 'да бля');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createMemeStore: remove и prune удаляют файлы', async () => {
  const dir = tmpDir();
  const indexFile = path.join(dir, 'memes.json');
  try {
    const store = createMemeStore({ dir: path.join(dir, 'мемы'), indexFile });
    for (let i = 0; i < 3; i += 1) {
      await store.add({
        pcm: pcmOf(0.2, 3000 + i),
        name: `мем ${i}.ogg`,
        meta: { user: 't', userId: 'u', text: `фраза ${i}`, source: 'auto', at: i },
      });
    }
    assert.equal(store.all().length, 3);

    const removed = store.prune(2);
    assert.equal(removed.length, 1);
    assert.equal(store.all().length, 2);
    assert.equal(fs.existsSync(path.join(dir, 'мемы', 'мем 0.ogg')), false);

    const first = store.all()[0];
    store.remove(first.file);
    assert.equal(store.all().length, 1);
    assert.equal(fs.existsSync(path.join(dir, 'мемы', first.file)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createMemeStore: битый индекс не роняет load', () => {
  const dir = tmpDir();
  const indexFile = path.join(dir, 'memes.json');
  try {
    fs.writeFileSync(indexFile, '{битый json');
    const store = createMemeStore({ dir: path.join(dir, 'мемы'), indexFile });
    assert.deepEqual(store.load(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
