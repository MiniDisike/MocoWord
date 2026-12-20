'use strict';



const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const EXTRA_PATH = path.join(DIR, '..', 'zh-extra.json');
const PATCH_DIR = path.join(DIR, '_expand-20261216');
const HAN = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/;
const ALLOWED_TAGS = new Set([
  '古语', '文言', '书面', '口语', '雅词', '雅称', '比喻', '敬辞', '谦辞', '贬义', '褒义', '方言',
  '粤语', '吴语', '湘语', '闽南语', '客家话', '赣语', '西南官话', '东北话', '北京话',
  '中原官话', '江淮官话', '兰银官话', '晋语', '北方话',
]);
const DIALECT_TAGS = new Set([
  '方言', '粤语', '吴语', '湘语', '闽南语', '客家话', '赣语', '西南官话', '东北话',
  '北京话', '中原官话', '江淮官话', '兰银官话', '晋语', '北方话',
]);
const SHIELDED = new Set([
  '日逼', '日批', '肏', '肏逼', '操逼', '操你妈', '鸡巴', '鸡吧', '傻逼', '傻屄', '煞笔',
]);
const MAX_CLOSE = 8;
const MAX_NEAR = 8;
const MAX_IDIOMS = 6;

const report = { addedClose: 0, addedNear: 0, addedIdioms: 0, newHeads: 0, rejected: [] };

function reject(where, reason) {
  report.rejected.push(`${where}: ${reason}`);
}

function textOf(item) {
  return typeof item === 'string' ? item : item && item.text;
}

function sensesOf(entry) {
  if (Array.isArray(entry.senses) && entry.senses.length) return entry.senses;
  if (!entry.senses) {
    entry.senses = [{
      gloss: entry.gloss || '',
      synonyms: entry.synonyms || [],
      near: entry.near || [],
    }];
    delete entry.synonyms;
    delete entry.near;
    delete entry.gloss;
  }
  return entry.senses;
}

function normalizeItem(raw, where, { requireNote }) {
  const text = String(textOf(raw) || '').trim();
  if (!text || !HAN.test(text) || [...text].length > 8) {
    reject(where, `不是 1–8 个汉字：${text}`);
    return null;
  }
  if (SHIELDED.has(text)) {
    reject(where, `粗俗词不收入建议：${text}`);
    return null;
  }
  const tags = [];
  const rawTags = raw && typeof raw === 'object' && Array.isArray(raw.tags) ? raw.tags : [];
  for (const tag of rawTags) {
    const name = String(tag || '').trim();
    if (!ALLOWED_TAGS.has(name)) {
      reject(where, `未知标签 ${name}`);
      continue;
    }
    if (!tags.includes(name)) tags.push(name);
  }
  if (tags.some((tag) => DIALECT_TAGS.has(tag) && tag !== '方言') && !tags.includes('方言')) {
    tags.unshift('方言');
  }
  const note = raw && typeof raw === 'object' ? String(raw.note || '').trim() : '';
  if (requireNote && [...note].length < 8) {
    reject(where, `相近词缺少用法提示：${text}`);
    return null;
  }
  const item = { text };
  if (tags.length) item.tags = tags;
  if (note) item.note = note;
  return item;
}

function applySense(entry, sensePatch, head, index) {
  const senses = sensesOf(entry);
  const sense = senses[index];
  if (!sense) {
    reject(head, `没有义项 ${index}`);
    return;
  }
  const seen = new Set([head]);
  for (const item of sense.synonyms || []) seen.add(textOf(item));
  for (const item of sense.near || []) seen.add(textOf(item));
  sense.synonyms = sense.synonyms || [];
  sense.near = sense.near || [];
  for (const raw of sensePatch.addSynonyms || []) {
    if (sense.synonyms.length >= MAX_CLOSE) break;
    const item = normalizeItem(raw, `${head}#${index}/贴切`, { requireNote: false });
    if (!item || seen.has(item.text)) continue;
    seen.add(item.text);
    sense.synonyms.push(item);
    report.addedClose += 1;
  }
  for (const raw of sensePatch.addNear || []) {
    if (sense.near.length >= MAX_NEAR) break;
    const item = normalizeItem(raw, `${head}#${index}/相近`, { requireNote: true });
    if (!item || seen.has(item.text)) continue;
    seen.add(item.text);
    sense.near.push(item);
    report.addedNear += 1;
  }
}

function applyIdioms(entry, patch, head) {
  if (entry.idioms === null) return;
  if (!Array.isArray(patch.addIdioms) || !patch.addIdioms.length) return;
  if (!Array.isArray(entry.idioms)) entry.idioms = [];
  const seen = new Set(entry.idioms);
  for (const raw of patch.addIdioms) {
    if (entry.idioms.length >= MAX_IDIOMS) break;
    const text = String(raw || '').trim();
    if (!text || !HAN.test(text) || seen.has(text) || SHIELDED.has(text)) continue;
    seen.add(text);
    entry.idioms.push(text);
    report.addedIdioms += 1;
  }
}

function applyPatch(extra, patch, { allowNew }) {
  for (const [head, body] of Object.entries(patch || {})) {
    if (!HAN.test(head) || [...head].length > 8 || SHIELDED.has(head)) {
      reject(head, '词头不收');
      continue;
    }
    if (!extra[head]) {
      if (!allowNew) {
        reject(head, '词库里没有这个词头');
        continue;
      }
      const entry = {
        pos: String(body.pos || '').trim(),
        gloss: String(body.gloss || '').trim(),
        synonyms: body.synonyms || [],
        near: body.near || [],
        idioms: Array.isArray(body.idioms) ? body.idioms : [],
      };
      if (Array.isArray(body.senses) && body.senses.length) {
        entry.senses = body.senses;
        delete entry.synonyms;
        delete entry.near;
      }
      const senses = sensesOf(entry);
      for (const sense of senses) {
        sense.synonyms = (sense.synonyms || [])
          .map((raw) => normalizeItem(raw, `${head}/新/贴切`, { requireNote: false }))
          .filter(Boolean)
          .slice(0, MAX_CLOSE);
        sense.near = (sense.near || [])
          .map((raw) => normalizeItem(raw, `${head}/新/相近`, { requireNote: true }))
          .filter(Boolean)
          .slice(0, MAX_NEAR);
        if (sense.synonyms.length < 2) {
          reject(head, '新词条贴切近义不足 2 条，整条不收');
          sense.synonyms = [];
          sense.near = [];
        }
      }
      entry.senses = senses.filter((sense) => (sense.synonyms || []).length >= 2);
      if (!entry.senses.length) continue;
      if (entry.senses.length === 1 && !body.senses) {
        extra[head] = {
          pos: entry.pos,
          gloss: entry.senses[0].gloss || entry.gloss,
          synonyms: entry.senses[0].synonyms,
          near: entry.senses[0].near,
          idioms: entry.idioms,
        };
      } else {
        extra[head] = {
          pos: entry.pos,
          gloss: entry.gloss,
          senses: entry.senses,
          idioms: entry.idioms,
        };
      }
      report.newHeads += 1;
      report.addedClose += entry.senses.reduce((n, sense) => n + sense.synonyms.length, 0);
      report.addedNear += entry.senses.reduce((n, sense) => n + sense.near.length, 0);
      continue;
    }
    const entry = extra[head];
    for (const sensePatch of body.senses || []) {
      applySense(entry, sensePatch, head, Number(sensePatch.index) || 0);
    }
    applyIdioms(entry, body, head);
  }
}

function main() {
  const extra = JSON.parse(fs.readFileSync(EXTRA_PATH, 'utf8'));
  const files = fs.readdirSync(PATCH_DIR).filter((name) => /^batch-\d-patch\.json$/.test(name)).sort();
  if (!files.length && !fs.existsSync(path.join(PATCH_DIR, 'new-heads-patch.json'))) {
    console.error('没有找到补丁');
    process.exit(1);
  }
  for (const name of files) {
    applyPatch(extra, JSON.parse(fs.readFileSync(path.join(PATCH_DIR, name), 'utf8')), { allowNew: false });
  }
  const newHeads = path.join(PATCH_DIR, 'new-heads-patch.json');
  if (fs.existsSync(newHeads)) {
    applyPatch(extra, JSON.parse(fs.readFileSync(newHeads, 'utf8')), { allowNew: true });
  }
  fs.writeFileSync(EXTRA_PATH, JSON.stringify(extra, null, 2) + '\n');
  fs.writeFileSync(path.join(PATCH_DIR, 'apply-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    addedClose: report.addedClose,
    addedNear: report.addedNear,
    addedIdioms: report.addedIdioms,
    newHeads: report.newHeads,
    rejected: report.rejected.length,
    heads: Object.keys(extra).length,
  }));
}

main();
