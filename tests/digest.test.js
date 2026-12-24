import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanDigest, fallbackDigest } from '../bot/digest.js';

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

test('cleanDigest отклоняет английские рассуждения модели вместо дайджеста', () => {
  const leaked = 'We need to produce a short digest: 8-12 lines total. Format: first paragraph '
    + '(one paragraph) "что обсуждали" (what discussed) then 2-5 short points, then one quote. '
    + "Let's design paragraph as 3 lines. That's total 5 lines, which is within 8-12? Wait they said 8-12 lines total.";
  assert.strictEqual(cleanDigest(leaked), '');
});

test('cleanDigest оставляет нормальный русский дайджест', () => {
  const good = 'В чате весь день обсуждали игры и спорили о тактиках.\n\n'
    + '- Все ждут обновления.\n- Кто-то снова проспал.\n\n'
    + '«Ну это было ожидаемо» — b4ller';
  assert.strictEqual(cleanDigest(good), good);
});

test('fallbackDigest не дублирует заголовок', () => {
  const text = fallbackDigest({
    messages: [{ author: 'b4ller', text: 'привет' }],
    stats: { total: 1, authors: [{ name: 'b4ller', count: 1 }] },
    hours: 24,
    random: () => 0,
  });
  assert.doesNotMatch(text, /Дайджест/);
  assert.match(text, /Сообщений: 1/);
});