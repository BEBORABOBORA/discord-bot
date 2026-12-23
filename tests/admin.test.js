import test from 'node:test';
import assert from 'node:assert/strict';
import {
  levelOf,
  parseLogLines,
  attachmentKind,
  rowKind,
  isAllowedPanelOrigin,
  recentLogEntries,
  parseLogWindow,
  parseLastAiReply,
  isWhisperLog,
  logEntriesForSource,
  LOG_WINDOW_MIN,
} from '../admin/admin-server.js';

test('levelOf: ошибки', () => {
  assert.equal(levelOf('unhandledRejection: TypeError: boom'), 'error');
  assert.equal(levelOf('DiscordAPIError[50035]: Invalid Form Body'), 'error');
  assert.equal(levelOf('ffmpeg exited 3199971767: Permission denied'), 'error');
});

test('levelOf: предупреждения', () => {
  assert.equal(levelOf('основной: лимит 402, пауза 15 мин.'), 'warn');
  assert.equal(levelOf('AI не ответил (попытка 1/4).'), 'warn');
  assert.equal(levelOf('не удалось получить профиль'), 'warn');
  assert.equal(levelOf('timeout while fetching'), 'warn');
});

test('levelOf: обычные строки', () => {
  assert.equal(levelOf('Онлайн: не опездол#3032'), 'info');
  assert.equal(levelOf('Участники: знаю 16 человек'), 'info');
  assert.equal(levelOf(''), 'info');
});

test('parseLogLines: дата, уровень и многострочные продолжения', () => {
  const lines = [
    '[2026-12-08 19:41:57] unhandledRejection: TypeError: boom',
    '    at toRecord (export.js:67:42)',
    '    at toArchiveRecord (archive.js:14:15)',
    '[2026-12-08 19:42:10] Онлайн: бот',
    '',
    'мусор без даты',
  ];

  const entries = parseLogLines(lines);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].ts, '2026-12-08 19:41:57');
  assert.equal(entries[0].level, 'error');
  assert.match(entries[0].text, /at toRecord/);
  assert.match(entries[0].text, /at toArchiveRecord/);
  assert.equal(entries[1].level, 'info');
  assert.match(entries[1].text, /^Онлайн: бот/);
});

test('parseLogLines: строка без даты до первой записи игнорируется', () => {
  const entries = parseLogLines(['привет', '[2026-01-01 00:00:00] тест']);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, 'тест');
});

test('attachmentKind: изображения, гифки и прочее', () => {
  assert.equal(attachmentKind({ contentType: 'image/png', name: 'a.png' }), 'image');
  assert.equal(attachmentKind({ contentType: 'image/jpeg', name: 'photo.jpg' }), 'image');
  assert.equal(attachmentKind({ contentType: 'image/gif', name: 'cat.gif' }), 'gif');
  assert.equal(attachmentKind({ contentType: 'application/octet-stream', name: 'loop.GIF' }), 'gif');
  assert.equal(attachmentKind({ contentType: 'audio/ogg', name: 'voice.ogg' }), null);
  assert.equal(attachmentKind({}), null);
});

test('rowKind: гифка важнее картинки, текст — если нет медиа', () => {
  assert.equal(rowKind({ content: 'привет', attachments: [] }), 'text');
  assert.equal(rowKind({ content: '', attachments: [{ contentType: 'image/png', name: 'a.png' }] }), 'image');
  assert.equal(rowKind({
    content: 'подпись',
    attachments: [{ contentType: 'image/png', name: 'a.png' }, { contentType: 'image/gif', name: 'b.gif' }],
  }), 'gif');
  assert.equal(rowKind({ content: '', attachments: [{ contentType: 'audio/ogg', name: 'v.ogg' }] }), 'other');
});

test('isAllowedPanelOrigin: разрешает 127.0.0.1 и localhost на нужном порту', () => {
  assert.equal(isAllowedPanelOrigin('http://127.0.0.1:8787', 8787), true);
  assert.equal(isAllowedPanelOrigin('http://localhost:8787', 8787), true);
  assert.equal(isAllowedPanelOrigin('http://127.0.0.1:8788', 8787), false);
  assert.equal(isAllowedPanelOrigin('http://localhost:8788', 8787), false);
  assert.equal(isAllowedPanelOrigin('http://example.com', 8787), false);
  assert.equal(isAllowedPanelOrigin('http://192.168.1.1:8787', 8787), false);
});

test('isAllowedPanelOrigin: без Origin пропускает (curl/скрипты)', () => {
  assert.equal(isAllowedPanelOrigin('', 8787), true);
  assert.equal(isAllowedPanelOrigin(null, 8787), true);
  assert.equal(isAllowedPanelOrigin(undefined, 8787), true);
});

test('isAllowedPanelOrigin: невалидный Origin отклоняется', () => {
  assert.equal(isAllowedPanelOrigin('not-a-url', 8787), false);
  assert.equal(isAllowedPanelOrigin('http://', 8787), false);
});

test('recentLogEntries: по умолчанию только последние 5 минут', () => {
  const now = new Date(2026, 11, 21, 15, 10, 0).getTime();
  const entries = [
    { ts: '2026-12-21 15:04:59', text: 'старое', level: 'info' },
    { ts: '2026-12-21 15:05:00', text: 'на границе', level: 'info' },
    { ts: '2026-12-21 15:09:59', text: 'свежее', level: 'info' },
  ];
  assert.equal(LOG_WINDOW_MIN, 5);
  assert.deepEqual(recentLogEntries(entries, 5, now).map((entry) => entry.text), ['на границе', 'свежее']);
  assert.equal(recentLogEntries(entries, 0, now).length, 3);
});

test('parseLogWindow: значение по умолчанию и all', () => {
  assert.equal(parseLogWindow(null), 5);
  assert.equal(parseLogWindow(''), 5);
  assert.equal(parseLogWindow('abc'), 5);
  assert.equal(parseLogWindow('-2'), 5);
  assert.equal(parseLogWindow('15'), 15);
  assert.equal(parseLogWindow('0'), 0);
  assert.equal(parseLogWindow('all'), 0);
});

test('parseLastAiReply: модель и провайдер последнего ответа', () => {
  const entries = [
    { ts: '2026-12-21 15:20:00', text: 'AI: ответ готов (openai/gpt-6-luna, основной).' },
    { ts: '2026-12-21 15:28:47', text: 'AI: ответ готов (free/glm-5.3-flash, дополнительный провайдер 2).' },
    { ts: '2026-12-21 15:29:00', text: 'что-то другое' },
  ];
  assert.deepEqual(parseLastAiReply(entries), {
    model: 'free/glm-5.3-flash',
    provider: 'дополнительный провайдер 2',
    ts: '2026-12-21 15:28:47',
  });
  assert.equal(parseLastAiReply([{ ts: '2026-12-21 15:30:00', text: 'без ответа' }]), null);
});

test('isWhisperLog и logEntriesForSource делят логи на обычные и Whisper', () => {
  const entries = [
    { ts: '2026-12-24 02:06:49', text: 'whisper: system_info: n_threads = 6 / 12' },
    { ts: '2026-12-24 02:06:50', text: "whisper: operator (): processing 'audio.wav' (17921 samples, 1.1 sec)" },
    { ts: '2026-12-24 02:06:51', text: 'Whisper прогрет, GPU готов.' },
    { ts: '2026-12-24 02:06:52', text: 'whisper-server поднялся.' },
    { ts: '2026-12-24 02:06:53', text: 'AI: ответ готов (openai/gpt-6-luna, зрение).' },
  ];
  assert.equal(isWhisperLog(entries[0]), true);
  assert.equal(isWhisperLog(entries[1]), true);
  assert.equal(isWhisperLog(entries[2]), false);
  assert.equal(isWhisperLog(entries[3]), false);
  assert.deepEqual(logEntriesForSource(entries, 'bot').map((e) => e.text), [
    'Whisper прогрет, GPU готов.',
    'whisper-server поднялся.',
    'AI: ответ готов (openai/gpt-6-luna, зрение).',
  ]);
  assert.deepEqual(logEntriesForSource(entries, 'whisper').map((e) => e.text), [
    'whisper: system_info: n_threads = 6 / 12',
    "whisper: operator (): processing 'audio.wav' (17921 samples, 1.1 sec)",
  ]);
});
