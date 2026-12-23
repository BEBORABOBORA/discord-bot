export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 5;
export const POLL_QUESTION_MAX = 250;
export const POLL_OPTION_MAX = 80;
export const POLL_LIMIT = 200;
const POLL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Разбирает "Вопрос | вариант | вариант". */
export function parsePoll(input) {
  const raw = String(input || '').split('|').map((part) => part.trim());
  if (raw.some((part) => !part)) {
    return { ok: false, error: 'Пустой вопрос или вариант.' };
  }
  if (raw.length < 3) {
    return { ok: false, error: 'Нужен вопрос и минимум два варианта.' };
  }

  const [question, ...options] = raw;
  if (question.length > POLL_QUESTION_MAX) {
    return { ok: false, error: `Вопрос длиннее ${POLL_QUESTION_MAX} символов.` };
  }
  if (options.length < POLL_MIN_OPTIONS || options.length > POLL_MAX_OPTIONS) {
    return { ok: false, error: `Нужно от ${POLL_MIN_OPTIONS} до ${POLL_MAX_OPTIONS} вариантов.` };
  }
  if (options.some((option) => option.length > POLL_OPTION_MAX)) {
    return { ok: false, error: `Вариант длиннее ${POLL_OPTION_MAX} символов.` };
  }

  const seen = new Set();
  for (const option of options) {
    const key = option.toLowerCase();
    if (seen.has(key)) return { ok: false, error: 'Варианты не должны повторяться.' };
    seen.add(key);
  }

  return { ok: true, question, options };
}

export function createPoll({
  id,
  messageId = null,
  channelId,
  question,
  options,
  authorId,
  createdAt = Date.now(),
}) {
  return {
    id,
    messageId,
    channelId,
    question,
    options,
    votes: {},
    authorId,
    createdAt,
    closed: false,
    closedAt: null,
  };
}

/** Голос, смена голоса или снятие. Исходный poll не мутируется. */
export function castVote(poll, userId, index) {
  if (!poll || poll.closed) {
    return { poll, action: null, error: 'Опрос уже закрыт.' };
  }
  if (!Number.isInteger(index) || index < 0 || index >= poll.options.length) {
    return { poll, action: null, error: 'Нет такого варианта.' };
  }

  const votes = { ...poll.votes };
  let action;
  if (votes[userId] === index) {
    delete votes[userId];
    action = 'removed';
  } else {
    action = votes[userId] === undefined ? 'voted' : 'changed';
    votes[userId] = index;
  }
  return { poll: { ...poll, votes }, action, error: null };
}

export function tally(poll) {
  const counts = poll.options.map(() => 0);
  for (const index of Object.values(poll.votes || {})) {
    if (counts[index] !== undefined) counts[index] += 1;
  }
  return { counts, total: counts.reduce((sum, count) => sum + count, 0) };
}

export function formatResults(poll) {
  const { counts, total } = tally(poll);
  const lines = poll.options.map((option, index) => `• ${option} — ${counts[index]}`);
  return `${lines.join('\n')}\nВсего голосов: ${total}`;
}

export function closePoll(poll, { userId, canManage = false, now = Date.now() } = {}) {
  if (poll.closed) return { poll, error: 'Опрос уже закрыт.' };
  if (poll.authorId !== userId && !canManage) {
    return { poll, error: 'Закрыть может только автор или админ.' };
  }
  return { poll: { ...poll, closed: true, closedAt: now }, error: null };
}

/** Вычищает старые закрытые опросы и держит лимит. */
export function prunePolls(polls, now = Date.now()) {
  const alive = polls.filter((poll) =>
    !poll.closed || now - (poll.closedAt ?? poll.createdAt) <= POLL_MAX_AGE_MS);
  return [...alive]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, POLL_LIMIT);
}
