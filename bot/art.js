export const DRAW_MAX_PROMPT = 500;
export const DRAW_COOLDOWN_MS = 45_000;
export const DRAW_TIMEOUT_MS = 60_000;
export const DRAW_MAX_BYTES = 10 * 1024 * 1024;
export const DRAW_DEFAULT_RETRY_SEC = 45;

/** Проверяет промпт для !нарисуй. */
export function parseDraw(input) {
  const prompt = String(input || '').trim();
  if (!prompt) {
    return { ok: false, error: 'Напиши, что нарисовать. Пример: !нарисуй кот в космосе' };
  }
  if (prompt.length > DRAW_MAX_PROMPT) {
    return { ok: false, error: `Слишком длинный промпт — максимум ${DRAW_MAX_PROMPT} символов.` };
  }
  return { ok: true, prompt };
}

/** Ссылка на генерацию Pollinations. */
export function buildImageUrl(prompt, {
  seed = 42,
  width = 768,
  height = 768,
  safe = true,
} = {}) {
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}`
    + `?width=${width}&height=${height}&seed=${seed}&safe=${safe}`;
}

/** Сколько миллисекунд ещё нельзя генерировать. */
export function remainingCooldown(lastAt, now, cooldown = DRAW_COOLDOWN_MS) {
  if (!lastAt) return 0;
  return Math.max(0, lastAt + cooldown - now);
}

/** Разбирает ответ Pollinations до чтения тела. */
export function checkImageResponse(res) {
  const retryRaw = Number(res?.headers?.get?.('retry-after'));
  const retryAfterSec = Number.isFinite(retryRaw) && retryRaw > 0
    ? retryRaw
    : DRAW_DEFAULT_RETRY_SEC;

  if (res?.status === 402 || res?.status === 429) {
    return {
      ok: false,
      retryAfterSec,
      error: 'Слишком много запросов картинок.',
    };
  }
  if (!res?.ok) {
    return { ok: false, error: `Сервис картинок ответил ${res?.status ?? 'ошибкой'}.` };
  }

  const type = String(res.headers?.get?.('content-type') || '');
  if (!type.toLowerCase().startsWith('image/')) {
    return { ok: false, error: 'Сервис вернул не картинку.' };
  }
  return { ok: true };
}
