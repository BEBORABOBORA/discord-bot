import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  DEFAULT_SETTINGS,
  normalizeSay,
  applySetting,
  controlStateView,
  isAllowedOrigin,
  createControlServer,
} from '../admin/admin-control.js';

test('normalizeSay: обрезает текст и требует цель', () => {
  assert.deepEqual(normalizeSay({ text: '  привет  ', chat: true }), {
    ok: true, text: 'привет', chat: true, voice: false,
  });
  assert.equal(normalizeSay({ text: '', chat: true }).ok, false);
  assert.equal(normalizeSay({ text: 'привет' }).ok, false);
  assert.equal(normalizeSay({ text: 'x'.repeat(2001), chat: true }).ok, false);
});

test('applySetting: voice включает и выключает Whisper', () => {
  const off = applySetting(DEFAULT_SETTINGS, 'voice', false);
  assert.equal(off.ok, true);
  assert.equal(off.changed, true);
  assert.deepEqual(off.effects, ['whisper-stop']);
  assert.equal(off.settings.voice, false);

  const on = applySetting(off.settings, 'voice', true);
  assert.deepEqual(on.effects, ['whisper-start']);
});

test('applySetting: autoJoin включает автовход, остальные — без побочных действий', () => {
  assert.deepEqual(applySetting(DEFAULT_SETTINGS, 'autoJoin', true).effects, []);
  assert.deepEqual(
    applySetting({ ...DEFAULT_SETTINGS, autoJoin: false }, 'autoJoin', true).effects,
    ['join-occupied'],
  );
  assert.deepEqual(applySetting(DEFAULT_SETTINGS, 'tts', false).effects, []);
  assert.deepEqual(applySetting(DEFAULT_SETTINGS, 'sounds', false).effects, []);
});

test('applySetting: режимы цундере и фембой взаимоисключающие', () => {
  assert.equal(DEFAULT_SETTINGS.tsundere, false);
  assert.equal(DEFAULT_SETTINGS.femboy, false);

  const tsundere = applySetting(DEFAULT_SETTINGS, 'tsundere', true);
  assert.equal(tsundere.ok, true);
  assert.equal(tsundere.settings.tsundere, true);
  assert.equal(tsundere.settings.femboy, false);
  assert.deepEqual(tsundere.effects, []);

  const femboy = applySetting(tsundere.settings, 'femboy', true);
  assert.equal(femboy.ok, true);
  assert.equal(femboy.settings.femboy, true);
  assert.equal(femboy.settings.tsundere, false);

  const back = applySetting(femboy.settings, 'tsundere', true);
  assert.equal(back.settings.tsundere, true);
  assert.equal(back.settings.femboy, false);
  assert.equal(back.changed, true);

  assert.equal(applySetting(DEFAULT_SETTINGS, 'femboy', 'да').ok, false);
});

test('applySetting: задержка между звуками — целое число секунд в диапазоне', () => {
  assert.equal(DEFAULT_SETTINGS.soundDelaySec, 60);
  assert.equal(applySetting(DEFAULT_SETTINGS, 'soundDelaySec', 60).changed, false);

  const slower = applySetting(DEFAULT_SETTINGS, 'soundDelaySec', 180);
  assert.equal(slower.ok, true);
  assert.equal(slower.changed, true);
  assert.equal(slower.settings.soundDelaySec, 180);
  assert.deepEqual(slower.effects, ['sound-delay']);

  assert.equal(applySetting(DEFAULT_SETTINGS, 'soundDelaySec', 5).ok, true);
  assert.equal(applySetting(DEFAULT_SETTINGS, 'soundDelaySec', 3600).ok, true);
  assert.equal(applySetting(DEFAULT_SETTINGS, 'soundDelaySec', 4).ok, false);
  assert.equal(applySetting(DEFAULT_SETTINGS, 'soundDelaySec', 3601).ok, false);
  assert.equal(applySetting(DEFAULT_SETTINGS, 'soundDelaySec', 1.5).ok, false);
  assert.equal(applySetting(DEFAULT_SETTINGS, 'soundDelaySec', '60').ok, false);
});

test('applySetting: неизвестный ключ и не-boolean отклоняются', () => {
  assert.equal(applySetting(DEFAULT_SETTINGS, 'nope', true).ok, false);
  assert.equal(applySetting(DEFAULT_SETTINGS, 'tts', 'yes').ok, false);
});

test('controlStateView: форма состояния и значения по умолчанию', () => {
  const view = controlStateView({
    pid: 123,
    settings: { voice: false },
    voice: { connected: true, status: 'ready', channelId: '1', channelName: 'СВО', humans: 2 },
  });
  assert.equal(view.ok, true);
  assert.equal(view.pid, 123);
  assert.equal(view.settings.voice, false);
  assert.equal(view.settings.tts, true);
  assert.deepEqual(view.voice, {
    connected: true, status: 'ready', channelId: '1', channelName: 'СВО', humans: 2,
  });
});

test('isAllowedOrigin: только локальная панель', () => {
  assert.equal(isAllowedOrigin(undefined), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:8787'), true);
  assert.equal(isAllowedOrigin('http://localhost:8787'), true);
  assert.equal(isAllowedOrigin('https://evil.example'), false);
  assert.equal(isAllowedOrigin('http://127.0.0.1:9999'), false);
});

test('control server: state, say, set, reconnect и защита', async () => {
  const calls = [];
  const server = createControlServer({
    port: 0,
    log: () => {},
    getState: () => ({ ok: true, pid: 7, settings: DEFAULT_SETTINGS, voice: { connected: true, status: 'ready' } }),
    say: async (payload) => {
      calls.push(['say', payload]);
      return { ok: true, chat: payload.chat, voice: payload.voice };
    },
    setSetting: async (key, value) => {
      calls.push(['set', key, value]);
      return applySetting(DEFAULT_SETTINGS, key, value);
    },
    reconnectVoice: async () => {
      calls.push(['reconnectVoice']);
      return { ok: true, channelName: 'СВО' };
    },
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'content-type': 'application/json', 'x-admin-control': 'panel' };
  const post = (body, extra = {}) => fetch(`${base}/control`, {
    method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body),
  });

  const state = await fetch(`${base}/state`).then((r) => r.json());
  assert.equal(state.pid, 7);

  const said = await post({ action: 'say', text: 'привет', chat: true }).then((r) => r.json());
  assert.equal(said.ok, true);
  assert.deepEqual(calls[0], ['say', { text: 'привет', chat: true, voice: false }]);

  const set = await post({ action: 'set', key: 'tts', value: false }).then((r) => r.json());
  assert.equal(set.ok, true);
  assert.equal(set.state.settings.tts, false);

  const setDelay = await post({ action: 'set', key: 'soundDelaySec', value: 120 }).then((r) => r.json());
  assert.equal(setDelay.ok, true);
  assert.equal(setDelay.state.settings.soundDelaySec, 120);
  assert.equal((await post({ action: 'set', key: 'soundDelaySec', value: 1 })).status, 400);

  const reconnected = await post({ action: 'reconnectVoice' }).then((r) => r.json());
  assert.equal(reconnected.ok, true);

  assert.equal((await fetch(`${base}/control`, { method: 'GET' })).status, 405);
  assert.equal((await post({ action: 'nope' })).status, 400);
  assert.equal(
    (await post({ action: 'say', text: 'x', chat: true }, { origin: 'https://evil.example' })).status,
    403,
  );
  assert.equal(
    (await post({ action: 'say', text: 'x', chat: true }, { 'x-admin-control': '' })).status,
    403,
  );
  server.close();
});