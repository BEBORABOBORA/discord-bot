const GREET_NAME_RE = /^(привет|здаров|здоров|хай)/;
const BYE_NAME_RE = /^(пока|бай)(?=\s|$)|до встречи/;

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Приводит текст к виду для поиска триггеров: нижний регистр, ё→е, без пунктуации. */
export function normalizeVoiceFxText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Разбирает triggers.json. Возвращает триггеры и текст ошибки (или null). */
export function parseTriggersWithError(raw) {
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { triggers: {}, error: 'ожидался объект' };
    }

    const out = {};
    for (const [word, files] of Object.entries(data)) {
      if (!word.trim()) return { triggers: {}, error: `пустое слово: ${JSON.stringify(word)}` };
      if (!Array.isArray(files) || files.length === 0) {
        return { triggers: {}, error: `«${word}»: ожидался непустой массив файлов` };
      }
      if (!files.every((f) => typeof f === 'string' && f.trim())) {
        return { triggers: {}, error: `«${word}»: в списке есть не строка` };
      }
      out[word] = files;
    }
    return { triggers: out, error: null };
  } catch (e) {
    return { triggers: {}, error: e.message };
  }
}

/** Разбирает triggers.json. Битый или неверный формат → пустой объект. */
export function parseTriggers(raw) {
  return parseTriggersWithError(raw).triggers;
}

/** Ищет все кодовые слова в тексте, самые длинные первыми. */
export function findTriggerMatches(text, triggers) {
  const normalized = normalizeVoiceFxText(text);
  if (!normalized) return [];

  return Object.entries(triggers || {})
    .map(([word, files]) => [normalizeVoiceFxText(word), word, files])
    .filter(([norm, , files]) => norm && Array.isArray(files) && files.length > 0)
    .sort((a, b) => b[0].length - a[0].length)
    .filter(([norm]) => new RegExp(`(^|\\s)${escapeRegex(norm)}(?=\\s|$)`).test(normalized))
    .map(([, word, files]) => ({ word, files }));
}

/** Ищет самое длинное кодовое слово в тексте. Возвращает слово и список файлов. */
export function findTrigger(text, triggers) {
  return findTriggerMatches(text, triggers)[0] ?? null;
}

/** Выбирает звук для приветствия/прощания: сначала папка, потом совпадение по имени. */
export function pickFxSound(
  { greet = [], bye = [], all = [] } = {},
  kind,
  rng = Math.random,
  isAvailable = () => true,
) {
  const dedicated = (kind === 'greet' ? greet : bye).filter(isAvailable);
  if (dedicated.length > 0) {
    return dedicated[Math.floor(rng() * dedicated.length)];
  }

  const re = kind === 'greet' ? GREET_NAME_RE : BYE_NAME_RE;
  const matches = (all || []).filter(
    (s) => re.test(normalizeVoiceFxText(s.name)) && isAvailable(s),
  );
  if (matches.length === 0) return null;
  return matches[Math.floor(rng() * matches.length)];
}

/** Текст приветствия/прощания в войсе вместо звука. */
export function buildFxSpeech(kind, member, modes = {}) {
  const name = String(member?.displayName || member?.user?.username || '').trim();
  if (!name) return '';
  if (kind !== 'greet') return `Пока, ${name}!`;
  if (modes?.tsundere) return `Хм... ${name}, я вообще-то не ждала тебя. Но привет.`;
  if (modes?.femboy) return `Приветик, ${name}~ Рад тебя видеть, солнышко!`;
  return `Здарова, ${name}!`;
}

/** Классифицирует переход человека относительно канала, где сидит бот. */
export function classifyVoiceMove({
  oldChannelId = null,
  newChannelId = null,
  botChannelId = null,
  isBot = false,
} = {}) {
  if (isBot || !botChannelId) return null;
  if (newChannelId === botChannelId && oldChannelId !== botChannelId) return 'greet';
  if (oldChannelId === botChannelId && newChannelId !== botChannelId) return 'bye';
  return null;
}

/** Можно ли отключаться: соединение и канал всё ещё те же, людей нет. */
export function shouldLeaveEmpty({
  connection = null,
  currentConnection = null,
  channelId = null,
  currentChannelId = null,
  humans = 0,
} = {}) {
  return Boolean(connection)
    && connection === currentConnection
    && channelId === currentChannelId
    && humans === 0;
}
