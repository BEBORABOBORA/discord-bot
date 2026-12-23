import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanDigest } from '../bot/digest.js';

test('cleanDigest handles bot prefix variants', () => {
  assert.strictEqual(cleanDigest('не опедол: текст'), 'текст');
  assert.strictEqual(cleanDigest('оп-ездол: текст'), 'текст');
  assert.strictEqual(cleanDigest('опедол: текст'), 'текст');
  assert.strictEqual(cleanDigest('не оп ездол: текст'), 'текст');
  // 'опед' without 'ол' is not matched (needs 'ол' at end)
  assert.strictEqual(cleanDigest('опед: текст'), 'опед: текст');
  // With quotes
  assert.strictEqual(cleanDigest('не опедол: «текст»'), 'текст');
  assert.strictEqual(cleanDigest('не опедол: "текст"'), 'текст');
  // Empty quotes preserved (nothing left after cleaning → returns original)
  assert.strictEqual(cleanDigest('не опедол: «»'), 'не опедол: «»');
  // Quotes around empty → everything stripped → falls back to original
  assert.strictEqual(cleanDigest('не опедол: " «» "'), 'не опедол: " «» "');  // Only prefix — no text after
  assert.strictEqual(cleanDigest('не опедол:'), 'не опедол:');
});

test('cleanDigest preserves text after quote removal', () => {
  assert.strictEqual(cleanDigest('«теперь нет» — кончил в арбуз'), 'теперь нет — кончил в арбуз');
  assert.strictEqual(cleanDigest('«теперь нет» — кончил в арбуз (40)'), 'теперь нет — кончил в арбуз (40)');
  assert.strictEqual(cleanDigest('не опедол: «теперь нет» — кончил в арбуз'), 'теперь нет — кончил в арбуз');
});

test('cleanDigest preserves text when all stripping fails', () => {
  // 'опед' lacks 'ол' so nothing gets stripped
  const original = 'опед: текст';
  const result = cleanDigest(original);
  assert.strictEqual(result, original);
});

test('cleanDigest fallback when empty result', () => {
  const original = 'не опедол: «»';
  const result = cleanDigest(original);
  assert.strictEqual(result, 'не опедол: «»');
});