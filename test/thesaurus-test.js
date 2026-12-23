'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const thesaurus = require('../main/thesaurus');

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
const HAN = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/;

function texts(result, field = 'synonyms') {
  return (result[field] || []).map((item) => item.text);
}

function find(result, word, field = 'synonyms') {
  return (result[field] || []).find((item) => item.text === word);
}

function expectItems(result, words, label, field = 'synonyms') {
  for (const word of words) {
    assert(
      result[field].some((item) => item.text === word),
      `${label}: ${field} should include ${word}（实际：${texts(result, field).slice(0, 12).join('/')}）`
    );
  }
}

function expectAbsent(result, words, label, field = 'synonyms') {
  for (const word of words) {
    assert(
      !result[field].some((item) => item.text === word),
      `${label}: ${field} must not include ${word}`
    );
  }
}

function assertSynonymShape(result, label) {
  assert(Array.isArray(result.synonyms), `${label}: synonyms array`);
  assert(Array.isArray(result.idioms), `${label}: idioms array`);
  assert(result.synonyms.length <= 36, `${label}: ≤36 synonyms (got ${result.synonyms.length})`);
  assert(result.idioms.length <= 12, `${label}: ≤12 idioms (got ${result.idioms.length})`);
  const seen = new Set();
  let lastScore = Infinity;
  for (const item of result.synonyms) {
    assert(item && typeof item.text === 'string' && item.text, `${label}: synonym text`);
    assert(!seen.has(item.text), `${label}: duplicate synonym ${item.text}`);
    seen.add(item.text);
    assert(item.text !== result.word, `${label}: synonym must not equal query`);
    assert(typeof item.source === 'string' && item.source, `${label}: synonym source`);
    assert(Number.isFinite(item.score), `${label}: synonym score`);
    assert(item.score <= lastScore, `${label}: synonyms sorted by score (${item.text})`);
    lastScore = item.score;
    if (result.language === 'zh') {
      assert(item.tier === 'close' || item.tier === 'near', `${label}: tier on ${item.text}`);
      if (item.tier === 'near' && item.note) {
        assert(typeof item.note === 'string' && item.note.trim().length >= 2, `${label}: near item ${item.text} needs note`);
      }
      if (item.tags !== undefined) {
        assert(Array.isArray(item.tags) && item.tags.length > 0, `${label}: tags array on ${item.text}`);
        for (const tag of item.tags) assert(ALLOWED_TAGS.has(tag), `${label}: unknown tag ${tag}`);
      }
    }
  }
  if (Array.isArray(result.groups) && result.groups.length) {
    const grouped = [];
    for (const group of result.groups) {
      for (const item of group.synonyms || []) grouped.push(item.text);
      for (const item of group.near || []) grouped.push(item.text);
    }
    assert.strictEqual(new Set(grouped).size, grouped.length, `${label}: grouped items unique`);
    assert.strictEqual(grouped.length, result.synonyms.length, `${label}: groups cover all synonyms`);
    assert.deepStrictEqual([...grouped].sort(), [...seen].sort(), `${label}: group texts match synonyms`);
    for (const group of result.groups) {
      for (const item of group.synonyms || []) assert.strictEqual(item.tier, 'close', `${label}: close tier in groups`);
      for (const item of group.near || []) assert.strictEqual(item.tier, 'near', `${label}: near tier in groups`);
    }
  }
  const idiomSeen = new Set();
  let lastIdiomScore = Infinity;
  for (const item of result.idioms) {
    assert(item && typeof item.text === 'string' && item.text, `${label}: idiom text`);
    assert(!idiomSeen.has(item.text), `${label}: duplicate idiom ${item.text}`);
    idiomSeen.add(item.text);
    assert(typeof item.source === 'string' && item.source, `${label}: idiom source`);
    assert(Number.isFinite(item.score), `${label}: idiom score`);
    assert(item.score <= lastIdiomScore, `${label}: idioms sorted by score`);
    lastIdiomScore = item.score;
  }
}

(async () => {
  const dir = path.join(__dirname, '..', 'resources', 'dict');
  for (const file of [
    'cndict.txt',
    'idiom.json',
    'zh-extra.json',
    'zh-close-supplement.json',
    'en-syn-extra.json',
    'en-extra.json',
    'jieba-dict.txt',
    'zh-syn-index.json',
    'zh-freq.json',
    'CHINESE-SYNONYMS-LICENSE.txt',
    'CHINESE-XINHUA-LICENSE.txt',
    'JIEBA-LICENSE.txt',
    'WORDNET-LICENSE.txt',
  ]) {
    assert(fs.existsSync(path.join(dir, file)), `missing ${file}`);
  }

  console.log('--- 墨Co近义词词典精选层结构 ---');
  const extra = JSON.parse(fs.readFileSync(path.join(dir, 'zh-extra.json'), 'utf8'));

  const extraKeys = Object.keys(extra);
  assert.strictEqual(extraKeys.length, 2667, `curated entries: 2667, got ${extraKeys.length}`);
  let curatedClose = 0;
  let curatedNear = 0;
  let curatedIdioms = 0;
  let multiSense = 0;
  let entriesWithNear = 0;
  let dialectRelations = 0;
  let archaicRelations = 0;
  let noteRelations = 0;
  const tagCounts = {};
  for (const [head, value] of Object.entries(extra)) {
    assert(HAN.test(head) && [...head].length <= 8, `curated key ${head}`);
    const senses = Array.isArray(value.senses) && value.senses.length ? value.senses : [value];
    if (senses.length > 1) multiSense += 1;
    const seen = new Set([head]);
    let hasNear = false;
    for (const sense of senses) {
      for (const [field, tier] of [['synonyms', 'close'], ['near', 'near']]) {
        const list = sense[field] === undefined ? [] : sense[field];
        assert(Array.isArray(list), `${head}: ${field} array`);
        for (const rawItem of list) {
          const item =
            typeof rawItem === 'string'
              ? { text: rawItem, tags: [], note: '' }
              : rawItem;
          assert(item && typeof item === 'object' && typeof item.text === 'string', `${head}: item shape`);
          assert(HAN.test(item.text) && [...item.text].length <= 8, `${head}: item han ${item.text}`);
          assert(item.text !== head, `${head}: self item`);
          assert(!seen.has(item.text), `${head}: duplicate item ${item.text}`);
          seen.add(item.text);
          if (tier === 'near') {
            hasNear = true;
            assert(typeof item.note === 'string' && item.note.trim().length >= 2, `${head}/${item.text}: near needs note`);
            curatedNear += 1;
          } else {
            curatedClose += 1;
          }
          if (item.tags && item.tags.length) {
            assert(Array.isArray(item.tags), `${head}/${item.text}: tags shape`);
            for (const tag of item.tags) assert(ALLOWED_TAGS.has(tag), `${head}/${item.text}: known tag ${tag}`);
            if (item.tags.some((tag) => DIALECT_TAGS.has(tag))) dialectRelations += 1;
            if (item.tags.some((tag) => ARCHAIC_TAGS.has(tag))) archaicRelations += 1;
            for (const tag of item.tags) tagCounts[tag] = (tagCounts[tag] || 0) + 1;
          }
          if (item.note) noteRelations += 1;
        }
      }
    }
    if (hasNear) entriesWithNear += 1;
    assert(value.idioms === null || Array.isArray(value.idioms), `${head}: idioms array/null`);
    if (Array.isArray(value.idioms)) {
      assert(value.idioms.length <= 6, `${head}: ≤6 idioms`);
      for (const idiom of value.idioms) {
        assert(typeof idiom === 'string' && HAN.test(idiom), `${head}: idiom text ${idiom}`);
        curatedIdioms += 1;
      }
    }
    if (!hasNear) {
      
      const closeCount = senses.reduce((n, sense) => n + (sense.synonyms || []).length, 0);
      assert(closeCount >= 2, `${head}: needs near or >=2 close synonyms`);
    }
  }
  
  assert.strictEqual(curatedClose, 10644, `curated close relations: 10644, got ${curatedClose}`);
  assert.strictEqual(curatedNear, 9383, `curated near relations: 9383, got ${curatedNear}`);
  assert.strictEqual(curatedIdioms, 3669, `curated idioms: 3669, got ${curatedIdioms}`);
  assert.strictEqual(multiSense, 37, `multi-sense entries: 37, got ${multiSense}`);
  assert.strictEqual(entriesWithNear, 2667, `entries with near words: 2667, got ${entriesWithNear}`);
  assert.strictEqual(dialectRelations, 192, `dialect-tagged relations: 192, got ${dialectRelations}`);
  assert.strictEqual(archaicRelations, 896, `archaic-tagged relations: 896, got ${archaicRelations}`);
  assert.strictEqual(noteRelations, 9869, `usage notes: 9869, got ${noteRelations}`);
  for (const tag of ['古语', '文言', '方言', '粤语', '吴语', '湘语', '闽南语', '西南官话', '东北话', '北京话', '中原官话', '书面', '口语', '敬辞', '谦辞', '贬义']) {
    assert((tagCounts[tag] || 0) > 0, `tag coverage: ${tag}`);
  }
  console.log(
    `词条 ${extraKeys.length} · 贴切 ${curatedClose} · 相近 ${curatedNear} · 成语/四字格 ${curatedIdioms} · 多义项 ${multiSense} · 带相近词词条 ${entriesWithNear}`
  );
  console.log(
    `方言标签 ${dialectRelations} · 古语/文言标签 ${archaicRelations} · 用法提示 ${noteRelations}`
  );

  console.log('--- 全词网覆盖：每个词都能查到自己的近义/相近词 ---');
  const coldStarted = Date.now();
  const info = await thesaurus.getLexiconInfo();
  const coldMs = Date.now() - coldStarted;
  assert.strictEqual(info.curatedEntries, 2667, 'curated entries: 2667');
  assert.strictEqual(info.derivedEntries, 12194, 'derived word-network entries: 12194');
  assert.strictEqual(info.totalWords, 14861, 'total searchable words: 14861');
  assert.strictEqual(info.curatedClose, 10644, 'curated close: 10644');
  assert.strictEqual(info.curatedNear, 13310, 'curated near: 13310');
  assert.strictEqual(info.curatedIdioms, 3669, 'curated idioms: 3669');
  assert.strictEqual(info.derivedClose, 41380, 'derived close relations: 41380');
  assert.strictEqual(info.derivedNear, 41144, 'derived near relations: 41144');
  assert.strictEqual(info.supplementedEntries, 3355, 'supplemented entries: 3355');
  assert.strictEqual(info.supplementedClose, 11814, 'supplemented close relations: 11814');
  const allTerms = new Set(extraKeys);
  for (const value of Object.values(extra)) {
    const senses = Array.isArray(value.senses) && value.senses.length ? value.senses : [value];
    for (const sense of senses) {
      for (const item of sense.synonyms || []) allTerms.add(typeof item === 'string' ? item : item.text);
      for (const item of sense.near || []) allTerms.add(item.text);
    }
  }
  const supplement = JSON.parse(fs.readFileSync(path.join(dir, 'zh-close-supplement.json'), 'utf8'));
  assert.strictEqual(Object.keys(supplement).length, 3355, 'supplement covers 3355 near-only words');
  for (const [word, list] of Object.entries(supplement)) {
    assert(HAN.test(word) && [...word].length <= 8, `supplement key ${word}`);
    assert(!extra[word], `supplement key ${word} must not duplicate curated head`);
    assert(Array.isArray(list) && list.length >= 2 && list.length <= 10, `supplement list size ${word}`);
    const seenSupplement = new Set([word]);
    for (const item of list) {
      assert(typeof item === 'string' && HAN.test(item) && [...item].length <= 8, `supplement item ${word}/${item}`);
      assert(!seenSupplement.has(item), `supplement duplicate/self ${word}/${item}`);
      seenSupplement.add(item);
      allTerms.add(item);
    }
    allTerms.add(word);
  }
  assert.strictEqual(allTerms.size, 14861, 'unique words across curated entries, relations and supplement: 14861');
  assert.strictEqual(allTerms.size, info.totalWords, 'every word has a lookup entry');
  let covered = 0;
  let withClose = 0;
  let withNear = 0;
  const uncovered = [];
  for (const term of allTerms) {
    const r = await thesaurus.lookup(term);
    if (!r.synonyms.length) {
      uncovered.push(term);
      continue;
    }
    covered += 1;
    if (r.synonyms.some((item) => item.tier === 'close')) withClose += 1;
    if (r.synonyms.some((item) => item.tier === 'near')) withNear += 1;
    assert(r.synonyms.every((item) => item.text !== term), `${term}: self must not appear`);
  }
  assert.deepStrictEqual(uncovered, [], 'every word in the network must return suggestions');
  assert.strictEqual(covered, 14861, 'all 14861 words covered');
  assert.strictEqual(withClose, 14861, 'every word has at least one close synonym');
  assert.strictEqual(withNear, 14861, 'words with related-word references: 14861');
  
  for (const [word, expectedClose] of [
    ['默看', '默读'],
    ['优美', '秀丽'],
    ['星辉', '星芒'],
  ]) {
    const r = await thesaurus.lookup(word);
    const hit = find(r, expectedClose);
    assert(hit && hit.tier === 'close', `${word}: derived close ${expectedClose}`);
    assert(hit.source === '墨Co近义词词典 · 词网互查', `${word}: derived source`);
    assertSynonymShape(r, word);
  }
  const xinshang = await thesaurus.lookup('欣赏');
  assert(xinshang.synonyms.some((x) => x.tier === 'close'), '欣赏: now has close synonyms');
  for (const word of ['观赏', '赏识', '赞赏', '喜欢']) {
    const hit = find(xinshang, word);
    assert(hit && hit.tier === 'close' && hit.source === '墨Co近义词词典 · 精选补全', `欣赏: supplemented close ${word}`);
  }
  assert(find(xinshang, '喜爱') && find(xinshang, '喜爱').tier === 'near', '欣赏: related words kept in near');
  assert(!xinshang.groups[0].gloss.includes('同组'), '欣赏: gloss is not a filing note');
  assertSynonymShape(xinshang, '欣赏');
  const tuota = await thesaurus.lookup('拖沓');
  assert(['拖拉', '拖泥带水', '拖延'].every((w) => tuota.synonyms.some((x) => x.text === w && x.tier === 'close')), '拖沓: supplemented close');
  assertSynonymShape(tuota, '拖沓');
  
  const yiju = await thesaurus.lookup('一句');
  for (const word of ['一句话', '一语', '一言']) {
    const hit = find(yiju, word);
    assert(hit && hit.tier === 'close', `一句: close ${word}`);
  }
  for (const word of ['一席话', '只言片语', '片言', '三言两语', '寥寥数语', '片言只语']) {
    const hit = find(yiju, word);
    assert(hit && hit.tier === 'near' && hit.note, `一句: near ${word}`);
  }
  assert(yiju.idioms.some((x) => x.text === '一语中的'), '一句: idiom 一语中的');
  assertSynonymShape(yiju, '一句');
  const shuodao = await thesaurus.lookup('说道');
  for (const word of ['说', '道', '言道']) {
    const hit = find(shuodao, word);
    assert(hit && hit.tier === 'close', `说道: close ${word}`);
  }
  const shuodaoYue = find(shuodao, '曰');
  assert(shuodaoYue && shuodaoYue.tier === 'near' && shuodaoYue.note, '说道: near 曰');
  assertSynonymShape(shuodao, '说道');
  const jiujie = await thesaurus.lookup('纠结');
  assert(find(jiujie, '为难') && find(jiujie, '为难').tier === 'close', '纠结: close 为难');
  assert(find(jiujie, '复杂') && find(jiujie, '复杂').tier === 'near', '纠结: 复杂 stays near');
  assertSynonymShape(jiujie, '纠结');
  const zuoai = await thesaurus.lookup('做爱');
  for (const word of ['欢好', '云雨']) {
    const hit = find(zuoai, word);
    assert(hit && hit.tier === 'close', `做爱: refined close ${word}`);
  }
  for (const word of ['鱼水之欢', '缠绵']) {
    const hit = find(zuoai, word);
    assert(hit && hit.tier === 'near' && hit.note, `做爱: refined recommendation ${word}`);
  }
  assertSynonymShape(zuoai, '做爱');
  const seqing = await thesaurus.lookup('色情');
  const yinmi = find(seqing, '淫靡');
  assert(yinmi && yinmi.tier === 'close', '色情: recommends 淫靡 as close');
  assertSynonymShape(seqing, '色情');
  const yinmiEntry = await thesaurus.lookup('淫靡');
  assert(yinmiEntry.synonyms.some((x) => x.tier === 'close'), '淫靡: has close synonyms');
  assertSynonymShape(yinmiEntry, '淫靡');
  const vulgarBlocked = ['日逼', '日批', '肏', '肏逼', '操逼', '傻逼'];
  for (const word of ['日逼', '日批', '肏']) {
    const r = await thesaurus.lookup(word);
    for (const expect of ['做爱', '交欢', '欢爱', '鱼水之欢']) {
      assert(find(r, expect), `${word}: recommends ${expect}`);
    }
    expectAbsent(r, vulgarBlocked, word);
    assertSynonymShape(r, word);
  }
  for (const word of ['做爱', '交媾', '交欢']) {
    const r = await thesaurus.lookup(word);
    expectAbsent(r, vulgarBlocked, word);
  }

  console.log('--- 基础精选查询 ---');
  const shy = await thesaurus.lookup('受用');
  assert.strictEqual(shy.language, 'zh');
  expectItems(shy, ['享用', '受益'], '受用');
  expectItems(shy, ['受益匪浅'], '受用', 'idioms');
  assert(shy.synonyms.filter((x) => x.tier === 'close').length >= 2 && shy.synonyms.filter((x) => x.tier === 'near').every((x) => x.note), '受用: close items and noted near items');
  assert(shy.synonyms.some((x) => x.source === '墨Co近义词词典 · 精选'), '受用: curated source');
  assert.strictEqual(shy.lexicon.name, '墨Co近义词词典', 'lexicon name');
  assert.strictEqual(shy.lexicon.author, 'cocovs', 'lexicon author');
  assertSynonymShape(shy, '受用');
  console.log('受用:', shy.synonyms.map((x) => `${x.text}(${x.tier})`).join(' / '));
  console.log('成语:', shy.idioms.slice(0, 8).map((x) => x.text).join(' / '));

  const poor = await thesaurus.lookup('词穷');
  expectItems(poor, ['语塞', '理屈词穷'], '词穷');
  expectItems(poor, ['理屈词穷'], '词穷', 'idioms');
  assertSynonymShape(poor, '词穷');

  
  const monian = await thesaurus.lookup('默念');
  expectItems(monian, ['默诵', '默读', '默想'], '默念');
  expectAbsent(monian, ['急管繁弦'], '默念');
  expectItems(monian, ['沉思默想'], '默念', 'idioms');
  assert(!JSON.stringify(monian.idioms).includes('急管繁弦'), '默念: no example-based idiom');
  assertSynonymShape(monian, '默念');

  
  const kuaisu = await thesaurus.lookup('快速');
  const reverseItem = kuaisu.groups.find((g) => g.reverse)?.synonyms.find((x) => x.text === '快');
  assert(reverseItem && reverseItem.source.includes('反向') && reverseItem.tier === 'close', '快速: reverse curated source');
  assertSynonymShape(kuaisu, '快速');

  
  const mosong = await thesaurus.lookup('默诵');
  expectItems(mosong, ['默念', '默读'], '默诵');
  const mokan = await thesaurus.lookup('默看');
  expectItems(mokan, ['默读', '默念', '默诵'], '默看');
  assert(mokan.synonyms.every((x) => x.source === '墨Co近义词词典 · 词网互查'), '默看: derived cross-reference entry');
  assert(mokan.synonyms.filter((x) => x.tier === 'close').length >= 2, '默看: derived close items');
  assert(!mokan.groups[0].gloss.includes('同一类'), '默看: gloss is not a filing note');
  assertSynonymShape(mokan, '默看');

  console.log('--- 近义词 / 相近词分层 ---');
  const xiexia = await thesaurus.lookup('写下');
  expectItems(xiexia, ['写入', '写进', '记下'], '写下');
  const xiexiaPuxie = find(xiexia, '谱写');
  assert(xiexiaPuxie, '写下: 谱写 appears as a near word');
  assert.strictEqual(xiexiaPuxie.tier, 'near', '写下: 谱写 is near, not close');
  assert(xiexiaPuxie.tags.includes('比喻') && xiexiaPuxie.tags.includes('书面'), '写下: 谱写 tagged');
  assert(xiexiaPuxie.note.includes('篇章'), '写下: 谱写 has usage note');
  assert(!find(xiexia, '写字') || find(xiexia, '写字').tier === 'near', '写下: 写字 is only near');
  assertSynonymShape(xiexia, '写下');

  const xieru = await thesaurus.lookup('写入');
  expectItems(xieru, ['写下', '写进', '记入', '录入'], '写入');
  const xieruPuxie = find(xieru, '谱写');
  assert(xieruPuxie && xieruPuxie.tier === 'near', '写入: 谱写 is near');
  assert(xieruPuxie.note.includes('庄重'), '写入: 谱写 note warns about register');
  assert(xieru.synonyms.filter((x) => x.tier === 'close').every((x) => x.score > xieruPuxie.score), 'close ranked before near');
  assertSynonymShape(xieru, '写入');
  console.log('写入:', xieru.groups[0].synonyms.map((x) => x.text).join(' / '), '｜ 相近:', xieru.groups[0].near.map((x) => x.text).join(' / '));

  const xiezi = await thesaurus.lookup('写字');
  expectItems(xiezi, ['书写', '题字'], '写字');
  assert(!find(xiezi, '写下') || find(xiezi, '写下').tier === 'near', '写字: 写下 is only near');
  assertSynonymShape(xiezi, '写字');

  
  const puxie = await thesaurus.lookup('谱写');
  assert.strictEqual(puxie.groups.length, 2, '谱写: two senses');
  assert(puxie.groups[0].gloss.includes('写作') || puxie.groups[0].gloss.includes('诗文'), '谱写: sense 1 gloss');
  const puxieSense1 = texts({ synonyms: puxie.groups[0].synonyms });
  assert(puxieSense1.includes('书写') && puxieSense1.includes('撰写') && puxieSense1.includes('写就'), '谱写: literary close synonyms first');
  assert(!puxieSense1.includes('谱曲') && !puxieSense1.includes('作曲'), '谱写: music words must not be in sense 1');
  assert(puxie.groups[0].near.some((x) => x.text === '创作'), '谱写: 创作 as near in sense 1');
  assert.strictEqual(puxie.groups[0].synonyms[0].tier, 'close', '谱写: first item is close');
  assert(puxie.groups[1].gloss.includes('乐曲'), '谱写: sense 2 is music');
  const puxieSense2 = texts({ synonyms: puxie.groups[1].synonyms });
  assert(puxieSense2.includes('谱曲') && puxieSense2.includes('作曲'), '谱写: music sense keeps 谱曲/作曲');
  assert(['书写', '撰写', '写就'].includes(puxie.synonyms[0].text), '谱写: flat list starts with sense-1 close synonyms');
  assertSynonymShape(puxie, '谱写');
  console.log('谱写 义项1:', puxie.groups[0].synonyms.map((x) => x.text).join(' / '), '｜ 义项2:', puxie.groups[1].synonyms.map((x) => x.text).join(' / '));

  const xie = await thesaurus.lookup('写');
  assert.strictEqual(xie.groups.length, 2, '写: two senses');
  assert(xie.groups[0].gloss.includes('用笔'), '写: sense 1 is writing characters');
  expectItems({ synonyms: xie.groups[0].synonyms }, ['书写', '写下'], '写·义项1');
  assert(xie.groups[1].near.some((x) => x.text === '谱写' && x.tier === 'near'), '写·义项2: 谱写 is near');
  assertSynonymShape(xie, '写');

  console.log('--- 古语 / 方言覆盖 ---');
  const chat = await thesaurus.lookup('聊天');
  for (const [word, region] of [['摆龙门阵', '西南官话'], ['倾偈', '粤语'], ['唠嗑', '东北话'], ['讲闲话', '吴语']]) {
    const item = find(chat, word);
    assert(item && item.tier === 'near', `聊天: ${word} near`);
    assert(item.tags.includes('方言') && item.tags.includes(region), `聊天: ${word} tagged ${region}`);
    assert(item.note.length >= 4, `聊天: ${word} note`);
  }
  assertSynonymShape(chat, '聊天');

  const shenme = await thesaurus.lookup('什么');
  for (const [word, region] of [['乜嘢', '粤语'], ['啥个', '吴语'], ['啥子', '西南官话'], ['么子', '湘语'], ['啥物', '闽南语']]) {
    const item = find(shenme, word);
    assert(item && item.tier === 'near' && item.tags.includes(region), `什么: ${word} dialect ${region}`);
  }
  assert(find(shenme, '何').tags.includes('古语'), '什么: 何 tagged 古语');
  assertSynonymShape(shenme, '什么');

  const wo = await thesaurus.lookup('我');
  const wu = find(wo, '吾');
  assert(wu && wu.tier === 'close' && wu.tags.includes('古语') && wu.tags.includes('文言'), '我: 吾 classical');
  assert(find(wo, '鄙人').tags.includes('谦辞'), '我: 鄙人 humble');
  assertSynonymShape(wo, '我');

  const shuo = await thesaurus.lookup('说');
  const yue = find(shuo, '曰');
  assert(yue && yue.tier === 'near' && yue.tags.includes('古语'), '说: 曰 classical near');
  assertSynonymShape(shuo, '说');

  const si = await thesaurus.lookup('死');
  for (const word of ['崩', '薨', '殁', '卒', '驾崩', '作古', '圆寂', '羽化']) {
    const item = find(si, word);
    assert(item && item.tier === 'near' && item.tags.some((tag) => ARCHAIC_TAGS.has(tag) || tag === '书面'), `死: ${word} classical/written`);
  }
  assertSynonymShape(si, '死');

  console.log('--- 复查修订与输入法词表新增词条 ---');
  assert(!('exclusive' in shy.lexicon), 'lexicon no longer claims exclusive');
  assert(shy.sources[0].includes('cocovs 制作') && !JSON.stringify(shy).includes('独家制作'), 'attribution says cocovs 制作');

  
  for (const [word, closeWords, nearWords] of [
    ['考虑', ['思考', '思索', '思量', '斟酌'], ['考量', '权衡', '顾虑']],
    ['期盼', ['盼望', '期望', '期待'], ['渴望', '翘首']],
    ['涟漪', ['波纹', '微波', '水波'], ['粼粼', '微澜']],
    ['怅惘', ['惆怅', '怅然', '迷惘'], ['茫然', '若有所失']],
    ['斑驳', ['斑斓', '驳杂'], ['陆离', '斑斑']],
    ['莞尔', ['微笑', '浅笑', '含笑'], ['解颐', '笑靥']],
    ['潸然', ['泫然', '落泪'], ['泪流满面', '饮泣']],
    ['俯瞰', ['俯视', '鸟瞰'], ['居高临下', '尽收眼底']],
    ['自豪', ['骄傲', '自傲', '得意'], ['引以为荣', '荣耀']],
  ]) {
    const r = await thesaurus.lookup(word);
    expectItems(r, closeWords, word);
    expectItems(r, nearWords, word);
    assertSynonymShape(r, word);
  }
  const kaolu = await thesaurus.lookup('考虑');
  assert.strictEqual(find(kaolu, '考量').tier, 'near', '考虑: 考量 is near');
  assert.strictEqual(find(kaolu, '思考').tier, 'close', '考虑: 思考 is close');

  
  for (const [word, moved, kept] of [
    ['渐渐', '缓缓', '逐渐'],
    ['渐渐', '慢慢', '逐步'],
    ['简直', '几乎', '实在'],
    ['刚刚', '刚巧', '刚才'],
    ['刚刚', '恰好', '方才'],
    ['晴朗', '晴空', '明朗'],
    ['晴朗', '蔚蓝', '晴好'],
    ['离开', '告别', '离去'],
    ['离开', '启程', '走开'],
    ['古老', '远古', '古旧'],
    ['古老', '悠久', '陈旧'],
    ['才华', '文采', '才气'],
    ['才华', '才干', '才情'],
    ['天赋', '潜力', '天资'],
    ['星星', '星辉', '星辰'],
    ['仰望', '抬头', '仰视'],
    ['转身', '回眸', '回身'],
    ['咆哮', '呼啸', '怒吼'],
    ['呐喊', '呼吁', '呼喊'],
    ['灵魂', '幽灵', '魂魄'],
  ]) {
    const r = await thesaurus.lookup(word);
    const nearItem = find(r, moved);
    const closeItem = find(r, kept);
    assert(nearItem && nearItem.tier === 'near', `${word}: ${moved} should be near`);
    assert(nearItem.note && nearItem.note.length >= 4, `${word}: ${moved} should carry note`);
    assert(closeItem && closeItem.tier === 'close', `${word}: ${kept} should remain close`);
    assert(!r.groups.some((g) => g.synonyms.some((x) => x.text === moved)), `${word}: ${moved} must not stay in close groups`);
  }

  
  const xiao = await thesaurus.lookup('笑');
  assert.strictEqual(xiao.groups.length, 2, '笑: two senses');
  assert(xiao.groups[0].synonyms.some((x) => ['微笑', '含笑', '欢笑'].includes(x.text)), '笑: sense 1 close');
  assert(xiao.groups[0].near.some((x) => x.text === '解颐' && x.tags.includes('古语')), '笑: 解颐 classical near');
  assert(xiao.groups[0].near.some((x) => x.text === '拊掌' && x.note.includes('拍手')), '笑: 拊掌 note');
  assert(xiao.groups[1].synonyms.some((x) => x.text === '讥笑' && x.text !== '笑'), '笑: sense 2 close');
  assert(xiao.groups[1].synonyms.some((x) => x.text === '嘲笑'), '笑: sense 2 嘲笑');
  assert(!xiao.groups[0].synonyms.some((x) => x.text === '讥笑'), '笑: 讥笑 not in sense 1 close');
  assertSynonymShape(xiao, '笑');

  const ku = await thesaurus.lookup('哭');
  expectItems(ku, ['哭泣', '落泪', '哽咽'], '哭');
  for (const word of ['恸哭', '饮泣', '潸然', '啼']) {
    const item = find(ku, word);
    assert(item && item.tier === 'near', `哭: ${word} near`);
    assert(item.tags && item.tags.some((tag) => ARCHAIC_TAGS.has(tag) || tag === '书面'), `哭: ${word} tagged`);
  }
  assertSynonymShape(ku, '哭');

  const jiaoao = await thesaurus.lookup('骄傲');
  assert.strictEqual(jiaoao.groups.length, 2, '骄傲: two senses');
  assert(jiaoao.groups[0].gloss.includes('自豪'), '骄傲: sense 1 proud');
  assert(jiaoao.groups[0].synonyms.some((x) => x.text === '自豪'), '骄傲: 自豪 close');
  assert(!jiaoao.groups[0].synonyms.some((x) => x.text === '高傲'), '骄傲: 高傲 belongs to sense 2');
  assert(jiaoao.groups[1].gloss.includes('自大'), '骄傲: sense 2 arrogant');
  assert(jiaoao.groups[1].synonyms.some((x) => x.text === '傲慢'), '骄傲: 傲慢 close in sense 2');
  assert(jiaoao.groups[1].near.some((x) => x.text === '狂妄' && x.tags.includes('贬义')), '骄傲: 狂妄 pejorative near');
  assertSynonymShape(jiaoao, '骄傲');

  console.log('--- 词林仅作未收录词的“语境参考” ---');
  const orange = await thesaurus.lookup('橘子');
  assert(orange.synonyms.length > 0, '橘子: raw fallback has suggestions');
  assert(orange.synonyms.every((x) => x.tier === 'near'), '橘子: raw fallback never claims close');
  assert(orange.synonyms.every((x) => x.source.includes('语境参考') && x.note.includes('语境')), '橘子: raw fallback labeled reference');
  assert(orange.groups[0].reference === true, '橘子: reference group');
  assertSynonymShape(orange, '橘子');

  console.log('--- 性能与缓存 ---');
  const cached = await thesaurus.lookup('受用');
  assert(cached.cached === true, 'second lookup cached');
  assert(cached.elapsed <= 50, `cached lookup <= 50ms, got ${cached.elapsed}`);
  assert(coldMs < 800, `cold first Chinese lookup < 800ms, got ${coldMs}ms`);

  console.log('--- 基准词回归 ---');
  const benchmarks = [
    ['高兴', ['愉快', '快乐'], ['喜出望外'], ['杀风景']],
    ['悲伤', ['难过', '忧伤'], ['悲痛欲绝'], ['乐晶生']],
    ['愤怒', ['恼怒', '气愤'], ['怒发冲冠'], []],
    ['害怕', ['恐惧', '畏惧'], ['胆战心惊'], []],
    ['孤独', ['孤单', '寂寞'], ['形单影只'], []],
    ['疲惫', ['疲倦', '劳累'], ['筋疲力尽'], []],
    ['温柔', ['温和', '柔和'], ['温文尔雅'], ['优柔', '中庸']],
    ['安静', ['宁静', '寂静'], ['万籁俱寂'], ['漠漠']],
    ['秘密', ['隐秘', '机密'], ['秘而不宣'], ['有意识']],
    ['真相', ['实情', '事实'], ['水落石出'], ['精神', '实为']],
    ['谎言', ['假话', '谎话'], ['弥天大谎'], ['欺骗']],
    ['命运', ['宿命', '天命'], ['命中注定'], []],
    ['回忆', ['记忆', '往事'], ['历历在目'], []],
    ['时间', ['时光', '岁月'], ['光阴似箭'], []],
    ['希望', ['期望', '盼望'], ['望眼欲穿'], ['仰望', '愿意']],
    ['绝望', ['无望', '心灰'], ['万念俱灰'], ['彻底', '到底']],
    ['犹豫', ['迟疑', '踌躇'], ['犹豫不决'], []],
    ['坚定', ['坚决', '果决'], ['坚定不移'], ['死活']],
    ['喜欢', ['喜爱', '钟爱'], ['爱不释手'], ['高兴']],
    ['讨厌', ['厌恶', '反感'], ['深恶痛绝'], ['艰难', '棘手', '头痛']],
    ['重要', ['关键', '要紧'], ['举足轻重'], []],
    ['困难', ['艰难', '棘手'], ['步履维艰'], ['讨厌']],
    ['容易', ['简单', '轻易'], ['轻而易举'], []],
    ['帮助', ['协助', '援助'], ['雪中送炭'], []],
    ['改变', ['变化', '转变'], ['翻天覆地'], ['切变']],
    ['突然', ['忽然', '骤然'], ['突如其来'], ['赫然', '恍然', '黑马']],
    ['凝视', ['注视', '凝望'], ['目不转睛'], ['举世瞩目']],
    ['呢喃', ['低语', '轻语'], ['呢喃细语'], []],
    ['讥讽', ['嘲讽', '讽刺'], ['冷嘲热讽'], ['阿平绝倒']],
    ['冷冷', ['冰冷', '冷淡'], ['冷若冰霜'], ['寞']],
    ['缓缓', ['慢慢', '徐徐'], ['慢条斯理'], ['嘘寒问暖']],
    ['蓦然', ['突然', '忽然'], ['突如其来'], ['突然袭击']],
    ['须臾', ['片刻', '刹那'], ['弹指之间'], ['说话']],
    ['缄默', ['沉默', '静默'], ['沉默寡言'], []],
    ['说', ['讲', '谈'], ['滔滔不绝'], []],
    ['看', ['望', '瞧'], ['目不转睛'], []],
    ['走', ['行走', '步行'], ['步履蹒跚'], []],
    ['笑', ['微笑', '欢笑'], ['笑逐颜开'], []],
    ['哭', ['哭泣', '落泪'], ['泪流满面'], []],
    ['雨', ['降雨', '雨水'], ['倾盆大雨'], ['急管繁弦']],
    ['雪', ['飞雪', '雪花'], ['鹅毛大雪'], []],
    ['风', ['微风', '疾风'], ['风和日丽'], []],
    ['光', ['光芒', '光线'], ['光芒万丈'], []],
    ['声音', ['声响', '声息'], ['鸦雀无声'], []],
    ['夜晚', ['夜里', '夜间'], ['夜深人静'], []],
    ['清晨', ['早晨', '黎明'], ['晨光熹微'], []],
    ['沉默', ['缄默', '静默'], ['沉默寡言'], []],
    ['美丽', ['漂亮', '秀丽'], ['美不胜收'], []],
    ['快速', ['迅速', '飞快'], ['风驰电掣'], ['转瞬即逝']],
    ['缓慢', ['迟缓', '慢吞吞'], ['慢条斯理'], ['慢工出细活']],
    ['冰冷', ['寒冷', '冰凉'], ['天寒地冻'], ['生冷']],
    ['开心', ['快乐', '高兴'], ['心花怒放'], ['开心见诚']],
    ['朋友', ['友人', '好友'], ['八拜之交'], ['阿姑阿翁']],
    ['父亲', ['爸爸', '生父'], ['父慈子孝'], ['阿姑阿翁', '大杖则走']],
    ['天气', ['气候', '气象'], ['风和日丽'], []],
    ['桌子', ['台子', '书桌'], [], ['拍案而起']],
  ];

  for (const [word, syns, idioms, absent] of benchmarks) {
    const r = await thesaurus.lookup(word);
    assert.strictEqual(r.language, 'zh', `${word}: zh`);
    assert(r.synonyms.length >= 3, `${word}: at least 3 synonyms (got ${r.synonyms.length})`);
    expectItems(r, syns, word);
    if (idioms.length) expectItems(r, idioms, word, 'idioms');
    else assert.strictEqual(r.idioms.length, 0, `${word}: no forced idioms`);
    expectAbsent(r, absent, word, 'synonyms');
    if (absent.length) {
      assert(!absent.some((x) => r.idioms.some((item) => item.text === x)), `${word}: no obvious idiom noise`);
    }
    assertSynonymShape(r, word);
  }

  
  const table = await thesaurus.lookup('桌子');
  assert.strictEqual(table.idioms.length, 0, '桌子: explicitly no idioms');

  
  const missing = await thesaurus.lookup('沈砚');
  assert.strictEqual(missing.synonyms.length, 0, 'unknown name no invented synonyms');
  assert.strictEqual(missing.idioms.length, 0, 'unknown name no invented idioms');
  assert.strictEqual(thesaurus.cleanWord('“受用”'), '受用', 'clean punctuation');

  console.log('--- 英文查询保持兼容 ---');
  const happy = await thesaurus.lookup('happy');
  assert.strictEqual(happy.language, 'en');
  assert(happy.synonyms.some((x) => x.text.toLowerCase() === 'glad'), 'happy -> glad');
  assert(happy.synonyms.some((x) => x.text.toLowerCase() === 'pleased'), 'happy -> pleased');
  assert(happy.idioms.some((x) => x.text === 'on cloud nine'), 'happy -> idiom');
  assertSynonymShape(happy, 'happy');
  console.log('happy:', happy.synonyms.slice(0, 8).map((x) => `${x.text}${x.pos ? `(${x.pos})` : ''}`).join(' / '));

  const beautiful = await thesaurus.lookup('beautiful');
  assert(beautiful.synonyms.some((x) => x.text === 'pretty'), 'beautiful -> pretty');
  assert(beautiful.idioms.some((x) => x.text === 'drop-dead gorgeous'), 'beautiful -> idiom');

  const running = await thesaurus.lookup('running');
  assert.strictEqual(running.language, 'en');
  assert(running.synonyms.length > 0, 'inflection fallback');

  const cachedHappy = await thesaurus.lookup('happy');
  assert.strictEqual(cachedHappy.cached, true, 'English cache works');

  console.log(
    `THESAURUS TESTS PASSED（${extraKeys.length} 个精选词条 / 全词网 ${info.totalWords} 个可查词，${curatedClose} 条贴切近义，${curatedNear} 条相近词，冷查询 ${coldMs}ms）`
  );
})().catch((err) => {
  console.error('THESAURUS TEST FAILED', err);
  process.exit(1);
});
