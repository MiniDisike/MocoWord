'use strict';



const fs = require('fs');
const path = require('path');

const DICT_DIR = path.join(__dirname, '..');
const HAN_WORD = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/;
const ALLOWED_TAGS = new Set([
  '古语', '文言', '书面', '口语', '雅词', '雅称', '比喻', '敬辞', '谦辞', '贬义', '褒义', '方言',
  '粤语', '吴语', '湘语', '闽南语', '客家话', '赣语', '西南官话', '东北话', '北京话',
  '中原官话', '江淮官话', '兰银官话', '晋语', '北方话',
]);
const DIALECT_TAGS = new Set([
  '方言', '粤语', '吴语', '湘语', '闽南语', '客家话', '赣语', '西南官话', '东北话',
  '北京话', '中原官话', '江淮官话', '兰银官话', '晋语', '北方话',
]);
const ARCHAIC_TAGS = new Set(['古语', '文言']);

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(DICT_DIR, file), 'utf8'));
}

function main() {
  const errors = [];
  const extra = readJson('zh-extra.json');
  const supplement = readJson('zh-close-supplement.json');

  const stats = {
    entries: 0,
    close: 0,
    near: 0,
    idioms: 0,
    senses: 0,
    multiSenseEntries: 0,
    entriesWithNear: 0,
    dialectRelations: 0,
    archaicRelations: 0,
    taggedRelations: 0,
    dialectEntries: 0,
    noteRelations: 0,
    supplementEntries: 0,
    supplementClose: 0,
  };
  const tagCounts = {};
  const entryErrors = [];

  for (const [head, raw] of Object.entries(extra)) {
    stats.entries += 1;
    const fail = (message) => entryErrors.push(`${head}: ${message}`);
    if (!HAN_WORD.test(head) || [...head].length > 8) fail('词头必须是 1–8 个汉字');
    if (!raw || typeof raw !== 'object') {
      fail('条目不是对象');
      continue;
    }
    const senses = Array.isArray(raw.senses) && raw.senses.length ? raw.senses : [raw];
    if (senses.length > 1) stats.multiSenseEntries += 1;
    const seen = new Set([head]);
    let hasNear = false;
    let hasDialect = false;
    let closeInEntry = 0;
    for (const [senseIndex, sense] of senses.entries()) {
      stats.senses += 1;
      if (!sense || typeof sense !== 'object') {
        fail(`义项 ${senseIndex + 1} 不是对象`);
        continue;
      }
      if (sense.gloss !== undefined && typeof sense.gloss !== 'string') fail('gloss 必须是字符串');
      for (const [field, tier] of [
        ['synonyms', 'close'],
        ['near', 'near'],
      ]) {
        const list = sense[field] === undefined ? [] : sense[field];
        if (!Array.isArray(list)) {
          fail(`${field} 必须是数组`);
          continue;
        }
        for (const item of list) {
          const isObject = item && typeof item === 'object';
          const text = String(isObject ? item.text || '' : item || '').trim();
          if (!text) {
            fail(`${field} 含空词项`);
            continue;
          }
          if (!HAN_WORD.test(text) || [...text].length > 8) fail(`词项不是 1–8 个汉字：${text}`);
          if (text === head) fail(`出现查询词本身：${text}`);
          if (seen.has(text)) fail(`同一词条内重复词项：${text}`);
          seen.add(text);
          const tags = isObject && Array.isArray(item.tags) ? item.tags : [];
          if (isObject && item.tags !== undefined && !Array.isArray(item.tags)) fail(`${text}: tags 必须是数组`);
          for (const tag of tags) {
            if (!ALLOWED_TAGS.has(tag)) fail(`${text}: 未登记的标签 ${tag}`);
          }
          const note = isObject ? String(item.note || '').trim() : '';
          if (tier === 'near' && !note) fail(`相近词缺少用法提示：${text}`);
          if (tags.some((tag) => DIALECT_TAGS.has(tag))) {
            stats.dialectRelations += 1;
            hasDialect = true;
          }
          if (tags.some((tag) => ARCHAIC_TAGS.has(tag))) stats.archaicRelations += 1;
          if (tags.length) stats.taggedRelations += 1;
          for (const tag of tags) tagCounts[tag] = (tagCounts[tag] || 0) + 1;
          if (note) stats.noteRelations += 1;
          if (tier === 'close') {
            stats.close += 1;
            closeInEntry += 1;
          } else {
            stats.near += 1;
            hasNear = true;
          }
        }
      }
    }
    if (!hasNear) {
      
      if (closeInEntry < 2) fail('既没有相近词，贴切近义也不足 2 条');
    } else {
      stats.entriesWithNear += 1;
    }
    if (hasDialect) stats.dialectEntries += 1;
    if (raw.idioms !== null && !Array.isArray(raw.idioms)) fail('idioms 必须是数组或 null');
    if (Array.isArray(raw.idioms)) {
      const idiomSeen = new Set();
      for (const idiom of raw.idioms) {
        const text = String(idiom || '').trim();
        if (!text || !HAN_WORD.test(text)) fail(`成语必须是汉字：${text}`);
        if (idiomSeen.has(text)) fail(`成语重复：${text}`);
        idiomSeen.add(text);
        stats.idioms += 1;
      }
    }
  }

  if (!supplement || typeof supplement !== 'object' || Array.isArray(supplement)) {
    errors.push('zh-close-supplement.json: 必须是对象');
  } else {
    for (const [head, list] of Object.entries(supplement)) {
      stats.supplementEntries += 1;
      const fail = (message) => entryErrors.push(`${head}: ${message}`);
      if (!HAN_WORD.test(head) || [...head].length > 8) fail('补全词头必须是 1–8 个汉字');
      if (extra[head]) fail('补全词头不应重复出现在 zh-extra.json');
      if (!Array.isArray(list)) {
        fail('补全词项必须是数组');
        continue;
      }
      if (list.length < 2 || list.length > 10) fail('补全词项数量应为 2–10');
      const seen = new Set([head]);
      for (const item of list) {
        const text = String(item || '').trim();
        if (!text || !HAN_WORD.test(text) || [...text].length > 8) {
          fail(`补全词项不是 1–8 个汉字：${text}`);
          continue;
        }
        if (seen.has(text)) fail(`补全词项重复或包含词头：${text}`);
        seen.add(text);
        stats.supplementClose += 1;
      }
    }
  }

  
  const minimums = [
    ['entries', 1233],
    ['close', 6013],
    ['near', 3517],
    ['entriesWithNear', 728],
    ['multiSenseEntries', 31],
    ['dialectRelations', 174],
    ['archaicRelations', 689],
    ['idioms', 3166],
    ['supplementEntries', 2087],
    ['supplementClose', 8659],
  ];
  for (const [key, min] of minimums) {
    if (stats[key] < min) errors.push(`规模不足：${key}=${stats[key]}，最低要求 ${min}`);
  }

  const tagSummary = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([tag, count]) => `${tag}:${count}`)
    .join(' ');
  console.log('MoCoWord近义词 · 精选层校验');
  console.log(
    `词条 ${stats.entries}（含相近词 ${stats.entriesWithNear}，多义项 ${stats.multiSenseEntries}，方言相关 ${stats.dialectEntries}）`
  );
  console.log(
    `贴切近义 ${stats.close} · 相近词 ${stats.near} · 成语/四字格 ${stats.idioms} · 带标签词项 ${stats.taggedRelations} · 带提示 ${stats.noteRelations}`
  );
  console.log(`方言标签词项 ${stats.dialectRelations} · 古语/文言标签词项 ${stats.archaicRelations}`);
  console.log(`精选补全 ${stats.supplementEntries} 词头 · ${stats.supplementClose} 条贴切近义`);
  console.log(`标签分布：${tagSummary}`);
  if (errors.length) console.error('全局错误：\n' + errors.map((e) => ' - ' + e).join('\n'));
  if (entryErrors.length) {
    console.error(`条目错误（${entryErrors.length}）：\n` + entryErrors.slice(0, 50).map((e) => ' - ' + e).join('\n'));
    if (entryErrors.length > 50) console.error(`… 以及另外 ${entryErrors.length - 50} 条`);
  }
  if (errors.length || entryErrors.length) process.exit(1);
  console.log('VALIDATION PASSED');
}

main();
