import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDraw, buildImageUrl, remainingCooldown, checkImageResponse,
  DRAW_MAX_PROMPT, DRAW_COOLDOWN_MS,
} from '../bot/art.js';

test('parseDraw: trim, пустой промпт и граница 500', () => {
  assert.deepEqual(parseDraw('  кот в космосе  '), { ok: true, prompt: 'кот в космосе' });
  assert.equal(parseDraw('   ').ok, false);
  assert.equal(parseDraw(`!нарисуй ${'x'.repeat(DRAW_MAX_PROMPT)}`).ok, false);
  assert.equal(parseDraw('x'.repeat(DRAW_MAX_PROMPT)).ok, true);
  assert.equal(parseDraw('x'.repeat(DRAW_MAX_PROMPT + 1)).ok, false);
});

test('buildImageUrl: кодирует промпт и параметры', () => {
  const url = buildImageUrl('кот в космосе', { seed: 7 });
  assert.match(url, /^https:\/\/image\.pollinations\.ai\/prompt\//);
  assert.equal(decodeURIComponent(url.split('/prompt/')[1].split('?')[0]), 'кот в космосе');
  assert.match(url, /width=768/);
  assert.match(url, /height=768/);
  assert.match(url, /seed=7/);
  assert.match(url, /safe=true/);
  assert.match(buildImageUrl('x', { safe: false }), /safe=false/);
});

test('remainingCooldown: до, во время и после', () => {
  assert.equal(remainingCooldown(0, 1_000), 0);
  assert.equal(remainingCooldown(1_000, 1_000), DRAW_COOLDOWN_MS);
  assert.equal(remainingCooldown(1_000, 36_000), 10_000);
  assert.equal(remainingCooldown(1_000, 46_000), 0);
});

test('checkImageResponse: 429, 402, картинка и не картинка', () => {
  const res = (status, type = 'image/jpeg', headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': type, ...headers }),
  });
  const limit = checkImageResponse(res(429, 'image/jpeg', { 'retry-after': '30' }));
  assert.equal(limit.ok, false);
  assert.equal(limit.retryAfterSec, 30);
  assert.equal(checkImageResponse(res(402)).retryAfterSec, 45);
  assert.equal(checkImageResponse(res(200)).ok, true);
  assert.equal(checkImageResponse(res(200, 'text/html')).ok, false);
  assert.equal(checkImageResponse(res(500)).ok, false);
});
