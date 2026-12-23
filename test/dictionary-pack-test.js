'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { makeManager } = require('../main/dictionaries');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkwell-dict-'));
  const manager = makeManager(root);
  const jsonFile = path.join(root, '测试词库.json');
  fs.writeFileSync(
    jsonFile,
    JSON.stringify(
      {
        format: 'cemo-thesaurus-pack',
        version: 1,
        name: '悬疑专用词库',
        language: 'zh',
        author: '测试作者',
        license: 'CC0',
        entries: {
          默念: {
            synonyms: ['默诵', '默读', '默想'],
            near: [{ text: '默记', tags: ['书面'], note: '侧重默默记住，不一定念出。' }],
            idioms: [{ text: '沉思默想', explanation: '深入思考' }],
          },
          瞳中环: { synonyms: ['那枚戒指', '第七道刻痕'], idioms: [] },
        },
      },
      null,
      2
    ),
    'utf8'
  );
  const pack = await manager.importFromFile(jsonFile);
  assert.strictEqual(pack.name, '悬疑专用词库');
  assert.strictEqual(pack.language, 'zh');
  assert.strictEqual(pack.entryCount, 2);
  assert.strictEqual(pack.nearCount, 1, 'external nearCount');
  assert(pack.entries['默念'].near[0].tags.includes('书面'), 'external near tags kept');
  const list = await manager.listPacks();
  assert(list.some((p) => p.id === 'cemo-zh' && p.builtin), 'builtin listed');
  const builtin = list.find((p) => p.id === 'cemo-zh');
  assert.strictEqual(builtin.name, '墨Co近义词词典', 'builtin name');
  assert.strictEqual(builtin.author, 'cocovs', 'builtin author');
  assert.strictEqual(builtin.entryCount, 14861, 'builtin total words: 14861');
  assert.strictEqual(builtin.curatedEntryCount, 2667, 'builtin curated entries: 2667');
  assert.strictEqual(builtin.derivedEntryCount, 12194, 'builtin derived entries: 12194');
  assert.strictEqual(builtin.supplementedEntryCount, 3355, 'builtin supplemented entries: 3355');
  assert.strictEqual(builtin.supplementedCloseCount, 11814, 'builtin supplemented close: 11814');
  assert.strictEqual(builtin.relationCount, 10644, 'builtin curated close relations: 10644');
  assert.strictEqual(builtin.nearCount, 13310, 'builtin curated near relations: 13310');
  assert.strictEqual(builtin.idiomCount, 3669, 'builtin idioms: 3669');
  assert.strictEqual(builtin.version, '2.1', 'builtin version 2.1');
  assert(list.some((p) => p.id === pack.id && !p.builtin), 'imported listed');
  const loaded = await manager.getPack(pack.id);
  assert(loaded && loaded.entries['默念'], 'pack loaded');
  const hit = manager.lookupExternal('默念', loaded);
  assert(hit.synonyms.some((x) => x.text === '默诵' && x.tier === 'close'), 'external lookup close synonyms');
  assert(hit.synonyms.some((x) => x.text === '默记' && x.tier === 'near' && x.note.includes('记住')), 'external lookup near words');
  assert(hit.groups.length === 1 && hit.groups[0].near.length === 1, 'external groups');
  assert(hit.idioms.some((x) => x.text === '沉思默想'), 'external lookup idioms');
  assert(hit.pack.name === '悬疑专用词库', 'external pack name');
  const miss = manager.lookupExternal('沈砚', loaded);
  assert.strictEqual(miss.synonyms.length, 0, 'external no invented results');
  assert.strictEqual(miss.notFound, true, 'external notFound');

  const csvFile = path.join(root, '短语词库.csv');
  fs.writeFileSync(csvFile, '\uFEFF词,近义词1,近义词2\n受用,享用,受益\n词穷,语塞,无词\n', 'utf8');
  const csvPack = await manager.importFromFile(csvFile);
  assert.strictEqual(csvPack.entryCount, 2, 'csv entries');
  assert(csvPack.entries['受用'].synonyms.includes('享用'), 'csv synonyms');

  await manager.removePack(pack.id);
  const afterRemove = await manager.listPacks();
  assert(!afterRemove.some((p) => p.id === pack.id), 'removed pack');
  let builtinDeleteBlocked = false;
  try {
    await manager.removePack('cemo-zh');
  } catch (_) {
    builtinDeleteBlocked = true;
  }
  assert(builtinDeleteBlocked, 'builtin cannot be removed');

  fs.rmSync(root, { recursive: true, force: true });
  console.log('DICTIONARY PACK TESTS PASSED');
})().catch((err) => {
  console.error('DICTIONARY PACK TEST FAILED', err);
  process.exit(1);
});
