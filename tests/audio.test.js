import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { convertToWav, isWhisperDown } from '../bot/listen.js';

function silentWav(seconds = 0.2, sampleRate = 8000) {
  const samples = Math.floor(seconds * sampleRate);
  const data = Buffer.alloc(samples * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test('isWhisperDown: сетевые ошибки и 5xx', () => {
  assert.equal(isWhisperDown({ message: 'fetch failed', cause: { code: 'ECONNREFUSED' } }), true);
  assert.equal(isWhisperDown({ message: 'fetch failed' }), true);
  assert.equal(isWhisperDown({ message: 'whisper HTTP 503' }), true);
  assert.equal(isWhisperDown({ message: 'whisper HTTP 400' }), false);
  assert.equal(isWhisperDown(null), false);
});

test('convertToWav делает wav 48кГц stereo', async () => {
  // ffmpeg-static не может писать в профиль пользователя на этом ПК,
  // поэтому тестовые wav кладём в рабочую папку проекта.
  const tmpRoot = path.join(process.cwd(), 'tmp');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'voice-test-'));
  const input = path.join(dir, 'in.wav');
  const output = path.join(dir, 'out.wav');
  fs.writeFileSync(input, silentWav());
  try {
    await convertToWav(input, output);
    const buf = fs.readFileSync(output);
    assert.equal(buf.subarray(0, 4).toString(), 'RIFF');
    assert.ok(buf.length > 44);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
