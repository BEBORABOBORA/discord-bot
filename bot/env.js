import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Корень проекта: и код лежит в bot/, а .env и данные — рядом с bot/.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Читает .env рядом со скриптом. Не перетирает уже заданные переменные окружения. */
export function loadEnv(file = path.join(ROOT, '.env')) {
  if (!fs.existsSync(file)) return;

  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(file);
      return;
    } catch {
      // ниже ручной разбор — на случай странного формата
    }
  }

  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

export function readEnv() {
  loadEnv();

  const aiApiKey = (process.env.AI_API_KEY || '').trim();
  const aiBaseUrl = (process.env.AI_BASE_URL || 'https://text.pollinations.ai/openai')
    .trim()
    .replace(/\/+$/, '');
  const aiModel = (process.env.AI_MODEL || 'openai-fast').trim();
  const aiFallbackModel = (process.env.AI_FALLBACK_MODEL || '').trim();
  const aiCooldownMin = Number(process.env.AI_COOLDOWN_MIN || 5) || 5;

  const aiKeylessRaw = (process.env.AI_KEYLESS || '').trim().toLowerCase();
  const aiKeyless = aiKeylessRaw
    ? aiKeylessRaw === 'true' || aiKeylessRaw === '1'
    : aiBaseUrl.includes('pollinations');

  // Внешние запасные провайдеры: AI_BACKUP_* … AI_BACKUP10_*.
  function readBackup(suffix = '') {
    const prefix = `AI_BACKUP${suffix}_`;
    const baseUrl = (process.env[`${prefix}BASE_URL`] || '')
      .trim()
      .replace(/\/+$/, '');
    const apiKey = (process.env[`${prefix}API_KEY`] || '').trim();
    const model = (process.env[`${prefix}MODEL`] || '').trim();
    const keylessRaw = (process.env[`${prefix}KEYLESS`] || '').trim().toLowerCase();
    const keyless = keylessRaw
      ? keylessRaw === 'true' || keylessRaw === '1'
      : baseUrl.includes('pollinations');
    return {
      apiKey,
      baseUrl,
      model,
      keyless,
      enabled: Boolean(baseUrl) && (keyless || Boolean(apiKey)),
    };
  }
  const aiBackup = readBackup('');
  const aiBackup2 = readBackup('2');
  const aiBackups = [];
  for (let i = 1; i <= 10; i += 1) {
    const item = readBackup(i === 1 ? '' : String(i));
    if (!item.enabled) continue;
    const { apiKey, baseUrl, model, keyless } = item;
    aiBackups.push({ apiKey, baseUrl, model, keyless });
  }

  // Отдельный провайдер для картинок: текстовые модели картинки не понимают.
  const aiVisionBaseUrl = (process.env.AI_VISION_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const aiVisionModel = (process.env.AI_VISION_MODEL || '').trim();
  const aiVisionApiKey = (process.env.AI_VISION_API_KEY || '').trim();
  const aiVisionKeylessRaw = (process.env.AI_VISION_KEYLESS || '').trim().toLowerCase();
  const aiVisionKeyless = aiVisionKeylessRaw
    ? aiVisionKeylessRaw === 'true' || aiVisionKeylessRaw === '1'
    : /127\.0\.0\.1|localhost/.test(aiVisionBaseUrl);
  const aiVisionEnabled =
    Boolean(aiVisionBaseUrl && aiVisionModel) && (aiVisionKeyless || Boolean(aiVisionApiKey));

  const aiPrimaryAvailable = aiKeyless || Boolean(aiApiKey);
  const aiEnabled =
    (process.env.AI_ENABLED || 'true').trim().toLowerCase() !== 'false' &&
    (aiPrimaryAvailable || aiBackups.length > 0);

  // Основной провайдер участвует, только если для него есть ключ (или он keyless).
  const aiPrimaryEnabled = aiPrimaryAvailable;

  return {
    token: (process.env.DISCORD_TOKEN || '').trim(),
    channelId: (process.env.CHANNEL_ID || '').trim(),
    statusText: (process.env.STATUS_TEXT || 'в чат').trim(),
    sttProvider: (process.env.STT_PROVIDER || 'local').trim().toLowerCase(),
    groqApiKey: (process.env.GROQ_API_KEY || '').trim(),
    groqModel: (process.env.GROQ_MODEL || 'whisper-large-v3-turbo').trim(),
    aiApiKey,
    aiBaseUrl,
    aiModel,
    aiFallbackModel,
    aiCooldownMin,
    aiKeyless,
    aiPrimaryEnabled,
    aiBackupBaseUrl: aiBackup.baseUrl,
    aiBackupApiKey: aiBackup.apiKey,
    aiBackupModel: aiBackup.model,
    aiBackupKeyless: aiBackup.keyless,
    aiBackupEnabled: aiBackup.enabled,
    aiBackup2BaseUrl: aiBackup2.baseUrl,
    aiBackup2ApiKey: aiBackup2.apiKey,
    aiBackup2Model: aiBackup2.model,
    aiBackup2Keyless: aiBackup2.keyless,
    aiBackup2Enabled: aiBackup2.enabled,
    aiBackups,
    aiVisionBaseUrl,
    aiVisionModel,
    aiVisionApiKey,
    aiVisionKeyless,
    aiVisionEnabled,
    aiEnabled,
  };
}
