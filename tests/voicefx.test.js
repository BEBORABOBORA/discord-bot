import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeVoiceFxText,
  findTrigger,
  findTriggerMatches,
  parseTriggers,
  parseTriggersWithError,
  pickFxSound,
  buildFxSpeech,
  classifyVoiceMove,
  shouldLeaveEmpty,
} from '../bot/voicefx.js';

test('normalizeVoiceFxText: нижний регистр, ё→е, без пунктуации', () => {
  assert.equal(normalizeVoiceFxText('  Привет, ЁЖИК!!!  '), 'привет ежик');
});

test('findTrigger: находит слово целиком', () => {
  const triggers = { танки: ['давайте в танки.m4a'] };
  assert.deepEqual(findTrigger('ну что, в танки?', triggers), {
    word: 'танки',
    files: ['давайте в танки.m4a'],
  });
});

test('findTrigger: не срабатывает внутри другого слова', () => {
  assert.equal(findTrigger('я танкист', { танки: ['x.m4a'] }), null);
});

test('findTrigger: выбирает самую длинную фразу', () => {
  const triggers = { гей: ['a'], 'я гей': ['b'] };
  assert.deepEqual(findTrigger('але я гей тудун', triggers), { word: 'я гей', files: ['b'] });
});

test('findTriggerMatches: возвращает все совпадения, длинные первыми', () => {
  const triggers = { гей: ['a'], 'я гей': ['b'] };
  assert.deepEqual(findTriggerMatches('але я гей тудун', triggers), [
    { word: 'я гей', files: ['b'] },
    { word: 'гей', files: ['a'] },
  ]);
});

test('parseTriggers: принимает объект строковых массивов', () => {
  assert.deepEqual(parseTriggers('{"сво":["a.m4a"]}'), { сво: ['a.m4a'] });
});

test('parseTriggers: битый json → пустой объект', () => {
  assert.deepEqual(parseTriggers('{oops'), {});
  assert.deepEqual(parseTriggers('{"сво":"a.m4a"}'), {});
});

test('parseTriggersWithError: битый json и неверный формат дают ошибку', () => {
  assert.deepEqual(parseTriggersWithError('{oops').triggers, {});
  assert.equal(typeof parseTriggersWithError('{oops').error, 'string');
  assert.deepEqual(parseTriggersWithError('{"сво":"a.m4a"}').triggers, {});
  assert.equal(typeof parseTriggersWithError('{"сво":"a.m4a"}').error, 'string');
  assert.equal(parseTriggersWithError('{"сво":["a.m4a"]}').error, null);
});

test('pickFxSound: сначала папка, потом имя файла', () => {
  const greet = [{ name: 'здарова', path: 'eblani/привет/здарова.wav' }];
  const all = [{ name: 'привет привет', path: 'eblani/привет привет.wav' }];
  assert.equal(
    pickFxSound({ greet, all }, 'greet', () => 0)?.path,
    'eblani/привет/здарова.wav',
  );
  assert.equal(
    pickFxSound({ greet: [], all }, 'greet', () => 0)?.path,
    'eblani/привет привет.wav',
  );
});

test('pickFxSound: для пока ищет пока/бай/до встречи', () => {
  const all = [{ name: 'до встречи', path: 'eblani/до встречи.wav' }];
  assert.equal(pickFxSound({ all }, 'bye', () => 0)?.name, 'до встречи');
});

test('pickFxSound: ничего не найдено → null', () => {
  assert.equal(pickFxSound({ all: [{ name: 'танки', path: 'x' }] }, 'bye'), null);
});

test('pickFxSound: не берёт «пока» из середины названия', () => {
  const all = [{ name: 'трахай пока теплый', path: 'x' }];
  assert.equal(pickFxSound({ all }, 'bye', () => 0), null);
});

test('pickFxSound: здарова и здорово подходят для приветствия', () => {
  assert.equal(pickFxSound({ all: [{ name: 'здарова', path: 'x' }] }, 'greet', () => 0)?.name, 'здарова');
  assert.equal(pickFxSound({ all: [{ name: 'здорово', path: 'y' }] }, 'greet', () => 0)?.name, 'здорово');
});

test('buildFxSpeech: приветствие и прощание с именем участника', () => {
  assert.equal(buildFxSpeech('greet', { displayName: 'Вася' }), 'Здарова, Вася!');
  assert.equal(
    buildFxSpeech('greet', { displayName: 'Вася' }, { tsundere: true }),
    'Хм... Вася, я вообще-то не ждала тебя. Но привет.',
  );
  assert.equal(
    buildFxSpeech('greet', { displayName: 'Вася' }, { femboy: true }),
    'Приветик, Вася~ Рад тебя видеть, солнышко!',
  );
  assert.equal(buildFxSpeech('greet', { user: { username: 'petya' } }), 'Здарова, petya!');
  assert.equal(buildFxSpeech('bye', { displayName: 'Вася' }, { tsundere: true }), 'Пока, Вася!');
  assert.equal(buildFxSpeech('greet', {}), '');
});

test('classifyVoiceMove: вход и выход из канала бота', () => {
  assert.equal(
    classifyVoiceMove({ oldChannelId: null, newChannelId: 'v1', botChannelId: 'v1' }),
    'greet',
  );
  assert.equal(
    classifyVoiceMove({ oldChannelId: 'v1', newChannelId: null, botChannelId: 'v1' }),
    'bye',
  );
  assert.equal(
    classifyVoiceMove({ oldChannelId: 'v1', newChannelId: 'v2', botChannelId: 'v1' }),
    'bye',
  );
  assert.equal(
    classifyVoiceMove({ oldChannelId: 'v1', newChannelId: 'v2', botChannelId: 'v2' }),
    'greet',
  );
});

test('classifyVoiceMove: боты и отсутствие бота в войсе игнорируются', () => {
  assert.equal(
    classifyVoiceMove({ oldChannelId: null, newChannelId: 'v1', botChannelId: 'v1', isBot: true }),
    null,
  );
  assert.equal(
    classifyVoiceMove({ oldChannelId: null, newChannelId: 'v1', botChannelId: null }),
    null,
  );
});

test('shouldLeaveEmpty: не трогает новое соединение или канал', () => {
  const oldConn = {};
  assert.equal(
    shouldLeaveEmpty({ connection: oldConn, currentConnection: oldConn, channelId: 'a', currentChannelId: 'a', humans: 0 }),
    true,
  );
  assert.equal(
    shouldLeaveEmpty({ connection: oldConn, currentConnection: {}, channelId: 'a', currentChannelId: 'a', humans: 0 }),
    false,
  );
  assert.equal(
    shouldLeaveEmpty({ connection: oldConn, currentConnection: oldConn, channelId: 'a', currentChannelId: 'b', humans: 0 }),
    false,
  );
  assert.equal(
    shouldLeaveEmpty({ connection: oldConn, currentConnection: oldConn, channelId: 'a', currentChannelId: 'a', humans: 1 }),
    false,
  );
  assert.equal(
    shouldLeaveEmpty({ connection: oldConn, currentConnection: null, channelId: 'a', currentChannelId: null, humans: 0 }),
    false,
  );
});
