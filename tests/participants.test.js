import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeName,
  parseParticipants,
  matchPerson,
  findEntryByName,
  findStatsEntry,
  resolvePerson,
  relativeTime,
  activityNote,
  recordActivity,
  activeUnknown,
  describePerson,
  buildKnowledge,
  formatPersonCard,
  listKnown,
  MAX_USERS,
} from '../bot/participants.js';

const DATA = parseParticipants({
  server: 'не GARTIС',
  channel: 'чатъ',
  about: 'мемы и игры',
  people: [
    {
      id: 'kitmav',
      aliases: ['китмав'],
      summary: 'мемы и картинки',
      topics: ['игры', 'телефоны'],
      style: 'шутит абсурдно',
      notes: '',
    },
    {
      id: 'hailrake2015',
      aliases: ['хейлрейк'],
      summary: 'смартфоны и прошивки',
      topics: ['Android'],
      style: 'советует',
      notes: 'по технике к нему',
    },
  ],
});

function statsWith(users) {
  return { users };
}

test('normalizeName: без @, регистра, ё и подчёркиваний', () => {
  assert.equal(normalizeName('  @KitMav '), 'kitmav');
  assert.equal(normalizeName('!кто'), 'кто');
  assert.equal(normalizeName('Чёрт'), 'черт');
  assert.equal(normalizeName('denis_1234'), 'denis1234');
  assert.equal(normalizeName(null), '');
});

test('parseParticipants: читает строку JSON и русские ключи', () => {
  const data = parseParticipants(JSON.stringify({
    сервер: 'мой сервер',
    канал: 'флудилка',
    участники: [{ ник: 'Вася', описание: 'любит котиков', темы: 'коты, мемы' }],
  }));
  assert.equal(data.error, '');
  assert.equal(data.people.length, 1);
  assert.equal(data.people[0].name, 'Вася');
  assert.equal(data.people[0].summary, 'любит котиков');
  assert.deepEqual(data.people[0].topics, ['коты', 'мемы']);
  assert.equal(data.server, 'мой сервер');
  assert.equal(data.channel, 'флудилка');
});

test('parseParticipants: массив, объект-карта и пустой вход', () => {
  const fromArray = parseParticipants([{ name: 'a', summary: 'x' }, { name: 'b' }]);
  assert.deepEqual(fromArray.people.map((p) => p.name), ['a', 'b']);

  const fromMap = parseParticipants({ people: { c: { summary: 'y' } } });
  assert.equal(fromMap.people[0].name, 'c');
  assert.equal(fromMap.people[0].summary, 'y');

  const empty = parseParticipants('');
  assert.equal(empty.people.length, 0);
  assert.match(empty.error, /пуст/);
});

test('parseParticipants: битый JSON не роняет бота', () => {
  const data = parseParticipants('{ "people": [ }');
  assert.deepEqual(data.people, []);
  assert.match(data.error, /JSON/);
});

test('parseParticipants: дубликаты ников схлопываются', () => {
  const data = parseParticipants([
    { id: 'kitmav', summary: 'первый' },
    { id: 'KitMav', summary: 'второй' },
  ]);
  assert.equal(data.people.length, 1);
  assert.equal(data.people[0].summary, 'первый');
});

test('matchPerson: ник, алиас, displayName с эмодзи, упоминание', () => {
  assert.equal(matchPerson(DATA.people, 'kitmav')?.name, 'kitmav');
  assert.equal(matchPerson(DATA.people, 'Китмав')?.name, 'kitmav');
  assert.equal(matchPerson(DATA.people, 'hailrake2015 🐟')?.name, 'hailrake2015');
  assert.equal(matchPerson(DATA.people, 'ХЕЙЛРЕЙК')?.name, 'hailrake2015');
  assert.equal(matchPerson(DATA.people, 'вася'), null);
  assert.equal(matchPerson(DATA.people), null);
});

test('findEntryByName: ищет по username и displayName', () => {
  const stats = statsWith({
    1: { username: 'denis1234_', displayName: 'Дениска', messages: 3, voice: 0, lastSeen: 0, lastText: '' },
  });
  assert.equal(findEntryByName(stats, 'denis1234_')?.displayName, 'Дениска');
  assert.equal(findEntryByName(stats, 'дениска')?.username, 'denis1234_');
  assert.equal(findEntryByName(stats, 'нет такого'), null);
});

test('findStatsEntry: сопоставляет профиль с живой статистикой по алиасу', () => {
  const stats = statsWith({
    1: { username: 'hailrake2015', displayName: 'Хейлрейк', messages: 7, voice: 0, lastSeen: 0, lastText: '' },
  });
  const person = matchPerson(DATA.people, 'хейлрейк');
  assert.equal(findStatsEntry(stats, person)?.messages, 7);
  assert.equal(findStatsEntry(stats, null), null);
});

test('relativeTime: минуты, часы, дни', () => {
  const now = 1_800_000_000_000;
  assert.equal(relativeTime(now - 30_000, now), 'только что');
  assert.equal(relativeTime(now - 5 * 60_000, now), '5 мин назад');
  assert.equal(relativeTime(now - 3 * 3_600_000, now), '3 ч назад');
  assert.equal(relativeTime(now - 2 * 86_400_000, now), '2 дн назад');
  assert.equal(relativeTime(0, now), '');
});

test('activityNote: сообщения, войс и время', () => {
  const now = 1_800_000_000_000;
  const note = activityNote({ messages: 12, voice: 2, lastSeen: now - 60_000 }, now);
  assert.match(note, /12 сообщений/);
  assert.match(note, /2 фразы в войсе/);
  assert.match(note, /1 мин назад/);
  assert.equal(activityNote(null), '');
});

test('recordActivity: считает текст и войс, не мутирует исходник', () => {
  const before = statsWith({});
  const once = recordActivity(before, {
    userId: 'u1',
    username: 'kitmav',
    displayName: 'Кит',
    text: '  привет\nмир ',
  });
  assert.deepEqual(before.users, {});
  assert.equal(once.users.u1.messages, 1);
  assert.equal(once.users.u1.voice, 0);
  assert.equal(once.users.u1.lastText, 'привет мир');

  const twice = recordActivity(once, { userId: 'u1', kind: 'voice', text: 'чё делаете' });
  assert.equal(twice.users.u1.messages, 1);
  assert.equal(twice.users.u1.voice, 1);
  assert.equal(twice.users.u1.displayName, 'Кит', 'не теряет прошлый displayName');
});

test('recordActivity: не стирает счётчик слов', () => {
  const before = statsWith({ u1: { messages: 1, words: { мем: 2 }, total: 2 } });
  const after = recordActivity(before, { userId: 'u1', kind: 'voice', text: 'мем' });
  assert.deepEqual(after.users.u1.words, { мем: 2 });
  assert.equal(after.users.u1.total, 2);
});

test('recordActivity: без id ничего не пишет', () => {
  assert.deepEqual(recordActivity(null, {}), { users: {} });
  assert.deepEqual(recordActivity(null, { username: '   ' }), { users: {} });
});

test('recordActivity: список пользователей не растёт бесконечно', () => {
  let stats = statsWith({});
  for (let i = 0; i < MAX_USERS + 15; i += 1) {
    stats = recordActivity(stats, {
      userId: `u${i}`,
      username: `user${i}`,
      at: 1_000 + i,
    });
  }
  const ids = Object.keys(stats.users);
  assert.equal(ids.length, MAX_USERS);
  assert.ok(ids.includes(`u${MAX_USERS + 14}`), 'свежий пользователь на месте');
  assert.ok(!ids.includes('u0'), 'самый старый вытеснен');
});

test('activeUnknown: показывает тех, кого нет в profiles', () => {
  const stats = statsWith({
    1: { username: 'kitmav', displayName: 'kitmav', messages: 9, voice: 1, lastSeen: 0, lastText: '' },
    2: { username: 'vasyan', displayName: 'Васян', messages: 4, voice: 0, lastSeen: 0, lastText: '' },
    3: { username: 'gone', displayName: 'gone', messages: 0, voice: 0, lastSeen: 0, lastText: '' },
  });
  const unknown = activeUnknown(stats, DATA.people, 5);
  assert.deepEqual(unknown.map((e) => e.username), ['vasyan']);
});

test('describePerson: профиль + живая статистика одной строкой', () => {
  const text = describePerson(DATA.people[0], {
    messages: 5, voice: 0, lastSeen: Date.now(), lastText: '',
  });
  assert.match(text, /^kitmav — /);
  assert.match(text, /мемы и картинки/);
  assert.match(text, /темы: игры, телефоны/);
  assert.match(text, /5 сообщений/);
  assert.equal(describePerson({ name: 'nole' }), 'nole');
});

test('buildKnowledge: профиль автора, roster и незнакомцы', () => {
  const stats = statsWith({
    9: { username: 'vasyan', displayName: 'Васян', messages: 4, voice: 0, lastSeen: 0, lastText: '' },
  });
  const text = buildKnowledge({ data: DATA, authorName: 'Китмав', stats, now: 1_800_000_000_000 });

  assert.match(text, /Люди в чате «чатъ»/);
  assert.match(text, /Сейчас с тобой говорит kitmav — /);
  assert.match(text, /- hailrake2015 — /, 'остальные в списке');
  assert.doesNotMatch(text, /^- kitmav/m, 'автор не дублируется в списке');
  assert.match(text, /Ещё пишут.*Васян/);
});

test('resolvePerson: находит профиль по серверному нику через статистику', () => {
  const stats = statsWith({
    9: { username: 'kitmav', displayName: 'пожиратель арбузов', messages: 2, voice: 1, lastSeen: 0 },
  });
  const { person, entry } = resolvePerson(DATA.people, stats, 'пожиратель арбузов');
  assert.equal(person?.name, 'kitmav');
  assert.equal(entry?.username, 'kitmav');
});

test('buildKnowledge: по displayName берёт профиль, а не «профиля нет»', () => {
  const stats = statsWith({
    9: { username: 'kitmav', displayName: 'пожиратель арбузов', messages: 2, voice: 1, lastSeen: 0 },
  });
  const text = buildKnowledge({ data: DATA, authorName: 'пожиратель арбузов', stats });

  assert.match(text, /Сейчас с тобой говорит пожиратель арбузов \(юзер kitmav\) — мемы и картинки/);
  assert.doesNotMatch(text, /Профиля у него пока нет/);
});

test('buildKnowledge: знает про незнакомого автора и не выдумывает', () => {
  const stats = statsWith({
    7: { username: 'novichok', displayName: 'Новичок', messages: 3, voice: 0, lastSeen: 0, lastText: '' },
  });
  const text = buildKnowledge({ data: DATA, authorName: 'Новичок', stats });
  assert.match(text, /Сейчас с тобой говорит Новичок \(3 сообщения\)/);
  assert.match(text, /не выдумывай/);
  assert.doesNotMatch(text, /Ещё пишут[^\n]*Новичок/, 'автор не дублируется в незнакомцах');
});

test('buildKnowledge: укладывается в лимит и не теряет автора', () => {
  const people = Array.from({ length: 40 }, (_, i) => ({
    name: `user${i}`,
    aliases: [],
    summary: 'очень длинное описание '.repeat(10),
    topics: ['тема'],
    style: '',
    notes: '',
  }));
  const text = buildKnowledge({
    data: { people, server: 's', channel: 'c', about: '' },
    authorName: 'user39',
    limit: 600,
  });
  assert.ok(text.length <= 600, `длина ${text.length}`);
  assert.match(text, /Сейчас с тобой говорит user39/);
});

test('formatPersonCard: карточка с профилем, статистикой и последней фразой', () => {
  const now = 1_800_000_000_000;
  const entry = {
    username: 'kitmav',
    displayName: 'kitmav',
    messages: 12,
    voice: 2,
    lastSeen: now - 5 * 60_000,
    lastText: 'залетайте в войс',
  };
  const card = formatPersonCard(DATA.people[0], entry, now);
  assert.match(card, /kitmav/);
  assert.match(card, /мемы и картинки/);
  assert.match(card, /Темы: игры, телефоны/);
  assert.match(card, /12 сообщений/);
  assert.match(card, /5 мин назад/);
  assert.match(card, /залетайте в войс/);
});

test('formatPersonCard: без профиля честно говорит, что это наблюдения', () => {
  const card = formatPersonCard(null, {
    username: 'vasyan', displayName: 'Васян', messages: 3, voice: 0, lastSeen: 0, lastText: '',
  });
  assert.match(card, /Васян/);
  assert.match(card, /только мои наблюдения/);
});

test('listKnown: список людей со статистикой и незнакомцами', () => {
  const stats = statsWith({
    1: { username: 'kitmav', displayName: 'kitmav', messages: 8, voice: 0, lastSeen: 0, lastText: '' },
    2: { username: 'vasyan', displayName: 'Васян', messages: 2, voice: 0, lastSeen: 0, lastText: '' },
  });
  const text = listKnown(DATA, stats);
  assert.match(text, /Знаю 2 человека/);
  assert.match(text, /1\. kitmav — 8 сообщений/);
  assert.match(text, /2\. hailrake2015/);
  assert.match(text, /Без профиля, но пишут: Васян/);
});
