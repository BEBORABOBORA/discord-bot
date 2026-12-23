import test from 'node:test';
import assert from 'node:assert/strict';
import { createReactionGuard } from '../bot/reactions.js';

function makeGuard() {
  let t = 1_000_000;
  const guard = createReactionGuard({ now: () => t });
  return {
    guard,
    advance: (ms) => {
      t += ms;
    },
  };
}

test('4-я реакция в окне — warn', () => {
  const { guard } = makeGuard();
  assert.equal(guard.hit('u'), null);
  assert.equal(guard.hit('u'), null);
  assert.equal(guard.hit('u'), null);
  assert.equal(guard.hit('u'), 'warn');
});

test('кулдаун 1:42: повторное ЛС не шлётся', () => {
  const { guard, advance } = makeGuard();
  for (let i = 0; i < 4; i += 1) guard.hit('u');
  assert.equal(guard.hit('u'), null);
  advance(101_999);
  assert.equal(guard.hit('u'), null);
  advance(1);
  assert.equal(guard.hit('u'), null);
  guard.hit('u');
  guard.hit('u');
  assert.equal(guard.hit('u'), 'warn');
});

test('сообщение сбрасывает счётчик', () => {
  const { guard } = makeGuard();
  guard.hit('u');
  guard.hit('u');
  guard.hit('u');
  guard.reset('u');
  guard.hit('u');
  guard.hit('u');
  guard.hit('u');
  assert.equal(guard.hit('u'), 'warn');
});

test('окно скользит', () => {
  const { guard, advance } = makeGuard();
  guard.hit('u');
  advance(1000);
  guard.hit('u');
  advance(1000);
  guard.hit('u');
  advance(100_001);
  assert.equal(guard.hit('u'), null);
  assert.equal(guard.hit('u'), 'warn');
});

test('разные пользователи считаются отдельно', () => {
  const { guard } = makeGuard();
  guard.hit('a');
  guard.hit('a');
  guard.hit('a');
  guard.hit('b');
  guard.hit('b');
  guard.hit('b');
  assert.equal(guard.hit('a'), 'warn');
  assert.equal(guard.hit('b'), 'warn');
});
