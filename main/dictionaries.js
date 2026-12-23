'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { cleanWord, getLexiconInfo } = require('./thesaurus');

const BUILTIN_ID = 'cemo-zh';
const BUILTIN_NAME = '墨Co近义词词典';

function computeBuiltinStats() {
  const fallback = {
    entryCount: 2667,
    relationCount: 10644,
    nearCount: 9383,
    idiomCount: 3669,
  };
  try {
    const extra = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'resources', 'dict', 'zh-extra.json'), 'utf8')
    );
    const stats = { entryCount: 0, relationCount: 0, nearCount: 0, idiomCount: 0 };
    for (const value of Object.values(extra || {})) {
      stats.entryCount += 1;
      const senses = Array.isArray(value?.senses) && value.senses.length ? value.senses : [value];
      for (const sense of senses) {
        stats.relationCount += Array.isArray(sense?.synonyms) ? sense.synonyms.length : 0;
        stats.nearCount += Array.isArray(sense?.near) ? sense.near.length : 0;
      }
      if (Array.isArray(value?.idioms)) stats.idiomCount += value.idioms.length;
    }
    return stats.entryCount ? stats : fallback;
  } catch (_) {
    return fallback;
  }
}

const BUILTIN_STATS = computeBuiltinStats();

const BUILTIN = {
  id: BUILTIN_ID,
  name: BUILTIN_NAME,
  language: 'zh',
  version: '2.1',
  builtin: true,
  author: 'cocovs',
  license: '墨Co近义词词典由 cocovs 制作；词林 Apache-2.0；成语 MIT；jieba 词频 MIT',
  description: `cocovs 制作：${BUILTIN_STATS.entryCount} 个常用/文学/古语/方言词条，${BUILTIN_STATS.relationCount} 条贴切近义、${BUILTIN_STATS.nearCount} 条相近词与 ${BUILTIN_STATS.idiomCount} 条成语/四字格。`,
  entryCount: BUILTIN_STATS.entryCount,
  curatedEntryCount: BUILTIN_STATS.entryCount,
  derivedEntryCount: 0,
  relationCount: BUILTIN_STATS.relationCount,
  nearCount: BUILTIN_STATS.nearCount,
  idiomCount: BUILTIN_STATS.idiomCount,
};

function makeManager(userDataDir) {
  const dir = path.join(userDataDir, 'dictionaries');
  let cache = null;

  async function ensureDir() {
    await fsp.mkdir(dir, { recursive: true });
  }

  function normalizePack(input, fallbackName = '外部词库') {
    const src = input && typeof input === 'object' ? input : {};
    const name = String(src.name || fallbackName).trim().slice(0, 80) || fallbackName;
    const language = ['zh', 'en'].includes(src.language) ? src.language : 'zh';
    const entries = {};
    let relationCount = 0;
    let nearCount = 0;
    let idiomCount = 0;
    const rawEntries = src.entries && typeof src.entries === 'object' ? src.entries : src;
    if (!rawEntries || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) {
      throw new Error('词库缺少 entries 对象');
    }
    let count = 0;
    for (const [rawWord, rawValue] of Object.entries(rawEntries)) {
      if (++count > 200000) throw new Error('词库条目超过 200,000');
      if (['format', 'version', 'name', 'language', 'author', 'license', 'description'].includes(rawWord)) {
        continue;
      }
      const word = cleanWord(rawWord);
      if (!word) continue;
      const value = rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) ? rawValue : { synonyms: rawValue };
      const synonyms = Array.isArray(value.synonyms) ? value.synonyms : [];
      const normalizedSynonyms = [
        ...new Set(
          synonyms
            .map((item) => String(item || '').trim())
            .filter((item) => item && item !== word)
            .map((item) => item.slice(0, 80))
            .slice(0, 50)
        ),
      ];
      const nearSeen = new Set(normalizedSynonyms);
      const rawNear = Array.isArray(value.near) ? value.near : [];
      const normalizedNear = [];
      for (const rawItem of rawNear) {
        const isObject = rawItem && typeof rawItem === 'object';
        const text = String(isObject ? rawItem.text || '' : rawItem || '').trim().slice(0, 80);
        if (!text || text === word || nearSeen.has(text)) continue;
        nearSeen.add(text);
        const entry = { text };
        if (isObject && Array.isArray(rawItem.tags)) {
          const tags = [...new Set(rawItem.tags.map((tag) => String(tag || '').trim().slice(0, 20)).filter(Boolean))].slice(0, 6);
          if (tags.length) entry.tags = tags;
        }
        if (isObject && rawItem.note) entry.note = String(rawItem.note).slice(0, 300);
        normalizedNear.push(entry);
        if (normalizedNear.length >= 50) break;
      }
      const idioms = Array.isArray(value.idioms) ? value.idioms : [];
      const normalizedIdioms = idioms
        .map((item) => {
          if (typeof item === 'string') return { text: item.trim().slice(0, 80), explanation: '', pinyin: '' };
          if (!item || typeof item !== 'object') return null;
          const text = String(item.text || '').trim().slice(0, 80);
          if (!text) return null;
          return {
            text,
            explanation: String(item.explanation || '').slice(0, 500),
            pinyin: String(item.pinyin || '').slice(0, 100),
          };
        })
        .filter(Boolean)
        .slice(0, 20);
      if (!normalizedSynonyms.length && !normalizedNear.length && !normalizedIdioms.length) continue;
      entries[word] = { synonyms: normalizedSynonyms, near: normalizedNear, idioms: normalizedIdioms };
      relationCount += normalizedSynonyms.length;
      nearCount += normalizedNear.length;
      idiomCount += normalizedIdioms.length;
    }
    if (!Object.keys(entries).length) throw new Error('词库里没有有效条目');
    return {
      format: 'cemo-thesaurus-pack',
      version: 1,
      id: String(src.id || '').trim() || `user_${Date.now().toString(36)}`,
      name,
      language,
      author: String(src.author || '').slice(0, 80),
      license: String(src.license || '').slice(0, 200),
      description: String(src.description || '').slice(0, 500),
      builtin: false,
      entryCount: Object.keys(entries).length,
      relationCount,
      nearCount,
      idiomCount,
      importedAt: new Date().toISOString(),
      entries,
    };
  }

  function parseCsv(text, fallbackName) {
    const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
    const entries = {};
    let relationCount = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const cells = line.split(',').map((cell) => cell.trim()).filter(Boolean);
      if (!cells.length) continue;
      if (i === 0 && /^(词|词语|word|近义词)/i.test(cells[0])) continue;
      const word = cleanWord(cells.shift());
      if (!word) continue;
      const synonyms = [...new Set(cells.filter((cell) => cell && cell !== word))].slice(0, 50);
      if (!synonyms.length) continue;
      entries[word] = { synonyms, idioms: [] };
      relationCount += synonyms.length;
      if (Object.keys(entries).length > 200000) throw new Error('词库条目超过 200,000');
    }
    if (!Object.keys(entries).length) throw new Error('CSV 中没有有效词条');
    return normalizePack(
      {
        name: fallbackName,
        language: 'zh',
        entries,
        relationCount,
      },
      fallbackName
    );
  }

  async function importFromFile(filePath) {
    const stat = await fsp.stat(filePath);
    if (stat.size > 50 * 1024 * 1024) throw new Error('词库文件超过 50MB');
    const text = await fsp.readFile(filePath, 'utf8');
    const fallbackName = path.basename(filePath).replace(/\.[^.]+$/, '');
    let input;
    let pack;
    try {
      input = JSON.parse(text);
      pack = normalizePack(input, fallbackName);
    } catch (err) {
      if (/JSON|Unexpected|property name|词库/.test(err.message) && !/无有效/.test(err.message)) {
        
        try {
          pack = parseCsv(text, fallbackName);
        } catch (csvErr) {
          throw new Error(`无法识别词库格式：${err.message}；CSV：${csvErr.message}`);
        }
      } else {
        throw err;
      }
    }
    pack.id = `user_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    await ensureDir();
    await fsp.writeFile(path.join(dir, `${pack.id}.json`), JSON.stringify(pack), 'utf8');
    cache = null;
    return pack;
  }

  async function listPacks() {
    if (cache) return cache;
    await ensureDir();
    const packs = [{ ...BUILTIN }];
    
    try {
      const info = await getLexiconInfo();
      packs[0] = {
        ...packs[0],
        entryCount: info.totalWords,
        curatedEntryCount: info.curatedEntries,
        derivedEntryCount: info.derivedEntries,
        relationCount: info.curatedClose,
        nearCount: info.curatedNear,
        idiomCount: info.curatedIdioms,
        derivedCloseCount: info.derivedClose,
        derivedNearCount: info.derivedNear,
        supplementedEntryCount: info.supplementedEntries,
        supplementedCloseCount: info.supplementedClose,
      };
    } catch (_) {
      
    }
    for (const file of await fsp.readdir(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const pack = JSON.parse(await fsp.readFile(path.join(dir, file), 'utf8'));
        if (pack && pack.id) {
          const { entries, ...meta } = pack;
          packs.push({ ...meta, builtin: false, entryCount: meta.entryCount || Object.keys(entries || {}).length });
        }
      } catch (_) {
        
      }
    }
    cache = packs;
    return packs;
  }

  async function getPack(id) {
    if (!id || id === BUILTIN.id) return null;
    const packs = await listPacks();
    const meta = packs.find((pack) => pack.id === id);
    if (!meta) return null;
    try {
      const pack = JSON.parse(await fsp.readFile(path.join(dir, `${id}.json`), 'utf8'));
      return pack;
    } catch (_) {
      return null;
    }
  }

  async function removePack(id) {
    if (!id || id === BUILTIN.id) throw new Error('内置词库不可删除');
    const file = path.join(dir, `${id}.json`);
    try {
      await fsp.unlink(file);
    } catch (_) {
      throw new Error('词库文件不存在');
    }
    cache = null;
    return true;
  }

  function lookupExternal(rawWord, pack) {
    const started = Date.now();
    const word = cleanWord(rawWord);
    const packMeta = pack ? { id: pack.id, name: pack.name, author: pack.author || '' } : null;
    if (!pack || !pack.entries) {
      return { word, language: 'unknown', synonyms: [], groups: [], idioms: [], sources: [], pack: packMeta, elapsed: 0 };
    }
    const entry = pack.entries[word];
    if (!entry) {
      return {
        word,
        language: pack.language || 'zh',
        synonyms: [],
        groups: [],
        idioms: [],
        sources: [pack.name],
        pack: packMeta,
        notFound: true,
        elapsed: Date.now() - started,
      };
    }
    const close = [];
    const near = [];
    for (const [index, raw] of (entry.synonyms || []).entries()) {
      const isObject = raw && typeof raw === 'object';
      const text = String(isObject ? raw.text || '' : raw || '').trim();
      if (!text || text === word) continue;
      const item = { text, source: pack.name, score: 200 - index, tier: 'close' };
      if (isObject && Array.isArray(raw.tags) && raw.tags.length) item.tags = raw.tags.map(String);
      if (isObject && raw.note) item.note = String(raw.note);
      close.push(item);
    }
    for (const [index, raw] of (entry.near || []).entries()) {
      const isObject = raw && typeof raw === 'object';
      const text = String(isObject ? raw.text || '' : raw || '').trim();
      if (!text || text === word || close.some((item) => item.text === text)) continue;
      const item = { text, source: pack.name, score: 140 - index, tier: 'near' };
      if (isObject && Array.isArray(raw.tags) && raw.tags.length) item.tags = raw.tags.map(String);
      if (isObject && raw.note) item.note = String(raw.note);
      near.push(item);
    }
    const items = [...close, ...near];
    return {
      word,
      language: pack.language || 'zh',
      synonyms: items,
      groups: items.length
        ? [{ gloss: entry.gloss || '', pos: '', synonyms: close, near, items }]
        : [],
      stats: { close: close.length, near: near.length, reverse: 0 },
      idioms: (entry.idioms || [])
        .filter((item) => item && item.text)
        .map((item, index) => ({
          text: item.text,
          pinyin: item.pinyin || '',
          explanation: item.explanation || '',
          source: pack.name,
          score: 150 - index,
        })),
      sources: [pack.name],
      pack: packMeta,
      lexicon: { name: pack.name, author: pack.author || '' },
      elapsed: Date.now() - started,
    };
  }

  return { builtin: BUILTIN, listPacks, getPack, importFromFile, removePack, lookupExternal };
}

module.exports = { makeManager, BUILTIN };
