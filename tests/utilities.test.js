import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  formatWeather,
  fetchWeather,
  formatRates,
  fetchRates,
  parsePingTarget,
  tcpPing,
} from '../bot/utilities.js';

const WEATHER = {
  current_condition: [{
    temp_C: '12',
    FeelsLikeC: '10',
    weatherDesc: [{ value: 'Partly cloudy' }],
    lang_ru: [{ value: 'Переменная облачность' }],
    windspeedKmph: '18',
  }],
};

const RATES = {
  Valute: {
    USD: { Value: 92.5, Nominal: 1, CharCode: 'USD' },
    EUR: { Value: 100.25, Nominal: 1, CharCode: 'EUR' },
    CNY: { Value: 12.34, Nominal: 10, CharCode: 'CNY' },
  },
};

test('formatWeather показывает город, температуру, описание и ветер в м/с', () => {
  const text = formatWeather(WEATHER, 'Москва');
  assert.match(text, /Москва/);
  assert.match(text, /12°C/);
  assert.match(text, /Переменная облачность/);
  assert.match(text, /ветер 5,0 м\/с/);

  const fallback = formatWeather({
    current_condition: [{
      temp_C: '-3',
      FeelsLikeC: '-7',
      weatherDesc: [{ value: 'Снег' }],
      windspeedKmph: '36',
    }],
  }, 'Тверь');
  assert.match(fallback, /Тверь/);
  assert.match(fallback, /-3°C/);
  assert.match(fallback, /Снег/);
  assert.match(fallback, /ветер 10,0 м\/с/);
});

test('fetchWeather: успешный ответ, HTTP-ошибка и сетевая ошибка', async () => {
  let calledUrl = '';
  const ok = await fetchWeather('Москва', {
    fetchImpl: async (url) => {
      calledUrl = String(url);
      return { ok: true, status: 200, json: async () => WEATHER };
    },
  });
  assert.equal(ok.ok, true);
  assert.match(ok.text, /Москва/);
  assert.match(ok.text, /12°C/);
  assert.match(calledUrl, /^https:\/\/wttr\.in\//);
  assert.match(calledUrl, /format=j1/);
  assert.match(calledUrl, /lang=ru/);

  const httpFail = await fetchWeather('Москва', {
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  assert.equal(httpFail.ok, false);
  assert.ok(httpFail.error.length > 0);

  const netFail = await fetchWeather('Москва', {
    fetchImpl: async () => { throw new Error('network'); },
  });
  assert.equal(netFail.ok, false);
  assert.ok(netFail.error.length > 0);
});

test('formatRates: USD, EUR, номинал и отсутствующий код', () => {
  const text = formatRates(RATES, ['USD', 'EUR']);
  assert.equal(text, '1 USD = 92,50 ₽\n1 EUR = 100,25 ₽');
  assert.match(formatRates(RATES, ['CNY']), /10 CNY = 12,34 ₽/);
  assert.match(formatRates(RATES, ['GBP']), /GBP.*нет данных/);
  assert.equal(formatRates(RATES), '1 USD = 92,50 ₽\n1 EUR = 100,25 ₽');
});

test('fetchRates: успешный ответ, HTTP-ошибка и сетевая ошибка', async () => {
  let calledUrl = '';
  const ok = await fetchRates({
    fetchImpl: async (url) => {
      calledUrl = String(url);
      return { ok: true, status: 200, json: async () => RATES };
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.Valute.USD.Value, 92.5);
  assert.match(calledUrl, /cbr-xml-daily\.ru\/daily_json\.js/);

  const httpFail = await fetchRates({
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  assert.equal(httpFail.ok, false);
  assert.ok(httpFail.error.length > 0);

  const netFail = await fetchRates({
    fetchImpl: async () => { throw new Error('network'); },
  });
  assert.equal(netFail.ok, false);
  assert.ok(netFail.error.length > 0);
});

test('parsePingTarget: host:port, порт по умолчанию и мусор', () => {
  assert.deepEqual(parsePingTarget('play.example.com:25565'), {
    ok: true, host: 'play.example.com', port: 25565,
  });
  assert.deepEqual(parsePingTarget('example.com'), {
    ok: true, host: 'example.com', port: 80,
  });
  assert.deepEqual(parsePingTarget('example.com:65535'), {
    ok: true, host: 'example.com', port: 65535,
  });
  for (const bad of ['', '   ', 'http://example.com', 'example.com:0', 'example.com:65536',
    'example.com:abc', 'example.com:80:90', 'example.com:-1', 'exa mple.com']) {
    assert.equal(parsePingTarget(bad).ok, false, bad);
  }
});

test('tcpPing: живой локальный порт отвечает, закрытый — null', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const ms = await tcpPing('127.0.0.1', port, { timeoutMs: 1000 });
    assert.equal(typeof ms, 'number');
    assert.ok(ms >= 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const closed = await tcpPing('127.0.0.1', port, { timeoutMs: 1000 });
  assert.equal(closed, null);
});
