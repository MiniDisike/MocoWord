'use strict';


const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const TARGETS = ['zh-TW', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'ru', 'it'];
const MT_TARGETS = TARGETS.filter((c) => c !== 'en' && c !== 'zh-TW');
const EN_FILE = path.join('locales', 'overrides-en.json');
const MANUAL_FILE = path.join('locales', 'overrides-manual.json');
const CACHE_FILE = path.join('locales', '_override-mt-cache.json');
const OUT_FILE = path.join('locales', 'overrides.json');
const SOURCE_FILE = path.join('locales', 'source-strings.json');
const RAW_MT_FILE = path.join('locales', '_mt-cache.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function protectEn(text) {
  let s = String(text);
  s = s.replace(/\{(\d+)\}/g, (_m, n) => `[[P${n}]]`);
  s = s.replace(/CoMo Studio/g, '[[C2]]');
  s = s.replace(/MoCoWord/g, '[[C1]]');
  s = s.replace(/CoMo/g, '[[C1]]');
  return s;
}

function restoreEn(text) {
  return String(text)
    .replace(/\[\[\s*P\s*(\d+)\s*\]\]/gi, (_m, n) => `{${n}}`)
    .replace(/\[\[\s*C\s*2\s*\]\]/gi, 'MoCoWord')
    .replace(/\[\[\s*C\s*1\s*\]\]/gi, 'MoCoWord');
}

function placeholders(text) {
  const out = [];
  const re = /\{(\d+)\}/g;
  let m;
  while ((m = re.exec(String(text)))) out.push(m[1]);
  return [...new Set(out)];
}

function valid(key, raw, code) {
  if (!raw || !raw.trim()) return false;
  if (!placeholders(key).every((idx) => new RegExp(`\\[\\[\\s*P\\s*${idx}\\s*\\]\\]`, 'i').test(raw))) return false;
  if (code && code !== 'ja' && code !== 'zh-TW') {
    const restored = restoreEn(raw);
    if (/[\u3400-\u9fff]/.test(restored)) return false;
  }
  return true;
}

async function translateBatch(items, tl, attempt = 0) {
  const body = new URLSearchParams();
  for (const item of items) body.append('q', item.protectedText);
  let res;
  try {
    res = await fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=en&tl=${encodeURIComponent(tl)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'user-agent': 'Mozilla/5.0 (CoMo i18n build)' },
      body,
    });
  } catch (err) {
    if (attempt < 4) {
      await sleep(700 * (attempt + 1));
      return translateBatch(items, tl, attempt + 1);
    }
    throw err;
  }
  if (!res.ok) {
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await sleep(1500 * (attempt + 1));
      return translateBatch(items, tl, attempt + 1);
    }
    throw new Error('HTTP ' + res.status);
  }
  const data = await res.json();
  if (!Array.isArray(data) || data.length !== items.length) throw new Error('bad batch response');
  return data.map((x) => (typeof x === 'string' ? x : Array.isArray(x) ? x[0] || '' : ''));
}

async function main() {
  const source = loadJson(SOURCE_FILE, null);
  if (!source) throw new Error('missing locales/source-strings.json');
  const validKeys = new Set(source.entries.map((e) => e.key));
  const enOverrides = loadJson(EN_FILE, {});
  const manual = loadJson(MANUAL_FILE, {});
  const cache = loadJson(CACHE_FILE, {});
  const rawCache = loadJson(RAW_MT_FILE, {});

  
  const rawText = fs.readFileSync(EN_FILE, 'utf8');
  const seen = new Set();
  const dups = new Set();
  for (const m of rawText.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)) {
    let k;
    try {
      k = JSON.parse(`"${m[1]}"`);
    } catch (_) {
      k = m[1];
    }
    if (seen.has(k)) dups.add(k);
    seen.add(k);
  }
  if (dups.size) console.warn('duplicate keys in overrides-en.json (last wins):', [...dups]);

  const unknown = Object.keys(enOverrides).filter((k) => !validKeys.has(k));
  if (unknown.length) console.warn('overrides-en keys not found in source-strings:', unknown);

  const overrides = {};
  
  const fixedAll = { 墨: '墨' };
  const brandByLocale = (code) => (code === 'zh-TW' ? 'MoCoWord' : 'MoCoWord');
  const fixedBrandKeys = ['MoCoWord', '墨Co导出', '墨Co · 离线电子书'];

  
  
  overrides.en = {};
  for (const [k, v] of Object.entries(enOverrides)) {
    overrides.en[k] = v;
  }
  overrides.en['MoCoWord'] = 'MoCoWord';

  
  const tw = {};
  for (const k of fixedBrandKeys) {
    if (!validKeys.has(k)) continue;
    if (k === 'MoCoWord') tw[k] = 'MoCoWord';
    else if (k === '墨Co导出') tw[k] = 'MoCoWord匯出';
    else tw[k] = 'MoCoWord · 離線電子書';
  }
  if (validKeys.has('墨')) tw['墨'] = '墨';
  overrides['zh-TW'] = { ...fixedAll, ...tw, ...(manual['zh-TW'] || {}) };

  const keysToTranslate = Object.keys(enOverrides).filter((k) => k !== '墨');
  for (const code of MT_TARGETS) {
    const langCache = cache[code] || (cache[code] = {});
    const need = keysToTranslate.filter((k) => !Object.prototype.hasOwnProperty.call(langCache, k));
    console.log(`[overrides ${code}] cached=${keysToTranslate.length - need.length} missing=${need.length}`);
    for (let i = 0; i < need.length; i += 25) {
      const batchKeys = need.slice(i, i + 25);
      const items = batchKeys.map((k) => ({ key: k, protectedText: protectEn(enOverrides[k]) }));
      let raws;
      try {
        raws = await translateBatch(items, code);
      } catch (err) {
        raws = new Array(batchKeys.length).fill('');
      }
      for (let j = 0; j < batchKeys.length; j += 1) {
        const key = batchKeys[j];
        let raw = raws[j] || '';
        if (!valid(key, raw, code)) {
          try {
            const single = await translateBatch([{ protectedText: protectEn(enOverrides[key]) }], code);
            raw = single[0] || '';
          } catch (_) {
            raw = '';
          }
        }
        langCache[key] = valid(key, raw, code) ? restoreEn(raw).replace(/\s+/g, ' ').trim() : enOverrides[key];
      }
      await sleep(100);
    }
    const dict = {
      ...fixedAll,
      MoCoWord: brandByLocale(code),
      '墨Co导出': code === 'zh-TW' ? 'MoCoWord匯出' : 'Exported by MoCoWord',
      '墨Co · 离线电子书': code === 'zh-TW' ? 'MoCoWord · 離線電子書' : 'MoCoWord · Offline eBook',
    };
    for (const k of keysToTranslate) {
      if (k === 'MoCoWord' || k === '墨Co导出' || k === '墨Co · 离线电子书') continue;
      const v = langCache[k];
      if (v) dict[k] = v;
    }
    overrides[code] = { ...dict, ...(manual[code] || {}) };
  }
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
  fs.writeFileSync(OUT_FILE, JSON.stringify(overrides, null, 2), 'utf8');
  console.log('wrote', OUT_FILE, 'locales:', Object.keys(overrides).map((c) => `${c}:${Object.keys(overrides[c]).length}`).join(' '));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
