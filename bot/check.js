import { readEnv } from './env.js';

const API = 'https://discord.com/api/v10';
const { token } = readEnv();

if (!token) {
  console.error('В .env нет DISCORD_TOKEN — вставь токен бота и повтори.');
  process.exit(1);
}

async function api(pathname) {
  const res = await fetch(API + pathname, {
    headers: { Authorization: `Bot ${token}` },
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const detail = typeof data === 'string' ? data : JSON.stringify(data);
    throw new Error(`${res.status} ${res.statusText}: ${detail}`);
  }
  return data;
}

const TEXT_TYPES = new Set([0, 5]); // text, announcement

try {
  const me = await api('/users/@me');
  console.log(`Токен работает. Бот: ${me.username} (id ${me.id})`);

  const app = await api('/oauth2/applications/@me').catch(() => null);
  if (app?.id) {
    console.log(
      `\nСсылка-приглашение (если бота ещё нет на сервере):\n` +
        `https://discord.com/oauth2/authorize?client_id=${app.id}&scope=bot&permissions=101376\n`,
    );
  }

  const guilds = await api('/users/@me/guilds');
  if (!guilds.length) {
    console.log('Бот не состоит ни на одном сервере. Открой ссылку выше и пригласи его.');
    process.exit(0);
  }

  const hints = ['чат', 'chat', 'общий', 'general'];
  let found = 0;

  for (const guild of guilds) {
    const channels = await api(`/guilds/${guild.id}/channels`).catch(() => []);
    const textChannels = channels
      .filter((c) => TEXT_TYPES.has(c.type))
      .sort((a, b) => a.position - b.position);

    console.log(`\nСервер: ${guild.name} (id ${guild.id})`);
    if (!textChannels.length) {
      console.log('  текстовых каналов нет или нет прав их видеть');
      continue;
    }
    for (const c of textChannels) {
      const isHint = hints.some((h) => c.name.toLowerCase().includes(h));
      if (isHint) found++;
      console.log(`  #${c.name.padEnd(28)} ${c.id}${isHint ? '  ← похоже на нужный' : ''}`);
    }
  }

  console.log(
    found
      ? '\nСкопируй ID нужного канала в CHANNEL_ID в файле .env'
      : '\nСреди каналов не нашлось «чат» — возьми ID нужного из списка выше',
  );
} catch (e) {
  console.error('Проверка не удалась:', e.message);
  if (/\b401\b/.test(e.message)) {
    console.error('Токен неверный или отозван. Developer Portal → Bot → Reset Token.');
  }
  process.exit(1);
}
