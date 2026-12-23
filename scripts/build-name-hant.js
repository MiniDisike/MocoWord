'use strict';


const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const dictDir = process.argv[2] || process.env.OPENCC_DIR;
if (!dictDir) {
  console.error('Usage: node scripts/build-name-hant.js <dir with STCharacters.txt & STPhrases.txt>');
  process.exit(1);
}

function parseDict(file) {
  const map = new Map();
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const key = parts[0].trim();
    const value = parts[1].trim().split(/\s+/)[0];
    if (key && value && !map.has(key)) map.set(key, value);
  }
  return map;
}

const charDict = parseDict(path.join(dictDir, 'STCharacters.txt'));
const phraseDict = parseDict(path.join(dictDir, 'STPhrases.txt'));
const twFile = path.join(dictDir, 'TWVariants.txt');
const twDict = fs.existsSync(twFile) ? parseDict(twFile) : new Map();
let maxPhraseLen = 2;
for (const key of phraseDict.keys()) if (key.length > maxPhraseLen) maxPhraseLen = key.length;


function applyTwVariants(text) {
  let out = '';
  for (const ch of String(text)) out += twDict.has(ch) ? twDict.get(ch) : ch;
  return out;
}

function openccConvert(text, overridePhrases = null, overrideChars = null) {
  const phrases = overridePhrases || phraseDict;
  const chars = overrideChars || charDict;
  const src = String(text);
  let out = '';
  let i = 0;
  const maxLen = overridePhrases ? Math.min(maxPhraseLen, 16) : maxPhraseLen;
  while (i < src.length) {
    let matched = false;
    for (let len = Math.min(maxLen, src.length - i); len >= 1; len -= 1) {
      const chunk = src.slice(i, i + len);
      if (len === 1 && !phrases.has(chunk)) break;
      if (phrases.has(chunk)) {
        out += phrases.get(chunk);
        i += len;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const ch = src[i];
    out += chars.has(ch) ? chars.get(ch) : ch;
    i += 1;
  }
  return out;
}


function expectedConvert(text) {
  return applyTwVariants(openccConvert(text));
}

const HAN = /[\u3400-\u9fff]/;


const strings = new Set();
function visit(value) {
  if (typeof value === 'string') {
    if (HAN.test(value)) strings.add(value);
  } else if (Array.isArray(value)) {
    value.forEach(visit);
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(visit);
  }
}
for (const name of ['zh', 'ja', 'ko', 'en', 'fr', 'de', 'es', 'pt', 'ru', 'it']) {
  
  visit(require(path.join(ROOT, 'shared', 'names', `${name}.js`)));
}

for (const extra of [
  '声调平仄相间收尾平声读来舒展收尾仄声干净利落',
  '名字声调平仄相间收尾平声读来舒展收尾仄声干净利落',
  '自定姓氏',
  '平仄',
]) strings.add(extra);

const corpus = [...strings].join('\n');
const neededChars = new Set();
for (const s of strings) for (const ch of s) if (HAN.test(ch)) neededChars.add(ch);


const chars = {};
for (const ch of [...neededChars].sort()) {
  if (!charDict.has(ch)) continue;
  const target = applyTwVariants(charDict.get(ch));
  if (target !== ch) chars[ch] = target;
}


delete chars['里'];

if (neededChars.has('钟')) chars['钟'] = '鐘';
const extraPhrases = {
  空里: '空裡',
};


const phrases = {};
for (const [key, value] of phraseDict) {
  if (key.length < 2) continue;
  if (!corpus.includes(key)) continue;
  phrases[key] = applyTwVariants(value);
}
for (const [key, value] of Object.entries(extraPhrases)) phrases[key] = value;


function runtimeConvert(text) {
  const keys = Object.keys(phrases);
  let out = '';
  let i = 0;
  while (i < text.length) {
    let matched = false;
    for (let len = Math.min(maxPhraseLen, text.length - i); len >= 2; len -= 1) {
      const chunk = text.slice(i, i + len);
      if (Object.prototype.hasOwnProperty.call(phrases, chunk)) {
        out += phrases[chunk];
        i += len;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const ch = text[i];
    out += Object.prototype.hasOwnProperty.call(chars, ch) ? chars[ch] : ch;
    i += 1;
  }
  return out;
}

let mismatches = 0;
let overridden = 0;


const loosen = (text) => text.replace(/[裡裏]/g, '里').replace(/鍾/g, '鐘');
for (const s of strings) {
  const expected = expectedConvert(s);
  const actual = runtimeConvert(s);
  if (expected !== actual) {
    if (loosen(expected) === loosen(actual)) {
      overridden += 1;
      continue;
    }
    mismatches += 1;
    if (mismatches <= 12) console.error('[mismatch]', JSON.stringify(s), '\n  expected:', expected, '\n  actual  :', actual);
  }
}
console.log(`intentional overrides applied: ${overridden}`);
if (mismatches) {
  console.error(`mismatches: ${mismatches} (runtime phrase table may be missing context)`);
  process.exit(1);
}


const nameOverrides = {
  范: '范', 
  于: '于', 
  余: '余', 
  钟: '鍾', 
  里: '里', 
  沈: '沈', 
  姜: '姜',
  曾: '曾',
};
const nameChars = { ...chars };
for (const [from, to] of Object.entries(nameOverrides)) {
  if (neededChars.has(from)) {
    if (to === from) delete nameChars[from];
    else nameChars[from] = to;
  }
}

const outFile = path.join(ROOT, 'shared', 'names', 'zh-hant.js');
const payload = {
  chars,
  nameChars,
  phrases,
  maxPhraseLen,
};
const js = `/* MoCoWord · 取名器 · 简体→繁体展示转换表（自动生成，勿手改）
 * 由 scripts/build-name-hant.js 从 OpenCC（https://github.com/BYVoid/OpenCC ，Apache-2.0）
 * 的 STCharacters / STPhrases 字典中抽取取名器字库实际用到的字与词组。
 * 仅用于界面展示时的字形转换，不改变字库原文。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InkNameHant = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  return ${JSON.stringify(payload)};
});
`;
fs.writeFileSync(outFile, js, 'utf8');
console.log(
  `wrote ${path.relative(ROOT, outFile)}: chars=${Object.keys(chars).length}, nameChars=${Object.keys(nameChars).length}, phrases=${Object.keys(phrases).length}, strings=${strings.size}, bytes=${Buffer.byteLength(js)}`
);
console.log('sample overrides:', Object.fromEntries(Object.keys(nameOverrides).map((k) => [k, charDict.get(k) || k])));
