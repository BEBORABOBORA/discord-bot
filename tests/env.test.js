import test from 'node:test';
import assert from 'node:assert/strict';
import { readEnv } from '../bot/env.js';

function resetAiEnv() {
  for (const key of [
    'AI_ENABLED',
    'AI_API_KEY',
    'AI_BASE_URL',
    'AI_MODEL',
    'AI_FALLBACK_MODEL',
    'AI_COOLDOWN_MIN',
    'AI_KEYLESS',
    ...Array.from({ length: 10 }, (_, i) => {
      const prefix = i === 0 ? 'AI_BACKUP' : `AI_BACKUP${i + 1}`;
      return [`${prefix}_BASE_URL`, `${prefix}_API_KEY`, `${prefix}_MODEL`, `${prefix}_KEYLESS`];
    }).flat(),
  ]) {
    // Пустая строка, а не delete: иначе readEnv подтянет значения из .env.
    process.env[key] = '';
  }
}

test('AI включён при наличии ключа и AI_ENABLED=true', () => {
  resetAiEnv();
  process.env.AI_ENABLED = 'true';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = 'https://api.sambanova.ai/v1';
  process.env.AI_MODEL = 'gemma-4-31B-it';
  process.env.AI_FALLBACK_MODEL = 'gpt-oss-120b';
  process.env.AI_COOLDOWN_MIN = '15';
  process.env.AI_KEYLESS = 'false';

  const env = readEnv();
  assert.equal(env.aiEnabled, true);
  assert.equal(env.aiKeyless, false);
  assert.equal(env.aiApiKey, 'test-key');
  assert.equal(env.aiBaseUrl, 'https://api.sambanova.ai/v1');
  assert.equal(env.aiModel, 'gemma-4-31B-it');
  assert.equal(env.aiFallbackModel, 'gpt-oss-120b');
  assert.equal(env.aiCooldownMin, 15);
});

test('AI включён без ключа при AI_KEYLESS=true', () => {
  resetAiEnv();
  process.env.AI_ENABLED = 'true';
  process.env.AI_API_KEY = '';
  process.env.AI_KEYLESS = 'true';
  process.env.AI_BASE_URL = 'https://text.pollinations.ai/openai';
  process.env.AI_MODEL = 'openai-fast';

  const env = readEnv();
  assert.equal(env.aiKeyless, true);
  assert.equal(env.aiEnabled, true);
  assert.equal(env.aiModel, 'openai-fast');
});

test('AI выключен при AI_ENABLED=false', () => {
  resetAiEnv();
  process.env.AI_ENABLED = 'false';
  process.env.AI_API_KEY = 'test-key';
  assert.equal(readEnv().aiEnabled, false);
});

test('AI выключен без ключа и без keyless', () => {
  resetAiEnv();
  process.env.AI_ENABLED = 'true';
  process.env.AI_API_KEY = '';
  process.env.AI_BASE_URL = 'https://api.sambanova.ai/v1';
  process.env.AI_KEYLESS = 'false';
  assert.equal(readEnv().aiEnabled, false);
});

test('запасной провайдер включается без ключа', () => {
  resetAiEnv();
  process.env.AI_ENABLED = 'true';
  process.env.AI_API_KEY = '';
  process.env.AI_KEYLESS = 'false';
  process.env.AI_BASE_URL = 'https://api.sambanova.ai/v1';
  process.env.AI_BACKUP_BASE_URL = 'https://text.pollinations.ai/openai';
  process.env.AI_BACKUP_MODEL = 'openai-fast';
  process.env.AI_BACKUP_KEYLESS = 'true';

  const env = readEnv();
  assert.equal(env.aiEnabled, true);
  assert.equal(env.aiBackupEnabled, true);
  assert.equal(env.aiBackupBaseUrl, 'https://text.pollinations.ai/openai');
  assert.equal(env.aiBackupKeyless, true);
});

test('AI выключен, если нет ни основного, ни запасного', () => {
  resetAiEnv();
  process.env.AI_ENABLED = 'true';
  process.env.AI_API_KEY = '';
  process.env.AI_KEYLESS = 'false';
  process.env.AI_BASE_URL = 'https://api.sambanova.ai/v1';
  process.env.AI_BACKUP_BASE_URL = '';
  assert.equal(readEnv().aiEnabled, false);
});

test('второй запасной провайдер читается из AI_BACKUP2_*', () => {
  resetAiEnv();
  process.env.AI_BACKUP_BASE_URL = 'https://one.example/v1';
  process.env.AI_BACKUP_API_KEY = 'k1';
  process.env.AI_BACKUP_MODEL = 'm1';
  process.env.AI_BACKUP2_BASE_URL = 'https://two.example/v1';
  process.env.AI_BACKUP2_API_KEY = 'k2';
  process.env.AI_BACKUP2_MODEL = 'm2';

  const env = readEnv();
  assert.equal(env.aiBackup2Enabled, true);
  assert.deepEqual(env.aiBackups.map((b) => [b.baseUrl, b.model, b.apiKey]), [
    ['https://one.example/v1', 'm1', 'k1'],
    ['https://two.example/v1', 'm2', 'k2'],
  ]);
});

test('третий–пятый запасные провайдеры читаются из AI_BACKUP3_*…AI_BACKUP5_*', () => {
  resetAiEnv();
  process.env.AI_BACKUP3_BASE_URL = 'https://cloudflare.example/v1';
  process.env.AI_BACKUP3_API_KEY = 'k3';
  process.env.AI_BACKUP3_MODEL = 'm3';
  process.env.AI_BACKUP4_BASE_URL = 'https://zai.example/v1';
  process.env.AI_BACKUP4_API_KEY = 'k4';
  process.env.AI_BACKUP4_MODEL = 'm4';
  process.env.AI_BACKUP5_BASE_URL = 'https://backup5.example/v1';
  process.env.AI_BACKUP5_API_KEY = 'k5';
  process.env.AI_BACKUP5_MODEL = 'm5';

  const env = readEnv();
  assert.deepEqual(env.aiBackups.map((b) => [b.baseUrl, b.model, b.apiKey]), [
    ['https://cloudflare.example/v1', 'm3', 'k3'],
    ['https://zai.example/v1', 'm4', 'k4'],
    ['https://backup5.example/v1', 'm5', 'k5'],
  ]);
});

test('Pollinations включается без ключа автоматически', () => {
  resetAiEnv();
  process.env.AI_API_KEY = '';
  process.env.AI_BASE_URL = 'https://text.pollinations.ai/openai';
  const env = readEnv();
  assert.equal(env.aiKeyless, true);
  assert.equal(env.aiEnabled, true);
});
