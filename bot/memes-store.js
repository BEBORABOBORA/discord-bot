// Хранилище автомемов: запись ogg/opus, индекс memes.json, удаление и prune.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { pruneMemes, MEME_MAX_FILES } from './memes.js';

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;

/** Сырой PCM s16le 48кГц stereo → ogg/opus. */
export function pcmToOgg(pcm, { ffmpeg = ffmpegPath } = {}) {
  return new Promise((resolve, reject) => {
    if (!ffmpeg) {
      reject(new Error('ffmpeg-static не установлен'));
      return;
    }
    const proc = spawn(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 's16le',
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-i', 'pipe:0',
      '-c:a', 'libopus', '-b:a', '96k',
      '-f', 'ogg', 'pipe:1',
    ]);

    const chunks = [];
    let err = '';
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => { err = `${err}${c}`.slice(-2000); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg exited ${code}: ${err.slice(-500)}`));
        return;
      }
      const buf = Buffer.concat(chunks);
      if (!buf.length) reject(new Error('ffmpeg вернул пустой файл'));
      else resolve(buf);
    });
    proc.stdin.end(pcm);
  });
}

function writeIndex(file, items) {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), items }, null, 2));
    try {
      fs.renameSync(tmp, file);
    } catch {
      fs.rmSync(file, { force: true });
      fs.renameSync(tmp, file);
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** Создаёт хранилище в папке dir с индексом indexFile. */
export function createMemeStore({
  dir,
  indexFile,
  logger = () => {},
  ffmpeg = ffmpegPath,
} = {}) {
  let items = [];

  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      const list = Array.isArray(data) ? data : data?.items;
      items = Array.isArray(list)
        ? list.filter((item) => item && typeof item.file === 'string' && item.file)
        : [];
    } catch (e) {
      if (e?.code !== 'ENOENT') logger('memes.json:', e.message);
      items = [];
    }
    return items;
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(indexFile), { recursive: true });
      writeIndex(indexFile, items);
    } catch (e) {
      logger('Не сохранил memes.json:', e.message);
    }
  }

  function freeName(name) {
    if (!fs.existsSync(path.join(dir, name))) return name;
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${base} (${i})${ext}`;
      if (!fs.existsSync(path.join(dir, candidate))) return candidate;
    }
    return `${base} (${Date.now()})${ext}`;
  }

  async function add({ pcm, name, meta = {} }) {
    fs.mkdirSync(dir, { recursive: true });
    const finalName = freeName(name);
    const finalPath = path.join(dir, finalName);
    const tmpPath = path.join(dir, `.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}.ogg`);

    const buf = await pcmToOgg(pcm, { ffmpeg });
    try {
      fs.writeFileSync(tmpPath, buf);
      try {
        fs.renameSync(tmpPath, finalPath);
      } catch {
        fs.rmSync(finalPath, { force: true });
        fs.renameSync(tmpPath, finalPath);
      }
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }

    const record = {
      ...meta,
      file: finalName,
      at: Number.isFinite(Number(meta.at)) ? Number(meta.at) : Date.now(),
      size: buf.length,
    };
    items.push(record);
    save();
    return record;
  }

  function remove(file) {
    const before = items.length;
    items = items.filter((item) => item.file !== file);
    if (items.length === before) return false;
    try {
      fs.rmSync(path.join(dir, file), { force: true });
    } catch (e) {
      logger(`Не удалил мем «${file}»:`, e.message);
    }
    save();
    return true;
  }

  function prune(max = MEME_MAX_FILES) {
    const { keep, removed } = pruneMemes(items, max);
    if (!removed.length) return [];
    items = keep;
    for (const item of removed) {
      try {
        fs.rmSync(path.join(dir, item.file), { force: true });
      } catch (e) {
        logger(`Не удалил старый мем «${item.file}»:`, e.message);
      }
    }
    save();
    return removed;
  }

  function all() {
    return items;
  }

  load();
  return { load, save, add, remove, prune, all };
}
