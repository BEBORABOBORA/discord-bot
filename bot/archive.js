import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './env.js';
import { PAGE, discordApi, readLastRecord, readFirstChannelId, toRecord } from './export.js';

/** Живой архив бота: exports/live-<channelId>.jsonl, хронологический. */
export function archivePath(channelId) {
  return path.join(ROOT, 'exports', `live-${channelId}.jsonl`);
}

/** Запись архива: тот же формат, что у export.js, плюс текст голосового. */
export function toArchiveRecord(message, channelId, { transcript = null } = {}) {
  return { ...toRecord(message, channelId), event: 'message', transcript: transcript ?? null };
}

/** Правка: отдельное событие, исходная строка остаётся на месте. */
export function toEditRecord(message, channelId) {
  const base = toArchiveRecord(message, channelId);
  return {
    ...base,
    event: 'edit',
    ts: base.editedTs ?? new Date().toISOString(),
  };
}

/** Удаление: храним только id и время, текста уже нет. */
export function toDeleteRecord(messageOrId, channelId, ts = new Date().toISOString()) {
  const id = typeof messageOrId === 'string' ? messageOrId : messageOrId?.id;
  return { event: 'delete', id, channelId, ts };
}

/** Сравнение снежинок по значению, а не по строке (у ID разная длина). */
export function idIsNewer(a, b) {
  try {
    return BigInt(a) > BigInt(b);
  } catch {
    return String(a) > String(b);
  }
}

/**
 * Забирает сообщения новее lastId, возвращает в хронологическом порядке.
 * fetchPage(before) отдаёт до 100 сообщений от новых к старым.
 */
export async function collectGap({ lastId, fetchPage, pageSize = PAGE }) {
  const collected = [];
  let before = null;

  for (;;) {
    const batch = await fetchPage(before);
    if (!Array.isArray(batch) || batch.length === 0) break;

    let reachedOld = false;
    for (const message of batch) {
      if (!idIsNewer(message.id, lastId)) {
        reachedOld = true;
        break;
      }
      collected.push(message);
    }

    if (reachedOld || batch.length < pageSize) break;
    before = batch[batch.length - 1].id;
  }

  return collected.reverse();
}

/** REST-пагинация для догона пропущенного. */
export function pageFetcher({ channelId, token }) {
  return async (before) => {
    const query = new URLSearchParams({ limit: String(PAGE) });
    if (before) query.set('before', before);
    return discordApi(`/channels/${channelId}/messages?${query}`, token);
  };
}

/**
 * Живой архив канала. Пишет по строке на сообщение, последовательно,
 * поэтому параллельные вызовы save не перемешивают файл.
 */
export function createArchive({ channelId, file = archivePath(channelId), logger = () => {} }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });

  let queue = Promise.resolve();
  const seen = new Set();
  const seenOrder = [];
  const SEEN_LIMIT = 5000;
  const seenEvents = new Set();
  const seenEventOrder = [];

  function markSeen(id) {
    if (seen.has(id)) return false;
    seen.add(id);
    seenOrder.push(id);
    if (seenOrder.length > SEEN_LIMIT) seen.delete(seenOrder.shift());
    return true;
  }

  /** Дедупликация событий: повторная правка/удаление после реконнекта. */
  function markEvent(key) {
    if (!key) return true;
    if (seenEvents.has(key)) return false;
    seenEvents.add(key);
    seenEventOrder.push(key);
    if (seenEventOrder.length > SEEN_LIMIT) seenEvents.delete(seenEventOrder.shift());
    return true;
  }

  function append(record) {
    const line = `${JSON.stringify(record)}\n`;
    queue = queue
      .then(() => fsp.appendFile(file, line))
      .catch((e) => logger('Архив:', e.message));
    return queue;
  }

  async function ownerCheck() {
    if (!fs.existsSync(file)) return;
    const owner = await readFirstChannelId(file);
    if (owner && owner !== channelId) {
      throw new Error(`файл ${file} принадлежит каналу ${owner}, а не ${channelId}`);
    }
  }

  /** Сохраняет сообщение. Повторный id в пределах 5000 последних игнорируется. */
  async function save(message, { transcript = null } = {}) {
    const channel = message.channel?.id ?? message.channelId;
    if (channel && channel !== channelId) return false;
    if (!markSeen(message.id)) return false;
    await append(toArchiveRecord(message, channelId, { transcript }));
    return true;
  }

  /** Дописывает событие правки. Старую версию не трогает. */
  async function saveEdit(message) {
    const channel = message.channel?.id ?? message.channelId;
    if (channel && channel !== channelId) return false;
    const record = toEditRecord(message, channelId);
    const key = `edit:${record.id}:${record.editedTs ?? record.content}`;
    if (!markEvent(key)) return false;
    await append(record);
    return true;
  }

  /** Дописывает событие удаления (есть только id). */
  async function saveDelete(messageOrId) {
    const id = typeof messageOrId === 'string' ? messageOrId : messageOrId?.id;
    if (!id) return false;
    const channel = typeof messageOrId === 'string'
      ? null
      : (messageOrId?.channel?.id ?? messageOrId?.channelId);
    if (channel && channel !== channelId) return false;
    if (!markEvent(`delete:${id}`)) return false;
    await append(toDeleteRecord(id, channelId));
    return true;
  }

  /** Догоняет сообщения, пришедшие пока бот был выключен. */
  async function catchUp({ token, fetchPage } = {}) {
    await ownerCheck();
    const fetcher = fetchPage || pageFetcher({ channelId, token });

    // Файла ещё нет (или он пуст): берём последние 100 сообщений как стартовый
    // срез, чтобы не потерять то, что написали во время первого запуска.
    const last = fs.existsSync(file) ? await readLastRecord(file) : null;
    if (!last?.id) {
      const newest = await fetcher(null);
      const rows = Array.isArray(newest) ? [...newest].reverse() : [];
      for (const message of rows) {
        markSeen(message.id);
        await append(toArchiveRecord(message, channelId));
      }
      return { added: rows.length, seeded: true };
    }

    const messages = await collectGap({
      lastId: last.id,
      fetchPage: fetcher,
    });

    for (const message of messages) {
      markSeen(message.id);
      await append(toArchiveRecord(message, channelId));
    }

    return { added: messages.length };
  }

  return { file, save, saveEdit, saveDelete, catchUp };
}
