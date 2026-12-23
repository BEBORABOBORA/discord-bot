// Пересобирает резюме участников по полной истории чата.
//
// Читает exports/chat-*.jsonl (полная выгрузка, новые→старые) и
// exports/live-*.jsonl (живой архив с правками/удалениями), считает
// статистику локально, выбирает представительные сообщения по всей истории
// и просит AI написать summary/topics/style. Результат — participants.json.
//
// Запуск: npm run profiles
// Флаги: --dry-run, --refresh, --only id1,id2, --limit N, --min-new N,
//        --delay MS, --help

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOT, readEnv } from './env.js';
import { createChatBrain } from './ai.js';
import { parseParticipants, normalizeName } from './participants.js';

const args = process.argv.slice(2);

export const STOP_WORDS = new Set(`
а ага аж али без более больше будем будет будут будешь будто бы был была были было
быть в вам вами вас ваш ваша ваше ваши вдруг ведь во вот впрочем все всё всего всей
всем всеми всех вся всю вы где да даже для до его ее её ей ему если есть ещё ж же
за зачем здесь и из или им ими их к как какая какие каким каких какого какой какое
когда конечно кто куда ли либо мне много может можно мой моя моё мои мы на над надо
наконец нас наш наша наше наши не него нее неё ней нельзя нет ни них но ну о об один
одна однако он она они оно от очень по под после потом потому почто почти при про
просто раз с сам сама сами само свое своё свои свой себе себя сейчас со совсем так
также такой там тебя тем теми то тобой тобою тогда того тоже той только том тот
тут ты у уж уже хотя чего чей чем через что чтоб чтобы чуть эта эти это этого этой
этом этот эту я блять хуй хуйня нахуй пиздец сука ебать ебал блядь дерьмо говно
типа короче ваще вообще щас че чё чо тож тоже капец пздц хз имхо лол кек
`.trim().split(/\s+/));

const CYRILLIC_OR_LATIN = /^[a-zа-яё][a-zа-яё0-9_-]{3,}$/iu;

export function parseArgs(argv = args) {
  const opts = {
    dryRun: false,
    refresh: false,
    only: [],
    limit: 0,
    minNew: 50,
    delayMs: 45_000,
    exportFile: '',
    liveFile: '',
    out: path.join(ROOT, 'participants.json'),
    cache: path.join(ROOT, 'exports', 'profiles-cache.json'),
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--refresh') opts.refresh = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--only') opts.only = String(next() || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--limit') opts.limit = Number(next()) || 0;
    else if (arg === '--min-new') opts.minNew = Number(next()) || 0;
    else if (arg === '--delay') opts.delayMs = Number(next()) || 0;
    else if (arg === '--export') opts.exportFile = String(next() || '');
    else if (arg === '--live') opts.liveFile = String(next() || '');
    else if (arg === '--out') opts.out = String(next() || '');
    else if (arg === '--cache') opts.cache = String(next() || '');
    else throw new Error(`Неизвестный аргумент: ${arg}`);
  }

  return opts;
}

export function defaultExportFile(channelId = '') {
  const dir = path.join(ROOT, 'exports');
  if (channelId) {
    const exact = path.join(dir, `chat-${channelId}.jsonl`);
    if (fs.existsSync(exact)) return exact;
  }
  try {
    const found = fs.readdirSync(dir)
      .filter((name) => /^chat-\d+\.jsonl$/.test(name))
      .sort()
      .at(-1);
    if (found) return path.join(dir, found);
  } catch {
    // нет папки exports — вернём дефолт для понятной ошибки ниже
  }
  return path.join(dir, 'chat-<channelId>.jsonl');
}

export function defaultLiveFile(exportFile = '') {
  const match = path.basename(exportFile).match(/^chat-(\d+)\.jsonl$/);
  return match ? path.join(path.dirname(exportFile), `live-${match[1]}.jsonl`) : '';
}

export function readJsonl(file) {
  if (!file || !fs.existsSync(file)) return [];
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    try {
      rows.push(JSON.parse(text));
    } catch {
      // обрыв последней строки при выгрузке — не повод падать
    }
  }
  return rows;
}

function eventTime(row) {
  const value = row?.ts || row?.editedTs || '';
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/**
 * Склеивает выгрузку и живой архив: одна запись на id, правки применяются,
 * удалённые исключаются. Возвращает сообщения людей в хронологическом порядке.
 */
export function mergeHistory(exportRows = [], liveRows = [], { channelId = '', includeDeleted = false } = {}) {
  const all = [];
  for (const row of exportRows) {
    if (!row || typeof row !== 'object') continue;
    if (channelId && row.channelId && row.channelId !== channelId) continue;
    all.push(row);
  }
  for (const row of liveRows) {
    if (!row || typeof row !== 'object') continue;
    if (channelId && row.channelId && row.channelId !== channelId) continue;
    all.push(row);
  }

  all.sort((a, b) => eventTime(a) - eventTime(b));

  const byId = new Map();
  for (const row of all) {
    if (!row.id) continue;
    const current = byId.get(row.id);

    if (row.event === 'delete') {
      if (current) {
        current.deleted = true;
        current.deletedTs = row.ts || current.deletedTs;
      } else {
        byId.set(row.id, { id: row.id, deleted: true, deletedTs: row.ts || null });
      }
      continue;
    }

    if (row.event === 'edit') {
      if (current) {
        const nextContent = row.content ?? current.content;
        // Правки храним цепочкой: панель показывает, каким сообщение было
        // до изменения, а не только его последнюю версию.
        if (nextContent !== current.content && String(current.content || '').trim()) {
          const history = Array.isArray(current.history) ? current.history : [];
          history.push({
            content: current.content,
            ts: row.editedTs || row.ts || null,
          });
          current.history = history;
        }
        current.content = nextContent;
        current.editedTs = row.editedTs ?? row.ts ?? current.editedTs;
      } else {
        byId.set(row.id, { ...row, deleted: false });
      }
      continue;
    }

    if (!current) {
      byId.set(row.id, { ...row, deleted: false });
    } else {
      if (!current.content && row.content) current.content = row.content;
      if (!current.transcript && row.transcript) current.transcript = row.transcript;
      if (!current.author && row.author) current.author = row.author;
    }
  }

  return [...byId.values()]
    .filter((row) => {
      if (row.deleted) return includeDeleted && (row.author ? !row.author.bot : true);
      return row.author && !row.author.bot;
    })
    .sort((a, b) => eventTime(a) - eventTime(b));
}

function cleanText(text) {
  return String(text || '')
    .replace(/<@!?\d+>/g, ' ')
    .replace(/<@&\d+>/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[`*_~|>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isUsefulMessage(row) {
  const text = cleanText(row?.content);
  if (!text) return false;
  if (text.startsWith('!')) return false;
  if (/^(?:\.|,|\?|!+|\+|-|_)+$/.test(text)) return false;
  return true;
}

export function topWords(texts, limit = 12) {
  const counts = new Map();
  for (const text of texts) {
    const cleaned = String(text).replace(/https?:\/\/\S+/gi, ' ').toLowerCase();
    for (const raw of cleaned.split(/[^a-zа-яё0-9_-]+/iu)) {
      const word = raw.replace(/^[-_]+|[-_]+$/g, '');
      if (!CYRILLIC_OR_LATIN.test(word)) continue;
      if (STOP_WORDS.has(word)) continue;
      if (/^\d+$/.test(word)) continue;
      counts.set(word, (counts.get(word) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'))
    .slice(0, limit)
    .map(([word, count]) => ({ word, count }));
}

/**
 * Статистика по людям. Ключ — id автора (Discord user id), но для
 * participants.json дополнительно храним username/displayName.
 */
export function analyzePeople(rows) {
  const people = new Map();

  for (const row of rows) {
    const author = row.author || {};
    if (author.bot) continue;
    const id = String(author.id || author.name || '').trim();
    if (!id) continue;

    let entry = people.get(id);
    if (!entry) {
      entry = {
        id,
        username: String(author.name || '').trim(),
        nicks: new Set(),
        messages: 0,
        textMessages: 0,
        voice: 0,
        attachments: 0,
        firstTs: row.ts || '',
        lastTs: row.ts || '',
        months: new Map(),
        texts: [],
      };
      people.set(id, entry);
    }

    if (author.name) entry.username = String(author.name).trim();
    if (author.nick) entry.nicks.add(String(author.nick).trim());

    const ts = String(row.ts || '');
    if (ts) {
      if (!entry.firstTs || ts < entry.firstTs) entry.firstTs = ts;
      if (!entry.lastTs || ts > entry.lastTs) entry.lastTs = ts;
      const month = ts.slice(0, 7);
      if (month) entry.months.set(month, (entry.months.get(month) || 0) + 1);
    }

    entry.messages += 1;
    const attachments = Array.isArray(row.attachments) ? row.attachments : [];
    entry.attachments += attachments.length;
    if (attachments.some((a) => String(a?.contentType || '').startsWith('audio')
      || /\.(ogg|opus|mp3|m4a|wav)$/i.test(String(a?.name || '')))) {
      entry.voice += 1;
    }

    if (isUsefulMessage(row)) {
      entry.textMessages += 1;
      entry.texts.push({ id: row.id, ts, content: cleanText(row.content) });
    }
  }

  return [...people.values()];
}

function sampleScore(message) {
  const length = message.content.length;
  // Средние по длине сообщения информативнее, чем «а», «+» и гигантские копипасты.
  return length >= 25 && length <= 400 ? length : -Math.abs(length - 120);
}

/** Представительная выборка по всей истории: по 2 сообщения с каждого месяца. */
export function pickSamples(texts, { perMonth = 2, limit = 100 } = {}) {
  const byMonth = new Map();
  for (const message of texts) {
    const month = String(message.ts || '').slice(0, 7) || 'unknown';
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(message);
  }

  const picked = [];
  const used = new Set();
  const months = [...byMonth.keys()].sort();

  for (const month of months) {
    const list = [...byMonth.get(month)].sort((a, b) => (
      sampleScore(b) - sampleScore(a) || String(b.ts).localeCompare(String(a.ts))
    ));
    for (const message of list.slice(0, perMonth)) {
      if (used.has(message.id)) continue;
      used.add(message.id);
      picked.push(message);
    }
  }

  if (picked.length > limit) {
    // Равномерно прореживаем, сохраняя весь временной диапазон.
    const step = picked.length / limit;
    const thin = [];
    for (let i = 0; i < limit; i += 1) {
      thin.push(picked[Math.min(picked.length - 1, Math.floor(i * step))]);
    }
    return thin;
  }

  return picked;
}

export function formatMonths(months, limit = 36) {
  return [...months.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-limit)
    .map(([month, count]) => `${month}:${count}`)
    .join(', ');
}

export function buildProfilePrompt(person, samples) {
  const nicks = [...person.nicks].filter(Boolean);
  const words = topWords(person.texts.map((m) => m.content), 12)
    .map((w) => `${w.word}(${w.count})`)
    .join(', ');

  const statLines = [
    `Участник: ${person.username || person.id}`,
    nicks.length ? `Ники в чате: ${nicks.join(', ')}` : '',
    `Сообщений: ${person.messages} (с текстом: ${person.textMessages}), `
      + `голосовых: ${person.voice}, вложений: ${person.attachments}`,
    `Период: ${person.firstTs.slice(0, 10)} — ${person.lastTs.slice(0, 10)}`,
    `По месяцам: ${formatMonths(person.months)}`,
    words ? `Частые слова: ${words}` : '',
  ].filter(Boolean);

  const sampleLines = samples.map((message) => {
    const date = String(message.ts || '').slice(0, 10);
    const text = message.content.length > 240
      ? `${message.content.slice(0, 240)}…`
      : message.content;
    return `[${date}] ${text}`;
  });

  return [
    'Составь профиль участника Discord-чата по статистике и примерам сообщений.',
    '',
    ...statLines,
    '',
    'Примеры сообщений по всей истории:',
    ...sampleLines,
    '',
    'Верни строго JSON без пояснений:',
    '{"summary":"1–2 предложения: кто он в чате, о чём чаще всего говорит, чем известен",'
      + '"topics":["3–7 коротких тем"],'
      + '"style":"манера письма и поведения в чате"}',
    'Пиши по-русски, фактически, без оценок личности и без выдуманных фактов.',
    'Если данных мало (меньше 10 сообщений), прямо скажи это в summary.',
  ].join('\n');
}

export function parseProfileJson(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  let data;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  const summary = typeof data?.summary === 'string' ? data.summary.trim() : '';
  if (!summary) return null;

  const topics = Array.isArray(data.topics)
    ? data.topics.map((topic) => String(topic || '').trim()).filter(Boolean).slice(0, 8)
    : [];
  const style = typeof data?.style === 'string' ? data.style.trim() : '';

  return { summary, topics, style };
}

function hashSamples(samples) {
  return crypto.createHash('sha1')
    .update(samples.map((m) => `${m.id}:${m.content}`).join('\n'))
    .digest('hex')
    .slice(0, 16);
}

function loadCache(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' && data.people ? data : { people: {} };
  } catch {
    return { people: {} };
  }
}

function saveCache(file, cache) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  cache.updatedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(cache, null, 2));
}

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

function findStatsForPerson(person, peopleById, peopleByUsername) {
  const direct = peopleById.get(person.name) || peopleByUsername.get(normalizeName(person.name));
  if (direct) return direct;

  for (const alias of person.aliases || []) {
    const found = peopleByUsername.get(normalizeName(alias));
    if (found) return found;
  }
  return null;
}

function makeBrain(env) {
  return createChatBrain({
    apiKey: env.aiApiKey,
    keyless: env.aiKeyless,
    baseUrl: env.aiBaseUrl,
    model: env.aiModel,
    fallbackModel: env.aiFallbackModel,
    backup: env.aiBackupEnabled ? {
      apiKey: env.aiBackupApiKey,
      keyless: env.aiBackupKeyless,
      baseUrl: env.aiBackupBaseUrl,
      model: env.aiBackupModel,
    } : null,
    cooldownMin: env.aiCooldownMin,
    enabled: env.aiEnabled,
    logger: console.log,
  });
}

async function askProfile(brain, prompt, { attempts = 4, delayMs = 45_000, retryPrompt = '' } = {}) {
  const plans = [{ prompt, attempts }];
  if (retryPrompt) plans.push({ prompt: retryPrompt, attempts: 2 });

  for (const plan of plans) {
    for (let attempt = 1; attempt <= plan.attempts; attempt += 1) {
      const result = await brain.complete([
        {
          role: 'system',
          content: 'Ты аккуратный редактор профилей. Отвечаешь только валидным JSON на русском. '
            + 'Не выдумываешь факты, которых нет в данных.',
        },
        { role: 'user', content: plan.prompt },
      ], { maxTokens: 700, temperature: 0.4, timeoutMs: 90_000 });

      if (result?.ok) {
        const profile = parseProfileJson(result.text);
        if (profile) return profile;
        const answer = String(result.text);
        console.log(`  AI вернул не JSON (попытка ${attempt}/${plan.attempts}): ${answer.slice(0, 400).replace(/\s+/g, ' ')}`);
        if (/(cannot assist|can't assist|unable to assist|not able to help|i'm sorry)/i.test(answer)) {
          break;
        }
      } else {
        console.log(`  AI не ответил (попытка ${attempt}/${plan.attempts}).`);
      }

      if (attempt < plan.attempts) await sleep(delayMs);
    }
    if (plan !== plans[plans.length - 1]) {
      console.log('  пробую ещё раз на коротких сообщениях без длинных копипаст.');
      if (delayMs > 0) await sleep(delayMs);
    }
  }
  return null;
}

function prettyProfile(profile) {
  const topics = profile.topics?.length ? ` | темы: ${profile.topics.join(', ')}` : '';
  const style = profile.style ? ` | стиль: ${profile.style}` : '';
  return `${profile.summary}${topics}${style}`;
}

async function main() {
  const opts = parseArgs();
  if (opts.help) {
    console.log('Использование: node profiles.js [--dry-run] [--refresh] [--only id1,id2]');
    console.log('  --limit N      обновить только N самых активных');
    console.log('  --min-new N    порог сообщений для новых профилей (по умолчанию 50)');
    console.log('  --delay MS     пауза между запросами AI (по умолчанию 45000)');
    console.log('  --export FILE  файл выгрузки, --live FILE живой архив');
    console.log('  --out FILE     куда писать (по умолчанию participants.json)');
    console.log('  --cache FILE   кеш готовых профилей');
    return;
  }

  const env = readEnv();
  if (!env.channelId) throw new Error('В .env нет CHANNEL_ID — не знаю, какой канал анализировать.');

  const exportFile = opts.exportFile || defaultExportFile(env.channelId);
  const liveFile = opts.liveFile || defaultLiveFile(exportFile);
  if (!fs.existsSync(exportFile)) throw new Error(`Нет файла выгрузки: ${exportFile}`);

  console.log(`Выгрузка: ${exportFile}`);
  if (liveFile && fs.existsSync(liveFile)) console.log(`Живой архив: ${liveFile}`);
  else console.log('Живой архив не найден — работаю только по выгрузке.');

  const exportRows = readJsonl(exportFile);
  const liveRows = liveFile ? readJsonl(liveFile) : [];
  const rows = mergeHistory(exportRows, liveRows, { channelId: env.channelId });
  console.log(`Сообщений после склейки: ${rows.length} (выгрузка ${exportRows.length}, живой ${liveRows.length})`);

  const people = analyzePeople(rows);
  people.sort((a, b) => b.textMessages - a.textMessages);
  console.log(`Людей в истории: ${people.length}`);

  const peopleById = new Map(people.map((person) => [person.id, person]));
  const peopleByUsername = new Map();
  for (const person of people) {
    if (person.username) peopleByUsername.set(normalizeName(person.username), person);
    for (const nick of person.nicks) {
      if (!peopleByUsername.has(normalizeName(nick))) peopleByUsername.set(normalizeName(nick), person);
    }
  }

  const parsed = parseParticipants(fs.readFileSync(opts.out, 'utf8'));
  if (parsed.error) console.log(`participants.json: ${parsed.error}`);

  const cache = loadCache(opts.cache);
  const brain = env.aiEnabled ? makeBrain(env) : null;
  if (!brain?.enabled) console.log('AI выключен — обновлю только статистику без новых резюме.');

  const only = new Set(opts.only.map((value) => normalizeName(value)).filter(Boolean));

  const targets = [];
  for (const person of parsed.people) {
    const stats = findStatsForPerson(person, peopleById, peopleByUsername);
    if (stats) targets.push({ person, stats, existing: true });
    else targets.push({ person, stats: null, existing: true });
  }

  const knownIds = new Set(parsed.people.map((person) => person.name));
  for (const stats of people) {
    if (knownIds.has(stats.id) || knownIds.has(stats.username)) continue;
    if (stats.textMessages < opts.minNew) continue;
    targets.push({
      person: {
        name: stats.username || stats.id,
        aliases: [...stats.nicks].filter((nick) => normalizeName(nick) !== normalizeName(stats.username)),
        summary: '',
        topics: [],
        style: '',
        notes: '',
      },
      stats,
      existing: false,
    });
  }

  let selected = targets;
  if (only.size) {
    selected = selected.filter(({ person, stats }) => [person.name, stats?.id, stats?.username, ...(person.aliases || [])]
      .map((value) => normalizeName(value))
      .filter(Boolean)
      .some((key) => only.has(key)));
  }
  if (opts.limit > 0) {
    selected = [...selected]
      .sort((a, b) => (b.stats?.textMessages || 0) - (a.stats?.textMessages || 0))
      .slice(0, opts.limit);
  }

  console.log(`К обновлению: ${selected.length} человек.`);

  const updated = new Map();
  let index = 0;
  for (const { person, stats, existing } of selected) {
    index += 1;
    const label = `${person.name}${stats ? ` (${stats.textMessages} сообщ.)` : ''}`;
    console.log(`\n[${index}/${selected.length}] ${label}`);

    if (!stats || !stats.textMessages) {
      console.log('  нет сообщений в истории — профиль оставляю как есть.');
      continue;
    }

    const samples = pickSamples(stats.texts);
    const hash = hashSamples(samples);
    const cached = cache.people[person.name];

    if (!opts.refresh && cached && cached.hash === hash && cached.profile?.summary) {
      console.log('  беру из кеша.');
      updated.set(person.name, cached.profile);
      continue;
    }

    if (!brain?.enabled) {
      const fallback = {
        summary: `${person.name}: ${stats.textMessages} сообщений с ${stats.firstTs.slice(0, 10)} `
          + `по ${stats.lastTs.slice(0, 10)}.`,
        topics: topWords(stats.texts.map((m) => m.content), 5).map((w) => w.word),
        style: '',
      };
      updated.set(person.name, fallback);
      cache.people[person.name] = { hash, profile: fallback };
      saveCache(opts.cache, cache);
      console.log(`  без AI: ${fallback.summary}`);
      continue;
    }

    const prompt = buildProfilePrompt(stats, samples);
    const compact = samples.filter((m) => String(m.content).length <= 240);
    const retryPrompt = compact.length >= 4 && compact.length < samples.length
      ? buildProfilePrompt(stats, compact)
      : '';
    const profile = await askProfile(brain, prompt, { attempts: 4, delayMs: opts.delayMs, retryPrompt });
    if (!profile) {
      console.log('  не удалось получить профиль — оставляю старый.');
      continue;
    }

    updated.set(person.name, profile);
    cache.people[person.name] = { hash, profile, generatedAt: new Date().toISOString() };
    saveCache(opts.cache, cache);
    console.log(`  ${prettyProfile(profile)}`);

    if (index < selected.length && opts.delayMs > 0) await sleep(opts.delayMs);
  }

  if (!updated.size) {
    console.log('\nНечего обновлять.');
    return;
  }

  const raw = JSON.parse(fs.readFileSync(opts.out, 'utf8').replace(/^\uFEFF/, ''));
  raw.updatedAt = new Date().toISOString().slice(0, 10);
  raw.source = 'полная история чата (profiles.js)';

  const known = new Set();
  for (const person of raw.people || []) {
    const profile = updated.get(person.id) || updated.get(person.name);
    if (profile) {
      person.summary = profile.summary;
      person.topics = profile.topics;
      person.style = profile.style;
      known.add(person.id);
      known.add(person.name);
    }
  }

  for (const { person, stats, existing } of selected) {
    if (existing || !updated.has(person.name)) continue;
    if (known.has(person.name)) continue;
    const profile = updated.get(person.name);
    raw.people.push({
      id: person.name,
      aliases: person.aliases,
      summary: profile.summary,
      topics: profile.topics,
      style: profile.style,
      notes: '',
    });
    known.add(person.name);
  }

  if (opts.dryRun) {
    console.log(`\n--dry-run: participants.json не изменён. Обновлено профилей: ${updated.size}.`);
    console.log(JSON.stringify(raw.people.slice(0, 3), null, 2));
    return;
  }

  const backup = `${opts.out}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(opts.out, backup);
  const tmp = `${opts.out}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2));
  fs.renameSync(tmp, opts.out);

  console.log(`\nГотово: обновлено ${updated.size} профилей. Бэкап: ${path.basename(backup)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Ошибка: ${error.message}`);
    process.exit(1);
  });
}
