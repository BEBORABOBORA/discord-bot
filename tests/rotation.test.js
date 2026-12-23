import test from 'node:test';
import assert from 'node:assert/strict';
import { createSoundRotation } from '../bot/rotation.js';

const A = { path: 'a.mp3', name: 'a' };
const B = { path: 'b.mp3', name: 'b' };
const C = { path: 'c.mp3', name: 'c' };

test('rotation: звук недоступен сразу после проигрывания', () => {
  const r = createSoundRotation({ minGap: 30, maxGap: 30, rng: () => 0 });
  assert.equal(r.isAvailable(A), true);
  r.markPlayed(A);
  assert.equal(r.isAvailable(A), false);
  assert.equal(r.isAvailable(B), true);
});

test('rotation: звук возвращается ровно после 30 других звуков', () => {
  const r = createSoundRotation({ minGap: 30, maxGap: 30, rng: () => 0 });
  r.markPlayed(A); // A сыграл первым, порог = 31
  for (let i = 0; i < 29; i += 1) r.markPlayed(B);
  assert.equal(r.isAvailable(A), false); // сыграно 30 всего, других 29
  r.markPlayed(C);
  assert.equal(r.isAvailable(A), true); // сыграно 31, других 30
});

test('rotation: pick не выбирает звук на паузе', () => {
  const r = createSoundRotation({ minGap: 30, maxGap: 30, rng: () => 0 });
  r.markPlayed(A);
  for (let i = 0; i < 20; i += 1) {
    const picked = r.pick([A, B]);
    assert.equal(picked, B);
  }
  assert.equal(r.pausedCount([A, B]), 1);
});

test('rotation: разброс паузы 30–40', () => {
  const low = createSoundRotation({ rng: () => 0 });
  assert.equal(low.markPlayed(A), 30);

  const high = createSoundRotation({ rng: () => 0.999999 });
  assert.equal(high.markPlayed(A), 40);
});

test('rotation: звуки одной группы делят паузу', () => {
  const a = { path: 'a.mp3', name: 'a', group: 'a.mp3' };
  const b = { path: 'b.mp3', name: 'b', group: 'a.mp3' };
  const r = createSoundRotation({ minGap: 30, maxGap: 30, rng: () => 0 });

  r.markPlayed(a);
  assert.equal(r.isAvailable(b), false);
  assert.equal(r.pausedCount([a, b]), 2);
});

test('rotation: snapshot/restore сохраняет прогресс', () => {
  const first = createSoundRotation({ minGap: 30, maxGap: 30, rng: () => 0 });
  first.markPlayed(A);
  first.markPlayed(B);
  const saved = first.snapshot();

  const second = createSoundRotation({ minGap: 30, maxGap: 30, rng: () => 0 });
  second.restore(saved);
  assert.equal(second.playCount, 2);
  assert.equal(second.isAvailable(A), false);
  assert.equal(second.isAvailable(C), true);
});
