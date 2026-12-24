import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  isAddressed,
  shouldReply,
  wantsDetailed,
  normalizeReply,
  looksLikeReasoning,
  dedupeRepeated,
  splitMessage,
  stripBotAddress,
  clipAttachmentText,
  collectTextAttachments,
  buildSystemPrompt,
  buildMessages,
  collectImageAttachments,
  createChatBrain,
} from '../bot/ai.js';

test('isAddressed: варианты имени', () => {
  for (const text of [
    'не опездол, как дела?',
    'Опездол привет',
    'не опиздол ты тут?',
    'опиздол, помоги',
    'бот, ты живой?',
  ]) {
    assert.equal(isAddressed(text), true, text);
  }
});

test('isAddressed: упоминание и реплай', () => {
  assert.equal(isAddressed('просто текст', { mentioned: true }), true);
  assert.equal(isAddressed('просто текст', { replyToBot: true }), true);
});

test('isAddressed: обычные фразы не триггерят', () => {
  for (const text of ['как дела?', 'робот пылесос', 'не бот', 'привет всем']) {
    assert.equal(isAddressed(text), false, text);
  }
});

test('shouldReply: команды и боты игнорируются', () => {
  assert.equal(shouldReply({ text: '!ping' }), false);
  assert.equal(shouldReply({ text: '!ping не опездол' }), false);
  assert.equal(shouldReply({ text: 'не опездол', authorIsBot: true }), false);
  assert.equal(shouldReply({ text: 'не опездол', isSelf: true }), false);
  assert.equal(shouldReply({ text: 'не опездол' }), true);
});

test('stripBotAddress: убирает обращение, но сохраняет слово в вопросе', () => {
  assert.equal(stripBotAddress('опездол, как дела?'), 'как дела?');
  assert.equal(stripBotAddress('не опездол, как дела?'), 'как дела?');
  assert.equal(stripBotAddress('опездол где третий персик'), 'где третий персик');
  assert.equal(stripBotAddress('опездол че за функция'), 'че за функция');
  assert.equal(stripBotAddress('опездол это че такое'), 'опездол это че такое');
  assert.equal(stripBotAddress('опездол, что такое опездол?'), 'что такое опездол?');
  assert.equal(stripBotAddress('опездол'), 'опездол');
  assert.equal(stripBotAddress('просто текст'), 'просто текст');
});

test('collectTextAttachments: берёт txt и код, отсекает картинки и большие файлы', () => {
  const files = [
    {
      url: 'https://cdn.discordapp.com/message.txt',
      name: 'message.txt',
      size: 106976,
      contentType: 'text/plain; charset=utf-8',
    },
    {
      url: 'https://cdn.discordapp.com/bot.js',
      name: 'bot.js',
      size: 1000,
      contentType: 'application/octet-stream',
    },
    {
      url: 'https://cdn.discordapp.com/a.png',
      name: 'a.png',
      size: 1000,
      contentType: 'image/png',
    },
    {
      url: 'https://cdn.discordapp.com/huge.txt',
      name: 'huge.txt',
      size: 2 * 1024 * 1024,
      contentType: 'text/plain',
    },
  ];
  const picked = collectTextAttachments(files);
  assert.deepEqual(picked.map((f) => f.name), ['message.txt', 'bot.js']);
});

test('clipAttachmentText: длинный файл режется с сохранением начала и конца', () => {
  const short = clipAttachmentText('привет');
  assert.deepEqual(short, { text: 'привет', truncated: false });

  const raw = `НАЧАЛО-${'x'.repeat(20000)}-КОНЕЦ`;
  const clipped = clipAttachmentText(raw, 1000);
  assert.equal(clipped.truncated, true);
  assert.ok(clipped.text.length <= 1000, String(clipped.text.length));
  assert.match(clipped.text, /^НАЧАЛО-/);
  assert.match(clipped.text, /-КОНЕЦ$/);
  assert.match(clipped.text, /пропущено/);
});

test('wantsDetailed: просьбы развернуть', () => {
  assert.equal(wantsDetailed('не опездол, расскажи подробно'), true);
  assert.equal(wantsDetailed('разверни мысль'), true);
  assert.equal(wantsDetailed('не опездол, как дела?'), false);
});

test('normalizeReply: убирает кавычки и префикс имени', () => {
  assert.equal(normalizeReply('«Да нормально.»'), 'Да нормально.');
  assert.equal(normalizeReply('не опездол: Да нормально.'), 'Да нормально.');
  assert.equal(normalizeReply([{ text: 'Да ' }, { text: 'нормально.' }]), 'Да нормально.');
  assert.equal(normalizeReply('   '), '');
});

test('normalizeReply: не пропускает утечку chain-of-thought', () => {
  const leaked = 'We need respond in Russian, tsundere mode active. User says "опездол ебанулся". '
    + 'Need answer 2-4 sentences, tsundere female. Final in Russian.';
  assert.equal(looksLikeReasoning(leaked), true);
  assert.equal(normalizeReply(leaked), '');
  const thinking = "Here's a thinking process:\n\n1.  **Analyze User Input:**\n   - User wrote: привет";
  assert.equal(looksLikeReasoning(thinking), true);
  assert.equal(normalizeReply(thinking), '');
  assert.equal(normalizeReply('Thinking process: step 1'), '');
  assert.equal(normalizeReply('Okay, so the user wants a joke.'), '');
});

test('normalizeReply: ловит утечку рассуждений вместо дайджеста', () => {
  const leaked = 'We need to produce a short digest: 8-12 lines total. Format: first paragraph '
    + '(one paragraph) "что обсуждали" (what discussed) then 2-5 short points, then one quote.';
  assert.equal(looksLikeReasoning(leaked), true);
  assert.equal(normalizeReply(leaked), '');
  assert.equal(looksLikeReasoning("Let's design paragraph as 3 lines."), true);
  assert.equal(looksLikeReasoning('Нужно составить дайджест за 24 часа.'), true);
});

test('normalizeReply: достаёт финальный ответ и снимает think-блоки', () => {
  assert.equal(
    normalizeReply('We need respond in Russian. Final answer: Да нормально, дурак.'),
    'Да нормально, дурак.',
  );
  assert.equal(normalizeReply('<think>… step …</think>Да нормально.'), 'Да нормально.');
  assert.equal(normalizeReply('<think>…unclosed reasoning'), '');
  assert.equal(
    normalizeReply([{ type: 'reasoning', text: 'We need answer.' }, { type: 'text', text: 'Да нормально.' }]),
    'Да нормально.',
  );
});

test('dedupeRepeated: склеивает ответ, присланный дважды', () => {
  const phrase = 'Чего, блять, от меня хотят — раскрошить семь гигабуляторов? '
    + 'Звучит как квест из редмита: найди их, сломай, а потом объясни боту, '
    + 'что это вообще было. 😄';
  assert.equal(dedupeRepeated(`${phrase}\n陪${phrase}`), phrase);
  assert.equal(dedupeRepeated(`${phrase}${phrase}`), phrase);
  assert.equal(dedupeRepeated(phrase), phrase);
});

test('dedupeRepeated: короткие повторы и разные половины не трогает', () => {
  assert.equal(dedupeRepeated('ха-ха, ха-ха'), 'ха-ха, ха-ха');
  assert.equal(dedupeRepeated('Первая мысль. Вторая мысль.'), 'Первая мысль. Вторая мысль.');
  const left = 'Первая половина ответа, которая достаточно длинная, чтобы её вообще проверять.';
  const right = 'Совсем другая вторая половина, тоже длинная, но не совпадает с первой.';
  assert.equal(dedupeRepeated(`${left}${right}`), `${left}${right}`);
});

test('splitMessage: режет длинный текст на части <= 1900', () => {
  const text = `${'а'.repeat(2500)}\n${'б'.repeat(1500)}`;
  const parts = splitMessage(text);
  assert.ok(parts.length >= 2);
  for (const part of parts) assert.ok(part.length <= 1900, String(part.length));
  assert.deepEqual(splitMessage(''), []);
});

test('buildSystemPrompt: характер и запреты на месте', () => {
  const prompt = buildSystemPrompt();
  assert.match(prompt, /не опездол/);
  assert.match(prompt, /Ты парень и о себе говори в мужском роде/);
  assert.match(prompt, /2–4 предложениями/);
  assert.match(prompt, /эмодзи-смайлика/i);
  assert.match(prompt, /@everyone/);
  assert.match(prompt, /не раскрывай/i);
});

test('buildMessages: системный промпт + память + текущая фраза', () => {
  const messages = buildMessages({
    chatHistory: [{ author: 'b4ller', text: 'привет' }],
    voiceHistory: [{ author: 'kitmav', text: 'чё делаете' }],
    authorName: 'b4ller',
    text: 'не опездол, как дела?',
    source: 'text',
  });
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /b4ller: привет/);
  assert.match(messages[1].content, /kitmav: чё делаете/);
  assert.match(messages[1].content, /b4ller написал в чате: не опездол, как дела\?/);
});

test('buildMessages: содержимое прикреплённого текстового файла попадает в промпт', () => {
  const messages = buildMessages({
    chatHistory: [
      { author: 'b4ller', text: 'че за функция normalizeVoiceText', isBot: false, at: 1000 },
    ],
    voiceHistory: [],
    authorName: 'b4ller',
    text: 'опездол это че такое',
    source: 'text',
    files: [{
      name: 'message.txt',
      size: 106976,
      text: 'export function normalizeVoiceText(text) { return text; }',
    }],
  });
  const content = messages[1].content;
  assert.match(content, /опездол это че такое/);
  assert.match(content, /Прикреплённые текстовые файлы/);
  assert.match(content, /message\.txt \(106976 байт\)/);
  assert.match(content, /export function normalizeVoiceText/);
});

test('buildMessages: без истории не добавляет пустые блоки', () => {
  const messages = buildMessages({
    chatHistory: [],
    voiceHistory: [],
    authorName: 'b4ller',
    text: 'не опездол',
    source: 'voice',
  });
  assert.doesNotMatch(messages[1].content, /Последние сообщения/);
  assert.doesNotMatch(messages[1].content, /Последние фразы/);
  assert.match(messages[1].content, /b4ller сказал в голосе: не опездол/);
});

function jsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test('buildMessages: ответы бота не попадают в промпт, даже если они есть в истории', () => {
  const phrase = 'Н-ну ты понял... ладно, не думай, что я тебе ничего не подскажу... а вообще я умею много штук: голос расшифровывать, мемы сохранять.';
  const messages = buildMessages({
    chatHistory: [
      { author: 'b4ller', text: 'привет', isBot: false, at: 1000 },
      { author: 'не опездол', text: phrase, isBot: true, at: 1001 },
      { author: 'не опездол', text: phrase, isBot: true, at: 1002 },
    ],
    voiceHistory: [{ author: 'не опездол', text: phrase, isBot: true, at: 1003 }],
    authorName: 'b4ller',
    text: 'не опездол, как дела?',
  });
  const content = messages[1].content;
  assert.match(content, /b4ller: привет/);
  assert.doesNotMatch(content, /умею много штук/);
  assert.doesNotMatch(content, /\(ты\)/);
});

test('brain: дословный повтор прошлого ответа — пропускает провайдера и берёт запасной', async () => {
  const logs = [];
  const models = [];
  const phrase = 'Н-ну ты понял... ладно, не думай, что я тебе ничего не подскажу... а вообще я умею много штук: голос расшифровывать, мемы сохранять.';
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://primary/v1',
    model: 'am/laguna-xs-2.1',
    backup: { baseUrl: 'https://backup/v1', model: 'ok', keyless: true },
    now: () => 1_000_000,
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: async (url, opts) => {
      const body = JSON.parse(opts.body);
      models.push(body.model);
      if (url.startsWith('https://primary')) {
        return jsonResponse(200, {
          choices: [{ message: { content: phrase }, finish_reason: 'stop' }],
        });
      }
      return jsonResponse(200, {
        choices: [{ message: { content: 'Да нормально всё, чего пристал?' }, finish_reason: 'stop' }],
      });
    },
  });
  brain.rememberChat({ author: 'не опездол', text: phrase, isBot: true });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол, как дела?' });
  assert.deepEqual(r, { ok: true, text: 'Да нормально всё, чего пристал?' });
  assert.deepEqual(models, ['am/laguna-xs-2.1', 'ok']);
  assert.ok(logs.some((line) => line.includes('повторяет недавнюю реплику')));
});

test('buildMessages: залипшую фразу бота вырезает из истории', () => {
  const phrase = 'Бля, хватит варить танджеро в гору!';
  const messages = buildMessages({
    chatHistory: [
      { author: 'b4ller', text: 'привет', isBot: false, at: 1000 },
      { author: 'не опездол', text: `Н-ну ты и дурак? ${phrase}`, isBot: true, at: 1001 },
      { author: 'кончил в арбуз', text: `не говори больше "${phrase}"`, isBot: false, at: 1002 },
    ],
    voiceHistory: [
      { author: 'не опездол', text: phrase, isBot: true, at: 1003 },
      { author: 'не опездол', text: `Ну что за фигня? ${phrase}`, isBot: true, at: 1004 },
    ],
    authorName: 'b4ller',
    text: 'не опездол, как дела?',
  });
  const content = messages[1].content;
  assert.doesNotMatch(content, /танджеро/);
  assert.doesNotMatch(content, /Н-ну ты и дурак/);
  assert.doesNotMatch(content, /Ну что за фигня/);
  assert.match(content, /b4ller: привет/);
});

test('brain: залипшую фразу вырезает из ответа и не показывает в промпте', async () => {
  const phrase = 'Бля, хватит варить танджеро в гору!';
  const prompts = [];
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://primary/v1',
    model: 'am/laguna-xs-2.1',
    now: () => 1_000_000,
    logger: () => {},
    fetchImpl: async (url, opts) => {
      prompts.push(JSON.parse(opts.body).messages[1].content);
      return jsonResponse(200, {
        choices: [{ message: { content: `Н-ну ты и дурак... ${phrase}` }, finish_reason: 'stop' }],
      });
    },
  });
  brain.rememberChat({ author: 'не опездол', text: `Ну что за фигня? ${phrase}`, isBot: true });
  brain.rememberChat({ author: 'не опездол', text: phrase, isBot: true });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол, как дела?' });
  assert.equal(r.ok, true);
  assert.doesNotMatch(r.text, /танджеро/);
  assert.match(r.text, /Н-ну ты и дурак/);
  assert.ok(prompts.every((content) => !/танджеро/.test(content)));
});

test('brain: ответ из одной залипшей фразы отклоняется и берётся запасной', async () => {
  const phrase = 'Бля, хватит варить танджеро в гору!';
  const models = [];
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://primary/v1',
    model: 'am/laguna-xs-2.1',
    backup: { baseUrl: 'https://backup/v1', model: 'ok', keyless: true },
    now: () => 1_000_000,
    logger: () => {},
    fetchImpl: async (url, opts) => {
      models.push(JSON.parse(opts.body).model);
      const content = url.startsWith('https://primary') ? phrase : 'Да нормально всё, чего пристал?';
      return jsonResponse(200, {
        choices: [{ message: { content }, finish_reason: 'stop' }],
      });
    },
  });
  brain.rememberChat({ author: 'не опездол', text: `Ну что за фигня? ${phrase}`, isBot: true });
  brain.rememberChat({ author: 'не опездол', text: phrase, isBot: true });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол, как дела?' });
  assert.deepEqual(r, { ok: true, text: 'Да нормально всё, чего пристал?' });
  assert.ok(models.includes('am/laguna-xs-2.1'));
  assert.ok(models.includes('ok'));
});

test('brain: успешный ответ', async () => {
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async () => jsonResponse(200, { choices: [{ message: { content: 'Да нормально.' } }] }),
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол, как дела?' });
  assert.deepEqual(r, { ok: true, text: 'Да нормально.' });
});

test('brain: 429 — одно «устал», потом тишина', async () => {
  let t = 1000;
  let calls = 0;
  const brain = createChatBrain({
    apiKey: 'k',
    cooldownMin: 15,
    now: () => t,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(429, {}, { 'retry-after': '120' });
    },
  });
  const first = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.equal(first.kind, 'rate_limit');
  assert.match(first.notice, /устал/);
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  assert.equal(calls, 1);
  t += 121_000;
  assert.notEqual(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
});

test('brain: 401 — «позовите админа» и час тишины', async () => {
  let t = 0;
  const brain = createChatBrain({
    apiKey: 'k',
    now: () => t,
    fetchImpl: async () => jsonResponse(401, {}),
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.equal(r.kind, 'auth');
  assert.match(r.notice, /админа/);
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  t += 60 * 60 * 1000 + 1;
  assert.notEqual(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
});

test('brain: сеть упала — «туплю» и минута тишины', async () => {
  let t = 0;
  const brain = createChatBrain({
    apiKey: 'k',
    now: () => t,
    fetchImpl: async () => {
      throw new Error('boom');
    },
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.equal(r.kind, 'network');
  assert.match(r.notice, /туплю/);
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
});

test('brain: 400 без fallback — пауза 5 минут, не долбит провайдера', async () => {
  let t = 0;
  let calls = 0;
  const brain = createChatBrain({
    apiKey: 'k',
    cooldownMin: 5,
    now: () => t,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(400, { error: { message: 'Invalid model or alias' } });
    },
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.equal(r.kind, 'network');
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  t += 60_000;
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  t = 5 * 60_000 - 1;
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  assert.equal(calls, 1);
  t = 5 * 60_000;
  assert.equal((await brain.ask({ authorName: 'b4ller', text: 'не опездол' })).kind, 'network');
  assert.equal(calls, 2);
});

test('brain: ответ с утечкой reasoning отклоняется, отвечает запасной', async () => {
  const logs = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'thinker',
    backup: { baseUrl: 'https://backup/v1', model: 'ok', keyless: true },
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: async (url) => {
      if (url.startsWith('https://primary')) {
        return jsonResponse(200, {
          model: 'thinker/actual',
          choices: [{
            message: {
              content: 'We need respond in Russian, tsundere mode active. '
                + 'User says "опездол ебанулся". Need answer 2-4 sentences.',
            },
          }],
        });
      }
      return jsonResponse(200, {
        model: 'ok/actual',
        choices: [{ message: { content: 'Да нормально.' } }],
      });
    },
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол, как дела?' });
  assert.deepEqual(r, { ok: true, text: 'Да нормально.' });
  assert.ok(logs.some((line) => line.includes('рассуждения')));
  assert.ok(logs.some((line) => line.includes('AI: ответ готов (ok/actual, дополнительный провайдер).')));
});

test('brain: complete отклоняет рассуждения и берёт ответ запасного провайдера', async () => {
  const logs = [];
  const leaked = 'We need to produce a short digest: 8-12 lines total. Format: first paragraph '
    + '(one paragraph) "что обсуждали" (what discussed) then 2-5 short points, then one quote.';
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'reasoner',
    backup: { baseUrl: 'https://backup/v1', model: 'ok', keyless: true },
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: async (url) => {
      if (url.startsWith('https://primary')) {
        return jsonResponse(200, {
          choices: [{ message: { content: leaked }, finish_reason: 'length' }],
        });
      }
      return jsonResponse(200, { choices: [{ message: { content: 'В чате обсуждали игры.' } }] });
    },
  });
  const r = await brain.complete(
    [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }],
    { maxTokens: 700 },
  );
  assert.deepEqual(r, { ok: true, text: 'В чате обсуждали игры.' });
  assert.ok(logs.some((line) => line.includes('рассуждения')));
});

test('brain: complete с requireComplete перезапрашивает обрезанный ответ', async () => {
  const limits = [];
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      limits.push(body.max_completion_tokens);
      return jsonResponse(200, {
        choices: [{
          message: { content: limits.length === 1 ? 'Обрезано на полусл' : 'Готовый дайджест.' },
          finish_reason: limits.length === 1 ? 'length' : 'stop',
        }],
      });
    },
  });
  const msgs = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }];
  const r = await brain.complete(msgs, { maxTokens: 700, requireComplete: true });
  assert.deepEqual(r, { ok: true, text: 'Готовый дайджест.' });
  assert.deepEqual(limits, [700, 1800]);
});

test('brain: complete с requireComplete отклоняет обрезанный ответ', async () => {
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async () => jsonResponse(200, {
      choices: [{ message: { content: 'Обрезано на полусл' }, finish_reason: 'length' }],
    }),
  });
  const r = await brain.complete(
    [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }],
    { maxTokens: 700, requireComplete: true },
  );
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'truncated');
});

test('brain: complete с lunaOnly отправляет запрос только в GPT-6 Luna', async () => {
  const urls = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'primary-model',
    backup: [
      { baseUrl: 'https://other/v1', model: 'other-model', keyless: true },
      { baseUrl: 'https://luna/v1', model: 'openai/gpt-6-luna', keyless: true },
    ],
    fetchImpl: async (url) => {
      urls.push(url);
      return jsonResponse(200, { choices: [{ message: { content: 'Дайджест от Луны.' } }] });
    },
  });
  const r = await brain.complete([{ role: 'user', content: 'u' }], { lunaOnly: true });
  assert.deepEqual(r, { ok: true, text: 'Дайджест от Луны.' });
  assert.deepEqual(urls, ['https://luna/v1/chat/completions']);
});

test('brain: complete с lunaOnly без Luna не дёргает других провайдеров', async () => {
  let calls = 0;
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'primary-model',
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(200, { choices: [{ message: { content: 'Не та модель.' } }] });
    },
  });
  const r = await brain.complete([{ role: 'user', content: 'u' }], { lunaOnly: true });
  assert.equal(r, null);
  assert.equal(calls, 0);
});

test('brain: если все вернули reasoning — ошибка без утечки в чат', async () => {
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async () => jsonResponse(200, {
      choices: [{ message: { content: "Here's a thinking process:\n\n1. Analyze User Input" } }],
    }),
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'reasoning');
  assert.match(r.notice, /туплю/);
});

test('brain: пустой content из-за reasoning — повтор с большим max_completion_tokens', async () => {
  const logs = [];
  const limits = [];
  let call = 0;
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://primary/v1',
    model: 'auto',
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      limits.push(body.max_completion_tokens);
      call += 1;
      if (call === 1) {
        return jsonResponse(200, {
          model: 'auto/thinker',
          choices: [{
            message: { content: '', reasoning_content: 'Думаю, как ответить.' },
            finish_reason: 'length',
          }],
          usage: { completion_tokens_details: { reasoning_tokens: 900 } },
        });
      }
      return jsonResponse(200, {
        model: 'auto/thinker',
        choices: [{ message: { content: 'Нормально всё.' }, finish_reason: 'stop' }],
      });
    },
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол, как дела?' });
  assert.deepEqual(r, { ok: true, text: 'Нормально всё.' });
  assert.deepEqual(limits, [900, 1800]);
  assert.ok(logs.some((line) => line.includes('finish_reason=length') && line.includes('reasoning_tokens=900')));
  assert.ok(logs.some((line) => line.includes('max_completion_tokens=1800')));
});

test('brain: повтор после reasoning не помог — фолбэк и причина в логе', async () => {
  const logs = [];
  let calls = 0;
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://primary/v1',
    model: 'auto',
    backup: { baseUrl: 'https://backup/v1', model: 'ok', keyless: true },
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: async (url) => {
      if (url.startsWith('https://primary')) {
        calls += 1;
        return jsonResponse(200, {
          choices: [{
            message: { content: '', reasoning_content: 'Всё ещё думаю.' },
            finish_reason: 'length',
          }],
          usage: { completion_tokens_details: { reasoning_tokens: 1800 } },
        });
      }
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(jsonResponse(200, {
            choices: [{ message: { content: 'Ок.' }, finish_reason: 'stop' }],
          }));
        }, 20);
      });
    },
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Ок.' });
  assert.equal(calls, 2);
  assert.ok(logs.some((line) => line.includes('finish_reason=length') && line.includes('reasoning_tokens=1800')));
  assert.ok(logs.some((line) => line.includes('AI: ответ готов (ok, дополнительный провайдер).')));
});

test('brain: 404 модели — повтор с fallback', async () => {
  const models = [];
  const brain = createChatBrain({
    apiKey: 'k',
    model: 'primary',
    fallbackModel: 'backup',
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      models.push(body.model);
      if (body.model === 'primary') return jsonResponse(404, {});
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Ок.' });
  assert.deepEqual(models, ['primary', 'backup']);
});

test('brain: выключен без ключа — null и без сети', async () => {
  let calls = 0;
  const brain = createChatBrain({
    apiKey: '',
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(200, {});
    },
  });
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  assert.equal(calls, 0);
});

test('brain: keyless работает без ключа и не шлёт Authorization', async () => {
  let auth = 'not-set';
  const brain = createChatBrain({
    apiKey: '',
    keyless: true,
    fetchImpl: async (_url, opts) => {
      auth = opts.headers.Authorization;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  assert.equal(brain.enabled, true);
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Ок.' });
  assert.equal(auth, undefined);
});

test('brain: 402 на 41 секунду — молча, потом снова можно', async () => {
  let t = 0;
  let calls = 0;
  const brain = createChatBrain({
    apiKey: '',
    keyless: true,
    now: () => t,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return jsonResponse(402, {}, { 'retry-after': '41' });
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  assert.equal(calls, 1);
  t += 20_000;
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  assert.equal(calls, 1);
  t += 22_000;
  assert.notEqual(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  assert.equal(calls, 2);
});

test('brain: 402 на час — «устал» один раз и тишина', async () => {
  let t = 0;
  let calls = 0;
  const brain = createChatBrain({
    apiKey: '',
    keyless: true,
    now: () => t,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(402, {}, { 'retry-after': '3600' });
    },
  });
  const r = await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.equal(r.kind, 'rate_limit');
  assert.match(r.notice, /устал/);
  assert.equal(await brain.ask({ authorName: 'b4ller', text: 'не опездол' }), null);
  assert.equal(calls, 1);
});

test('brain: 402 основного — отвечает запасной', async () => {
  const urls = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'm1',
    backup: { baseUrl: 'https://backup/v1', model: 'm2', keyless: true },
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.startsWith('https://primary')) {
        return jsonResponse(402, {}, { 'retry-after': '3600' });
      }
      return jsonResponse(200, { choices: [{ message: { content: 'Из запаса.' } }] });
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Из запаса.' });
  assert.deepEqual(urls, [
    'https://primary/v1/chat/completions',
    'https://backup/v1/chat/completions',
  ]);
});

test('brain: цепочка запасных провайдеров — отвечает второй', async () => {
  const urls = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'm1',
    backup: [
      { baseUrl: 'https://backup1/v1', model: 'm2', keyless: true },
      { baseUrl: 'https://backup2/v1', model: 'm3', keyless: true },
    ],
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.startsWith('https://backup2')) {
        return jsonResponse(200, { choices: [{ message: { content: 'Из второго запаса.' } }] });
      }
      return jsonResponse(500, {});
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Из второго запаса.' });
  assert.deepEqual(urls, [
    'https://primary/v1/chat/completions',
    'https://backup1/v1/chat/completions',
    'https://backup2/v1/chat/completions',
  ]);
});

test('brain: короткий лимит основного — всё равно отвечает запасной', async () => {
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    backup: { baseUrl: 'https://backup/v1', keyless: true },
    fetchImpl: async (url) => {
      if (url.startsWith('https://primary')) {
        return jsonResponse(402, {}, { 'retry-after': '41' });
      }
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  assert.deepEqual(await brain.ask({ authorName: 'u', text: 'не опездол' }), {
    ok: true,
    text: 'Ок.',
  });
});

test('brain: оба провайдера в лимите — «устал» один раз', async () => {
  let t = 0;
  let calls = 0;
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    backup: { baseUrl: 'https://backup/v1', keyless: true },
    now: () => t,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(402, {}, { 'retry-after': '3600' });
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.equal(r.kind, 'rate_limit');
  assert.match(r.notice, /устал/);
  assert.equal(await brain.ask({ authorName: 'u', text: 'не опездол' }), null);
  assert.equal(calls, 2);
  t += 3_600_001;
  assert.notEqual(await brain.ask({ authorName: 'u', text: 'не опездол' }), null);
});

test('brain: без ключа основного работает запасной', async () => {
  let calls = 0;
  const brain = createChatBrain({
    apiKey: '',
    keyless: false,
    baseUrl: 'https://primary/v1',
    backup: { baseUrl: 'https://backup/v1', keyless: true },
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  assert.equal(brain.enabled, true);
  assert.equal((await brain.ask({ authorName: 'u', text: 'не опездол' })).text, 'Ок.');
  assert.equal(calls, 1);
});

test('brain: память чата — 15 сообщений людей, ответы бота не вытесняют их и не идут в промпт', async () => {
  let sent = '';
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      sent = JSON.parse(opts.body).messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  for (let i = 1; i <= 20; i += 1) {
    brain.rememberChat({ author: 'u', text: `msg-${i}` });
    brain.rememberChat({ author: 'не опездол', text: `bot-${i}`, isBot: true });
  }
  await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.doesNotMatch(sent, /bot-\d+/);
  assert.doesNotMatch(sent, /msg-5\b/);
  assert.match(sent, /msg-6\b/);
  assert.match(sent, /msg-20\b/);
});

test('brain: голосовой лог отдаёт последние N', () => {
  const brain = createChatBrain({ apiKey: 'k' });
  for (let i = 1; i <= 5; i += 1) brain.rememberVoice({ author: 'u', text: `v-${i}` });
  const log = brain.getVoiceLog(3);
  assert.deepEqual(log.map((l) => l.text), ['v-3', 'v-4', 'v-5']);
});

test('brain: голосовая память помнит, что фраза бота — его собственная', () => {
  const brain = createChatBrain({ apiKey: 'k' });
  brain.rememberVoice({ author: 'не опездол', text: 'я тут', isBot: true });
  brain.rememberVoice({ author: 'kitmav', text: 'о, бот' });
  const log = brain.getVoiceLog(5);
  assert.equal(log[0].isBot, true);
  assert.equal(log[1].isBot, false);
});

test('brain: своя озвучка и звуки не идут в промпт, но остаются в голосовом журнале', async () => {
  let sent = '';
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      sent = JSON.parse(opts.body).messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  brain.rememberVoice({ author: 'не опездол', text: 'щас будет смешно', isBot: true });
  brain.rememberVoice({ author: 'не опездол', text: '[звук] fire in the hole', isBot: true });
  await brain.ask({ authorName: 'b4ller', text: 'не опездол, ты чего?', source: 'voice' });
  assert.doesNotMatch(sent, /щас будет смешно/);
  assert.doesNotMatch(sent, /fire in the hole/);
  assert.deepEqual(
    brain.getVoiceLog(5).map((entry) => entry.text),
    ['щас будет смешно', '[звук] fire in the hole'],
  );
});

test('brain: голосовая память ограничена 15 фразами', async () => {
  let sent = '';
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      sent = JSON.parse(opts.body).messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  for (let i = 1; i <= 70; i += 1) brain.rememberVoice({ author: 'u', text: `v-${i}` });
  await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.doesNotMatch(sent, /u: v-55\n/);
  assert.match(sent, /u: v-56\n/);
  assert.match(sent, /u: v-70/);
});

test('brain: звуки из eblani не вытесняют речь из памяти', async () => {
  let sent = '';
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      sent = JSON.parse(opts.body).messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  for (let i = 1; i <= 60; i += 1) brain.rememberVoice({ author: 'u', text: `речь-${i}` });
  for (let i = 1; i <= 40; i += 1) {
    brain.rememberVoice({
      author: 'не опездол',
      text: `[звук] s-${i}`,
      isBot: true,
      kind: 'sound',
    });
  }
  await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.match(sent, /речь-60/);
  assert.doesNotMatch(sent, /речь-45\b/);
  assert.doesNotMatch(sent, /\[звук\]/);
  const log = brain.getVoiceLog(100).map((entry) => entry.text);
  assert.ok(log.includes('речь-60'));
  assert.ok(log.includes('[звук] s-40'));
});

test('brain: память старше 15 минут не попадает в промпт', async () => {
  let t = 1_000_000;
  let sent = '';
  const brain = createChatBrain({
    apiKey: 'k',
    now: () => t,
    fetchImpl: async (_url, opts) => {
      sent = JSON.parse(opts.body).messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  brain.rememberChat({ author: 'u', text: 'старое' });
  t += 14 * 60_000;
  brain.rememberChat({ author: 'u', text: 'свежее' });
  await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.match(sent, /старое/);

  t += 2 * 60_000; // «старое» уже 16 минут назад
  await brain.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.doesNotMatch(sent, /старое/);
  assert.match(sent, /свежее/);
});

test('brain: история чата и войса переживает перезапуск', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'brain-memory-'));
  const file = path.join(dir, 'memory-state.json');
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  let now = 5_000_000;
  const first = createChatBrain({ apiKey: 'k', historyFile: file, now: () => now });
  first.rememberChat({ author: 'b4ller', text: 'привет, бот' });
  first.rememberVoice({ author: 'kitmav', text: 'о, бот', isBot: false });
  first.rememberVoice({ author: 'не опездол', text: 'я тут', isBot: true, kind: 'sound' });

  let sent = '';
  const second = createChatBrain({
    apiKey: 'k',
    historyFile: file,
    now: () => now,
    fetchImpl: async (_url, opts) => {
      sent = JSON.parse(opts.body).messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  await second.ask({ authorName: 'b4ller', text: 'не опездол' });
  assert.match(sent, /b4ller: привет, бот/);
  assert.match(sent, /kitmav: о, бот/);
  assert.doesNotMatch(sent, /я тут/);

  const log = second.getVoiceLog(5);
  assert.deepEqual(log.map((l) => l.text), ['о, бот', 'я тут']);
});

test('brain: после перезапуска старая история тоже отсекается по 15 минутам', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'brain-memory-'));
  const file = path.join(dir, 'memory-state.json');
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  let now = 1_000_000;
  createChatBrain({ apiKey: 'k', historyFile: file, now: () => now })
    .rememberChat({ author: 'u', text: 'древнее' });

  now += 20 * 60_000;
  const brain = createChatBrain({ apiKey: 'k', historyFile: file, now: () => now });
  assert.deepEqual(brain.getVoiceLog(5), []);

  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.chat.length, 0);
  assert.equal(saved.voiceSeq, 0);
});

test('brain: complete отправляет готовые сообщения и параметры', async () => {
  let seen = null;
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      seen = JSON.parse(opts.body);
      return jsonResponse(200, { choices: [{ message: { content: 'Сводка готова.' } }] });
    },
  });
  const messages = [{ role: 'user', content: 'сводка чата' }];
  const result = await brain.complete(messages, { maxTokens: 100, temperature: 0.2 });
  assert.deepEqual(result, { ok: true, text: 'Сводка готова.' });
  assert.deepEqual(seen.messages, messages);
  assert.equal(seen.max_completion_tokens, 100);
  assert.equal(seen.temperature, 0.2);
});

test('brain: Z.ai получает max_tokens вместо max_completion_tokens', async () => {
  let seen = null;
  const brain = createChatBrain({
    backup: [{
      baseUrl: 'https://api.z.ai/api/paas/v4',
      model: 'glm-4.7-flash',
      apiKey: 'zk',
    }],
    fetchImpl: async (_url, opts) => {
      seen = JSON.parse(opts.body);
      return jsonResponse(200, { choices: [{ message: { content: 'От Z.ai.' } }] });
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'От Z.ai.' });
  assert.equal(seen.max_tokens, 900);
  assert.equal(seen.max_completion_tokens, undefined);
  assert.deepEqual(seen.thinking, { type: 'disabled' });
});

test('buildSystemPrompt: учит отвечать по блоку памяти', () => {
  const prompt = buildSystemPrompt();
  assert.match(prompt, /Память о людях в чате/);
  assert.match(prompt, /кто я/);
  assert.match(prompt, /не опездол/);
});

test('buildSystemPrompt: режимы цундере и фембой', () => {
  assert.doesNotMatch(buildSystemPrompt(), /Режим «цундере»/);
  const both = buildSystemPrompt({ modes: { tsundere: true, femboy: true } });
  assert.match(both, /Режим «цундере»/);
  assert.match(both, /Режим «фембой»/);
  assert.match(buildSystemPrompt({ modes: { femboy: true } }), /солнышко/);
});

test('brain: setModes меняет промпт без перезапуска', async () => {
  let system = '';
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      system = JSON.parse(opts.body).messages[0].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  brain.setModes({ tsundere: true });
  await brain.ask({ authorName: 'u', text: 'привет' });
  assert.match(system, /Режим «цундере»/);
  brain.setModes({ tsundere: false });
  await brain.ask({ authorName: 'u', text: 'привет' });
  assert.doesNotMatch(system, /Режим «цундере»/);
});

test('brain: после смены режима старые ответы бота не тянут текст в прошлый стиль', async () => {
  let system = '';
  let sent = '';
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      system = body.messages[0].content;
      sent = body.messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  brain.setModes({ tsundere: true });
  brain.rememberChat({ author: 'не опездол', text: 'Н-ну, дурак, я же цундере!', isBot: true });
  brain.rememberChat({ author: 'b4ller', text: 'опездол ты кто' });

  brain.setModes({ femboy: true });
  await brain.ask({ authorName: 'b4ller', text: 'опездол ты кто' });
  assert.match(system, /Режим «фембой»/);
  assert.doesNotMatch(system, /Режим «цундере»/);
  assert.doesNotMatch(sent, /цундере!/);
  assert.match(sent, /b4ller: опездол ты кто/);

  brain.rememberChat({ author: 'не опездол', text: 'Приветик, зая!', isBot: true });
  await brain.ask({ authorName: 'b4ller', text: 'опездол ты кто' });
  assert.doesNotMatch(sent, /Приветик, зая!/);
});

test('buildMessages: знания идут в user, а не в хвост system', () => {
  const messages = buildMessages({
    authorName: 'u',
    text: 'привет',
    knowledge: 'kitmav — мемы',
  });
  assert.match(messages[1].content, /Память о людях в чате:\nkitmav — мемы/);
  assert.doesNotMatch(messages[0].content, /kitmav — мемы/);
});

test('brain: knowledge доходит до провайдера', async () => {
  let user = '';
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (_url, opts) => {
      user = JSON.parse(opts.body).messages[1].content;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });
  await brain.ask({ authorName: 'kitmav', text: 'не опездол', knowledge: 'kitmav — мемы' });
  assert.match(user, /kitmav — мемы/);
});

test('brain: гонка — быстрый ответ побеждает, медленный обрывается без кулдауна', async () => {
  let slowAborted = false;
  const logs = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://slow/v1',
    model: 'slow',
    backup: { baseUrl: 'https://fast/v1', model: 'fast', keyless: true },
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: (url, opts) => new Promise((resolve, reject) => {
      if (String(url).startsWith('https://slow')) {
        opts.signal.addEventListener('abort', () => {
          slowAborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
        return;
      }
      resolve(jsonResponse(200, { model: 'fast/actual', choices: [{ message: { content: 'Быстрый ответ.' } }] }));
    }),
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Быстрый ответ.' });
  assert.equal(slowAborted, true);
  assert.equal(logs.filter((line) => line.includes('AI: ответ готов')).length, 1);
  assert.ok(logs.some((line) => line.includes('AI: ответ готов (fast/actual, дополнительный провайдер).')));
  assert.equal(brain.getAiStatus().providers.find((p) => p.model === 'slow').available, true);
});

test('brain: обрыв во время reasoning-повтора не шлёт лишних запросов и не штрафует', async () => {
  let primaryCalls = 0;
  let retryAborted = false;
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'thinker',
    backup: { baseUrl: 'https://backup/v1', model: 'ok', keyless: true },
    fetchImpl: (url, opts) => new Promise((resolve, reject) => {
      if (String(url).startsWith('https://primary')) {
        primaryCalls += 1;
        if (primaryCalls === 1) {
          resolve(jsonResponse(200, {
            choices: [{ message: { content: '', reasoning_content: 'думаю' }, finish_reason: 'length' }],
            usage: { completion_tokens_details: { reasoning_tokens: 900 } },
          }));
          return;
        }
        opts.signal.addEventListener('abort', () => {
          retryAborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
        return;
      }
      setTimeout(() => resolve(jsonResponse(200, {
        choices: [{ message: { content: 'Запасной ответ.' } }],
      })), 15);
    }),
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Запасной ответ.' });
  assert.equal(primaryCalls, 2);
  assert.equal(retryAborted, true);
  assert.equal(brain.getAiStatus().providers.find((p) => p.model === 'thinker').available, true);
});

test('brain: все участники гонки упали — отвечает GPT-6 Luna запасным', async () => {
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://p1/v1',
    model: 'm1',
    backup: [
      { baseUrl: 'https://p2/v1', model: 'm2', keyless: true },
      { baseUrl: 'https://luna/v1', model: 'openai/gpt-6-luna', keyless: true },
    ],
    fetchImpl: async (url) => {
      calls.push(url);
      if (String(url).startsWith('https://luna')) {
        return jsonResponse(200, { choices: [{ message: { content: 'Луна спасла.' } }] });
      }
      return jsonResponse(400, { error: { message: 'bad' } });
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Луна спасла.' });
  assert.deepEqual(calls, [
    'https://p1/v1/chat/completions',
    'https://p2/v1/chat/completions',
    'https://luna/v1/chat/completions',
  ]);
});

test('brain: гонка не вызывает GPT-6 Luna, когда быстрый провайдер ответил', async () => {
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://primary/v1',
    model: 'm1',
    backup: { baseUrl: 'https://luna/v1', model: 'openai/gpt-6-luna', keyless: true },
    fetchImpl: async (url) => {
      calls.push(url);
      if (String(url).startsWith('https://primary')) {
        return jsonResponse(200, { choices: [{ message: { content: 'Быстро.' } }] });
      }
      return jsonResponse(500, {});
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Быстро.' });
  assert.deepEqual(calls, ['https://primary/v1/chat/completions']);
});

test('brain: все упали и Luna упала — возвращается её последняя ошибка', async () => {
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://p1/v1',
    model: 'thinker',
    backup: { baseUrl: 'https://luna/v1', model: 'openai/gpt-6-luna', keyless: true },
    fetchImpl: async (url) => {
      calls.push(url);
      if (String(url).startsWith('https://p1')) {
        return jsonResponse(200, {
          choices: [{ message: { content: "Here's a thinking process:\n\n1. Analyze User Input" } }],
        });
      }
      return jsonResponse(401, {});
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.equal(r.kind, 'auth');
  assert.match(r.notice, /админа/);
  assert.deepEqual(calls, ['https://p1/v1/chat/completions', 'https://luna/v1/chat/completions']);
});

test('brain: только GPT-6 Luna в конфиге — она отвечает как запасная', async () => {
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://luna/v1',
    model: 'openai/gpt-6-luna',
    fetchImpl: async (url) => {
      calls.push(url);
      return jsonResponse(200, { choices: [{ message: { content: 'Одна луна.' } }] });
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Одна луна.' });
  assert.deepEqual(calls, ['https://luna/v1/chat/completions']);
});

test('brain: все не-Luna в кулдауне — Luna всё равно вызывается', async () => {
  let t = 0;
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://p1/v1',
    model: 'm1',
    cooldownMin: 5,
    now: () => t,
    backup: { baseUrl: 'https://luna/v1', model: 'openai/gpt-6-luna', keyless: true },
    fetchImpl: async (url) => {
      calls.push(url);
      if (String(url).startsWith('https://p1')) return jsonResponse(400, {});
      return jsonResponse(200, { choices: [{ message: { content: 'Луна тут.' } }] });
    },
  });
  assert.deepEqual(await brain.ask({ authorName: 'u', text: 'не опездол' }), { ok: true, text: 'Луна тут.' });
  assert.deepEqual(await brain.ask({ authorName: 'u', text: 'не опездол' }), { ok: true, text: 'Луна тут.' });
  assert.deepEqual(calls, [
    'https://p1/v1/chat/completions',
    'https://luna/v1/chat/completions',
    'https://luna/v1/chat/completions',
  ]);
});

test('brain: естественная ошибка проигравшего не мешает победителю', async () => {
  const logs = [];
  const brain = createChatBrain({
    apiKey: 'a',
    baseUrl: 'https://bad/v1',
    model: 'bad',
    backup: { baseUrl: 'https://fast/v1', model: 'ok', keyless: true },
    now: () => 0,
    cooldownMin: 5,
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: async (url) => {
      if (String(url).startsWith('https://bad')) return jsonResponse(400, {});
      await new Promise((resolve) => setTimeout(resolve, 15));
      return jsonResponse(200, { choices: [{ message: { content: 'Победитель.' } }] });
    },
  });
  const r = await brain.ask({ authorName: 'u', text: 'не опездол' });
  assert.deepEqual(r, { ok: true, text: 'Победитель.' });
  assert.ok(logs.some((line) => line.includes('HTTP 400')));
  assert.equal(brain.getAiStatus().providers.find((p) => p.model === 'bad').available, false);
});

test('brain: таймаут запроса работает вместе с отменой гонки', async () => {
  const logs = [];
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://slow/v1',
    model: 'm1',
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('Timeout', 'TimeoutError')));
    }),
  });
  const r = await brain.complete([{ role: 'user', content: 'привет' }], { timeoutMs: 20 });
  assert.equal(r.kind, 'network');
  assert.ok(logs.some((line) => line.includes('сеть или таймаут')));
});

test('brain: картинка уходит в зрение как base64', async () => {
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'k',
    vision: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5vl:3b', keyless: true },
    fetchImpl: async (url, opts = {}) => {
      if (String(url).startsWith('https://cdn.discordapp.com')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => Buffer.from('PNGDATA'),
        };
      }
      calls.push(JSON.parse(opts.body));
      return jsonResponse(200, { choices: [{ message: { content: 'Кот.' } }] });
    },
  });

  const r = await brain.ask({
    authorName: 'b4ller',
    text: 'не опездол, что на картинке?',
    images: [{ url: 'https://cdn.discordapp.com/a.png', contentType: 'image/png' }],
  });

  assert.deepEqual(r, { ok: true, text: 'Кот.' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'qwen2.5vl:3b');
  const parts = calls[0].messages[1].content;
  const image = parts.find((p) => p.type === 'image_url');
  assert.equal(
    image.image_url.url,
    `data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}`,
  );
});

test('brain: текстовый файл вложения читается и уходит в промпт', async () => {
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async (url, opts = {}) => {
      if (String(url).startsWith('https://cdn.discordapp.com')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/plain; charset=utf-8' },
          arrayBuffer: async () => Buffer.from(
            "import { Client } from 'discord.js';\nexport function normalizeVoiceText(t) { return t; }\n",
          ),
        };
      }
      calls.push(JSON.parse(opts.body));
      return jsonResponse(200, { choices: [{ message: { content: 'Это message.txt с кодом бота.' } }] });
    },
  });
  brain.rememberChat({ author: 'b4ller', text: 'че за функция normalizeVoiceText' });

  const r = await brain.ask({
    authorName: 'b4ller',
    text: 'опездол это че такое',
    files: collectTextAttachments([{
      url: 'https://cdn.discordapp.com/message.txt',
      name: 'message.txt',
      size: 106976,
      contentType: 'text/plain; charset=utf-8',
    }]),
  });

  assert.deepEqual(r, { ok: true, text: 'Это message.txt с кодом бота.' });
  assert.equal(calls.length, 1);
  const prompt = calls[0].messages[1].content;
  assert.match(prompt, /Прикреплённые текстовые файлы/);
  assert.match(prompt, /message\.txt/);
  assert.match(prompt, /normalizeVoiceText/);
  assert.match(prompt, /опездол это че такое/);
});

test('brain: без зрения картинку честно не видит', async () => {
  let called = 0;
  const brain = createChatBrain({
    apiKey: 'k',
    fetchImpl: async () => {
      called += 1;
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });

  const r = await brain.ask({
    authorName: 'b4ller',
    text: 'не опездол, что тут?',
    images: [{ url: 'https://cdn.discordapp.com/a.png' }],
  });

  assert.equal(r.ok, false);
  assert.equal(r.kind, 'no_vision');
  assert.match(r.notice, /не вижу/);
  assert.equal(called, 0);
});

test('brain: зрение упало — без выдумок про картинку', async () => {
  const brain = createChatBrain({
    apiKey: 'k',
    vision: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'v', keyless: true },
    fetchImpl: async (url) => {
      if (String(url).startsWith('https://cdn.discordapp.com')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/jpeg' },
          arrayBuffer: async () => Buffer.from('X'),
        };
      }
      return jsonResponse(500, {});
    },
  });

  const r = await brain.ask({
    authorName: 'b4ller',
    text: 'не опездол, что тут?',
    images: [{ url: 'https://cdn.discordapp.com/a.jpg' }],
  });

  assert.equal(r.ok, false);
  assert.equal(r.kind, 'vision_failed');
  assert.match(r.notice, /не разглядел/);
});

test('collectImageAttachments: находит гифку-ссылку Discord в тексте', () => {
  const url = 'https://cdn.discordapp.com/attachments/1211944154389811250/1441810098908299325/togif.gif?ex=6b2d37cb&is=6b2be64b&hm=abc&';
  const images = collectImageAttachments([], `опездол ${url}`);
  assert.equal(images.length, 1);
  assert.equal(images[0].url, url);
  assert.equal(images[0].contentType, 'image/gif');
  assert.equal(images[0].name, 'togif.gif');
});

test('collectImageAttachments: берёт гифку из embed (Tenor)', () => {
  const embeds = [{
    type: 'gifv',
    url: 'https://tenor.com/view/paypal-30000-arknights-gif-604696076763371309',
    thumbnail: { url: 'https://media1.tenor.com/m/CGRP4MSNly0AAAAC/paypal-30000.gif' },
    video: { url: 'https://media.tenor.com/CGRP4MSNly0AAAPo/paypal-30000.mp4' },
  }];
  const images = collectImageAttachments([], 'опездол https://tenor.com/view/paypal-30000-arknights-gif-604696076763371309', embeds);
  assert.equal(images.length, 1);
  assert.equal(images[0].url, 'https://media1.tenor.com/m/CGRP4MSNly0AAAAC/paypal-30000.gif');
  assert.equal(images[0].contentType, 'image/gif');
  assert.equal(images[0].name, 'paypal-30000.gif');
});

test('collectImageAttachments: берёт картинку embed через proxyURL и игнорирует embed без картинок', () => {
  const embeds = [
    { image: { proxyURL: 'https://images-ext-1.discordapp.net/external/x/https/cdn.discordapp.com/a.png' } },
    { type: 'link', url: 'https://example.com' },
  ];
  const images = collectImageAttachments([], '', embeds);
  assert.equal(images.length, 1);
  assert.equal(images[0].url, 'https://images-ext-1.discordapp.net/external/x/https/cdn.discordapp.com/a.png');
  assert.equal(images[0].contentType, 'image/png');
});

test('collectImageAttachments: понимает ссылку на страницу Tenor без embed', () => {
  const url = 'https://tenor.com/view/arknights-endfield-endfield-paypal-endfield-paypal-perlica-gif-1076085053975771351';
  const images = collectImageAttachments([], `смотри ${url}`);
  assert.equal(images.length, 1);
  assert.equal(images[0].url, url);
  assert.equal(images[0].page, true);
});

test('brain: гифка по ссылке Tenor уходит только в зрение GPT-6 Luna, не в текстовые модели', async () => {
  const gif = fs.readFileSync(new URL('./fixtures/tiny.gif', import.meta.url));
  const url = 'https://tenor.com/view/arknights-endfield-endfield-paypal-endfield-paypal-perlica-gif-1076085053975771351';
  const apiCalls = [];
  const brain = createChatBrain({
    apiKey: 'k',
    baseUrl: 'https://text/v1',
    model: 'am/free',
    backup: { baseUrl: 'https://backup/v1', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', keyless: true },
    vision: { baseUrl: 'https://vision/v1', model: 'openai/gpt-6-luna', keyless: true },
    fetchImpl: async (fetchUrl, opts = {}) => {
      const u = String(fetchUrl);
      if (u === url) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/html' },
          text: async () => '<meta property="og:image" content="https://media1.tenor.com/m/Du8Fp75VONcAAAAC/arknights-endfield-endfield.gif">',
        };
      }
      if (u.startsWith('https://media1.tenor.com')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/gif' },
          arrayBuffer: async () => gif,
        };
      }
      apiCalls.push({ url: u, body: JSON.parse(opts.body) });
      return jsonResponse(200, { choices: [{ message: { content: 'Гифка.' }, finish_reason: 'stop' }] });
    },
  });

  const r = await brain.ask({
    authorName: 'b4ller',
    text: `не опездол ${url}`,
    images: collectImageAttachments([], `не опездол ${url}`),
  });

  assert.deepEqual(r, { ok: true, text: 'Гифка.' });
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].url, 'https://vision/v1/chat/completions');
  assert.equal(apiCalls[0].body.model, 'openai/gpt-6-luna');
  const image = apiCalls[0].body.messages[1].content.find((p) => p.type === 'image_url');
  assert.match(image.image_url.url, /^data:image\/png;base64,/);
});

test('collectImageAttachments: чужие и не-картинки из текста игнорирует', () => {
  const text = [
    'https://example.com/a.gif',
    'https://cdn.discordapp.com/attachments/1/2/file.txt',
    'https://cdn.discordapp.com/attachments/1/2/togif.gif.exe',
  ].join(' ');
  assert.deepEqual(collectImageAttachments([], text), []);
});

test('brain: гифка уходит в зрение контактным листом PNG', async () => {
  const gif = fs.readFileSync(new URL('./fixtures/tiny.gif', import.meta.url));
  const calls = [];
  const brain = createChatBrain({
    apiKey: 'k',
    vision: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'openai/gpt-6-luna', keyless: true },
    fetchImpl: async (url, opts = {}) => {
      if (String(url).startsWith('https://cdn.discordapp.com')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/gif' },
          arrayBuffer: async () => gif,
        };
      }
      calls.push(JSON.parse(opts.body));
      return jsonResponse(200, { choices: [{ message: { content: 'Гифка.' } }] });
    },
  });

  const r = await brain.ask({
    authorName: 'b4ller',
    text: 'не опездол, что на гифке?',
    images: [{ url: 'https://cdn.discordapp.com/a.gif', contentType: 'image/gif', name: 'a.gif' }],
  });

  assert.deepEqual(r, { ok: true, text: 'Гифка.' });
  assert.equal(calls.length, 1);
  const textPart = calls[0].messages[1].content.find((p) => p.type === 'text');
  assert.match(textPart.text, /контактный лист одной гифки/);
  assert.match(calls[0].messages[0].content, /Не упоминай количество кадров/);
  const image = calls[0].messages[1].content.find((p) => p.type === 'image_url');
  assert.match(image.image_url.url, /^data:image\/png;base64,/);
  const png = Buffer.from(image.image_url.url.split(',')[1], 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(png.readUInt32BE(16) > 320, 'ожидалась сетка из нескольких кадров');
});

test('brain: не смог разложить гифку — отправляет исходную', async () => {
  const broken = Buffer.from('GIF89a-broken');
  const calls = [];
  const logs = [];
  const brain = createChatBrain({
    apiKey: 'k',
    vision: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'v', keyless: true },
    logger: (...args) => logs.push(args.join(' ')),
    fetchImpl: async (url, opts = {}) => {
      if (String(url).startsWith('https://cdn.discordapp.com')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'image/gif' },
          arrayBuffer: async () => broken,
        };
      }
      calls.push(JSON.parse(opts.body));
      return jsonResponse(200, { choices: [{ message: { content: 'Ок.' } }] });
    },
  });

  const r = await brain.ask({
    authorName: 'b4ller',
    text: 'не опездол, что на гифке?',
    images: [{ url: 'https://cdn.discordapp.com/a.gif', contentType: 'image/gif', name: 'a.gif' }],
  });

  assert.equal(r.ok, true);
  assert.equal(calls.length, 1);
  const image = calls[0].messages[1].content.find((p) => p.type === 'image_url');
  assert.equal(image.image_url.url, `data:image/gif;base64,${broken.toString('base64')}`);
  assert.ok(logs.some((line) => line.includes('гифку')));
});
