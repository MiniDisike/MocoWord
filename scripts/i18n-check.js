'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const args = new Map();
for (const arg of process.argv.slice(2)) {
  const m = String(arg).match(/^--([^=]+)(?:=(.*))?$/);
  if (!m) continue;
  args.set(m[1], m[2] === undefined ? true : m[2]);
}

const languages = JSON.parse(fs.readFileSync(path.join('locales', 'languages.json'), 'utf8'));
const sourceKeys = JSON.parse(fs.readFileSync(path.join('locales', 'source-strings.json'), 'utf8')).entries.map(
  (entry) => entry.key
);
const english = JSON.parse(fs.readFileSync(path.join('locales', 'en.json'), 'utf8'));
const requested = String(args.get('locale') || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const targets = requested.length
  ? languages.filter((item) => requested.includes(item.code))
  : languages.filter((item) => item.code !== 'zh-CN');

if (requested.length && targets.length !== requested.length) {
  const known = new Set(languages.map((item) => item.code));
  console.error(`找不到语言：${requested.filter((code) => !known.has(code)).join(', ')}`);
  process.exit(1);
}

const placeholders = (text) =>
  [...new Set([...String(text).matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);

let hadErrors = false;
for (const language of targets) {
  const code = language.code;
  const file = path.join('locales', `${code}.json`);
  if (!fs.existsSync(file)) {
    console.error(`✗ ${code}: 缺少 ${file}`);
    hadErrors = true;
    continue;
  }
  const dict = JSON.parse(fs.readFileSync(file, 'utf8'));
  const missing = [];
  const empty = [];
  const broken = [];
  const untranslated = [];
  const englishFallback = [];
  let translated = 0;
  for (const key of sourceKeys) {
    const value = dict[key];
    if (value === undefined) {
      missing.push(key);
      continue;
    }
    if (typeof value !== 'string' || !value.trim()) {
      empty.push(key);
      continue;
    }
    const needed = placeholders(key);
    const lost = needed.filter((n) => !value.includes(`{${n}}`));
    if (lost.length) broken.push({ key, value, lost });
    if (value === key) untranslated.push(key);
    else if (value === english[key]) englishFallback.push(key);
    else translated += 1;
  }
  const total = sourceKeys.length;
  const percent = total ? Math.round((translated / total) * 1000) / 10 : 0;
  console.log(
    `${code === 'zh-CN' ? '·' : missing.length || broken.length || empty.length ? '✗' : '✓'} ${code} ${language.nativeName}: ` +
      `${translated}/${total} 已翻译（${percent}%） · 英文兜底 ${englishFallback.length} · 缺失 ${missing.length} · 空值 ${empty.length} · 占位符错误 ${broken.length}`
  );
  for (const item of broken.slice(0, 5)) {
    console.log(`    占位符 ${item.lost.map((n) => `{${n}}`).join(' ')} 丢失：${JSON.stringify(item.key)} => ${JSON.stringify(item.value)}`);
  }
  if (untranslated.length) {
    console.log(`    仍是中文原文（前 3 条）：${untranslated.slice(0, 3).map((key) => JSON.stringify(key)).join('、')}`);
  }
  if (broken.length || empty.length) hadErrors = true;
}

if (hadErrors) process.exit(1);
console.log('语言检查完成。');
