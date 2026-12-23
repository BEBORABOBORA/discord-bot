// Старый Piper (2023.11.14-2) падает на фонемах из нескольких кодпоинтов
// (aɪ, aʊ, ɔɪ, eɪ, oʊ) в конфиге русской модели. Убираем такие ключи.
// Запускается из setup-piper.ps1 после скачивания модели.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelsDir = path.join(root, 'piper', 'models');
const files = fs.existsSync(modelsDir)
  ? fs.readdirSync(modelsDir).filter((name) => name.endsWith('.onnx.json'))
  : [];

if (!files.length) {
  console.error(`Нет файлов моделей: ${modelsDir}`);
  process.exit(1);
}

for (const name of files) {
  const file = path.join(modelsDir, name);
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const removed = [];
  for (const section of ['phoneme_id_map', 'phoneme_map']) {
    const map = cfg[section];
    if (!map) continue;
    for (const key of Object.keys(map)) {
      if ([...key].length !== 1) {
        delete map[key];
        removed.push(`${section}: ${key}`);
      }
    }
  }
  if (!removed.length) continue;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  console.log(`Исправлен конфиг Piper ${name}: ${removed.join(', ')}`);
}
