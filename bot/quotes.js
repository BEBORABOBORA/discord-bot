export const QUOTE_LIMIT = 1000;
export const QUOTE_TEXT_MAX = 500;

function formatDate(timestamp) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

/** Добавляет цитату, отклоняя дубли и вытесняя самые старые при переполнении. */
export function addQuote(list, quote) {
  if (list.some((item) => item.messageId === quote.messageId)) {
    return { list, error: 'Эта цитата уже сохранена.' };
  }

  const next = [...list, quote];
  if (next.length > QUOTE_LIMIT) {
    next.sort((a, b) => a.createdAt - b.createdAt);
    next.splice(0, next.length - QUOTE_LIMIT);
  }
  return { list: next, error: null };
}

/** Выбирает случайную цитату, при необходимости — конкретного автора. */
export function pickQuote(list, { authorId = null, authorName = null, random = Math.random } = {}) {
  let pool = list;
  if (authorId) {
    pool = pool.filter((quote) => quote.authorId === authorId);
  } else if (authorName) {
    const needle = authorName.toLowerCase();
    pool = pool.filter((quote) =>
      quote.authorName.toLowerCase() === needle
      || quote.authorUsername?.toLowerCase() === needle);
  }

  if (!pool.length) return null;
  const index = Math.floor(random() * pool.length);
  return pool[Math.min(index, pool.length - 1)] ?? pool[0];
}

/** Новые цитаты первыми. */
export function listQuotes(list, limit = 10) {
  return [...list]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}

/** Удаляет цитату по номеру из listQuotes; разрешает автору сохранения или админу. */
export function removeQuoteByNumber(list, number, { userId, canManage = false } = {}) {
  const sorted = listQuotes(list, list.length);
  const quote = sorted[number - 1];
  if (!quote) {
    return { list, quote: null, error: 'Нет цитаты с таким номером.' };
  }
  if (quote.addedBy !== userId && !canManage) {
    return { list, quote, error: 'Удалить может тот, кто сохранил, или админ.' };
  }
  return {
    list: list.filter((item) => item.id !== quote.id),
    quote,
    error: null,
  };
}

/** Формат для чата: 💬 «текст» — **автор**, дата (ссылка). */
export function formatQuote(quote) {
  const date = formatDate(quote.messageCreatedAt || quote.createdAt);
  const link = quote.jumpUrl ? ` ([ссылка](${quote.jumpUrl}))` : '';
  return `💬 «${quote.text}» — **${quote.authorName}**, ${date}${link}`;
}
