import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pcmStats, pickLoudestWindow, scoreUtterance, memeFileName,
  parseMemeCommand, canAutoClip, isDuplicateMeme, pruneMemes,
  MEME_MAX_FILES, MEME_MIN_GAP_MS,
} from '../bot/memes.js';

const RATE = 48000;
const CHANNELS = 2;

/** PCM s16le: value на весь буфер. */
function pcmOf(seconds, value = 0, rate = RATE, channels = CHANNELS) {
  const samples = Math.floor(seconds * rate * channels);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) buf.writeInt16LE(value, i * 2);
  return buf;
}

test('pcmStats: RMS и пик тишины и сигнала', () => {
  assert.deepEqual(pcmStats(Buffer.alloc(0)), { rms: 0, peak: 0 });
  const quiet = pcmStats(pcmOf(0.2, 1000));
  assert.ok(quiet.rms > 0.02 && quiet.rms < 0.04);
  assert.ok(quiet.peak > 0.02 && quiet.peak < 0.04);
  const loud = pcmStats(pcmOf(0.2, 32767));
  assert.ok(loud.rms > 0.99);
  assert.ok(loud.peak > 0.99);
});

test('pickLoudestWindow: короткая фраза не режется', () => {
  const pcm = pcmOf(3, 5000);
  const out = pickLoudestWindow(pcm);
  assert.equal(out.pcm.length, pcm.length);
  assert.ok(Math.abs(out.seconds - 3) < 0.01);
});

test('pickLoudestWindow: длинную режет по самому громкому окну', () => {
  const rate = 8000;
  // 20 секунд тишины, с 10-й по 12-ю — громко.
  const samples = 20 * rate;
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const sec = i / rate;
    buf.writeInt16LE(sec >= 10 && sec < 12 ? 20000 : 100, i * 2);
  }
  const out = pickLoudestWindow(buf, { maxSeconds: 12, sampleRate: rate, channels: 1 });
  assert.ok(Math.abs(out.seconds - 12) < 0.5);
  assert.ok(out.rms > 0.1, String(out.rms));
  assert.ok(out.pcm.length < buf.length);
});

test('scoreUtterance: крик, мат, смех, тишина, слишком коротко', () => {
  const scream = scoreUtterance({ text: '', rms: 0.1, peak: 0.9, seconds: 3 });
  assert.equal(scream.auto, true);
  assert.ok(scream.score >= 3);

  const quiet = scoreUtterance({ text: 'просто рассказываю историю', rms: 0.01, peak: 0.05, seconds: 15 });
  assert.equal(quiet.auto, false);
  assert.ok(quiet.score < 3);

  const swearing = scoreUtterance({ text: 'да бля', rms: 0.012, peak: 0.06, seconds: 2 });
  assert.equal(swearing.auto, true);

  const laugh = scoreUtterance({ text: 'ахахахаха', rms: 0.012, peak: 0.06, seconds: 2 });
  assert.equal(laugh.auto, true);

  const silence = scoreUtterance({ text: '', rms: 0.005, peak: 0.01, seconds: 2 });
  assert.equal(silence.auto, false);

  const short = scoreUtterance({ text: 'бля', rms: 0.2, peak: 0.9, seconds: 0.4 });
  assert.equal(short.auto, false);
});

test('memeFileName: локальное время, ник и безопасный текст', () => {
  const at = new Date(2026, 11, 11, 14, 30, 5).getTime();
  const name = memeFileName({ at, user: 'kitmav', text: 'ого: "круто" / да?' });
  assert.match(name, /^мем 2026-12-11 14-30-05 kitmav — /);
  assert.ok(name.endsWith('.ogg'));
  assert.doesNotMatch(name, /[<>:"/\\|?*]/);
  assert.ok(name.length <= 120);
});

test('memeFileName: пустой текст и длинный ник', () => {
  const at = new Date(2026, 11, 11, 9, 5, 1).getTime();
  const name = memeFileName({ at, user: 'x'.repeat(100), text: '' });
  assert.match(name, /без слов\.ogg$/);
  assert.ok(name.length <= 120);
});

test('parseMemeCommand: все варианты', () => {
  assert.deepEqual(parseMemeCommand(''), { action: 'save' });
  assert.deepEqual(parseMemeCommand('  '), { action: 'save' });
  assert.deepEqual(parseMemeCommand('3'), { action: 'play', index: 3 });
  assert.deepEqual(parseMemeCommand('последний'), { action: 'playLatest' });
  assert.deepEqual(parseMemeCommand('last'), { action: 'playLatest' });
  assert.deepEqual(parseMemeCommand('удали 3'), { action: 'delete', index: 3 });
  assert.deepEqual(parseMemeCommand('delete 2'), { action: 'delete', index: 2 });
  assert.deepEqual(parseMemeCommand('вкл'), { action: 'on' });
  assert.deepEqual(parseMemeCommand('выкл'), { action: 'off' });
  assert.deepEqual(parseMemeCommand('список'), { action: 'list' });
  const unknown = parseMemeCommand('какой-то текст');
  assert.equal(unknown.action, 'unknown');
});

test('canAutoClip: пауза и часовой лимит', () => {
  const now = 1_000_000;
  assert.equal(canAutoClip({ now, lastAt: 0, hourCount: 0 }).ok, true);
  const gap = canAutoClip({ now, lastAt: now - 10_000, hourCount: 0 });
  assert.equal(gap.ok, false);
  assert.equal(gap.reason, 'gap');
  assert.equal(gap.waitMs, MEME_MIN_GAP_MS - 10_000);
  const hour = canAutoClip({ now, lastAt: now - MEME_MIN_GAP_MS, hourCount: 12 });
  assert.equal(hour.ok, false);
  assert.equal(hour.reason, 'hour');
});

test('isDuplicateMeme: тот же текст и человек за 10 минут', () => {
  const now = 1_000_000_000;
  const items = [{ userId: 'u1', text: 'да бля', at: now - 60_000 }];
  assert.equal(isDuplicateMeme(items, { userId: 'u1', text: 'ДА БЛЯ!', now }), true);
  assert.equal(isDuplicateMeme(items, { userId: 'u2', text: 'да бля', now }), false);
  assert.equal(isDuplicateMeme(items, { userId: 'u1', text: 'да бля', now: now + 11 * 60_000 }), false);
  assert.equal(isDuplicateMeme(items, { userId: 'u1', text: '', now }), false);
});

test('pruneMemes: оставляет самые новые', () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ at: i, file: `f${i}.ogg` }));
  const { keep, removed } = pruneMemes(items, 3);
  assert.deepEqual(keep.map((x) => x.file), ['f2.ogg', 'f3.ogg', 'f4.ogg']);
  assert.deepEqual(removed.map((x) => x.file), ['f0.ogg', 'f1.ogg']);
  assert.equal(MEME_MAX_FILES, 400);
});
