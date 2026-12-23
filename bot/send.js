import { readEnv } from './env.js';

const API = 'https://discord.com/api/v10';
const MAX_LEN = 2000;

const { token, channelId: envChannel } = readEnv();

const argv = process.argv.slice(2);
let channelId = envChannel;
const words = [];

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--channel' || arg === '-c') channelId = (argv[++i] || '').trim();
  else if (arg === '--help' || arg === '-h') {
    printHelp();
    process.exit(0);
  } else words.push(arg);
}

const content = words.join(' ').trim();

if (!token || !channelId || !content) {
  printHelp();
  process.exit(1);
}

function printHelp() {
  console.log(`
Отправка сообщения в Discord от имени бота.

  node send.js "текст сообщения"
  node send.js "текст" --channel 123456789012345678

Канал берётся из .env (CHANNEL_ID), если не указан --channel.
Токен берётся из .env (DISCORD_TOKEN).
`);
}

async function api(pathname, options = {}) {
  const res = await fetch(API + pathname, {
    ...options,
    headers: {
      Authorization: `Bot ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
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

/** Discord режет сообщения длиннее 2000 символов — делим по строкам. */
function split(text) {
  if (text.length <= MAX_LEN) return [text];
  const chunks = [];
  let rest = text;
  while (rest.length > MAX_LEN) {
    let cut = rest.lastIndexOf('\n', MAX_LEN);
    if (cut < MAX_LEN / 2) cut = MAX_LEN;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

try {
  const channel = await api(`/channels/${channelId}`);
  const parts = split(content);

  for (const part of parts) {
    const message = await api(`/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        content: part,
        allowed_mentions: { parse: [] },
      }),
    });
    const link = channel.guild_id
      ? `https://discord.com/channels/${channel.guild_id}/${channelId}/${message.id}`
      : '';
    console.log(`Отправлено в #${channel.name} (${channelId}), id сообщения: ${message.id}`);
    if (link) console.log(`Ссылка: ${link}`);
  }
} catch (e) {
  console.error('Не отправлено:', e.message);
  process.exit(1);
}
