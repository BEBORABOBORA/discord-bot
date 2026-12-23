/**
 * Голосовые команды: «опездол скип» → «!скип».
 * Чистая функция, чтобы её можно было тестировать без Discord.
 */

const ADDRESS_RE =
  /^\s*(?:(?:эй|слушай)[\s,]+)?(?:(?:не[\s-]*)?оп[еи]здол[а-яё]*|бот[а-яё]*)[\s,.:;!?-]+/iu;

const ALIASES = {
  скип: 'скип',
  скипни: 'скип',
  пропусти: 'скип',
  пропустить: 'скип',
  skip: 'скип',

  звук: 'звук',
  мем: 'звук',
  мемас: 'звук',
  sound: 'звук',

  звуки: 'звуки',
  sounds: 'звуки',

  скажи: 'скажи',
  скажите: 'скажи',
  озвучь: 'скажи',
  произнеси: 'скажи',
  say: 'скажи',

  голос: 'voice',
  войс: 'voice',
  voice: 'voice',

  кто: 'кто',
  who: 'кто',

  люди: 'люди',
  участники: 'люди',
  people: 'люди',

  напомни: 'напомни',
  напомнить: 'напомни',
  remind: 'напомни',

  напоминания: 'напоминания',
  reminders: 'напоминания',

  забудь: 'забудь',
  forget: 'забудь',

  цитата: 'цитата',
  quote: 'цитата',

  цитаты: 'цитаты',
  quotes: 'цитаты',

  опрос: 'опрос',
  poll: 'опрос',

  дайджест: 'дайджест',
  digest: 'дайджест',

  нарисуй: 'нарисуй',
  draw: 'нарисуй',

  help: 'help',
  хелп: 'help',
  помощь: 'help',
  помоги: 'help',
  команды: 'help',
};

// Без обращения можно произнести только эти команды целиком.
const BARE_ALLOWED = new Set([
  'скип',
  'звуки',
  'люди',
  'voice',
  'help',
  'напоминания',
  'цитаты',
]);

function normalizeWord(word) {
  return String(word ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Возвращает текст команды с «!» или null, если это не команда.
 * Хвост команды сохраняется как есть, чтобы «скажи» не терял регистр.
 */
export function parseVoiceCommand(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  let rest = text;
  let addressed = false;
  const address = rest.match(ADDRESS_RE);
  if (address) {
    addressed = true;
    rest = rest.slice(address[0].length).trim();
  }
  if (!rest) return null;

  const match = rest.match(/^([^\s,.:;!?]+)[\s,.:;!?]*(.*)$/su);
  if (!match) return null;

  const word = normalizeWord(match[1]);
  const tail = match[2].trim();
  const command = ALIASES[word];
  if (!command) return null;

  if (!addressed) {
    if (tail) return null;
    if (!BARE_ALLOWED.has(command)) return null;
  }

  return `!${command}${tail ? ` ${tail}` : ''}`;
}
