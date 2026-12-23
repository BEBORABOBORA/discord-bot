import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './env.js';
import { transcribeSoundFile } from './listen.js';

export const SOUND_DIR = path.join(ROOT, 'eblani');
export const TRANSCRIPTS_FILE = path.join(ROOT, 'eblani-transcripts.json');

const SOUND_EXT = new Set(['.mp3', '.m4a', '.wav', '.ogg', '.opus', '.flac', '.aac', '.webm']);
const SOUND_MAX_BYTES = 30 * 1024 * 1024;
const SAVE_DEBOUNCE_MS = 1000;

let cache = {};
let cacheMtime = 0;
let saveTimer = null;
const inflight = new Map();

function loadCache() {
  try {
    const stat = fs.statSync(TRANSCRIPTS_FILE);
    const data = JSON.parse(fs.readFileSync(TRANSCRIPTS_FILE, 'utf8'));
    cacheMtime = stat.mtimeMs;
    if (data && data.items && typeof data.items === 'object') {
      cache = data.items;
      return;
    }
  } catch {
    // файла ещё нет или он битый — начинаем с пустого кэша
  }
  cache = {};
  cacheMtime = 0;
}

/** Подхватывает кэш, если его обновил другой процесс (например, CLI). */
function reloadIfChanged() {
  try {
    const stat = fs.statSync(TRANSCRIPTS_FILE);
    if (stat.mtimeMs !== cacheMtime) loadCache();
  } catch {
    // файла нет — ничего не делаем
  }
}

function saveNow() {
  saveTimer = null;
  const tmp = `${TRANSCRIPTS_FILE}.tmp`;
  try {
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, updatedAt: Date.now(), items: cache }, null, 2),
    );
    try {
      fs.renameSync(tmp, TRANSCRIPTS_FILE);
    } catch {
      fs.rmSync(TRANSCRIPTS_FILE, { force: true });
      fs.renameSync(tmp, TRANSCRIPTS_FILE);
    }
    cacheMtime = fs.statSync(TRANSCRIPTS_FILE).mtimeMs;
  } catch {
    fs.rmSync(tmp, { force: true });
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveNow, SAVE_DEBOUNCE_MS);
}

function keyFor(sound) {
  return path.relative(SOUND_DIR, sound.path).replace(/\\/g, '/');
}

/** Возвращает { text } для актуального файла или null, если кэша нет. */
export function lookupSoundText(sound) {
  reloadIfChanged();
  const item = cache[keyFor(sound)];
  if (!item) return null;
  try {
    const stat = fs.statSync(sound.path);
    if (item.size !== stat.size || item.mtimeMs !== stat.mtimeMs) return null;
  } catch {
    return null;
  }
  return { text: String(item.text || ''), at: Number(item.at) || 0 };
}

export function transcribeSound(sound, logger = console.log) {
  const cached = lookupSoundText(sound);
  if (cached) return Promise.resolve(cached.text);

  const key = keyFor(sound);
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    const stat = fs.statSync(sound.path);
    const text = await transcribeSoundFile(sound.path, logger);
    cache[key] = { text, size: stat.size, mtimeMs: stat.mtimeMs, at: Date.now() };
    scheduleSave();
    return text;
  })().finally(() => inflight.delete(key));

  inflight.set(key, task);
  return task;
}

/** Все аудиофайлы eblani, включая подпапки «привет» и «пока». */
export function listSounds() {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!SOUND_EXT.has(ext)) continue;
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        continue;
      }
      if (size > SOUND_MAX_BYTES) continue;
      out.push({ name: path.basename(ent.name, ext), path: full });
    }
  };
  walk(SOUND_DIR);
  out.sort((a, b) => keyFor(a).localeCompare(keyFor(b), 'ru'));
  return out;
}

/** Приводит расшифровку к виду для сравнения: нижний регистр, ё→е, без пунктуации. */
export function normalizeSoundText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function transcriptTokens(text) {
  return new Set(text.split(' ').filter((word) => word.length > 2));
}

function similarTranscripts(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;

  const ta = transcriptTokens(a);
  const tb = transcriptTokens(b);
  if (!ta.size || !tb.size) return false;

  let common = 0;
  for (const word of ta) if (tb.has(word)) common += 1;
  const union = ta.size + tb.size - common;
  if (common / union >= 0.85 && Math.min(ta.size, tb.size) >= 3) return true;

  // Одна расшифровка целиком входит в другую (типичные версии одного мема).
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 20 && longer.includes(shorter);
}

/**
 * Группирует звуки с одинаковой или очень похожей расшифровкой.
 * Возвращает Map: путь звука → путь канонического звука группы.
 * Пустые расшифровки не объединяются.
 */
export function groupSimilarSounds(sounds, { lookup = lookupSoundText } = {}) {
  const items = (sounds || []).map((sound) => {
    const cached = lookup(sound);
    return {
      key: String(sound.path),
      text: normalizeSoundText(cached?.text || ''),
    };
  });

  const parent = new Map(items.map((item) => [item.key, item.key]));
  const find = (key) => {
    let current = key;
    while (parent.get(current) !== current) {
      parent.set(current, parent.get(parent.get(current)));
      current = parent.get(current);
    }
    return current;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  for (let i = 0; i < items.length; i += 1) {
    if (!items[i].text) continue;
    for (let j = i + 1; j < items.length; j += 1) {
      if (!items[j].text) continue;
      if (similarTranscripts(items[i].text, items[j].text)) {
        union(items[i].key, items[j].key);
      }
    }
  }

  const canonical = new Map();
  for (const item of items) {
    const root = find(item.key);
    const current = canonical.get(root);
    if (!current || item.key < current) canonical.set(root, item.key);
  }

  const groups = new Map();
  for (const item of items) groups.set(item.key, canonical.get(find(item.key)));
  return groups;
}

export function formatSoundList(sounds = listSounds()) {
  return (Array.isArray(sounds) ? sounds : []).map((sound) => sound?.name || '').filter(Boolean).join(', ');
}

export function soundTextStats(sounds = listSounds()) {
  let ready = 0;
  let empty = 0;
  for (const sound of sounds) {
    const cached = lookupSoundText(sound);
    if (!cached) continue;
    if (cached.text) ready += 1;
    else empty += 1;
  }
  return { total: sounds.length, ready, empty, pending: sounds.length - ready - empty };
}

/**
 * Последовательно распознаёт все звуки, которых нет в кэше.
 * shouldStop() позволяет прервать длинную работу.
 */
export async function transcribeAll(
  sounds = listSounds(),
  {
    logger = console.log,
    shouldStop = () => false,
    onProgress = null,
    pauseMs = 300,
    transcribe = transcribeSound,
    lookup = lookupSoundText,
    persist = true,
  } = {},
) {
  const unique = new Map();
  for (const sound of sounds) unique.set(keyFor(sound), sound);
  const list = [...unique.values()];

  const initial = soundTextStats(list);
  logger(
    `Звуки: старт. Всего ${initial.total}, уже распознано ${initial.ready}, пустых ${initial.empty}, осталось ${initial.pending}.`,
  );

  let ready = 0;
  let empty = 0;
  let failed = 0;
  let skipped = 0;
  let processed = 0;

  for (const sound of list) {
    if (shouldStop()) {
      logger('Звуки: остановлено пользователем.');
      break;
    }

    const cached = lookup(sound);
    if (cached) {
      skipped += 1;
      processed += 1;
      if (cached.text) ready += 1;
      else empty += 1;
      continue;
    }

    try {
      const text = await transcribe(sound, logger);
      processed += 1;
      if (text) {
        ready += 1;
        logger(`Звуки: ${processed}/${list.length} — «${sound.name}»: ${text.slice(0, 100)}`);
      } else {
        empty += 1;
        logger(`Звуки: ${processed}/${list.length} — «${sound.name}»: тишина/не речь.`);
      }
    } catch (e) {
      processed += 1;
      failed += 1;
      logger(`Звуки: ${processed}/${list.length} — «${sound.name}»: ошибка ${e.message}`);
    }

    onProgress?.({ processed, total: list.length, ready, empty, failed, sound });
    if (processed % 10 === 0) {
      logger(
        `Звуки: прогресс ${processed}/${list.length} (текст ${ready}, пусто ${empty}, ошибок ${failed}, пропущено ${skipped}).`,
      );
    }
    if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  }

  if (persist) saveNow();
  const summary = { total: list.length, ready, empty, failed, skipped };
  logger(
    `Звуки: готово. Текст ${ready}, пусто ${empty}, ошибок ${failed}, уже было ${skipped}, всего ${list.length}.`,
  );
  return summary;
}

loadCache();
