import net from 'node:net';

const WEATHER_ERROR = 'Не смог узнать погоду — попробуй позже.';
const RATES_ERROR = 'Не смог получить курсы ЦБ — попробуй позже.';
const REQUEST_TIMEOUT_MS = 8000;

export function formatWeather(data, city) {
  const current = data?.current_condition?.[0];
  if (!current) return WEATHER_ERROR;
  const temp = current.temp_C ?? '—';
  const feels = current.FeelsLikeC ?? temp;
  const desc = current.lang_ru?.[0]?.value
    || current.weatherDesc?.[0]?.value
    || 'без описания';
  const windRaw = Number(current.windspeedKmph);
  const wind = Number.isFinite(windRaw) ? (windRaw / 3.6).toFixed(1).replace('.', ',') : '—';
  return `🌤 Погода — ${city}: ${temp}°C (ощущается ${feels}°C), ${desc}, ветер ${wind} м/с`;
}

export async function fetchWeather(city, { fetchImpl = fetch } = {}) {
  const name = String(city || '').trim() || 'Москва';
  try {
    const url = `https://wttr.in/${encodeURIComponent(name)}?format=j1&lang=ru`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) return { ok: false, error: WEATHER_ERROR };
    const data = await res.json();
    const current = data?.current_condition?.[0];
    if (!current) return { ok: false, error: WEATHER_ERROR };
    return { ok: true, text: formatWeather(data, name) };
  } catch {
    return { ok: false, error: WEATHER_ERROR };
  }
}

export function formatRates(data, codes = ['USD', 'EUR']) {
  const list = Array.isArray(codes) && codes.length ? codes : ['USD', 'EUR'];
  const valute = data?.Valute || {};
  return list.map((rawCode) => {
    const code = String(rawCode || '').toUpperCase();
    const item = valute[code];
    const value = Number(item?.Value);
    if (!item || !Number.isFinite(value)) return `${code}: нет данных`;
    const nominal = Number(item.Nominal) || 1;
    const charCode = item.CharCode || code;
    return `${nominal} ${charCode} = ${value.toFixed(2).replace('.', ',')} ₽`;
  }).join('\n');
}

export async function fetchRates({ fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl('https://www.cbr-xml-daily.ru/daily_json.js', {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: RATES_ERROR };
    const data = await res.json();
    if (!data || typeof data !== 'object' || !data.Valute) {
      return { ok: false, error: RATES_ERROR };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: RATES_ERROR };
  }
}

export function parsePingTarget(input) {
  const text = String(input || '').trim();
  const match = text.match(/^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/);
  if (!match) {
    return { ok: false, error: 'Укажи адрес: !пинг play.example.com:25565' };
  }
  const port = match[2] === undefined ? 80 : Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Порт должен быть от 1 до 65535.' };
  }
  return { ok: true, host: match[1], port };
}

export function tcpPing(host, port, { timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    let socket = null;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (socket) {
        try {
          socket.destroy();
        } catch {
          // уже закрыт
        }
      }
      resolve(value);
    };

    try {
      socket = net.connect({ host, port });
    } catch {
      resolve(null);
      return;
    }
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(Math.max(0, Math.round(performance.now() - started))));
    socket.once('timeout', () => finish(null));
    socket.once('error', () => finish(null));
  });
}
