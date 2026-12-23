// Автомемы: отбор мемных фраз из войса. Модуль чистый — без fs и сети.

export const MEME_MIN_SECONDS = 1;
export const MEME_MAX_SECONDS = 6;
export const MEME_MIN_GAP_MS = 60_000;
export const MEME_MAX_PER_HOUR = 12;
export const MEME_MAX_FILES = 400;
export const MEME_RMS_MIN = 0.03;
export const MEME_PEAK_MIN = 0.7;
export const MEME_AUTO_SCORE = 3;
export const MEME_DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;

const TEXT_SIGNAL_RE = /(ахах|хаха|хех|хих|лол|ору|ржу|пиздец|бля|еба|ёба|хуй|хуя|сук|охуе|пизда|говно|жопа|долбо|мудак|идиот|дурак|нихуя|нахуй)/iu;
const REPEAT_RE = /(.)\1{2,}|[!?]{2,}/u;

/** RMS и пик PCM s16le (0..1). */
export function pcmStats(pcm) {
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
  const count = Math.floor(buf.length / BYTES_PER_SAMPLE);
  if (!count) return { rms: 0, peak: 0 };

  let sum = 0;
  let peak = 0;
  for (let i = 0; i < count; i += 1) {
    const v = buf.readInt16LE(i * BYTES_PER_SAMPLE) / 32768;
    sum += v * v;
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
  }
  return { rms: Math.sqrt(sum / count), peak };
}

/**
 * Если фраза длиннее maxSeconds — возвращает самое громкое окно.
 * Иначе — всю фразу целиком.
 */
export function pickLoudestWindow(
  pcm,
  { maxSeconds = MEME_MAX_SECONDS, sampleRate = SAMPLE_RATE, channels = CHANNELS } = {},
) {
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
  const bytesPerSecond = sampleRate * channels * BYTES_PER_SAMPLE;
  const totalSeconds = bytesPerSecond > 0 ? buf.length / bytesPerSecond : 0;

  if (totalSeconds <= maxSeconds || bytesPerSecond === 0) {
    return { pcm: buf, seconds: totalSeconds, ...pcmStats(buf) };
  }

  const frameMs = 100;
  const frameBytes = Math.max(
    BYTES_PER_SAMPLE,
    Math.floor((sampleRate * channels * BYTES_PER_SAMPLE * frameMs) / 1000),
  );
  const frames = Math.floor(buf.length / frameBytes);
  const windowFrames = Math.max(1, Math.floor((maxSeconds * 1000) / frameMs));
  if (frames <= windowFrames) {
    return { pcm: buf, seconds: totalSeconds, ...pcmStats(buf) };
  }

  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f += 1) {
    const start = f * frameBytes;
    const end = start + frameBytes;
    let sum = 0;
    let count = 0;
    for (let i = start; i < end; i += BYTES_PER_SAMPLE) {
      const v = buf.readInt16LE(i) / 32768;
      sum += v * v;
      count += 1;
    }
    energy[f] = count ? sum / count : 0;
  }

  let sum = 0;
  for (let f = 0; f < windowFrames; f += 1) sum += energy[f];
  let bestSum = sum;
  let bestStart = 0;
  for (let f = windowFrames; f < frames; f += 1) {
    sum += energy[f] - energy[f - windowFrames];
    if (sum > bestSum) {
      bestSum = sum;
      bestStart = f - windowFrames + 1;
    }
  }

  const startByte = bestStart * frameBytes;
  const endByte = Math.min(buf.length, startByte + windowFrames * frameBytes);
  const window = buf.subarray(startByte, endByte);
  return {
    pcm: window,
    seconds: window.length / bytesPerSecond,
    ...pcmStats(window),
  };
}

function normalizeText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Оценка фразы: крик, громкость, мат/смех, короткая фраза, повторы.
 * auto = score >= MEME_AUTO_SCORE.
 */
export function scoreUtterance({ text = '', rms = 0, peak = 0, seconds = 0, context = [] } = {}) {
  const reasons = [];
  let score = 0;

  if (seconds < MEME_MIN_SECONDS || seconds > MEME_MAX_SECONDS) {
    return { score: 0, auto: false, reasons };
  }

  if (peak >= MEME_PEAK_MIN) {
    score += 3;
    reasons.push('scream');
  } else if (rms >= MEME_RMS_MIN) {
    score += 2;
    reasons.push('loud');
  }

  const normalized = normalizeText(text);
  if (normalized && TEXT_SIGNAL_RE.test(normalized)) {
    score += 2;
    reasons.push('text');
  }
  if (normalized) {
    const words = normalized.split(' ').filter(Boolean);
    if (words.length >= 1 && words.length <= 8) {
      score += 1;
      reasons.push('short');
    }
    if (REPEAT_RE.test(normalized)) {
      score += 1;
      reasons.push('repeat');
    }
  }

  // Context bonus: если в недавнем контексте (N последних фраз) есть смех/мат/вопросы → +1 балл
  if (context && context.length) {
    const signalRe = /(ахах|хаха|хех|хих|лол|ору|ржу|пиздец|бля|еба|ёба|хуй|хуя|сук|охуе|пизда|говно|жопа|долбо|мудак|идиот|дурак|нихуя|нахуй)/iu;
    for (const ctxText of context) {
      const normText = normalizeText(ctxText);
      if (normText && signalRe.test(normText)) {
        score += 1;
        reasons.push('context_smile');
        break; // только один бонус на фразу
      }
    }
  }

  return { score, auto: score >= MEME_AUTO_SCORE, reasons };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function safePart(value, max) {
  return String(value ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** Безопасное имя файла мема. */
export function memeFileName({ at = Date.now(), user = 'кто-то', text = '' } = {}) {
  const d = new Date(at);
  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const time = `${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
  const nick = safePart(user, 24) || 'кто-то';
  const words = safePart(text, 60) || 'без слов';
  return `мем ${date} ${time} ${nick} — ${words}.ogg`;
}

/** Разбирает хвост команды !мем / !мемы. */
export function parseMemeCommand(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (!text) return { action: 'save' };
  if (/^(последний|последняя|last)$/.test(text)) return { action: 'playLatest' };
  if (/^\d+$/.test(text)) return { action: 'play', index: Number(text) };
  const del = text.match(/^(?:удали|удалить|delete)\s+(\d+)$/);
  if (del) return { action: 'delete', index: Number(del[1]) };
  if (/^(вкл|включить|on)$/.test(text)) return { action: 'on' };
  if (/^(выкл|выключить|off)$/.test(text)) return { action: 'off' };
  if (/^(список|list)$/.test(text)) return { action: 'list' };
  return { action: 'unknown', arg: text };
}

/** Можно ли сохранять автоклип прямо сейчас. */
export function canAutoClip({ now = Date.now(), lastAt = 0, hourCount = 0 } = {}) {
  if (lastAt && now - lastAt < MEME_MIN_GAP_MS) {
    return {
      ok: false,
      reason: 'gap',
      waitMs: MEME_MIN_GAP_MS - (now - lastAt),
    };
  }
  if (hourCount >= MEME_MAX_PER_HOUR) {
    return { ok: false, reason: 'hour', waitMs: 0 };
  }
  return { ok: true, reason: null, waitMs: 0 };
}

/** Есть ли уже такой же мем от того же человека за последние 10 минут. */
export function isDuplicateMeme(items, { userId, text, now = Date.now() } = {}) {
  const target = normalizeText(text);
  if (!target) return false;
  return (items || []).some((item) => item
    && String(item.userId) === String(userId)
    && now - Number(item.at || 0) <= MEME_DUPLICATE_WINDOW_MS
    && normalizeText(item.text) === target);
}

/** Оставляет max самых новых элементов, возвращает удалённые. */
export function pruneMemes(items, max = MEME_MAX_FILES) {
  const list = Array.isArray(items) ? items : [];
  if (list.length <= max) return { keep: list, removed: [] };

  const newest = [...list]
    .sort((a, b) => Number(b?.at || 0) - Number(a?.at || 0))
    .slice(0, max);
  const keepSet = new Set(newest);
  return {
    keep: list.filter((item) => keepSet.has(item)),
    removed: list.filter((item) => !keepSet.has(item)),
  };
}
