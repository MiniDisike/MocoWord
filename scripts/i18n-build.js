'use strict';



const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
process.chdir(ROOT);

const LANGUAGES = JSON.parse(fs.readFileSync(path.join('locales', 'languages.json'), 'utf8'));
const TARGETS = LANGUAGES.filter((item) => item.code !== 'zh-CN').map((item) => ({
  code: item.code,
  tl: item.translateCode || item.code,
}));
const CACHE_FILE = path.join('locales', '_mt-cache.json');
const OVERRIDES_FILE = path.join('locales', 'overrides.json');
const SOURCE_FILE = path.join('locales', 'source-strings.json');
const BATCH_SIZE = 30;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function protect(text) {
  let s = String(text);
  s = s.replace(/\{(\d+)\}/g, (_m, n) => `[[P${n}]]`);
  s = s.replace(/CoMo Studio/g, '[[B2]]');
  s = s.replace(/COMO STUDIO/g, '[[B2]]');
  s = s.replace(/MoCoWord/g, '[[B0]]');
  s = s.replace(/CoMo/g, '[[B0]]');
  s = s.replace(/MoCoWord/g, '[[B1]]');
  return s;
}

function restore(text, code) {
  const brand = code === 'zh-TW' ? 'MoCoWord' : 'MoCoWord';
  return String(text)
    .replace(/\[\[\s*P\s*(\d+)\s*\]\]/gi, (_m, n) => `{${n}}`)
    .replace(/\[\[\s*B\s*2\s*\]\]/gi, 'MoCoWord')
    .replace(/\[\[\s*B\s*0\s*\]\]/gi, 'MoCoWord')
    .replace(/\[\[\s*B\s*1\s*\]\]/gi, brand);
}

function placeholderIndices(text) {
  const out = [];
  const re = /\{(\d+)\}/g;
  let m;
  while ((m = re.exec(String(text)))) out.push(Number(m[1]));
  return [...new Set(out)].sort((a, b) => a - b);
}

function rawHasPlaceholder(raw, idx) {
  return new RegExp(`\\[\\[\\s*P\\s*${idx}\\s*\\]\\]`, 'i').test(raw);
}

function rawHasBrand(raw) {
  return /\[\[\s*B\s*[012]\s*\]\]/i.test(raw);
}

async function translateBatch(items, tl, attempt = 0) {
  if (!items.length) return [];
  const body = new URLSearchParams();
  for (const item of items) body.append('q', item.protectedText);
  let res;
  try {
    res = await fetch(`https://translate.googleapis.com/translate_a/t?client=gtx&sl=zh-CN&tl=${encodeURIComponent(tl)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'user-agent': 'Mozilla/5.0 (CoMo i18n build)',
      },
      body,
    });
  } catch (err) {
    if (attempt < 4) {
      await sleep(800 * (attempt + 1));
      return translateBatch(items, tl, attempt + 1);
    }
    throw err;
  }
  if (!res.ok) {
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await sleep(1500 * (attempt + 1));
      return translateBatch(items, tl, attempt + 1);
    }
    throw new Error(`translate HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('unexpected translate response');
  if (data.length !== items.length) {
    if (items.length > 1) {
      const mid = Math.floor(items.length / 2);
      const a = await translateBatch(items.slice(0, mid), tl, attempt);
      const b = await translateBatch(items.slice(mid), tl, attempt);
      return [...a, ...b];
    }
    throw new Error(`translate count mismatch (${data.length} != ${items.length})`);
  }
  return data.map((value) => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
      
      if (typeof value[0] === 'string') return value[0];
    }
    return '';
  });
}

async function translateOne(text, tl) {
  const [out] = await translateBatch([{ protectedText: text }], tl);
  return out;
}

function isValidResult(key, raw, code) {
  if (!raw || !String(raw).trim()) return false;
  const needed = placeholderIndices(key);
  for (const idx of needed) {
    if (!rawHasPlaceholder(raw, idx)) return false;
  }
  if (key.includes('MoCoWord') && key !== 'MoCoWord' && !rawHasBrand(raw)) return false;
  
  
  if (code !== 'ja' && code !== 'zh-TW') {
    const restored = restore(raw, code);
    if (/[\u3400-\u9fff]/.test(restored)) return false;
  }
  return true;
}

async function translateLanguage(target, keys, cache, overrides) {
  const { code, tl } = target;
  const langCache = cache[code] || (cache[code] = {});
  const missing = [];
  for (const key of keys) {
    
    if (Object.prototype.hasOwnProperty.call(overrides, key)) continue;
    if (Object.prototype.hasOwnProperty.call(langCache, key) && typeof langCache[key] === 'string' && langCache[key]) continue;
    missing.push(key);
  }
  console.log(`[${code}] cached=${keys.length - missing.length} missing=${missing.length}`);
  let done = 0;
  let failed = 0;
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const batchKeys = missing.slice(i, i + BATCH_SIZE);
    const batchItems = batchKeys.map((key) => ({ key, protectedText: protect(key) }));
    let raws = [];
    try {
      raws = await translateBatch(batchItems, tl);
    } catch (err) {
      console.warn(`[${code}] batch failed (${err.message}), retrying individually`);
      raws = new Array(batchKeys.length).fill('');
    }
    for (let j = 0; j < batchKeys.length; j += 1) {
      const key = batchKeys[j];
      let raw = raws[j] || '';
      
      if (key === 'MoCoWord') {
        langCache[key] = code === 'zh-TW' ? 'MoCoWord' : 'CoMo';
        done += 1;
        continue;
      }
      if (!isValidResult(key, raw, code)) {
        
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            raw = await translateOne(protect(key), tl);
          } catch (_) {
            raw = '';
          }
          if (isValidResult(key, raw, code)) break;
        }
      }
      if (isValidResult(key, raw, code)) {
        langCache[key] = restore(raw, code).replace(/\s+/g, ' ').trim();
        done += 1;
      } else {
        failed += 1;
        
        langCache[key] = '';
      }
      if ((done + failed) % 200 === 0) {
        fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
        console.log(`[${code}] progress ${done + failed}/${missing.length}`);
      }
    }
    await sleep(120);
  }
  console.log(`[${code}] done=${done} failed=${failed}`);
  return { failed };
}

function buildBundle(locales) {
  const bundle = {};
  for (const [code, dict] of Object.entries(locales)) {
    if (code === 'zh-CN') continue;
    bundle[code] = dict;
  }
  return bundle;
}

async function main() {
  const bundleOnly = process.argv.includes('--bundle-only');
  if (bundleOnly) {
    const existing = {};
    for (const item of LANGUAGES) {
      if (item.code === 'zh-CN') continue;
      existing[item.code] = loadJson(path.join('locales', `${item.code}.json`), {});
    }
    const js = `window.__COMO_LOCALES_META__ = ${JSON.stringify(LANGUAGES)};\nwindow.__COMO_LOCALES__ = ${JSON.stringify(existing)};\n`;
    fs.writeFileSync(path.join('locales', 'locales.js'), js, 'utf8');
    console.log('rebuilt locales.js from existing catalogs:', Object.keys(existing).length, 'languages');
    return;
  }
  if (!process.argv.includes('--no-extract')) {
    execFileSync(process.execPath, [path.join('scripts', 'i18n-extract.js')], { stdio: 'inherit' });
  }
  const source = loadJson(SOURCE_FILE, null);
  if (!source || !Array.isArray(source.entries)) throw new Error('缺少 locales/source-strings.json，请先运行 scripts/i18n-extract.js');
  const keys = source.entries.map((entry) => entry.key);
  console.log(`source keys: ${keys.length}`);

  let only = null;
  const localeArg = process.argv.find((arg) => arg.startsWith('--locale='));
  if (localeArg) only = new Set(localeArg.slice('--locale='.length).split(',').map((s) => s.trim()).filter(Boolean));

  const cache = loadJson(CACHE_FILE, {});
  const overrides = loadJson(OVERRIDES_FILE, {});
  const targets = TARGETS.filter((t) => !only || only.has(t.code));

  const queue = [...targets];
  const failures = {};
  const workerCount = Math.min(3, queue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (queue.length) {
        const target = queue.shift();
        try {
          const result = await translateLanguage(target, keys, cache, overrides[target.code] || {});
          failures[target.code] = result.failed;
        } catch (err) {
          console.error(`[${target.code}] failed: ${err.message}`);
          failures[target.code] = keys.length;
        }
      }
    })
  );
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');

  
  const enDict = {};
  for (const key of keys) {
    const raw = cache.en && cache.en[key] ? cache.en[key] : '';
    enDict[key] = raw || key;
  }
  const locales = { 'zh-CN': Object.fromEntries(keys.map((key) => [key, key])) };
  for (const target of TARGETS) {
    const code = target.code;
    
    if (only && !only.has(code)) {
      const existing = loadJson(path.join('locales', `${code}.json`), null);
      if (existing) {
        locales[code] = existing;
        continue;
      }
    }
    const dict = { ...loadJson(path.join('locales', `${code}.json`), {}) };
    const codeCache = cache[code] || {};
    const codeOverrides = overrides[code] || {};
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(codeOverrides, key)) {
        dict[key] = codeOverrides[key];
        continue;
      }
      let value = codeCache[key] || '';
      if (!value) value = code === 'en' ? key : enDict[key] || key;
      dict[key] = value;
    }
    locales[code] = dict;
  }
  fs.mkdirSync('locales', { recursive: true });
  for (const [code, dict] of Object.entries(locales)) {
    fs.writeFileSync(path.join('locales', `${code}.json`), JSON.stringify(dict), 'utf8');
  }
  const bundle = buildBundle(locales);
  const js = `window.__COMO_LOCALES_META__ = ${JSON.stringify(LANGUAGES)};\nwindow.__COMO_LOCALES__ = ${JSON.stringify(bundle)};\n`;
  fs.writeFileSync(path.join('locales', 'locales.js'), js, 'utf8');
  const report = {
    generatedAt: new Date().toISOString(),
    keys: keys.length,
    failures,
    files: Object.fromEntries(Object.entries(locales).map(([code, dict]) => [code, Object.keys(dict).length])),
    bundleBytes: Buffer.byteLength(js),
  };
  fs.writeFileSync(path.join('locales', '_build-report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('built locales:', report.files);
  console.log('bundle bytes:', report.bundleBytes, 'failures:', failures);
  if (Object.values(failures).some((n) => n > 0)) {
    console.log('some entries failed; they fall back to English/source. Check locales/_build-report.json and overrides.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
