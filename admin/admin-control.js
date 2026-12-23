// Управление ботом из локальной панели: проверки, состояние и служебный
// HTTP-сервер. Все функции, кроме createControlServer, чистые.

import http from 'node:http';

export const SOUND_DELAY_MIN_SEC = 5;
export const SOUND_DELAY_MAX_SEC = 3600;
export const SOUND_DELAY_DEFAULT_SEC = 60;
export const SETTING_KEYS = ['voice', 'tts', 'sounds', 'autoJoin', 'memes', 'tsundere', 'femboy', 'soundDelaySec'];
export const DEFAULT_SETTINGS = Object.freeze({
  voice: true,
  tts: true,
  sounds: true,
  autoJoin: true,
  memes: true,
  tsundere: false,
  femboy: false,
  soundDelaySec: SOUND_DELAY_DEFAULT_SEC,
});
export const MAX_SAY_LENGTH = 2000;
export const MAX_CONTROL_BODY = 8 * 1024;
export const CONTROL_HOST = '127.0.0.1';
export const CONTROL_PORT = 8788;

export function normalizeSay(input) {
  const text = String(input?.text ?? '').trim();
  const chat = input?.chat === true;
  const voice = input?.voice === true;
  if (!text) return { ok: false, error: 'Пустой текст' };
  if (text.length > MAX_SAY_LENGTH) {
    return { ok: false, error: `Текст длиннее ${MAX_SAY_LENGTH} символов` };
  }
  if (!chat && !voice) return { ok: false, error: 'Выбери чат или войс' };
  return { ok: true, text, chat, voice };
}

export function applySetting(settings, key, value) {
  if (!SETTING_KEYS.includes(key)) {
    return { ok: false, error: 'Неизвестная настройка' };
  }
  let nextValue = value;
  if (key === 'soundDelaySec') {
    if (
      typeof value !== 'number'
      || !Number.isInteger(value)
      || value < SOUND_DELAY_MIN_SEC
      || value > SOUND_DELAY_MAX_SEC
    ) {
      return {
        ok: false,
        error: `Задержка должна быть целым числом от ${SOUND_DELAY_MIN_SEC} до ${SOUND_DELAY_MAX_SEC} сек`,
      };
    }
  } else if (typeof value !== 'boolean') {
    return { ok: false, error: 'Значение должно быть true или false' };
  }
  const current = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const next = { ...current, [key]: nextValue };
  // Режимы цундере и фембой взаимоисключающие: включение одного снимает другой.
  if (nextValue && key === 'tsundere') next.femboy = false;
  if (nextValue && key === 'femboy') next.tsundere = false;
  const changed = SETTING_KEYS.some((k) => next[k] !== current[k]);
  if (!changed) {
    return { ok: true, settings: current, changed: false, effects: [] };
  }
  const effects = [];
  if (key === 'voice') effects.push(nextValue ? 'whisper-start' : 'whisper-stop');
  if (key === 'autoJoin' && nextValue) effects.push('join-occupied');
  if (key === 'soundDelaySec') effects.push('sound-delay');
  return { ok: true, settings: next, changed: true, effects };
}

export function controlStateView({ settings, pid, voice = {}, ai = null } = {}) {
  return {
    ok: true,
    pid: pid ?? null,
    settings: { ...DEFAULT_SETTINGS, ...(settings || {}) },
    voice: {
      connected: Boolean(voice.connected),
      status: String(voice.status || 'missing'),
      channelId: voice.channelId || null,
      channelName: voice.channelName || null,
      humans: Number(voice.humans) || 0,
    },
    ai: ai && typeof ai === 'object' ? {
      enabled: Boolean(ai.enabled),
      busy: Boolean(ai.busy),
      anyAvailable: Boolean(ai.anyAvailable),
      nextAvailableAt: ai.nextAvailableAt || null,
      providers: Array.isArray(ai.providers) ? ai.providers.map((p) => ({
        label: String(p.label || ''),
        model: String(p.model || ''),
        fallbackModel: p.fallbackModel ? String(p.fallbackModel) : null,
        available: Boolean(p.available),
        cooldownUntil: p.cooldownUntil || null,
        remainingMs: Number(p.remainingMs) || 0,
        remainingSec: Number(p.remainingSec) || 0,
      })) : [],
    } : null,
  };
}

export function isAllowedOrigin(origin, port = 8787) {
  if (!origin) return true;
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, limit = MAX_CONTROL_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        const error = new Error('Слишком большое тело запроса');
        error.status = 413;
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        const error = new Error('Некорректный JSON');
        error.status = 400;
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

export function createControlServer({
  getState,
  say,
  setSetting,
  reconnectVoice,
  log = console.log,
  host = CONTROL_HOST,
  port = CONTROL_PORT,
} = {}) {
  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${host}`);
    } catch {
      return sendJson(res, { ok: false, error: 'Не найдено' }, 404);
    }

    if (url.pathname === '/state') {
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' });
        return res.end();
      }
      try {
        return sendJson(res, await getState());
      } catch (error) {
        log('Управление (state):', error.message);
        return sendJson(res, { ok: false, error: 'Не удалось получить состояние' }, 500);
      }
    }

    if (url.pathname !== '/control') {
      return sendJson(res, { ok: false, error: 'Не найдено' }, 404);
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'GET, POST' });
      return res.end();
    }

    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (!type.includes('application/json')) {
      return sendJson(res, { ok: false, error: 'Нужен application/json' }, 415);
    }
    if (req.headers['x-admin-control'] !== 'panel') {
      return sendJson(res, { ok: false, error: 'Нет заголовка управления' }, 403);
    }
    if (!isAllowedOrigin(req.headers.origin)) {
      return sendJson(res, { ok: false, error: 'Запрещённый источник запроса' }, 403);
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      return sendJson(res, { ok: false, error: error.message }, error.status || 400);
    }

    try {
      if (body?.action === 'say') {
        const parsed = normalizeSay(body);
        if (!parsed.ok) return sendJson(res, parsed, 400);
        const result = await say({
          text: parsed.text,
          chat: parsed.chat,
          voice: parsed.voice,
        });
        return sendJson(res, result, result?.ok ? 200 : 409);
      }

      if (body?.action === 'set') {
        const result = await setSetting(body.key, body.value);
        if (!result?.ok) return sendJson(res, result, 400);
        const state = await getState();
        return sendJson(res, {
          ...result,
          state: { ...state, settings: result.settings },
        });
      }

      if (body?.action === 'reconnectVoice') {
        const result = await reconnectVoice();
        return sendJson(res, result, result?.ok ? 200 : 409);
      }

      return sendJson(res, { ok: false, error: 'Неизвестное действие' }, 400);
    } catch (error) {
      log('Управление (control):', error.message);
      return sendJson(res, { ok: false, error: error.message || 'Ошибка управления' }, 500);
    }
  });

  server.on('error', (error) => {
    if (error?.code === 'EADDRINUSE') {
      log(`Управление: порт ${port} занят, панель не сможет управлять ботом.`);
    } else {
      log('Управление: ошибка сервера —', error.message);
    }
  });

  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    log(`Управление: слушаю http://${host}:${actualPort}.`);
  });

  return server;
}
